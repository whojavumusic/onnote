"""Note names, voice types, and how well a melody sits in a voice."""

from __future__ import annotations

import math
from typing import Iterable

NOTE_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"]
FLAT_NAMES = ["C", "Db", "D", "Eb", "E", "F", "Gb", "G", "Ab", "A", "Bb", "B"]


def midi_to_name(m: float) -> str:
    m = int(round(m))
    return f"{NOTE_NAMES[m % 12]}{m // 12 - 1}"


def name_to_midi(name: str) -> int:
    name = name.strip()
    letter, rest = name[0].upper(), name[1:]
    pc = {"C": 0, "D": 2, "E": 4, "F": 5, "G": 7, "A": 9, "B": 11}[letter]
    while rest and rest[0] in "#b":
        pc += 1 if rest[0] == "#" else -1
        rest = rest[1:]
    return 12 * (int(rest) + 1) + pc


def hz_to_midi(hz: float) -> float:
    return 69.0 + 12.0 * math.log2(hz / 440.0)


def midi_to_hz(m: float) -> float:
    return 440.0 * 2.0 ** ((m - 69.0) / 12.0)


def key_name(tonic: int, mode: str) -> str:
    """Conventional spelling: flats for flat keys."""
    major_flat = {1, 3, 5, 8, 10}  # Db Eb F Ab Bb
    minor_flat = {0, 2, 3, 5, 7, 10}  # Cm Dm Ebm Fm Gm Bbm
    flat = tonic in (major_flat if mode == "major" else minor_flat)
    return f"{(FLAT_NAMES if flat else NOTE_NAMES)[tonic % 12]} {mode}"


# Typical ranges as MIDI notes: full range (low, high) and the comfortable
# middle (tessitura) where most of a song should sit. These are starting
# points; the range test and practice history replace them with measurements.
VOICE_TYPES: dict[str, dict] = {
    "bass": {"label": "Bass", "low": 40, "high": 64, "comfort_low": 43, "comfort_high": 60},
    "baritone": {"label": "Baritone", "low": 43, "high": 67, "comfort_low": 47, "comfort_high": 64},
    "tenor": {"label": "Tenor", "low": 48, "high": 72, "comfort_low": 52, "comfort_high": 67},
    "alto": {"label": "Alto", "low": 53, "high": 77, "comfort_low": 57, "comfort_high": 72},
    "mezzo": {"label": "Mezzo-soprano", "low": 57, "high": 81, "comfort_low": 60, "comfort_high": 76},
    "soprano": {"label": "Soprano", "low": 60, "high": 84, "comfort_low": 64, "comfort_high": 79},
}


def default_profile(voice_type: str = "tenor") -> dict:
    v = VOICE_TYPES[voice_type]
    return {
        "voice_type": voice_type,
        "low": v["low"],
        "high": v["high"],
        "comfort_low": v["comfort_low"],
        "comfort_high": v["comfort_high"],
        "source": "voice type default",
    }


def closest_voice_type(low: int, high: int) -> str:
    mid = (low + high) / 2.0
    return min(VOICE_TYPES, key=lambda k: abs((VOICE_TYPES[k]["low"] + VOICE_TYPES[k]["high"]) / 2.0 - mid))


def histogram(notes: Iterable[dict]) -> dict[int, float]:
    """Seconds sung on each MIDI note."""
    h: dict[int, float] = {}
    for n in notes:
        h[n["m"]] = h.get(n["m"], 0.0) + (n["e"] - n["s"])
    return h


def weighted_percentile(hist: dict[int, float], q: float) -> int:
    total = sum(hist.values())
    if total <= 0:
        return 60
    acc = 0.0
    for m in sorted(hist):
        acc += hist[m]
        if acc >= q * total:
            return m
    return max(hist)


def range_stats(notes: list[dict]) -> dict:
    """Range of a melody, robust to a few stray notes.

    low/high ignore the outer 1% of singing time; tess_low/tess_high bound
    the middle 80%, which is where the singer spends the song.
    """
    hist = histogram(notes)
    if not hist:
        return {}
    return {
        "low": weighted_percentile(hist, 0.01),
        "high": weighted_percentile(hist, 0.99),
        "tess_low": weighted_percentile(hist, 0.10),
        "tess_high": weighted_percentile(hist, 0.90),
        "median": weighted_percentile(hist, 0.50),
        "abs_low": min(hist),
        "abs_high": max(hist),
        "sung_seconds": round(sum(hist.values()), 2),
    }


def fit_at(hist: dict[int, float], profile: dict, shift: int = 0) -> dict:
    """Share of singing time that is comfortable, a stretch, or out of range."""
    total = sum(hist.values())
    if total <= 0:
        return {"shift": shift, "comfortable": 0.0, "stretch": 0.0, "out": 0.0, "score": 0.0}
    comfortable = stretch = out = 0.0
    for m, dur in hist.items():
        p = m + shift
        if profile["comfort_low"] <= p <= profile["comfort_high"]:
            comfortable += dur
        elif profile["low"] <= p <= profile["high"]:
            stretch += dur
        else:
            out += dur
    comfortable, stretch, out = comfortable / total, stretch / total, out / total
    # Out-of-range time hurts five times as much as stretching does: one
    # unreachable chorus note ruins a song, a few high-ish notes do not.
    score = max(0.0, 1.0 - 0.3 * stretch - 1.5 * out)
    return {
        "shift": shift,
        "comfortable": round(comfortable, 4),
        "stretch": round(stretch, 4),
        "out": round(out, 4),
        "score": round(score, 4),
    }


def _candidates(hist: dict[int, float], profile: dict, max_shift: int) -> list[tuple[int, int, dict]]:
    """Every key change on offer: (semitones moved, octaves moved, fit)."""
    out = []
    for octave in (0, -1, 1):
        for semis in range(-max_shift, max_shift + 1):
            out.append((abs(semis), abs(octave), fit_at(hist, profile, 12 * octave + semis)))
    return out


def _smallest_near_best(candidates: list[tuple[int, int, dict]], slack: float) -> dict:
    """Among the changes within `slack` of the best score, the smallest:
    fewest semitones first, then fewest octaves."""
    top = max(c[2]["score"] for c in candidates)
    near = [c for c in candidates if c[2]["score"] >= top - slack]
    return min(near, key=lambda c: (c[0], c[1], -c[2]["score"]))[2]


def best_fit(hist: dict[int, float], profile: dict, max_shift: int = 6) -> dict:
    """Fit in the original key, and two answers to "which key should I sing it in?".

    A change is a number of semitones the audio moves (at most `max_shift`
    either way) plus whole octaves that only move the notes to aim for.

    best:  the recommendation. A song that already fits well is left alone;
           otherwise the smallest change within five points of the best one.
    ideal: where the song sits best in this range, even if the original key
           is already fine. This is what "Fit to my range" applies.
    """
    original = fit_at(hist, profile, 0)
    candidates = _candidates(hist, profile, max_shift)
    ideal = _smallest_near_best(candidates, 0.02)
    if original["out"] <= 0.01 and original["score"] >= 0.9:
        best = original
    else:
        best = _smallest_near_best(candidates, 0.05)
        if best["score"] - original["score"] < 0.05:
            best = original
    return {"original": original, "best": best, "ideal": ideal}


def describe_shift(shift: int) -> str:
    if shift == 0:
        return "original key"
    if shift % 12 == 0:
        n = abs(shift) // 12
        return f"{n} octave{'s' if n > 1 else ''} {'down' if shift < 0 else 'up'}"
    return f"{abs(shift)} semitone{'s' if abs(shift) > 1 else ''} {'down' if shift < 0 else 'up'}"


def range_similarity(a: dict[int, float], b: dict[int, float]) -> float:
    """Overlap of two melodies' pitch distributions, 0 to 1."""
    ta, tb = sum(a.values()), sum(b.values())
    if ta <= 0 or tb <= 0:
        return 0.0
    return sum(min(a.get(m, 0.0) / ta, b.get(m, 0.0) / tb) for m in set(a) | set(b))
