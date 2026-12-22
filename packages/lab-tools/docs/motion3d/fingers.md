# Fingers against human hands

```bash
pnpm lab:motion3d fingers [--model <finger model.json>] [--style <style>] <run dir>...
pnpm lab:motion3d fingers fit --from <reference directory> --out <finger model.json>
```

`fingers` reads a run's finger motion the way it reads a person's, and prints it beside the bands of a ZeroEGGS style. It never passes or fails anything, and nothing is tuned to move its bands.

- **The reading.** `src/t2-3d/fingers/read.ts` builds a palm frame from the hand joint and the four knuckles, so it needs no bone axes and reads a rig and a capture skeleton alike.
  Each finger's knuckle and middle joint read as signed hinge angles, positive toward the palm on both hands; the spread is the angle across the fan, index to little finger.
  The thumb is not read: the glove does not record it.
- **Features.** `src/t2-3d/fingers/features.ts` finds moves in the hand's speed (`MOVE` documents the thresholds) and reports moves per minute, the share of time still, speed, hold and move length, move size, how the fingers move together, how often a move starts with the wrist, and the closure's range, with the mean posture apart.
- **The human model.** `fingers fit` reads the 67 non-mirrored ZeroEGGS takes on the Geno skeleton (`geno-retarget/zeroeggs-retarget/bvh` in the NAS `dtuber-external/motion` folder), the only reference data with finger capture.
  It writes each style's bands (P10, P50, P90 over its hands), the rest shapes (k-means over still frames), the hand's synergies (principal components over every frame) and each style's move timing to `fixtures/motion3d/fingers-v1.json`, whose values the performer's `HAND_FIT` copies and a test holds equal.
  The data is CC BY-NC-ND 4.0; this fork is non-commercial, and only fitted numbers are committed.
- **Styles.** A run is read against `Still` when its scenario class is `idle` and against `Neutral` when it is `talk`; `--style` picks another. Still is the nearest the data has to an idle hand: no take holds a person standing without speaking.

The glove gives a finger's middle and last joints one value, so the reading cannot separate them, and the takes are one actor's.
