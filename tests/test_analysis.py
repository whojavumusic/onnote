"""Melody, key, tuning and range checks on synthetic audio with known answers."""

from __future__ import annotations

import numpy as np
import pytest

from onnote import keydetect, melody, music

from . import synth


@pytest.fixture(scope="module")
def sung():
    return melody.extract(synth.voice(), synth.SR)


def test_melody_matches_ground_truth(sung):
    est = synth.notes_to_frames(sung["notes"])
    result = synth.frame_agreement(synth.truth_frames(), est)
    assert result["pitch_accuracy"] > 0.95, result
    assert result["voicing_recall"] > 0.95, result
    assert result["false_notes"] < 0.02, result


def test_one_note_per_sung_note(sung):
    # vibrato and scoops must not split notes or add neighbours
    assert abs(len(sung["notes"]) - len(synth.MELODY)) <= 2, len(sung["notes"])
    assert sung["tuning_cents"] == 0.0


def test_detuned_song_is_tracked_on_its_own_grid():
    out = melody.extract(synth.voice(tuning_cents=35.0), synth.SR)
    assert 25.0 <= out["tuning_cents"] <= 45.0, out["tuning_cents"]
    est = synth.notes_to_frames(out["notes"])
    assert synth.frame_agreement(synth.truth_frames(), est)["pitch_accuracy"] > 0.95
    assert all(abs(n["p"] - n["m"] - out["tuning_cents"] / 100.0) < 1e-6 for n in out["notes"])


def test_silence_gives_no_notes():
    quiet = (1e-4 * np.random.default_rng(0).standard_normal(synth.SR * 3)).astype(np.float32)
    assert melody.extract(quiet, synth.SR)["notes"] == []


def test_key_detection(sung):
    hist = music.histogram(sung["notes"])
    key = keydetect.detect_key(synth.backing(), synth.SR, hist)
    assert (key["tonic"], key["mode"]) == synth.KEY, key
    assert key["name"] == "A minor"


def test_instrument_tuning_estimate():
    offset, strength = keydetect.estimate_tuning(synth.backing(tuning_cents=-30.0), synth.SR)
    assert strength > 0.5
    assert -0.36 <= offset <= -0.24, offset
    offset, _ = keydetect.estimate_tuning(synth.backing(), synth.SR)
    assert abs(offset) < 0.04, offset


def test_midi_roundtrip(tmp_path, sung):
    import mido

    path = tmp_path / "melody.mid"
    melody.write_midi(sung["notes"], path)
    mid = mido.MidiFile(str(path))
    ons = [m for m in mid.tracks[0] if m.type == "note_on" and m.velocity > 0]
    assert [m.note for m in ons] == [n["m"] for n in sung["notes"]]
    assert abs(mid.length - sung["notes"][-1]["e"]) < 0.01


def test_range_and_fit(sung):
    stats = music.range_stats(sung["notes"])
    assert (stats["abs_low"], stats["abs_high"]) == (57, 69)
    tenor = music.default_profile("tenor")
    hist = music.histogram(sung["notes"])
    fit = music.best_fit(hist, tenor)
    assert fit["original"]["out"] == 0.0
    assert fit["best"]["shift"] == 0  # already sits in a tenor's range
    # the same tune is too high for a bass and should be moved down
    bass_fit = music.best_fit(hist, music.default_profile("bass"))
    assert bass_fit["best"]["shift"] < 0
    assert bass_fit["best"]["score"] > bass_fit["original"]["score"]


def test_fit_to_range_centres_a_song_that_already_fits():
    tenor = music.default_profile("tenor")              # comfortable E3..G4 (52..67)
    hist = {m: 1.0 for m in range(57, 70)}              # A3..A4: fits, but the top two notes are a stretch
    fit = music.best_fit(hist, tenor)
    assert fit["best"]["shift"] == 0                    # good enough: no change is recommended
    assert fit["ideal"]["shift"] == -2                  # but two down puts every note in the comfortable part
    assert fit["ideal"]["comfortable"] == 1.0
    centred = music.best_fit({m: 1.0 for m in range(54, 66)}, tenor)
    assert centred["ideal"]["shift"] == 0               # already centred: nothing to do
    # a soprano tune: an octave down is the recommendation; fully centred is two semitones further
    high = music.best_fit({m: 1.0 for m in range(69, 82)}, tenor)
    assert high["best"]["shift"] == -12
    assert high["ideal"]["shift"] == -14 and high["ideal"]["comfortable"] == 1.0


def test_note_names():
    assert music.midi_to_name(60) == "C4"
    assert music.name_to_midi("A4") == 69
    assert music.name_to_midi("Bb2") == 46
    assert music.key_name(10, "major") == "Bb major"
    assert music.describe_shift(-12) == "1 octave down"
    assert music.describe_shift(2) == "2 semitones up"


def test_octave_errors_are_corrected():
    # A formant-shifted voice makes the tracker jump an octave on a few notes;
    # the spectral check must bring them back.
    import pedalboard

    voice = synth.voice()
    shifted = pedalboard.time_stretch(voice[None, :], float(synth.SR), stretch_factor=1.0,
                                      pitch_shift_in_semitones=-2.0)[0]
    out = melody.extract(shifted, synth.SR)
    truth = synth.truth_frames([(s, d, m - 2) for s, d, m in synth.MELODY])
    result = synth.frame_agreement(truth, synth.notes_to_frames(out["notes"]))
    assert result["pitch_accuracy"] > 0.95, result
    assert max(n["m"] for n in out["notes"]) == 67


def test_fix_octaves_leaves_correct_notes_alone():
    mono = melody.to_mono_16k(synth.voice(), synth.SR)
    notes = [{"s": s, "e": s + d, "m": m, "p": float(m)} for s, d, m in synth.MELODY]
    assert melody.fix_octaves(notes, mono) == notes
    # the same notes labelled an octave too high or too low are pulled back
    for wrong in (12, -12):
        off = [{**n, "m": n["m"] + wrong, "p": n["p"] + wrong} for n in notes]
        fixed = melody.fix_octaves(off, mono)
        assert [n["m"] for n in fixed] == [n["m"] for n in notes], wrong


def test_audio_is_read_without_a_system_ffmpeg(tmp_path, monkeypatch):
    import soundfile as sf

    from onnote import audio_io

    wav = tmp_path / "Some Artist - A Title.wav"
    sf.write(str(wav), np.stack([synth.voice()[: synth.SR * 4]] * 2, axis=1), synth.SR)
    with_system = audio_io.probe(wav)
    monkeypatch.setenv("ONNOTE_BUNDLED_FFMPEG", "1")
    assert "imageio_ffmpeg" in audio_io._ffmpeg()          # the bundled binary is the one in use
    bundled = audio_io.probe(wav)
    assert abs(bundled["duration"] - 4.0) < 0.05 and abs(with_system["duration"] - 4.0) < 0.05
    audio = audio_io.decode(wav, 44100, 2)
    assert audio.shape == (synth.SR * 4, 2) and np.abs(audio).max() > 0.1
    (tmp_path / "notes.mp3").write_bytes(b"this is not audio")
    with pytest.raises(audio_io.AudioError):
        audio_io.probe(tmp_path / "notes.mp3")
