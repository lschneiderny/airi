# Explicit walks over the cursor chase (2026-12-18)

Issue 411 lets Come here and Go home finish before the cursor chase can take over, and then waits for fresh pointer movement. A cursor reading taken at or before the arrival, a resting pointer and a touch that renews her attention no longer walk her; a move of more than the chase's stop distance after the arrival does. Stop walking, a drag and a new explicit request still interrupt at once. One stand spot beside the chat, measured by the host from her drawn width and leg length, serves both renderers, the diagnostics and the director; a chat goal follows that spot while the chat window moves. The director reports how each goal ended (`goalEnd`: arrived, reached the cursor, replaced, held by a clip, cancelled, or no ground), so the travel host no longer calls an arrival with a same-frame request a replacement.

In the running app on Linux, inside a QA display, through the floating chat's composer with scripted replies, on the development MMD import (leg 9.71 units, tolerance 0.25 leg) and AvatarSample A (tolerance 0.19 units), with no page or main-process error:

| Check | MMD | VRM |
| --- | --- | --- |
| Request within tolerance | `come_here` ended `arrived` 0.15 leg from the spot; `go_home` ended `arrived` 0.02 leg from home | `come_here` ended `arrived` 0.011 units from the spot |
| Distant request with the pointer resting where she started | `go_home` from 3.5 legs away ended `arrived` 0.04 leg from home | `come_here` from the far right ended `arrived` 0.011 units from the spot |
| A chat message mid-walk | The tool goal stayed | The tool goal stayed |
| Pointer resting after arrival | No chase for 61 s | No chase for 8 s, past the 3 s dwell |
| Fresh pointer move | The chase started at once | The chase started at once |
| Her drawn rectangle against the chat | No overlap | No overlap, also after the arrival turn; the chat's opening move retargeted her walk to the new spot |

Open: the owner has not watched the runs, and the macOS retest is issue 376. The live runs did not reproduce a home under the chat: the chat attaches to her home, and on KDE Wayland its arrow-key move starts from the screen origin. Director and host tests cover that case with the issue's numbers. On MMD under KDE Wayland the stage hears of an opened chat only after she first moves, and the attached chat then follows her, so a distant `come_here` was not reachable there; both behaviours are the same on the base commit.
