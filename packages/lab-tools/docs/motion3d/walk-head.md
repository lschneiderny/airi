# The walk's head

`walk-form`'s `head-at-step-rate` line (since version 7; the fore-aft travel against the base of the trunk since version 8) reads how the head moves with each step and judges it against walking people. `src/t2-3d/reports/walk-head.ts` holds the reading.

- **Steady stretch.** A span of frames that `walk-form` reads as walking and not as a turn, at least four strides of one foot long (the foot with more heel strikes there), without its first and last stride. A stretch therefore holds a whole number of strides. The report prints each stretch with its times, strides and step rate.
- **At the step rate.** Each statistic is the amplitude of the sinusoid at two cycles a stride, fitted by least squares together with a mean, a linear drift and the sinusoid at one cycle a stride.
  The phase runs from heel strike to heel strike, so the fit follows the cadence as it wanders.
  A slow move of the head, or one that comes once a stride, does not read as a step, down to the shortest stretch of two strides.
  Over several stretches a statistic is the mean weighted by strides.
- **A still pelvis.** A fitted amplitude of 1e-9 degrees or leg lengths or less is rounding, not motion. Against a pelvis that does not rise, the rise share is not read and the line fails.
- **Judged.** Head pitch: the tilt of the head's vertical axis toward the direction of travel, in the world, in degrees.
  A turn of the head about the vertical does not move it, so it is the nod seen from the side.
  Head rise: the head joint's height at the step rate over the pelvis's.
  Head fore-aft: the head joint's offset from the joint at the base of the trunk (`spine`) along the direction of travel, in leg lengths, so it reads what the trunk and the neck do.
  An MMD rig has that joint at the hips.
  The capture skeleton has it 0.113 leg lengths above them, where a pelvis that pitches with each step moves it against the hips; read against the hips, as bands version 1 did, the capture walks show about a third more travel than their trunks make (0.0073 to 0.0198 L against 0.0066 to 0.0161).
  The line passes when all three lie inside their bands.
- **Printed, not judged.** The head's pitch against the upper trunk (the upper chest, or the chest on a rig without one), the upper trunk's own pitch in the world, and three yaws at the stride rate: the head's in the world, the head's against the upper trunk, and the upper trunk's own.
  Two signed shares carry the phase that the amplitudes drop.
  The head counter-nod is the part of the head's pitch against the trunk that is in step with the trunk's pitch and opposes it, as a share of the trunk's: in step with the trunk, 1 cancels the trunk's pitch, 0 adds nothing to it, and below 0 nods further with it.
  A pitch of the head a quarter cycle off the trunk's is not in the share, so a head at 1 can still pitch.
  The head counter-turn is the same share of the trunk's yaw.
  These show which link of the trunk a nod comes from, and how much of the trunk's pitch and twist the head turns against.
  A share means little where the trunk hardly moves, and is not read where the trunk's amplitude is zero.
  Each is printed beside the capture walks' P5 to P95.
- **Bands.** `fixtures/motion3d/walk-head-v2.json` holds, for each of the 14 everyday 100STYLE walks of `fixtures/motion3d/realism-clips.json` (fit and held-out alike, through the Geno retargets), its strides, step rate and ten statistics, and each statistic's P5 and P95 over the styles.
  It names its datasets with their licences (100STYLE is CC BY 4.0; the Geno retargets are for non-commercial research).
  Only derived statistics are committed.
  Rebuild it with `pnpm lab:motion3d walk-head fit --from <reference directory> --out <new bands.json>`; the test in `src/t2-3d/reports/walk-head.test.ts` holds the committed file equal to a rebuild when `AIRI_QA_MOCAP_DIR` names the reference directory.
  `walk-head-v1.json` keeps version 1, which read the fore-aft travel against the hips; nothing loads it.

Limits:

- The capture walks are not read as a run is: they are read over every walking span of four strides or more, with their turns left in.
  The actor walks a floor of about 4 by 5.5 leg lengths and turns at each end, so under the turn rule 11 of the 14 styles hold no stretch of four strides.
  [Issue 177](https://github.com/lschneiderny/airi/issues/177) records the choice of this rule over bands of three styles, and over single straight strides, of which four styles hold five or fewer.
  The three styles that hold both read as follows, and the generated walk on Chisa reads 0.50 degrees, 0.990 and 0.0073 L over its steady stretch and 0.53, 0.990 and 0.0074 with its turns left in.

  | Style | Head pitch, deg: straight, with turns | Head rise: straight, with turns | Head fore-aft, L: straight, with turns |
  | --- | --- | --- | --- |
  | Old | 0.46, 0.49 | 0.779, 0.740 | 0.0072, 0.0073 |
  | Stiff | 0.36, 0.34 | 0.971, 0.965 | 0.0137, 0.0128 |
  | InTheDark | 0.72, 0.48 | 0.992, 1.014 | 0.0116, 0.0093 |

  A reading within about 0.25 degrees, 0.04 of the pelvis's rise or 0.003 L of a band's edge can fall on either side with the rule.
- The bands are the spread of one actor's 14 styles. A value inside them is one that these walks show, not a target.
- The head joint is the top of the neck. A nod does not move it, so the rise and the fore-aft travel read how the trunk and the neck carry the head.
- Motion of the head that does not repeat with the step is not read.
