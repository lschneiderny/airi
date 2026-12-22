# The walk's hands

The gait turns the walking palm by a fit to capture (`WALK_HAND_FIT` in `@proj-airi/motion-driver-humanoid/locomotion`). `src/t2-3d/walk-hands/` holds the reading (`read.ts`) and the fit (`fit.ts`).

- **The hand's frame.** A hand is read from joint places alone, so a capture skeleton and an MMD rig read alike whatever their bone axes: the hand's line runs from the wrist to the middle finger's knuckle, its width from the little finger's knuckle to the index finger's, and the back of the hand is square to both. A trace without the four fingers' joints is not read.
- **Series.** `wristFlex` is the hand's bend toward the palm against the forearm and `wristDev` its bend toward the thumb.
  `twist` is the palm's turn about the forearm from the inside of the elbow's bend; it is held where the elbow is straighter than 10 degrees, which leaves it no reference.
  `palmBack` is how far the palm faces backward of the thigh, against the direction of travel;
  `palmDown` how far it faces the floor.
  `handFore` is the hand's line forward of straight down, and `handBend` that less the forearm's.
  `knuckles` and `middles` are the four fingers' mean bend at the knuckle and at the middle joint, `curl0` to `curl3` each finger's two together from the index, and `spread` the fan of the fingers, as `fingers` reads them.
- **Statistics.** Each series is read over the steady stretches of the walk with its turns left in, as [the walk's arms](walk-arms.md) are, with its `mean`, `range`, `stride`, `step`, `speed` and `residual`, and `at`, where in the stride after its own heel strike the once-a-stride sinusoid peaks.
  `above` is the size of the mean stride's sinusoids three and four times a stride, and `drift` how far each whole stride's mean wanders about the stretch's.
- **Sources.** The wrist and the palm have walking sources: the 14 everyday walks of 100STYLE and 12 LAFAN1 walks of five subjects, each through Daniel Holden's Geno retarget, which keeps the captured wrist.
  Neither keeps the fingers: both hold them still in one shape.
  The fingers have only standing and talking sources, the ZeroEGGS glove capture among them, so `walk-hands` prints the fingers of a walk beside the capture walks' still ones for reference only; how the fingers move with each step has no source.
- **The hanging hand.** `walk-hands hanging` reads the hand on every frame where the upper arm and the forearm each hang within 30 degrees of straight down, forward taken from the shoulder line, and prints each series' P10, median and P90 and its speed low-passed at 6 Hz. It reads a run or the standing and talking capture the same way, for the finger pose a walk may borrow.
- **Fit.** Each walk has one vote, and its value is the mean of its two hands. `palmBack` is the median of the walks' means, 21.446 degrees, with their P5 and P95, 7.297 and 46.336: every one of the six walkers turns the palm backward of the thigh. The gait turns the forearm in by it.
- **Turns.** How far the palm turns with each stride, and when, is the once-a-stride sinusoid of `palmBack` (`palm`), of `twist` (`forearm`) and of their difference (`arm`, what the upper arm turns), each timed in strides after the hand is furthest forward (`handFore`'s sinusoid).
  A walk's turn and its timing come from its steady stretches' sinusoids added together, so that the forearm's and the palm's can be subtracted; stretches that turn at different times read smaller together than each alone.
  Each walk's turn is the mean of its two hands; a turn's size is the median of the walks', and its lag their mean direction, with its agreement (1 for one lag, 0 for lags spread evenly).
  Added together, the palm turns 4.96 degrees (P5 1.66, P95 16.77), the forearm 2.20 (agreement 0.46, lag 0.174 stride) and the arm 6.10 (agreement 0.22, lag 0.487).
  Each stretch alone, the palm turns 7.54 degrees (P5 3.65, P95 17.11, `palmBack`'s `stride`).
  The gait turns the forearm and the upper arm by these, times the swing and the upper arm's own stride draw.
- **Fixture.** `fixtures/motion3d/walk-hands-v2.json` holds each walk's strides, step rate and both hands' statistics, the fit, and for each series and statistic the P5, P25, median, P75 and P95 of the walks.
  `fixtures/motion3d/walk-hands-clips.json` lists the walks.
  It names its datasets with their licences.
  Only derived statistics are committed.
  Write it with `pnpm lab:motion3d walk-hands fit --from <reference directory> --out <new fit.json>`. The tests in `src/t2-3d/walk-hands/fit.test.ts` hold the gait's constant equal to the fixture, and hold the fixture equal to a rebuild when `AIRI_QA_MOCAP_DIR` names the reference directory.
- **Reading a run.** `pnpm lab:motion3d walk-hands <walk run>...` prints every statistic of each hand of a headless walk beside the capture walks' spread, says whether the mean of the two hands is below, inside or above their P5 to P95, and prints the palm's facing and each turn with the stride beside the fit.
- **Judged.** `walk-form`'s `palm-facing` line (since version 13) passes when the mean of the two hands' `palmBack` lies inside the capture walks' P5 to P95, 7.3 to 46.3 degrees.
  Before the fit the walk held the rest's palm to the thigh, which reads about 6 degrees forward of it on Chisa and Ellen, below every capture walk.
  `palm-turns` (since version 14) passes when the palm's turn with each stride, read in each steady stretch alone, lies inside 3.65 to 17.11 degrees; before the fit it read 1.7 and 1.8 degrees on Chisa and Ellen.
  Its timing is printed and not judged, since the capture walks agree on it weakly.
  The wrist's motion and the fingers are printed by `walk-hands` and not judged.
