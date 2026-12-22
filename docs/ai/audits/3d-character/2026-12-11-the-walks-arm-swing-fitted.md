# The walk's arm swing, fitted (2026-12-11)

The third fix of the walk's [worst first](../../context/glossary.md#worst-first) list, [issue 202](https://github.com/lschneiderny/airi/issues/202): beside a reference walk the generated arms moved too much. `lab:motion3d walk-arms` reads each arm against the chest, in the world, and as the wrist's path ([lab-tools README](../../../../packages/lab-tools/README.md#the-walks-arms)).

The arm's own sizes were the cause: 35 degrees at the upper arm, 34 at the elbow and 6 at the clavicle, set from other clips and by eye. The 14 everyday 100STYLE walks swing the upper arm 11.4 degrees at the median, and the generated swing was above 13 of the 14. The trunk added about 2 degrees of the upper arm's swing in the world. The gait now swings the arms by the styles' medians, with the elbow behind the upper arm by the mean direction of their lags (`WALK_ARM_FIT`), which takes in [issue 198](https://github.com/lschneiderny/airi/issues/198). The upper arm swings as far forward as back, because the styles do not agree on which half is the larger. `fixtures/motion3d/walk-arms-v1.json` in lab-tools holds the fit with its spread, and a test holds the gait's constants equal to it.

The mean of the two arms, each the range of the arm's mean stride. The walks are the `walk` scenario, seed 1, 60 s, headless, read with their turns left in:

| Walk | Upper arm, deg | Elbow, deg | Clavicle, deg | Forearm in the world, deg | Hand fore-aft from the shoulder, arm lengths | Hand in space, L |
| --- | --- | --- | --- | --- | --- | --- |
| Chisa, before | 31.7 | 32.3 | 5.29 | 63.2 | 0.713 | 0.411 |
| Chisa, after | 11.6 | 13.3 | 1.82 | 26.5 | 0.320 | 0.195 |
| Ellen, before | 30.7 | 31.1 | 5.04 | 61.4 | 0.669 | 0.385 |
| Ellen, after | 11.4 | 12.8 | 1.71 | 26.2 | 0.301 | 0.181 |
| Reference walk on Chisa | 14.0 | 8.1 | 2.06 | 20.1 | 0.268 | 0.152 |
| Capture, median | 11.4 | 13.1 | 1.82 | 30.2 | 0.355 | 0.255 |
| Capture, P25 to P75 | 7.1 to 19.4 | 5.2 to 51.2 | 1.28 to 3.44 | 10.1 to 62.0 | 0.194 to 0.548 | 0.151 to 0.357 |
| Capture, P5 to P95 | 2.7 to 43.4 | 2.9 to 87.9 | 0.67 to 4.94 | 4.1 to 120.2 | 0.039 to 0.908 | 0.044 to 0.595 |

The elbow's bend trails the upper arm by 0.033 and 0.030 of a stride on Chisa and 0.034 and 0.033 on Ellen, against the fit's 0.035; it trailed by 0.028 and 0.025 with the 40 ms set by hand.

`walk-form` version 9 judges the swing over the steady stretches (`arm-swing`): the upper arm, the elbow, the clavicle and the wrist's two travels, each inside the middle half of the capture walks. P5 to P95 would not do, because the walk before the fix reads inside it on four of the five. The walk before the fix fails the line on both rigs, above the middle half on every reading but the elbow, and the fixed walk passes it. Version 9 also takes the bar of `wrist-lags` from capture. The forearm's swing in the world trails the upper arm's by 12.5 ms at the capture walks' median (P5 to P95 -86.9 to 47.5), read as the line reads it, and 11 of the 14 fail the old bar of 33 ms on each side. The fixed walk reads 0.0 and 16.7 ms on Chisa and 16.7 and 16.7 on Ellen, and passes.

Outside the capture walks and not fixed here:

- Every stride's swing is nearly the same size. The upper arm's size changes by 0.05 of itself from one stride to the next on Chisa, and the capture walks' P5 is 0.16. The capture walks hold their turns and too few straight strides to fit a variation from ([issue 230](https://github.com/lschneiderny/airi/issues/230)).
- The elbow stays straight through the whole back half of the swing: 0.65 of its range lies above its mean, and the capture walks' P5 to P95 is 0.53 to 0.64 ([issue 231](https://github.com/lschneiderny/airi/issues/231)).
- The arms move slower than a person's. The fit sets how far they swing, and the fitted upper arm moves at 18.2 degrees a second and the clavicle at 2.86, against a middle half of the capture walks of 19.7 to 46.1 and 5.13 to 9.33; before the fit they read 49.5 and 8.24. The generated walk steps 1.40 times a second against a capture median of 1.57, and a capture walk's upper arm moves 1.43 times as fast as a smooth swing of its own size and cadence, where the generated one is that smooth swing. `lab:motion3d gate`, which informs, now counts the clavicles as still: its two shoulder-to-upper-arm chain lines passed and fail as `no-motion` on both rigs, and `coverage.arms` and `coverage.core` fail on Ellen ([issue 232](https://github.com/lschneiderny/airi/issues/232)).
- The arm hangs further out than most capture walks', 20 and 25 degrees from the chest's side against a median of 9.1 (P5 to P95 4.5 to 24.8), and the wrist travels 0.22 arm lengths sideways against a median of 0.09 (P95 0.37). The rig's own hang and its clearance from the body set these, and the reference walk on the same rigs reads the same hang.
