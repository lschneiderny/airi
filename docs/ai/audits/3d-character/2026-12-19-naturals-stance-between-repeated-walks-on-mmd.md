# Natural's stance between repeated walks on MMD (2026-12-19)

[Issue 437](https://github.com/lschneiderny/airi/issues/437): after the depth fix of issue 430, the same trace run four times (40 walks) still left her on her toes at rest with her legs at full reach, and launches from that stance broke the moving gates. Headless, the fault needs the viewer straight ahead of her, so each arrival facing leaves her turned from home and Natural turns her back. It starts at the first walk, not after 33, and has two causes:

- Natural kept shifting her weight while library travel carried her legs, so her free heel was already lifted about its ball when travel handed a planted heel back. The hand-back keeps that heel where it stands, so the foot turned toe-down about it, its ball sank 0.15 units through the floor, and the leg could not reach the flat anchor planted there. The performer now takes `feetCarried` and centres her weight while another writer carries her feet, as it does through a turn; the free heel rises with her next weight shift after the hand-back.
- MMD's foot stage summed Natural's turn steps into a planned yaw that only the generated gait reset. Library travel hands her facing to the root, so after a few walks that ended facing away, her next turn set each foot down far from her hips: 135° after 23 walks, with legs too twisted to reach and heels standing up to 2.3 units. A rebase or a hand-back in place now resets it.

Headless, the trace four times with the viewer straight ahead, 60 Hz, physics, seed 1, 4 s rests:

| Check | Development rig, base 9e00d56d6 | Change | Untuned rig, base | Change |
| --- | --- | --- | --- | --- |
| Walks arrived | 40 of 40 | 40 of 40 | 40 of 40 | 40 of 40 |
| Moving skate, worst walk | 0.037 | 0.0001 | 0.043 | 0.0008 |
| Moving foot error, worst walk | 0.127 | 0.0046 | 0.186 | 0.032 |
| Walks over 0.05 moving error | 4 | 0 | 7 | 0 |
| Release foot error, worst walk | 0.0041 | 0.0017 | 0.0025 | 0.0010 |
| Resting foot error, worst walk | 0.448 | 0.000 | 0.464 | 0.001 |

In the running app on Linux, inside a KWin QA display, the issue 430 session four times (chat opened from the Controls Island, moved by its grip, Come here, then eight moves with the chat closed and reopened; automatic returns):

| Check | Development rig, base | Change | Untuned rig, base | Change |
| --- | --- | --- | --- | --- |
| Walks | 16 | 22 | 33 | 38 |
| Moving foot error, worst walk | 0.0010 | 0.0026 | 0.234 | 0.0048 |
| Release foot error, worst walk | 0.038 | 0.0052 | 0.843 | 0.0011 |
| Resting foot error, worst walk | 0.526 | 0.140 | 1.213 | 0.125 |

`qa:motion3d diff` printed IDENTICAL for `idle` and `performance` and DIFFERENT for `walk` from 10.5 s: library travel now stands her centred while it carries her, so her hips sit up to 0.81 units from where they were, and the right upper leg turns up to 15°. `lab:motion3d gate` gave the walk run the same verdicts at base and change; its one failure, the head spike rate, was 11.8 and is 12.2 per minute.

Open: in the running app she rests with a foot error of about 0.1 units on one leg even without walking. A two-minute idle session reached 0.123, with 30% of frames over 0.05, and the issue 430 runs show the same floor. The ankle misses its IK goal while the goal stands within the leg's length, so the solve does not converge. Headless runs with 20 s rests at 60 Hz and 30 Hz stayed under 0.031 because they attached library travel but not the standing library; [issue 448](https://github.com/lschneiderny/airi/issues/448), below, found and fixed the cause. The owner has not watched the runs; the macOS rerun is issue 376.
