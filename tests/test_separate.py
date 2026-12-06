"""Block-wise processing must be transparent: an identity model returns its input."""

import torch

from onnote import separate


def test_blockwise_identity_across_joins():
    torch.manual_seed(0)
    for n in (5_000, 30_000, 30_500, 31_001, 95_123):
        mix = torch.randn(2, n)
        calls = []
        out = separate.blockwise(mix, block=30_000, fade=1_000, fn=lambda c: c.clone(), progress=calls.append)
        assert torch.allclose(out, mix, atol=1e-5), n
        assert calls[-1] == 1.0
