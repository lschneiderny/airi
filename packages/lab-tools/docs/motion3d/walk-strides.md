# The walk from stride to stride

The gait varies each stride's form by a fit to capture (`WALK_STRIDE_FIT` in `@proj-airi/motion-driver-humanoid/locomotion`). `src/t2-3d/walk-strides/fit.ts` holds the reading and the fit.

- **Strides.** A stride runs from one heel strike of a foot to the next, as [the walk's legs](walk-legs.md) reads one, over every walking span without each foot's first and last stride.
  Each stride holds its time, its length (the hips' progress along the path), its speed, how far the path turns over it, and for each part that swings, the size of its swing and where in the stride it peaks: a least-squares fit, over that stride alone, of a mean, a drift and the sinusoids once and twice a stride.
- **Parts.** Once a stride, on the side of the stride's foot: the thigh's angle from straight down, and the upper arm's flexion, the elbow's bend, and the clavicle's turn forward and rise, as `walk-arms` reads them; and the two turns of the palm, the upper arm's twist and the forearm's roll, as `walk-hands` reads them.
  Twice a stride: the chest's pitch (the three trunk links of `walk-pitch` together), the pelvis's travel forward and back about its progress (`walk-travel`'s trunk base), and the head's tilt toward the direction of travel.
- **Steady pairs.** Two consecutive strides of one foot are compared only when the path keeps its curve and its speed between them: their turns differ by under 10 degrees and their speeds by under 0.1 as a difference of logarithms.
  The capture walks circle a floor a few strides across, turning 25 to 61 degrees a stride at the median, so strides on a straight line are too few to read, and strides on one curve at one speed are not.
  Read with the rule from 3 degrees and 0.03 to 20 degrees and 0.2, every median above the legs stays within a fifth.
  Within a style, strides on its straighter half and its more curved half differ alike (the ratio of the two halves' `change` is 0.91 to 1.20 at the median of each part), so the variation is the walker's and not the path's.
- **Statistics.** `change` is the root mean square of the difference between the two strides of a steady pair over the square root of two: a size's difference as a share of the two sizes' mean, a timing's in strides, the nearer peak for a part that swings twice.
  `carry` is how much of its difference a stride carries into the next, from steady runs of three strides: the mean square difference two strides apart over that one stride apart, less one; for strides that follow each other as an autoregression of the first order it is that autoregression's coefficient.
  `together` is the correlation of two parts' differences over the steady pairs.
  `pace` is the cadence (two over the median stride time), the step length (half the median stride length), their product the speed, and the walk ratio, the step length over the cadence, which a walker keeps whatever the speed.
- **Fit.** Each style of the 14 everyday 100STYLE walks has one vote in a `change`: the fit is the styles' median, beside their P5 and P95. A `carry` is read from every style's steady runs together, each style's differences over its own `change` and weighted by its runs, beside the P5 and P95 of the same reading with one style left out in turn.
- **Fixture.** `fixtures/motion3d/walk-strides-v2.json` holds each style's strides, pairs and runs of three, its pace, and each part's `change` and the two mean squares `carry` is read from; the fit; and for each reading the P5, P25, median, P75 and P95 of the styles.
  It names its datasets with their licences.
  Only derived statistics are committed.
  Write it with `pnpm lab:motion3d walk-strides fit --from <reference directory> --out <new fit.json>`. The tests in `src/t2-3d/walk-strides/fit.test.ts` hold the gait's constants equal to the fixture, and hold the fixture equal to a rebuild when `AIRI_QA_MOCAP_DIR` names the reference directory.
  Version 2 adds the palm's two turns and `travelNet`.
- **Travel net of the pace.** The pelvis travel's size changes from stride to stride with the stride's pace in it.
  Each style's steady pairs also hold sums for a least-squares fit, through zero, of the travel's size difference on six differences of the pace (`WALK_TRAVEL_PACE`): the stride's time and length, each step's share of them (the first step less the second), and the size of that share.
  `fit.travelNet` holds the coefficients fitted over every style's pairs together, the share of the travel's mean square difference they explain, 0.494 (0.46 with one style left out in turn), and the travel's own `change` net of them, each style's read by the pooled coefficients: median 0.092, P5 to P95 0.061 to 0.198, against 0.151 for the whole.
  The gait draws the travel's own `change` and lets its pace move the travel.
- **Reading a run.** `pnpm lab:motion3d walk-strides <walk run>...` prints the pace, each part's `change` and `carry`, and each pair of parts' `together` of a headless walk beside the capture walks' spread, and says whether each is below, inside or above their P5 to P95.
  Given more than one run, it also pools their runs of three strides and prints each `carry` read over all of them, beside the capture walks' and their leave-one-out P5 to P95: one walk of 2 minutes holds about 20 runs of three, too few to tell a stride that carries its difference from one that does not.
  It prints each run's travel net of its pace by the capture coefficients, and the runs' pooled.
- **Judged.** `walk-form`'s `strides-differ` line (since version 12) passes when the size and the timing `change` of the five parts the gait varies, the upper arm, the elbow, the clavicle's turn forward, the chest's pitch and the pelvis's travel, each lie inside the capture walks' P5 to P95 over at least 10 steady pairs.
  The thigh's swing comes from the legs' plan and is printed beside it, and so are the palm's two turns, which the gait also varies: on the rigs, the forearm's turn changes by 0.56 to 0.57 from stride to stride on seed 1 with no forearm drive at all, so the reading there is not the drive's.
  The stride's time and length vary by `WALK_PACE_FIT`, their `change` and `carry` from the fit, and `stride-pace` (since version 14) reports them, not judged: a carry from one run is too unsure to judge.
  `pace` passes when the walk ratio lies inside the capture walks' P5 to P95.

| | Size `change` (`carry`) | Timing `change` in strides (`carry`) |
| --- | --- | --- |
| Upper arm swing | 0.279 (+0.38) | 0.040 (+0.51) |
| Elbow bend | 0.239 (+0.42) | 0.046 (+0.22) |
| Clavicle forward | 0.338 (-0.09) | 0.097 (+0.39) |
| Upper arm turn | 0.413 (+0.25) | 0.111 (+0.27) |
| Forearm turn | 0.459 (+0.21) | 0.117 (+0.32) |
| Chest pitch | 0.169 (+0.21) | 0.017 (+0.07) |
| Pelvis travel | 0.151 (+0.23); net of the pace 0.092 | 0.013 (+0.34) |
| Stride time, length; thigh | 0.023, 0.033; 0.052 | thigh 0.011 |

Limits:

- The styles are one actor's acted walks on a small floor, so a steady pair is on a curve far more often than on a straight line.
- A carry under 0.2 cannot be drawn: the gait draws each part once a step and eases between draws, and independent draws read a carry of 0.2. The clavicle's size (-0.09), the chest's timing (+0.07) and the clavicle's rise read under it in capture.
- The gait draws each part on its own stream. The capture walks' upper arm and clavicle shift their timing together (median +0.23) and their chest and pelvis travel grow together (+0.38), which the gait's parts do not.
- The generated walk's head's tilt is steadied (0.18 to 0.31 against 0.33 to 0.64).
- The fit's time and length carries, 0.117 and 0.169, are under 0.2, so the gait draws the steps independently and reads about 0.1 to 0.2 pooled over six runs. Before `WALK_PACE_FIT` the gait drifted slowly, and its strides changed less than capture's (time 0.010 to 0.022, length 0.009 to 0.036) and carried 0.6 to 0.8 of their difference into the next.
- The capture walks' pelvis travel changes from stride to stride with the stride's pace already in it.
  Until issue 292 the gait drew the whole of that change and varied the pace on top, so the travel read above capture's P95 on 6 of 12 runs.
  It now draws the change net of the pace.
  With no draw of its own, the gait's travel still changes by 0.088 to 0.160 over six seeds on each of two rigs, 0.068 to 0.132 net of the pace: the steps' own timing moves it too.
  With the net draw, it reads 0.125 to 0.200, inside capture's band on all 12, and 0.148 net pooled, inside capture's 0.061 to 0.198 and above its median.
- The capture walks' two palm turns grow together (median +0.43) and shift their timing together (+0.49); the gait draws each on its own stream.
