# Gesture model

```bash
pnpm lab:motion3d gesture-model export --from <reference directory> --out <dataset directory>
uv run packages/lab-tools/scripts/train-gesture-model.py <dataset directory> <weights.json> [--steps n]
pnpm lab:motion3d gesture-model generate --weights <weights.json> --run <speak run dir> --out <directory> [--seed n] [--temperature t]
```

A learned co-speech gesture generator for the trunk, head and arms, kept in the lab until it reads closer to human talk than the performer does.
`export` writes the ZeroEGGS talk clips of the realism manifest as the trunk's and head's turns and each arm's upper-arm and forearm directions, which move continuously where the arm angles lock, with voice inputs that the app also has at runtime: the lip-sync mouth level (approximated from each recording's loudness) and Natural's speech-onset envelopes.
The `uv` script trains a two-layer GRU that reads the voice and its own last pose and predicts a Gaussian over the pose's change, teacher forced with noise on the fed-back pose; it runs on the CPU and is seeded.
It stores a check rollout with the weights;
`generate` replays it and refuses weights its runtime would compute differently.
`generate` drives the model with a stored run's voice level and reads the generated pose with `realism`, so the run and the generator answer the same speech.
Weights are not committed.
The generator's results and the decision on using it are in the [motion against human data ADR](../../../../docs/ai/adr/2026-11-30-motion-against-human-data.md).
