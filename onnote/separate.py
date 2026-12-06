"""Vocal extraction with Demucs (htdemucs).

The song is processed in 30 s blocks, which Demucs splits again into its own
7.8 s segments, so memory does not grow with song length and progress can be
reported. Runs on the Apple GPU (MPS) when available.
"""

from __future__ import annotations

import threading
from typing import Callable

import numpy as np

MODEL_NAME = "htdemucs"
MODEL_SR = 44100
BLOCK_S = 30.0
FADE_S = 1.0

_model = None
_lock = threading.Lock()


def _load():
    global _model
    with _lock:
        if _model is None:
            from demucs.pretrained import get_model

            model = get_model(MODEL_NAME)  # first call downloads about 80 MB
            model.eval()
            _model = model
    return _model


def pick_device() -> str:
    import torch

    if torch.cuda.is_available():
        return "cuda"
    return "mps" if torch.backends.mps.is_available() else "cpu"


def blockwise(mix, block: int, fade: int, fn, progress=None):
    """Apply `fn` to overlapping blocks of `mix` (channels, n) and cross-fade the joins."""
    import torch

    n = mix.shape[1]
    out = torch.zeros_like(mix)
    weight = torch.zeros(n)
    start = 0
    while start < n:
        end = min(n, start + block + fade)
        result = fn(mix[:, start:end])
        w = torch.ones(end - start)
        if start > 0:
            k = min(fade, end - start)
            w[:k] = torch.linspace(0.0, 1.0, fade)[:k]
        if end < n:
            w[-fade:] = torch.linspace(1.0, 0.0, fade)
        out[:, start:end] += result * w
        weight[start:end] += w
        if progress:
            progress(end / n)
        if end >= n:
            break
        start += block
    return out / weight.clamp(min=1e-6)


def separate_vocals(
    audio: np.ndarray,
    sr: int,
    progress: Callable[[float], None] | None = None,
    device: str | None = None,
) -> np.ndarray:
    """Return the vocal stem of `audio` (samples, 2), same shape and level.

    The accompaniment is simply `audio - vocals`.
    """
    import torch
    from demucs.apply import apply_model

    if sr != MODEL_SR:
        raise ValueError(f"expected {MODEL_SR} Hz audio, got {sr}")
    if audio.ndim != 2 or audio.shape[1] != 2:
        raise ValueError("expected stereo audio shaped (samples, 2)")

    model = _load()
    device = device or pick_device()
    vocal_index = model.sources.index("vocals")

    mix = torch.from_numpy(np.ascontiguousarray(audio.T))  # (2, n)
    ref = mix.mean(0)
    mean, std = float(ref.mean()), float(ref.std()) or 1.0
    mix = (mix - mean) / std

    def run(chunk, dev):
        with torch.no_grad():
            sources = apply_model(model, chunk[None], shifts=0, split=True, overlap=0.25,
                                  progress=False, device=dev)
        return sources[0, vocal_index].to("cpu", torch.float32)

    state = {"device": device}

    def run_with_fallback(chunk):
        try:
            return run(chunk, state["device"])
        except Exception:
            if state["device"] == "cpu":
                raise
            state["device"] = "cpu"  # an operation Demucs needs is missing on MPS
            return run(chunk, "cpu")

    out = blockwise(mix, int(BLOCK_S * sr), int(FADE_S * sr), run_with_fallback, progress)
    device = state["device"]
    out = out * std + mean
    if device == "mps":
        torch.mps.empty_cache()
    return np.ascontiguousarray(out.numpy().T, dtype=np.float32)


def unload() -> None:
    """Drop the model from memory (after a batch of songs)."""
    global _model
    with _lock:
        _model = None
    try:
        import torch

        if torch.backends.mps.is_available():
            torch.mps.empty_cache()
    except Exception:
        pass
