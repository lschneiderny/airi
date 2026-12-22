# Stop walking under the pointer on KDE (2026-12-19)

[Issue 442](https://github.com/lschneiderny/airi/issues/442): on KDE, a pointer aimed at Stop walking during a distant Come here or Go home rarely caught it. The Island rides on her top edge at her walking speed, 270 to 350 DIP/s, and held still only once the pointer was on it, so a move aimed at the button ended where the button had been. When the pointer did rest on it, KWin sometimes reported that the pointer had left the stage window; the Island's hover then read outside until the pointer moved, click-through released the window, and the press reached the desktop. A walk that ended under a resting pointer removed Stop walking and slid Chat under the press.

The desktop page now decides the hold in its frame loop from the host cursor (`resolveControlsHold`): the Island stays where it is while the cursor is within 64 DIP of it, and for 250 ms after it leaves. The window keeps the pointer while the host cursor is on the Island, whatever its hover says. Stop walking stays on a held Island after the walk ends and goes when the hold ends, and only MMD and VRM offer it. A new display or work area drops the hold. The Island is measured before the cursor first comes near her, and the approach check widens her rect by its size, so an Island wider than she is holds as well; at the 200 DIP minimum height the Island stayed inside her rect on MMD and stuck out 16 DIP below her feet on VRM, off the bottom of the screen.

In the running app on Linux, inside a KWin QA display, with the actual pointer through KWin's EIS: the cursor chase or a grip drag puts her far from the request's goal, the driver waits for Come here or Go home to start the walk, aims at Stop walking with a lead for its speed, corrects until the pointer rests on it, and presses there. Base results are from before the rebase onto the orthographic stage; change results are from the final code:

| Check | Base e3245dae3 | Change |
| --- | --- | --- |
| MMD, 1x | 1 of 3 presses stopped her; twice the pointer reached the button only as the walk ended and the press passed through | Mid-stride, while walking: right 1, left 1. One more press stopped her while she was already braking |
| VRM, 1x | 0 of 2: the Island slid 221 DIP from under the resting pointer once; once it held, but the press passed through | Mid-stride: right 2, left 1. One more while braking |
| MMD, 1.5x scale | not run | Mid-stride: right 1, left 1. Three more while braking, after a driver that waited 1.1 s between resting and pressing |
| VRM, 1.5x scale | not run | Mid-stride: right 1, left 1. One more while braking, and one on an Island still held after she arrived |
| MMD, a bow holds Come here | not run | The held goal dropped and the bow played on; Stop clip then ended the bow and started nothing |
| Pointer 40 DIP beside or above the Island, MMD and VRM 1x | not run | The Island held; the press passed through; she walked on; the Island followed her again after the pointer left |

No press missed while she walked. After every stop the goal was gone at the next probe, she braked and turned to rest within 4 s, no goal returned within 4 s, and the next request walked her. No walk started with a step the wrong way. Sixteen trials started no walk and were not counted: the goal was where she already stood, because the attached chat now sits beside her home and Come here stops at its near side, or a grip drag meant to move her home started under the chat. One narrow trial aimed the pointer off the screen and stopped the driver. VRM has no exposed action, so no user path holds a VRM walk.

Open: an attached floating chat stays above the stage window, so a walk under it hides Stop walking from the pointer, and a grip drag that starts under it does not reach her. A reversal at the start of a walk still carries her up to 9 units the old way (issue 441).
