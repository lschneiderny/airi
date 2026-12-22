# Criterion reports

Six reports judge goal 3's criteria at criterion level, beside the gate. Their
rules and constants were fixed by the goal-3 plan before any gesture existed;
each prints its version and every constant with its source, writes
`<name>.json` and `<name>.txt` into the run directory (the first one when it
takes several), and exits 0 on PASS, 1 on FAIL and 2 on a usage error or an
unreadable input. Each runs as `pnpm lab:motion3d report <topic> <run>...`; the
topics are `gaze-order`, `gesture-timing`, `emotion-table`, `cue-body`,
`ownership`, `turn`, `pops`, `idle-acts`, `walk-form` and `rest`, and a
verdict file names its topic as its report. Reports that read `gate.json` need `lab:motion3d gate` first;
the gate's own verdict is never changed by them.

## `turn`

C003: a kinematic stroke apex inside speech, a trunk, neck, head and shoulder posture change after the ACT emotion cue above 20 pseudo-placebo times before it, and the gate verdict.

## Shared rules

The shared building blocks are in `src/t2-3d/reports/kinematics.ts`: the wrist
path in arm lengths, in the frame of the bone the shoulder hangs from
(`upperChest`, or `chest` on a rig without one); kinematic strokes bounded by
speed minima with at least 0.0146 arm lengths of travel (half of architecture
4a's smallest stroke, the frame form, at gain 0.5); the apex as the first speed
minimum within 300 ms at half the peak speed or less; and the pop classifier.
Known limits of these rules as fixed are recorded in the goal-3 unit M and M2
evidence. The stroke detector still fires on idle arm sway (16 to 23 strokes
per hand in 120 s on Chisa, 76 to 90 on Ellen) and counts 4a's own 0.015 A
post-stroke drift as a stroke, so its negative control fails and the rule is
reported as stopped, not tuned. Since version 3, `gesture-timing` counts only
apexes faster than the rig's idle, taken from companion idle runs: a headless
Chisa idle run yields about 9 idle apexes per 120 s, so judging a Chisa speak
run needs at least three 120 s idle seeds at the same commit. The pop classifier, sampled at 60 Hz, cannot
see a one-frame step of 2.3 degrees in the middle of a stroke of 150 ms or less
(in 110 ms strokes it misses 6 of 11 injected phases, in 150 ms strokes 5 of
11); it finds every such step in strokes of 200 and 250 ms. Every pops report
prints this limit. Pops cover the whole upper body and are charged to the bone that
stepped (see the `pops` row above). The arm corrector's 6 degree cap and its guard scan, the
known source of such steps, are counted in `summary.json` and required to be 0
by `gesture-timing` and `ownership`. `cue-body` version 3 averages each cue kind's events (unit M3 item 6), because a
per-event maximum over all below-neck bones regularly catches weight shifts and
arm sway. Version 4 adds a leave-one-out guard, because one large event could
carry the average, and uses the null's 99th percentile.
