"""Preprocessing: decode -> vocal extraction -> melody -> key and range.

One song at a time on a background thread. Progress is kept in memory and
merged into the song list the browser polls.
"""

from __future__ import annotations

import json
import queue
import threading
import time
import traceback
from pathlib import Path

import numpy as np

from . import audio_io, config, library, music

MAX_MINUTES = 12
ACTIVE = {"queued", "decoding", "separating", "melody", "finishing"}

_queue: "queue.Queue[str]" = queue.Queue()
_progress: dict[str, float] = {}
_worker: threading.Thread | None = None
_start_lock = threading.Lock()


def progress_of(song_id: str) -> float | None:
    return _progress.get(song_id)


def enqueue(song_id: str) -> None:
    library.update_song(song_id, status="queued", error=None)
    _progress[song_id] = 0.0
    _queue.put(song_id)
    _ensure_worker()


def resume_pending() -> None:
    """Re-queue songs that were mid-analysis when the app last closed."""
    for meta in library.list_songs():
        if meta["status"] in ACTIVE:
            enqueue(meta["id"])


def _ensure_worker() -> None:
    global _worker
    with _start_lock:
        if _worker is None or not _worker.is_alive():
            _worker = threading.Thread(target=_run, name="onnote-pipeline", daemon=True)
            _worker.start()


def _run() -> None:
    import torch

    torch.set_num_threads(4)  # leave the machine usable while a song is processed
    while True:
        try:
            song_id = _queue.get(timeout=60)
        except queue.Empty:
            from . import separate

            separate.unload()  # idle: give the memory back
            song_id = _queue.get()
        try:
            analyze(song_id)
        except KeyError:
            pass  # deleted while queued
        except Exception as exc:  # noqa: BLE001 - shown to the user
            traceback.print_exc()
            try:
                library.update_song(song_id, status="error", error=str(exc)[:300])
            except KeyError:
                pass
        finally:
            _progress.pop(song_id, None)


def analyze(song_id: str, device: str | None = None) -> dict:
    """Run the whole preprocessing chain for one song."""
    from . import keydetect, melody, separate

    d = library.song_dir(song_id)
    meta = library.get_song(song_id)
    started = time.time()

    def stage(status: str, fraction: float) -> None:
        _progress[song_id] = fraction
        library.update_song(song_id, status=status)

    stage("decoding", 0.02)
    audio = audio_io.decode(d / meta["source"], config.STEM_SR, 2)
    seconds = len(audio) / config.STEM_SR
    if seconds < 5:
        raise ValueError("The file is shorter than 5 seconds.")
    if seconds > MAX_MINUTES * 60:
        raise ValueError(f"The file is longer than {MAX_MINUTES} minutes.")

    stage("separating", 0.05)
    vocals = separate.separate_vocals(
        audio, config.STEM_SR,
        progress=lambda f: _progress.__setitem__(song_id, 0.05 + 0.65 * f),
        device=device,
    )
    instrumental = audio - vocals
    audio_io.write_flac(d / "vocals.flac", vocals, config.STEM_SR)
    audio_io.write_flac(d / "instrumental.flac", instrumental, config.STEM_SR)
    for stale in d.glob("*_shift*.flac"):  # key-change renders of an older analysis
        stale.unlink()

    stage("melody", 0.72)
    tuning_hint = keydetect.estimate_tuning(instrumental, config.STEM_SR)
    mel = melody.extract(
        vocals, config.STEM_SR,
        progress=lambda f: _progress.__setitem__(song_id, 0.72 + 0.2 * f),
        device=device,
        tuning_hint=tuning_hint,
    )
    del vocals

    stage("finishing", 0.94)
    notes = mel["notes"]
    hist = music.histogram(notes)
    tuning = mel["tuning_cents"] / 100.0
    key = keydetect.detect_key(instrumental, config.STEM_SR, hist, tuning)

    (d / "melody.json").write_text(json.dumps(mel, separators=(",", ":")), encoding="utf-8")
    melody.write_midi(notes, d / "melody.mid", title=meta["title"])

    analysis = {
        "key": key,
        "tuning_cents": mel["tuning_cents"],
        "range": music.range_stats(notes),
        "hist": {str(k): round(v, 3) for k, v in sorted(hist.items())},
        "n_notes": len(notes),
        "has_melody": len(notes) >= 8,
        "seconds_to_analyze": round(time.time() - started, 1),
    }
    _progress[song_id] = 1.0
    return library.update_song(song_id, status="done", error=None, analysis=analysis,
                               duration=round(seconds, 2))


def render_shift(song_id: str, semitones: int) -> dict[str, Path]:
    """Stems moved to another key (Rubber Band via pedalboard), cached on disk."""
    d = library.song_dir(song_id)
    base = {"vocals": d / "vocals.flac", "instrumental": d / "instrumental.flac"}
    if semitones == 0:
        return base
    if not -12 <= semitones <= 12:
        raise ValueError("key change must be within one octave")
    out = {name: d / f"{name}_shift{semitones:+d}.flac" for name in base}
    for name, src in base.items():
        if out[name].exists():
            continue
        import pedalboard

        audio, sr = audio_io.read_audio(src)
        shifted = pedalboard.time_stretch(
            np.ascontiguousarray(audio.T), float(sr), stretch_factor=1.0,
            pitch_shift_in_semitones=float(semitones),
        )
        tmp = out[name].with_suffix(".tmp.flac")
        audio_io.write_flac(tmp, np.ascontiguousarray(shifted.T), sr)
        library.replace_file(tmp, out[name])
    return out
