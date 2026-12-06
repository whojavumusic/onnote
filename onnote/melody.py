"""Melody extraction: isolated vocals -> pitch contour -> notes -> MIDI.

Pitch tracking is CREPE (torchcrepe). Notes come from a small Viterbi
segmentation over semitones, which holds a note through vibrato and scoops
instead of flickering between neighbours.
"""

from __future__ import annotations

from pathlib import Path
from typing import Callable

import numpy as np
from scipy.signal import resample_poly

CREPE_SR = 16000
HOP = 160  # 10 ms
HOP_S = HOP / CREPE_SR
FMIN, FMAX = 65.0, 1100.0  # C2 to about C6
BATCH = 128  # frames per forward pass; bounds memory

Progress = Callable[[float], None]


def to_mono_16k(audio: np.ndarray, sr: int) -> np.ndarray:
    mono = audio.mean(axis=1) if audio.ndim == 2 else audio
    if sr != CREPE_SR:
        g = np.gcd(sr, CREPE_SR)
        mono = resample_poly(mono, CREPE_SR // g, sr // g)
    return np.ascontiguousarray(mono, dtype=np.float32)


def frame_rms_db(mono: np.ndarray, n_frames: int, win: int = 512) -> np.ndarray:
    """RMS level per analysis frame (frames centred on k * HOP)."""
    pad = win // 2
    x = np.pad(mono.astype(np.float64) ** 2, (pad, pad + HOP))
    csum = np.concatenate([[0.0], np.cumsum(x)])
    starts = np.arange(n_frames) * HOP
    starts = np.minimum(starts, len(x) - win)
    energy = (csum[starts + win] - csum[starts]) / win
    return 10.0 * np.log10(np.maximum(energy, 1e-12))


def track_pitch(
    mono16k: np.ndarray,
    progress: Progress | None = None,
    device: str | None = None,
    model: str = "tiny",
) -> tuple[np.ndarray, np.ndarray]:
    """CREPE pitch (Hz) and periodicity for every 10 ms frame.

    The audio is processed in 20 s blocks with 1 s of context on each side so
    memory stays flat and progress can be reported.

    The model is CREPE "tiny" on purpose. On this app's material (an isolated
    vocal, quantised to semitones) it matches "full", and it stays near 1 GB
    of RAM. "full" on the CPU needs about 10 GB at this batch size and minutes
    per song, so it must not become the fallback.
    """
    import torch
    import torchcrepe

    if device is None:
        device = "cuda" if torch.cuda.is_available() else "mps" if torch.backends.mps.is_available() else "cpu"

    n_frames = 1 + len(mono16k) // HOP
    f0 = np.zeros(n_frames, dtype=np.float32)
    per = np.zeros(n_frames, dtype=np.float32)
    block, ctx = 20 * CREPE_SR, 1 * CREPE_SR

    def run(chunk: np.ndarray, dev: str):
        audio = torch.from_numpy(chunk)[None]
        with torch.no_grad():
            pitch, periodicity = torchcrepe.predict(
                audio, CREPE_SR, HOP, FMIN, FMAX, model,
                decoder=torchcrepe.decode.viterbi,
                return_periodicity=True, batch_size=BATCH, device=dev, pad=True,
            )
        return pitch[0].float().cpu().numpy(), periodicity[0].float().cpu().numpy()

    for a in range(0, max(len(mono16k), 1), block):
        b = min(a + block, len(mono16k))
        lo, hi = max(0, a - ctx), min(len(mono16k), b + ctx)
        chunk = mono16k[lo:hi]
        if len(chunk) < 1024:
            chunk = np.pad(chunk, (0, 1024 - len(chunk)))
        try:
            p, q = run(chunk, device)
        except Exception:
            if device == "cpu":
                raise
            device = "cpu"  # an op missing on MPS: finish on the CPU
            p, q = run(chunk, device)
        # frames whose centre k * HOP falls in [a, b); a, lo are multiples of HOP
        k0 = a // HOP
        k1 = n_frames if b >= len(mono16k) else -(-b // HOP)
        first = k0 - lo // HOP
        n = min(k1 - k0, len(p) - first)
        f0[k0:k0 + n] = p[first:first + n]
        per[k0:k0 + n] = q[first:first + n]
        if progress:
            progress(b / max(len(mono16k), 1))
    return f0, per


def voiced_midi(f0: np.ndarray, periodicity: np.ndarray, rms_db: np.ndarray,
                enter: float = 0.5, stay: float = 0.3) -> np.ndarray:
    """MIDI pitch per frame, NaN where nobody is singing.

    A frame is voiced when CREPE is confident (with hysteresis, so held notes
    survive a dip in confidence) and the vocal stem is not near-silent, which
    removes the faint accompaniment that leaks into the stem between phrases.
    """
    per = np.copy(periodicity)
    if len(per) >= 3:  # 3-point median
        per[1:-1] = np.median(np.stack([periodicity[:-2], periodicity[1:-1], periodicity[2:]]), axis=0)
    loud = rms_db[np.isfinite(rms_db)]
    ref = np.percentile(loud, 95) if loud.size else -60.0
    gate = max(ref - 40.0, -62.0)

    voiced = np.zeros(len(f0), dtype=bool)
    on = False
    for i in range(len(f0)):
        ok_level = rms_db[i] > gate and f0[i] > 0
        on = ok_level and (per[i] >= stay if on else per[i] >= enter)
        voiced[i] = on
    midi = np.full(len(f0), np.nan, dtype=np.float64)
    midi[voiced] = 69.0 + 12.0 * np.log2(f0[voiced] / 440.0)
    return midi


def _runs(mask: np.ndarray) -> list[tuple[int, int]]:
    """[start, end) index pairs of the True runs in a boolean array."""
    if not mask.any():
        return []
    d = np.diff(np.concatenate([[0], mask.astype(np.int8), [0]]))
    return list(zip(np.flatnonzero(d == 1), np.flatnonzero(d == -1)))


def clean_contour(midi: np.ndarray, max_gap: int = 4, min_run: int = 6) -> np.ndarray:
    """Bridge dropouts of up to 40 ms and drop blips shorter than 60 ms."""
    out = midi.copy()
    voiced = np.isfinite(out)
    runs = _runs(voiced)
    for (_, e0), (s1, _) in zip(runs, runs[1:]):
        gap = s1 - e0
        if gap <= max_gap and abs(out[s1] - out[e0 - 1]) < 1.5:
            out[e0:s1] = np.linspace(out[e0 - 1], out[s1], gap + 2)[1:-1]
    for s, e in _runs(np.isfinite(out)):
        if e - s < min_run:
            out[s:e] = np.nan
    return out


def estimate_tuning(midi: np.ndarray) -> tuple[float, float]:
    """How far the singing sits from A440 semitones, in semitones (-0.5..0.5).

    Returns (offset, strength). Strength near 0 means the deviations are
    spread evenly and the offset is meaningless.
    """
    p = midi[np.isfinite(midi)]
    if p.size < 50:
        return 0.0, 0.0
    # Use steady frames only: glides between notes carry no tuning information.
    full = np.where(np.isfinite(midi), midi, np.nan)
    d = np.abs(np.diff(full, prepend=np.nan))
    steady = full[np.isfinite(full) & (d < 0.08)]
    if steady.size < 50:
        steady = p
    ang = 2.0 * np.pi * (steady - np.round(steady))
    c, s = np.cos(ang).mean(), np.sin(ang).mean()
    return float(np.arctan2(s, c) / (2.0 * np.pi)), float(np.hypot(c, s))


def _viterbi_semitones(p: np.ndarray, switch_cost: float = 5.0) -> np.ndarray:
    """Best piecewise-constant semitone path through a pitch run.

    Cost per frame is the squared distance to the note (capped), plus a fixed
    cost every time the note changes. A detour one semitone away therefore
    has to last about 100 ms before it becomes its own note.
    """
    lo, hi = int(np.floor(p.min())) - 1, int(np.ceil(p.max())) + 1
    states = np.arange(lo, hi + 1, dtype=np.float64)
    emit = np.minimum((p[:, None] - states[None, :]) ** 2, 4.0)
    n, k = emit.shape
    cost = emit[0].copy()
    back = np.zeros((n, k), dtype=np.int32)
    for t in range(1, n):
        j = int(np.argmin(cost))
        jump = cost[j] + switch_cost
        stay = cost <= jump
        back[t] = np.where(stay, np.arange(k), j)
        cost = np.where(stay, cost, jump) + emit[t]
    path = np.empty(n, dtype=np.int32)
    path[-1] = int(np.argmin(cost))
    for t in range(n - 1, 0, -1):
        path[t - 1] = back[t, path[t]]
    return states[path].astype(np.int32)


def segment_notes(midi: np.ndarray, tuning: float = 0.0, min_note: int = 8) -> list[dict]:
    """Turn a cleaned contour into notes.

    Each note: s/e in seconds, m the MIDI note on the song's tuning grid,
    p the exact pitch to sing (m plus the tuning offset).
    """
    notes: list[dict] = []
    for s, e in _runs(np.isfinite(midi)):
        p = midi[s:e] - tuning
        path = _viterbi_semitones(p)
        # split the run where the note changes
        cuts = [0] + [i for i in range(1, len(path)) if path[i] != path[i - 1]] + [len(path)]
        segs = [[cuts[i], cuts[i + 1], int(path[cuts[i]])] for i in range(len(cuts) - 1)]
        # fold fragments shorter than 80 ms into the neighbour closest in pitch
        changed = True
        while changed and len(segs) > 1:
            changed = False
            for i, (a, b, m) in enumerate(segs):
                if b - a >= min_note:
                    continue
                left = segs[i - 1] if i > 0 else None
                right = segs[i + 1] if i + 1 < len(segs) else None
                pick = min((x for x in (left, right) if x is not None), key=lambda x: abs(x[2] - m))
                if pick is left:
                    left[1] = b
                else:
                    right[0] = a
                del segs[i]
                changed = True
                break
        merged: list[list[int]] = []
        for seg in segs:
            if merged and merged[-1][2] == seg[2]:
                merged[-1][1] = seg[1]
            else:
                merged.append(seg)
        for a, b, m in merged:
            if b - a < min_note:
                continue
            notes.append({
                "s": round(float((s + a) * HOP_S), 3),
                "e": round(float((s + b) * HOP_S), 3),
                "m": int(m),
                "p": round(float(m + tuning), 3),
            })
    return notes


def fix_octaves(notes: list[dict], mono16k: np.ndarray) -> list[dict]:
    """Correct notes the tracker placed an octave off, by looking at the spectrum.

    If a note really is at f, the spectrum has nothing at f/2, 3f/2, 5f/2.
    If the voice is actually an octave lower, those in-between partials are
    there (they are its odd harmonics). The reverse test catches notes tracked
    an octave too low: only the even partials of f are present.
    """
    n_fft = 4096
    freqs = np.fft.rfftfreq(n_fft, 1.0 / CREPE_SR)
    out = []
    for note in notes:
        a, b = int(note["s"] * CREPE_SR), int(note["e"] * CREPE_SR)
        mid, half = (a + b) // 2, min((b - a) // 2, n_fft // 2)
        seg = mono16k[max(0, mid - half):mid + half]
        if len(seg) < 800:
            out.append(note)
            continue
        spec = np.abs(np.fft.rfft(seg * np.hanning(len(seg)), n_fft))

        def amp(freq: float) -> float:
            if freq > CREPE_SR / 2 - 200:
                return 0.0
            lo, hi = np.searchsorted(freqs, [freq * 0.97, freq * 1.03])
            return float(spec[lo:max(hi, lo + 1)].max())

        f = 440.0 * 2.0 ** ((note["p"] - 69.0) / 12.0)
        at_f = sum(amp(k * f) for k in (1, 2, 3, 4))
        between = sum(amp(k * f / 2.0) for k in (1, 3, 5, 7))
        shift = 0
        if f / 2.0 >= FMIN and between > 0.35 * at_f:
            shift = -12
        elif 2.0 * f <= FMAX:
            odd = amp(f) + amp(3 * f) + amp(5 * f)
            even = amp(2 * f) + amp(4 * f) + amp(6 * f)
            if odd < 0.08 * even:
                shift = 12
        out.append({**note, "m": note["m"] + shift, "p": round(note["p"] + shift, 3)} if shift else note)
    return out


def drop_outliers(notes: list[dict]) -> list[dict]:
    """Remove short notes far outside the melody (octave errors)."""
    if len(notes) < 8:
        return notes
    pitches = np.array([n["m"] for n in notes], dtype=np.float64)
    dur = np.array([n["e"] - n["s"] for n in notes])
    order = np.argsort(pitches)
    cum = np.cumsum(dur[order]) / dur.sum()
    median = pitches[order][np.searchsorted(cum, 0.5)]
    return [n for n, d in zip(notes, dur) if abs(n["m"] - median) <= 14 or d >= 0.4]


def extract(
    vocals: np.ndarray,
    sr: int,
    progress: Progress | None = None,
    device: str | None = None,
    tuning_hint: tuple[float, float] | None = None,
) -> dict:
    """Vocal stem -> {"notes", "contour", "tuning_cents", ...}."""
    mono = to_mono_16k(vocals, sr)
    f0, per = track_pitch(mono, progress=progress, device=device)
    rms = frame_rms_db(mono, len(f0))
    midi = clean_contour(voiced_midi(f0, per, rms))

    tuning, strength = estimate_tuning(midi)
    source = "vocals"
    if tuning_hint is not None and tuning_hint[1] >= 0.35:
        tuning, strength, source = tuning_hint[0], tuning_hint[1], "instruments"
    elif strength < 0.2:
        tuning = 0.0
    if abs(tuning) < 0.06:  # within 6 cents of A440: call it standard
        tuning = 0.0

    tracked = segment_notes(midi, tuning)
    notes = fix_octaves(tracked, mono)
    for before, after in zip(tracked, notes):  # keep the displayed contour consistent
        if after["m"] != before["m"]:
            a, b = int(round(before["s"] / HOP_S)), int(round(before["e"] / HOP_S))
            midi[a:b] += after["m"] - before["m"]
    notes = drop_outliers(notes)
    # Contour for display at 20 ms steps; None where unvoiced.
    step = 2
    contour = [None if not np.isfinite(v) else round(float(v), 2) for v in midi[::step]]
    return {
        "notes": notes,
        "contour": contour,
        "contour_step": HOP_S * step,
        "tuning_cents": round(tuning * 100.0, 1),
        "tuning_source": source,
        "duration": round(len(mono) / CREPE_SR, 3),
    }


def write_midi(notes: list[dict], path: Path, title: str = "Melody") -> None:
    """Write the melody as a single-track MIDI file (120 bpm, so 1 beat = 0.5 s)."""
    import mido

    tpb, tempo = 480, 500000
    mid = mido.MidiFile(ticks_per_beat=tpb)
    track = mido.MidiTrack()
    mid.tracks.append(track)
    track.append(mido.MetaMessage("track_name", name=title[:60], time=0))
    track.append(mido.MetaMessage("set_tempo", tempo=tempo, time=0))
    track.append(mido.Message("program_change", program=53, time=0))  # voice oohs

    def ticks(seconds: float) -> int:
        return int(round(seconds * 1e6 / tempo * tpb))

    events = []
    for n in notes:
        events.append((ticks(n["s"]), 1, n["m"]))
        events.append((max(ticks(n["e"]), ticks(n["s"]) + 1), 0, n["m"]))
    events.sort(key=lambda ev: (ev[0], ev[1]))  # note-offs before note-ons at the same tick
    now = 0
    for t, on, m in events:
        m = int(min(127, max(0, m)))
        track.append(mido.Message("note_on" if on else "note_off", note=m, velocity=90 if on else 0, time=t - now))
        now = t
    mid.save(str(path))
