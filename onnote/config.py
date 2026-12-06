"""Paths and constants. All user data lives under one folder."""

from __future__ import annotations

import os
import sys
from pathlib import Path

APP_NAME = "OnNote"
HOST = "127.0.0.1"
PORT = int(os.environ.get("ONNOTE_PORT", "8766"))

# Audio written for the browser player and read by the analysis stages.
STEM_SR = 44100
AUDIO_EXTS = {
    ".mp3", ".m4a", ".aac", ".flac", ".wav", ".aif", ".aiff", ".ogg", ".opus", ".wma", ".alac", ".mp4",
}


def _default_home() -> Path:
    if sys.platform == "darwin":
        return Path.home() / "Library" / "Application Support" / APP_NAME
    if sys.platform == "win32":
        return Path(os.environ.get("APPDATA") or Path.home() / "AppData" / "Roaming") / APP_NAME
    return Path(os.environ.get("XDG_DATA_HOME") or Path.home() / ".local" / "share") / APP_NAME


def home() -> Path:
    """Data folder. Override with ONNOTE_HOME (tests do)."""
    override = os.environ.get("ONNOTE_HOME")
    p = Path(override) if override else _default_home()
    p.mkdir(parents=True, exist_ok=True)
    return p


def songs_dir() -> Path:
    p = home() / "songs"
    p.mkdir(parents=True, exist_ok=True)
    return p


def origin() -> str:
    return f"http://{HOST}:{PORT}"

