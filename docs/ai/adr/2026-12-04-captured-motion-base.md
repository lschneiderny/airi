# Captured motion base: the stand and the walk's upper body play captured human motion

Date: 2026-12-04
Status: accepted. On 2026-12-04 the owner asked for a replacement direction for MMD motion, allowed earlier rulings and scores to be overridden for it, and delegated the design. The owner has not reviewed the result by eye. Superseded on 2026-12-05 by [Generated motion](2026-12-05-generated-motion.md).

## Context

A textured render of the stand, the walk and a talk on 2026-12-04 showed what the scores had not. Standing, she held one symmetric pose for ten seconds. Walking, her legs were credible, her arms hung straight with a bent forearm carried in front, and her trunk was rigid. The walk's arms, trunk and head and the stand's weight shifts were hand-written recipes: about 25 constants for the arm pendulums and the trunk's counter-rotation in the gait, and a weight-shift scheduler, a drift sway, a head wander and per-joint arm noise in the performer. From 2026-10-30 to 2026-12-04 the motion packages took 521 commits, 164 of them fixes, and idle and walk still read about 3.7 times farther from people than a held-out human take.

Two rulings stood in the way of using human motion directly:

- The [motion against human data ADR](2026-11-30-motion-against-human-data.md) rejected "clip playback or motion matching from the datasets", because the project generates motion.
- Target rule 7 of [body ownership](../context/body-ownership.md) said that the app ships no motion clips, because model terms forbid redistributing clips.

## Decision

1. **The base motion is captured.** `motion-driver-humanoid/captured` holds a library of human motion solved into the performer's own channels: trunk, neck and head turns, each arm's nine angles, and the pelvis's offset over the feet. `BodyCapturedBase` plays it under every layer. Standing, it plays one standing take after another, cross-faded. Walking, it plays captured strides at the gait's stride phase. This reverses the 2026-11-30 rejection for the base layer only. Gestures, emotions, cues, reactions, acts, the rest and the doze are still generated.
2. **The app ships one library, solved from 100STYLE.** The library is a derivative of [100STYLE](https://www.ianxmason.com/100style/) (Ian Mason, Sebastian Starke, Taku Komura, 2022), which the authors license under CC BY 4.0. That licence permits redistribution of derivatives with credit, so the model-terms reason for rule 7 does not apply to it. The library file names the dataset, the licence, the authors and the URL. The dataset itself is not committed. Rule 7 now reads: the app ships no clips made for a model, and no capture data whose licence forbids redistribution.
3. **The library is independent of the rig.** A clip stores angles in the performer's channel convention and the pelvis in half ankle spacings and leg lengths. `lab:motion3d captured build` solves the capture's joints into those channels by inverting the performer's forward kinematics; a test checks the inverse against the forward kinematics on random poses. Every clip is also played mirrored.
4. **The gait keeps the feet, the root and the pelvis.** The gait planner still plans steps, turns, starts, stops and sidesteps. Its root, feet, pelvis, support and events are unchanged: they were compared tick by tick with the planner before this change on every planner test scenario and were equal. The planner no longer writes the arms, the trunk or the head. Its frame gained `stride`, the phase the captured strides play at, and `style`.
5. **Walk styles still apply.** `armSwing`, `torsoTwist`, `pelvisTwist` and `pelvisList` scale the captured stride about its mean. `lean`, `fold`, `head`, `elbowCarry`, `armOut`, `wristCarry` and `handCurl` add to it as offsets. The stride, foot and pelvis keys act in the planner as before.
6. **Layers override the base.** The performer adds the base after the arm followers, by one minus each channel's stack activation, so a layer that poses a channel fades the capture out of it. A support that a layer or a turn plans also takes the pelvis's sideways offset from the captured stand.
7. **A rig keeps its own arm clearance.** Where a rig's rest abduction is wider than the capture's hang, the capture's arm movement is added around the rig's rest. An arm's swing behind its rest eases into the room the rig has behind the hip, as the walk's back swing did. The [body model](2026-11-25-body-model.md)'s clearance of sleeves and skirts is unchanged.
8. **The stand's own generators are removed.** The weight-shift scheduler, the drift sway, the idle head wander, the arm idle noise, the redrawn rest hang and the re-settle at a shift are deleted. Posture carries only a support that a layer or a turn planned, with the contrapposto of the trunk and the arms under it. Natural's posture amplitude and shift rate and the emotion's tempo and amplitude now size the captured stand: its movement about the stand it holds, its playback rate, and the chance that the next stand is on the other foot.
9. **The `shift.dwellS` diagnostic is removed.** `MMDMotionDiagnostics.performance.shift` keeps `target`, the planned support. Nothing schedules a dwell any more.

## The library

- Twelve standing takes at 15 Hz, 9.5 to 24.9 s each: the standing part of the `Neutral` take and of eleven foot-style takes, where the actor stands ordinarily before the styled walk. Their mean pelvis offsets run from 0.29 half ankle spacings toward the right foot to 0.20 toward the left. A style that poses the arms, the trunk or the head while standing is left out.
- Eight straight strides of the `Neutral` forward walk, 48 samples each, 1.35 s at 0.96 leg lengths a second. Each is made periodic, so any stride follows any other; the next stride fades in over the second half of the one playing. A mirrored stride starts half a stride on, which takes the right heel to strike at the stride's middle. In the eight strides it strikes at 0.50 to 0.52 of seven and at 0.56 of one, so a mirrored stride's arms lead its feet by up to 0.02 strides (27 ms) on seven and 0.06 (78 ms) on one. The strides are not warped to the middle.
- A straight elbow does not show how the upper arm is twisted. The solver gives the upper arm 0.35 of the hand's roll below 15 degrees of elbow bend and reads the twist from the forearm above 35. A narrower band moved the roll between the upper arm and the forearm by 8 degrees in 28 ms within a stride.

## Measurements

Every reading compares the commit before this change with this change, on one rig (Chisa) at seed 1 unless a row names another. No reading here is a verdict on how she looks; the owner's eye is.

`lab:motion3d realism`, which ranks a run against held-out human takes of its class. `amount` and `manner` are her distance from people as a multiple of a held-out human take's distance, so 1.0 is as close as another person. The last two columns are the share of 10 s windows farther from people than 95 % of human windows.

| Run | `amount` | `manner` | `amount` windows past P95 | `manner` windows past P95 |
| --- | --- | --- | --- | --- |
| Idle, 90 s | 1.00 to 0.96 | 3.69 to 2.23 | 0 % to 0 % | 35 % to 0 % |
| Walk, 60 s | 0.54 to 0.60 | 3.76 to 2.05 | 0 % to 0 % | 96 % to 32 % |
| Speak, 90 s | 3.51 to 4.68 | 1.77 to 1.96 | 14 % to 74 % | 9 % to 0 % |

In the walk, the trunk's swing frequency moved from 2.6 standard deviations below people's to 0.7 below, the correlation of the two arms from 0.53 (swinging together) to -0.13, and the mean elbow bend from 0.41 rad to 0.14 rad. A review fix that changed only which strides the seed draws moved the walk's `manner` reading from 2.57 to 2.05, so a difference of that size between two runs means nothing. The speak run's `amount` reading got worse. That run speaks for 24 of its 90 seconds and is read against human talk, so most of its windows are her silent stand, which now moves as a standing person does and less than a talking one. The reading was not investigated further.

The gait planner's output was compared tick by tick with the planner before the change, on every planner test scenario, with the default variability and with none: mode, feet, root, events, support, weight, phase, look-ahead, walk form and the three pelvis offsets were equal.

`qa:motion3d clearance`, the share of frames in which an arm passes through the body or clothing, on four rigs for 40 s each:

| Rig | Idle | Speak | Walk |
| --- | --- | --- | --- |
| Chisa | 4.9 % to 11.0 % | 19.8 % to 10.2 % | 12.3 % to 13.7 % |
| Ellen | 0.0 % to 0.0 % | 0.2 % to 0.3 % | 0.0 % to 0.0 % |
| Vivian | 0.0 % to 0.0 % | 0.0 % to 0.0 % | 0.0 % to 1.8 % |
| Bronya | 0.0 % to 0.0 % | 0.0 % to 0.0 % | 0.0 % to 0.0 % |

No rig lost a clear arm pose, and no rig's upper arm rests more than 1.3 degrees further out. Chisa's idle fails the sweep's rule that no rig is newly pierced in 5 % of idle frames. Both readings come from the `peer` act, where she leans and her forearm crosses the jacket at the elbow: for 2.0 s before this change and for 4.1 s after it. Playing the stand without any one captured arm joint left the reading between 9 % and 11 %, and without the captured arms it was 5.8 %, so the cause is the act's lean against a moving arm and not one captured angle. It is not fixed here.

## Consequences

- The walk's arms, trunk and head are a person's. A change to them is a change to the library build or to the style sizing, not to a recipe constant.
- The library adds 328 KB of JSON to the MMD scene's lazy chunk.
- Tests of one layer build a performer without a library and start from the rest pose. A host passes `defaultCapturedLibrary()`; `MMDBody` does so unless `captured` is `null`.
- The body motion gate's bands and `walk-form`'s arm requirements were fitted to the recipes. Their readings moved with this change and are reported, not tuned to.

## Not met

- **The stand is still close to symmetric.** The actor stands upright in every standing take. The takes differ in the weight's side by a third of a half ankle spacing, in the head's carriage and in the shoulder line. On a rig whose feet bind together that is about a centimetre of pelvis travel. A stand on one leg with a dropped hip needs capture data that has it, or a stance with the feet apart, and neither exists here yet.
- **The arms stay as wide as the rig's clearance.** On rigs with wide sleeves the hands hang 12 to 22 degrees out.
- **Chisa's forearm crosses her jacket for longer in the `peer` act.** The arm clearance sweep's idle rule fails on that rig, as the measurements say.
- **Starts, stops and turns blend.** The stand and the stride cross-fade by the gait's weight over 0.3 s. The capture's own start and stop transitions are not used.
- **The feet's swing is still the planner's.** The captured legs are not played.
- **One actor, one walk.** Mood and energy reach the walk through the style keys only. 100STYLE's other styles, such as `Proud`, `Depressed` and `Elated`, are not in the library.
- **Talking.** Co-speech gestures are unchanged. The `speak` scenario speaks for 24 of its 90 seconds, so `lab:motion3d realism` reads mostly silence on it. The 2026-11-30 finding that her talking hands sit low and move without the elbow came from those silent windows and should not be cited.

## Follow-ups

1. Standing takes with weight shifts, from a capture made for it or a dataset that has them, and a stance with the feet apart.
2. Mood walks and stands from the other 100STYLE styles, blended by the mood that now drives the style keys.
3. Captured start, stop and turn transitions.
4. `lab:motion3d realism` reads talking windows only.
5. A base for talking: captured or learned co-speech motion under the gesture layers.
