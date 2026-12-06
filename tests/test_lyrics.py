"""Lyrics: parsing, choosing a match, and the API. The lyrics service is replaced by a stub."""

from __future__ import annotations

from onnote import lyrics

from .test_api import client, song  # noqa: F401 - the app with one analysed song

LRC = "[ar:Tester]\n[00:05.06] First line\n[00:09.50][01:10.00] Chorus\n[00:20.00]\n[00:21.5] <00:21.50>Word <00:22.00>timed\n"


def test_lrc_is_parsed_into_timed_lines():
    got = lyrics.parse(LRC)
    assert got["status"] == "synced"
    assert [(l["t"], l["text"]) for l in got["lines"]] == [
        (5.06, "First line"), (9.5, "Chorus"), (20.0, ""), (21.5, "Word timed"), (70.0, "Chorus")]
    assert lyrics.parse("[offset:500]\n[00:05.00] A")["lines"][0]["t"] == 4.5


def test_plain_text_keeps_verse_breaks():
    got = lyrics.parse("One\nTwo\n\n\nThree\n\n")
    assert got["status"] == "plain" and [l["text"] for l in got["lines"]] == ["One", "Two", "", "Three"]
    assert lyrics.parse("  \n")["status"] == "none"


def _service(records):
    def fake(path, params):
        if path == "/get":
            return next((r for r in records if r["trackName"] == params["track_name"]
                         and abs(r["duration"] - params["duration"]) <= 2), None)
        return records
    return fake


def test_timed_lyrics_need_the_same_recording(monkeypatch):
    records = [
        {"trackName": "Little Tune", "artistName": "Tester", "duration": 240, "syncedLyrics": "[00:01.00] live version", "plainLyrics": "live version"},
        {"trackName": "Little Tune (Remastered)", "artistName": "Tester & Friend", "duration": 181, "syncedLyrics": "[00:01.00] right one", "plainLyrics": "right one"},
        {"trackName": "Other", "artistName": "Tester", "duration": 180, "syncedLyrics": "[00:01.00] wrong song", "plainLyrics": "x"},
    ]
    monkeypatch.setattr(lyrics, "_http_json", _service(records))
    got = lyrics.find("Little Tune", "Tester, Someone", "", 180.0)
    assert got["status"] == "synced" and got["lines"][0]["text"] == "right one"
    # only a different-length version exists: the words are used, without times
    monkeypatch.setattr(lyrics, "_http_json", _service(records[:1]))
    got = lyrics.find("Little Tune", "Tester", "", 180.0)
    assert got["status"] == "plain" and got["lines"] == [{"text": "live version"}]
    # no artist to go on: a same-title song of another length is not trusted
    assert lyrics.find("Little Tune", "", "", 180.0)["status"] == "none"


def test_lyrics_api(client, song, monkeypatch):
    sid = song["id"]
    calls = []

    def fake(path, params):
        calls.append(path)
        return {"trackName": "Little Tune", "artistName": "Tester", "duration": song["duration"],
                "syncedLyrics": "[00:01.00] la la", "plainLyrics": "la la"} if path == "/get" else []

    monkeypatch.setattr(lyrics, "_http_json", fake)
    got = client.get(f"/api/songs/{sid}/lyrics").json()
    assert got["status"] == "synced" and got["lines"] == [{"t": 1.0, "text": "la la"}] and got["source"] == "lrclib"
    client.get(f"/api/songs/{sid}/lyrics")
    assert calls == ["/get"]  # stored: not looked up twice
    assert client.get(f"/api/songs/{sid}").json()["lyrics"] == "synced"

    assert client.patch(f"/api/songs/{sid}", json={"lyrics_offset_ms": -250}).json()["lyrics_offset_ms"] == -250
    assert client.get(f"/api/songs/{sid}/lyrics").json()["offset_ms"] == -250

    # text in any script survives the round trip (Windows would default to cp1252 without utf-8)
    hindi = client.put(f"/api/songs/{sid}/lyrics", json={"text": "तुम ही हो\nDéjà vu"}).json()
    assert [l["text"] for l in hindi["lines"]] == ["तुम ही हो", "Déjà vu"]
    assert [l["text"] for l in client.get(f"/api/songs/{sid}/lyrics").json()["lines"]] == ["तुम ही हो", "Déjà vu"]
    client.patch(f"/api/songs/{sid}", json={"artist": "Arijit Singh · अरिजीत"})
    assert client.get(f"/api/songs/{sid}").json()["artist"] == "Arijit Singh · अरिजीत"
    client.patch(f"/api/songs/{sid}", json={"artist": "Tester"})

    pasted = client.put(f"/api/songs/{sid}/lyrics", json={"text": "my own\nwords"}).json()
    assert pasted["status"] == "plain" and pasted["source"] == "you" and pasted["offset_ms"] == 0
    # renaming the song keeps pasted lyrics, but looked-up ones are searched again under the new name
    client.patch(f"/api/songs/{sid}", json={"title": "Little Tune"})
    assert client.get(f"/api/songs/{sid}/lyrics").json()["source"] == "you"
    assert client.post(f"/api/songs/{sid}/lyrics/lookup").json()["source"] == "lrclib"
    client.patch(f"/api/songs/{sid}", json={"title": "Little Tune"})
    n = len(calls)
    client.get(f"/api/songs/{sid}/lyrics")
    assert len(calls) > n

    def offline(path, params):
        raise lyrics.LyricsError("The lyrics service could not be reached. Check the internet connection.")

    monkeypatch.setattr(lyrics, "_http_json", offline)
    got = client.post(f"/api/songs/{sid}/lyrics/lookup").json()
    assert got["status"] == "none" and "could not be reached" in got["error"]
