"""Zipformer v1 as the app's full model pack: audio [1, N] + audio_len -> log_probs + out_len.

    python3 export_zipformer_v1.py ICEFALL gurbani-zipformer-v1.pt zipformer-v1-ctc.fp32.onnx

ICEFALL is a checkout of k2-fsa/icefall; the weights are gurbani-zipformer-v1.pt from
Gurbani-AI-sevadaar/sttm-asr-zipformer-v1 (gated). Only the CTC head is exported. Each window is
heard whole (no chunk limit), as icefall's own ONNX export does. The log-mel features are inside
the ONNX: the same Kaldi-style ones as engine/stream.js. Needs torch, numpy and onnx.
"""
import contextlib
import math
import os
import sys
import types

import numpy as np
import torch
from torch import nn

SR, FRAME, WIN, NFFT, MELS = 16000, 160, 400, 512, 80
LEFT = (WIN - FRAME) // 2


def import_icefall(root):
    """The model code only. k2 is needed there for two activations, written out here."""

    def swoosh(offset, minus):
        return lambda x: torch.logaddexp(torch.zeros((), dtype=x.dtype), x - offset) - 0.08 * x - minus

    k2 = types.ModuleType("k2")
    k2.swoosh_l = k2.swoosh_l_forward = swoosh(4.0, 0.035)
    k2.swoosh_r = k2.swoosh_r_forward = swoosh(1.0, 0.313261687)
    utils = types.ModuleType("icefall.utils")
    utils.torch_autocast = lambda *a, **k: contextlib.nullcontext()
    sys.modules.update({"k2": k2, "icefall": types.ModuleType("icefall"), "icefall.utils": utils})
    sys.path.insert(0, os.path.join(root, "egs/librispeech/ASR/zipformer"))


class Fbank(nn.Module):
    """Kaldi log-mel, snip_edges=False, no dither."""

    def __init__(self):
        super().__init__()
        n = torch.arange(WIN, dtype=torch.float64)
        window = (0.5 - 0.5 * torch.cos(2 * math.pi * n / (WIN - 1))) ** 0.85
        # Mean removal, pre-emphasis, window and DFT as one matrix, applied as a convolution.
        eye = torch.eye(WIN, dtype=torch.float64)
        emphasis = eye.clone()
        emphasis[torch.arange(1, WIN), torch.arange(WIN - 1)] = -0.97
        emphasis[0, 0] = 1 - 0.97
        prepare = torch.diag(window) @ emphasis @ (eye - 1.0 / WIN)
        angle = 2 * math.pi * torch.arange(NFFT // 2, dtype=torch.float64)[:, None] * n[None] / NFFT
        dft = torch.cat([torch.cos(angle) @ prepare, torch.sin(angle) @ prepare])
        self.register_buffer("dft", dft.float()[:, None])
        lo, hi = (1127 * math.log(1 + f / 700) for f in (20, SR / 2 - 400))
        step = (hi - lo) / (MELS + 1)
        mel = 1127 * np.log(1 + np.arange(NFFT // 2) * SR / NFFT / 700)
        left = lo + np.arange(MELS)[:, None] * step
        weights = np.maximum(0, np.minimum((mel - left) / step, (left + 2 * step - mel) / step))
        self.register_buffer("mel", torch.tensor(weights, dtype=torch.float32))

    def forward(self, audio, audio_len):
        x = torch.cat([audio[:, :LEFT].flip(1), audio, audio[:, -WIN:].flip(1)], 1)
        z = nn.functional.conv1d(x[:, None], self.dft, stride=FRAME)
        power = z[:, : NFFT // 2] ** 2 + z[:, NFFT // 2 :] ** 2
        features = torch.matmul(power.transpose(1, 2), self.mel.t()).clamp(min=1.1920929e-7).log()
        frames = (audio.shape[1] + FRAME // 2) // FRAME
        return features[:, :frames], (audio_len + FRAME // 2) // FRAME


class Full(nn.Module):
    def __init__(self, weights):
        super().__init__()
        from scaling import ScheduledFloat
        from subsampling import Conv2dSubsampling
        from zipformer import Zipformer2

        self.fbank = Fbank()
        self.encoder_embed = Conv2dSubsampling(
            in_channels=MELS, out_channels=192, dropout=ScheduledFloat((0.0, 0.3), (20000.0, 0.1))
        )
        self.encoder = Zipformer2(
            output_downsampling_factor=2,
            downsampling_factor=(1, 2, 4, 8, 4, 2),
            num_encoder_layers=(2, 2, 3, 4, 3, 2),
            encoder_dim=(192, 256, 384, 512, 384, 256),
            encoder_unmasked_dim=(192, 192, 256, 256, 256, 192),
            query_head_dim=(32,),
            pos_head_dim=(4,),
            value_head_dim=(12,),
            pos_dim=48,
            num_heads=(4, 4, 4, 8, 4, 4),
            feedforward_dim=(512, 768, 1024, 1536, 1024, 768),
            cnn_module_kernel=(31, 31, 15, 15, 15, 31),
            causal=True,
            chunk_size=(-1,),
            left_context_frames=(-1,),
        )
        self.ctc_output = nn.Sequential(nn.Dropout(0.1), nn.Linear(512, 66), nn.LogSoftmax(-1))
        state = torch.load(weights, map_location="cpu", weights_only=True)["model"]
        missing = [k for k in self.load_state_dict(state, strict=False).missing_keys if "fbank" not in k]
        if missing:
            raise ValueError(f"not in the weights: {missing}")
        self.eval()

    def forward(self, audio, audio_len):
        x, lens = self.encoder_embed(*self.fbank(audio, audio_len))
        padding = torch.arange(x.shape[1])[None] >= lens[:, None]
        out, out_len = self.encoder(x.permute(1, 0, 2), lens, padding)
        return self.ctc_output(out.permute(1, 0, 2)), out_len


def main():
    icefall, weights, onnx_file = sys.argv[1:]
    import_icefall(icefall)
    from scaling_converter import convert_scaled_to_non_scaled

    model = Full(weights)
    convert_scaled_to_non_scaled(model, inplace=True, is_onnx=True)
    example = (torch.randn(1, 4 * SR) * 0.05, torch.tensor([4 * SR]))
    with torch.no_grad():
        torch.onnx.export(
            torch.jit.trace(model, example, check_trace=False),
            example,
            onnx_file,
            opset_version=17,
            input_names=["audio", "audio_len"],
            output_names=["log_probs", "out_len"],
            dynamic_axes={
                "audio": {0: "N", 1: "S"},
                "audio_len": {0: "N"},
                "log_probs": {0: "N", 1: "T"},
                "out_len": {0: "N"},
            },
            dynamo=False,
        )


if __name__ == "__main__":
    main()
