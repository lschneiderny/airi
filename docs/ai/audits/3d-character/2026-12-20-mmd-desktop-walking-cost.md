# MMD desktop walking cost (2026-12-20)

[Issue 477](https://github.com/lschneiderny/airi/issues/477): on macOS at a4819f0e3 the locomotion stage took 1.8 to 2.2 ms at p95 while the MMD rig walked on the desktop stage, against 0.7 to 0.8 ms at idle, and the AIRI stage sum reached 5.0 ms against the 4 ms reference. That stage runs `MMDBody.advance` and `MMDLibraryTravel.apply`. Issue 476 owns the VRM measurement and the paired stage gate.

A throwaway headless harness drove library travel, which the `qa:motion3d` scenarios do not run, on the development rig (1,117 bones) and the untuned rig (580 bones). It ran one fixed journey at 60 Hz with physics: a walk, a reversal mid-walk, a stop, a new walk started during the release, a second walk, arrival and rest. It timed each call and counted world-matrix multiplications. On the development rig, a walking frame cost about 7,600 multiplications in the locomotion stage against none from travel at idle, which is about seven passes over the whole skeleton. `apply` updated every bone below each bone it wrote, after each write, about 4.8 passes. `advance` then refreshed the whole model again after the host's `setPose` had done so. The library performer's own step (`travel.step`, matching, the rig solve and pose composition) took about 0.12 ms with no single redundant part, and the performer ticks inside `advance` cost the same at idle and walking.

`apply` now updates each written bone alone. Every write reads its parent through `getWorldQuaternion`, which brings that bone's ancestors up to date, and one pass from the written bones that no other written bone holds updates everything below them at the end. While the library takes her legs from a stance, the planted-leg re-solve still updates each leg's bones after it turns them. `MMDBodyRoot` now states that `setPose` leaves the world matrices of the model and every bone up to date. All three hosts already did, so the body no longer refreshes them a second time. The stage boundaries, measurements and limits are unchanged.

| Check | Base 725119641 | Change |
| --- | --- | --- |
| Posed (before IK and physics) and final bone matrices, every frame of the harness journey, both rigs | reference | bit-identical |
| Locomotion stage multiplications per walking frame, development rig | 7,601 | 2,491 |
| `apply` walking mean, development rig (3 interleaved runs each, loaded host) | 0.415 to 0.425 ms | 0.141 to 0.159 ms |
| `followLibrary` walking mean, development rig | 0.169 to 0.171 ms | 0.084 to 0.096 ms |
| Locomotion stage walking mean, development rig | 1.24 to 1.32 ms | 0.88 to 1.02 ms |
| Locomotion stage walking mean, untuned rig | 0.91 to 0.98 ms | 0.68 to 0.89 ms |
| Locomotion stage idle mean, both rigs | 0.51 to 0.68 ms | 0.49 to 0.68 ms |
| `qa:motion3d diff`, 8 scenarios on the development rig and 3 on the untuned rig | | 11 of 11 IDENTICAL |
| `qa:stage handoff` in a two-output KWin session: `stage-walk-skate` and `stage-handoff` | PASS on both rigs. Walking skate and foot error at most 0.000043 and 0.000045; largest step back 0.033 | PASS on both rigs in 3 runs. Skate and foot error at most 0.000043 and 0.000040, except one snapshot of 0.0018 at the start of a turn in the first development-rig run, which a repeat did not show; largest step back 0.030 |

The harness timings are Node on a host that other sessions loaded. They rank the calls but do not predict the Mac's numbers. The harness measured no eye lead or foot contact separately: those read from the bone matrices, which did not change.

Open: the quiet macOS repeat with the app's meter alone, which says whether all three walking interactions now stay under 4 ms; no live frame timing was taken on Linux. Physics stays outside the AIRI sum and unchanged. The generated gait also lost the second refresh; its scenarios printed IDENTICAL. Reversal, release and a restart during release were driven only headless; the live runs covered the hand-off journey.
