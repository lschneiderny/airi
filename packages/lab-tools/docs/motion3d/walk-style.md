# Walk style measures

`pnpm lab:motion3d report walk-style <run>...` (version 4) measures a walk's style; it judges nothing, records no verdict, and exits 0 once every run is measured.
Over steady straight walking (frames the gate reads as walking, horizontal root speed above 0.2 L/s as `gaitSteps` reads it, whose travel heading turns slower than 15 deg/s, less 0.5 s at each end, in spans of at least 3 s; version 4, before which the product's locomotion mode channel chose the frames) it prints speed, cadence, step length, bounce, pelvis twist, shoulder twist, pelvis list, step width, arm swing, elbow carry, trunk lean, head carriage, foot lift and knee swing, in leg lengths and degrees, each beside the range of acted human walking styles with its source (walk style plan, section 1).
Since version 3 it also prints the hand beside the ranges of the arm and hand plan's section 1: wrist carriage (mean extension) and its range within a stride, forearm roll (the range of upper-arm twist plus pronation within a stride, read where a rig's twist bones put it, so a rig without them shows pronation only), and the summed curl of the index and of the little finger.
Finger curl counts from the rig's own rest bend, as authored VMD keys do, so compare it within one rig.
Since version 2 the trunk lean is signed, positive forward, along the travel heading; version 1 read it unsigned, so a rig whose hip-to-neck line leans back at rest read a forward lean as less lean.
Compare trunk lean within one rig.
The ranges are the styles' spread, not targets.
Each run's `overrides` names every knob its trace source recorded, in the run recipe's order (`acts`, `walkStyle`, `mood`, `energy`, `pep`), exactly as recorded, or `none`. One run prints the long form with how each measure is read; several runs print one row per run, for example a mood sweep.
Each run gets `walk-style.json` and `walk-style.txt`.

## Walk style matrix

For visual review of the walk styles, run `walk` at each mood factor's end (valence and arousal at -1 and +1, tension at 1; tension 0 is the resting walk) and at low energy, each held for the whole run, and render each beside the neutral walk over its long first leg.
The left panel is the neutral walk and the right the corner, named by `--labels`; each header also names the held mood or energy.
The table compares the measures.
From the repository root, with `AIRI_QA_MMD_MODEL` set in the shell:

```bash
out=.temp/qa/walk-style-matrix
pnpm qa:motion3d run --model "$AIRI_QA_MMD_MODEL" --scenario walk --seed 1 --out "$out/neutral"
for corner in valence-low:--mood=-1,0,0.15 valence-high:--mood=1,0,0.15 arousal-low:--mood=0,-1,0.15 arousal-high:--mood=0,1,0.15 tension-high:--mood=0,0,1 energy-low:--energy=0.05; do
  pnpm qa:motion3d run --model "$AIRI_QA_MMD_MODEL" --scenario walk --seed 1 "${corner#*:}" --out "$out/${corner%%:*}"
  pnpm lab:motion3d clip "$out/neutral" --compare "$out/${corner%%:*}" --labels neutral,corner --model "$AIRI_QA_MMD_MODEL" --window 10:34 --out "$out/${corner%%:*}.webm"
done
pnpm lab:motion3d report walk-style "$out"/*/
```

The `qa:motion3d` scenario `walk-mood-arc` shows the same styles easing into one another while she walks; render it whole with `clip <run> --model <pmx> --out <file>`.
