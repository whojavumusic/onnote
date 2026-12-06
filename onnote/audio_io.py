"""Decode any audio file with ffmpeg, write stems with soundfile.

ffmpeg comes from the system when installed and from the bundled imageio-ffmpeg
package otherwise, so the app needs nothing beyond its own Python packages.
"""

from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
from pathlib import Path

import numpy as np
import soundfile as sf


class AudioError(RuntimeError):
    pass


_EXTRA_PATH = "/opt/homebrew/bin:/usr/local/bin"


def _which(name: str) -> str | None:
    if os.environ.get("ONNOTE_BUNDLED_FFMPEG"):  # tests: behave like a computer with no ffmpeg installed
        return None
    return shutil.which(name) or shutil.which(name, path=_EXTRA_PATH)


def _ffmpeg() -> str:
    """The system ffmpeg if there is one, otherwise the copy that ships with the app."""
    path = _which("ffmpeg")
    if path:
        return path
    try:
        import imageio_ffmpeg

        return imageio_ffmpeg.get_ffmpeg_exe()
    except Exception as exc:  # noqa: BLE001
        raise AudioError("No ffmpeg was found. Start OnNote again to repair the installation.") from exc


def probe(path: Path) -> dict:
    """Duration and tags (title, artist, album) of an audio file."""
    ffprobe = _which("ffprobe")
    return _probe_ffprobe(ffprobe, path) if ffprobe else _probe_ffmpeg(path)


def _probe_ffprobe(ffprobe: str, path: Path) -> dict:
    out = subprocess.run(
        [ffprobe, "-v", "error", "-print_format", "json", "-show_format", "-show_streams", str(path)],
        capture_output=True,
        text=True,
    )
    if out.returncode != 0:
        raise AudioError(f"Could not read {path.name}: {out.stderr.strip()[:200]}")
    info = json.loads(out.stdout or "{}")
    fmt = info.get("format", {})
    streams = info.get("streams", [])
    if not any(s.get("codec_type") == "audio" for s in streams):
        raise AudioError(f"{path.name} has no audio stream")
    tags = {k.lower(): v for k, v in (fmt.get("tags") or {}).items()}
    for s in streams:  # ogg/opus keep tags on the stream
        for k, v in (s.get("tags") or {}).items():
            tags.setdefault(k.lower(), v)
    return {
        "duration": float(fmt.get("duration") or 0.0),
        "title": tags.get("title"),
        "artist": tags.get("artist") or tags.get("album_artist"),
        "album": tags.get("album"),
        "has_cover": any(s.get("codec_type") == "video" for s in streams),
    }


def _probe_ffmpeg(path: Path) -> dict:
    """The same facts read from what `ffmpeg -i` prints, for when there is no ffprobe."""
    out = subprocess.run([_ffmpeg(), "-hide_banner", "-nostdin", "-i", str(path)], capture_output=True)
    text = out.stderr.decode(errors="replace")
    if "Audio:" not in text:
        reason = "has no audio stream" if "Input #0" in text else "is not a readable audio file"
        raise AudioError(f"{path.name} {reason}")
    duration = 0.0
    m = re.search(r"Duration: (\d+):(\d+):(\d+(?:\.\d+)?)", text)
    if m:
        duration = int(m.group(1)) * 3600 + int(m.group(2)) * 60 + float(m.group(3))
    tags: dict[str, str] = {}
    for key, value in re.findall(r"^\s+(title|artist|album_artist|album)\s*:\s*(.+?)\s*$", text, flags=re.I | re.M):
        tags.setdefault(key.lower(), value)
    return {
        "duration": duration,
        "title": tags.get("title"),
        "artist": tags.get("artist") or tags.get("album_artist"),
        "album": tags.get("album"),
        "has_cover": "Video:" in text,
    }


def decode(path: Path, sr: int = 44100, channels: int = 2) -> np.ndarray:
    """Decode to float32, shape (samples, channels)."""
    cmd = [
        _ffmpeg(), "-v", "error", "-nostdin", "-i", str(path),
        "-vn", "-map", "0:a:0", "-ac", str(channels), "-ar", str(sr), "-f", "f32le", "-",
    ]
    out = subprocess.run(cmd, capture_output=True)
    if out.returncode != 0 or not out.stdout:
        raise AudioError(f"Could not decode {path.name}: {out.stderr.decode(errors='replace').strip()[:200]}")
    audio = np.frombuffer(out.stdout, dtype=np.float32)
    return audio.reshape(-1, channels).copy()


def extract_cover(path: Path, dest: Path) -> bool:
    """Save embedded cover art as a JPEG. Returns False when there is none."""
    out = subprocess.run(
        [_ffmpeg(), "-v", "error", "-nostdin", "-y", "-i", str(path), "-an", "-frames:v", "1",
         "-vf", "scale=600:600:force_original_aspect_ratio=decrease", str(dest)],
        capture_output=True,
    )
    return out.returncode == 0 and dest.exists() and dest.stat().st_size > 0


def write_flac(path: Path, audio: np.ndarray, sr: int) -> None:
    """Write 16-bit FLAC. Browsers decode it and it halves the disk use of WAV."""
    peak = float(np.max(np.abs(audio))) if audio.size else 0.0
    if peak > 1.0:
        audio = audio / peak
    sf.write(str(path), audio, sr, format="FLAC", subtype="PCM_16")


def read_audio(path: Path) -> tuple[np.ndarray, int]:
    audio, sr = sf.read(str(path), dtype="float32", always_2d=True)
    return audio, sr
