# Feet on the ground through swing and roll (2026-12-21)

[Issue 491](https://github.com/lschneiderny/airi/issues/491): issue 490 raised the VRM floor row so her soles stay on screen. Her feet still passed below the floor her motion stands on: in the issue 490 runs, up to 0.023 m on AvatarSample A and 0.019 m on the untuned VRM. The fault sat in the shared library leg solver, so MMD library travel had it too.

The library's reference tracks carry it. On the reference body, the late-swing heel passes up to 0.0187 leg below the ground and the toe-off ball below it too, while the validator judges only planted pivots within 0.012 leg of the ground. The solver passed this through. A swing foot had no ground, a flat foot kept the track's toe-down pitch, and a ball roll pivoted on the ground point under the toe joint, so the joint and toes sank as the heel rose.

The solver now:

- rolls a ball on its toe joint, held at the joint's rest height (`heldPivots`);
- bends planted toes there instead of letting them dip under the ground;
- keeps a flat foot's ball from tipping below its heel;
- after the hips drop, lifts a swing foot's ankle just enough to keep heel, ball and toe sole at or above the ground;
- keeps a roll's re-pitch clear of the ground, sweeping to the nearest clear degree where the track's own pitch is not clear;
- eases a released foot from its last solved turn.

MMD library travel and the trial measure read the same held points.

Taking her legs from a stance on the balls of her feet, the solver holds each such foot by its toe joint until the track's own pitch sets the heel down within 0.002 leg, and rolls onto the track's pivot in that frame (`plant` with `onBall`). MMD hands that held ball back to Natural when it lets go, also when a takeover is called off before full weight. Before, the track's toe-up rock in its first frames lifted the joint 0.055 units and slid it up to 0.023 at full weight on the stage fixture, and a takeover called off early moved a toe joint 0.099 units; both now read under 0.002. Nothing is tuned per model, the camera and floor do not move, and no mesh is scanned per frame.

Headless, AvatarSample A and the untuned VRM at 60 fps, on 8b3f4fc5b and with the change: each walked out 4 legs and back twice, then 4 legs left and home, then a short step out and back. Every foot and toe vertex was skinned each frame against the floor measured at load. The table gives the deepest reading below that floor and the largest hover of a planted foot above it, in DIP at 900 DIP, by the foot's own phase:

| Phase | AvatarSample A depth | Untuned VRM depth | Hover, AvatarSample A / untuned (unchanged) |
| --- | --- | --- | --- |
| Swing | 9.04 → 0.55 | 7.93 → 1.66 | — |
| Ball roll | 6.73 → 0 | 6.51 → 2.42 | 0.33 / 0.15 |
| Flat | 5.04 → 0.44 | 4.16 → 0.02 | 1.33 / 0.83 |
| Heel contact | 0.56 → 0.56 | 0 → 0 | 0.72 / 2.90 |

The time any foot spent more than 1 DIP under the floor fell from 26.6 s to 0 on AvatarSample A, and from 25.1 s to 10.5 s on the untuned VRM. Unchanged: planted skate (0.0015 DIP), foot error, the root path, turns and the hips drop. Hover is unchanged in every phase, because the change only lifts what was below the floor. On the untuned VRM, the legs fall short of their targets by at most 1.5 thousandths of a leg, on the lifted swing leg.

The untuned VRM's remainder comes from skinning, not pose. Its toe-tip vertices are weighted 56% toe and 44% foot, so a toe bent level at its joint still draws its tip partly with the pitched foot: about 2.4 DIP in ball roll and 1.7 in swing. AvatarSample A's heel mesh reaches 0.5 DIP past the modeled heel.

MMD, solver level, on the development rig and an untuned rig through the same walks: the lowest swing heel or ball rose from −0.0217 and −0.0200 leg to 0, and the lowest flat one from −0.0143 and −0.0118 to 0, with the root path identical. `qa:motion3d affected` reads AFFECTED. Base against tip, at seed 1, `qa:motion3d diff` reads IDENTICAL for:

- walk, idle-acts, idle-scripted and speak on the development rig;
- walk and idle-acts on the untuned rig.

These scenarios do not walk through library travel.

Live on KDE, in a one-output `qa:display` session with private audio and a 1080 DIP work area with the floor row at 1072, 8b3f4fc5b against the change. The issue 490 geometry driver walked each VRM; the table gives her deepest sole reading below the floor her motion stands on, independent of the reserve, in DIP:

| Height | AvatarSample A, base → change | Untuned VRM, base → change |
| --- | --- | --- |
| 200 DIP | 2.8 → 0.2 | 2.1 → 0.6 |
| 560 DIP | 7.9 → 0.4 | 5.1 → 1.5 |
| 900 DIP | 13.2 → 0.6 | 10.7 → 2.7 |

No sample passed the work area's edge in any run. The worst bottom margin at 900 DIP rose from 16.3 to 28.9 DIP on AvatarSample A and from 18.4 to 26.4 on the untuned VRM. AvatarSample A's base run was taken on 6a4ba5b82, before #505 and #506, which changed only the arms; the headless foot readings are identical on both bases.

The issue 489 driver turned each MMD rig into cursor walks to both sides at 200, 560 and 900 DIP. The table gives the deepest skinned body vertex below her settled stance at that height, in DIP:

| Walk | Development rig, base → change | Untuned rig, base → change |
| --- | --- | --- |
| Right to 200 / 560 / 900 | 1.9 / 4.6 / 8.2 → 0.1 / 0.6 / 0.9 | 3.5 / 9.0 / 13.2 → 2.3 / 6.3 / 10.6 |
| Left to 200 / 560 / 900 | 2.0 / 3.6 / 5.0 → 0.2 / 0.3 / 1.1 | 3.1 / 8.0 / 8.6 → 2.6 / 4.9 / 3.8 |

The untuned MMD rig's remainder, up to 10.6 DIP below its stance at 900, is its skinned toe-tip bones (`足先EX`), not the legs the solver holds.

On the final head, in a two-output KDE `qa:display` session with private audio, `qa:stage handoff` walked each rig to the other display and back, and `qa:stage gate` judged the record. All four rigs passed `stage-walk-skate` and `stage-handoff`:

| Rig | Contact skate, max | Foot error, max | Largest step back (limit 0.05) | Distance to last goal (limit 0.2) |
| --- | --- | --- | --- | --- |
| AvatarSample A | 0.0000031 m | 0.0000034 m | 0.0093 m | 0.0013 m |
| Untuned VRM | 0.0000027 m | 0.0000039 m | 0.0016 m | 0.0061 m |
| Development MMD rig | 0.000041 | 0.000038 | 0.031 | 0.054 |
| Untuned MMD rig | 0.000031 | 0.000051 | 0.028 | 0.051 |

MMD values are in its model units.

`pnpm perf:cost check` read `ok` against 8b3f4fc5b: idle-scripted 0.96x, speak 1.01x, walk 0.99x.

Open: the skinned toe-tip remainder on both untuned rigs; macOS, and the integrated approval, stay with [issue 376](https://github.com/lschneiderny/airi/issues/376).
