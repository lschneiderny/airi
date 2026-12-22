# Automatic returns beside a chat over home (2026-12-19)

[Issue 431](https://github.com/lschneiderny/airi/issues/431): on macOS, 20 s after Come here settled her beside a free chat that spanned her home, the automatic walk home took her into the chat, on MMD and VRM. The main process now tells the stage whether the floating chat is attached. The desktop page marks a free chat that reaches more than 16 DIP across her rectangle at home (`chatCoversHome`), once for both renderers, and the director holds the automatic walk home while it does. A walk home under way when a chat moves over home ends where she is, and a held one goes. The saved home does not change; an attached chat follows its anchor and never counts; Go home, Come here, Stop walking, drags and entering the stage are unchanged.

In the running app on Linux, inside a KWin QA display, with the chat opened from the Controls Island, torn free and placed over her home with the grip's arrow keys, and Come here sent through the floating chat's composer with a scripted reply, sampled every 100 ms for 50 s after the arrival:

| Check | Base 95ddb973c | Change |
| --- | --- | --- |
| Walk home after Come here, home under the chat (MMD, VRM) | Started 18.9 s and 18.6 s after the arrival | None in 50 s |
| Clearance from the chat after 50 s (MMD, VRM) | Inside it: -429 and -367 DIP | 66 and 59 DIP |
| Home dragged near the left and right edges, both renderers | Not run | None in 50 s; 53 to 73 DIP clearance |
| Chat moved clear or folded | Not applicable | One walk home 2.1 to 3.6 s later, arrived within 0.05 units (MMD) and 0.003 m (VRM) |
| Chat moved back over home during the walk home (VRM) | Not run | The walk ended `cancelled` where she was |

Before the 16 DIP margin, moving the chat clear past her home let the magnet snap it flush against her home rectangle and let it go 2 to 3 DIP over the edge, so the walk home started and ended at once and waited another 20 s. `qa:motion3d diff` of `walk`, `idle` and `performance` printed IDENTICAL between the base and the change.

Open: the owner has not watched the runs, and the macOS retest is issue 376. A saved home beyond the reachable ground was measured at the saved point, not where she lands; issue 433, below, fixed that. The overlap test uses her rectangle at home projected from the current pose, a few DIP off under perspective.
