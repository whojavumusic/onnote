"""Song suggestions for a voice: every analysed song, with its measured fit."""

from __future__ import annotations

from . import library, music

def _label(fit: dict) -> str:
    score, out = fit["score"], fit["out"]
    if out <= 0.01 and score >= 0.9:
        return "great fit"
    if out <= 0.03 and score >= 0.8:
        return "good fit"
    if out <= 0.08:
        return "a stretch"
    return "out of range"


def song_fit(hist: dict[int, float], profile: dict) -> dict:
    fit = music.best_fit(hist, profile)
    best, original, ideal = fit["best"], fit["original"], fit["ideal"]
    return {
        "original": {**original, "label": _label(original)},
        "best": {**best, "label": _label(best), "how": music.describe_shift(best["shift"])},
        "ideal": {**ideal, "label": _label(ideal), "how": music.describe_shift(ideal["shift"])},
    }


def analysed(profile: dict) -> list[dict]:
    """Every analysed song with its measured fit, best first."""
    scores = library.best_scores()
    out = []
    for meta in library.list_songs():
        analysis = meta.get("analysis") or {}
        if meta["status"] != "done" or not analysis.get("has_melody"):
            continue
        hist = {int(k): v for k, v in analysis["hist"].items()}
        fit = song_fit(hist, profile)
        out.append({
            "id": meta["id"], "title": meta["title"], "artist": meta["artist"],
            "has_cover": meta.get("has_cover", False),
            "range": analysis["range"], "key": analysis["key"]["name"],
            "fit": fit, "practice": scores.get(meta["id"]),
        })
    out.sort(key=lambda s: (s["fit"]["best"]["score"], s["fit"]["original"]["score"]), reverse=True)
    return out


def similar(song_id: str, limit: int = 6) -> list[dict]:
    """Analysed songs whose melody sits in the same part of the range."""
    target = library.melody_hist(song_id)
    out = []
    for meta in library.list_songs():
        analysis = meta.get("analysis") or {}
        if meta["id"] == song_id or meta["status"] != "done" or not analysis.get("has_melody"):
            continue
        hist = {int(k): v for k, v in analysis["hist"].items()}
        out.append({
            "id": meta["id"], "title": meta["title"], "artist": meta["artist"],
            "range": analysis["range"], "similarity": round(music.range_similarity(target, hist), 3),
        })
    out.sort(key=lambda s: s["similarity"], reverse=True)
    return [s for s in out[:limit] if s["similarity"] >= 0.35]


def measured_range(min_seconds: float = 1.5, min_hit: float = 0.6) -> dict | None:
    """Lowest and highest notes the user has held in tune across practice sessions."""
    total: dict[int, list[float]] = {}
    sessions = library.list_sessions()
    for s in sessions:
        for midi, stat in (s.get("by_pitch") or {}).items():
            entry = total.setdefault(int(midi), [0.0, 0.0])
            entry[0] += stat.get("total", 0.0)
            entry[1] += stat.get("hit", 0.0)
    good = sorted(m for m, (tot, hit) in total.items() if tot >= min_seconds and hit / tot >= min_hit)
    if len(good) < 3:
        return None
    return {"low": good[0], "high": good[-1], "sessions": len(sessions)}
