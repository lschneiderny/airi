# The walk from stride to stride, fitted (2026-12-12)

Issues [230](https://github.com/lschneiderny/airi/issues/230), [238](https://github.com/lschneiderny/airi/issues/238) and [251](https://github.com/lschneiderny/airi/issues/251): every stride of the walk was nearly the same. `lab:motion3d walk-strides` now reads each stride of a foot and compares two consecutive strides when the path keeps its curve and its speed between them, which makes the capture walks, whose actor circles a small floor, readable like for like ([lab-tools README](../../../../packages/lab-tools/README.md#the-walk-from-stride-to-stride)). Within a style, strides on its straighter half and on its more curved half differ alike, so the variation is the walker's and not the path's.

The gait's arm swing, elbow bend, clavicle turn, chest pitch and pelvis travel now draw a size and a timing at every heel strike, from the walk's seed, by spreads fitted to the 14 everyday 100STYLE walks (`WALK_STRIDE_FIT`, held equal to `fixtures/motion3d/walk-strides-v1.json` by a test). Each part's mean stride stays at its fitted size. The feet, the heel strikes and the leash are those of the walk without variation, and a run replays from its seed.

How much each part changes from one steady stride to the next, as a share of its size and in strides; the `walk` scenario, seed 1, 60 s, headless, on `main` at defb28ad1 and after:

| Part | Chisa before, after | Ellen before, after | Capture P5 to P95 (median) |
| --- | --- | --- | --- |
| Upper arm size | 0.053, 0.282 | 0.034, 0.269 | 0.092 to 0.554 (0.279) |
| Upper arm timing | 0.007, 0.054 | 0.010, 0.056 | 0.018 to 0.187 (0.040) |
| Elbow size | 0.037, 0.360 | 0.047, 0.359 | 0.066 to 0.567 (0.239) |
| Elbow timing | 0.006, 0.052 | 0.008, 0.054 | 0.015 to 0.166 (0.046) |
| Clavicle forward size | 0.093, 0.377 | 0.092, 0.394 | 0.149 to 0.646 (0.338) |
| Clavicle forward timing | 0.008, 0.115 | 0.011, 0.116 | 0.021 to 0.191 (0.097) |
| Chest pitch size | 0.028, 0.238 | 0.026, 0.235 | 0.105 to 0.433 (0.169) |
| Chest pitch timing | 0.003, 0.023 | 0.007, 0.025 | 0.008 to 0.061 (0.017) |
| Pelvis travel size | 0.047, 0.158 | 0.064, 0.161 | 0.107 to 0.231 (0.151) |
| Pelvis travel timing | 0.004, 0.013 | 0.003, 0.012 | 0.005 to 0.024 (0.013) |

`walk-form` version 12 judges these (`strides-differ`): the walk on `main` fails it on both rigs, and the walk after passes. On `main`, after PR 268 faded the stand's trunk and arm answer under the gait, version 11 still passed whole on both rigs; after this change version 12 passes whole on both. `lab:motion3d gate` read the arm's joints as one signal ([issue 251](https://github.com/lschneiderny/airi/issues/251)); its lines now pass on both rigs:

| Gate line | Chisa before, after | Ellen before, after | Band |
| --- | --- | --- | --- |
| `chain.leftUpperArm-leftLowerArm.zeroLagCorr` | 0.963, 0.614 | 0.949, 0.617 | at most 0.811 |
| `chain.rightUpperArm-rightLowerArm.zeroLagCorr` | 0.971, 0.585 | 0.971, 0.575 | at most 0.811 |
| `bilateral.hand.peakCorr` | 0.876, 0.496 | 0.883, 0.524 | at most 0.564 |
| `bilateral.shoulder.peakCorr` | not read, 0.425 | not read, 0.395 | at most 0.852 |
| `dim.upper` | 2.16, 3.47 | 2.16, 3.43 | at least 2.726 |
| `dim.core` | 2.58, 3.85 | 2.61, 3.85 | at least 3.940 |

The arm also moves faster: the upper arm's swing at 24.0 and 23.4 degrees a second where it moved at 18.9 and 18.6, and the clavicle's turn forward at 5.67 and 5.33 where it moved at 2.90 and 2.77, each now inside the capture walks' middle half.

The cadence was not refitted. The walk steps 1.40 and 1.42 times a second where the capture walks' median is 1.58, because it walks slower: its walk ratio, the step length over the cadence, is 0.460 and 0.422 L s, inside the capture walks' 0.227 to 0.509, and within a capture style a faster walk takes longer steps more than quicker ones. `walk-form`'s `pace` line judges the walk ratio and passes before and after. The gate no longer counts the clavicles as still: `chain.rightShoulder-rightUpperArm.zeroLagCorr` and `bilateral.shoulder.peakCorr`, not read for want of motion before, read 0.70 and 0.42 on Chisa. [Issue 232](https://github.com/lschneiderny/airi/issues/232) stays open with these readings.

What got worse or stayed outside:

- The elbow's mean stride over one steady stretch is a little larger than before, 15.1 and 14.6 degrees where it was 12.9 and 12.4: over 11 strides the strides' own sizes do not average out. Over six 15-minute walks every part's mean stride is within 2 % of the walk without variation.
- The stride's length varies less than capture's and its time carries into the next stride more ([issue 270](https://github.com/lschneiderny/airi/issues/270)); the head's tilt varies less ([issue 271](https://github.com/lschneiderny/airi/issues/271)), and `dim.core` is still under its band; parts that vary together in capture, the upper arm's and the clavicle's timing, the chest's and the pelvis's size, vary apart ([issue 272](https://github.com/lschneiderny/airi/issues/272)). The gate counts 50 to 60 head spikes a minute before and after ([issue 273](https://github.com/lschneiderny/airi/issues/273)).
- Each joint's mean stride is as plain as before (issue 251's `shape`).
