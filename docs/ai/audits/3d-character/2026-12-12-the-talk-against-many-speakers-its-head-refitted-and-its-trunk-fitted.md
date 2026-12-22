# The talk against many speakers, its head refitted and its trunk fitted (2026-12-12)

The talk's second pass for [issue 219](https://github.com/lschneiderny/airi/issues/219). The first pass read the talk against one performer, and [issue 247](https://github.com/lschneiderny/airi/issues/247) asked where that person lies among people.

**Bands over many speakers.** 449 speech takes of 30 speakers of BEAT (Apache-2.0), 8.6 hours of talk, are read through the retarget the one performer's takes use: the same joints, each set from its own zero pose, 120 Hz averaged to the 60 Hz the reading takes. `fixtures/motion3d/talk-v2.json` holds both sets as derived statistics, and each band says whether it is over the speakers or over one performer; every band is now over the speakers ([talk doc](../../../../packages/lab-tools/docs/motion3d/talk.md#the-talking-body)). The one performer's median lies outside the middle nine tenths of the speakers' medians on 17 of 69 quantities. Their head is livelier than every one of the 30 speakers', in every band of every axis, so the head fitted in the first pass was too lively: it read outside the speakers' band on all six runs.

Three faults were fixed by fits to the speakers' medians:

- **The head was too lively.** Its gains and the rise and fall of its vigour are fitted again: the gains are about a third of the first pass's.
- **The chest had no slow nods or leans** ([issue 241](https://github.com/lschneiderny/airi/issues/241)). While she speaks standing, the gesture body layer adds a slow form of its own to the chest (`TalkTrunk`): the talking head's oscillators with a band from 0.1 to 0.5 Hz under the head's two, where a nod and a lean of a second and longer fall. It is not a pulse on each stroke. It takes the head's vigour level, so a livelier second is livelier in head and chest.
- **The hips were still** ([issue 245](https://github.com/lschneiderny/airi/issues/245)). The same generator moves the hips, and a share of the chest's motion on each axis is the hips' own, by the speakers' median correlation of the two.

The talking trunk adds to the stand's generators, the stroke's pulse and the phrase's hold on the layer's own channels and writes none of their targets. It gives way where the talking head does, never above the head's share; its turn and nod are scaled to the eyes' room with the head's; it stops while she walks or sits; and it follows her drive, so pep and energy scale it as they scale a stroke.

The `talk` scenario, seeds 1 to 3, 120 s with 65 to 88 s of talk read, headless, on Chisa and Ellen, on top of the fitted stand. Before is the first pass. Each cell is the range over the six runs, with the number of runs outside the speakers' band:

| Quantity | Before | After | Speakers' takes, P5 to P95 (median) | The one performer's median (place among the speakers') |
| --- | --- | --- | --- | --- |
| Head speed, deg/s (`headSpeed`) | 33.2 to 37.0 (6 outside) | 14.6 to 17.9 | 6.7 to 29.6 (12.8) | 39.3 (1.00) |
| Head still, share of time (`headStill`) | 0.011 to 0.013 (6 outside) | 0.047 to 0.078 | 0.022 to 0.477 (0.168) | 0.033 (0.07) |
| Head turn, 0.5 to 2 Hz, deg (`headTurnMid`) | 2.10 to 2.58 | 1.04 to 1.27 | 0.46 to 2.67 (0.98) | 2.90 (1.00) |
| Head nod, 0.5 to 2 Hz, deg (`headNodMid`) | 1.65 to 2.30 (2 outside) | 0.74 to 1.25 | 0.30 to 1.73 (0.74) | 2.17 (1.00) |
| Head tilt, 0.5 to 2 Hz, deg (`headTiltMid`) | 2.06 to 2.61 (6 outside) | 0.78 to 1.01 | 0.29 to 1.48 (0.65) | 2.26 (1.00) |
| Head vigour variety (`headVigourVariety`) | 0.35 to 0.48 | 0.29 to 0.43 (2 outside) | 0.29 to 0.62 (0.41) | 0.52 (0.97) |
| Chest nod size, deg (`trunkNodSize`) | 3.70 to 4.32 | 4.31 to 4.61 | 3.02 to 7.51 (4.65) | 5.01 (0.77) |
| Chest nod variety (`trunkNodVariety`) | 0.37 to 0.47 | 0.43 to 0.47 | 0.29 to 0.78 (0.46) | 0.60 (0.93) |
| Chest nod length, s (`trunkNodSeconds`) | 0.88 to 1.10 | 0.68 to 1.07 (3 outside) | 0.77 to 3.23 (1.38) | 0.98 (0.13) |
| Chest nod, 0.1 to 0.5 Hz, deg (`trunkNodSlow`) | 0.82 to 0.94 | 1.12 to 1.31 | 0.38 to 2.25 (1.01) | 1.05 (0.57) |
| Chest tilt swings a minute (`trunkTiltSwings`) | 6.1 to 7.1 (6 outside) | 18.4 to 24.8 | 7.9 to 48.6 (24.7) | 29.8 (0.73) |
| Chest tilt, 0.1 to 0.5 Hz, deg (`trunkTiltSlow`) | 0.81 to 1.77 | 1.28 to 1.78 | 0.31 to 2.31 (1.02) | 2.11 (0.97) |
| Hips speed, deg/s (`hipsSpeed`) | 2.0 to 2.6 (4 outside) | 7.1 to 7.8 | 2.6 to 19.1 (7.0) | 11.8 (0.90) |
| Hips nod, 0.1 to 0.5 Hz, deg (`hipsNodSlow`) | 0.00 to 0.00 (6 outside) | 0.84 to 0.95 | 0.24 to 1.79 (0.82) | 0.99 (0.70) |
| Hips turn, 0.5 to 2 Hz, deg (`hipsTurnMid`) | 0.02 to 0.04 (6 outside) | 0.41 to 0.46 | 0.19 to 1.85 (0.58) | 0.95 (0.87) |
| Head place to the side, 0.5 to 2 Hz, leg/1000 (`headSideMid`) | 1.6 to 2.2 | 3.2 to 3.7 | 1.4 to 10.4 (3.9) | 6.5 (0.83) |
| Head's vigour with the chest's, correlation (`headTrunkVigour`) | -0.17 to 0.05 (6 outside) | 0.17 to 0.56 (1 outside) | 0.26 to 0.86 (0.63) | 0.44 (0.07) |
| Chest vigour carry (`trunkVigourCarry`) | -0.14 to 0.11 (4 outside) | -0.05 to 0.25 (2 outside) | 0.05 to 0.56 (0.32) | 0.44 (0.90) |
| Hips' turn with the chest's, correlation (`hipsTrunkTurn`) | -0.05 to 0.11 (6 outside) | 0.31 to 0.47 (6 outside) | 0.56 to 0.94 (0.85) | 0.81 (0.37) |
| Hips' tilt with the chest's, correlation (`hipsTrunkTilt`) | -0.93 to -0.89 (6 outside) | -0.81 to -0.50 (3 outside) | -0.61 to 0.53 (-0.05) | -0.42 (0.17) |
| Strokes made alone, share (`handsAlone`) | 0.45 to 0.60 | 0.45 to 0.57 | 0.08 to 0.69 (0.25) | 0.23 (0.47) |
| Hands' speeds, correlation (`handsTogether`) | 0.04 to 0.24 (4 outside) | 0.04 to 0.16 (4 outside) | 0.10 to 0.86 (0.62) | 0.54 (0.37) |
| Stroke length variety (`strokeSecondsVariety`) | 0.57 to 0.66 (6 outside) | 0.52 to 0.59 (6 outside) | 0.28 to 0.44 (0.37) | 0.43 (1.00) |
| Hands after an onset (`handOnsetResponse`) | 1.26 to 1.42 (6 outside) | 1.27 to 1.41 (6 outside) | 0.84 to 1.15 (0.99) | 0.99 (0.60) |
| Chest after an onset (`trunkOnsetResponse`) | 1.14 to 1.33 (6 outside) | 1.08 to 1.17 (4 outside) | 0.90 to 1.11 (1.00) | 0.99 (0.30) |
| Hands with loudness, correlation (`handLoudness`) | -0.17 to 0.03 | -0.24 to 0.03 | -0.27 to 0.21 (-0.02) | 0.18 (1.00) |

Of `talk-form`'s judged lines, `trunk-tilt` and `hips` fail on all six runs before and pass on all six after; `trunk-motion` fails on two and passes on six; `head-motion` fails on six and passes on four, where on seed 3 of both rigs the head's vigour varies 0.29 against the speakers' 0.29 to 0.62. Idle and walk runs are identical before and after.

Still outside, and what was left alone:

- The chest turns on still hips ([issue 265](https://github.com/lschneiderny/airi/issues/265)): the stroke's pulse and the phrase's hold turn the chest alone, and `gesture-timing` requires the pulse. `hips-trunk` fails on all six runs on its turn. Its tilt is outside on three runs where it was on six: the chest rolls against the hips without the talking trunk, and the stand's weight shifts, fitted to a relaxed stand, roll them against each other.
- The chest's vigour does not carry from second to second on two runs of six ([issue 266](https://github.com/lschneiderny/airi/issues/266)): the trunk has no vigour of its own.
- The hands stroke one at a time ([issue 242](https://github.com/lschneiderny/airi/issues/242)). The speakers' median share of strokes made together is 0.756. A phrase chooser at that share read inside the band on three 120 s runs, and four gesture tests that hold rules failed with it, on one seed each: a hand let go while the other strokes, the fingers' return with the recovery, the palm-up hand's aim, and the strokes marked where they land. It is not shipped.
- The strokes' lengths vary more than any speaker's ([issue 243](https://github.com/lschneiderny/airi/issues/243)), and the hands move more after a voice onset ([issue 244](https://github.com/lschneiderny/airi/issues/244)). The gate holds each stroke's timing to its onset, so neither is fitted here.
- The speakers' bodies follow the loudness of speech little: the bands span zero and all six runs are inside ([issue 246](https://github.com/lschneiderny/airi/issues/246), closed).

What got worse or is new to watch: on top of the stand, `trunk-nod` passes on all six runs before and on three after. The talking trunk's nod is fitted alone, and the stroke's pulse and the stand's lean add to it on a rig, so on three runs a nod lasts 0.68 to 0.76 s against the speakers' 0.77 to 3.23 ([issue 274](https://github.com/lschneiderny/airi/issues/274)). The head is calmer than the first pass's by about half in speed, by design of the fit. Over the three seeds of a rig, one run is more like the next than a speaker's takes are like each other (the head's speed varies by 0.08 of its mean against 0.17): the scenario holds her mood and energy still, and a speaker's takes differ in mood. Read over three seeds, the stand did not make the strokes land on the voice's emphasis less often; the gate's `gesture.strokeP` line swings from seed to seed on one run ([issue 269](https://github.com/lschneiderny/airi/issues/269)).

Whether the talk looks right is the owner's rating of the talk scene and of the fix review on the motion review site.
