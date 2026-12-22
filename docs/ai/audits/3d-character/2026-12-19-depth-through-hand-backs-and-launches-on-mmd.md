# Depth through hand-backs and launches on MMD (2026-12-19)

[Issue 430](https://github.com/lschneiderny/airi/issues/430): on macOS, a session that opened the chat, moved it and sent Come here, then moved, closed and reopened it eight times, finished all ten walks and still failed three live gates. Library travel's turns on a pivot ball leave her off the ground line. MMD kept its stage root on the line and put that depth on her hips. When Natural took her legs back, her hips slid to the line over feet that stood off it, and the next walk swung them out again from the depth the travel had kept. The [root carries depth ADR](../../adr/2026-12-19-library-travel-root-carries-depth.md) records the decision: the stage root carries her depth on MMD, as VRM's does. That ADR's status line says the owner chose this. The parent agent of the explore run made the choice under spec 365: it kept the residual depth that travel leaves her at, over a forced shuffle back to the line or a snap onto it. The owner has not reviewed it. A foot the library takes where it stands keeps its heading, and its ball when it stood on it. A stage goal more than a quarter leg off the line leads her back toward it, bending the walk by at most 10°.

Headless, on the 9.7-unit development rig with physics, the Mac trace's ten goals and facings in one continuous body, with Natural turning to the viewer between walks:

| Check | Base 95ddb973c | Change |
| --- | --- | --- |
| Moving contact skate, worst walk | 0.29 | 0.0013 |
| Moving foot error, worst walk | 1.31 | 0.013 |
| Release foot error, worst walk | 3.03 | 0.0036 |
| Release depth after the trace four times (40 walks) | 38.5 units and growing | -0.3 to 4.2 units, repeating with the trace |
| Worst arrival off the facing asked, 40 walks | 0° | 10.4°, inside the 20° tolerance |

In the running app on Linux, inside a KWin QA display, the same session as on macOS (development MMD rig, Natural idle, chat opened from the Controls Island and moved by its grip):

| Check | Base 95ddb973c | Change |
| --- | --- | --- |
| Moving skate, worst of the walks (automatic return) | 0.464 | 0.0025 |
| Moving foot error, worst of the walks (automatic return) | 1.37 | 0.0001 |
| Moving skate and foot error with Go home after each step | Not run | 0.0015 and 0.0011 |
| Moving skate and foot error on the untuned 9.4-unit rig | Not run | 0.0011 and 0.020 |
| Release foot error, worst walk | 0.52 | 0.045 |
| Largest depth off the line | 8.8 units | 4.5 units |

`qa:motion3d diff` of `walk`, `idle` and `performance` printed IDENTICAL between the base and the change: the generated gait does not move.

In a two-output KWin session, `qa:stage handoff` passed `stage-walk-skate` and `stage-handoff` on the development rig (skate 0.0044, foot error 0.00005, largest step back 0.030), the untuned rig (0.00006, 0.00006, 0.023) and both VRM samples (under 0.000005 m, step back 0.0075 m). One VRM run lost its DevTools target before walking and passed when run again.

Open: the owner has not watched the runs, and the macOS rerun is issue 376. Natural's turn on the spot can leave her standing on her toes with her legs at full reach. After 33 walks of the trace headless, both heels stood 2.3 units up with a resting foot error of 0.44. Launches from that stance err up to 0.20 and skate up to 0.038 headless, over the gates' 0.05 for the error. That is Natural's stance, not travel, and needs its own issue. Depth toward the viewer still changes what the viewer sees, as it did on the base. On the stage calibration a 20-unit model is drawn from about 100 units away, so each unit nearer makes her about 1% larger and sets her feet about 3 DIP lower. The floor line sits 8 DIP above the bottom of the work area. At the deepest live rest, 4.5 units, she was drawn 4.7% larger with her toes about 6 DIP past that edge; headless, the band let her rest up to 4.2 units nearer and pass 6.2 units mid-walk, about 12 DIP past it. Unbounded, 38.5 units would have made her 63% larger with her feet 188 DIP past it. A tighter bound in front of the line, from 0 to 0.2 leg, broke the landing on a goal that moves while she turns (issue 409), so the band stays symmetric. Her placement rectangle, which hit testing and the chat's clearance read, is projected at her x on the ground line on both renderers and ignores her depth, so at 4.5 units it is about 5% smaller than her drawing. A drag puts her back on the line; a walk to another display keeps her depth, and the band brings it back.
