# Standing library and leg IK on MMD (2026-12-19)

[Issue 448](https://github.com/lschneiderny/airi/issues/448): with the standing library attached, a resting ankle stayed up to 0.17 units off its IK target while the target stood well inside the leg's reach. The headless issue 437 trace had attached library travel only, so it missed this. The foot stage seeded each knee and aimed each leg from the hips it had planned the feet from. Then the `library` stage moved and turned the hips, and CCD started from a stale seed and converged on a knee that was too straight. At the worst frame of the issue's reproduction, the hip-to-target distance was 0.975 of the leg's length, and the ankle sat 0.077 below its target. Running the leg seed after the library removed the error, and Bullet on or off gave the same values. Foot contact now plans the feet and moves the pelvis in `foot-contact`, as before, and a new `foot-seat` stage after `library` seeds, aims and writes the leg IK goals from the hips as they are posed in the end. The pelvis, trunk and head paths are bit-identical to before. Only the legs and feet move.

Headless, development and untuned rigs, 60 Hz, seed 1, viewer straight ahead:

| Check | Development rig, base 95abb5b12 | Change | Untuned rig, base | Change |
| --- | --- | --- | --- | --- |
| Issue reproduction, 14 s scored, standing library on: peak ankle error | 0.0779 | 0.00018 | not run | not run |
| Same, frames over 0.05 of 840 | 137 | 0 | not run | not run |
| Same, peak contact skate | 0.0029 | 0.0000012 | not run | not run |
| Same with the standing library off | 0.00017 | 0.00017 (identical) | not run | not run |
| The issue 437 trace four times (40 walks), both libraries: rest frames over 0.05 of 9,600 | 3,958 | 0 | 3,948 | 0 |
| Same, peak rest error | 0.140 | 0.00027 | 0.174 | 0.0014 |
| Same, worst moving error | 0.0001 | 0.0001 | 0.0172 | 0.0001 |
| Same, walks arrived | 40 | 40 | 40 | 40 |

`qa:motion3d diff` of `idle`, `idle-drive`, `speak`, `touch` and `walk` printed IDENTICAL for `root`, `channels` and `events` and DIFFERENT for `rot` from 1.5 s, when the library takes her standing. The largest difference is 7 to 8 degrees, in a lower leg. `lab:motion3d gate` verdicts are unchanged.

In the running app on Linux, inside a KWin QA display, each rig held a 120 s idle and walked one issue 430 cycle (chat moved by its grip, Come here, then eight moves with the chat closed and reopened), at base and with the change. The library held her standing fully for 77% to 90% of the resting samples. No resting sample on any run exceeded 0.05, at base or with the change: the resting error peaked at 0.0128 (base) and 0.0002 (change) in the development rig's idle, and at 0.0005 and 0.0003 in its walks; on the untuned rig it peaked at 0.0011 in both idles and 0.0013 and 0.0014 in the walks. Moving error peaked at 0.0053 (base) and 0.0013 (change) on the untuned rig and at 0 on the development rig. These sessions did not reproduce the earlier live floor of about 0.1, so the live runs show no regression but do not show the fix itself.

Open: the owner has not watched the change. The ticket's integrated rechecks run under issue 376.
