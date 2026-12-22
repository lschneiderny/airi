# The walk's travel with each step

A walking body does not move forward at one speed: with each step the hips run ahead of the body's average progress and fall behind it. The gait moves the pelvis that way by a fit to capture (`WALK_TRAVEL_FIT` in `@proj-airi/motion-driver-humanoid/locomotion`). `src/t2-3d/walk-travel/fit.ts` holds the reading and the fit.

- **About the body's average progress.** The hips' progress is their travel along the path, the direction they move in, so a turn is not travel.
  The average progress at a frame is that progress averaged over one stride centred on the frame, which takes out the walk itself and keeps what repeats within a stride.
  A part's place is the hips' progress plus the part's offset from the hips along the path.
  This is what a camera that moves with the walk shows.
  A view pinned to the hips shows each part against the hips instead, and there a trunk that rides the hips forward and back looks still.
- **Parts.** `hips` is the trace's root.
  `trunkBase` is the joint the lowest trunk link turns about (`spine`), `trunkTop` the joint at the top of the trunk (`neck`), and `head` the joint at the top of the neck.
  A part has a size in leg lengths and a lag in steps: it is furthest forward that long after a heel strike as the lab reads one, the foot's furthest reach ahead.
  Each is the sinusoid at the step rate, fitted as [the walk's head](walk-head.md) fits its statistics, over every walking span of four strides or more without its first and last stride and with its turns left in.
- **Which joint the gait's pelvis follows.** On an MMD rig the hips and the trunk's base are one point at the waist, with the leg joints below it.
  The capture skeleton has its hips at the leg joints and the trunk's base 0.113 leg lengths above them, and its pelvis pitches about 1.7 degrees with each step, so the trunk's base travels less than the hips (0.0133 L against 0.0166 at the median).
  The gait's pelvis carries the trunk, so it is fitted to the trunk's base.
- **Fit.** Each style of the 14 everyday 100STYLE walks has one vote. The styles' steps differ in length by 2.5 times and the travel follows the step, so the fit is of the share of the walking speed by which the part's forward speed swings: 2 pi times the size over the step length. The share is the median of the styles' shares, and the lag is the mean direction of their lags around the step.
- **Fixture.** `fixtures/motion3d/walk-travel-v1.json` holds each style's strides, step rate, step length and parts, the fitted share and lag with the styles' P5 and P95 beside them, and the P5 and P95 of the sizes of the trunk's top and the head.
  It names its datasets with their licences.
  Only derived statistics are committed.
  Write it with `pnpm lab:motion3d walk-travel fit --from <reference directory> --out <new fit.json>`. The tests in `src/t2-3d/walk-travel/fit.test.ts` hold the gait's constants equal to the fixture, and hold the fixture equal to a rebuild when `AIRI_QA_MOCAP_DIR` names the reference directory.
- **Reading a run.** `pnpm lab:motion3d walk-travel <walk run>...` prints each part of a headless walk, the capture walks' range beside the trunk's top and the head, and the share and lag of the trunk's base beside the fit.
- **Judged.** `walk-form`'s `travel-at-step-rate` line (since version 8) reads a walk run over its steady stretches, as [the walk's head](walk-head.md) is read, and passes when the travel of the trunk's top and of the head each lie inside the P5 to P95 of the capture walks' sizes.
  The hips and the trunk's base are printed beside them, with the share and lag of the trunk's base.
  A trunk and a head that ride the hips forward and back fail it.
  `head-at-step-rate` does not see that fault, because it reads the head against the trunk, and neither does a view pinned to the hips.

| | Value (P5 to P95 of the 14 styles) |
| --- | --- |
| Share of the walking speed, at the trunk's base | 0.143 (0.081 to 0.204) |
| Lag, steps | 0.369 (0.291 to 0.438), agreement 0.956 |
| Hips, L | median 0.0166 (0.0089 to 0.0226) |
| Trunk base, L | median 0.0133 (0.0080 to 0.0186) |
| Trunk top, L | median 0.0069 (0.0013 to 0.0135) |
| Head, L | median 0.0040 (0.0025 to 0.0129) |

Limits:

- The fit is one share and one lag for every style, speed and character.
- The generated walk's top of the trunk and head still travel more than the capture walks' median (0.0096 and 0.0075 L on Chisa against 0.0069 and 0.0040). The trunk's pitch is fitted link by link in degrees (`WALK_PITCH_FIT`), and how far a pitch carries the head depends on the rig's trunk length, which the fit does not see.
- The capture walks are read with their turns left in, as [the walk's head](walk-head.md) reads them and for the same reason.
- The average progress is taken over the stretch's mean stride, so a cadence that wanders within a stretch leaves a little of the walk's own speed in the reading.
- A travel that does not repeat with the step is not read.
