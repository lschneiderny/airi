# The walk's arms

The gait swings the arms by a fit to capture (`WALK_ARM_FIT` in `@proj-airi/motion-driver-humanoid/locomotion`). `src/t2-3d/walk-arms/fit.ts` holds the reading and the fit.

- **Against the chest.** The gait writes each arm against the chest, so the fit reads it there: the upper arm's flexion (`flex`), the elbow's bend (`elbow`), the upper arm's angle out from the side (`abduct`), and the clavicle's angle forward of straight out to the side (`clavicle`) and above it (`clavicleRise`).
  The first three come from the lab solver that turns a pose into the performer's channels (`CapturedSolver`).
  All five are angles between joints' places in the chest's frame and not a bone's own turn, so a capture skeleton that rests in a T pose and an MMD rig that rests in an A pose read alike.
  The clavicle's mean is how the skeleton is built, so only its swing compares.
  The capture skeleton's clavicle is 0.82 of its half shoulder width and Chisa's 0.89, so one degree at the clavicle moves the shoulder joint about as far on both.
- **In the world.** `upperFore`, `upperSide` and `forearmFore` are each segment's angle from straight down, along and across the direction of travel. They hold the trunk's own motion, so the difference between `upperFore` and `flex` is what the trunk adds to the swing a viewer sees. `chestFore` is that difference as a series of its own.
- **The wrist's path.** `handFore`, `handSide` and `handRise` are the wrist's offset from the shoulder joint in arm lengths. `handInSpace` is the wrist's place along the direction of travel about the body's average progress, in leg lengths, as [the walk's travel](walk-travel.md) reads a part: what a camera that moves with the walk shows.
- **Statistics.** Each series is read over every walking span of four strides or more without its first and last stride, with the stride counted from a heel strike of the arm's own side.
  Its mean stride is a least-squares fit of a mean, a linear drift and four sinusoids of the stride phase.
  `range` is how far the mean stride runs from its lowest to its highest, `frontShare` the share of that range above the mean, and `stride` and `step` the sizes of its sinusoids once and twice a stride.
  `change` is how much the size differs from one stride to the next as a share of the mean size: each stride's size is its projection on the mean stride, and `change` is the root mean square difference of consecutive strides' sizes over the square root of two.
  `speed` is the root mean square of the series' rate of change, with the series low-passed at 6 Hz as the gate low-passes a bone's activity.
  It takes in everything the series does, where `range` takes in only what repeats, and it grows with the cadence.
- **Form.** Three statistics take the size and the cadence out of a series, so a walk at another cadence reads like for like.
  `second` is the size of the mean stride's sinusoid twice a stride over its sinusoid once a stride.
  `shape` is the speed of the mean stride alone over the speed of one sinusoid a stride with the same range at the walk's cadence: 1 for a plain sinusoid, and more the more the mean stride has in it.
  `stray` is the speed of what does not repeat from stride to stride, over the same smooth swing's speed.
- **The elbow's second sinusoid.** `elbowSecond` is the elbow's sinusoid twice a stride as two parts, each over the size of its sinusoid once a stride: `inStep` peaks with that sinusoid, and `late` an eighth of a stride after it, or before it when negative.
  With `inStep` above 0 the elbow is bent for less of the stride than it is straight; with `late` below 0 the elbow also bends faster than it straightens, so it goes on straightening through the back swing.
  An elbow that does not bend reads none.
- **The chest's nod.** The chest pitches with each step and would carry a rigid arm with it.
  `counter` is the share of that pitch the upper arm takes out: the part of the flexion's sinusoid twice a stride that runs against `chestFore`'s, over its size.
  It is 1 for an arm that hangs still in the world while the chest nods, 0 for an arm that rides the chest, and below 0 for one that adds to the nod.
  A chest that pitches under a thousandth of a degree reads none.
- **The clavicle's rise.** `riseLag` is how far the clavicle's rise trails the upper arm's swing, in strides.
- **The elbow's lag.** How far the elbow's bend trails the upper arm's swing, in strides: the difference of the two series' sinusoids once a stride.
- **Fit.** Each style of the 14 everyday 100STYLE walks has one vote, and a style's value is the mean of its two arms.
  A size, a share or a part of the elbow's second sinusoid is the median of the styles' values, and a lag is the mean direction of their lags around the stride.
  The fit holds the upper arm's swing, the elbow's bend, the clavicle's turn forward and its rise, the elbow's lag, the two parts of the elbow's second sinusoid, the lag of the clavicle's rise, and the share of the chest's nod the upper arm takes out.
  The second sinusoid is fitted by its parts and not as a size at a lag, because the styles' second sinusoids peak at different times: their median size at their mean lag (0.347 of the first, 0.02 of a stride early) is more than the styles share, and a gait built on it bends the elbow above its mean for 0.636 of its range, at the top of the styles' 0.534 to 0.638.
  The elbow's form is two sinusoids because the styles agree on no further one.
  The styles do not agree on which half of the upper arm's swing is the larger (`frontShare` 0.41 to 0.62, median 0.507), so the gait swings the arm as far forward as back.
- **Fixture.** `fixtures/motion3d/walk-arms-v2.json` holds each style's strides, step rate and both arms' statistics, the fit with the styles' P5 and P95 beside it, and for each series the P5, P25, median, P75 and P95 of the styles.
  It names its datasets with their licences.
  Only derived statistics are committed.
  `walk-arms-v1.json` stays as the record of version 1, which held the sizes and the elbow's lag only.
  Write it with `pnpm lab:motion3d walk-arms fit --from <reference directory> --out <new fit.json>`. The tests in `src/t2-3d/walk-arms/fit.test.ts` hold the gait's constants equal to the fixture, and hold the fixture equal to a rebuild when `AIRI_QA_MOCAP_DIR` names the reference directory.
- **Reading a run.** `pnpm lab:motion3d walk-arms <walk run>...` prints every statistic of each arm of a headless walk, with its turns left in as the capture walks are read, beside the capture walks' spread and the fit.
- **Judged.** `walk-form`'s `arm-swing` line (since version 9) reads a walk run over its steady stretches, as [the walk's head](walk-head.md) is read, and passes when six ranges, each the mean of the two arms, lie inside the middle half (P25 to P75) of the capture walks: the upper arm's swing, the elbow's bend, the clavicle's turn forward and back, its rise (since version 11), and the wrist's travel forward and back from the shoulder and in space.
  It uses the middle half and not P5 to P95 because the walk whose arms motion review judged to move too much ([issue 202](https://github.com/lschneiderny/airi/issues/202)) read inside P5 to P95 on four of the five.
  The other series, the change from stride to stride, the upper arm's and the clavicle's speed, and each fitted series' `shape` and `stray` are printed beside the capture walks' spread and not judged.
  Until the gait varied its strides ([issue 230](https://github.com/lschneiderny/airi/issues/230)) a generated walk repeated its stride, and its `change` and `stray` read far under every capture walk;
  `strides-differ` judges the variation itself.
- **The form, judged.** `walk-form`'s `arm-shape` line (since version 11) reads the same stretches and passes when two readings of the swing's form, each the mean of the two arms, lie inside the capture walks' P5 to P95: the elbow bend's share of its range above its mean (`frontShare`, 0.534 to 0.638; an even bend reads 0.5 and a bend held straight for half the stride about 0.68), and the share of the chest's pitch with each step that the upper arm takes out (`counter`, -0.014 to 1.819).
  It uses P5 to P95 as the report's other lines do; the middle half is `arm-swing`'s rule for sizes.
  An elbow that does not bend, or a chest that does not pitch, reads no share and fails the line.
  The gait's elbow reads near the top of its band (0.636 on Chisa): its two sinusoids are the ones the styles agree on, and the further sinusoids that even out a style's own bend differ from style to style.
- **The forearm's lag.** `walk-form`'s `wrist-lags` line reads how long the forearm's swing in the world trails the upper arm's, at the lag where the two correlate most.
  Until version 9 its bar was at least 33 ms on each side, set by a plan, and 11 of the 14 capture walks fail that.
  Since version 9 it passes when the mean of the two sides lies inside the capture walks' P5 to P95 read the same way, -86.9 to 47.5 ms, with the correlation on each side at least 0.5.
