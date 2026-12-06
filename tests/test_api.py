"""API tests. The vocal separator is replaced by a stub that returns the known
voice, so no Demucs model is loaded; everything after it is the real code."""

from __future__ import annotations

import io
import time

import numpy as np
import pytest
import soundfile as sf

from . import synth

ORIGIN = "http://127.0.0.1:8766"


@pytest.fixture(scope="module")
def client(tmp_path_factory):
    import os

    os.environ["ONNOTE_HOME"] = str(tmp_path_factory.mktemp("home"))
    from fastapi.testclient import TestClient

    from onnote import separate, server

    voice = synth.voice()

    def fake_separator(audio, sr, progress=None, device=None):
        if progress:
            progress(1.0)
        out = np.zeros_like(audio)
        n = min(len(voice), len(audio))
        out[:n] = voice[:n, None]
        return out

    separate.separate_vocals = fake_separator
    with TestClient(server.app, base_url=ORIGIN, headers={"Origin": ORIGIN}) as c:
        yield c


def _song_bytes() -> bytes:
    mix = np.stack([synth.voice() + synth.backing()] * 2, axis=1)
    buf = io.BytesIO()
    sf.write(buf, mix / np.abs(mix).max() * 0.9, synth.SR, format="WAV")
    return buf.getvalue()


def _wait_done(client, song_id, timeout=90):
    end = time.time() + timeout
    while time.time() < end:
        meta = client.get(f"/api/songs/{song_id}").json()
        if meta["status"] in ("done", "error"):
            return meta
        time.sleep(0.3)
    raise AssertionError("analysis did not finish")


@pytest.fixture(scope="module")
def song(client):
    r = client.post("/api/songs/upload", files=[("files", ("Tester - Little Tune.wav", _song_bytes(), "audio/wav"))])
    assert r.status_code == 200, r.text
    body = r.json()
    assert len(body["added"]) == 1 and not body["failed"]
    assert body["added"][0]["title"] == "Little Tune" and body["added"][0]["artist"] == "Tester"
    meta = _wait_done(client, body["added"][0]["id"])
    assert meta["status"] == "done", meta
    return meta


def test_state_defaults_to_tenor(client):
    s = client.get("/api/state").json()
    assert s["profile"]["voice_type"] == "tenor"
    assert "spotify" not in s


def test_upload_runs_the_pipeline(client, song):
    a = song["analysis"]
    assert a["key"]["name"] == "A minor"
    assert (a["range"]["abs_low"], a["range"]["abs_high"]) == (57, 69)
    assert a["n_notes"] == len(synth.MELODY)
    assert song["fit"]["original"]["label"] in ("great fit", "good fit")
    mel = client.get(f"/api/songs/{song['id']}/melody").json()
    assert len(mel["notes"]) == a["n_notes"] and len(mel["contour"]) > 900
    for stem in ("vocals", "instrumental"):
        r = client.get(f"/api/songs/{song['id']}/audio/{stem}/0")
        assert r.status_code == 200 and r.content[:4] == b"fLaC"
    r = client.get(f"/api/songs/{song['id']}/midi")
    assert r.status_code == 200 and r.content[:4] == b"MThd"


def test_duplicate_upload_is_skipped(client, song):
    r = client.post("/api/songs/upload", files=[("files", ("Tester - Little Tune.wav", _song_bytes(), "audio/wav"))])
    assert len(r.json()["skipped"]) == 1 and not r.json()["added"]


def test_non_audio_is_refused(client):
    r = client.post("/api/songs/upload", files=[("files", ("notes.txt", b"hello", "text/plain"))])
    assert r.json()["failed"][0]["error"] == "Not an audio file."
    r = client.post("/api/songs/upload", files=[("files", ("broken.mp3", b"not audio at all", "audio/mpeg"))])
    assert len(r.json()["failed"]) == 1


def test_key_change_render(client, song):
    assert client.get(f"/api/songs/{song['id']}/audio/vocals/-2").status_code == 404
    assert client.post(f"/api/songs/{song['id']}/shift", json={"semitones": -2}).status_code == 200
    r = client.get(f"/api/songs/{song['id']}/audio/vocals/-2")
    assert r.status_code == 200
    shifted, sr = sf.read(io.BytesIO(r.content), dtype="float32")
    from onnote import melody

    out = melody.extract(shifted, sr)
    assert sorted({n["m"] for n in out["notes"]}) == sorted({m - 2 for _, _, m in synth.MELODY})
    assert abs(len(shifted) / sr - synth.DURATION) < 0.05
    assert client.post(f"/api/songs/{song['id']}/shift", json={"semitones": 20}).status_code == 400


def test_profile_and_sessions(client, song):
    r = client.put("/api/profile", json={"low": 45, "high": 67, "comfort_low": 48, "comfort_high": 64,
                                         "source": "range test"})
    assert r.status_code == 200 and r.json()["profile"]["voice_type"] == "baritone"
    assert client.put("/api/profile", json={"low": 70, "high": 60}).status_code == 400
    # the same song now has notes above this narrower range, and a lower key should be suggested
    fit = client.get(f"/api/songs/{song['id']}").json()["fit"]
    assert fit["original"]["out"] > 0 and fit["best"]["shift"] < 0

    by_pitch = {str(m): {"total": 3.0, "hit": 2.7} for m in (57, 60, 62, 64)}
    r = client.post("/api/sessions", json={"song_id": song["id"], "score": 81.5, "by_pitch": by_pitch})
    assert r.status_code == 200
    assert client.get("/api/songs").json()[0]["practice"] == {"best": 81.5, "last": 81.5, "count": 1}
    assert client.get("/api/profile").json()["measured"] == {"low": 57, "high": 64, "sessions": 1}
    assert client.post("/api/sessions", json={"song_id": "nope", "score": 1}).status_code == 404
    client.put("/api/profile", json={"voice_type": "tenor", "low": 48, "high": 72, "comfort_low": 52, "comfort_high": 67})


def test_each_singer_has_their_own_range_and_history(client, song):
    me = client.get("/api/state").json()["profile"]
    assert me["name"] == "Me"
    other = client.post("/api/profiles", json={"name": "Asha", "voice_type": "soprano"}).json()
    state = client.get("/api/state").json()
    assert state["profile"]["id"] == other["id"] and len(state["profiles"]) == 2
    assert state["profile"]["low"] == 60
    # the new singer has no history, and the tenor tune is better an octave up for her
    assert client.get("/api/songs").json()[0]["practice"] is None
    assert client.get("/api/profile").json()["measured"] is None
    assert client.get(f"/api/songs/{song['id']}").json()["fit"]["best"]["shift"] > 0
    assert client.post("/api/profiles", json={"name": " ", "voice_type": "alto"}).status_code == 400
    # back to the first singer: history is intact
    assert client.post(f"/api/profiles/{me['id']}/activate").json()["name"] == "Me"
    assert client.get("/api/songs").json()[0]["practice"]["count"] == 1
    assert client.delete(f"/api/profiles/{other['id']}").status_code == 200
    assert client.delete(f"/api/profiles/{me['id']}").status_code == 400  # the last singer stays


def test_suggestions(client, song):
    s = client.get("/api/suggestions").json()
    assert [x["id"] for x in s["analysed"]] == [song["id"]]
    assert s["analysed"][0]["fit"]["best"]["how"] == "original key"
    assert client.get(f"/api/songs/{song['id']}/similar").json() == []


def test_import_folder_links_files_in_place(client, tmp_path):
    folder = tmp_path / "music" / "album"
    folder.mkdir(parents=True)
    mix = np.stack([synth.voice([(s, d, m - 3) for s, d, m in synth.MELODY]) + synth.backing()] * 2, axis=1)
    sf.write(str(folder / "Folder Band - Second Song.wav"), mix / np.abs(mix).max() * 0.9, synth.SR)
    (folder / "cover.txt").write_text("not audio")
    r = client.post("/api/songs/import-folder", json={"path": str(tmp_path / "music")})
    assert r.status_code == 200, r.text
    added = r.json()["added"]
    assert [a["title"] for a in added] == ["Second Song"]
    try:
        meta = _wait_done(client, added[0]["id"])
        # (the stubbed separator always returns the standard voice, so the melody is the standard one)
        assert meta["status"] == "done" and meta["analysis"]["n_notes"] == len(synth.MELODY)
        from onnote import library

        assert (library.song_dir(added[0]["id"]) / meta["source"]).is_symlink()  # the original is not copied
        assert client.get(f"/api/songs/{added[0]['id']}/similar").json()[0]["title"] == "Little Tune"
        assert client.post("/api/songs/import-folder", json={"path": str(tmp_path / "nowhere")}).status_code == 400
    finally:
        client.delete(f"/api/songs/{added[0]['id']}")


def test_requests_from_other_sites_are_refused(client):
    assert client.delete("/api/songs/whatever", headers={"Origin": "https://evil.example"}).status_code == 403
    assert client.get("/api/state", headers={"Host": "evil.example"}).status_code == 400


def test_delete(client, song):
    assert client.delete(f"/api/songs/{song['id']}").status_code == 200
    assert client.get(f"/api/songs/{song['id']}").status_code == 404
    assert client.get("/api/songs").json() == []
