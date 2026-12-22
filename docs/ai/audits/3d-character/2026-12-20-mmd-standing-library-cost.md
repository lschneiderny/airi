# MMD standing library cost (2026-12-20)

[Issue 477](https://github.com/lschneiderny/airi/issues/477), second step. On macOS at 14d392800, six matched Come here walks gave AIRI sums of 4.1, 3.8 and 4.00000006 ms when the standing library held the full share at the start, against 3.5, 3.6 and 3.7 ms at zero share. The library stage p95 was 0.6 against 0.2 ms, the median locomotion p95 was 1.4 ms in both groups, and the per-frame library mean before the request was 0.637 against 0.131 ms. An earlier retest at 4378518ab read 3.4 and 3.5 ms at idle, 4.0, 4.7 and 3.5 ms for Come here, 3.8 ms for both Open chat runs and 4.0 ms for both Go home runs, where each 4.0 was 4.000000059604645 ms before rounding. Physics p95 there was 25.5 to 27.3 ms and stays outside the AIRI sum.

A throwaway harness ran the `library` stage, which calls `createMMDLibraryBody.run`, alongside library travel on both rigs for 1,900 frames at 60 Hz with physics: standing at full share, speech, two waves, a nod, cursor attention, fades in and out of the share, a walk started at full share with the legs held, a reversal, a stop, a restart during the release, arrival and rest. On the development rig at full share the stage took about 0.58 ms and 7,246 world-matrix multiplications, against 0.12 ms and 1,127 at zero share. `layer` and the rig solve took 0.43 ms of that, the rig solve alone 0.03 ms, and the attention point conversion 0.075 ms at every share. `layer` refreshed the whole model at its start, the subtree under each bone after writing it, and the hips translator's subtree twice, about 5.5 passes over the skeleton in each frame, on top of the full refresh in the attention point conversion. The library performer's step took about 0.06 ms and has no redundant part.

`run` now refreshes the whole model once, after its last write, in the frames where it read an attention point or ran its layer; the old code refreshed it at least once in exactly those frames. Each write reads its parent through `getWorldQuaternion` or `translate`, which bring that bone's ancestors up to date, so the writes in between need no refresh. The public `toLibrary`, which the wave target calls outside the frame, keeps its own refresh. Ownership, stage boundaries, measurements and limits are unchanged.

| Check | Base 14d392800 | Change |
| --- | --- | --- |
| Posed (before IK and physics) and final bone matrices, every frame of the harness journey, both rigs | reference | bit-identical |
| Library stage multiplications per full-share frame, development rig / untuned rig | 7,246 / 3,711 | 1,292 / 755 |
| Library stage full-share mean, development rig (3 interleaved runs each, loaded host) | 0.583 to 0.591 ms | 0.200 to 0.206 ms |
| Library stage full-share p95, development rig | 0.655 to 0.659 ms | 0.230 to 0.263 ms |
| Library stage mixed-share mean, development rig | 0.605 to 0.622 ms | 0.231 to 0.249 ms |
| Library stage full-share mean, untuned rig | 0.363 to 0.372 ms | 0.160 to 0.164 ms |
| Library stage walking p95, development rig / untuned rig | 0.399 to 0.416 / 0.256 to 0.260 ms | 0.181 to 0.182 / 0.142 to 0.148 ms |
| Library stage zero-share mean, both rigs | 0.12 / 0.09 ms | unchanged |
| `qa:motion3d diff`, 8 scenarios on the development rig and 3 on the untuned rig | | 11 of 11 IDENTICAL |
| `qa:stage handoff` in a two-output KWin session: `stage-walk-skate` and `stage-handoff` | PASS on both rigs. Skate and foot error at most 0.000043 and 0.000051; largest step back 0.031 | PASS on both rigs. Skate and foot error at most 0.000043 and 0.000047; largest step back 0.040 in the first development-rig run, 0.031 in its repeat, and 0.030 on the untuned rig |

The harness timings are Node on a host that other sessions loaded. They rank the calls but do not predict the Mac's numbers; the Mac's per-frame means before the request, 0.637 and 0.131 ms, match the harness's 0.58 and 0.12 ms closely.

Open: the quiet macOS repeat of the matched Come here pairs, which says whether the full-share starts now stay under 4 ms. Locomotion p95 still reaches 1.4 ms there and is the largest remaining stage.
