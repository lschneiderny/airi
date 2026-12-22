# VRM frame measurement on both hosts (2026-12-20)

[Issue 476](https://github.com/lschneiderny/airi/issues/476): `qa:stage measure` had no VRM numbers. Nothing fed VRM frames into the motion diagnostics' frame metrics, the window stage published no VRM snapshots, its VRM hit test reported no readback, and on Linux the tool moved a CDP pointer, which never reaches the hit test.

The VRM model now takes a frame meter and, only while a measurement runs, times its steps at the boundaries the runtime trace already used. `vrm.travel` and `vrm.motion` cover Natural's travel, posing and attention; the three-vrm steps and `render` count as renderer internals. Both hosts measure through `SceneFrameMeter`, which gives each shown model new metrics, so a rig switch or an unload ends a running measurement without a result. The window stage's VRM hit test reports each render-target read. On Linux inside a KWin QA display, `measure` circles the real pointer through KWin's EIS, and it rejects a run with no frames, no stages, no readback, a model change, or no running snapshot. `measure --pairs --model <model>` imports the model on a fresh profile for each run; the [QA tools README](../../../../packages/qa-tools/README.md#stage-gates) has the recipe.

On 2026-12-20 at 81ba413c8, in a one-output KWin QA display at 1920×1080 with private audio, `qa:stage measure --pairs 3 --seconds 60 --settle 10` measured the bundled AvatarSample A and, as the control, the development MMD rig. Every run moved the real pointer through KWin's EIS (`load.pointer.method` `kwin`), and `qa:stage gate` passed `stage-frame-budget` on both:

| Check (limit) | VRM, AvatarSample A | MMD control |
| --- | --- | --- |
| Complete runs | 6 of 6 | 6 of 6 |
| Desktop p95 AIRI stages (≤ 4 ms) | 2.7, 2.7, 2.6 ms | 3.6, 3.5, 3.6 ms |
| Median desktop/window FPS (≥ 0.9) | 0.9947 (window 39.95 to 40.16 fps) | 1.151 (window 40.25 to 43.46 fps) |
| Desktop readback mean (≤ 1 ms) | 0.063 to 0.067 ms | 0.115 to 0.121 ms |
| Median desktop max − window max (≤ 1 ms) | −10.1 ms | −0.3 ms |
| Window readback mean, max | 3.66 to 4.78 ms, up to 16.7 ms | 0.123 to 0.136 ms, up to 3.1 ms |

On VRM the largest AIRI step is `vrm.travel` on the desktop, at a p95 of 1.4 to 1.5 ms, then `vrm.motion` at 0.9 to 1.1 ms on both hosts; `render` reads 0.9 to 1.0 ms and `three-vrm.springBone` 0.3 to 0.4 ms. The gate does not judge the window's readback. The window VRM hit test renders the whole scene into its own target and reads it back synchronously, so it costs about 30 times the MMD window's read, and its longest read took 16.7 ms. The headless `idle`, `walk` and `performance` runs were IDENTICAL between the base and the change, and `pnpm perf:cost check` read `ok`.

The 1-minute load average stayed between 2.7 and 4.4 during the measured runs, and a Linux run is never marked invalid for it. An earlier attempt on the same commit completed only window pairs 2 and 3 and desktop pair 3: the other three runs timed out on the 300 s quiet check, at load1 3.40 to 5.61. It is kept with its records and is not part of the result.

Open: the window VRM hit test's readback cost, the snapshot's `driver` field, which reads `classic` on a VRM scene, and the macOS pairs and owner review, which belong to issue 376.
