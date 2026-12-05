# StayStill stand measurements (2026-12-05)

Scope: find out whether the stands of the StayStill capture are good enough to fit the stand's weight shifts to. StayStill is the only capture found that holds a relaxed, waiting stand under a licence that lets the project commit what is fitted from it, and it is markerless capture whose README warns of shaky and incorrect motion. This note reads its 50 `General Idle` takes and its 95 balance clips with the measures of the [local captured library ADR](../adr/2026-12-05-local-captured-library.md) and compares them with that ADR's two sources, 100STYLE and ZeroEGGS. The verdict is the last section.

## The dataset

- **Source.** Zenodo record 18741736, <https://zenodo.org/records/18741736>, with code and annotations in <https://github.com/Enekoassets/StayStill>. Described in Atxa Landa et al., "StayStill: a large-scale 3D idle animation dataset", Computer Graphics Forum 2026, arXiv 2605.13693.
- **Licence.** MIT for the data and the code. The licence text is in the record and in the repository.
- **Size.** The archive is 369 MB, and its md5 matches the record's. It holds 3,268 BVH files and nothing else, 933 MB extracted.
- **Capture.** Fifty people who are not actors, aged 22 to 65, recorded by four GoPro cameras in a half circle at 1080p and 30 frames a second. Freemocap triangulates MediaPipe's 2D pose estimates into a skeleton. The paper gives no accuracy figure and names no smoothing filter. Fingers are not captured.
- **Content.** Every take comes twice: on the capture's own skeleton (`freemocap/`, bone lengths per person) and retargeted to the LaFAN1 skeleton (`lafan/`, one skeleton for everyone). Each copy has 50 two-minute `idle` takes (105 min counted), 50 two-minute `phone` takes (104 min) and 1,534 `actions` clips of 19 idle acts (153 min). In an `idle` take the person imagines waiting in the street for someone or for a bus. The paper says they "were permitted to move their legs freely but were required to remain stationary, without walking". The balance clips are the acts `wei_lr` (48 clips) and `wei_rl` (47 clips), one per person from 48 people, "changing the balance from left to right and from right to left".
- **Annotations.** `repo/scripts/removeParts.csv` lists 82 frame ranges of bad capture in 25 of the idle takes, 211 s or 3.4 % of their length. The files themselves are not cut.
- **Where it is.** `staystill/` in the external motion data folder, with a `SOURCE.md`, and an entry in that folder's README. Nothing from the dataset is in this repository.

## How the measures were made

Throwaway Python scripts read the BVH files with their own parser and forward kinematics. They are not in the repository. The measures copy the definitions of `captured build` (`packages/lab-tools/src/t2-3d/captured/build.ts`) and of the survey that measured 100STYLE and ZeroEGGS on 2026-12-05 for the ADR. Every length is in leg lengths (L): thigh plus shank of the take's skeleton.

- **Planted feet.** The ankles are read every 0.1 s. The feet are planted while both ankles move slower than 0.12 L a second, and a lapse of up to 0.4 s does not end a stretch (`PLANT_STEP`, `PLANT_SPEED`, `PLANT_LAPSE`). The idle takes are read in planted stretches of 12 s or more, as the build cuts them. A balance clip is 4.7 to 39.5 s long, median 6.9 s, so it is read whole.
- **Pelvis side.** The root joint's offset from the midpoint of the ankles, along the mean hip line of the stretch, divided by half the mean ankle spacing along that line, as `solveIdle` writes `pelvisSide`. Positive is toward the left foot. The same offset is also given in leg lengths.
- **Parked.** A frame is parked when the pelvis side is beyond 0.3 to either side.
- **Hip line.** The angle of the line between the two hip joints above the horizontal, positive with the left hip higher. The free hip drop is that angle signed so that positive means the hip of the unloaded side is lower.
- **Shift.** The pelvis side, averaged over 0.25 s, passing from beyond 0.3 on one side to beyond 0.3 on the other.
- **Stay.** The time the averaged pelvis side remains beyond 0.3 on one side. A return inside 0.3 of up to 0.4 s does not end a stay, and a pass to the other side does. This is how long the weight stays on one side. A stay that the start or the end of its stretch cuts is counted at the length seen.
- **Time between shifts.** The time from one shift to the next, with the stretch's opening and closing parts counted, or the whole stretch when it holds no shift. The survey called this the dwell. It includes the time the pelvis spends near the middle, so it equals the time on one side only for a person who is parked nearly all the time.
- **Crossing time.** The time from the last frame beyond 0.3 on the old side to the first frame beyond 0.3 on the new side.
- **Stance.** The mean ankle spacing along the hip line, in leg lengths.
- **Jitter.** The share of frame steps in which any of 15 joints (pelvis, hips, knees, ankles, chest, head, shoulders, elbows, wrists) moves faster than that joint's ceiling. Speed is the joint's travel between two frames at 30 Hz, and a reference is thinned to 30 Hz first. Three ceilings are used:
  - The optical ceiling is the ticket's measure: the fastest frame step of each joint in every marker-captured BVH take on hand, with nothing left out. That is 3,206 takes and 521 minutes: Bandai Namco datasets 1 and 2 (Vicon, 3,077 takes, 234 min), the 52 CMU clips (Vicon, 11 min) and LAFAN1 (77 takes, 276 min; its repository also publishes the raw marker data). It is 18.1 to 23.0 L/s at the pelvis and hips, 19.4 to 22.9 at the knees, 30.8 and 39.6 at the ankles, 22.2 to 25.6 at the chest, head and shoulders, 21.4 to 22.6 at the elbows and 21.1 to 23.5 at the wrists. Two CMU clips, `138_30` and `138_32`, set the ceiling of every joint with frames that jump. AMASS is marker capture too, but it is not BVH and was not read. ZeroEGGS is not in this ceiling: its README does not name its capture system.
  - The optical ceiling without spikes is a diagnostic. It is the same ceiling with one kind of frame step left out as a capture fault: a spike, which is a step more than four times faster than both the step before it and the step after it, and faster than 1 L/s. 41 takes hold one (32 in Bandai Namco 2, 8 in CMU, 1 in LAFAN1). The pelvis of CMU `138_30` falls from 22.7 to 1.4 L/s without its spikes, and the right ankle of `138_32` from 39.6 to 3.6. This ceiling is 8.4 to 9.1 L/s at the pelvis and hips, 14.7 to 16.3 at the knees, 16.3 and 31.1 at the ankles, 8.1 to 8.8 at the chest, head and shoulders, 10.6 to 12.2 at the elbows and 13.2 to 14.3 at the wrists. Sprints, fights and falls set it. The right ankle's 31.1 L/s comes from one LAFAN1 take, `obstacles5_subject3`, against 16.1 in the next fastest take. It is not a spike by that rule and stays in.
  - The relaxed ceiling is a second diagnostic: the fastest frame step of the five ZeroEGGS `Relaxed` takes and `Still_0` (13 min), in which an actor stands, talks and gestures. It is 0.8 L/s at the pelvis, 0.7 to 1.0 at the knees, 1.1 to 1.3 at the ankles and 3.2 to 3.4 at the wrists. A silent person who waits should stay under it, except in a step.
- **Noise.** What a Gaussian low-pass of 0.35 s, the build's `calm`, removes from a signal inside a planted stretch, as a root mean square. It was read for the pelvis side, the hip line and the ankles' positions.

100STYLE is in no ceiling. Its page says it was recorded with an Xsens inertial suit, and its stands are ten or more times quieter than either other source in every row of the noise table below.

The script was first run on the ADR's two sources. It gives the survey's figures: on the 12 standing takes of the built-in library, a mean pelvis side of median 0.17 and at most 0.29, and on the ZeroEGGS relaxed takes 11 stretches of 618 s with the figures of the table below.

The tables use the `freemocap/` copy, which has each person's own proportions. The `lafan/` copy is given beside it in the section on the filter.

## Against 100STYLE and ZeroEGGS

The StayStill column is the 50 idle takes as captured. Pelvis side, pelvis in L and free hip drop are medians over the parked frames of the planted stretches, with the 10th and 90th percentiles in brackets. Stay, time between shifts and crossing time are medians with the same percentiles. The 100STYLE column gives the survey's figures, which are means of each take.

| Measure | 100STYLE library stands | ZeroEGGS relaxed, ADR | ZeroEGGS relaxed, this script | StayStill `General Idle` |
| --- | --- | --- | --- | --- |
| People | 1 actor | 1 actor | 1 actor | 50, not actors |
| Takes | 12, 169 s | 5, about 11 min | 5, 648 s | 50, 6,276 s |
| Feet planted, share of a take | 100 % | 86 % to 95 % | 92 % to 98 % | median 96 % (69 % to 100 %) |
| Planted stretches of 12 s or more | takes are 9.5 to 24.9 s | 11, 617 s | 11, 618 s | 120, 5,403 s, in all 50 takes |
| Stance, L | 0.11 to 0.35 | 0.39 to 0.45 | 0.36 to 0.47 | median 0.33 (0.13 to 0.58) |
| Share of planted time parked | 8 % | not given | 93 % | 45 %; per take 5 %, 47 % and 78 % at P10, median and P90 |
| Pelvis side while parked | take means: median 0.17, largest 0.29 (ADR: within about 0.3) | 0.6 to 0.7 | 0.86 (0.59 to 1.00) | 0.66 (0.36 to 1.08) |
| Pelvis while parked, L | take means: median 0.018, largest 0.031 | not given | 0.181 | 0.101 (0.053 to 0.164) |
| Free hip drop while parked, degrees | take means of the hip line: median 0.2, at most 0.6 except `CrossOver` (4.2) and `LimpLeft` (3.7); ADR: within about 1 | 5 to 6 | +6.6 (+4.3 to +8.1) | -1.7 (-4.5 to +0.7) |
| Pelvis side against hip line, correlation in a stretch | median -0.11 | not given | median +0.96 | median -0.62 |
| Stay, s | 4 stays: 1.6, 2.6, 3.5 and 6.4 | not measured | 7.5 (1.8 to 18.2), longest 29.1 | 1.2 (0.4 to 6.4), longest 32.0 |
| Stays shorter than 2 s | 1 of 4 | not measured | 13 % | 72 % |
| Stays of 10 s or more | none | not measured | 24 of 63, 68 % of the parked time | 59 of 975, 37 % of the parked time |
| Time between shifts, s | whole take | 10 to 30, given as the time on a side | 9.5 (2.8 to 19.6), longest 41.0 | 2.8 (1.0 to 17.1), longest 119.2 |
| Shifts | 0 | 8 to 18 a take | 8 to 22 a take; 4.7 a minute in stretches | 0 to 47 a take, median 12; 6.9 a minute in stretches |
| Crossing time, s | no shift | not given | 0.57 (0.42 to 1.01) | 0.70 (0.40 to 2.73) |

What the idle takes hold:

- **Much more planted standing than any source on hand.** 86 % of the 105 minutes is in planted stretches of 12 s or more: 90 minutes from 50 people, against 10 minutes from one actor in ZeroEGGS.
- **People park less far and less often than the actor.** They are parked for 45 % of the planted time, the actor for 93 %. While parked, their pelvis sits 0.101 L from the middle of the feet and the actor's 0.181 L. Their feet are closer together (0.33 L against 0.36 to 0.47), so the difference is smaller in half ankle spacings, 0.66 against 0.86.
- **People do not stay on a side for long.** A stay lasts a median 1.2 s, against 7.5 s for the actor, and 72 % of the stays are shorter than 2 s, against 13 %. Long stays exist: 59 last 10 s or more and hold 37 % of the parked time. The three longest, 28 to 32 s, each run to an end of their stretch, so their lengths are lower bounds. The median stay of a take runs from 0.7 s to 5.4 s between the 10th and the 90th percentile of people.
- **The time between shifts is not the time on a side here.** It reads 2.8 s with a tail to 119 s, because a person who stands near the middle for a minute has a minute between shifts. `idle_19` has one stretch of 115 s with no shift and is parked for 1 % of it.
- **The spread between people is wide.** Four people never shift inside a planted stretch, 15 shift 3 times a minute or less, and the 10th, 50th and 90th percentiles of shifts a minute are 0.5, 4.4 and 18.5. The time parked runs from 5 % to 78 % in the same percentiles. The people with the most shifts sway from foot to foot every few seconds: `idle_28` shifts 24 times a minute with a period of 3.0 s.
- **Left and right are even.** 51 % of the parked time is over the left foot.

## The balance clips

Each clip opens near the middle, moves the pelvis over one foot, holds, moves it over the other, holds, and returns. The table at the end gives every clip.

- **The order of the two sides matches the label in every clip.** In all 48 `wei_lr` clips the pelvis is furthest toward the left foot before it is furthest toward the right, and in all 47 `wei_rl` clips the order is reversed. This checks which side the capture reads. It does not check how long a stay lasts.
- **The offsets are near the actor's.** 89 of the 95 clips pass beyond 0.3 on both sides. The six that do not are the two clips each of people 19, 20 and 36. In the 89, the furthest point is a median 0.84 half ankle spacings from the middle (0.65 to 1.10 at P10 and P90), or 0.149 L, against the actor's parked 0.86 and 0.181 L. The pelvis travels a median 0.300 L from side to side (0.243 to 0.364). The labels name a side and no distance, so the clips do not check the size.
- **A clip holds one or two shifts.** The detector counts no shift in 6 clips, one in 41, two in 41, three in 6 and four in 1. The second shift is the return, where it passes beyond 0.3 on the first side again. The longest stay on a side lasts a median 2.3 s (1.6 to 3.0), over the 184 sides that hold one.
- **An asked-for shift is fast.** The crossing time is a median 0.37 s (0.27 to 0.57), about half of the 0.70 s of the idle takes and less than the actor's 0.57 s. It is a shift on request, so it bounds the speed and does not describe a waiting person.
- **The hip line tilts the other way.** See the next section.

## The hip line

In StayStill the hip of the loaded side reads lower. In the two other captures on hand that show a parked stand it reads higher.

| | Free hip drop while parked, degrees | Parked frames with the free hip lower |
| --- | --- | --- |
| ZeroEGGS relaxed | +6.6 (+4.3 to +8.1) | 99 % |
| Bandai Namco 2 `feminine`, from the survey | +5.1 (+3.9 to +6.3) | not counted; 97 % of its stretches are parked with the free hip more than 3 degrees lower |
| StayStill `General Idle` | -1.7 (-4.5 to +0.7) | 17 % |
| StayStill balance clips, at the furthest point | -2.3 (-5.4 to +0.7) | 19 % |

- The sign holds across people: the median free hip drop is positive in 3 of the 46 idle takes that park long enough to read it.
- It holds in the shifts made on request: between the hold over the left foot and the hold over the right, the hip line swings by a median -4.7 degrees, and the swing has the sign of the references in 11 % of the clips.
- It moves with the pelvis, against the references: the correlation of pelvis side and hip line inside a stretch is a median -0.62, and negative in 86 % of the stretches, against +0.96 in ZeroEGGS.
- The knees read as in a relaxed stand: the free knee bends a median 9.0 degrees against 5.4 for the loaded one. The free ankle sits a median 0.016 L above the loaded one.

A tilt of 1.7 degrees is 0.008 L of height between hip joints 0.28 L apart, about 7 mm on an adult. The hip joints of this skeleton are MediaPipe's two hip landmarks, triangulated. These measurements cannot tell whether 43 of 46 people stand with the loaded hip low or whether the landmarks slide as the pelvis moves over a leg, and each of the two references is one actor. The cause is open. What is measured is that the hip line of StayStill disagrees with both references in sign, so a fit that took it would tilt the hips against them.

## Jitter and noise

Frame steps in which any joint is over a ceiling:

| | Optical ceiling | Optical ceiling without spikes | Relaxed ceiling |
| --- | --- | --- | --- |
| Idle takes, all 188,222 frame steps | none | 1 step, 0.0005 % | 667 steps, 0.35 % |
| Pelvis, hips, knees and ankles | none | none | 0.23 % |
| Chest, head and shoulders | none | none | 0.03 % |
| Elbows and wrists | none | 1 step | 0.11 % |
| Idle takes with any such step | 0 of 50 | 1 of 50, `idle_09` | 27 of 50 |
| Worst take | none | `idle_09`, 1 step | `idle_07`, 3.6 % |
| Steps inside the authors' annotated ranges | none | the one step | 171 of the 667 |
| Rate over all frame steps inside the ranges | none | not read for one step | 2.7 % |
| Rate over all frame steps outside them | none | none | 0.27 % |
| Balance clips, all 20,362 frame steps | none | none | 9 of 95 clips |

- **By the ticket's measure the capture has no jitter.** No joint of an idle take or a balance clip ever moves faster than the fastest frame step of the marker captures on hand. Two CMU clips with jumping frames set that ceiling, so it is loose.
- **Without those spikes it has one such frame step in 188,222.** A wrist of `idle_09` moves at 15.2 L/s against a ceiling of 13.2, inside a range the authors already marked. Sprints and fights set this ceiling, so it too finds only gross faults.
- **Against a standing speaker it is over in 0.35 % of frame steps.** Two thirds of that is the legs, which includes real steps. Four takes are over in more than 1.5 % of their steps: `idle_07`, `idle_49`, `idle_10` and `idle_09`.
- **The authors' list marks the worst ranges and misses most of the fast steps.** The ranges are 3.4 % of the takes' length and hold 171 of the 667 steps over the relaxed ceiling, 26 %. 2.7 % of the frame steps inside the ranges are over that ceiling, against 0.27 % of those outside. Inside the ranges a wrist reaches 15.2 L/s, and outside 5.4 L/s. The list misses `idle_10` (2.2 % over, 2 s annotated) and `idle_48` (1.3 % over, 2 s annotated). This is why the filter below also cuts at the relaxed ceiling.

Noise inside planted stretches of 12 s or more, the median over stretches, all at 30 Hz:

| What a 0.35 s low-pass removes | 100STYLE library stands | ZeroEGGS relaxed | StayStill `General Idle` | StayStill, P90 of stretches |
| --- | --- | --- | --- | --- |
| Pelvis side, L | 0.0003 | 0.0070 | 0.0065 | 0.0152 |
| Hip line, degrees | 0.04 | 0.38 | 0.23 | 0.41 |
| Ankle position, L | 0.0002 | 0.0042 | 0.0039 | 0.0087 |
| Mean speed of the faster ankle, L/s | 0.0016 | 0.018 | 0.028 | 0.063 |
| Mean speed of the pelvis side, half ankle spacings a second | 0.017 | 0.17 | 0.23 | 0.57 |

- **The fast part of the pelvis's motion is as large as the actor's.** The actor talks and gestures and the StayStill people are silent, so part of theirs may be capture noise. It is 0.0065 L, against a parked offset of 0.101 L and a shift threshold near 0.05 L, which is 0.3 of half a 0.33 L stance. The two thresholds are 0.10 L apart, so noise of this size does not carry the pelvis from one to the other. It can carry a pelvis that sits at a threshold across it.
- **Planted feet slide more.** A planted ankle moves at 0.028 L/s on average, against 0.018 for the actor and 0.0016 in the inertial capture. The paper names foot sliding among its known artefacts.

## What a filter changes

The filter tried, in the order the script ran it:

1. Find the planted stretches of 12 s or more on the take as captured.
2. Mark the frames of the authors' annotated ranges, and every frame step over the relaxed ceiling with 10 frames to each side, the width of the authors' own automatic cleaner.
3. Cut each stretch at the marked frames and keep the pieces of 12 s or more. Each piece gets its own mean hip line and ankle spacing.
4. Read the crossing time and count the shifts before the low-pass.
5. Low-pass the pelvis side with the build's 0.35 s Gaussian, and read the parked time, the parked offset, the stays and the shifts.

Both copies of the capture are given. They are two skeletons fitted to the same triangulated landmarks, so their difference shows how much a figure depends on the skeleton. Their agreement does not show that the capture's timing is right.

| | As captured, `freemocap/` | Filtered, `freemocap/` | As captured, `lafan/` | Filtered, `lafan/` |
| --- | --- | --- | --- | --- |
| Planted stretches of 12 s or more | 120, 5,403 s, 50 takes | 120, 4,748 s, 48 takes | 118, 5,449 s, 50 takes | 122, 4,842 s, 48 takes |
| Marked frames | none | 302 s, 4.8 % of the takes | none | 298 s, 4.8 % |
| Stance, L | 0.33 | 0.33 | 0.30 | 0.29 |
| Share of planted time parked | 45 % | 42 % | 48 % | 44 % |
| Pelvis side while parked | 0.66 (0.36 to 1.08) | 0.64 (0.36 to 1.07) | 0.69 (0.36 to 1.14) | 0.67 (0.36 to 1.12) |
| Pelvis while parked, L | 0.101 | 0.097 | 0.096 | 0.092 |
| Stays | 975 | 657 | 1,070 | 751 |
| Stay, s | 1.2 (0.4 to 6.4) | 1.5 (0.5 to 8.2) | 1.2 (0.4 to 5.5) | 1.5 (0.4 to 7.4) |
| Longest stay, s | 32.0 | 32.0 | 32.0 | 32.0 |
| Stays shorter than 2 s | 72 % | 64 % | 73 % | 64 % |
| Stays of 10 s or more, share of the parked time | 37 % | 40 % | 34 % | 36 % |
| Shifts | 617, 6.9 a minute | 366, 4.6 a minute | 705, 7.8 a minute | 454, 5.6 a minute |
| Shifts on the kept pieces before the low-pass | the same | 505, 6.4 a minute | the same | 588, 7.3 a minute |
| Time between shifts, s | 2.8 (1.0 to 17.1) | 4.8 (1.4 to 23.1) | 2.4 (1.0 to 15.8) | 3.6 (1.2 to 18.9) |
| Crossing time before the low-pass, s | 0.70 (0.40 to 2.73) | 0.73 (0.40 to 2.67) | 0.63 (0.37 to 2.44) | 0.63 (0.37 to 2.16) |

- **How far the pelvis parks and how much of the time it parks hold.** They move by a few percent with the filter and between the two copies.
- **The stay holds.** Its median is 1.5 s in both filtered copies and 1.2 s in both as captured. It also holds across definitions. On the filtered `freemocap/` pieces, a stay that ends only inside 0.15, one that ends only at the middle, and one that starts beyond 0.5 and ends inside 0.25 have medians of 1.7, 2.1 and 1.8 s. On the filtered `lafan/` pieces they have 1.7, 2.0 and 1.9 s, and on ZeroEGGS 9.1, 9.2 and 8.9 s. The short stays are therefore not made by fast noise at the 0.3 threshold. A slow error of the landmarks would look the same as a slow sway, and nothing here tells the two apart.
- **The shift rate does not hold.** The low-pass alone takes the shifts of the `freemocap/` copy from 617 to 448, and those of ZeroEGGS from 48 to 46, so a quarter of StayStill's shifts are crossings that last well under a second. After the filter the two copies still differ by a fifth, 4.6 against 5.6 a minute. One hip width for everyone changes the ankle spacing that the 0.3 threshold is measured in.
- **The low-pass widens the crossing time.** It goes from 0.73 s to 0.87 s on the kept pieces, which is why step 4 comes before step 5.

## The lab's capture reader

`parseBvh` (`packages/lab-tools/src/t2-3d/reference/bvh.ts`) reads both copies as they are: 22 joints in `lafan/`, 23 in `freemocap/`. `convertBvh`, which every lab reading and `captured build` go through, refuses both, for three reasons. Each refusal was run: the first on the files as they are, the second on a 100STYLE stand given StayStill's frame time, and the third on a `lafan/` take with its joints renamed to the names of the `geno` profile. What `freemocap/` needs for its zero pose is read from the code and the file's header, and was not run.

1. **No skeleton profile.** `resolveSkeleton` knows `cmu`, `100style` and `geno`. Each refuses the files with `reference-missing-bone` (`geno: Spine3 (upperChest)` on `lafan/`, `geno: Hips (hips)` on `freemocap/`). It needs a profile for the copy that is read. For `freemocap/` that is `pelvis`, `spine`, `spine.001`, `neck`, `face`, and on each side `shoulder`, `upper_arm`, `forearm`, `hand`, `thigh`, `shin`, `foot`, with the `pelvis.L` and `pelvis.R` helper joints folded in as the CMU helpers are. That skeleton has no fingers and no toe joints, and every profile so far maps toes. Its `heel.02` joints hang from the shin beside the foot, so they cannot stand in for them.
2. **30 Hz.** `sourceStride` accepts only frame times that are whole multiples of 60 Hz and throws `reference-rate` at 0.033333 s. Three places assume 60 Hz: that check, the trace `convertBvh` writes (`hz: 60` and a clock of `frame / 60`), and the build's `CAPTURE_HZ = 60` for its smoothing, its thinning to 15 Hz and its planted-feet step. Either the ingest doubles a 30 Hz take to 60 Hz, or all three read the take's rate. The survey found the same for Bandai Namco.
3. **The zero pose.** In `lafan/` every bone lies along its own X axis and the stand is carried in the rotation channels, so the upright check throws `reference-rest-pose: left leg is not upright`, and `CapturedSolver` needs a T-pose as the zero pose. Every rotation would have to be expressed against a T-pose built for the skeleton, as the survey found for Bandai Namco. In `freemocap/` the zero pose is a T-pose, but the file holds two frames. The offsets stand along Z: the root's offset in `idle_00` is 0.94 along Z. The keyed motion stands along Y: the root's translation is 0.93 along Y, and its rotation is near -90 degrees about X (-100 degrees in the first frame). `resolveSkeleton` takes one basis from the offsets, and `convertBvh` applies it to every joint's world rotation and to the root's position. Both would come out turned by that quarter turn, so the person would read as lying down with the height along the wrong axis. `parseBvh` also adds the root's offset to its keyed translation, which here adds a Z-up vector to a Y-up one. The ingest needs the take's own frame for the root: the constant quarter turn taken off the root's rotation, the root's position kept out of the offsets' basis, and the root's offset not added. That is a smaller change than a T-pose for `lafan/`.

A fit of the weight shifts reads the pelvis and the ankles only, which the throwaway script already does with plain forward kinematics. The reader needs these changes only when a build should solve StayStill takes into clips.

## Idle takes, per take

Planted % is the share of the take with both feet planted. Stretches and Stretch s are the planted stretches of 12 s or more. Stance L, Parked %, Pelvis side, Pelvis L and Free hip drop are read inside them, the last three as medians over the parked frames. Shifts, Shifts a minute, Between shifts s (the median time between shifts), Stays, Stay s (the median stay) and Longest stay s are read inside them too. Whole-take shifts counts shifts over the whole take along its mean hip line, as the ADR's "8 to 18 a take" does. No take and no clip has a frame step over the optical ceiling, so that count is 0 in every row of both tables and has no column. Over optical without spikes, frames is the number of frame steps of the whole take with a joint over the optical ceiling without spikes. Over relaxed % is the share of frame steps over the relaxed ceiling.

A cell is empty where the take is parked for less than 3 s. Every figure is of the take as captured.

| Take | Length s | Annotated s | Planted % | Stretches | Stretch s | Stance L | Parked % | Pelvis side | Pelvis L | Free hip drop | Shifts | Shifts a minute | Between shifts s | Stays | Stay s | Longest stay s | Whole-take shifts | Over optical without spikes, frames | Over relaxed % |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `idle_00` | 188 | 0.0 | 95 | 4 | 166 | 0.29 | 37 | 0.77 | 0.112 | -3.3 | 9 | 3.3 | 1.8 | 27 | 0.9 | 21.6 | 15 | 0 | 0.16 |
| `idle_01` | 116 | 0.4 | 74 | 3 | 57 | 0.33 | 79 | 0.65 | 0.107 | -1.0 | 18 | 18.8 | 1.9 | 21 | 1.5 | 6.4 | 35 | 0 | 0.09 |
| `idle_02` | 120 | 0.0 | 96 | 2 | 96 | 0.33 | 71 | 0.58 | 0.096 | -1.9 | 8 | 5.0 | 9.8 | 21 | 2.2 | 11.2 | 14 | 0 | 0.00 |
| `idle_03` | 120 | 0.0 | 88 | 4 | 97 | 0.41 | 5 | 0.37 | 0.075 | -1.8 | 3 | 1.9 | 12.2 | 8 | 0.5 | 1.1 | 11 | 0 | 0.44 |
| `idle_04` | 131 | 1.2 | 98 | 1 | 131 | 0.37 | 68 | 0.60 | 0.111 | -1.7 | 39 | 17.9 | 2.4 | 47 | 1.8 | 3.8 | 39 | 0 | 0.05 |
| `idle_05` | 121 | 0.5 | 92 | 4 | 93 | 0.37 | 33 | 0.72 | 0.118 | -2.1 | 12 | 7.8 | 1.5 | 19 | 0.5 | 7.7 | 19 | 0 | 0.00 |
| `idle_06` | 134 | 0.0 | 99 | 1 | 134 | 0.17 | 76 | 0.61 | 0.053 | -2.4 | 13 | 5.8 | 8.7 | 18 | 3.7 | 16.6 | 13 | 0 | 0.00 |
| `idle_07` | 119 | 8.6 | 69 | 2 | 30 | 0.39 | 52 | 0.61 | 0.121 | -2.6 | 10 | 20.1 | 1.5 | 15 | 1.0 | 1.5 | 44 | 0 | 3.64 |
| `idle_08` | 126 | 0.0 | 98 | 2 | 113 | 0.38 | 20 | 0.94 | 0.137 | -3.7 | 1 | 0.5 | 13.9 | 3 | 6.9 | 13.9 | 3 | 0 | 0.00 |
| `idle_09` | 130 | 12.8 | 83 | 4 | 89 | 0.38 | 68 | 0.79 | 0.152 | -0.2 | 17 | 11.5 | 2.4 | 25 | 1.5 | 11.5 | 28 | 1 | 1.80 |
| `idle_10` | 125 | 2.0 | 80 | 3 | 55 | 0.20 | 48 | 0.55 | 0.041 | -0.5 | 3 | 3.3 | 11.3 | 10 | 1.2 | 12.2 | 18 | 0 | 2.24 |
| `idle_11` | 136 | 2.9 | 98 | 2 | 136 | 0.32 | 42 | 0.85 | 0.139 | -2.6 | 7 | 3.1 | 12.0 | 12 | 1.5 | 32.0 | 7 | 0 | 0.00 |
| `idle_12` | 127 | 17.5 | 96 | 2 | 111 | 0.32 | 50 | 0.50 | 0.079 | -1.6 | 33 | 17.8 | 2.0 | 41 | 0.9 | 10.6 | 35 | 0 | 0.13 |
| `idle_13` | 115 | 5.0 | 89 | 5 | 92 | 0.32 | 78 | 0.59 | 0.098 | -1.2 | 29 | 18.9 | 1.8 | 36 | 1.3 | 13.8 | 34 | 0 | 0.03 |
| `idle_14` | 122 | 19.6 | 98 | 1 | 122 | 0.26 | 5 | 0.45 | 0.058 | -0.5 | 4 | 2.0 | 15.7 | 7 | 0.9 | 1.2 | 4 | 0 | 0.30 |
| `idle_15` | 124 | 0.0 | 93 | 1 | 101 | 0.32 | 40 | 0.52 | 0.085 | +0.2 | 29 | 17.3 | 2.5 | 39 | 0.9 | 2.2 | 42 | 0 | 0.43 |
| `idle_16` | 126 | 0.0 | 97 | 2 | 117 | 0.32 | 61 | 0.63 | 0.098 | -1.0 | 36 | 18.5 | 2.4 | 41 | 1.7 | 4.2 | 39 | 0 | 0.00 |
| `idle_17` | 120 | 0.0 | 94 | 2 | 96 | 0.25 | 66 | 0.60 | 0.072 | -1.6 | 10 | 6.2 | 3.2 | 14 | 1.2 | 24.2 | 12 | 0 | 0.00 |
| `idle_18` | 125 | 32.7 | 98 | 2 | 124 | 0.28 | 61 | 0.68 | 0.093 | -1.2 | 30 | 14.5 | 3.3 | 36 | 2.0 | 6.4 | 30 | 0 | 0.00 |
| `idle_19` | 115 | 0.0 | 100 | 1 | 115 | 0.39 | 1 |  |  |  | 0 | 0.0 | 115.0 | 2 | 0.6 | 0.9 | 0 | 0 | 0.00 |
| `idle_20` | 127 | 28.9 | 98 | 4 | 124 | 0.28 | 89 | 0.87 | 0.113 | -2.0 | 0 | 0.0 | 22.1 | 11 | 5.3 | 27.6 | 2 | 0 | 0.13 |
| `idle_21` | 122 | 0.0 | 100 | 1 | 122 | 0.33 | 2 |  |  |  | 1 | 0.5 | 61.0 | 4 | 0.7 | 0.8 | 1 | 0 | 0.00 |
| `idle_22` | 122 | 16.6 | 74 | 2 | 40 | 0.41 | 47 | 0.41 | 0.084 | -0.5 | 14 | 21.1 | 1.7 | 20 | 0.8 | 2.1 | 36 | 0 | 0.96 |
| `idle_23` | 119 | 3.2 | 99 | 1 | 119 | 0.24 | 39 | 0.97 | 0.116 | -2.2 | 6 | 3.0 | 14.6 | 8 | 5.4 | 13.9 | 6 | 0 | 0.17 |
| `idle_24` | 133 | 0.0 | 100 | 1 | 133 | 0.30 | 20 | 0.45 | 0.067 | -2.3 | 4 | 1.8 | 22.9 | 9 | 1.2 | 16.5 | 4 | 0 | 0.10 |
| `idle_25` | 128 | 0.0 | 100 | 1 | 128 | 0.37 | 16 | 0.42 | 0.077 | -1.3 | 12 | 5.6 | 3.8 | 14 | 1.2 | 4.4 | 12 | 0 | 0.00 |
| `idle_26` | 124 | 0.0 | 100 | 1 | 124 | 0.25 | 46 | 0.49 | 0.061 | -1.3 | 29 | 14.0 | 2.8 | 35 | 1.6 | 3.6 | 29 | 0 | 0.00 |
| `idle_27` | 120 | 1.3 | 95 | 2 | 113 | 0.36 | 24 | 0.46 | 0.082 | -1.4 | 21 | 11.2 | 1.9 | 30 | 0.8 | 1.7 | 27 | 0 | 0.06 |
| `idle_28` | 122 | 9.8 | 83 | 3 | 94 | 0.40 | 52 | 0.49 | 0.098 | -1.2 | 38 | 24.4 | 1.7 | 47 | 1.0 | 5.0 | 47 | 0 | 0.16 |
| `idle_29` | 126 | 0.0 | 98 | 2 | 124 | 0.44 | 1 |  |  |  | 1 | 0.5 | 60.5 | 4 | 0.4 | 0.5 | 4 | 0 | 0.05 |
| `idle_30` | 122 | 0.0 | 96 | 2 | 116 | 0.31 | 74 | 0.92 | 0.145 | -1.7 | 8 | 4.1 | 11.1 | 11 | 6.1 | 18.0 | 9 | 0 | 0.00 |
| `idle_31` | 122 | 0.0 | 99 | 2 | 121 | 0.20 | 84 | 0.75 | 0.077 | -2.1 | 8 | 4.0 | 4.9 | 19 | 1.3 | 27.4 | 9 | 0 | 0.00 |
| `idle_32` | 124 | 0.0 | 99 | 2 | 123 | 0.56 | 2 |  |  |  | 0 | 0.0 | 61.7 | 2 | 1.0 | 2.0 | 1 | 0 | 0.00 |
| `idle_33` | 108 | 0.0 | 96 | 2 | 108 | 0.28 | 25 | 0.89 | 0.123 | -1.9 | 5 | 2.8 | 6.0 | 7 | 4.2 | 8.3 | 6 | 0 | 0.00 |
| `idle_34` | 121 | 0.0 | 94 | 3 | 110 | 0.25 | 37 | 1.01 | 0.131 | -0.4 | 4 | 2.2 | 15.8 | 11 | 1.8 | 15.8 | 10 | 0 | 0.19 |
| `idle_35` | 119 | 2.0 | 100 | 1 | 119 | 0.38 | 44 | 0.46 | 0.089 | -1.3 | 34 | 17.1 | 1.5 | 64 | 0.8 | 1.9 | 34 | 0 | 0.17 |
| `idle_36` | 125 | 0.0 | 94 | 3 | 110 | 0.22 | 72 | 1.15 | 0.128 | -6.4 | 0 | 0.0 | 37.4 | 10 | 7.6 | 15.8 | 2 | 0 | 0.00 |
| `idle_37` | 130 | 15.7 | 94 | 3 | 98 | 0.34 | 67 | 0.89 | 0.160 | -3.9 | 5 | 3.1 | 5.7 | 13 | 1.4 | 28.0 | 11 | 0 | 0.00 |
| `idle_38` | 126 | 1.3 | 95 | 3 | 122 | 0.42 | 35 | 0.55 | 0.115 | -1.9 | 9 | 4.4 | 6.8 | 16 | 1.2 | 17.8 | 10 | 0 | 0.00 |
| `idle_39` | 125 | 6.7 | 92 | 5 | 96 | 0.28 | 93 | 0.60 | 0.086 | -3.9 | 7 | 4.4 | 9.5 | 13 | 7.2 | 16.7 | 6 | 0 | 0.29 |
| `idle_40` | 126 | 0.0 | 98 | 1 | 119 | 0.42 | 43 | 0.42 | 0.088 | -1.2 | 33 | 16.6 | 2.1 | 47 | 1.2 | 2.2 | 34 | 0 | 0.00 |
| `idle_41` | 127 | 0.0 | 89 | 5 | 102 | 0.31 | 59 | 1.02 | 0.183 | -2.7 | 7 | 4.1 | 8.8 | 14 | 1.2 | 20.4 | 13 | 0 | 0.53 |
| `idle_42` | 134 | 3.0 | 91 | 4 | 103 | 0.36 | 93 | 0.72 | 0.136 | +0.7 | 8 | 4.7 | 9.5 | 14 | 5.7 | 18.5 | 12 | 0 | 0.07 |
| `idle_43` | 124 | 0.0 | 97 | 1 | 119 | 0.33 | 12 | 0.40 | 0.066 | -1.7 | 5 | 2.5 | 13.5 | 14 | 0.9 | 1.8 | 6 | 0 | 0.00 |
| `idle_44` | 128 | 0.7 | 91 | 4 | 115 | 0.34 | 71 | 0.62 | 0.106 | -1.6 | 12 | 6.3 | 6.4 | 22 | 1.0 | 15.0 | 16 | 0 | 0.73 |
| `idle_45` | 122 | 0.0 | 85 | 4 | 83 | 0.32 | 50 | 0.68 | 0.093 | +0.9 | 5 | 3.6 | 6.2 | 12 | 2.3 | 14.5 | 9 | 0 | 0.22 |
| `idle_46` | 121 | 0.0 | 99 | 1 | 121 | 0.34 | 37 | 0.60 | 0.102 | -1.6 | 10 | 5.0 | 8.7 | 19 | 2.5 | 6.5 | 10 | 0 | 0.00 |
| `idle_47` | 119 | 3.4 | 99 | 1 | 119 | 0.25 | 68 | 0.58 | 0.073 | -1.7 | 5 | 2.5 | 16.1 | 11 | 5.3 | 14.0 | 5 | 0 | 0.00 |
| `idle_48` | 142 | 1.8 | 88 | 4 | 113 | 0.37 | 21 | 0.53 | 0.091 | -2.2 | 11 | 5.9 | 2.3 | 18 | 0.6 | 6.7 | 23 | 0 | 1.29 |
| `idle_49` | 125 | 13.9 | 79 | 3 | 90 | 0.33 | 21 | 0.39 | 0.064 | -2.3 | 4 | 2.7 | 8.5 | 14 | 0.7 | 4.3 | 19 | 0 | 3.26 |

## Balance clips, per clip

The clip's name carries the authors' label: `lr` is left then right. Order read is the order in which the pelvis is furthest toward each foot. Furthest left and Furthest right are the pelvis side at those two moments, averaged over 0.25 s, and Travel L is the distance between them. Shifts is the detector's count over the clip. Left stay s and Right stay s are the longest single stay toward that foot, empty where the pelvis does not pass beyond 0.3 on that side. Crossing s is empty where the clip does not pass beyond 0.3 on both sides. Hip line, left and Hip line, right are the hip line at the two furthest moments, positive with the left hip higher: a free hip that drops gives a positive value on the left and a negative one on the right. Over optical without spikes, frames and Over relaxed % are as in the table above.

| Clip | Length s | Planted % | Stance L | Order read | Furthest left | Furthest right | Travel L | Shifts | Left stay s | Right stay s | Crossing s | Hip line, left | Hip line, right | Over optical without spikes, frames | Over relaxed % |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `wei_lr_00` | 8.7 | 78 | 0.34 | left, right | +0.82 | -1.05 | 0.322 | 2 | 2.5 | 3.2 | 0.43 | -3.7 | +3.2 | 0 | 0.00 |
| `wei_lr_01` | 9.3 | 80 | 0.32 | left, right | +0.74 | -1.12 | 0.301 | 1 | 4.2 | 3.2 | 0.40 | +0.9 | +2.4 | 0 | 0.00 |
| `wei_lr_02` | 7.4 | 84 | 0.45 | left, right | +0.80 | -0.82 | 0.368 | 2 | 3.3 | 2.2 | 0.57 | -3.0 | -2.3 | 0 | 0.00 |
| `wei_lr_03` | 7.5 | 89 | 0.38 | left, right | +0.93 | -0.81 | 0.329 | 1 | 3.3 | 2.5 | 0.43 | -5.7 | +3.0 | 0 | 0.00 |
| `wei_lr_04` | 5.3 | 89 | 0.42 | left, right | +0.89 | -0.75 | 0.344 | 2 | 1.9 | 1.4 | 0.37 | -1.8 | +1.0 | 0 | 0.00 |
| `wei_lr_05` | 7.3 | 78 | 0.41 | left, right | +0.97 | -0.72 | 0.345 | 2 | 4.2 | 2.1 | 0.30 | -4.3 | +1.6 | 0 | 0.00 |
| `wei_lr_06` | 7.7 | 84 | 0.29 | left, right | +1.31 | -1.05 | 0.341 | 1 | 3.5 | 2.1 | 0.50 | -4.8 | -1.7 | 0 | 0.00 |
| `wei_lr_07` | 6.3 | 71 | 0.46 | left, right | +1.01 | -0.80 | 0.418 | 2 | 2.5 | 2.2 | 0.33 | -2.5 | +3.0 | 0 | 0.00 |
| `wei_lr_08` | 7.4 | 100 | 0.25 | left, right | +0.94 | -1.26 | 0.276 | 2 | 2.4 | 3.1 | 0.37 | -6.5 | +3.7 | 0 | 0.00 |
| `wei_lr_09` | 6.3 | 63 | 0.39 | left, right | +1.02 | -1.02 | 0.400 | 1 | 2.7 | 2.7 | 0.27 | +0.7 | -2.9 | 0 | 0.00 |
| `wei_lr_10` | 7.0 | 86 | 0.38 | left, right | +1.06 | -0.64 | 0.323 | 2 | 2.3 | 1.8 | 0.37 | -1.4 | +0.3 | 0 | 0.00 |
| `wei_lr_11` | 6.9 | 97 | 0.31 | left, right | +0.91 | -0.88 | 0.274 | 1 | 3.2 | 2.9 | 0.33 | -4.3 | +0.5 | 0 | 0.00 |
| `wei_lr_12` | 5.6 | 100 | 0.31 | left, right | +0.76 | -0.92 | 0.263 | 1 | 2.2 | 2.2 | 0.40 | -2.2 | +2.3 | 0 | 0.00 |
| `wei_lr_13` | 5.9 | 78 | 0.39 | left, right | +0.72 | -0.59 | 0.254 | 2 | 2.6 | 1.8 | 0.30 | -4.9 | -0.2 | 0 | 0.00 |
| `wei_lr_14` | 7.9 | 85 | 0.34 | left, right | +0.84 | -0.97 | 0.305 | 2 | 3.2 | 2.1 | 0.33 | -2.3 | +3.4 | 0 | 0.00 |
| `wei_lr_15` | 6.1 | 87 | 0.33 | left, right | +0.82 | -0.94 | 0.292 | 2 | 1.9 | 1.8 | 0.27 | -2.4 | +3.1 | 0 | 0.00 |
| `wei_lr_16` | 5.2 | 98 | 0.32 | left, right | +1.10 | -0.67 | 0.285 | 1 | 2.2 | 1.6 | 0.30 | -1.0 | +1.9 | 0 | 0.00 |
| `wei_lr_17` | 6.8 | 91 | 0.30 | left, right | +0.83 | -0.96 | 0.266 | 1 | 2.9 | 2.9 | 0.37 | -3.8 | +2.0 | 0 | 0.00 |
| `wei_lr_18` | 5.6 | 91 | 0.27 | left, right | +1.16 | -0.93 | 0.280 | 1 | 2.3 | 2.0 | 0.27 | -3.7 | +2.4 | 0 | 0.00 |
| `wei_lr_19` | 5.5 | 78 | 0.44 | left, right | +0.54 | -0.19 | 0.159 | 0 | 2.2 |  |  | -3.0 | +2.0 | 0 | 0.00 |
| `wei_lr_20` | 7.2 | 72 | 0.27 | left, right | +0.15 | -1.29 | 0.196 | 0 |  | 2.8 |  | +3.0 | +4.7 | 0 | 0.00 |
| `wei_lr_21` | 8.2 | 89 | 0.44 | left, right | +0.68 | -0.82 | 0.333 | 2 | 2.3 | 2.3 | 0.37 | -2.5 | +2.9 | 0 | 0.00 |
| `wei_lr_22` | 6.9 | 99 | 0.41 | left, right | +0.67 | -0.69 | 0.275 | 1 | 1.0 | 2.3 | 1.30 | -2.0 | +2.1 | 0 | 0.00 |
| `wei_lr_23` | 7.4 | 96 | 0.29 | left, right | +0.92 | -1.01 | 0.284 | 2 | 2.5 | 2.4 | 0.37 | -6.4 | -0.1 | 0 | 0.00 |
| `wei_lr_24` | 6.2 | 100 | 0.28 | left, right | +1.01 | -0.78 | 0.249 | 2 | 2.3 | 2.0 | 0.37 | -2.7 | +0.9 | 0 | 0.00 |
| `wei_lr_25` | 7.0 | 100 | 0.37 | left, right | +0.83 | -1.00 | 0.343 | 1 | 2.4 | 2.3 | 0.33 | -4.2 | +3.4 | 0 | 0.00 |
| `wei_lr_28` | 7.2 | 76 | 0.51 | left, right | +0.77 | -0.67 | 0.365 | 1 | 2.7 | 2.2 | 0.40 | -2.3 | -2.3 | 0 | 0.00 |
| `wei_lr_29` | 6.4 | 76 | 0.45 | left, right | +0.60 | -0.63 | 0.280 | 1 | 2.4 | 2.1 | 0.33 | -1.5 | +0.8 | 0 | 0.00 |
| `wei_lr_30` | 7.3 | 68 | 0.33 | left, right | +1.12 | -0.91 | 0.339 | 1 | 2.9 | 3.1 | 0.27 | -2.2 | +2.8 | 0 | 0.00 |
| `wei_lr_31` | 7.5 | 93 | 0.24 | left, right | +1.02 | -0.63 | 0.194 | 2 | 2.3 | 2.1 | 0.33 | -5.8 | +2.2 | 0 | 0.00 |
| `wei_lr_32` | 39.5 | 85 | 0.25 | left, right | +0.67 | -1.62 | 0.282 | 4 | 2.0 | 5.4 | 0.27 | -5.4 | +5.8 | 0 | 1.69 |
| `wei_lr_33` | 7.6 | 92 | 0.34 | left, right | +0.74 | -0.53 | 0.217 | 2 | 2.9 | 0.2 | 0.30 | -4.9 | -1.9 | 0 | 0.00 |
| `wei_lr_34` | 7.5 | 86 | 0.31 | left, right | +0.87 | -0.84 | 0.264 | 2 | 2.4 | 2.2 | 0.30 | +0.3 | +2.6 | 0 | 0.00 |
| `wei_lr_35` | 6.7 | 95 | 0.35 | left, right | +0.70 | -0.89 | 0.278 | 1 | 2.2 | 2.4 | 0.30 | -2.8 | +6.1 | 0 | 0.00 |
| `wei_lr_36` | 6.6 | 74 | 0.18 | left, right | -0.02 | -2.23 | 0.202 | 0 |  | 3.8 |  | +2.8 | +6.6 | 0 | 0.00 |
| `wei_lr_37` | 7.9 | 64 | 0.33 | left, right | +1.32 | -0.61 | 0.320 | 2 | 3.8 | 1.4 | 0.90 | -6.8 | -0.5 | 0 | 4.68 |
| `wei_lr_38` | 7.6 | 88 | 0.40 | left, right | +0.86 | -0.84 | 0.339 | 2 | 2.4 | 2.5 | 0.37 | -3.0 | +1.7 | 0 | 0.00 |
| `wei_lr_39` | 7.6 | 84 | 0.33 | left, right | +0.54 | -1.26 | 0.298 | 2 | 2.0 | 2.6 | 0.43 | +0.2 | +6.0 | 0 | 0.00 |
| `wei_lr_40` | 5.9 | 86 | 0.44 | left, right | +1.07 | -0.75 | 0.405 | 1 | 2.3 | 1.3 | 0.33 | -8.3 | -0.8 | 0 | 0.00 |
| `wei_lr_41` | 8.0 | 65 | 0.27 | left, right | +0.88 | -1.33 | 0.298 | 2 | 2.3 | 2.6 | 0.40 | -1.7 | +3.1 | 0 | 6.28 |
| `wei_lr_42` | 7.8 | 94 | 0.36 | left, right | +0.82 | -0.91 | 0.308 | 1 | 3.0 | 2.4 | 0.37 | +1.1 | +0.3 | 0 | 0.43 |
| `wei_lr_43` | 7.7 | 74 | 0.35 | left, right | +0.53 | -0.88 | 0.245 | 1 | 2.4 | 2.6 | 0.30 | -3.7 | +2.4 | 0 | 0.00 |
| `wei_lr_44` | 8.7 | 80 | 0.37 | left, right | +0.80 | -0.96 | 0.322 | 1 | 2.9 | 3.0 | 0.30 | -2.0 | +2.8 | 0 | 0.77 |
| `wei_lr_45` | 8.0 | 63 | 0.43 | left, right | +0.97 | -0.99 | 0.424 | 1 | 2.7 | 2.9 | 0.40 | +5.2 | +5.5 | 0 | 0.00 |
| `wei_lr_46` | 5.6 | 98 | 0.40 | left, right | +0.96 | -0.67 | 0.330 | 2 | 2.0 | 1.6 | 0.37 | -1.9 | +1.7 | 0 | 0.00 |
| `wei_lr_47` | 5.5 | 65 | 0.30 | left, right | +0.70 | -1.01 | 0.253 | 2 | 1.7 | 2.1 | 0.33 | -5.0 | -1.5 | 0 | 0.00 |
| `wei_lr_48` | 7.6 | 86 | 0.31 | left, right | +0.90 | -0.67 | 0.243 | 2 | 2.9 | 2.8 | 0.27 | -2.7 | +3.8 | 0 | 0.00 |
| `wei_lr_49` | 7.4 | 81 | 0.30 | left, right | +0.81 | -0.76 | 0.235 | 1 | 2.4 | 2.8 | 0.57 | -3.5 | +0.2 | 0 | 0.00 |
| `wei_rl_00` | 7.5 | 84 | 0.35 | right, left | +0.76 | -1.09 | 0.321 | 2 | 2.6 | 2.7 | 0.47 | -3.8 | +2.6 | 0 | 0.00 |
| `wei_rl_01` | 8.6 | 79 | 0.33 | right, left | +0.60 | -1.15 | 0.290 | 2 | 2.7 | 3.3 | 0.57 | +1.5 | +4.0 | 0 | 0.00 |
| `wei_rl_02` | 6.7 | 67 | 0.45 | right, left | +0.70 | -0.69 | 0.312 | 2 | 2.6 | 1.6 | 0.27 | +2.0 | +0.6 | 0 | 0.00 |
| `wei_rl_03` | 7.5 | 92 | 0.33 | right, left | +0.88 | -0.84 | 0.287 | 3 | 2.4 | 2.2 | 0.40 | -3.6 | +2.4 | 0 | 0.00 |
| `wei_rl_04` | 5.4 | 98 | 0.42 | right, left | +0.82 | -0.80 | 0.338 | 1 | 1.5 | 1.5 | 0.33 | -0.5 | -0.1 | 0 | 0.00 |
| `wei_rl_05` | 6.2 | 79 | 0.38 | right, left | +0.74 | -0.77 | 0.289 | 3 | 2.1 | 2.7 | 0.30 | -2.4 | +0.8 | 0 | 0.00 |
| `wei_rl_06` | 7.0 | 71 | 0.27 | right, left | +1.40 | -1.08 | 0.334 | 1 | 2.6 | 1.7 | 0.80 | -6.9 | -0.3 | 0 | 0.00 |
| `wei_rl_07` | 6.7 | 81 | 0.45 | right, left | +0.79 | -0.71 | 0.337 | 2 | 2.5 | 1.6 | 0.33 | -3.6 | +3.5 | 0 | 0.00 |
| `wei_rl_08` | 7.7 | 95 | 0.25 | right, left | +1.05 | -1.59 | 0.327 | 1 | 2.4 | 2.7 | 0.30 | -7.1 | +6.9 | 0 | 0.00 |
| `wei_rl_09` | 6.6 | 83 | 0.41 | right, left | +0.95 | -1.02 | 0.404 | 3 | 2.2 | 2.3 | 0.37 | -0.4 | -0.7 | 0 | 0.00 |
| `wei_rl_11` | 8.4 | 100 | 0.31 | right, left | +0.85 | -0.96 | 0.281 | 1 | 3.4 | 2.8 | 0.60 | -4.9 | -0.5 | 0 | 0.00 |
| `wei_rl_12` | 5.2 | 100 | 0.31 | right, left | +0.74 | -0.98 | 0.270 | 1 | 1.8 | 1.9 | 0.37 | -2.3 | +2.1 | 0 | 0.00 |
| `wei_rl_13` | 6.3 | 79 | 0.42 | right, left | +0.68 | -0.67 | 0.286 | 1 | 2.2 | 1.7 | 0.37 | -2.2 | -2.6 | 0 | 0.00 |
| `wei_rl_14` | 8.4 | 81 | 0.31 | right, left | +0.69 | -1.12 | 0.281 | 2 | 2.8 | 2.2 | 0.30 | -1.3 | +1.8 | 0 | 0.00 |
| `wei_rl_15` | 4.7 | 87 | 0.33 | right, left | +0.73 | -0.85 | 0.259 | 1 | 1.3 | 1.7 | 0.33 | -0.4 | +1.1 | 0 | 0.00 |
| `wei_rl_16` | 5.3 | 98 | 0.31 | right, left | +0.93 | -0.68 | 0.253 | 1 | 2.0 | 1.4 | 0.33 | +0.1 | +2.7 | 0 | 0.00 |
| `wei_rl_17` | 6.6 | 91 | 0.29 | right, left | +0.76 | -0.92 | 0.242 | 2 | 2.6 | 2.1 | 0.30 | -3.2 | +2.1 | 0 | 0.00 |
| `wei_rl_18` | 5.7 | 93 | 0.28 | right, left | +1.08 | -0.93 | 0.276 | 1 | 2.1 | 2.3 | 0.27 | -1.7 | +1.2 | 0 | 1.18 |
| `wei_rl_19` | 7.1 | 80 | 0.39 | right, left | +0.59 | -0.18 | 0.152 | 0 | 1.8 |  |  | -3.5 | +1.9 | 0 | 0.00 |
| `wei_rl_20` | 6.2 | 80 | 0.28 | right, left | +0.15 | -1.40 | 0.216 | 0 |  | 3.5 |  | +1.9 | +5.7 | 0 | 0.00 |
| `wei_rl_21` | 7.5 | 89 | 0.44 | right, left | +0.82 | -0.76 | 0.348 | 2 | 1.5 | 2.9 | 0.40 | -2.6 | +5.3 | 0 | 0.00 |
| `wei_rl_22` | 6.6 | 100 | 0.42 | right, left | +0.31 | -0.57 | 0.183 | 1 | 0.3 | 1.8 | 0.90 | +0.2 | +1.7 | 0 | 0.00 |
| `wei_rl_23` | 6.4 | 90 | 0.28 | right, left | +0.67 | -1.10 | 0.248 | 1 | 2.4 | 2.2 | 0.37 | -4.3 | +2.7 | 0 | 0.00 |
| `wei_rl_24` | 6.2 | 100 | 0.29 | right, left | +0.76 | -0.92 | 0.241 | 1 | 1.6 | 2.2 | 0.37 | -1.7 | +1.4 | 0 | 0.00 |
| `wei_rl_25` | 7.3 | 99 | 0.37 | right, left | +0.84 | -1.06 | 0.349 | 2 | 2.4 | 2.5 | 0.33 | -5.2 | +5.4 | 0 | 0.00 |
| `wei_rl_28` | 5.5 | 78 | 0.51 | right, left | +0.84 | -0.65 | 0.380 | 1 | 2.2 | 1.9 | 0.37 | -0.2 | -1.7 | 0 | 0.00 |
| `wei_rl_29` | 5.8 | 84 | 0.47 | right, left | +0.63 | -0.70 | 0.311 | 1 | 1.6 | 1.8 | 0.37 | +0.6 | -0.4 | 0 | 0.00 |
| `wei_rl_30` | 7.0 | 94 | 0.34 | right, left | +1.06 | -0.98 | 0.345 | 1 | 3.0 | 2.6 | 0.33 | -1.8 | +3.8 | 0 | 0.00 |
| `wei_rl_31` | 6.5 | 100 | 0.23 | right, left | +0.98 | -0.91 | 0.218 | 3 | 2.3 | 1.8 | 0.30 | -6.4 | +2.0 | 0 | 0.00 |
| `wei_rl_32` | 6.1 | 98 | 0.35 | right, left | +0.79 | -1.23 | 0.358 | 2 | 2.0 | 2.5 | 0.33 | -1.0 | +6.2 | 0 | 0.00 |
| `wei_rl_33` | 7.2 | 89 | 0.36 | right, left | +0.69 | -0.93 | 0.293 | 1 | 0.6 | 2.3 | 0.37 | -5.8 | +1.1 | 0 | 0.00 |
| `wei_rl_34` | 6.9 | 90 | 0.32 | right, left | +1.00 | -0.89 | 0.300 | 2 | 2.0 | 2.2 | 0.33 | -0.2 | +3.3 | 0 | 0.00 |
| `wei_rl_35` | 6.2 | 90 | 0.37 | right, left | +0.60 | -0.85 | 0.266 | 2 | 1.6 | 2.3 | 0.30 | -2.3 | +5.0 | 0 | 0.00 |
| `wei_rl_36` | 6.7 | 82 | 0.20 | right, left | +0.09 | -1.85 | 0.197 | 0 |  | 4.3 |  | +3.0 | +7.7 | 0 | 0.00 |
| `wei_rl_37` | 6.6 | 85 | 0.36 | right, left | +1.13 | -0.69 | 0.330 | 2 | 2.7 | 1.5 | 0.30 | -5.5 | -0.1 | 0 | 1.02 |
| `wei_rl_38` | 6.4 | 86 | 0.41 | right, left | +0.84 | -0.84 | 0.345 | 2 | 2.1 | 2.2 | 0.33 | -2.5 | +0.5 | 0 | 0.00 |
| `wei_rl_39` | 6.1 | 85 | 0.35 | right, left | +0.47 | -1.05 | 0.268 | 2 | 1.3 | 2.9 | 0.50 | +0.9 | +5.5 | 0 | 0.00 |
| `wei_rl_40` | 5.3 | 98 | 0.43 | right, left | +0.83 | -0.89 | 0.367 | 1 | 2.0 | 1.7 | 0.37 | -3.3 | +0.5 | 0 | 0.00 |
| `wei_rl_41` | 6.4 | 66 | 0.27 | right, left | +0.95 | -1.38 | 0.315 | 2 | 2.2 | 2.2 | 0.47 | -2.1 | +3.4 | 0 | 8.85 |
| `wei_rl_42` | 7.4 | 100 | 0.37 | right, left | +0.70 | -0.97 | 0.312 | 3 | 2.0 | 2.6 | 0.57 | +1.8 | +0.2 | 0 | 0.45 |
| `wei_rl_43` | 8.4 | 81 | 0.40 | right, left | +0.66 | -1.03 | 0.340 | 2 | 2.4 | 2.5 | 0.40 | -2.0 | +0.6 | 0 | 0.00 |
| `wei_rl_44` | 8.6 | 77 | 0.37 | right, left | +0.80 | -1.04 | 0.345 | 3 | 2.4 | 3.0 | 0.37 | -1.6 | +4.3 | 0 | 0.00 |
| `wei_rl_45` | 6.0 | 46 | 0.43 | right, left | +0.93 | -0.76 | 0.363 | 1 | 1.8 | 2.1 | 0.27 | +4.9 | +3.9 | 0 | 0.00 |
| `wei_rl_46` | 5.5 | 100 | 0.40 | right, left | +0.96 | -0.79 | 0.355 | 1 | 1.7 | 1.7 | 0.37 | -0.6 | +2.8 | 0 | 0.00 |
| `wei_rl_47` | 4.9 | 90 | 0.27 | right, left | +0.83 | -1.24 | 0.284 | 1 | 1.5 | 2.3 | 0.30 | -2.8 | -1.6 | 0 | 0.00 |
| `wei_rl_48` | 6.0 | 82 | 0.33 | right, left | +0.65 | -0.66 | 0.216 | 2 | 1.9 | 2.0 | 0.23 | -1.7 | +3.8 | 0 | 0.00 |
| `wei_rl_49` | 8.6 | 73 | 0.32 | right, left | +0.58 | -0.87 | 0.230 | 2 | 1.7 | 3.0 | 0.60 | -3.9 | +1.9 | 0 | 0.00 |

## Verdict

Usable after filtering, for the pelvis's sideways motion, within the limits below. Not usable for the hip line.

What the filtered idle takes give a fit: 79 minutes of planted standing from 48 people. The first figure is from the `freemocap/` copy and the second from the `lafan/` copy.

| Quantity | Filtered value | How firm |
| --- | --- | --- |
| How far the pelvis parks to a side | 0.64 and 0.67 half ankle spacings; 0.097 and 0.092 L | Holds across the filter and the two copies. |
| Share of the time parked | 42 % and 44 %; per person 3 %, 40 % and 77 % at P10, median and P90 | Holds across the filter and the two copies. |
| Stance | 0.33 L; 0.29 L on the one skeleton of `lafan/` | Take it from `freemocap/`, which has each person's proportions. |
| How long the weight stays on one side | median stay 1.5 s and 1.5 s; 64 % of stays shorter than 2 s; stays of 10 s or more hold 40 % and 36 % of the parked time | The median is 1.5 to 2.1 s across four definitions. Fit the whole distribution, not the median. No other capture of the same motion checks it. |
| How often the weight shifts | 4.6 and 5.6 shifts a minute; 6.4 and 7.3 before the low-pass | Depends on the copy and on the low-pass by a fifth or more. A fit must name both. |
| How long a shift takes | 0.73 s and 0.63 s, read before the low-pass | Depends on the copy by a seventh. |

The grounds, and what each one shows:

- The capture reads the direction right. The order of the two sides matches the label in 95 of 95 balance clips. The labels give no distance and no duration, so they check neither the size nor the timing.
- The size has no known displacement to check it against. It is supported by the comparison and by its stability: the parked offset is 0.097 L against the actor's 0.181 L, a shift made on request reaches 0.149 L, the filter moves the parked offset by 4 % (0.101 to 0.097 L), and the two copies differ by 5 % (0.097 and 0.092 L).
- The fast noise of the pelvis side is 0.0065 L, and 0.0152 L in the worst tenth of the stretches, against that parked offset.
- No frame step in 188,222 is over the optical ceiling, and one is over it without spikes. The filter marks 4.8 % of the takes.
- The timing has no independent check. The two copies agree on the stay and differ on the shift rate, and both are fitted to the same landmarks.

The filter, in the order it was tested:

1. Keep the stretches of 12 s or more through which both feet stay planted, by the build's own rule, on the take as captured.
2. Cut them at the frame ranges of `repo/scripts/removeParts.csv`. Read the list directly: the repository's `cleanData.py` looks for file names of the form `00_idle.bvh`, and the record's files are named `idle_00.bvh` (read from the script, not run).
3. Cut them at every frame step in which a joint is faster than the relaxed ceiling of this note, with 10 frames to each side.
4. Keep the pieces of 12 s or more.
5. Read the crossing time. Then low-pass the pelvis side with a Gaussian of 0.35 s, the build's `calm`, and read the parked time, the parked offset, the stays and the shifts.

What a fit must not take from StayStill:

- **The hip line.** It tilts against the pelvis in 83 % of the parked frames and in 89 % of the shifts made on request. The size of the free hip's drop has to come from another capture: 6.6 degrees in ZeroEGGS, and 5.1 degrees in Bandai Namco 2 `feminine`, which is CC BY-NC 4.0.
- **The feet.** Planted ankles slide half again as fast as the actor's in ZeroEGGS.
- **The time between shifts as the time on a side.** People stand near the middle for more than half of the planted time.
- **Stays or gaps longer than a take.** 10 of the 120 filtered stretches last 100 s or more, and the three longest stays each run to an end of their stretch, so the two-minute takes cut the long end of both distributions.

Not checked:

- Nobody watched the takes. Every figure is read from the pelvis, the hips, the knees and the ankles, and the jitter from 15 joints. Whether the trunk, the head and the arms of these takes look right was not measured.
- The `phone` takes and the other 17 idle acts were not read.
- Whether the short stays are the people's or a slow error of the capture. The actor of ZeroEGGS stays 7.5 s and these 50 people 1.2 to 1.5 s. Whether the character should sway like the people or park like the actor is for the owner's review of the stand.
