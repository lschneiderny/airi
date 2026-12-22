# The 30-second baseline before the motion library (2026-12-16)

[Issue 366](https://github.com/lschneiderny/airi/issues/366), the first slice of the [library spec](https://github.com/lschneiderny/airi/issues/365), records the current generated motion before the library changes it. All times are scored seconds after a 10 s warm-up; add 10 for the trace clock. The [qa-tools README](../../../../packages/qa-tools/README.md) has the commands.

The scene is the `performance` scenario, version 1, seed 1, on the development MMD rig (`AIRI_QA_MMD_MODEL`, leg length 9.71 model units, with eyes and fingers and no upper chest). Distances are in leg lengths: the walk goes 6.8 leg lengths to her right (66.0 model units on this rig). The camera is `lab:motion3d clip --camera progress` with front and side views. The cue clock: a look 58° right at 2.25, curious at 2.52, the goal at 4.25, a seeded glance back of 46° at 8.38, the arrival turn that faces her to the viewer by 14.0 (the walk's own, root yaw from 91° to −1°), a questioning tilt at 15, three phrases from 17.4 to 27.95 with ten accents, a look at 20.15, and a nod at 28.3.

| Measure, seed 1 | `performance` (directed looks) | `performance-attention` (ordinary attention) |
| --- | --- | --- |
| Gait modes | starting 4.25, walking 5.73, stopping 12.23, idle 14.15 | the same |
| Heel strikes, largest landing error, largest contact skate | 13 from 5.22 to 13.68; 0.0098; 0.0253 | the same |
| The glance back during the walk | a 46.7° gaze shift at 8.38 | none: the gaze stays on the route (`gaze-shift:0.00`, goal kind `travel`) |
| Arm collisions, penetration | 0, 0 | 0, 0 |

Travel arbitration drops the ordinary glance. Only the runner's directed look turns her head during the walk, so the directed take cannot stand for the app.

The walk reversal in `walk` version 3, seed 2, on the same rig reproduces the earlier reading exactly. The goal behind her comes at 33.0 and she stops. The right heel strikes at 34.367 as she starts back. The right foot's error is 0.0581, 0.0744 and 0.0806 over the three frames to the strike, above the 0.05 stage limit. The contact-point skate is 0.0659 on the next frame and falls to 0.0228 by the left lift-off at 34.533, 0.264 model units in total. These are measurements of the fault, not expected values.

VRM has no headless runner and no walk. Its baseline is the Three.js window stage's bundled idle, recorded live for 30 s on the bundled AvatarSample A, which the app build downloads, and on one private import. On Linux, inside a QA display:

```bash
pnpm qa:display up --name vrm-idle
pnpm qa:display run --name vrm-idle -- pnpm qa:app run --model packages/stage-ui/src/assets/vrm/models/AvatarSample-A/AvatarSample_A.vrm --say hello --record 30 --out .temp/qa/vrm-idle
pnpm qa:display down --name vrm-idle
```

The first launch in a fresh checkout can fail while Vite optimizes the Three.js dependencies and reloads the page; run it again. Neither shows travel. The desktop stage walks a VRM since issue 373 (below); this baseline predates it. Recordings, renders and the private models stay local.
