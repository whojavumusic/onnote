"""Key and tuning of a song, estimated from the audio.

A chroma profile of the accompaniment plus the melody's own pitch classes,
matched against major and minor key profiles.
"""

from __future__ import annotations

import numpy as np
from scipy.signal import resample_poly

from .music import key_name

# Krumhansl-Kessler and Temperley (Kostka-Payne) key profiles, C as tonic.
_KK_MAJOR = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88]
_KK_MINOR = [6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17]
_T_MAJOR = [0.748, 0.060, 0.488, 0.082, 0.670, 0.460, 0.096, 0.715, 0.104, 0.366, 0.057, 0.400]
_T_MINOR = [0.712, 0.084, 0.474, 0.618, 0.049, 0.460, 0.105, 0.747, 0.404, 0.067, 0.133, 0.330]

_SR = 11025
_NFFT = 4096
_HOP = 2048


def _spectrogram(audio: np.ndarray, sr: int) -> tuple[np.ndarray, np.ndarray]:
    mono = audio.mean(axis=1) if audio.ndim == 2 else audio
    g = np.gcd(sr, _SR)
    x = resample_poly(mono.astype(np.float32), _SR // g, sr // g).astype(np.float32)
    if len(x) < _NFFT:
        x = np.pad(x, (0, _NFFT - len(x)))
    n = 1 + (len(x) - _NFFT) // _HOP
    idx = np.arange(_NFFT)[None, :] + _HOP * np.arange(n)[:, None]
    mag = np.abs(np.fft.rfft(x[idx] * np.hanning(_NFFT).astype(np.float32), axis=1))
    freqs = np.fft.rfftfreq(_NFFT, 1.0 / _SR)
    return mag, freqs


def estimate_tuning(audio: np.ndarray, sr: int) -> tuple[float, float]:
    """Offset of the instruments from A440 in semitones, and its strength (0..1)."""
    mag, freqs = _spectrogram(audio, sr)
    lo, hi = np.searchsorted(freqs, 200.0), np.searchsorted(freqs, 2000.0)
    m = mag[:, lo - 1:hi + 1]
    mid, left, right = m[:, 1:-1], m[:, :-2], m[:, 2:]
    peaks = (mid > left) & (mid >= right) & (mid > 0.1 * mid.max(axis=1, keepdims=True))
    if peaks.sum() < 100:
        return 0.0, 0.0
    # parabolic interpolation on log magnitude for sub-bin frequency
    la, lb, lc = (np.log(v[peaks] + 1e-9) for v in (left, mid, right))
    denom = la - 2 * lb + lc
    delta = np.where(np.abs(denom) > 1e-9, 0.5 * (la - lc) / denom, 0.0)
    rows, cols = np.nonzero(peaks)
    f = (cols + lo + delta) * (_SR / _NFFT)
    midi = 69.0 + 12.0 * np.log2(f / 440.0)
    w = mid[peaks]
    ang = 2.0 * np.pi * (midi - np.round(midi))
    c, s = np.average(np.cos(ang), weights=w), np.average(np.sin(ang), weights=w)
    return float(np.arctan2(s, c) / (2.0 * np.pi)), float(np.hypot(c, s))


def chroma(audio: np.ndarray, sr: int, tuning: float = 0.0) -> np.ndarray:
    """Average 12-bin chroma (C first) between C2 and C7."""
    mag, freqs = _spectrogram(audio, sr)
    keep = (freqs >= 65.0) & (freqs <= 2100.0)
    mag, freqs = mag[:, keep], freqs[keep]
    midi = 69.0 + 12.0 * np.log2(freqs / 440.0) - tuning
    nearest = np.round(midi)
    weight = np.cos(np.pi * (midi - nearest)) ** 2  # bins between semitones count less
    pcs = (nearest.astype(int) % 12)
    proj = np.zeros((len(freqs), 12), dtype=np.float32)
    proj[np.arange(len(freqs)), pcs] = weight
    frames = np.log1p(100.0 * mag / (mag.max() + 1e-9)) @ proj
    energy = frames.sum(axis=1)
    frames = frames[energy > 0.1 * np.median(energy[energy > 0])] if (energy > 0).any() else frames
    if len(frames) == 0:
        return np.zeros(12)
    frames = frames / (frames.sum(axis=1, keepdims=True) + 1e-9)
    return frames.mean(axis=0)


def _correlations(vec: np.ndarray) -> np.ndarray:
    """Correlation with all 24 keys: index = tonic for major, 12 + tonic for minor."""
    out = np.zeros(24)
    if vec.std() < 1e-9:
        return out
    for tonic in range(12):
        for j, profiles in enumerate(((_KK_MAJOR, _T_MAJOR), (_KK_MINOR, _T_MINOR))):
            r = [np.corrcoef(vec, np.roll(np.array(p), tonic))[0, 1] for p in profiles]
            out[12 * j + tonic] = float(np.mean(r))
    return out


def detect_key(audio: np.ndarray, sr: int, melody_hist: dict[int, float] | None = None,
               tuning: float = 0.0) -> dict:
    """Most likely key, with a confidence and the runner-up.

    `melody_hist` (seconds per MIDI note of the vocal line) is combined with
    the chroma of the audio; the melody often settles what the chords leave
    ambiguous.
    """
    scores = _correlations(chroma(audio, sr, tuning))
    if melody_hist:
        pcs = np.zeros(12)
        for m, dur in melody_hist.items():
            pcs[int(m) % 12] += dur
        if pcs.sum() > 0:
            scores = 0.6 * scores + 0.4 * _correlations(pcs)
    order = np.argsort(scores)[::-1]

    def describe(i: int) -> dict:
        tonic, mode = int(i % 12), ("major" if i < 12 else "minor")
        return {"tonic": tonic, "mode": mode, "name": key_name(tonic, mode), "score": round(float(scores[i]), 3)}

    best, second = describe(order[0]), describe(order[1])
    # A relative or parallel runner-up is the usual near-miss; treat it kindly.
    margin = scores[order[0]] - scores[order[1]]
    confidence = float(np.clip(0.5 * scores[order[0]] + 2.5 * margin, 0.0, 1.0))
    return {**best, "confidence": round(confidence, 2), "alternative": second, "source": "detected"}
