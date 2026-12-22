# Standing reach after the library lets go on MMD (2026-12-19)

[Issue 472](https://github.com/lschneiderny/airi/issues/472): on macOS, after a drag, the left ankle stood up to 0.070 units off its target for about 1.4 s. The foot stayed flat, both feet carried weight and contact did not drop. Three saved Mac traces showed the same conditions: facing about 45° from the viewer, weight on the left (support about -0.7), the left foot flat and the right foot on its ball. The error rose as the standing library faded out during the drag and cleared as it came back. The mirror case, with weight on the right, stayed under 0.0002. The drag itself is not the cause. The drag takes standing acting from the library, and the generated stance then held the left leg past its reach, so its foot lifted heel first. Nothing slipped, and the measurement is correct.

The foot planner lowers the pelvis so each leg stays within 0.985 of its length, but it measured each leg from the bind hip to the unturned anchor. Natural's weight shift raises the hip over the carrying foot. Her facing turns the hips, and turn steps turn the feet with them, while the planner's anchors stay unturned. Headless, at the fault's worst frame, the left hip stood about 0.12 above and 0.7 beside the point the planner assumed. Measured from that hip, the leg stood at 0.994 to 0.997 of the length the planner uses, and its IK could not close the rest.

When the library owns her standing, it poses the hips after the foot stage and keeps the knees bent. While the generated body still holds part of her standing (library share below 1), the planner now also measures each settled standing leg from the hip as posed, without the pelvis translation the torso stage already applied and her facing then turned, to the ankle target its IK will get. Where that leg stands past 0.99 of its length (`POSED_REACH_SHARE`), the pelvis drops further; the measurement never lowers it less than before. A foot that is stepping, starting a step or handing back a held pivot keeps the bind measurement alone, because its IK target is elsewhere. While the library owns her standing fully, and while the gait carries her feet, the posed measurement is skipped.

The limit is not the standing reach. Held to 0.985 instead, the posed measurement changed every identity run slightly and lowered the pelvis by up to 0.086 units in `idle-drive`, where her feet already met their targets. At 0.995 it changed nothing and did not fix the drag. 0.99 fixes the drag and changes only `idle-drive`, as below. The owner chose 0.99 for review.

Headless, 60 Hz, seed 1, the viewer 45° to her side, weight on the left, the library faded out by a drag (worst left ankle error, frames over 0.005):

| Check | Development rig, base 3c1f1e3bb | Change | Untuned rig, base | Change |
| --- | --- | --- | --- | --- |
| Support -0.97 | 0.023, 170 frames | 0.003, 0 | 0.017, 165 | 0.0003, 0 |
| The viewer on the other side | not run | not run | 0.0003 | 0.0003 |

`qa:motion3d diff` of `idle` (60 s), `speak`, `touch`, `walk` on the development rig and `idle` and `walk` on the untuned rig printed IDENTICAL. `idle-drive` on the development rig printed DIFFERENT from 44.8 s, where the generated stance held weight on the left. The base ankle error there was 0.0002. The change lowers the pelvis by up to 0.038 units and turns the left lower leg by up to 3.5°.

In the running app on Linux, inside a KWin QA display with a private audio sink, real pointer input through the session's EIS opened the chat, pressed Stop walking and dragged her by the Controls Island grip 520 DIP in 16 steps. She always rested facing the viewer, so the macOS fault state did not occur. With weight on either foot, both rigs with an earlier version of the change, which counted the pelvis offset twice and held the posed leg to 0.985, stayed at most 0.0004 during and after every drag; the final version was not run live. At base, one left-weighted drag on the development rig reached 0.016 during the drag and 0.002 after release. The other base drags stayed at most 0.0003.

Open: the macOS repeat, facing 45° with weight on the left, runs under issue 376. The owner has not watched the change.
