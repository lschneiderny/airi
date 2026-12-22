# The walk's pitch with each step

The gait pitches the trunk, the neck and the head with each step by a fit to capture (`WALK_PITCH_FIT` in `@proj-airi/motion-driver-humanoid/locomotion`). `src/t2-3d/walk-pitch/fit.ts` holds the reading and the fit.

- **Parts.** `lower`, `mid`, `upper` and `neck` are links of the body performer's chain, each as it turns against the link below; the lower trunk turns against the direction of travel.
  `headInWorld` is the head as a viewer sees it: the tilt of its vertical axis toward the direction of travel, the pitch that `walk-form`'s head line judges.
  The five links' pitches do not add up to it where a link also turns and rolls, and in the capture walks they miss it by up to 0.5 degrees.
  The gait gives the head's own link what the four links below leave of it, with the five pitches taken to add up;
  `walk-pitch` reads headless walks of two rigs, turns included, as 0.54 and 0.48 degrees against the target of 0.49.
- **Reading.** The capture solver (`src/t2-3d/captured/solve.ts`) turns each frame's pose into the performer's channels, which gives the four links.
  A part is the sinusoid at the step rate of its series, fitted as [the walk's head](walk-head.md) fits its statistics, over every walking span of four strides or more without its first and last stride and with its turns left in.
  Over several spans, weighted by strides, a part's size is the mean of the spans' sizes and its lag is the direction of their mean sinusoid.
  A part has a size in degrees and a lag in steps: it is most forward that long after a heel strike as the lab reads one, the foot's furthest reach ahead.
- **Fit.** Each style of the 14 everyday 100STYLE walks has one vote.
  A part's size is the median of the styles' sizes, and its lag is the mean direction of their lags around the step.
  The fit does not average the styles' sinusoids.
  The styles disagree on when the head pitches in the world (agreement 0.29, where 1 is one lag for all and 0 is lags spread evenly), so their mean sinusoid is 0.17 degrees, smaller than the head's pitch in each of the 14 styles and under the band of 0.38 to 0.95 that `walk-form` judges.
- **Fixture.** `fixtures/motion3d/walk-pitch-v1.json` holds each style's strides, step rate and parts, and each fitted value with the styles' P5 and P95 beside it.
  It names its datasets with their licences.
  Only derived statistics are committed.
  Write it with `pnpm lab:motion3d walk-pitch fit --from <reference directory> --out <new fit.json>`. The tests in `src/t2-3d/walk-pitch/fit.test.ts` hold the gait's constants equal to the fixture, and hold the fixture equal to a rebuild when `AIRI_QA_MOCAP_DIR` names the reference directory.
- **Reading a run.** `pnpm lab:motion3d walk-pitch <walk run>...` prints each part of a headless walk beside the fit and its spread.
  It also prints how long before the gait's own heel strike the lab read the strike: the reach peaks while the foot is still coming down, 0.048 step early in the generated walk.
  The gait moves its phase by 0.045 step, the reading before the pelvis's travel was fitted, so its lags count from the lab's strike to within 0.003 step.

| Part | Size, deg (P5 to P95) | Lag, steps (P5 to P95) | Agreement |
| --- | --- | --- | --- |
| `lower` | 0.243 (0.139 to 0.539) | -0.396 (-0.691 to -0.062) | 0.174 |
| `mid` | 0.981 (0.544 to 1.503) | -0.094 (-0.147 to -0.039) | 0.970 |
| `upper` | 0.500 (0.284 to 0.729) | -0.094 (-0.139 to -0.042) | 0.978 |
| `neck` | 0.151 (0.089 to 0.226) | 0.414 (0.309 to 0.495) | 0.912 |
| `headInWorld` | 0.492 (0.379 to 0.954) | -0.153 (-0.482 to 0.225) | 0.292 |

Limits:

- The fit is one walk for every style, speed and character: the sizes scale with the stride below a full one and with nothing else.
- The lags of the lower trunk and of the head in the world agree little across the styles, so those two fitted lags stand for no one style.
- On a rig with two trunk bones above the pelvis, the solver shares the upper bone's pitch between `mid` and `upper` by halves. A run on such a rig reads the two as equal, and their sum is what compares with the fit.
