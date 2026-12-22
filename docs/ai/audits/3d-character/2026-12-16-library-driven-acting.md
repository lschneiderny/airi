# Library-driven acting (2026-12-16)

The [whole-body acting spec](https://github.com/lschneiderny/airi/issues/365) replaces generated-only motion with a curated offline library: motion matching for travel and directed selection for acting, played by a shared performer on MMD and Three.js VRM. The [curated motion library ADR](../../adr/2026-12-16-curated-motion-library.md) records the source rule. The generated motion stays as the comparison.

| Ticket | Scope | Status |
| --- | --- | --- |
| [366](https://github.com/lschneiderny/airi/issues/366) | The 30-second performance and current MMD and VRM baselines | Done ([PR 377](https://github.com/lschneiderny/airi/pull/377)) |
| [367](https://github.com/lschneiderny/airi/issues/367) | The approved offline starter library: policy, tracks, travel index, validation, loading and the guard | Built: `packages/motion-library` holds starts, three strides and stops on both feet, a directed wave with either hand, and the idle the VRM stage now plays in place of `idle_loop.vrma` |
| [368](https://github.com/lschneiderny/airi/issues/368) | Match a walk and direct a wave on MMD and Three.js VRM | Built as a controlled trial: `@proj-airi/motion-driver-humanoid/library` and `pnpm lab:motion3d trial` (below). No app host plays it yet. |
| [369](https://github.com/lschneiderny/airi/issues/369) | New humanoid imports: calibration, the VRM Natural and Animation modes, failure and recovery | Built (below) |
| [370](https://github.com/lschneiderny/airi/issues/370) | Weight through short walks, turns, reversals and stops | Built in the controlled trial: turns on the spot, short steps, pivot stops, stride changes and reversals at a heel strike (below). In the app it plays through issue 373. |
| [371](https://github.com/lschneiderny/airi/issues/371) | Everyday acting: rests, support changes, glances, waves, nods, a bow, touch reactions, ordinary travel attention, a per-model style | Built: in the trial on both formats, and as directed acts in the app on MMD Natural and VRM Natural (below) |
| [372](https://github.com/lschneiderny/airi/issues/372) | Speech timing: library beats on the stresses of her played speech, with one opening lead-in | Built: in the trial on both formats, and in the app on MMD Natural while the library holds her standing and on VRM Natural (below) |
| [373](https://github.com/lschneiderny/airi/issues/373) | Matched desktop walking on Three.js VRM and MMD | Built: both renderers walk on the desktop stage with library travel (below) |
| [374](https://github.com/lschneiderny/airi/issues/374) | Interruptions, Stop walking and ordinary attention while she walks, on MMD and Three.js VRM | Built (below) |
| [375](https://github.com/lschneiderny/airi/issues/375) to [376](https://github.com/lschneiderny/airi/issues/376) | Display hand-off, platform verification | 375 built. 376 checks run on KDE Wayland and macOS (below); open on the owner's verdict, the defects found and the checks not yet run |

Done is the spec's 30-second performance on both formats, unseen rigs included, and live desktop walking and interruptions on both renderers, rated by the owner.
