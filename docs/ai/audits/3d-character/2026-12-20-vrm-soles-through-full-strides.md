# VRM soles through full strides (2026-12-20)

[Issue 490](https://github.com/lschneiderny/airi/issues/490): in the integrated issue 436 run on KDE at 900 DIP, an untuned VRM's lowest skinned vertex reached 1081.8 and 1080.6 DIP while walking, against a floor row at 1072 and a 1080 DIP work area. Each time it was a toe vertex ahead of the ankle. The orthographic stage ADR gave VRM no sole reserve, on the reading that its baseline, the bottom of its standing mesh, is its soles. That holds at rest, not while she walks.

A headless run on main (527f83ecb) loaded AvatarSample A and the untuned VRM, walked Natural three times out and back four leg lengths each way plus a short step at 60 fps, and skinned every foot and toe vertex on each frame against the floor the stage measures at load. The leg solver was left as it is. Deepest reading below the floor, by the foot's own phase, in DIP at 900 DIP:

| Phase of that foot | AvatarSample A | Untuned VRM |
| --- | --- | --- |
| Swing, mostly the heel just before it lands | 9.2 | 7.9 |
| Ball roll | 6.7 | 6.5 |
| Flat, the toe settling after heel strike | 5.0 | 4.2 |
| Heel contact | 0.6 | above the floor |
| Rest | 0 | 0 |

With only the 8 DIP toe margin, AvatarSample A's bottom margin fell to −1.2 DIP at 900 DIP and the untuned VRM's to +0.1 (the live run read −1.8 on the untuned one).

The VRM stage host now measures its own reserve with the MMD rule: the same 15° toe pitch (`TOE_PITCH_ALLOWANCE`, moved to `@proj-airi/stage-shared/stage-world`) over the farthest horizontal reach of a foot or toe vertex from its ankle, read in her rest pose once per load (`measureVRMSoleReserve`). MMD's sole depth term is left out, because a VRM baseline is already her soles. The floor row rises by it, and her placement rectangle reaches it, as on MMD. The floor stays put while she moves. AvatarSample A's foot reaches 0.143 m from the ankle and the untuned VRM's 0.154 m, so they reserve 0.037 and 0.040 m: about 21 DIP at 900, 13 at 560 and 5 at 200. The worst readings above need sin 6.4° and sin 5.6°. Live, the untuned rig needed sin 6.9°. Headless, the worst bottom margin becomes 20.3 DIP at 900, 15.6 at 560 and 10.7 at 200, and she stands that much higher at rest. The reserve covers visibility, not contact: the soles still pass below her floor by up to 9 DIP at 900 in swing and up to 7 DIP under a planted foot, which is a pose fault of the shared leg solver and is left for a follow-up.

The headless margins above leave out the app's interaction colliders. In the app, `measureStage` bounded the scene with the invisible raycast boxes that `createVrmInteractionColliders` hangs on her bones, and a foot box reaches 0.125 m times her scale below the ankle. AvatarSample A's ankle stands 0.086 m high, so her baseline sat 0.036 m below her soles and she floated: live, before the reserve, her soles never reached the floor row and stayed 7.9 DIP above it at 900, 4.7 at 560 and 1.8 at 200. The untuned VRM's ankle stands 0.133 m high, and its foot box ends at its soles. The stage bounds now skip those colliders (`measureStageBounds`), so her extent and baseline are her drawn figure, and the boxes stay raycast targets.

Live on KDE (a one-output `qa:display` session, 1080 DIP work area, floor row 1072), main (380c89d37) against the change, each rig walked by cursor chases to both ends at 560, 200 and 900 DIP, then at 900 four tool walks, six short chases with turns, a completed come_here, a drag during a walk, and clicks on her shoes and shins. Her foot and toe vertices were skinned on every 10 Hz diagnostics snapshot, not every frame, and the drawn canvas was read at most every 300 ms, so a frame between them can go deeper. Worst bottom margin of her soles in DIP, and the lowest drawn canvas row:

| Height | AvatarSample A, main | AvatarSample A, change | Untuned VRM, main | Untuned VRM, change |
| --- | --- | --- | --- | --- |
| 200 DIP | 9.8, row 1071 | 10.1, row 1070 | 5.9, row 1074 | 10.7, row 1069 |
| 560 DIP | 12.7, row 1068 | 14.2, row 1066 | 2.3, row 1078 | 14.4, row 1065 |
| 900 DIP | 15.9, row 1064 | 16.3, row 1064 | −1.8, row 1080 | 19.1, row 1061 |

On main the untuned VRM's soles passed the work area's bottom edge in 15 samples at 900 DIP, and the canvas drew on its last row 8 times; with the change, no sample on either rig passed the edge and no drawn row came within 8 DIP of it. AvatarSample A's main margins are her collider float: her soles were never below the floor row there. Measured from the floor her motion stands on, independent of the reserve and the screen, the deepest sole reading was 0.023 m (13.2 DIP at 900) for AvatarSample A and 0.019 m (10.0 DIP) for the untuned VRM, so the contact fault above stands. Her placement rectangle reaches the floor row in every record, and her drawn figure rises by the reserve: at 900 DIP the top of AvatarSample A moved from row 173 to 152. A head click hit the head collider after each tool walk, a press on a sampled drawn pixel during a walk began a drag on both rigs with the change (on main the driver reached that step only on the untuned VRM), the clicks on her shoes reached the foot collider, and the shin clicks gave the untuned VRM the same results as on main.

With two outputs, the second at scale 1.5, `qa:stage handoff` walked each rig across to the other display and back: `qa:stage gate` passed stage-handoff and stage-walk-skate on both. In a cursor-led crossing her placement rectangle ended on the floor row of each output (712 on the 720 DIP view, 1072 on the 1080 DIP one), and her drawn soles stood 13 DIP above it, her reserve at that size.
