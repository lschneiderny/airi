# /// script
# requires-python = ">=3.12,<3.14"
# dependencies = ["torch==2.9.1", "numpy"]
#
# [[tool.uv.index]]
# name = "pytorch-cpu"
# url = "https://download.pytorch.org/whl/cpu"
# explicit = true
#
# [tool.uv.sources]
# torch = { index = "pytorch-cpu" }
# ///
"""Trains the autoregressive co-speech gesture generator that `lab:motion3d gesture-model generate` runs.

Reads the dataset `lab:motion3d gesture-model export` writes and writes weights in the layout
`packages/lab-tools/src/t2-3d/gesture-model/runtime.ts` reads. Each frame the model sees the voice inputs and its own
last pose (centred on the training mean) and predicts a Gaussian over the pose's change. Training is teacher forced,
with noise on the fed-back pose so the model learns to recover from its own drift. CPU only; seeded.

Usage: uv run packages/lab-tools/scripts/train-gesture-model.py <dataset directory> <weights.json> [--steps n]
"""

import argparse
import json
import math
import time
from pathlib import Path

import numpy as np
import torch
from torch import nn

HIDDEN = 192
LAYERS = 2
SEQUENCE = 240  # 4 s at 60 Hz, one gesture phrase or more
BATCH = 64
LEARNING_RATE = 1e-3
POSE_NOISE = 0.02  # noise on the fed-back pose: radians on the turns, unit-vector components on the arms
LOG_STD_RANGE = (-6.0, 2.0)
SEED = 20261130
CHECK_FRAMES = 30


def load(directory: Path):
    index = json.loads((directory / "index.json").read_text())
    width = len(index["voice"]) + len(index["pose"])
    clips = {"fit": [], "holdout": []}
    for clip in index["clips"]:
        rows = np.fromfile(directory / clip["file"], dtype="<f4").reshape(-1, width).astype(np.float64)
        clips[clip["split"]].append(rows)
    return index, clips


class Model(nn.Module):
    def __init__(self, inputs: int, pose: int):
        super().__init__()
        self.gru = nn.GRU(inputs, HIDDEN, num_layers=LAYERS, batch_first=True)
        self.head = nn.Linear(HIDDEN, 2 * pose)
        self.pose = pose

    def forward(self, x):
        out, _ = self.gru(x)
        y = self.head(out)
        return y[..., : self.pose], y[..., self.pose :].clamp(*LOG_STD_RANGE)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("dataset", type=Path)
    parser.add_argument("weights", type=Path)
    parser.add_argument("--steps", type=int, default=4000)
    args = parser.parse_args()
    torch.manual_seed(SEED)
    rng = np.random.default_rng(SEED)
    torch.set_num_threads(12)

    index, clips = load(args.dataset)
    voices = len(index["voice"])
    poses = len(index["pose"])
    fit_rows = np.concatenate(clips["fit"])
    pose_mean = fit_rows[:, voices:].mean(axis=0)

    def pairs(rows):
        """Inputs [voice_t, centred pose_{t-1}] and targets centred pose_t - centred pose_{t-1}."""
        centred = rows[:, voices:] - pose_mean
        x = np.concatenate([rows[1:, :voices], centred[:-1]], axis=1)
        return x, centred[1:] - centred[:-1]

    fit = [pairs(r) for r in clips["fit"]]
    held = [pairs(r) for r in clips["holdout"]]
    all_x = np.concatenate([x for x, _ in fit])
    all_d = np.concatenate([d for _, d in fit])
    input_mean, input_std = all_x.mean(axis=0), all_x.std(axis=0) + 1e-8
    delta_mean, delta_std = all_d.mean(axis=0), all_d.std(axis=0) + 1e-8
    noise_scale = np.concatenate([np.zeros(voices), np.full(poses, POSE_NOISE)]) / input_std

    def batch(source, count):
        xs, ds = [], []
        for _ in range(count):
            x, d = source[rng.integers(len(source))]
            start = rng.integers(0, len(x) - SEQUENCE)
            xs.append(x[start : start + SEQUENCE])
            ds.append(d[start : start + SEQUENCE])
        x = (np.stack(xs) - input_mean) / input_std
        d = (np.stack(ds) - delta_mean) / delta_std
        return torch.tensor(x, dtype=torch.float32), torch.tensor(d, dtype=torch.float32)

    def nll(mean, log_std, target):
        return (0.5 * ((target - mean) / log_std.exp()) ** 2 + log_std).mean()

    model = Model(voices + poses, poses)
    optimiser = torch.optim.Adam(model.parameters(), lr=LEARNING_RATE)
    schedule = torch.optim.lr_scheduler.CosineAnnealingLR(optimiser, args.steps)
    held_x, held_d = batch(held, 256)
    best, best_state, started = math.inf, None, time.time()
    for step in range(1, args.steps + 1):
        x, d = batch(fit, BATCH)
        x = x + torch.randn_like(x) * torch.tensor(noise_scale, dtype=torch.float32)
        mean, log_std = model(x)
        loss = nll(mean, log_std, d)
        optimiser.zero_grad()
        loss.backward()
        nn.utils.clip_grad_norm_(model.parameters(), 1.0)
        optimiser.step()
        schedule.step()
        if step % 200 == 0 or step == args.steps:
            with torch.no_grad():
                held_loss = nll(*model(held_x), held_d).item()
            if held_loss < best:
                best, best_state = held_loss, {k: v.clone() for k, v in model.state_dict().items()}
            print(f"STEP {step} fit={loss.item():.4f} heldout={held_loss:.4f} best={best:.4f} {time.time() - started:.0f}s", flush=True)

    model.load_state_dict(best_state)
    # A mean rollout over the start of a held-out clip, which the TypeScript runtime replays to prove it computes
    # the same network before it generates anything.
    check_voice = clips["holdout"][0][:CHECK_FRAMES, :voices]
    check_pose, check_log_std = [], []
    with torch.no_grad():
        pose, state = np.zeros(poses), None
        for t in range(CHECK_FRAMES):
            x = (np.concatenate([check_voice[t], pose]) - input_mean) / input_std
            out, state = model.gru(torch.tensor(x, dtype=torch.float32).view(1, 1, -1), state)
            y = model.head(out)[0, 0].double()
            mean = y[:poses].numpy()
            pose = pose + mean * delta_std + delta_mean
            check_pose.append((pose + pose_mean).tolist())
            check_log_std.append(y[poses:].clamp(*LOG_STD_RANGE).tolist())
    flat = lambda t: [float(v) for v in t.detach().reshape(-1)]
    weights = {
        "kind": "gesture-model",
        "version": 1,
        "voice": index["voice"],
        "pose": index["pose"],
        "hidden": HIDDEN,
        "inputMean": flat(torch.tensor(input_mean)),
        "inputStd": flat(torch.tensor(input_std)),
        "deltaMean": flat(torch.tensor(delta_mean)),
        "deltaStd": flat(torch.tensor(delta_std)),
        "poseMean": flat(torch.tensor(pose_mean)),
        "gru": [
            {
                "wih": flat(getattr(model.gru, f"weight_ih_l{layer}")),
                "whh": flat(getattr(model.gru, f"weight_hh_l{layer}")),
                "bih": flat(getattr(model.gru, f"bias_ih_l{layer}")),
                "bhh": flat(getattr(model.gru, f"bias_hh_l{layer}")),
            }
            for layer in range(LAYERS)
        ],
        "head": {"w": flat(model.head.weight), "b": flat(model.head.bias)},
        "logStdRange": list(LOG_STD_RANGE),
        "check": {"voice": check_voice.tolist(), "pose": check_pose, "logStd": check_log_std},
        "training": {
            "steps": args.steps,
            "sequence": SEQUENCE,
            "batch": BATCH,
            "poseNoise": POSE_NOISE,
            "seed": SEED,
            "heldoutNll": round(best, 5),
            "torch": torch.__version__,
        },
    }
    args.weights.write_text(json.dumps(weights) + "\n")
    print(f"WEIGHTS {args.weights} heldout_nll={best:.4f}")


if __name__ == "__main__":
    main()
