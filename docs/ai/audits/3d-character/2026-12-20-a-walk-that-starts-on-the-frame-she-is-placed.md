# A walk that starts on the frame she is placed (2026-12-20)

[Issue 489](https://github.com/lschneiderny/airi/issues/489): in the integrated recheck of issue 436 on 4d950390c, the MMD development rig's right foot reached the bottom edge of the view at 560 and 200 DIP. Both samples, like the 107 DIP reading above, came on the first walk after a character height change. The change puts her at the reachable home, and a cursor chase started before a frame had kept the stance she then stood in. Library travel planted her feet where she had stood before the move, 0.7 to 0.8 leg away. Its rig solver lowers her hips until every planted leg reaches its anchor, so she crouched through the turn by up to 110 DIP at 560 DIP. When the turn gave way to walking, the first foot to lift hung from those hips below the floor. A host placement (`MMDBody.rebase`) now drops the kept stance feet as well as the anchors, and the walk plants her feet where the library stands them. A turn in place and a clip's yield keep them, because her feet do not move there.

Headless, without physics, the rig stood 300 frames, was placed 0.75 leg away and given a walk 8 legs off on the same frame, both directions; the control placed her one frame before the goal:

| Rig | Lowest skinned vertex below her standing floor, base → change | Hips lowered by the solver | Contact skate, foot error (units) | Control |
| --- | --- | --- | --- | --- |
| Development (leg 9.71) | 0.28 to 0.30 leg → 0.019 leg | 0.36 to 0.39 leg → 0 | 0.20 to 0.36, 1.4 to 2.3 → 0, 0 | 0.017 leg, unchanged |
| Untuned (leg 9.36) | 0.31 to 0.33 leg → 0.028 leg | 0.39 to 0.42 leg → 0.0006 | 0.19 to 0.39, 1.3 to 2.5 → 0.0001, 0 | 0.028 leg, unchanged |

In the running app on Linux, inside a KWin QA display at 1920 × 1080, each rig walked to the right and to the left edge at 560 DIP. With the cursor resting at that edge, the height then went to 200, 900 and 560 DIP, and each change brought her home and restarted the chase. Every snapshot of the 7 s after a change carried the drawn and skinned extrema and the library's solve, about every 100 ms. "Below standing" is the lowest skinned body vertex minus her settled bottom at that height; the margin is the view's bottom edge minus the lowest drawn row.

| Rig, build | Changes where the solver lowered her hips | Hips lowered | Below standing, worst | Bottom margin, worst |
| --- | --- | --- | --- | --- |
| Development, base (two runs) | 6 of 12 | 0.15 to 0.86 leg | 275 DIP (at 900 DIP), off screen | 0 DIP (canvas edge) |
| Development, change (two runs) | 0 of 12, all 12 planted on the placement frame | 0 | 9.3 DIP | 11 DIP |
| Untuned, base | 3 of 6 | 0.14 to 0.81 leg | 112 DIP (at 560 DIP), off screen | 0 DIP |
| Untuned, change | 0 of 6, all 6 planted on the placement frame | 0.0006 leg | 10.4 DIP | 8 DIP |

With the change, the lowest vertex sat 3 to 16 DIP below the floor row on the development rig and 8 to 33 DIP on the untuned one: the sole reserve and a rolling toe in the turns and steps, as at rest. Where both were on screen, the drawn bottom matched the skinned bottom within 0.9 DIP. `qa:stage handoff` passed `stage-walk-skate` and `stage-handoff` on both rigs, and `pnpm perf:cost check` read ok. Issues 436 and 376 stay open for the integrated recheck and the owner's review.
