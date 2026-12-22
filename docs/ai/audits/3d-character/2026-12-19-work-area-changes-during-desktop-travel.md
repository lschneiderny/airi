# Work-area changes during desktop travel (2026-12-19)

[Issue 464](https://github.com/lschneiderny/airi/issues/464): on macOS the bundled VRM jumped home twice when the floor moved by 3 DIP, once in the middle of her arrival turn, and the jump left her under a free chat. The desktop stage page placed her at home on every new stage row, and any work-area change gives a new row. Main also bound the stage window to the home display on every display event, so on a display she had walked to the same change sent the window, and then her, home.

A new row now leaves her alone when every display keeps its id, order, origin and scale on the world x axis, no ground line shrinks, and her root is within reach (`rowKeepsRoot` in `@proj-airi/stage-shared/stage-world`). Her walk, goal, physics and performer carry on; the scenes take the new camera, and her placement, hit testing and the chat's clearance follow it. A display that arrives or leaves, a moved x axis, a new drawn size (including a work area short enough to cap her height), a shorter ground line, where a goal may lie beyond the new end, or a place out of reach still places her at home on the display the window covers. On `display-metrics-changed` main keeps the stage display while it is connected and resizes the window with its work area; added and removed displays still bring the window home.

In the running app on Linux, inside a two-output KWin QA display, a custom mode moved one output's height between 1080 and 1077 DIP, as the macOS floor did. Samples every 100 ms:

| Check | Base 6db6b0cb8 | Change |
| --- | --- | --- |
| At rest away from home | MMD jumped from 45.83 to home 24.02; VRM from 3.82 to 1.94 m | Stayed: MMD 45.94, VRM 3.83 to 3.84 |
| Mid-walk toward home | MMD jumped from 33.19 to home and dropped the goal; VRM goal ended `placed` | Walked on and arrived: MMD 23.995, VRM `arrived` 0.003 m |
| Stopping and the arrival turn | MMD from 44.55 to home; VRM from 3.68 m to home | Settled at the goal: MMD 0.115 away, VRM `arrived` 0.006 m |
| At rest on the other display | Window went home and she with it: MMD 119.22 to 24.02, VRM 9.19 to 1.94 m | Stayed on that display: MMD 118.76, VRM 9.16 to 9.21 m, then walked back |
| That display narrowed to 1400 DIP | not run | Placed at that display's reachable home: MMD 119.27 to 110.56, VRM 9.16 to 8.25 m |
| A free chat over home, she rests away from it, the floor moves and back, then 30 s | Placed home under the chat: her whole width inside it (MMD 369 DIP, VRM 212 DIP), and there 30 s later | Stayed beside it, 0 DIP inside, no walk home in 30 s; the chat still counted as covering home, and her home rectangle followed the floor (MMD y 494 to 491 to 494) |

`stage-handoff` and `stage-walk-skate` passed on both formats in the same session, and `qa:motion3d diff` of `walk`, `idle` and `performance` printed IDENTICAL between the base and the change.

The chat was opened from the Controls Island and moved over her home with its grip's arrow keys; its rectangle and the covering test were read from the stage page.

Open: any narrower display, and a wider display with a neighbour on its right, still place her at home. A metrics change during a crossing still ends the move as refused, as on the base, and the hand-off then holds. The macOS rerun belongs to issue 376.
