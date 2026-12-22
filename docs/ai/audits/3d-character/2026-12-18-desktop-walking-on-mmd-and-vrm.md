# Desktop walking on MMD and VRM (2026-12-18)

Issue 373 plays library travel on the desktop stage on both renderers. `createStageTravel` in `@proj-airi/motion-driver-humanoid/library` carries her root across the stage in model units and turns her to face the heading the director asks for once she has stopped. A Three.js VRM walks through `TravelStageHost` in `@proj-airi/stage-ui-mmd`, which hosts the same body director as the MMD scene, and Natural's idle schedule there supplies her wanders in roam mode. The VRM's motion stays the only writer of its pose. On MMD, `MMDLibraryTravel` replaces the generated gait on the desktop stage: it holds her legs and base pose with the leg IK off, Natural's torso, head, arms and eyes write on top of it, and a clip that takes her body takes it at once. The classic window keeps the generated body; `qa:motion3d diff` printed IDENTICAL for the walk, settle, idle-drive, speak and performance scenarios between base and tip. Under library travel the diagnostics `locomotion.source` reads `library`, and skate and foot error are measured at the heel, ankle or ball each planted foot pivots on.

In the running app on Linux, inside a QA display, AvatarSample A and an MMD import each walked to requested goals on both sides and arrived, went home, walked to the opened chat, chased the cursor after a sent chat, and stayed or roamed with Follow me. No page or main-process error was logged.

After the merge with the standing library (issue 386), the MMD walk takes her legs over from the groove and center where her stance left them, turns her on the spot about the center where her feet stand, and lets the library performer carry her attention while she walks: Natural's fixation becomes the performer's look target, her eyes lead and her head follows, and she returns her gaze to the walk line before a start, stop, turn or the goal.

Walking limits, measured on the MMD import (leg length 9.71 units) at 10 snapshots a second, the larger of two runs of five walks each:

| Phase | Largest skate per frame | Largest planted-foot drift |
| --- | --- | --- |
| Start | 0.002 leg | 0.015 leg |
| Straight walking | 0.002 leg | 0.015 leg |
| Stop | 0.002 leg | 0.013 leg |
| Turn on the spot | 0.001 leg | 0.014 leg |
| Taking her legs over, up to the first frame at full weight | 0.023 leg | 0.035 leg |
| Handing her legs back | 0.018 leg | 0.050 leg |

The take-over figure is one frame: the run that sampled the end of the cross-fade read about 0.02 leg there, and the run that sampled before it read 0.012 leg.

Before the fix for [issue 387](https://github.com/lschneiderny/airi/issues/387), a turn on the spot drifted the planted foot by 0.34 leg with 0.10 leg of skate.

Frame intervals over 20 s in the QA display (requestAnimationFrame, median and 99th percentile), with the machine under a load average near 5:

| Build | Window, idle | Desktop, idle | Desktop, walking |
| --- | --- | --- | --- |
| Base (main before this change), MMD import | not run | 33.3 / 33.4 ms | 33.3 / 50 ms |
| This change, MMD import | 33.3 / 33.4 ms | 16.7 / 33.4 ms | 16.7–33.3 / 33.4–50 ms |

No frame in these runs took more than 100 ms; the 2.3 s stall seen once in an earlier run did not return. The QA display renders the MMD scene slower than the user's desktop in both modes. `pnpm perf:cost check` measures the headless runner, which does not play library travel.

Open: the owner has not watched the walks. Natural's gaze arbiter refuses an ordinary cursor glance while she travels, so in the running app she looks at the cursor only near the goal or after she stops; a glance that the arbiter grants is carried by the walk. Since [issue 406](https://github.com/lschneiderny/airi/issues/406), handing her legs back keeps each planted heel or ball within about 0.007 leg while her hips return from the depth the walk left them at, and taking them over holds the feet within 0.0001 leg. Dragged to the left edge, her placement could overhang the display by about 15 px; issue 375 bounds the drag by her drawn rectangle. Relaunch was checked only as a reload, because the QA session starts each run with a fresh profile. VRM touch does not reach the mind, so a poke does not start a chase there. VRM measured no skate then; issue 407 added its `locomotion` and `feet` diagnostics. Stop and interruption behavior is issue 374, and crossing displays is issue 375.
