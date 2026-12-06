"""Song library on disk: one folder per song, plus profile, sessions, settings."""

from __future__ import annotations

import json
import os
import shutil
import threading
import time
import uuid
from pathlib import Path

from . import config, music

_lock = threading.RLock()


def _read(path: Path, default):
    for attempt in range(20):
        try:
            return json.loads(path.read_text(encoding="utf-8"))
        except (FileNotFoundError, json.JSONDecodeError):
            return default
        except PermissionError:  # Windows: the file is being replaced at this moment
            time.sleep(0.02 * (attempt + 1))
    return default


def replace_file(tmp: Path, path: Path) -> None:
    """Move a finished temporary file into place. On Windows this fails for as long as
    another request has the old file open, which is never more than a moment."""
    for attempt in range(40):
        try:
            tmp.replace(path)
            return
        except PermissionError:
            if attempt == 39:
                raise
            time.sleep(0.025 * (attempt + 1))


def _write(path: Path, data, private: bool = False) -> None:
    tmp = path.with_suffix(path.suffix + f".{threading.get_ident()}.tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    if private:
        os.chmod(tmp, 0o600)
    replace_file(tmp, path)


# ---------------------------------------------------------------- songs

def song_dir(song_id: str) -> Path:
    if not song_id.isalnum():
        raise KeyError(song_id)
    return config.songs_dir() / song_id


def create_song(title: str, artist: str | None, album: str | None, duration: float, source_ext: str) -> dict:
    song_id = uuid.uuid4().hex[:12]
    d = song_dir(song_id)
    d.mkdir(parents=True)
    meta = {
        "id": song_id,
        "title": title,
        "artist": artist or "",
        "album": album or "",
        "duration": round(duration, 2),
        "source": f"source{source_ext.lower()}",
        "has_cover": False,
        "status": "queued",
        "error": None,
        "analysis": None,
        "created_at": time.time(),
    }
    save_song(meta)
    return meta


def save_song(meta: dict) -> None:
    with _lock:
        _write(song_dir(meta["id"]) / "meta.json", meta)


def get_song(song_id: str) -> dict:
    meta = _read(song_dir(song_id) / "meta.json", None)
    if meta is None:
        raise KeyError(song_id)
    return meta


def update_song(song_id: str, **changes) -> dict:
    with _lock:
        meta = get_song(song_id)
        meta.update(changes)
        save_song(meta)
        return meta


def list_songs() -> list[dict]:
    songs = []
    for d in config.songs_dir().iterdir():
        meta = _read(d / "meta.json", None) if d.is_dir() else None
        if meta:
            songs.append(meta)
    songs.sort(key=lambda m: m.get("created_at", 0), reverse=True)
    return songs


def delete_song(song_id: str) -> None:
    with _lock:
        shutil.rmtree(song_dir(song_id), ignore_errors=True)


def melody_hist(song_id: str) -> dict[int, float]:
    """Seconds per MIDI note of a song's melody (from the stored analysis)."""
    meta = get_song(song_id)
    hist = (meta.get("analysis") or {}).get("hist") or {}
    return {int(k): float(v) for k, v in hist.items()}


# ---------------------------------------------------------------- singers

def _profiles() -> dict:
    """All voice profiles. The song library is shared; range and history are per singer."""
    data = _read(config.home() / "profiles.json", None)
    if not data or not data.get("profiles"):
        first = {"id": uuid.uuid4().hex[:8], "name": "Me", **music.default_profile("tenor")}
        data = {"active": first["id"], "profiles": [first]}
        _write(config.home() / "profiles.json", data)
    if data["active"] not in {p["id"] for p in data["profiles"]}:
        data["active"] = data["profiles"][0]["id"]
    return data


def list_profiles() -> dict:
    return _profiles()


def get_profile() -> dict:
    data = _profiles()
    return next(p for p in data["profiles"] if p["id"] == data["active"])


def _clean_range(profile: dict) -> dict:
    low, high = int(profile["low"]), int(profile["high"])
    if not (24 <= low < high <= 96):
        raise ValueError("range must be between C1 and C7 with low below high")
    c_low = min(max(int(profile.get("comfort_low", low)), low), high)
    c_high = min(max(int(profile.get("comfort_high", high)), c_low), high)
    voice_type = profile.get("voice_type")
    if voice_type not in music.VOICE_TYPES:
        voice_type = music.closest_voice_type(low, high)
    return {"voice_type": voice_type, "low": low, "high": high, "comfort_low": c_low, "comfort_high": c_high}


def save_profile(changes: dict) -> dict:
    """Update the active singer's name and range."""
    with _lock:
        data = _profiles()
        profile = next(p for p in data["profiles"] if p["id"] == data["active"])
        merged = {**profile, **{k: v for k, v in changes.items() if k != "id"}}
        if "voice_type" not in changes:
            merged.pop("voice_type", None)  # re-derive from the new range
        profile.update(_clean_range(merged))
        if isinstance(changes.get("name"), str) and changes["name"].strip():
            profile["name"] = changes["name"].strip()[:40]
        profile["source"] = str(changes.get("source", "set by hand"))[:60]
        profile["updated_at"] = time.time()
        _write(config.home() / "profiles.json", data)
        return profile


def add_profile(name: str, voice_type: str) -> dict:
    if voice_type not in music.VOICE_TYPES:
        raise ValueError("unknown voice type")
    name = name.strip()[:40]
    if not name:
        raise ValueError("a singer needs a name")
    with _lock:
        data = _profiles()
        profile = {"id": uuid.uuid4().hex[:8], "name": name, **music.default_profile(voice_type)}
        data["profiles"].append(profile)
        data["active"] = profile["id"]
        _write(config.home() / "profiles.json", data)
        return profile


def set_active_profile(profile_id: str) -> dict:
    with _lock:
        data = _profiles()
        if profile_id not in {p["id"] for p in data["profiles"]}:
            raise KeyError(profile_id)
        data["active"] = profile_id
        _write(config.home() / "profiles.json", data)
        return get_profile()


def delete_profile(profile_id: str) -> None:
    with _lock:
        data = _profiles()
        if profile_id not in {p["id"] for p in data["profiles"]}:
            raise KeyError(profile_id)
        if len(data["profiles"]) == 1:
            raise ValueError("the last singer cannot be removed")
        data["profiles"] = [p for p in data["profiles"] if p["id"] != profile_id]
        if data["active"] == profile_id:
            data["active"] = data["profiles"][0]["id"]
        _write(config.home() / "profiles.json", data)
        sessions = [s for s in _read(config.home() / "sessions.json", []) if s.get("profile_id") != profile_id]
        _write(config.home() / "sessions.json", sessions)


# ---------------------------------------------------------------- sessions

def list_sessions(song_id: str | None = None) -> list[dict]:
    """Practice sessions of the active singer."""
    active = _profiles()["active"]
    sessions = [s for s in _read(config.home() / "sessions.json", []) if s.get("profile_id") == active]
    if song_id:
        sessions = [s for s in sessions if s.get("song_id") == song_id]
    return sessions


def add_session(session: dict) -> dict:
    with _lock:
        sessions = _read(config.home() / "sessions.json", [])
        session = {**session, "id": uuid.uuid4().hex[:10], "at": time.time(),
                   "profile_id": _profiles()["active"]}
        sessions.append(session)
        _write(config.home() / "sessions.json", sessions[-5000:])
        return session


def best_scores() -> dict[str, dict]:
    """Best and latest score per song for the active singer."""
    out: dict[str, dict] = {}
    for s in list_sessions():
        entry = out.setdefault(s["song_id"], {"best": 0.0, "last": 0.0, "count": 0})
        entry["best"] = max(entry["best"], s.get("score", 0.0))
        entry["last"] = s.get("score", 0.0)
        entry["count"] += 1
    return out


# ---------------------------------------------------------------- settings

def get_settings() -> dict:
    return _read(config.home() / "settings.json", {})


def save_settings(settings: dict) -> None:
    with _lock:
        _write(config.home() / "settings.json", settings, private=True)
