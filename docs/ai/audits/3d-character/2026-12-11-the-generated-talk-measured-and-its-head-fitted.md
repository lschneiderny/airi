# The generated talk, measured and its head fitted (2026-12-11)

The talk's first step by the [generated motion spec](https://github.com/lschneiderny/airi/issues/174), [issue 219](https://github.com/lschneiderny/airi/issues/219). Talk is read on the new `talk` scenario of `qa:motion3d`, whose voice is like the lip-sync level of a recorded voice, against 67 capture takes of one person talking (ZeroEGGS, CC BY-NC-ND 4.0: derived statistics only). `lab:motion3d report talk-form` reads a talk run against the takes' P5 to P95 ([lab-tools README](../../../../packages/lab-tools/README.md#talk-against-talking-people)).

The reading takes each part in rotation and in position, split between 0.5 to 2 Hz and 2 to 6 Hz: the hands' strokes (how often, how far, how fast, how long, how alike, alone or together, and how much of the time the hands are still), the head on the neck and its place over the hips, the chest and the hips, how much more a part moves after a voice onset, and how far it follows the loudness of speech. That is 51 quantities.

The generated talk was outside the takes' range in three ways that were taken up:

- **The head was too still.** It moved at 9 to 11 degrees a second against the chest where the takes move at 20 to 93, and was still for about a third of the time where the takes are for at most 0.15. While she speaks the gesture body layer now moves the head on its own (`TalkHead`), with gains and a rise and fall of vigour fitted to the takes' medians. The talking head gives way to an act that holds the head, to a played head cue and to a planned gaze, eases to 0.6 of its size under a gaze that is not free, and is scaled to the room the eyes have left, so the line of sight is not carried off its target.
- **The chest hardly nods.** Its swings in pitch of 2 degrees or more are 2.8 to 3.3 degrees with a variety of 0.12 to 0.24, where the takes' are 3.2 to 11.6 with 0.33 to 0.88. A nod of the takes' size drawn for each forward stroke was tried and taken out: a take's swing lasts 0.98 s at the median, and a stroke's pulse rises in 0.13 s, so the fitted size made a jab that `report pops` counted as pops of 113 to 131 degrees a second on the chest. The takes' swing is a slow one that no generator makes; it meets the stand's sway, which [issue 218](https://github.com/lschneiderny/airi/issues/218) fits. `trunk-nod` is report-only.
- **The hands stroke one at a time.** 0.51 to 0.67 of the strokes are made alone, where the takes' median is 0.23. The fitted share of two-hand strokes (0.773) is in the fixture and not in the generator: at that share the phrase chooser breaks six gesture rules that tests hold. `hands-together` is report-only until it is fitted with them.

The `talk` scenario, seeds 1 to 3, 60 s, headless, on Chisa and Ellen; each cell is the range over the six runs:

| Quantity | Before | After | Takes' P5 to P95 (median) |
| --- | --- | --- | --- |
| Head speed, deg/s (`headSpeed`) | 9.1 to 10.8 | 34.5 to 36.6 | 19.5 to 92.7 (39.3) |
| Head still, share of time (`headStill`) | 0.283 to 0.373 | 0.006 to 0.013 | 0.001 to 0.150 (0.033) |
| Head turn, 0.5 to 2 Hz, deg (`headTurnMid`) | 0.65 to 0.93 | 2.14 to 2.64 | 1.02 to 9.00 (2.90) |
| Head nod, 0.5 to 2 Hz, deg (`headNodMid`) | 0.52 to 1.48 | 1.69 to 2.38 | 0.92 to 4.48 (2.17) |
| Head tilt, 0.5 to 2 Hz, deg (`headTiltMid`) | 0.39 to 0.54 | 2.55 to 2.75 | 0.53 to 5.11 (2.26) |
| Head vigour variety (`headVigourVariety`) | 0.40 to 0.61 | 0.32 to 0.43 | 0.31 to 0.80 (0.52) |
| Head after an onset (`headOnsetResponse`) | 1.02 to 1.20 | 0.92 to 0.99 | 0.91 to 1.13 (1.00) |
| Chest nod size, deg (`trunkNodSize`) | 2.79 to 3.28 | 2.79 to 3.28 | 3.22 to 11.56 (5.01) |
| Chest nod variety (`trunkNodVariety`) | 0.12 to 0.24 | 0.12 to 0.24 | 0.33 to 0.88 (0.60) |
| Chest nod length, s (`trunkNodSeconds`) | 1.08 to 3.23 | 1.08 to 3.23 | 0.42 to 1.93 (0.98) |
| Chest nod speed, deg/s (`trunkNodSpeed`) | 1.08 to 3.04 | 1.08 to 3.04 | 2.20 to 17.83 (4.78) |
| Strokes made alone, share (`handsAlone`) | 0.51 to 0.67 | 0.51 to 0.67 | 0.03 to 0.56 (0.23) |
| Chest tilt swings a minute (`trunkTiltSwings`) | 2.6 to 7.3 | 2.6 to 7.3 | 7.2 to 96.3 (29.8) |
| Stroke length variety (`strokeSecondsVariety`) | 0.56 to 0.66 | 0.56 to 0.66 | 0.33 to 0.51 (0.43) |
| Hips speed, deg/s (`hipsSpeed`) | 1.2 to 1.8 | 1.2 to 1.8 | 3.2 to 51.3 (11.8) |
| Head place to the side, 0.5 to 2 Hz, leg/1000 (`headSideMid`) | 1.8 to 2.6 | 2.3 to 2.9 | 3.1 to 16.5 (6.5) |
| Hands after an onset (`handOnsetResponse`) | 1.22 to 1.39 | 1.22 to 1.39 | 0.88 to 1.10 (0.99) |
| Chest after an onset (`trunkOnsetResponse`) | 1.19 to 1.30 | 1.19 to 1.30 | 0.90 to 1.08 (0.99) |
| Hands with loudness, correlation (`handLoudness`) | -0.29 to 0.03 | -0.29 to 0.03 | -0.10 to 0.46 (0.18) |

`head-motion` fails on all six runs before and passes on all six after. On the `speak` scenario's seeds 1 to 3 it fails on all six runs before and passes on four after: on seed 2 of both rigs the head's vigour carries from second to second less than the takes' (-0.20 and -0.08 against 0.01 to 0.65, over 24 s of talk). Idle and walk runs are identical before and after.

Still outside, each report-only in `talk-form` with an issue of its own: the chest's nods and its tilt to the side ([issue 241](https://github.com/lschneiderny/airi/issues/241)), the hands' strokes together ([issue 242](https://github.com/lschneiderny/airi/issues/242)), the strokes' lengths, rate and travel ([issue 243](https://github.com/lschneiderny/airi/issues/243)), how much more the hands and the chest move after a voice onset ([issue 244](https://github.com/lschneiderny/airi/issues/244)), the hips and how little the trunk carries the head to the side and up ([issue 245](https://github.com/lschneiderny/airi/issues/245)), and how the parts follow loudness ([issue 246](https://github.com/lschneiderny/airi/issues/246)). Also open: the ranges are not checked against many speakers ([issue 247](https://github.com/lschneiderny/airi/issues/247)), the line of sight is not a report line yet ([issue 248](https://github.com/lschneiderny/airi/issues/248)), and the arm corrector kicks past its bound on many seeds, as it did before this change ([issue 240](https://github.com/lschneiderny/airi/issues/240)).

What the fix made worse: the head follows the loudness of speech less than it did, because it no longer moves with the strokes alone. On the `speak` runs that reading fell from 0.10 to 0.70, above the takes' range on two runs of six, to -0.21 to -0.16, just under it on four.

One performer made every take, so each range is one person's over their takes and styles. Whether the talk looks right is the owner's rating of the talk scene on the motion review site.
