# The walk's pelvis travel, fitted (2026-12-11)

The second fix of the walk's [worst first](../../context/glossary.md#worst-first) list, [issue 204](https://github.com/lschneiderny/airi/issues/204): the head and the chest rode the hips forward and back with each step. `lab:motion3d walk-travel` reads each part's travel about the body's average progress ([lab-tools README](../../../../packages/lab-tools/README.md#the-walks-travel-with-each-step)).

The cause was the pelvis's own travel, a ripple of the forward speed set by hand: 0.2 of the walking speed, furthest forward 0.49 step after the heel strike. The trunk's pitch, fitted to capture for [issue 181](https://github.com/lschneiderny/airi/issues/181), leans the trunk back while a walking person's pelvis runs ahead, which is 0.37 step after the strike in the 14 everyday 100STYLE walks. The generated pelvis ran ahead 0.12 step later, and by 0.2 of the walking speed where the joint that carries a person's trunk does by 0.14, so the fitted pitch no longer took its travel up. The pelvis now travels by the styles' median share of the walking speed at the mean direction of their lags (`WALK_TRAVEL_FIT`). `fixtures/motion3d/walk-travel-v1.json` in lab-tools holds the fit with its spread, and a test holds the gait's constants equal to it.

Travel with each step about the body's average progress, in leg lengths, with when it is furthest forward in steps after the heel strike. The walks are the `walk` scenario, seed 1, 60 s, headless, read with their turns left in:

| Walk | Hips | Top of the trunk | Head |
| --- | --- | --- | --- |
| Chisa, before | 0.0206 at 0.49 | 0.0181 | 0.0172 |
| Chisa, after | 0.0148 at 0.38 | 0.0096 | 0.0075 |
| Ellen, before | 0.0193 at 0.49 | 0.0163 | 0.0155 |
| Ellen, after | 0.0135 at 0.38 | 0.0082 | 0.0065 |
| Reference walk on Chisa | 0.0206 at 0.49 | 0.0052 | 0.0031 |
| Capture, P5 to P95 | 0.0080 to 0.0186 at 0.29 to 0.44, at the trunk's base | 0.0013 to 0.0135 | 0.0025 to 0.0129 |

The top of the trunk and the head are inside the capture walks' range and above their medians (0.0069 and 0.0040): how far the fitted pitch carries the head depends on the rig's trunk length.

`walk-form` version 8 judges this travel over the steady stretches (`travel-at-step-rate`). The walk before the fix fails it on both rigs, with the top of the trunk at 0.0181 and 0.0163 leg lengths and the head at 0.0171 and 0.0155, and the fixed walk passes it, at 0.0098 and 0.0082 and at 0.0077 and 0.0065. `head-at-step-rate` passes before and after: it reads the head against the trunk, so it does not see a trunk that rides the hips. Since version 8 it reads the head's fore-aft travel against the base of the trunk, where the capture walks travel 0.0066 to 0.0161 leg lengths and the fixed walk 0.0073 and 0.0071.

The legs hang from the pelvis, so they follow the change. The knee is 20.2 degrees bent at heel strike on Chisa and 20.5 on Ellen, where it was 18.3 on both, and `walk-form`'s `knee-at-strike` line, whose bar is 20, fails. Ellen's step, which the leg's reach limits, is 0.589 leg lengths where it was 0.606, at 1.45 steps a second where it was 1.40. The leg plan was built by hand around the old ripple. It stays until the knee tops the walk's list and is then fitted to capture ([issue 207](https://github.com/lschneiderny/airi/issues/207)).
