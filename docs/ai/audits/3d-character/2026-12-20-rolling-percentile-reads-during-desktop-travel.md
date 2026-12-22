# Rolling percentile reads during desktop travel (2026-12-20)

[Issue 483](https://github.com/lschneiderny/airi/issues/483): on macOS at ed137a212 every accepted VRM desktop action read an AIRI p95 sum of 4.5 to 4.9 ms against the 4 ms reference. In a profile, sorting for the rolling p95 took 55.9% of the samples inside travel. Each diagnostics publication calls `timings()` and `measurement()`, and while a measurement ran both sorted the same 600-sample window of every stage.

Each stage's rolling window now keeps its p95 until the next write to it, so a publication sorts each written stage once. The window, the index rule, the full-run p95 and the measurement lifetimes are unchanged. Node tests compare every read against a sort on every read through seeded MMD and VRM histories of 30,000 steps, with full and wrapped windows, zero times, ties, repeated reads and restarted measurements. On Linux, `frame-metrics.bench.ts` timed six frames and one publication on warm windows in three alternating rounds: 0.864 to 0.872 ms before and 0.440 to 0.454 ms after for the 16 VRM stages, 0.601 to 0.603 ms and 0.308 to 0.317 ms for 11 MMD stages. Six frames without a publication stayed at 0.009 and 0.006 ms.

On macOS the app's meter measured the change at runtime head 875328809 with the bundled VRM, in two quiet sequences of 1,326 scored frames each, after 738 and 748 priming frames. Each of the ten checks read an AIRI p95 sum under the 4 ms reference, after warm-up. The narrowest margin was 0.1 ms:

| Action | Previous stock run | Sequence A | Sequence B | `vrm.travel` p95 A / B |
| --- | --- | --- | --- | --- |
| Idle | 4.9 ms | 3.6 ms | 3.5 ms | 1.7 / 1.7 ms |
| Short turn | 4.5 ms | 3.5 ms | 3.6 ms | 1.6 / 1.7 ms |
| Later idle | 4.7 ms | 3.5 ms | 3.6 ms | 1.6 / 1.8 ms |
| Distant Come here | 4.7 ms | 3.9 ms | 3.7 ms | 1.9 / 1.8 ms |
| Go home | 4.6 ms | 3.6 ms | 3.6 ms | 1.7 / 1.8 ms |
| Median | 4.7 ms | 3.6 ms | 3.6 ms | 1.7 / 1.8 ms |

All six requests were accepted and arrived. Both distant approaches travelled 604 DIP and both returns 582 DIP, and every arrival ended within 2.8 DIP. The frame interval p95 stayed at 34.3 to 34.7 ms, and one later-idle interval reached 47 ms for a reason not yet known, so the change shows no frame rate gain. Both sessions had no page errors. The first launch was retried after its target closed, and sequence A logged one Chromium shared-image mailbox error before scoring. An earlier throwaway cache on the Mac read medians of 3.6 and 3.7 ms. These runs did not move the native pointer and give no readback cost or paired frame-budget verdict.

Open: fresh KDE timing with the real pointer and readback, for issue 376.
