# Talk against talking people

Talk is the character's body while she speaks. It is read on the `talk` scenario of `qa:motion3d` against capture of people talking.

## The talk scenario's voice

The body hears a voice as the lip-sync's mouth level (`voice.level`), and Natural's onset detector starts a speech gesture and a head beat from it. So a talk scenario needs a level like a voice's.

- **The app's level of a recording.** `src/t2-3d/talk/mouth-level.ts` computes the mouth level the app would hand the body while a recording plays: wLipSync's analysis module run as its audio worklet runs it, its volume and phoneme weights smoothed as its audio node smooths them, and the mouth derived as `createLive2DLipSync` derives it with the stage's options.
  The level is 0 with the mouth closed and at most 0.7.
  The lip-sync opens the mouth by absolute volume, so each recording is first scaled to the loud level of the app's local speech (`VOICE_LOUD_LEVEL` in `src/t2-3d/talk/capture.ts`).
- **Reading.** `readVoice` in `src/t2-3d/talk/voice.ts` reads a level inside its stretches of talk: voiced runs with only silences under one second between them.
  It gives the level's mean, deviation, median and 90th percentile, the share and rate of silences, the onsets a minute of Natural's detector, and the peaks a voiced second.
  It also lists the lengths of the voiced runs and silences, and each peak's level, the gap to the next peak, and how deep and how wide the dip between them is.
- **Fixture.** `fixtures/motion3d/talk-voice-v1.json` holds each take's statistics and the median of each list, the fit the scenario draws from (five percentiles of each list over all takes, the median dip width, and the rank correlation of a dip's depth with its gap), and the takes' P5 and P95 of each statistic.
  It names its dataset with its licence.
  Only derived statistics are committed: no recording and no level.
  Write it with `pnpm lab:motion3d talk voice-fit --from <reference directory> --out <new fit.json>`. The tests in `src/t2-3d/talk/voice.test.ts` hold `TALK_VOICE` in qa-tools equal to the fixture, hold the scenario's voice inside the takes' ranges, and hold the fixture equal to a rebuild when `AIRI_QA_MOCAP_DIR` names the reference directory.
- **What it is like.** Over seeds 1 to 20 the `talk` scenario's voice lies inside the takes' P5 to P95 on eight of the nine statistics: 69 onsets a minute against 48 to 77, a voiced level of 0.50 against 0.44 to 0.51.
  Its peaks come 3.9 a voiced second against 3.0 to 3.8.
  The `speak` scenario lies outside on all nine: a mean level of 0.15 against 0.35 to 0.48, no silence, and 37.5 onsets a minute.
- **Limits.** One speaker recorded every take, so the ranges are one person's over their takes and styles.
  The speaker's silences over the 75th percentile are pauses for thought, which the scenario leaves out.
  The app's speech engine was read only on three clips of 4 to 7 s, one for each of three voices: they give the loud level, and 19 of their 27 statistics lie inside the takes' ranges.
  A turn's length comes from saved replies at 2.5 words a second, which is not measured on the app's voice.

## The talking body

`talk fit --readings <folder>` keeps each take's reading in that folder, so a fit that stopped goes on. Delete the folder when the reading code changes.

`readTalk` in `src/t2-3d/talk/reading.ts` reads a capture take and a headless run the same way, through the trace's joints, inside the stretches of talk of the voice the body talks to. A stretch is read in 4 s windows, and every rotation is smoothed under 6 Hz first.

- **Head.** The head's yaw, pitch and roll against the chest (`headTurn`, `headNod`, `headTilt`), each as degrees root mean square between 0.5 and 2 Hz (`Mid`) and between 2 and 6 Hz (`Fast`), the median over the windows.
  `headSpeed` is the head's mean angular speed against the chest, and `headStill` the share of the time it is under 5 degrees a second.
  `headVigourVariety` is the standard deviation over the mean of the head's mean speed in one-second stretches, and `headVigourCarry` the correlation of one second's mean speed with the next's: how much livelier or calmer the head is from second to second, and how long such a spell lasts.
- **Hands.** A hand is read against the chest, in arm lengths, with the shoulder's carry of the arm in it: a shoulder that lifts moves the hand.
  A stroke is a rise and fall of a hand's speed with at least 0.1 arm lengths of travel.
  `strokeRate` is the two hands' strokes a minute;
  `strokeTravel`, `strokeSpeed` and `strokeSeconds` are a stroke's median travel, peak speed and length;
  `strokeTravelVariety` and `strokeSecondsVariety` are the travels' and the lengths' standard deviation over their mean, which say how alike one stroke is to the next.
  `handsAlone` is the share of strokes with no stroke of the other hand peaking within 0.25 s, and `handsTogether` the correlation of the two hands' speeds.
  `handSpeed` is a hand's mean speed, and `handsStill` the share of the time both hands are under 0.05 arm lengths a second: how much of the talk the hands spend at rest or in a hold.
  `handSide`, `handUp` and `handFore` are a hand's place in the chest's frame, root mean square in each band, the mean of the two hands.
- **Trunk and hips.** A swing is a rotation from one reversal to the next of at least 2 degrees.
  `trunkNodSize` is the median size of the chest's pitch swings, `trunkNodVariety` their standard deviation over their mean, `trunkNodSeconds` a swing's median length from one reversal to the next, and `trunkNodSpeed` the median of a swing's size over its length.
  `trunkTiltSwings` is the chest's roll swings a minute.
  `trunkTurn`, `trunkNod` and `trunkTilt` are the chest's yaw, pitch and roll against the facing, degrees root mean square in each band, and `trunkSpeed` its mean angular speed.
  Besides `Mid` and `Fast` the chest is read between 0.1 and 0.5 Hz (`Slow`), where a nod or a lean of a second and longer falls.
  `hipsTurn`, `hipsNod` and `hipsTilt` are the hips' the same way, and `hipsSpeed` their mean angular speed against the facing.
  The hips' turn has no slow band: the facing is the hips' yaw under 0.5 Hz.
  `trunkVigourVariety` and `trunkVigourCarry` are the chest's as the head's are the head's.
- **Head's place.** `headSide`, `headUp` and `headFore` are the head joint's place from the hips joint against the facing, in thousandths of a leg length, root mean square in each band. The head's rotation says how the head moves on the neck; its place says how far the trunk carries it.
- **Parts together.** `headTrunkVigour` is the correlation, over one-second stretches, of the head's mean speed with the chest's, and `handHeadVigour` of the hands' with the head's: how far a livelier second is livelier in both.
  `hipsTrunkTurn`, `hipsTrunkNod` and `hipsTrunkTilt` are the correlation of the hips' yaw, pitch and roll with the chest's, each with what is slower than its bands taken off, the median over the windows: how far the chest's motion is the hips' own.
- **Trunk shares.** `trunkLowerTurn`, `trunkMidTurn` and `trunkUpperTurn`, and the same for the nod and the tilt, are the share of the chest's motion each link of the trunk carries: the lower link (the spine joint against the facing), the mid link (the chest joint against the spine joint) and the upper link (the upper chest joint against the chest joint), the three links the lab solver reads the trunk's channels from (`CapturedSolver`).
  Each is the slope of the link's angle on the chest's, with what is slower than the chest's bands taken off as for `hipsTrunkTurn`, the median over the windows.
  A run's rig with two trunk bones has no upper chest joint and reads none;
  `talk-form` judges no line of them.
- **Loudness.** `handLoudness`, `headLoudness` and `trunkLoudness` are the correlation, over one-second stretches, of a part's mean speed with the voice's mean level: how far the body's vigour follows the loudness of speech.
- **Onsets.** `handOnsetResponse`, `headOnsetResponse` and `trunkOnsetResponse` are a part's mean speed from 0.1 to 0.5 s after each onset of Natural's detector, over its mean speed in all talk.
  An onset counts when that stretch ends inside its stretch of talk, so what she does once she stops talking is not read.
  The speakers' takes read 0.84 to 1.15: a person's body moves no more after an onset than at any other time.

`fixtures/motion3d/talk-v2.json` holds two sets of takes, each take's reading of the 78 quantities above, a band for each quantity, and the fit. It names its datasets with their licences. Only derived statistics are committed: no frame of a take and no voice. Write it with `pnpm lab:motion3d talk fit --from <reference directory> --out <new fit.json>`.

- **The speakers.** 449 takes of 30 speakers of BEAT (Apache-2.0), 8.6 hours of talk read: for each speaker the 15 speech takes every speaker recorded, 8 neutral and the first of each of 7 emotions, standing and talking to a camera. They are numbered 1 to 30 and not named. `motion/beat` in the reference directory holds the takes; `SPEAKERS` in `src/t2-3d/talk/capture.ts` lists them.
- **The one performer.** The 67 ZeroEGGS takes on the Geno skeleton that the first fit read, 1.5 hours of talk read, all of one person.
- **Like for like.** BEAT's skeleton has the Geno skeleton's joints and chain under the same names, so both sets go through one joint table (`beat` and `geno` in `src/t2-3d/reference/skeletons.ts`), each from its own zero pose, to the trace's joints that a run is read through.
  BEAT is captured at 120 Hz and averaged to the 60 Hz the reading takes, and every rotation is smoothed under 6 Hz before it is read.
  Each take's voice becomes the app's mouth level the same way, and the body is read inside its stretches of talk.
- **Bands.** A band holds `over`, which says whether it is over the speakers or over one performer's takes, and the P5, P50 and P95 a run is judged against.
  Every quantity can be read on BEAT, so every band is over the speakers.
  A run is read as one take is, so the judged band is over all 449 takes.
  `speakers` holds the P5, P50 and P95 of the 30 speakers' own medians, which the fit aims at, and `performer` the one performer's range over their takes and the place of their median among the speakers' medians, 0 to 1.
- **What the speakers changed.** The one performer's median lies outside the middle nine tenths of the speakers' medians on 17 of the first 69 quantities, and on 5 of the 9 trunk shares.
  The head is the largest: it moves at 39 degrees a second against the chest where the speakers' medians run from 7 to 25 (12 at the median), above every one of the 30, in every band of every axis.
  The first fit made the head as lively as that one person's.
  Their hands also follow loudness more than any speaker's, and their strokes vary in length more than any speaker's.

The fit:

| Value | Fitted to | Generator |
| --- | --- | --- |
| `fit.head`: a gain in degrees for each band of each axis | The speakers' median reading of that axis in both bands, with the P5 and P95 of the gains fitted to each speaker's own median beside it. `headUnit` holds what the talking head's motion reads at a gain of one degree in one band alone; the squared readings of the bands add, and the gains of an axis solve those sums. | `TALK_HEAD_FIT` in `@proj-airi/motion-driver-humanoid/performance` (`TalkHead`) |
| `fit.headVigour`: the spread of the head's vigour level and the seconds from one level to the next | The speakers' median `headVigourVariety` and `headVigourCarry`. The spread raises the variety and the seconds raise the carry, so each is solved in turn on the motion alone, by halving a range. The gains are fitted again at this vigour. | `TALK_HEAD_VIGOUR` (`TalkHead`) |
| `fit.trunk` and `fit.hips`: a gain in degrees for each band of each axis of the chest and of the hips | The speakers' median reading in the slow, mid and fast bands, solved as the head's are from `trunkUnit`. The turn has no slow band: the phrase's hold turns the trunk, and the facing takes the hips' slow turn. | `TALK_TRUNK_FIT` (`TalkTrunk`) |
| `fit.hipsTrunk`: the share of the chest's motion on each axis that is the hips' own | The speakers' median `hipsTrunkTurn`, `hipsTrunkNod` and `hipsTrunkTilt` | `TALK_TRUNK_FIT.link` (`TalkTrunk`) |
| `fit.trunkSplit`: the share of the chest's turn, nod and tilt that the lower, mid and upper trunk carry | The speakers' median of each link's share, scaled so the three of an axis add to one, the upper link taking what the two below leave. Its P5 and P95 are the speakers' own, not scaled. | `TALK_TRUNK_SPLIT` (`TalkTrunk`, played in the gesture layer) |
| `fit.hands.together` | One less the speakers' median `handsAlone`: 0.756, where the phrase chooser's share is hand-set | None. A chooser at this share read inside the speakers' band on three 120 s runs, and four gesture tests that hold rules failed with it, so `hands-together` stays report-only. |

The form of the talking head's and trunk's oscillators (`TALK_FORM`: how many in a band, how far their rates wander, how fast) is not fitted: the speakers cannot tell its values apart.
Refitted at each end of a count from 2 to 10, an inner share from 0.5 to 1, a glide from 0.1 to 2 s and cycles from 0.5 to 12, the motion alone reads every quantity `talk-form` judges of it within a quarter of the spread of the speakers' medians; other seeds of the same form move them by up to 0.14 of it.
`the talking form` in `src/t2-3d/talk/fit.test.ts` holds this when `AIRI_QA_TALK_FORM_SWEEP` is set; it refits nine times, half a minute each.

The chest's vigour is not fitted: the talking trunk takes the head's level. Alone it reads `headTrunkVigour` 0.74 against the speakers' medians of 0.38 to 0.78.

`src/t2-3d/talk/fit.test.ts` holds the talking head's and the talking trunk's constants, and the chest's split over the trunk, equal to the fixture; holds each alone, at seeds the fit did not use, within a tenth of the speakers' median in every band, in the head's two vigour readings and in the link; holds the trunk's vigour inside the speakers' medians' range; holds the fit equal to a new fit of the committed takes; and, when `AIRI_QA_MOCAP_DIR` names the reference directory, holds a sample of the takes (one of each speaker and every eighth of the performer's) equal to a new reading of the capture.

The readings below are of the `talk` scenario's seeds 1 to 3, 120 s each with 65 to 88 s of talk read, headless, on two rigs (Chisa and Ellen), on top of the fitted stand. Before is the head fitted to the one performer, with no talking trunk. Of the six runs:

| Line | Before | After |
| --- | --- | --- |
| `head-motion` | fails on 6 | passes on 4: on seed 3 of both rigs the head's vigour varies 0.29 against the speakers' 0.29 to 0.62 |
| `trunk-motion` | fails on 2 | passes on 6 |
| `trunk-nod` | passes on 6 | passes on 3: on three runs a nod lasts 0.68 to 0.76 s against 0.77 to 3.23 |
| `trunk-tilt` | fails on 6 | passes on 6 |
| `hips` | fails on 6 | passes on 6 |
| `head-travel` | passes on 6 | passes on 6 |
| `trunk-vigour` | fails on 6 | passes on 1: the chest's vigour carries from second to second less than the speakers' on two runs, varies less on two, and follows the head's less on one |
| `hips-trunk` | fails on 6 | fails on 6: the turn is outside on all six, and the tilt on three where it was on six |

Each cell is the range over the six runs, with the number of runs outside the speakers' band:

| Quantity | Before | After | Speakers' takes, P5 to P95 (median) | The one performer's median (place among the speakers') |
| --- | --- | --- | --- | --- |
| Head turn, 0.5 to 2 Hz, deg (`headTurnMid`) | 2.10 to 2.58 | 1.04 to 1.27 | 0.46 to 2.67 (0.98) | 2.90 (1.00) |
| Head turn, 2 to 6 Hz, deg (`headTurnFast`) | 0.49 to 0.65 (6 outside) | 0.19 to 0.20 | 0.09 to 0.48 (0.20) | 0.63 (1.00) |
| Head nod, 0.5 to 2 Hz, deg (`headNodMid`) | 1.65 to 2.30 (2 outside) | 0.74 to 1.25 | 0.30 to 1.73 (0.74) | 2.17 (1.00) |
| Head nod, 2 to 6 Hz, deg (`headNodFast`) | 0.42 to 0.54 (2 outside) | 0.22 to 0.27 | 0.12 to 0.50 (0.20) | 0.52 (1.00) |
| Head tilt, 0.5 to 2 Hz, deg (`headTiltMid`) | 2.06 to 2.61 (6 outside) | 0.78 to 1.01 | 0.29 to 1.48 (0.65) | 2.26 (1.00) |
| Head tilt, 2 to 6 Hz, deg (`headTiltFast`) | 0.43 to 0.45 (6 outside) | 0.16 to 0.20 | 0.08 to 0.35 (0.17) | 0.41 (1.00) |
| Head speed, deg/s (`headSpeed`) | 33.2 to 37.0 (6 outside) | 14.6 to 17.9 | 6.7 to 29.6 (12.8) | 39.3 (1.00) |
| Head still, share of time (`headStill`) | 0.011 to 0.013 (6 outside) | 0.047 to 0.078 | 0.022 to 0.477 (0.168) | 0.033 (0.07) |
| Head vigour variety (`headVigourVariety`) | 0.35 to 0.48 | 0.29 to 0.43 (2 outside) | 0.29 to 0.62 (0.41) | 0.52 (0.97) |
| Head vigour carry (`headVigourCarry`) | 0.19 to 0.45 (2 outside) | 0.15 to 0.20 | -0.09 to 0.45 (0.20) | 0.34 (0.90) |
| Strokes made alone, share (`handsAlone`) | 0.45 to 0.60 | 0.45 to 0.57 | 0.08 to 0.69 (0.25) | 0.23 (0.47) |
| Hands' speeds, correlation (`handsTogether`) | 0.04 to 0.24 (4 outside) | 0.04 to 0.16 (4 outside) | 0.10 to 0.86 (0.62) | 0.54 (0.37) |
| Chest nod size, deg (`trunkNodSize`) | 3.70 to 4.32 | 4.31 to 4.61 | 3.02 to 7.51 (4.65) | 5.01 (0.77) |
| Chest nod variety (`trunkNodVariety`) | 0.37 to 0.47 | 0.43 to 0.47 | 0.29 to 0.78 (0.46) | 0.60 (0.93) |
| Chest tilt swings a minute (`trunkTiltSwings`) | 6.1 to 7.1 (6 outside) | 18.4 to 24.8 | 7.9 to 48.6 (24.7) | 29.8 (0.73) |
| Stroke length variety (`strokeSecondsVariety`) | 0.57 to 0.66 (6 outside) | 0.52 to 0.59 (6 outside) | 0.28 to 0.44 (0.37) | 0.43 (1.00) |
| Hips speed, deg/s (`hipsSpeed`) | 2.0 to 2.6 (4 outside) | 7.1 to 7.8 | 2.6 to 19.1 (7.0) | 11.8 (0.90) |
| Hands after an onset (`handOnsetResponse`) | 1.26 to 1.42 (6 outside) | 1.27 to 1.41 (6 outside) | 0.84 to 1.15 (0.99) | 0.99 (0.60) |
| Head after an onset (`headOnsetResponse`) | 0.96 to 1.00 | 1.02 to 1.08 | 0.90 to 1.12 (1.00) | 1.00 (0.60) |
| Chest after an onset (`trunkOnsetResponse`) | 1.14 to 1.33 (6 outside) | 1.08 to 1.17 (4 outside) | 0.90 to 1.11 (1.00) | 0.99 (0.30) |
| Strokes a minute, both hands (`strokeRate`) | 102.1 to 120.1 | 106.7 to 124.2 | 38.3 to 244.1 (136.0) | 151.5 (0.60) |
| Stroke travel, arm lengths (`strokeTravel`) | 0.17 to 0.22 | 0.17 to 0.21 | 0.15 to 0.37 (0.22) | 0.33 (0.97) |
| Stroke peak speed, arm lengths/s (`strokeSpeed`) | 0.97 to 1.15 | 0.86 to 1.09 | 0.55 to 1.52 (0.90) | 1.25 (0.97) |
| Stroke length, s (`strokeSeconds`) | 0.37 to 0.42 | 0.39 to 0.42 | 0.32 to 0.53 (0.43) | 0.41 (0.33) |
| Stroke travel variety (`strokeTravelVariety`) | 0.66 to 0.70 | 0.69 to 0.73 | 0.43 to 0.88 (0.69) | 0.71 (0.67) |
| Hand speed, arm lengths/s (`handSpeed`) | 0.29 to 0.35 | 0.30 to 0.35 | 0.14 to 0.96 (0.41) | 0.52 (0.70) |
| Both hands still, share of time (`handsStill`) | 0.051 to 0.079 | 0.022 to 0.052 | 0.000 to 0.268 (0.034) | 0.016 (0.37) |
| Hand place to the side, 0.5 to 2 Hz, arm lengths (`handSideMid`) | 0.022 to 0.035 | 0.025 to 0.034 | 0.008 to 0.071 (0.030) | 0.041 (0.73) |
| Hand place to the side, 2 to 6 Hz, arm lengths (`handSideFast`) | 0.007 to 0.009 | 0.007 to 0.009 | 0.002 to 0.013 (0.005) | 0.007 (0.73) |
| Hand place up, 0.5 to 2 Hz, arm lengths (`handUpMid`) | 0.035 to 0.044 | 0.035 to 0.048 | 0.010 to 0.093 (0.037) | 0.064 (0.90) |
| Hand place up, 2 to 6 Hz, arm lengths (`handUpFast`) | 0.010 to 0.012 | 0.010 to 0.013 | 0.002 to 0.015 (0.006) | 0.007 (0.63) |
| Hand place forward, 0.5 to 2 Hz, arm lengths (`handForeMid`) | 0.023 to 0.031 | 0.024 to 0.032 | 0.004 to 0.072 (0.020) | 0.031 (0.80) |
| Hand place forward, 2 to 6 Hz, arm lengths (`handForeFast`) | 0.007 to 0.008 | 0.007 to 0.009 | 0.001 to 0.013 (0.005) | 0.007 (0.80) |
| Head place to the side, 0.5 to 2 Hz, leg/1000 (`headSideMid`) | 1.6 to 2.2 | 3.2 to 3.7 | 1.4 to 10.4 (3.9) | 6.5 (0.83) |
| Head place to the side, 2 to 6 Hz, leg/1000 (`headSideFast`) | 0.31 to 0.43 | 0.52 to 0.67 | 0.18 to 1.27 (0.46) | 0.94 (0.87) |
| Head place up, 0.5 to 2 Hz, leg/1000 (`headUpMid`) | 0.5 to 0.8 | 0.6 to 1.0 | 0.3 to 2.7 (0.9) | 2.4 (0.97) |
| Head place up, 2 to 6 Hz, leg/1000 (`headUpFast`) | 0.12 to 0.22 | 0.12 to 0.22 | 0.07 to 0.70 (0.20) | 0.51 (0.97) |
| Head place forward, 0.5 to 2 Hz, leg/1000 (`headForeMid`) | 4.5 to 5.0 | 5.1 to 5.7 | 2.2 to 12.7 (5.3) | 6.8 (0.70) |
| Head place forward, 2 to 6 Hz, leg/1000 (`headForeFast`) | 1.08 to 1.43 | 1.13 to 1.50 | 0.34 to 1.84 (0.70) | 0.91 (0.80) |
| Chest turn, 0.5 to 2 Hz, deg (`trunkTurnMid`) | 0.73 to 0.95 | 0.83 to 1.31 | 0.26 to 2.03 (0.73) | 1.35 (0.90) |
| Chest turn, 2 to 6 Hz, deg (`trunkTurnFast`) | 0.11 to 0.25 | 0.16 to 0.29 | 0.05 to 0.30 (0.13) | 0.23 (0.93) |
| Chest nod, 0.5 to 2 Hz, deg (`trunkNodMid`) | 0.53 to 0.70 | 0.66 to 0.78 | 0.20 to 1.32 (0.52) | 0.68 (0.73) |
| Chest nod, 2 to 6 Hz, deg (`trunkNodFast`) | 0.13 to 0.19 | 0.14 to 0.20 | 0.03 to 0.22 (0.08) | 0.12 (0.83) |
| Chest tilt, 0.5 to 2 Hz, deg (`trunkTiltMid`) | 0.16 to 0.19 | 0.40 to 0.49 | 0.16 to 1.02 (0.42) | 0.63 (0.87) |
| Chest tilt, 2 to 6 Hz, deg (`trunkTiltFast`) | 0.02 to 0.03 (2 outside) | 0.06 to 0.07 | 0.03 to 0.15 (0.06) | 0.12 (0.97) |
| Chest speed, deg/s (`trunkSpeed`) | 8.1 to 9.1 | 10.2 to 12.6 | 3.7 to 19.8 (8.3) | 14.6 (0.93) |
| Hands with loudness, correlation (`handLoudness`) | -0.17 to 0.03 | -0.24 to 0.03 | -0.27 to 0.21 (-0.02) | 0.18 (1.00) |
| Head with loudness, correlation (`headLoudness`) | -0.15 to 0.09 | 0.01 to 0.14 | -0.23 to 0.22 (0.00) | 0.09 (0.87) |
| Chest with loudness, correlation (`trunkLoudness`) | -0.06 to 0.13 | 0.01 to 0.14 | -0.24 to 0.20 (-0.00) | 0.13 (0.97) |
| Chest nod length, s (`trunkNodSeconds`) | 0.88 to 1.10 | 0.68 to 1.07 (3 outside) | 0.77 to 3.23 (1.38) | 0.98 (0.13) |
| Chest nod speed, deg/s (`trunkNodSpeed`) | 3.31 to 4.63 | 4.25 to 5.80 | 1.07 to 8.26 (3.47) | 4.78 (0.80) |
| Chest turn, 0.1 to 0.5 Hz, deg (`trunkTurnSlow`) | 1.55 to 2.04 (1 outside) | 1.56 to 1.78 | 0.29 to 1.96 (0.82) | 1.73 (0.93) |
| Chest nod, 0.1 to 0.5 Hz, deg (`trunkNodSlow`) | 0.82 to 0.94 | 1.12 to 1.31 | 0.38 to 2.25 (1.01) | 1.05 (0.57) |
| Chest tilt, 0.1 to 0.5 Hz, deg (`trunkTiltSlow`) | 0.81 to 1.77 | 1.28 to 1.78 | 0.31 to 2.31 (1.02) | 2.11 (0.97) |
| Hips turn, 0.5 to 2 Hz, deg (`hipsTurnMid`) | 0.02 to 0.04 (6 outside) | 0.41 to 0.46 | 0.19 to 1.85 (0.58) | 0.95 (0.87) |
| Hips turn, 2 to 6 Hz, deg (`hipsTurnFast`) | 0.00 to 0.00 (6 outside) | 0.12 to 0.14 | 0.05 to 0.36 (0.13) | 0.20 (0.83) |
| Hips nod, 0.1 to 0.5 Hz, deg (`hipsNodSlow`) | 0.00 to 0.00 (6 outside) | 0.84 to 0.95 | 0.24 to 1.79 (0.82) | 0.99 (0.70) |
| Hips nod, 0.5 to 2 Hz, deg (`hipsNodMid`) | 0.00 to 0.00 (6 outside) | 0.38 to 0.40 | 0.12 to 1.19 (0.39) | 0.59 (0.77) |
| Hips nod, 2 to 6 Hz, deg (`hipsNodFast`) | 0.00 to 0.00 (6 outside) | 0.08 to 0.10 | 0.03 to 0.26 (0.08) | 0.14 (0.83) |
| Hips tilt, 0.1 to 0.5 Hz, deg (`hipsTiltSlow`) | 1.18 to 2.87 (2 outside) | 1.64 to 2.24 | 0.09 to 2.71 (0.84) | 1.61 (0.83) |
| Hips tilt, 0.5 to 2 Hz, deg (`hipsTiltMid`) | 0.12 to 0.29 | 0.36 to 0.41 | 0.05 to 1.19 (0.31) | 0.55 (0.73) |
| Hips tilt, 2 to 6 Hz, deg (`hipsTiltFast`) | 0.01 to 0.01 (4 outside) | 0.06 to 0.07 | 0.01 to 0.29 (0.05) | 0.08 (0.70) |
| Chest vigour variety (`trunkVigourVariety`) | 0.38 to 0.40 | 0.29 to 0.37 (2 outside) | 0.31 to 0.70 (0.44) | 0.55 (0.80) |
| Chest vigour carry (`trunkVigourCarry`) | -0.14 to 0.11 (4 outside) | -0.05 to 0.25 (2 outside) | 0.05 to 0.56 (0.32) | 0.44 (0.90) |
| Head's vigour with the chest's, correlation (`headTrunkVigour`) | -0.17 to 0.05 (6 outside) | 0.17 to 0.56 (1 outside) | 0.26 to 0.86 (0.63) | 0.44 (0.07) |
| Hands' vigour with the head's, correlation (`handHeadVigour`) | -0.10 to 0.07 (6 outside) | -0.02 to 0.25 (3 outside) | 0.08 to 0.65 (0.35) | 0.31 (0.43) |
| Hips' turn with the chest's, correlation (`hipsTrunkTurn`) | -0.05 to 0.11 (6 outside) | 0.31 to 0.47 (6 outside) | 0.56 to 0.94 (0.85) | 0.81 (0.37) |
| Hips' nod with the chest's, correlation (`hipsTrunkNod`) | -0.04 to 0.08 | 0.02 to 0.23 | -0.22 to 0.78 (0.27) | 0.30 (0.60) |
| Hips' tilt with the chest's, correlation (`hipsTrunkTilt`) | -0.93 to -0.89 (6 outside) | -0.81 to -0.50 (3 outside) | -0.61 to 0.53 (-0.05) | -0.42 (0.17) |

Limits:

- **The chest still turns on still hips.** `hipsTrunkTurn` reads 0.31 to 0.47 against the speakers' 0.56 to 0.94.
  A talking person turns chest and hips together.
  The talking trunk does, by the fitted link; the stroke's pulse and the phrase's hold turn the chest alone, and `gesture-timing` requires that pulse as a turn of the chest against the hips ([issue 265](https://github.com/lschneiderny/airi/issues/265)).
- **The chest rolls against the hips.** Without the talking trunk, `hipsTrunkTilt` reads -0.93 to -0.89 against the speakers' -0.61 to 0.53, as it did before the stand was fitted.
  Before the stand, the talking trunk brought it inside on all six runs (-0.51 to -0.22).
  The stand's weight shifts roll the hips one way and the chest back the other, as in the relaxed stand it is fitted to, and on top of them the reading is -0.81 to -0.50, outside on three runs.
  The stand's generators are left as fitted.
- **The chest's nods are a little short on top of the stand.** The talking trunk's nod is fitted alone, and on a rig the stroke's pulse and the stand's lean add to it: the chest's 0.5 to 2 Hz nod reads 0.66 to 0.78 degrees against the speakers' median of 0.52, and a nod lasts 0.68 to 1.07 s where the speakers' median is 1.38 ([issue 274](https://github.com/lschneiderny/airi/issues/274)).
- **The chest's vigour is the head's.** The talking trunk takes the head's level, so one second's vigour carries into the next as the head's does (the speakers' median is 0.20 for the head and 0.32 for the chest), and the stroke's pulses add speed that does not carry. `trunkVigourCarry` is under the band on two runs ([issue 266](https://github.com/lschneiderny/airi/issues/266)).
- **What was not fitted.** The strokes' lengths vary more than any speaker's (`strokeSecondsVariety` 0.52 to 0.59 against 0.28 to 0.44), and the hands move more after a voice onset (1.27 to 1.41 against 0.84 to 1.15): the gate holds each stroke's timing to its onset, so neither is changed here.
  The chest's reading after an onset fell from 1.14 to 1.33 to 1.08 to 1.17, because the talking trunk moves at all times.
  The hands' speeds are correlated less than the speakers' on four runs, and the hands' vigour does not follow the head's on three.
- **Loudness.** The speakers' bodies follow the loudness of speech little: the bands span zero (-0.27 to 0.21 for the hands), and all three readings are inside on all six runs. The one performer's hands follow it more than any of the 30 speakers'.
- **One run is like the next.** Over the three seeds of a rig the head's speed varies by 0.08 of its mean, where a speaker's varies by 0.17 over their takes at the median (0.11 to 0.41 over the speakers); the hands' speed by 0.03 to 0.06 against 0.28.
  A speaker's takes differ in mood and the scenario's turns do not: her drive and pep scale the head, the trunk and the strokes, and the scenario holds them still.
  No reading here says how much she differs from one mood to the next.
- **The head is calmer.** It moves at 15 to 18 degrees a second where the first fit's moved at 33 to 37, and is still for 0.05 to 0.08 of the time where it was for 0.01. That is the speakers' median; the first fit's head was livelier than every one of the 30.
- The head's and the trunk's motion are fitted alone. On a rig the stand's generators, the stroke's pulse and head beat, and the phrase's hold add to them, and the talking motion gives way to an act that holds the head, to a played head cue and to a planned gaze, and is scaled to the room the eyes have left. The fit does not know of these.
- A carry, a link or a loudness reading is a correlation over a run's talk, 65 to 88 one-second stretches or its windows of 4 s, so one run's reading is coarse. Runs of 60 s, with 23 s of talk, are coarser: read talk on runs of 120 s.
- The bands are over 30 speakers who stand and talk to a camera with no one answering, in English. They say how much and how fast a part moves. They do not say that the motion looks like a person's, which only motion review judges.
