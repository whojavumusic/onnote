"""Local web server: the UI in onnote/static plus a JSON API.

Bound to 127.0.0.1 only. Requests are accepted only for this app's own
host name and, when they change anything, only from this app's own page, so
another website open in the browser cannot drive the app.
"""

from __future__ import annotations

import hashlib
import shutil
import tempfile
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, File, HTTPException, Request, UploadFile
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse, RedirectResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from . import __version__, audio_io, config, library, lyrics, music, pipeline, suggest

STATIC = Path(__file__).parent / "static"

CSP = "; ".join([
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    "media-src 'self' blob:",
    "connect-src 'self'",
    "worker-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'none'",
])


@asynccontextmanager
async def lifespan(_: FastAPI):
    pipeline.resume_pending()  # songs that were mid-analysis when the app last closed
    yield


app = FastAPI(title="OnNote", version=__version__, lifespan=lifespan,
              docs_url=None, redoc_url=None, openapi_url=None)


@app.middleware("http")
async def guard(request: Request, call_next):
    host = request.headers.get("host", "")
    allowed_hosts = {f"127.0.0.1:{config.PORT}", f"localhost:{config.PORT}"}
    if host not in allowed_hosts:
        return JSONResponse({"detail": "Unknown host."}, status_code=400)
    if host.startswith("localhost"):  # one origin, so the browser keeps one set of preferences
        return RedirectResponse(f"{config.origin()}{request.url.path}")
    if request.method not in ("GET", "HEAD", "OPTIONS"):
        origin = request.headers.get("origin")
        if origin != config.origin():
            return JSONResponse({"detail": "Cross-site request refused."}, status_code=403)
    response = await call_next(request)
    response.headers["Content-Security-Policy"] = CSP
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["Referrer-Policy"] = "no-referrer"
    # Always revalidate: UI files change between versions and stems change on re-analysis.
    response.headers["Cache-Control"] = "no-cache"
    return response


@app.exception_handler(audio_io.AudioError)
async def audio_error(_: Request, exc: audio_io.AudioError):
    return JSONResponse({"detail": str(exc)}, status_code=400)


# ------------------------------------------------------------------ pages

@app.get("/", response_class=HTMLResponse)
def index():
    return (STATIC / "index.html").read_text(encoding="utf-8")


# ------------------------------------------------------------------ songs

def _song_view(meta: dict, profile: dict, scores: dict) -> dict:
    view = dict(meta)
    view["progress"] = pipeline.progress_of(meta["id"])
    view["practice"] = scores.get(meta["id"])
    analysis = meta.get("analysis") or {}
    if meta["status"] == "done" and analysis.get("has_melody"):
        hist = {int(k): v for k, v in analysis["hist"].items()}
        view["fit"] = suggest.song_fit(hist, profile)
    return view


def _require_song(song_id: str) -> dict:
    try:
        return library.get_song(song_id)
    except KeyError:
        raise HTTPException(404, "That song is no longer in the library.") from None


@app.get("/api/state")
def state():
    return {
        "version": __version__,
        "profile": library.get_profile(),
        "profiles": library.list_profiles()["profiles"],
        "voice_types": music.VOICE_TYPES,
        "data_folder": str(config.home()),
    }


@app.get("/api/songs")
def songs():
    profile, scores = library.get_profile(), library.best_scores()
    return [_song_view(m, profile, scores) for m in library.list_songs()]


@app.get("/api/songs/{song_id}")
def song(song_id: str):
    return _song_view(_require_song(song_id), library.get_profile(), library.best_scores())


def _title_from_filename(name: str) -> tuple[str, str]:
    stem = Path(name).stem.replace("_", " ").strip()
    if " - " in stem:  # "Artist - Title"
        artist, title = stem.split(" - ", 1)
        return title.strip(), artist.strip()
    return stem, ""


def _file_digest(path: Path) -> str:
    """Fingerprint of a file's bytes, so the same recording is recognised whatever it gets called."""
    h = hashlib.sha1()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def _add_file(path: Path, original_name: str, link: bool = False) -> dict:
    """Register an audio file as a song and queue it for analysis."""
    info = audio_io.probe(path)
    title, artist = _title_from_filename(original_name)
    title, artist = info["title"] or title, info["artist"] or artist
    digest = _file_digest(path)
    for existing in library.list_songs():
        same_file = existing.get("source_digest") == digest
        same_tags = (existing["title"].lower(), existing["artist"].lower()) == (title.lower(), artist.lower()) \
            and abs(existing["duration"] - info["duration"]) < 1.5
        if same_file or same_tags:
            return {"skipped": True, "title": existing["title"], "id": existing["id"]}
    meta = library.create_song(title, artist, info["album"], info["duration"], Path(original_name).suffix or ".audio")
    meta = library.update_song(meta["id"], source_digest=digest)
    d = library.song_dir(meta["id"])
    dest = d / meta["source"]
    if link:
        try:
            dest.symlink_to(path.resolve())
        except OSError:  # Windows allows links only in developer mode: keep a copy instead
            shutil.copy2(path, dest)
    else:
        shutil.move(str(path), dest)
    if info["has_cover"] and audio_io.extract_cover(dest, d / "cover.jpg"):
        meta = library.update_song(meta["id"], has_cover=True)
    pipeline.enqueue(meta["id"])
    return meta


@app.post("/api/songs/upload")
async def upload(files: list[UploadFile] = File(...)):
    added, skipped, failed = [], [], []
    for f in files:
        name = Path(f.filename or "audio").name
        if Path(name).suffix.lower() not in config.AUDIO_EXTS:
            failed.append({"name": name, "error": "Not an audio file."})
            continue
        with tempfile.NamedTemporaryFile(delete=False, dir=config.home(), suffix=Path(name).suffix) as tmp:
            shutil.copyfileobj(f.file, tmp)
            tmp_path = Path(tmp.name)
        try:
            result = _add_file(tmp_path, name)
        except audio_io.AudioError as exc:
            failed.append({"name": name, "error": str(exc)})
            continue
        finally:
            tmp_path.unlink(missing_ok=True)
        (skipped if result.get("skipped") else added).append(result)
    return {"added": added, "skipped": skipped, "failed": failed}


class FolderImport(BaseModel):
    path: str


@app.post("/api/songs/import-folder")
def import_folder(body: FolderImport):
    folder = Path(body.path).expanduser()
    if not folder.is_dir():
        raise HTTPException(400, "That folder does not exist.")
    files = sorted(p for p in folder.rglob("*")
                   if p.is_file() and p.suffix.lower() in config.AUDIO_EXTS and not p.name.startswith("."))
    if not files:
        raise HTTPException(400, "No audio files in that folder.")
    if len(files) > 200:
        raise HTTPException(400, f"That folder has {len(files)} audio files. Import at most 200 at a time.")
    added, skipped, failed = [], [], []
    for path in files:
        try:
            result = _add_file(path, path.name, link=True)
        except audio_io.AudioError as exc:
            failed.append({"name": path.name, "error": str(exc)})
            continue
        if result.get("skipped"):
            skipped.append(result)
        else:
            added.append(result)
            words = lyrics.read_sidecar(path)  # "Song.lrc" next to "Song.mp3"
            if words:
                lyrics.set_text(result["id"], words, source="file")
    return {"added": added, "skipped": skipped, "failed": failed}


class SongPatch(BaseModel):
    title: str | None = None
    artist: str | None = None
    lyrics_offset_ms: int | None = None


@app.patch("/api/songs/{song_id}")
def patch_song(song_id: str, body: SongPatch):
    _require_song(song_id)
    changes: dict = {}
    if body.title is not None and body.title.strip():
        changes["title"] = body.title.strip()[:200]
    if body.artist is not None:
        changes["artist"] = body.artist.strip()[:200]
    if body.lyrics_offset_ms is not None:
        changes["lyrics_offset_ms"] = max(-10000, min(10000, body.lyrics_offset_ms))
    meta = library.update_song(song_id, **changes)
    if "title" in changes or "artist" in changes:
        lyrics.forget_lookup(song_id)
        meta = library.get_song(song_id)
    return meta


@app.delete("/api/songs/{song_id}")
def delete_song(song_id: str):
    _require_song(song_id)
    library.delete_song(song_id)
    return {"ok": True}


@app.post("/api/songs/{song_id}/reanalyze")
def reanalyze(song_id: str):
    meta = _require_song(song_id)
    if not (library.song_dir(song_id) / meta["source"]).exists():
        raise HTTPException(400, "The original audio file has been moved or deleted.")
    pipeline.enqueue(song_id)
    return {"ok": True}


@app.get("/api/songs/{song_id}/melody")
def melody(song_id: str):
    _require_song(song_id)
    path = library.song_dir(song_id) / "melody.json"
    if not path.exists():
        raise HTTPException(404, "This song has not been analysed yet.")
    return FileResponse(path, media_type="application/json")


class LyricsText(BaseModel):
    text: str


@app.get("/api/songs/{song_id}/lyrics")
def song_lyrics(song_id: str):
    """Stored lyrics; the first time a song is opened they are looked up on lrclib.net."""
    _require_song(song_id)
    return lyrics.get(song_id)


@app.post("/api/songs/{song_id}/lyrics/lookup")
def song_lyrics_lookup(song_id: str):
    _require_song(song_id)
    return lyrics.refresh(song_id)


@app.put("/api/songs/{song_id}/lyrics")
def song_lyrics_put(song_id: str, body: LyricsText):
    _require_song(song_id)
    if len(body.text) > lyrics.MAX_TEXT:
        raise HTTPException(400, "That is too much text for one song.")
    return lyrics.set_text(song_id, body.text)


@app.get("/api/songs/{song_id}/midi")
def midi(song_id: str):
    meta = _require_song(song_id)
    path = library.song_dir(song_id) / "melody.mid"
    if not path.exists():
        raise HTTPException(404, "This song has not been analysed yet.")
    safe = "".join(c for c in meta["title"] if c.isalnum() or c in " -_").strip() or "melody"
    return FileResponse(path, media_type="audio/midi", filename=f"{safe}.mid")


@app.get("/api/songs/{song_id}/cover")
def cover(song_id: str):
    _require_song(song_id)
    path = library.song_dir(song_id) / "cover.jpg"
    if not path.exists():
        raise HTTPException(404, "No cover art.")
    return FileResponse(path, media_type="image/jpeg")


class Shift(BaseModel):
    semitones: int


@app.post("/api/songs/{song_id}/shift")
def shift(song_id: str, body: Shift):
    """Render the stems in another key (a few seconds; cached afterwards)."""
    meta = _require_song(song_id)
    if meta["status"] != "done":
        raise HTTPException(400, "This song has not been analysed yet.")
    try:
        pipeline.render_shift(song_id, body.semitones)
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from None
    return {"ok": True, "semitones": body.semitones}


@app.get("/api/songs/{song_id}/audio/{stem}/{semitones}")
def audio(song_id: str, stem: str, semitones: int):
    _require_song(song_id)
    if stem not in ("vocals", "instrumental"):
        raise HTTPException(404, "Unknown stem.")
    d = library.song_dir(song_id)
    path = d / (f"{stem}.flac" if semitones == 0 else f"{stem}_shift{semitones:+d}.flac")
    if not path.exists():
        raise HTTPException(404, "That audio has not been rendered yet.")
    return FileResponse(path, media_type="audio/flac")


@app.get("/api/songs/{song_id}/similar")
def similar(song_id: str):
    _require_song(song_id)
    return suggest.similar(song_id)


# ------------------------------------------------------------------ voice

@app.get("/api/profile")
def profile():
    return {"profile": library.get_profile(), "measured": suggest.measured_range()}


@app.put("/api/profile")
def put_profile(body: dict):
    try:
        return {"profile": library.save_profile(body), "measured": suggest.measured_range()}
    except (KeyError, ValueError, TypeError) as exc:
        raise HTTPException(400, f"Invalid range: {exc}") from None


class NewSinger(BaseModel):
    name: str
    voice_type: str = "tenor"


@app.post("/api/profiles")
def add_profile(body: NewSinger):
    try:
        return library.add_profile(body.name, body.voice_type)
    except ValueError as exc:
        raise HTTPException(400, str(exc).capitalize() + ".") from None


@app.post("/api/profiles/{profile_id}/activate")
def activate_profile(profile_id: str):
    try:
        return library.set_active_profile(profile_id)
    except KeyError:
        raise HTTPException(404, "That singer no longer exists.") from None


@app.delete("/api/profiles/{profile_id}")
def delete_profile(profile_id: str):
    try:
        library.delete_profile(profile_id)
    except KeyError:
        raise HTTPException(404, "That singer no longer exists.") from None
    except ValueError as exc:
        raise HTTPException(400, str(exc).capitalize() + ".") from None
    return {"profile": library.get_profile(), "profiles": library.list_profiles()["profiles"]}


@app.get("/api/sessions")
def sessions(song: str | None = None):
    return library.list_sessions(song)


@app.post("/api/sessions")
def add_session(body: dict):
    if not isinstance(body.get("song_id"), str) or not isinstance(body.get("score"), (int, float)):
        raise HTTPException(400, "A session needs a song and a score.")
    _require_song(body["song_id"])
    return library.add_session(body)


@app.get("/api/suggestions")
def suggestions():
    profile = library.get_profile()
    return {"profile": profile, "analysed": suggest.analysed(profile)}


app.mount("/static", StaticFiles(directory=STATIC), name="static")
