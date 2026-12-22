# The stride's pace and the palm's turn, fitted (2026-12-12)

[Issue 270](https://github.com/lschneiderny/airi/issues/270): read as capture walks are, her stride time carried 0.6 to 0.8 of each difference into the next stride, where capture's carries 0.12, and her stride length changed less than capture's. Her pace drifted slowly instead of differing a little from step to step. [Issue 282](https://github.com/lschneiderny/airi/issues/282): the walking palm turned about a quarter as far with each stride as capture walks' palms.

What capture can tell: its walks hold a few strides on one curve at one speed, enough to read how much consecutive strides differ (`change`) and how much of that carries one stride on (`carry`), not a drift over 4 or 16 strides. So the 1/f source with time constants of 1, 4 and 16 strides is gone, and each step draws its own time and length from the stride form by `WALK_PACE_FIT`, the change and carry the walk-strides fit already reads (time 0.023 and 0.117, length 0.033 and 0.169). Those carries are under what an eased draw reads by itself (0.2), so the steps draw independently. One walk of 2 minutes holds about 20 runs of three strides, too few to read a carry: simulated, fitted strides read -0.4 to 0.9 over one minute and the old drift 0.2 to 1.7. `walk-form` v14 reports the pace (`stride-pace`) without judging it, and `lab:motion3d walk-strides <run>...` pools runs.

The palm's turn is read from capture in two parts against the hand's swing forward: the forearm's roll, 2.20 degrees either way 0.174 stride after it, and what the upper arm adds, 6.10 degrees 0.487 stride after it ([lab-tools README](../../../../packages/lab-tools/README.md#the-walks-hands)). The gait turns the forearm and the upper arm by these, times the swing, on the upper arm's own stride draw (`WALK_HAND_FIT`, fixture `walk-hands-v2.json`). `walk-form` v14 judges the palm's turn in each steady stretch (`palm-turns`, P5 to P95 3.65 to 17.11 degrees).

The `walk` scenario, 60 s, headless, `main` at f949710f4 and after:

| Reading | Chisa before, after | Ellen before, after | Capture |
| --- | --- | --- | --- |
| Stride time carry, six seeds pooled | +0.79, +0.08 | +0.69, +0.11 | +0.12 (+0.07 to +0.17) |
| Stride length carry, six seeds pooled | +0.68, +0.18 | +0.57, +0.06 | +0.17 (+0.08 to +0.27) |
| Stride time change, seed 1 | 0.015, 0.023 | 0.022, 0.033 | 0.014 to 0.045 |
| Stride length change, seed 1 | 0.023, 0.024 | 0.009, 0.016 | 0.026 to 0.058 |
| Palm's turn over a stride, seed 1, deg | 1.74, 9.67 | 1.79, 9.93 | 3.65 to 17.11 (7.54) |

Ellen's stride length stays under capture's: her leg's reach limits it ([issue 236](https://github.com/lschneiderny/airi/issues/236)), and the fit does not fight the limit. The palm's mean facing is unchanged (13.15 and 13.66 degrees). Five fault cases were sealed before `palm-turns` and `stride-pace` were scored, and all five read as labelled. `idle`, `idle-scripted`, `speak` and `talk` are bit-identical on both rigs.

What got worse:

- The pelvis travel's change from stride to stride rose, a mean over six seeds of 0.180 to 0.222 on Chisa and 0.168 to 0.218 on Ellen, above capture's P95 on three seeds of each, and its carry fell: capture's travel change already holds its walkers' speed changes ([issue 292](https://github.com/lschneiderny/airi/issues/292)).
- `roll-every-step` fails on seed 1 on both rigs, and on 11 of 12 runs of seeds 1 to 6 against 4 of 12 before: the closing step at the stop near 49 s lands while she turns to the viewer, and the reading along her path counts it as a full step ([issue 293](https://github.com/lschneiderny/airi/issues/293)). Ellen's seed 1 also fails `skate` at the reversal near 34 s (feetMaxError 0.177), where seeds 2 to 6 on `main` already read 0.151 to 0.182 ([issue 276](https://github.com/lschneiderny/airi/issues/276)).
- The palm turns about 1.3 times capture's median, the upper arm's part reading larger than its drive, and the gate's right upper arm to forearm correlation rises over its edge, 0.59 and 0.58 before and 0.85 after against 0.811; the left rises to 0.76 ([issue 294](https://github.com/lschneiderny/airi/issues/294)). The gate's `dim.core` now passes on both rigs.
