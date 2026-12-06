"""Synthetic test material with a known melody and key.

`voice()` is a small formant synth with vibrato and scooped onsets: enough
like singing for the pitch tracker, with exact ground truth. `backing()` is
a chord-and-bass loop in a known key.
"""

from __future__ import annotations

import numpy as np

SR = 44100

# (start s, duration s, MIDI note): an A-minor tune in a tenor range.
MELODY = [
    (0.50, 0.45, 57), (1.00, 0.45, 60), (1.50, 0.45, 64), (2.00, 0.90, 62),
    (3.00, 0.45, 60), (3.50, 0.45, 59), (4.00, 0.95, 57),
    (5.50, 0.40, 64), (5.90, 0.40, 65), (6.30, 0.60, 67), (7.00, 0.90, 69),
    (8.00, 0.45, 67), (8.50, 0.45, 65), (9.00, 0.95, 64),
    (10.50, 0.30, 60), (10.80, 0.30, 62), (11.10, 0.30, 64), (11.40, 0.55, 65),
    (12.00, 0.45, 64), (12.50, 0.45, 62), (13.00, 0.45, 60), (13.50, 0.45, 59),
    (14.00, 1.40, 57),
    (16.00, 0.45, 69), (16.50, 0.45, 67), (17.00, 0.45, 64), (17.50, 0.45, 62),
    (18.00, 1.50, 57),
]
DURATION = 20.0
KEY = (9, "minor")  # A minor


def voice(melody=MELODY, duration=DURATION, sr=SR, tuning_cents=0.0, vibrato=True, seed=0) -> np.ndarray:
    rng = np.random.default_rng(seed)
    out = np.zeros(int(duration * sr), dtype=np.float64)
    formants = [(700.0, 110.0, 1.0), (1150.0, 130.0, 0.6), (2600.0, 180.0, 0.25)]
    for start, dur, midi in melody:
        n = int(dur * sr)
        t = np.arange(n) / sr
        pitch = np.full(n, midi + tuning_cents / 100.0)
        pitch -= 1.2 * np.exp(-t / 0.025)  # scoop up into the note
        if vibrato and dur > 0.35:
            depth = 0.35 * np.clip((t - 0.18) / 0.2, 0.0, 1.0)  # +-35 cents, fades in
            pitch += depth * np.sin(2 * np.pi * 5.6 * t + rng.uniform(0, 6.28))
        f0 = 440.0 * 2.0 ** ((pitch - 69.0) / 12.0)
        phase = 2 * np.pi * np.cumsum(f0) / sr
        sig = np.zeros(n)
        for k in range(1, 40):
            fk = f0 * k
            if fk.max() > sr / 2 - 500:
                break
            gain = sum(a / (1.0 + ((fk - fc) / bw) ** 2) for fc, bw, a in formants) + 0.03
            sig += gain / k ** 0.5 * np.sin(k * phase)
        env = np.minimum(1.0, t / 0.03) * np.minimum(1.0, (dur - t) / 0.05)
        i0 = int(start * sr)
        out[i0:i0 + n] += sig * env
    out /= np.max(np.abs(out)) + 1e-9
    return (0.5 * out).astype(np.float32)


def backing(duration=DURATION, sr=SR, tuning_cents=0.0, seed=1) -> np.ndarray:
    """Am - F - C - G, one chord every 2 s, with bass and a noise hi-hat."""
    rng = np.random.default_rng(seed)
    chords = [(45, [57, 60, 64]), (41, [53, 57, 60]), (48, [55, 60, 64]), (43, [55, 59, 62])]
    out = np.zeros(int(duration * sr), dtype=np.float64)
    t_chord = np.arange(int(2.0 * sr)) / sr
    det = tuning_cents / 100.0

    def tone(midi, t, harmonics):
        f = 440.0 * 2.0 ** ((midi + det - 69.0) / 12.0)
        return sum(np.sin(2 * np.pi * f * k * t) / k for k in range(1, harmonics + 1))

    for i in range(int(duration // 2)):
        bass, triad = chords[i % 4]
        seg = 0.5 * tone(bass, t_chord, 4) * np.exp(-t_chord / 1.2)
        for m in triad:
            seg += 0.25 * tone(m, t_chord, 6) * np.exp(-t_chord / 1.5)
        seg *= np.minimum(1.0, t_chord / 0.01)
        i0 = i * len(t_chord)
        out[i0:i0 + len(seg)] += seg[: len(out) - i0]
    hat = rng.standard_normal(int(0.03 * sr)) * np.exp(-np.arange(int(0.03 * sr)) / (0.006 * sr))
    for beat in np.arange(0.0, duration - 0.1, 0.5):
        i0 = int(beat * sr)
        out[i0:i0 + len(hat)] += 0.15 * hat
    out /= np.max(np.abs(out)) + 1e-9
    return (0.4 * out).astype(np.float32)


def truth_frames(melody=MELODY, duration=DURATION, hop_s=0.01) -> np.ndarray:
    """MIDI note per 10 ms frame, 0 where silent."""
    frames = np.zeros(int(round(duration / hop_s)), dtype=np.int32)
    for start, dur, midi in melody:
        frames[int(round(start / hop_s)):int(round((start + dur) / hop_s))] = midi
    return frames


def notes_to_frames(notes: list[dict], duration=DURATION, hop_s=0.01) -> np.ndarray:
    frames = np.zeros(int(round(duration / hop_s)), dtype=np.int32)
    for n in notes:
        frames[int(round(n["s"] / hop_s)):int(round(n["e"] / hop_s))] = n["m"]
    return frames


def frame_agreement(truth: np.ndarray, est: np.ndarray, slack: int = 5) -> dict:
    """Pitch accuracy on sung frames and false-note rate on silent frames.

    `slack` frames at every note edge are ignored: onsets and releases are
    not sharp in real singing and the scoring in the app is tolerant there.
    """
    n = min(len(truth), len(est))
    truth, est = truth[:n], est[:n]
    edge = np.zeros(n, dtype=bool)
    change = np.flatnonzero(np.diff(truth) != 0) + 1
    for c in change:
        edge[max(0, c - slack):c + slack] = True
    sung, silent = (truth > 0) & ~edge, (truth == 0) & ~edge
    return {
        "pitch_accuracy": float((est[sung] == truth[sung]).mean()) if sung.any() else 0.0,
        "voicing_recall": float((est[sung] > 0).mean()) if sung.any() else 0.0,
        "false_notes": float((est[silent] > 0).mean()) if silent.any() else 0.0,
    }
