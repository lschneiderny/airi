# Hit test reach for swinging feet (2026-12-20)

[Issue 482](https://github.com/lschneiderny/airi/issues/482): the desktop stage read the pixel under the cursor only inside her standing placement rectangle plus 8 DIP, and let every click through outside it. A turn or a stride draws a leg or a shoe past that rectangle: a planted trailing foot stays put on screen while the rectangle slides on. A click on that shoe reached the desktop.

The read planner and the click-through decision now share one bound on MMD and VRM: the standing rectangle widened to at least her height, about its center, with its top and bottom unchanged. Pixel alpha still decides inside it. In the added band only a limb or the desktop is drawn, so there one empty read releases the pointer without the hair-edge debounce, and a hit counts only when it was read at the current cursor. Placement, the Controls Island, the controls' hide check, Stop walking, drag limits, Live2D and the classic window keep the standing rectangle.

On 2026-12-20, in a one-output KWin QA display with private audio, the real KWin pointer and the stage page's own state were logged on every frame. AvatarSample A and the development MMD rig walked to a chat at the right edge and back, at 560 and 900 DIP, with the pointer held still at leg height on her path. The VRM rows at 560 DIP compare the base with the final change:

| Check | VRM base | VRM change | MMD change |
| --- | --- | --- | --- |
| Largest drawn overhang past either side of the standing rectangle | 52 DIP | 52 DIP at 560, 60 at 900 | 79 DIP at 900 |
| Frames drawn outside the area the hit test reads | 338 of 17,212 | 0 of 51,429 | 0 of 5,329 |
| Frames with a drawn shoe under the still pointer outside the old pad that held the pointer | 2 of 10, each one frame late as her rectangle passed | 6 of 11 | none crossed the pointer there |
| Leaving her body for an empty band pixel: release, and a click 300 ms later | not run (the old pad releases outside it at once) | 0 to 17 ms; passed through | not run |
| Readback calls with the pointer resting in the band, per second | none | about 29, mean 0.04 to 0.07 ms | about 28, mean 0.06 to 0.20 ms |

Over her body the same calls average 0.05 ms on VRM and 0.09 ms on MMD. A click on an empty band pixel passed through on both renderers. `pnpm perf:cost check` read `ok`. A still pointer re-reads every 100 ms, so a shoe that crosses it in less time can pass unread. Before review, the band kept the 250 ms debounce, and 2 of 2 real clicks on such a shoe reached her canvas; on the final change the shoe stayed 66 ms and the harness's click arrived about 180 ms after it saw the shoe, after the release. The canvas also draws the presence bubble about 52 DIP above her head after a message, at any height; it stays outside the bound. Native macOS clicks are open and belong to issue 376.
