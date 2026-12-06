"""Lyrics for a song: looked up on LRCLIB (https://lrclib.net, a free and open
database of timed lyrics that needs no account), read from an .lrc file next to
the audio, or pasted in by the singer.

Looking a song up sends its title, artist, album and length to lrclib.net and
nothing else. Timed lyrics are only used when the matched recording has the
same length as the song here, because the timestamps belong to that recording.
"""

from __future__ import annotations

import json
import re
import time
import unicodedata
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

from . import __version__, library

API = "https://lrclib.net/api"
TIMEOUT_S = 8
SAME_RECORDING_S = 2.5     # a timed match must be this close in length
MAX_TEXT = 60_000          # characters accepted from a paste or a file

_STAMP = re.compile(r"\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]")
_TAG = re.compile(r"^\[([a-zA-Z#]+):(.*)\]$")
_WORD_STAMP = re.compile(r"<\d{1,3}:\d{1,2}(?:[.:]\d{1,3})?>")
# "(Remastered 2009)", "[Live]", " - Radio Edit", "feat. Someone": noise when searching
_EXTRAS = re.compile(r"\s*[\(\[][^\)\]]*[\)\]]|\s+-\s+.*$|\s+(feat|ft)\.?\s+.*$", re.IGNORECASE)


class LyricsError(Exception):
    pass


# ---------------------------------------------------------------- parsing

def parse(text: str) -> dict:
    """Pasted or file text to {"status", "lines"}: timed when it carries LRC timestamps."""
    text = text.replace("\r\n", "\n").replace("\r", "\n").strip()[:MAX_TEXT]
    timed: list[dict] = []
    plain: list[str] = []
    shift = 0.0
    for raw in text.split("\n"):
        line = raw.strip()
        tag = _TAG.match(line)
        if tag and not _STAMP.match(line):
            if tag.group(1).lower() == "offset":  # milliseconds; positive means the lyrics come earlier
                try:
                    shift = -float(tag.group(2).strip()) / 1000.0
                except ValueError:
                    pass
            continue
        stamps = []
        while True:
            m = _STAMP.match(line)
            if not m:
                break
            frac = m.group(3) or "0"
            stamps.append(int(m.group(1)) * 60 + int(m.group(2)) + int(frac) / 10 ** len(frac))
            line = line[m.end():].lstrip()
        words = _WORD_STAMP.sub("", line).strip()
        if stamps:
            timed.extend({"t": t, "text": words} for t in stamps)
        else:
            plain.append(words)
    if timed:
        timed.sort(key=lambda entry: entry["t"])
        lines = [{"t": round(max(0.0, entry["t"] + shift), 2), "text": entry["text"]} for entry in timed]
        if any(entry["text"] for entry in lines):
            return {"status": "synced", "lines": lines}
    # untimed: keep verse breaks as single empty lines
    lines, blank = [], True
    for words in plain:
        if words or not blank:
            lines.append({"text": words})
        blank = not words
    while lines and not lines[-1]["text"]:
        lines.pop()
    return {"status": "plain" if lines else "none", "lines": lines}


# ---------------------------------------------------------------- lookup

def _http_json(path: str, params: dict):
    """One GET to LRCLIB. Returns the decoded body, or None for "not found". (Replaced in tests.)"""
    query = urllib.parse.urlencode({k: v for k, v in params.items() if v not in ("", None)})
    req = urllib.request.Request(f"{API}{path}?{query}", headers={
        "User-Agent": f"OnNote/{__version__} (local singing practice app)", "Accept": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=TIMEOUT_S) as res:  # noqa: S310 - fixed https host
            return json.loads(res.read().decode("utf-8", errors="replace"))
    except urllib.error.HTTPError as exc:
        if exc.code == 404:
            return None
        raise LyricsError(f"The lyrics service answered with an error ({exc.code}).") from exc
    except (OSError, ValueError) as exc:
        raise LyricsError("The lyrics service could not be reached. Check the internet connection.") from exc


def _fold(text: str) -> str:
    """Lower-case, without accents, punctuation or bracketed extras, for comparing names."""
    text = unicodedata.normalize("NFKD", _EXTRAS.sub("", text or "")).encode("ascii", "ignore").decode()
    return re.sub(r"[^a-z0-9]+", " ", text.lower()).strip()


def _first_artist(artist: str) -> str:
    return re.split(r",|;|&| feat\.? | ft\.? | x ", artist or "", maxsplit=1, flags=re.IGNORECASE)[0].strip()


def _from_record(rec: dict, duration: float) -> dict | None:
    """What one LRCLIB record offers for a song of this length."""
    if not isinstance(rec, dict):
        return None
    matched = {"title": rec.get("trackName") or "", "artist": rec.get("artistName") or "",
               "duration": rec.get("duration") or 0}
    if rec.get("instrumental"):
        return {"status": "none", "lines": [], "matched": matched, "instrumental": True}
    same_recording = abs(float(matched["duration"] or 0) - duration) <= SAME_RECORDING_S
    if rec.get("syncedLyrics") and same_recording:
        parsed = parse(rec["syncedLyrics"])
        if parsed["status"] == "synced":
            return {**parsed, "matched": matched}
    if rec.get("plainLyrics") or rec.get("syncedLyrics"):
        parsed = parse(_STAMP.sub("", rec.get("plainLyrics") or rec["syncedLyrics"]))
        if parsed["status"] == "plain":
            return {**parsed, "matched": matched}
    return None


def find(title: str, artist: str, album: str, duration: float) -> dict:
    """Best lyrics LRCLIB has for a song: timed if the same recording is there, else the words alone."""
    clean_title = _EXTRAS.sub("", title).strip() or title
    lead = _first_artist(artist)
    if lead:
        rec = _http_json("/get", {"track_name": title, "artist_name": lead, "album_name": album,
                                  "duration": round(duration)})
        got = _from_record(rec, duration) if rec else None
        if got and got["status"] == "synced":
            return got
    rows = _http_json("/search", {"track_name": clean_title, "artist_name": lead} if lead
                      else {"q": clean_title}) or []
    want_title, want_artist = _fold(title), _fold(lead)
    best, best_rank = None, None
    for rec in rows if isinstance(rows, list) else []:
        if _fold(rec.get("trackName", "")) != want_title:
            continue
        if want_artist and want_artist not in _fold(rec.get("artistName", "")) \
                and _fold(rec.get("artistName", "")) not in want_artist:
            continue
        got = _from_record(rec, duration)
        if not got:
            continue
        gap = abs(float(rec.get("duration") or 0) - duration)
        # without an artist to go on, only the same title at the same length is trusted
        if not want_artist and gap > SAME_RECORDING_S:
            continue
        rank = ({"synced": 0, "plain": 1, "none": 2}[got["status"]], gap)
        if best_rank is None or rank < best_rank:
            best, best_rank = got, rank
    return best or {"status": "none", "lines": []}


# ---------------------------------------------------------------- per song

def _path(song_id: str) -> Path:
    return library.song_dir(song_id) / "lyrics.json"


def _view(song_id: str, data: dict, **extra) -> dict:
    meta = library.get_song(song_id)
    return {"status": data.get("status", "none"), "lines": data.get("lines", []),
            "source": data.get("source", ""), "matched": data.get("matched"),
            "instrumental": bool(data.get("instrumental")),
            "offset_ms": int(meta.get("lyrics_offset_ms") or 0), **extra}


def _store(song_id: str, data: dict) -> None:
    _path(song_id).write_text(json.dumps(data, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    library.update_song(song_id, lyrics=data["status"])


def get(song_id: str, lookup: bool = True) -> dict:
    """The song's lyrics. The first time (and again after the song is renamed) they are looked up."""
    meta = library.get_song(song_id)
    path = _path(song_id)
    if path.exists():
        try:
            return _view(song_id, json.loads(path.read_text(encoding="utf-8")))
        except ValueError:
            path.unlink(missing_ok=True)
    if not lookup:
        return _view(song_id, {})
    return refresh(song_id, meta)


def refresh(song_id: str, meta: dict | None = None) -> dict:
    """Look the song up again, replacing whatever was stored."""
    meta = meta or library.get_song(song_id)
    try:
        found = find(meta["title"], meta.get("artist", ""), meta.get("album", ""), float(meta["duration"]))
    except LyricsError as exc:
        return _view(song_id, {}, error=str(exc))  # not stored: tried again next time
    data = {**found, "source": "lrclib", "looked_up_at": time.time()}
    _store(song_id, data)
    return _view(song_id, data)


def set_text(song_id: str, text: str, source: str = "you") -> dict:
    """Use lyrics the singer pasted (plain words, or LRC with timestamps). Empty text removes them."""
    data = {**parse(text), "source": source}
    _store(song_id, data)
    library.update_song(song_id, lyrics_offset_ms=0)
    return _view(song_id, data)


def forget_lookup(song_id: str) -> None:
    """After a song is renamed: drop looked-up lyrics so the next request searches under the new name."""
    path = _path(song_id)
    try:
        if path.exists() and json.loads(path.read_text(encoding="utf-8")).get("source") == "lrclib":
            path.unlink()
            library.update_song(song_id, lyrics=None, lyrics_offset_ms=0)
    except (ValueError, KeyError):
        path.unlink(missing_ok=True)


def read_sidecar(audio_path: Path) -> str | None:
    """Text of an .lrc file with the same name as the audio file, if there is one."""
    for ext in (".lrc", ".LRC"):
        side = audio_path.with_suffix(ext)
        try:
            if side.is_file() and side.stat().st_size <= MAX_TEXT * 4:
                return side.read_text(encoding="utf-8", errors="replace")
        except OSError:
            continue
    return None
