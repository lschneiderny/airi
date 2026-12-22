# The walk's legs

The gait plans the leg by a fit to capture (`WALK_LEG_FIT` in `@proj-airi/motion-driver-humanoid/locomotion`). `src/t2-3d/walk-legs/fit.ts` holds the reading and the fit.

- **From the joints' places.** Every reading comes from the places of four joints of each leg: the leg joint at the hip, the knee, the ankle and the base of the toes.
  None comes from a bone's own turn, so a capture skeleton and an MMD rig read alike whatever pose they rest in.
  The foot is the line from the ankle to the base of the toes, and its angle and both heights are taken against their values while the foot stands flat, between 0.2 and 0.36 of its stride.
  An MMD rig's hips point is at the waist and the capture skeleton's hips joint is at the leg joints, so the legs are read from the leg joints and not from the hips.
- **Strides.** A stride runs from one heel strike of the leg's own foot to the next, a heel strike being where the foot's reach ahead of the hips peaks, as the lab reads one.
  The foot is still on its way down then: a headless walk's own strike comes 0.047 step later, and a capture walk records none.
  The mean stride is the average of the strides, each resampled to 100 points.
  A walk is read over every walking span of four strides or more without its first and last stride.
- **The knee, the hip and the ankle.** The knee's bend at the strike, its largest bend as the leg takes the weight, its smallest in mid-stance, its bend as the other foot strikes, and its largest in the swing; how far the leg is stretched at the strike (`reachAtStrike`, the distance from the leg joint to the ankle over the thigh's and the shank's lengths); the thigh's swing along the direction of travel; and the ankle's range.
- **The foot.** Its angle to the floor at the strike and at its most toe-down, the share of the stride at which it is most toe-down (`hangAt`) and at which it comes level again (`levelAt`; 0 for a foot that is never toe-down, which no walk's is), the ankle's lift and its height at the strike, the toe's lowest height between the ankle's highest point and 0.96 of the stride (`toeClearance`), how far a planted ankle moves over the floor (`slide`), and the share of the stride the foot is down.
  A foot is down while its ankle or the base of its toes moves at under 0.3 of the walking speed, so the stance reads shorter than a force plate's.
- **The two legs together.** The step's length, its width in leg lengths and in spacings of the leg joints, the share of the walk with both feet down, the spread of the strides' durations and lengths, and how far the leg joints rise and fall.
- **Fit.** Each style of the 14 everyday 100STYLE walks has one vote, and a style's value is the mean of its two legs.
  `reach` is the median of the styles' reach at the strike, 0.998 (P5 0.991, P95 1.000), and `hangAt` the median of when their foot is most toe-down, 0.702 of the stride (0.672 to 0.732).
  An MMD rig's leg IK misses its target past 0.993 of the leg's length, so the gait plans 0.992 and its knee stays more bent at the strike than the styles' median: 14.5 and 14.9 degrees on two rigs against 6.6.
- **Fixture.** `fixtures/motion3d/walk-legs-v1.json` holds each style's strides, step rate and readings, the fit with the styles' P5 and P95 beside it, and for each reading the P5, P25, median, P75 and P95 of the styles.
  It names its datasets with their licences.
  Only derived statistics are committed.
  Write it with `pnpm lab:motion3d walk-legs fit --from <reference directory> --out <new fit.json>`. The tests in `src/t2-3d/walk-legs/fit.test.ts` hold the gait's constants equal to the fixture, and hold the fixture equal to a rebuild when `AIRI_QA_MOCAP_DIR` names the reference directory.
- **Reading a run.** `pnpm lab:motion3d walk-legs <walk run>...` prints every reading of each leg of a headless walk, with its turns left in as the capture walks are read, beside the capture walks' spread and the fit, and says whether the mean of the two legs is below, inside or above the styles' P5 to P95.
  A reading below the band is not always a fault: a planted foot that slides less than capture's is not.
- **Judged.** `walk-form` (since version 10) reads a walk run's legs over its steady stretches, as [the walk's head](walk-head.md) is read, and judges three readings against the capture walks' P5 to P95, each as the mean of the two legs.
  `knee-at-strike` passes when the knee's bend at the strike is inside 2.7 to 15.2 degrees.
  Until version 10 its bar was at most 20 degrees at the gait's own recorded strike, which comes a few frames after the strike as the lab reads one and with the knee bent further; read where the lab reads one, 13 of the 14 capture walks are at or under 15.2.
  `swing-foot` passes when the swinging foot comes level again between 0.854 and 0.915 of its stride and its toe clears the floor by 0.010 to 0.051 leg lengths.
  The other readings are printed beside the capture walks' spread and not judged.

| | Value (P5 to P95 of the 14 styles) |
| --- | --- |
| Upper arm swing, degrees from back to front | 11.413 (2.726 to 43.439) |
| Elbow bend, degrees more at the front than at the back | 13.062 (2.930 to 87.948) |
| Clavicle, degrees from back to front | 1.824 (0.671 to 4.937) |
| Elbow's lag behind the upper arm, strides | 0.035 (-0.008 to 0.094), agreement 0.975 |

Limits:

- The styles are one actor's acted walks, and their arms differ far more than their trunks: the upper arm swings 1.5 degrees in the old walk and 72.8 in the elated one. The fit is the middle of that spread, and a walk inside its P5 to P95 can still swing its arms three times as far as the median style.
- `change` of a capture walk holds its turns, where the arms change size, and a run's steady stretches do not. The variation from stride to stride is fitted over consecutive strides on the same curve at the same speed instead: [The walk from stride to stride](walk-strides.md).
- The fit sets how far the arms swing and not how fast they move.
  The fitted walk's upper arm moves at 18.2 degrees a second and its clavicle at 2.86, against a middle half of the capture walks of 19.7 to 46.1 and 5.13 to 9.33.
  The generated walk steps 1.40 times a second where the capture walks' median is 1.57, at the walk ratio of the capture walks (see `pace`): it walks slower, not with quicker or longer steps.
  The gate, which reads a bone's speed, counts the fitted walk's clavicles as still ([issue 232](https://github.com/lschneiderny/airi/issues/232)).
- The middle half of 14 styles is narrow for some readings and wide for others: the elbow's is 5.2 to 51.2 degrees, so the line does not see an elbow that bends twice as far as the fit.
- The upper arm's twist and the forearm's pronation depend on the hand's own turn and on the pose a skeleton rests in. They are not read here.
