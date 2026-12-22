# The floating chat on KDE Wayland (2026-12-18)

Issue 416 lets the stage see a floating chat as soon as KWin shows it. Electron emits no `move` for a native Wayland window, and the chat's rectangle is unreadable until the shown window binds to its compositor identity, so the opened chat stayed invisible to the stage until something else moved it. The chat now also listens to the compositor's rectangle reports, as the stage, widgets and caption windows already did. The chat grip's arrow keys now start from the rectangle main reads, not from `window.screenX`, which reads 0 there.

In the running app on Linux, inside a KWin QA display, with her standing still, no diagnostic walk, and no forced gaze or gait: on the base, 15 s after the Controls Island opened the chat, KWin showed it at 700, 220 and the stage still had no chat target. With the change, the stage target arrived 1.8 to 2.0 s (MMD) and 1.7 s (VRM) after the click and equalled KWin's rectangle. On the base, one Shift+Right on the grip put the chat at 64, 0; with the change it moved the attached chat by 1 px against the magnet, and two Shift+Left presses tore it free 128 px to the left.

Through the real composer with scripted replies, on the development MMD import (leg 9.71 units) and AvatarSample A, with no page or main-process error:

| Check | MMD | VRM |
| --- | --- | --- |
| Chat opened beside her home | The chat spanned x 700 to 1220 with her home at x 688, so it covered only her drawn figure, not her home point; she stepped beside the attached chat | Same; the chat flipped to her other side |
| Near `come_here` | Walked 0.43 leg and ended `arrived` 0.02 leg from the spot | Ended `arrived` 0.011 units from the spot without a walk |
| Chat placed with the grip keys | Free at x 1384, 762 px (2.7 legs) from her centre | Free at x 1400, 658 px from her centre |
| Distant `come_here`, after moving the pointer to its resting place had chased her away | Walked 2.6 legs and ended `arrived` 0.03 leg from the spot | Walked about 820 px and ended `arrived` 0.038 units from the spot |
| Tool calls | Both `come_here` calls accepted, none refused | Both accepted, none refused |
| A chat message mid-walk | The tool goal stayed | The tool goal stayed |
| Bounds after the distant arrival turn, x and width in px | Her drawn rectangle 945, 366; the chat 1384, 520 (KWin and the stage agree) | Her rectangle 1092, 217; the chat 1400, 520 (KWin and the stage agree) |
| Clearance from the chat after the arrival turn | 73 px | 91 px |
| Pointer resting after arrival | No chase for 8.7 s | No chase for 8.6 s |
| Fresh pointer move | The chase started at once | The chase started at once |

Open: the owner has not watched the runs, and the macOS retest is issue 376. A pointer drag on the grip moves the chat at about half the hand's speed under KWin (a 100 px drag moved it 50 px), because the renderer's pointer `screenX` counts from the window; the arrow keys place it exactly. After the MMD chat approach, the arrival turn left her 3.6 units back from where she arrived, the root travel that issue 409 owns.
