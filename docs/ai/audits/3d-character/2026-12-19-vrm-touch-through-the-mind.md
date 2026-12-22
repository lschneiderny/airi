# VRM touch through the mind (2026-12-19)

[Issue 444](https://github.com/lschneiderny/airi/issues/444) sends a VRM poke through the character mind, as MMD and Live2D pokes go. While VRM Natural plays on the desktop stage, a poke on the head or an arm becomes one `touch` stimulus, and the mind decides the touch reaction, the mood dose and the attend window under its existing policy. VRM pokes never spoke before, so they stay out of the situation, as before, and the mind gets no voice view for them: they start no spoken reaction and add to no poke burst that a later MMD or Live2D poke could speak for. Recording them in the situation needs poke tracking that keeps silent pokes out of the burst count. The stage performs the reaction with the VRM's own expression and Natural's library touch act. VRM declares no face, so the mind marks no moment. The classic window, the animation mode, a model still loading and a foot keep the local response: the expression, and Natural's act where it plays.

In the running app on Linux, inside a KWin QA display, with real pointer clicks on the drawn model and a read-only probe of VRM Natural's frames, on AvatarSample A and an untuned VRM 0.x rig:

| Check | Before (main) | With the change |
| --- | --- | --- |
| Poke on the head during a bow | Local head reaction on the next update; no mind step | One mind step (touch reaction, mood, attend; no voice view). On the next update after the answer, 2 to 28 ms later, Natural chose the head reaction and interrupted the bow, both feet planted |
| Second poke on an arm 0.9 s later, while she recovers | Local side reaction | A second mind step; the side reaction replaced the head reaction on the next update. The bow was not chosen again, and no frame lacked support |
| Poke on the head mid-walk on a `go_home` route, about 300 to 420 px/s | Local reaction while walking; no mind step | One mind step; the head reaction started on the next update while she walked. The goal stayed the same in every frame, she stopped at it, and no frame lacked support |
| Poke on a foot | Local expression | Local expression; no mind step |
| Classic window, and the animation mode on the desktop stage | Local response | Local response, no mind step; in the animation mode Natural refuses the act, as before |
| MMD, development rig | Poke reaches the mind | Same: touch reaction, mood, moment and attend |

The window clicks went through CDP at client coordinates, because Wayland does not report the window's screen position. In the first run a second poke mid-walk arrived after she stopped; in the recheck after review both landed while she walked, and the arm reaction replaced the head reaction on the next update, with the goal unchanged and every frame supported. Live2D was not run live; its touch bindings are unchanged.

Review found that `VRMMotion` kept the last act after the performer took it, so placing her again, as a drag or a display hand-off does, replayed that touch reaction. It now clears the act on the frame the performer takes it. In the running app, placing her as a drag does 3 s after a head poke started no act over the next 2.5 s.

Open: the owner has not watched the change. The ticket's integrated rechecks run under issue 376.
