# 3D character roadmap

This page tracks the milestones of the 3D (MMD, later VRM) character work. The ADRs record what each landed milestone decided; this page records order and status.

## Sources

The original roadmap lived in an out-of-repository design draft. That draft was not available when this page was written (2026-11-04, on a Mac, where the draft's Windows path does not exist). This page was therefore rebuilt from the sources in the repository:

- [3D character motion for MMD models](../adr/2026-10-30-3d-character-motion.md) (M0 and M1)
- [Full-screen desktop stage and locomotion](../adr/2026-10-31-fullscreen-stage-and-locomotion.md) (M2)
- [Clip actions for MMD models](../adr/2026-11-03-mmd-clip-actions.md) (M3)
- [Whole-body performer](../adr/2026-11-11-whole-body-performer.md) and [body motion quality gate](../adr/2026-11-11-body-motion-quality-gate.md) (whole-body performance, below)
- [Generated motion](../adr/2026-12-05-generated-motion.md), which supersedes the [captured motion base](../adr/2026-12-04-captured-motion-base.md), and the [generated motion spec](https://github.com/lschneiderny/airi/issues/174) (body motion from 2026-12-05, below)
- The motion plans and their drafts: `.omo/plans/mmd-natural-full-body.md`, `.omo/plans/fullscreen-stage-locomotion.md`, `.omo/plans/mmd-actions-library.md`, and `.omo/drafts/mmd-actions-library.md` (the decision list D1 to D10)

The draft's three 3D-only tiers are not recorded in any of these sources, so they are not reproduced here. The owner should reconcile this page with the draft and add the tiers.

## Where the 3D work lives

The 3D work is on `main`. It landed from `luke/feat/fullscreen-stage` on 2026-11-06 in six slices (PRs #13 to #17 and this page's update), under the trunk-and-flag structure in [Lazy 3D renderers](../adr/2026-11-04-lazy-3d-renderers.md):

- The MMD and VRM scenes load only when such a model is selected. `pnpm check:bundle` fails if three, three-mmd, three-vrm, Tres, or the motion library reach the Live2D startup chunks, and the `airi/lazy-3d-renderers` lint rule rejects static imports of the 3D renderers outside their lazy entries.
- The Desktop stage setting is off by default and gates only the desktop stage host: the transparent full-screen window, click-through, dragging, locomotion, home persistence, and floating-chat anchoring. MMD clips, curation, and the body work in the classic window whenever an MMD model is selected.
- `AIRI_STAGE_HOST=desktop` overrides the setting in development builds only.

## Milestones

| Milestone | Scope | Status | Record |
| --- | --- | --- | --- |
| M0 and M1 | Parity with the Live2D Natural character, then full-body life before walking: Natural extracted into `packages/motion-driver-natural`, the humanoid package, the MMD frame pipeline with a clean pose, the morph runtime, planted feet, weight shift, whole-body look-at, touch, and sit and sleep stances from imported clips. | Landed | [3D character motion ADR](../adr/2026-10-30-3d-character-motion.md) |
| M2 | Locomotion. The owner first chose window-follow as the movement host; the plan replaced it with a full-screen desktop stage: a stage world and camera contract, a procedural gait, a home, walking to the chat, chasing the cursor, roaming, the relaxed arm rest pose, clip bone masks, and the body tools `come_here`, `go_home` and `look_at`. | Landed; the desktop stage host is behind the Desktop stage setting | [Full-screen stage and locomotion ADR](../adr/2026-10-31-fullscreen-stage-and-locomotion.md) |
| M3 | The action and gesture library: derived clip kinds and layers, per-model curation with an "AI may use" switch, layered gestures, full-body actions and dances that the director performs, the ACT `action` field, the `perform_action` tool, two stage gates and model-eval scoring. | Implemented on `main` (MMD); accepted only after the owner's QA | [Clip actions ADR](../adr/2026-11-03-mmd-clip-actions.md) |
| M4 | Windows as terrain: a window-rect sensor, standing on and perching on windows (perching is decided by the director only), drag dangle, and pointing limited to the cursor, the chat and the foreground window. | Not built; waits for character mind slice CM6 ([roadmap](character-mind-roadmap.md#feature-and-tuning-work)). The env-gated Windows sensor spike is on `main` and was measured on 2026-11-04 (4 Hz worker polling: about 0.75 ms per sample, under 0.5% of one core, main thread unaffected); `apps/stage-tamagotchi/src/main/services/electron/window-rects-spike.md` records the results, and its gates are in the clip actions ADR. | [Clip actions ADR](../adr/2026-11-03-mmd-clip-actions.md), "The window-rect sensor spike" |
| Props | Objects she holds or uses. | Split out of M4; planned after M4. | Decision D7 in `.omo/drafts/mmd-actions-library.md` |
| M5 | The VRM adapter, consuming the renderer-neutral motion-driver packages and the stage-world contract without MMD assumptions. | Waits for character mind slice CM7, which defines performers and declared capabilities ([roadmap](character-mind-roadmap.md#feature-and-tuning-work)) | [3D character motion ADR](../adr/2026-10-30-3d-character-motion.md), Follow-ups |

## Decisions that shape the order

These decisions were taken on 2026-11-02 for M3 and recorded in `.omo/drafts/mmd-actions-library.md`:

- D1: M3 first, with the M4 window-rect spike in parallel in the same plan. M4 planning waits for both.
- D2: The space model is the ground line now, with a terrain layer added later. Nothing in M2 changes for it.
- D3: The model gets two channels: an ACT field for short masked gestures inline with speech, and the `perform_action` tool for full-body actions and dances, gated by the director. Only exposed clips reach the prompt.
- D4: Dances play at native rate. Beat matching is a follow-up.
- D5 to D7: Perching is decided by the director only, pointing is limited to the cursor, the chat and the foreground window, and props are split out until after M4.

## Idle agency (2026-11-12)

CM6a's D16 ruling of 2026-11-21 adds one corrective stroll after a cursor chase brakes beside a resting pointer. The body director issues it once she is idle, inside the attend window, beyond `STEP_ONTO_CURSOR_MIN_LEGS` (0.15 legs). The owner's follow-up ruling of 2026-11-21 makes that goal request `step: 'sidestep'`: within `SIDESTEP_MAX_LEGS` (0.6 legs, a tuning value) at departure, the gait keeps her yaw and takes leading/trailing step pairs onto the pointer. Farther goals still walk. The [character mind roadmap](character-mind-roadmap.md) tracks the press acceptance.

Outside the milestone order, the [idle agency ADR](../adr/2026-11-12-idle-agency.md) added self-directed behaviour to every Natural renderer: idle activities and sleep in `motion-driver-natural`, and for MMD unasked clips ("Idle may use"), visits toward the cursor, and lingering after a walk. On Live2D she can use the rig's own expressions unasked: pastimes such as a game, and what she sleeps with. The M4 window-rect sensor would replace the cursor as the target of a visit. The work is on `luke/feat/idle-agency` and is not visually reviewed.

Since PR 32, Natural's idle draw is the only idle scheduler. It also starts the Live2D pastimes, the MMD unasked clips, and the roam-mode wander, which had their own timers before. Each kept its old rate. The idle agency ADR records what replaced each timer.

## Whole-body performance (2026-11-11 to 2026-11-14)

Outside the milestone order, PR 32 (`luke/feat/natural-mmd-motion`) replaced the MMD body's separate rest pose and weight shift with the [whole-body performer](../adr/2026-11-11-whole-body-performer.md) in `motion-driver-humanoid/performance`. One layer stack poses the body for speech gestures, emotions, cues, reactions, idle acts, and the clip-free rest and doze. The walk drives the arms from the trunk's twist, each arm with its own drifting lag, and varies each stride by a sourced amount. Since the [natural walk refit](../adr/2026-11-23-natural-walk-refit.md) a walk turns while it steps off and while it brakes, and its arm swing reaches the arm followers through their inverse.

The idle acts include a two-hand clasp, a heel raise on a toe-down foot pitch, an arm-swing finger flick, and a hair tuck sized from ANSUR II. A capability gate keeps Natural from drawing an act that a rig cannot perform. On the 32 library rigs, measured over six seeds on 2026-11-25 against the body model's volumes and the author's head and neck bodies, every pair of arms reaches the clasp, one hand over the other, except Bronya's and that of Chisa in her swimsuit, and 27 rigs reach the hair tuck: all but both Lucilla forms, Sigrika and two Remielle variants. The [body model ADR](../adr/2026-11-25-body-model.md) has the comparison with the author's bodies alone.

Headless QA runs the real MMD adapter in Node: `pnpm qa:motion3d` makes seeded runs and run diffs, and `pnpm lab:motion3d` holds the [motion scores](glossary.md#motion-score) of the [body motion quality gate ADR](../adr/2026-11-11-body-motion-quality-gate.md), topic reports, clips, a run matrix, and sealed fault injection. Status: feature-complete; motion feel is not tuned yet. The decisions taken during the work are recorded in the amendments of the idle agency and whole-body performer ADRs.

### Not met yet

Scores prove direction, size relative to the recipe, release, and detectability above the rig's idle noise. They do not prove naturalness, which only [motion review](glossary.md#motion-review) judges. The looks recorded below as an agent's or an independent reviewer's review of the posed grey mesh (no face, hair or cloth physics) checked intent; none is a motion review, and "the owner has not reviewed" means no motion review has judged it. Some measures are printed but left out of verdicts and are left to motion review instead: pause sway, the lean cue, release and onset of emotions, head-only emotions, and lasting state after an idle act (the idle report's `pair` line).

| Area | State |
| --- | --- |
| Rendered chat turn | Not met. Posture after a cue during speech misses one clause of its bar. Arm pops fall on missed frame intervals; a report change that read them as 0 was rejected, because it could not see real velocity steps at missed frames, so whether they are real is open. The app misses about 18 % of frames in a talk capture; the physics runtime is suspected, not confirmed, and replacing it is a dependency choice that has not been made. |
| Idle life | Tuning. Since the second stand-life pass (2026-11-25), a weight shift tilts the shoulders against the hips and crosses the arms with the legs, the free side's elbow bending after her weight arrives; the shoulder roll circles one shoulder and carries the upper arm; a re-plant lands at another width and toe-out that the front view shows; and the arm swing carries on through the elbow and wrist. The owner has not reviewed them in the rendered app. The distinct-acts count has not been re-measured against its bar of 6 kinds in ten minutes. In the tuck, the sweep starts while the hand still arrives at the touch key: its joints are within 3 degrees of the key, and its fingertip passes within 0.01 arm lengths of it 0.08 s into the sweep. On the Chisa test rig, holding the sweep until the joints settled changed no frame. The hair touch now reaches through a via pose in front of the chest and goes home the same way, which cuts the wrist's swing out to the side beyond the touch from 0.3 to 0.4 arm lengths to 0.15 to 0.24. Since the third stand-life pass (2026-11-26) it plays wherever it is asked on the eight reference rigs, cued and scheduled, with no corrector work and no pops in `idle-acts` and `idle-drive`, seed 1: its keys are solved from the rest clavicles, so live shoulders no longer refuse a cued touch, and against the head rolled toward the hand as the act rolls it, which removed Aemeath's upper-arm step. The hand rises thumb edge first, straight along the forearm, and on both Chisas and Aemeath the palm stays turned away from the viewer on the way in and out. Open: on Ellen the open palm still shows beside the head through the hold and the sweep, like a wave, because her rig has no keys that hide it; on the way up and home the forearm swings forward to horizontal in front of the chest, so the return is not direct; and the touch still holds the elbow out at shoulder height, like a salute, since the act's 0.7 s reach and the act layer's easing limit leave no room for a stronger elbow lead. Idle variety follows the [idle variance plan](../../../.omo/plans/mmd-idle-variance.md): its first act, the hand inspect (4e act 5, curled or flat nails), plays when cued (`idle-self-touch`), with the eyes on the hand while her own idle glance holds the gaze. The eight scripted kinds (side bend, neck stretch, shake out, look up, outfit look, shoulder look, fly follow and head shake) play from phase tables that Natural times and the performer poses, and play when cued (`idle-scripted`). Six self-touch acts follow the same tables (eye rub, cheek scratch, lip tap, thigh drum, nape scratch, head rub): the hand goes to a key at the eye, the cheek, the lips, the side of the thigh, the nape or the back of the head, solved on the rig's body, and the fingers or the wrist play there; they play when cued (`idle-self-touch`), and a capability gate (`selfTouch`) keeps them off a rig without finger bones or without the key. Since slice S2c all of them are drawn on their own at odds below the 4e acts', each raised by the drive its catalogue names, and the heel rock bounces on the heels as its second variant. Since S3 the hand also reaches behind the head (the nape and the back of the head), going home through a via that lifts it off the head first. Since S4a three hands-together acts (hand rub, hand wring, thumb twiddle) bring both hands to the clasp and play there; they play when cued (`idle-hands`), and a capability gate (`hands`) keeps them off a rig that cannot clasp, and the twiddle off one without every finger bone. S4b adds the clap, the push stretch (both at their own two-hand keys, under `hands`) and the wrist glance (`wristGlance`), cued in `idle-hands` version 2; the upper-arm rub and the cross-chest stretch wait on the upper-arm twist range. S5a adds held postures, starting with the clasp held 20 to 120 s (`clasp-hold`): settling in, walking or the user leaving ends one with a single `ended` report, a posture ordered with the settle is refused, and `idle-postures` cues each ending; S5b adds the contrapposto (`contrapposto`), her weight held on one leg with the hip cocked further over it; S5c adds hands on hips (`hands-on-hips`), both hands or one at a key on the front of the hip, elbows out, under `hands`; S5d adds hands behind the back (`hands-behind`), both hands low on her back, in and out through the elbows swung back, under `hands`. S6 lets a card's idle habits (`habits`) favour catalogue families and up to two signature acts, which the card editor sets. Since 2026-12-11 how she stands on her legs is fitted to capture of standing people (`STAND_FIT`, `pnpm lab:motion3d stand`): she parks on one leg and shifts about four times a minute, the pelvis goes 0.81 of the way to the ankle, the free hip drops 9 degrees for each half ankle spacing, the lower trunk follows the hips and the chest rolls back, and the lower trunk leans slowly fore and aft. On Chisa and Ellen, 600 s, 9 of the 12 capture lines pass where none did; the parked share (0.957 against 0.902 to 0.950), the free hip's drop (7.2 degrees against 6.1 to 7.1) and the shoulder line (5.1 degrees against 2.2 to 4.5) are outside. A second pass on 2026-12-12 favours one foot, drifts the pelvis fore and aft and frees the hips' roll; see [The stand against standing people](#the-stand-against-standing-people-2026-12-12). The owner has not rated it. |
| Walk | Tuning. The [natural walk refit](../adr/2026-11-23-natural-walk-refit.md) of 2026-11-23 refitted the stride, the stance, the swing, the arm phase and the turns to motion capture of walking adults, and `walk-form` version 5 judged arm opposition, the knee at heel strike and turns made while stepping. Since 2026-12-05 the walk's head, pelvis travel, arms, legs, strides and palm are fitted to capture, and `walk-form` is at version 15: the sections from [Return to generated motion](#return-to-generated-motion-2026-12-05) on hold the current readings, and the numbers in this row are from before them. The desktop stage has replayed the rendered walk. The owner has not reviewed the result. The walk was run on 13 rigs; the ADR holds what held on all of them and the two foot shapes that still bob. On the 13 rigs, median knee flexion at heel strike is 16.7 to 18.8 degrees against a 20-degree target, and all 10 turns of the walk scenario are made while stepping (6 of 10 before the arrival turn started half a step ahead of the braking). Still open: the gate's shoulder and upper-arm mirror lines (0.98 to 0.997), its two dimension lines and its chest-neck line fail, since one signal still drives both arms and the trunk; `roll-every-step` (version 6, which finds steps along the path) still fails 1 or 2 steps a minute on 10 of 13 rigs. The failing steps are the arrival turn's steps, set down flat as designed once she has all but stopped (0.02 to 0.04 L/s, 30 to 50 degrees into the turn to face the viewer); along the path they stand 0.11 to 0.26 L from the other foot, so the report judges them as walking steps. Which stop holds one shifts with where the stop falls in the stride (a speed change of a few percent moved the count from 1 rig to 9); walking arms are held 14 to 22 degrees out on ten rigs against 12 to 15 in the reference, closer than the 19 to 37 of the 13-rig survey since the body proxies fit the rest hang ([walk upper body ADR](../adr/2026-11-24-walk-upper-body.md), whose amendment of 2026-11-25 nods the chest 2.5 degrees after the spine and the head 2.5 after the chest, and trails the elbow by 0.17 s), and the rest is each rig's own rest hang; on some rigs a braking step lifts the hips about 0.025 L in four frames as the trailing foot leaves the ground; the capture holds no standing start or stop, so those rest on judgment. The [walk reversal ADR](../adr/2026-11-24-walk-reversal.md) of 2026-11-24 makes a reversal one turn through the stop: she no longer stands facing the viewer between the two directions, and her head leaves first. Its amendment of 2026-11-25 turns over 2.8 steps at a steady rate, lands every walking foot within 55 degrees of the facings its stance sweeps and sets the outgoing step 0.2 L ahead of the brake foot, so no shoe swivels under her and the ankles no longer stack. The [walk start ADR](../adr/2026-11-24-walk-start-look.md) of the same day turns a start from standing over 2.0 steps with its gaze half a step ahead; its amendment of 2026-11-25 makes that turn about each stance hip in turn and turns a walking foot in the first 0.7 of its swing, so at the first foot's mid-swing her hips already stand 37 degrees round and the foot lands with them 48 degrees round. The [walk mood legs ADR](../adr/2026-11-24-walk-mood-legs.md) adds a push off the trailing foot, a loaded knee and a folded chest to the style, so a happy step springs, an angry one loads, a sad one folds and narrows. Its amendment of 2026-11-25 puts anger into a lifted, loaded plant and square shoulders instead of bent arms, lets fatigue load each step and rise out of it slowly with the head carried, and takes a wide swing from the shoulder, so the happy hand no longer rises to shoulder height; the tired walk still differs from neutral least. The refit's amendment of 2026-11-25 lets a startle check the stride: a clear surprise lands the next step 0.12 s late and about 7 % short, and the step after it keeps the walk's period. The [walk style ADR](../adr/2026-11-23-walk-style.md) of 2026-11-23 shapes the walk by her mood, energy and a character baseline through a `GaitStyle` whose neutral value is this walk; its gains await a visual review. The rig limits its step (a foot whose ball sits under the ankle walks with shorter steps, and slower when its top cadence cannot keep the step short) and eases the arm's back swing into the room behind the hip. A card stores her walking baseline in its profile (`gait`), set in the card editor from six presets or seven sliders, with a walk preview on the desktop stage. The [walk urgency ADR](../adr/2026-11-23-walk-urgency.md) replaces the two paces with an urgency per goal reason, so a wander ambles, a chat approach eases and a chase hurries with a slight forward lean. `lab:motion3d report walk-style` measures a walk's style beside the human range (`.omo/plans/walk-style.md`). Tension, fatigue and arousal lean her trunk forward: on three rigs angry and anxious walks lean 7.5 to 8.5 degrees and tired walks 7 degrees more than the neutral walk, against 11 to 14 in acted walks, because the lean bends the spine and not the pelvis. Knee swing peaks at 55 to 68 degrees against 61 to 79 in acted walks (normal 71): in mid-swing her hip rides 0.03 L higher than a walking adult's, since her stance leg is straighter, so the same foot lift bends the knee less. |
| Speech gestures | Tuning. The [speech gesture phrases ADR](../adr/2026-11-24-speech-gesture-phrases.md) of 2026-11-24 plays speech in phrases: each phrase takes its own place, theme and hands, a pause lowers the hands, the trunk, head, shoulders and weight take part, a beat's fingers close and open, and energy and mood set how large and how often she gestures. The owner has not reviewed the result. `lab:motion3d report gesture-timing` judges only the `speak` scenario, whose utterances carry no pauses; the `speak-phrases` scenario carries pauses and is reviewed by eye. The 2026-11-25 amendment raises the hands only for an onset they stroke and strokes it once they arrive. A hand with nothing more to stress lets go while speech goes on, including one hand of two. Consecutive beats of a hand take different paths, the ready hand is half open, and the palm-up offer reaches toward the listener. A stroke that waits for its rise lands outside the 200 ms window that `gesture-timing` counts as a hit. A hand that a new phrase brings in from rest leans and rises on the next stress, so it no longer rises with nothing left to stroke; that phrase's first stroke lands outside the hit window. A weak onset leans the hands, and a phrase whose hand cannot reach its ready key goes to the other hand. A unit at its stroke cap no longer opens another phrase, the second hand of a two-hand phrase of beats beats with the lead, and a raised hand lets go after 1.1 s at its ready key. The 2026-11-26 amendment makes a ready hand sink toward its hang from the moment it arrives, instead of standing at ready height and then dropping: a stroke that catches the sink leaves from where the hand is, and a hand that lets go after its 1.1 s wait goes on home from the sink with its speed, so the last accent runs into one fall. A hand carried on into a new phrase takes its new place only along a path that keeps a settled key's headroom. Still open: after a sentence's last accent the working forearm still recovers to a bent pose at the waist before it sinks, shorter than the wait it replaced; an independent review of the grey mesh on 2026-11-26 holds speech for it, and found one stretch on a bare-armed rig where the sink leaves the next accent flatter than the hold did. Phrases are seeded, so one seed plays the same sequence of forms and hands on every rig. A beat's hold still curls the fingers down for 0.1 to 0.25 s before the half-open ready hand. On `speak` seeds 1 to 3 on four test rigs, several `lab:motion3d report gesture-timing` lines that passed before the phrase work now fail. With the sink, `trunk-locking` fails on all four rigs (margin 0.29 to 0.38 against 0.52; 0.74 to 0.83 before) and `trunk-seed-locking` on 10 of the 12 runs, because the report starts a stroke's span at the previous local speed minimum, and a sinking hand has none between its recovery and the next stroke. For the same reason `arm-ldlj` fails on seed 2 of three rigs, where neither arm can be scored. Since the phrase work, `preparation-order` fails on 6 of the 12 runs, and `forms` and `pops` on seed 2 of one rig. Whether the report should read a sink differently is the owner's ruling, and it is open. |
| Rest and doze | Tuning. Since the second stand-life pass (2026-11-25), the rest rounds her shoulders forward, rolls her arms in with the elbows straighter and tips her head toward the stance leg; the doze yields slowly through the chest and the support knee; and she wakes onto the leg she rested on. On Chisa at seed 1 her hips sink 0.0094 leg lengths in the doze, against a bar of 0.006, and her head sits 7.2 degrees forward in the rest, against 1.5. Other rigs and seeds have not been re-measured; before the first pass the doze sank 0.0021 to 0.0051 leg lengths, and on one seed her head turned too far. On Ellen at seed 1 the doze's vertical periodicity line now passes instead of reading `no-motion`. Gate version 6 measures a window she sleeps through against half of each activity floor (the owner's ruling, 2026-11-15: the doze gets its own floors), so the doze no longer fails the chest-neck and forearm chains as `no-motion`; over four seeds on Ellen its gated bones read 0.55 to 15 times the awake floors. Still open on `sleepy-no-clip`: awake windows fail on some seeds, with the hips and lower legs under their floors (`coverage.core`, seed 1) and the left forearm 4 to 15 % under its floor while she rests before the sleep or after waking (seeds 3 and 4). |
| Hands | Calibrated per rig since 2026-11-25 ([plan](../../../.omo/plans/arm-hand-motion.md)): curl axes, bind bends, spread, thumb opposition, twist bones, an extended rest wrist, and hand style in the walk. Reviewed on the grey mesh of ten rigs by reviewers who did not write it; not reviewed in the rendered app. Open items are in the plan's section 6. Since the [hand life plan](../../../.omo/plans/hand-life.md) (2026-12-01) each rest hand holds one of four rest kinds fitted from the ZeroEGGS glove capture, re-settles among them, articulates while she speaks, fidgets when idle, and keeps a small tremor; `lab:motion3d fingers` reads a run's fingers against the takes. On `idle-drive` across four rigs the idle hand moved into the Still takes' bands for moves per minute and close to them for stillness and speed. Talking hands barely moved toward the Neutral bands: the gesture layer poses the hand most of the time, and its shapes hold still. Not reviewed in the rendered app. |
| Emotions and touch | Tuning. The [emotion silhouettes ADR](../adr/2026-11-24-emotion-silhouettes.md) of 2026-11-24 gives each emotion its own pose, so that with the face hidden no two share one, and reads touch `x` from the viewer's side. Its 2026-11-25 amendment makes an emotion during a walk an accent the stride absorbs, ties love's lift to the line while she speaks, sharpens the shrug, the surprise and happy, takes sad's head down with the chest, folds the far forearm of love and think across the belly, and has a body poke curl round the spot and look at it while a held pet inclines the head into the hand. A second 2026-11-25 amendment lowers love's chest hand to clear the body model's trunk and lets a surprise during a walk check the stride through the gait. A third, of 2026-11-26, settles love's chest hand into the body while she speaks, lower on the chest with the elbow down by the ribs, and turns her chest toward the speaking hand with each of its strokes; on four rigs the elbow comes 0.05 to 0.09 leg lengths in and as much down, with no collision or corrector fallback on eight. An agent reviewed the peaks, the walking and speaking stills and the touch stills on several rigs; the owner has not. Still open: on a rig whose trunk volumes stand out in front of the upper chest (Chisa, Ellen, Vivian), love's settled hand still stands a few centimetres off the upper chest in profile, because the forearm rising from the lowered elbow crosses the trunk and the solve holds the hand out until the forearm clears with the settling headroom; sad, sleepy and curious can still read as one small forward fold at their strong peaks on Chisa swimsuit; on a rig whose sleeves carry wide physics bodies the arms are held out, so happy and angry differ there by the hands and the trunk more than by the arms; on rigs whose skirts and sleeves hide the arms (Ellen, Vivian) the low-arm emotions (angry, sad, sleepy, curious) were confused with each other in a blind naming of the strong peaks, and think with flustered on Ellen; the hair touch reaches the head through a path that looks like a wave; on chisa the emotion table finds 4 to 6 onset episodes per run, short of the 8 its onset readings need, so those readings stay skipped. |
| Known bugs | Seed 5's arm pops did not recur on the clip and speak scenarios of Chisa and Ellen. While the free heel turns a standing foot about its ball, the foot stage's IK residual moves the measured contact point: `skateContact` reads up to 1.5e-4 model units on Elysia and 1e-5 on Ellen against about 1e-6 standing flat. On Elysia at seed 1 its peak moves between scenarios with the stance: after the second stand-life pass it rose from 5.9e-5 to 1.1e-4 in `gaze-shift` and from 1.1e-4 to 1.4e-4 in `sleepy-no-clip`, inside the 1.5e-4 that `idle-acts` already read. |
| Motion scores | `lab:motion3d gate` is at version 10 and informs; it does not gate landing. Before generated motion's fits it exited 0 on `gaze-shift` and `speak` only, refused `emotions` by design, failed one head-smoothness line on idle and one stroke line on the clip scenario. Each fit's section below records the gate lines it moved; no run of every scenario against version 10 is recorded here. Whether the emotion-table and pooled ownership reports may stand in, and whether the accepted head-smoothness gap extends to idle, are the owner's rulings and are still open. There is no rendered-app acceptance run. |

## Natural pep (2026-11-24)

Outside the milestone order, the [Natural pep ADR](../adr/2026-11-24-natural-pep.md) gives each card a `pep` value from 0 to 1. Pep adds an input-driven upper-body sway and livelier eyes to Natural on Live2D and MMD; on MMD the trunk takes a third of the sway's roll and the legs stay planted. Pep 0 is the Natural of before, and `qa:motion3d diff` prints `IDENTICAL` on all 12 scenarios. `pnpm lab:natural` measures the motion against reference bands. Open: the visual review listed in the plan (`.omo/plans/natural-pep.md`, section 6), a livelier groove, and whether any card starts above 0.

## Attention-led head motion (2026-11-25)

Outside the milestone order, the [attention-led head motion ADR](../adr/2026-11-25-attention-led-head-motion.md) makes pep turn Natural's posture shifts into attention shifts on Live2D and MMD: the eyes go first to a wide, held fixation, the head follows to where they look, and it stays while her attention does. It is complete from pep 0.25; pep 0 is the Natural of before, and `qa:motion3d diff` prints `IDENTICAL` on all 12 scenarios. `pnpm qa:live2d-rig --idle` measures how a Live2D rig's picture moves. Open: the visual review, the constants, and whether it becomes the default or gets a card value of its own.

## Body model (2026-11-25)

Outside the milestone order, the [body model ADR](../adr/2026-11-25-body-model.md) replaced the author's rigid bodies as the description of her body from the hips to the shoulders and on the thighs. `motion-driver-humanoid` builds a renderer-neutral body model from the mesh and its skin weights: hard volumes, garments, limb radii and each arm's rest clearance. The MMD arm guard reads its volumes, and each arm's rest clearance is a trait of the rig that the performer rests at. On the 32 library rigs, 11 of the 14 that rested an arm inside a coat or skirt on `main` no longer do. Aria's two forms and Nicole stay pierced, and gesture paths still cross garments. The head and the neck keep the author's bodies, so the face-touch gestures reach what they reach on `main`. The resting arm carriage is not visually reviewed.

Later readers of the model wait for their milestones: the VRM adapter (M5) fills the same `BodyMeshSource`, and props and terrain contact (M4) read the hard volumes as her surface. A head fitted to the mesh, with a skull, a jaw and a face, is a reader of its own: one sphere on the head lost the hair tuck on 8 rigs. The [body model plan](../../../.omo/plans/body-model.md) lists them.

## Motion against human data (2026-11-30)

Outside the milestone order, the [motion against human data ADR](../adr/2026-11-30-motion-against-human-data.md) reads MMD runs and human clips as the same body channels. `lab:motion3d realism` ranks a run against held-out human takes of its class and names the features that differ; it reports and never gates. `lab:motion3d gesture-model` trains a co-speech gesture generator on ZeroEGGS and stays in the lab. `lab:motion3d vmd` exports a run for review in MMD tools. Open: the first generator reads farther from human talk than the performer, through frame noise and drift, so a generator that predicts poses rather than per-frame changes is next. The performer's `speak` hands sit low and move without the elbow, and its idle stillness differs from people's.

## Return to generated motion (2026-12-05)

Outside the milestone order, the [generated motion ADR](../adr/2026-12-05-generated-motion.md) ends the captured motion base. From 2026-12-04 to 2026-12-05 the performer played human takes solved from 100STYLE under every layer, and a development build could play relaxed stands solved from ZeroEGGS; the two ADRs that record this are superseded. The owner rejected playback of recorded takes at runtime: the app ships no recorded take and plays none, and capture data fits, trains, diagnoses and is the reference in review.

The stand's generators (the weight-shift scheduler, the drift sway, the idle head wander and the arm idle noise) and the gait's writers of the arms, the trunk and the head are back as they were at `42763200d`, so "Idle life" and "Walk" above describe running code. On Chisa, `qa:motion3d diff` of the `idle`, `speak` and `walk` scenarios against that commit prints `IDENTICAL` for every block. `lab:motion3d captured build` still solves capture into the performer's channels, now to a file that `--out` names, for fits. The captured walk and stand survive as [reference recordings](glossary.md#reference-recording) in the QA store, on six rigs.

Next, by the [generated motion spec](https://github.com/lschneiderny/airi/issues/174): each scene is fixed [worst first](glossary.md#worst-first), the walk, then the stand, then the talk. The walk's list starts with its head, which the next section measures. The stand and the talk start on the motion review site. A hand-tuned constant stays until its generator tops a list, and then comes from a committed fit. Done is the owner rating the three scenes acceptable in the running app.

## The generated walk's head, measured (2026-12-05)

Outside the milestone order, and the first step of the [generated motion spec](https://github.com/lschneiderny/airi/issues/174): `walk-form` version 7 reads how the head moves with each step and judges it against the 14 everyday 100STYLE walks (`head-at-step-rate`, [lab-tools README](../../../packages/lab-tools/README.md#the-walks-head)).

The generated walk at the commit before the captured base fails the line on Chisa and on Ellen. Each capture range below is the P5 to P95 of the 14 walks unless it says otherwise. The head pitches 5.49 and 5.30 degrees with each step where the capture walks pitch 0.38 to 0.95, and it travels 0.0270 and 0.0253 leg lengths fore and aft against the pelvis where they travel 0.0073 to 0.0198. Its rise is inside the band. The cause is the gait's nod on every step, in two parts. The trunk's nod tips the upper chest 3.46 degrees where the capture walks tip it 0.92 to 2.06. The head's own nod then adds to it: the head counter-nod reads -0.52 and -0.51, so in step with the trunk the head pitches a further half of the trunk's pitch in the trunk's direction, where the head in each of the 14 capture walks pitches against the trunk (0.22 to 1.24 of the trunk's pitch over all 14; P5 to P95 0.46 to 1.20). Runs on Chisa with the nods switched off bear this out: without the head's nod the pitch reads 3.38 degrees, without the trunk's two nods 2.46, and without all three 0.09. That last run also shows that the head's counter-turn against the torso's twist does not cause the bob, because the counter-turn still reads 0.91 in it. The counter-turn is stronger than a walking person's, though: the head turns against 0.92 of the upper trunk's yaw where the capture walks turn against -0.39 to 0.69 of it and none of the 14 against more than 0.86, so its facing in the world moves 0.97 degrees a stride where theirs moves 2.44 to 13.15. The shares and the yaws are printed and not judged. [Issue 177](https://github.com/lschneiderny/airi/issues/177) holds the readings, and [issue 181](https://github.com/lschneiderny/airi/issues/181) is the fix.

## The walk's pitch with each step, fitted (2026-12-06)

The first fix of the walk's [worst first](glossary.md#worst-first) list, [issue 181](https://github.com/lschneiderny/airi/issues/181): the gait's three nods, each judged on stills, are replaced by a fit to the 14 everyday 100STYLE walks ([lab-tools README](../../../packages/lab-tools/README.md#the-walks-pitch-with-each-step)). The three links of the trunk and the neck each pitch with the step by the styles' median size at the mean direction of their lags, and the head's own link takes what leaves the head pitching in the world as the styles' median, 0.49 degrees. `fixtures/motion3d/walk-pitch-v1.json` in lab-tools holds the fit with its spread, and a test holds the gait's constants equal to it.

`walk-form`'s `head-at-step-rate` line passes on Chisa and on Ellen, where it failed before:

| Rig | Head pitch, deg: before, after | Head rise: before, after | Head fore-aft, L: before, after |
| --- | --- | --- | --- |
| Chisa | 5.49, 0.52 | 0.928, 0.990 | 0.0270, 0.0073 |
| Ellen | 5.30, 0.53 | 0.884, 0.992 | 0.0253, 0.0075 |
| Capture, P5 to P95 | 0.38 to 0.95 | 0.872 to 1.092 | 0.0073 to 0.0198 |

The fore-aft travel is at the low edge of its band. The head now pitches against the trunk: the head counter-nod reads 0.65 and 0.64 where it read -0.52 and -0.51, and the capture walks read 0.46 to 1.20. The head's pitch no longer grows with the style's bounce, because the fit holds one size for every style.

The arms hang from the trunk, so they follow the change. The forearm now swings 16.7 ms behind the upper arm on both rigs, where the left swung 33.3 ms behind and the right 50.0, and `walk-form`'s `wrist-lags` line, whose bar is 33 ms, fails. The gait's elbow lag is a constant tuned by hand with the old nods. It stays until the forearm tops the walk's list and is then fitted to capture ([issue 198](https://github.com/lschneiderny/airi/issues/198)).

## The walk's pelvis travel, fitted (2026-12-11)

The second fix of the walk's [worst first](glossary.md#worst-first) list, [issue 204](https://github.com/lschneiderny/airi/issues/204): the head and the chest rode the hips forward and back with each step. `lab:motion3d walk-travel` reads each part's travel about the body's average progress ([lab-tools README](../../../packages/lab-tools/README.md#the-walks-travel-with-each-step)).

The cause was the pelvis's own travel, a ripple of the forward speed set by hand: 0.2 of the walking speed, furthest forward 0.49 step after the heel strike. The trunk's pitch, fitted to capture for [issue 181](https://github.com/lschneiderny/airi/issues/181), leans the trunk back while a walking person's pelvis runs ahead, which is 0.37 step after the strike in the 14 everyday 100STYLE walks. The generated pelvis ran ahead 0.12 step later, and by 0.2 of the walking speed where the joint that carries a person's trunk does by 0.14, so the fitted pitch no longer took its travel up. The pelvis now travels by the styles' median share of the walking speed at the mean direction of their lags (`WALK_TRAVEL_FIT`). `fixtures/motion3d/walk-travel-v1.json` in lab-tools holds the fit with its spread, and a test holds the gait's constants equal to it.

Travel with each step about the body's average progress, in leg lengths, with when it is furthest forward in steps after the heel strike. The walks are the `walk` scenario, seed 1, 60 s, headless, read with their turns left in:

| Walk | Hips | Top of the trunk | Head |
| --- | --- | --- | --- |
| Chisa, before | 0.0206 at 0.49 | 0.0181 | 0.0172 |
| Chisa, after | 0.0148 at 0.38 | 0.0096 | 0.0075 |
| Ellen, before | 0.0193 at 0.49 | 0.0163 | 0.0155 |
| Ellen, after | 0.0135 at 0.38 | 0.0082 | 0.0065 |
| Reference walk on Chisa | 0.0206 at 0.49 | 0.0052 | 0.0031 |
| Capture, P5 to P95 | 0.0080 to 0.0186 at 0.29 to 0.44, at the trunk's base | 0.0013 to 0.0135 | 0.0025 to 0.0129 |

The top of the trunk and the head are inside the capture walks' range and above their medians (0.0069 and 0.0040): how far the fitted pitch carries the head depends on the rig's trunk length.

`walk-form` version 8 judges this travel over the steady stretches (`travel-at-step-rate`). The walk before the fix fails it on both rigs, with the top of the trunk at 0.0181 and 0.0163 leg lengths and the head at 0.0171 and 0.0155, and the fixed walk passes it, at 0.0098 and 0.0082 and at 0.0077 and 0.0065. `head-at-step-rate` passes before and after: it reads the head against the trunk, so it does not see a trunk that rides the hips. Since version 8 it reads the head's fore-aft travel against the base of the trunk, where the capture walks travel 0.0066 to 0.0161 leg lengths and the fixed walk 0.0073 and 0.0071.

The legs hang from the pelvis, so they follow the change. The knee is 20.2 degrees bent at heel strike on Chisa and 20.5 on Ellen, where it was 18.3 on both, and `walk-form`'s `knee-at-strike` line, whose bar is 20, fails. Ellen's step, which the leg's reach limits, is 0.589 leg lengths where it was 0.606, at 1.45 steps a second where it was 1.40. The leg plan was built by hand around the old ripple. It stays until the knee tops the walk's list and is then fitted to capture ([issue 207](https://github.com/lschneiderny/airi/issues/207)).

## The walk's arm swing, fitted (2026-12-11)

The third fix of the walk's [worst first](glossary.md#worst-first) list, [issue 202](https://github.com/lschneiderny/airi/issues/202): beside a reference walk the generated arms moved too much. `lab:motion3d walk-arms` reads each arm against the chest, in the world, and as the wrist's path ([lab-tools README](../../../packages/lab-tools/README.md#the-walks-arms)).

The arm's own sizes were the cause: 35 degrees at the upper arm, 34 at the elbow and 6 at the clavicle, set from other clips and by eye. The 14 everyday 100STYLE walks swing the upper arm 11.4 degrees at the median, and the generated swing was above 13 of the 14. The trunk added about 2 degrees of the upper arm's swing in the world. The gait now swings the arms by the styles' medians, with the elbow behind the upper arm by the mean direction of their lags (`WALK_ARM_FIT`), which takes in [issue 198](https://github.com/lschneiderny/airi/issues/198). The upper arm swings as far forward as back, because the styles do not agree on which half is the larger. `fixtures/motion3d/walk-arms-v1.json` in lab-tools holds the fit with its spread, and a test holds the gait's constants equal to it.

The mean of the two arms, each the range of the arm's mean stride. The walks are the `walk` scenario, seed 1, 60 s, headless, read with their turns left in:

| Walk | Upper arm, deg | Elbow, deg | Clavicle, deg | Forearm in the world, deg | Hand fore-aft from the shoulder, arm lengths | Hand in space, L |
| --- | --- | --- | --- | --- | --- | --- |
| Chisa, before | 31.7 | 32.3 | 5.29 | 63.2 | 0.713 | 0.411 |
| Chisa, after | 11.6 | 13.3 | 1.82 | 26.5 | 0.320 | 0.195 |
| Ellen, before | 30.7 | 31.1 | 5.04 | 61.4 | 0.669 | 0.385 |
| Ellen, after | 11.4 | 12.8 | 1.71 | 26.2 | 0.301 | 0.181 |
| Reference walk on Chisa | 14.0 | 8.1 | 2.06 | 20.1 | 0.268 | 0.152 |
| Capture, median | 11.4 | 13.1 | 1.82 | 30.2 | 0.355 | 0.255 |
| Capture, P25 to P75 | 7.1 to 19.4 | 5.2 to 51.2 | 1.28 to 3.44 | 10.1 to 62.0 | 0.194 to 0.548 | 0.151 to 0.357 |
| Capture, P5 to P95 | 2.7 to 43.4 | 2.9 to 87.9 | 0.67 to 4.94 | 4.1 to 120.2 | 0.039 to 0.908 | 0.044 to 0.595 |

The elbow's bend trails the upper arm by 0.033 and 0.030 of a stride on Chisa and 0.034 and 0.033 on Ellen, against the fit's 0.035; it trailed by 0.028 and 0.025 with the 40 ms set by hand.

`walk-form` version 9 judges the swing over the steady stretches (`arm-swing`): the upper arm, the elbow, the clavicle and the wrist's two travels, each inside the middle half of the capture walks. P5 to P95 would not do, because the walk before the fix reads inside it on four of the five. The walk before the fix fails the line on both rigs, above the middle half on every reading but the elbow, and the fixed walk passes it. Version 9 also takes the bar of `wrist-lags` from capture. The forearm's swing in the world trails the upper arm's by 12.5 ms at the capture walks' median (P5 to P95 -86.9 to 47.5), read as the line reads it, and 11 of the 14 fail the old bar of 33 ms on each side. The fixed walk reads 0.0 and 16.7 ms on Chisa and 16.7 and 16.7 on Ellen, and passes.

Outside the capture walks and not fixed here:

- Every stride's swing is nearly the same size. The upper arm's size changes by 0.05 of itself from one stride to the next on Chisa, and the capture walks' P5 is 0.16. The capture walks hold their turns and too few straight strides to fit a variation from ([issue 230](https://github.com/lschneiderny/airi/issues/230)).
- The elbow stays straight through the whole back half of the swing: 0.65 of its range lies above its mean, and the capture walks' P5 to P95 is 0.53 to 0.64 ([issue 231](https://github.com/lschneiderny/airi/issues/231)).
- The arms move slower than a person's. The fit sets how far they swing, and the fitted upper arm moves at 18.2 degrees a second and the clavicle at 2.86, against a middle half of the capture walks of 19.7 to 46.1 and 5.13 to 9.33; before the fit they read 49.5 and 8.24. The generated walk steps 1.40 times a second against a capture median of 1.57, and a capture walk's upper arm moves 1.43 times as fast as a smooth swing of its own size and cadence, where the generated one is that smooth swing. `lab:motion3d gate`, which informs, now counts the clavicles as still: its two shoulder-to-upper-arm chain lines passed and fail as `no-motion` on both rigs, and `coverage.arms` and `coverage.core` fail on Ellen ([issue 232](https://github.com/lschneiderny/airi/issues/232)).
- The arm hangs further out than most capture walks', 20 and 25 degrees from the chest's side against a median of 9.1 (P5 to P95 4.5 to 24.8), and the wrist travels 0.22 arm lengths sideways against a median of 0.09 (P95 0.37). The rig's own hang and its clearance from the body set these, and the reference walk on the same rigs reads the same hang.

## The walk's legs, fitted (2026-12-11)

[Issue 207](https://github.com/lschneiderny/airi/issues/207): with the pelvis's travel fitted, `walk-form`'s `knee-at-strike` line failed at 20.2 and 20.5 degrees against a bar of 20. `lab:motion3d walk-legs` reads each leg from the places of its four joints, the same way on a capture walk and on a headless run ([lab-tools README](../../../packages/lab-tools/README.md#the-walks-legs)).

The bar was not read like for like. It took the knee at the gait's own recorded strike, which a capture walk does not record, and the lab reads a strike a few frames earlier, where the foot's reach peaks. Read there, the 14 everyday 100STYLE walks bend the knee 2.7 to 15.2 degrees (P5 to P95, median 6.6), and the generated walk read 16.8 and 16.9: outside, above 13 of the 14. `walk-form` version 10 reads the knee there against that range.

Two things in the legs were outside capture and are fitted (`WALK_LEG_FIT`, held equal to `fixtures/motion3d/walk-legs-v1.json` by a test):

- **The knee at the strike.** The bob planned the leading leg to reach 0.990 of its length, by hand. Capture's median is 0.998. A rig's leg IK misses its target past 0.993, so the gait plans the fit as far as the rig holds it, 0.992, one thousandth inside the limit.
- **The swinging foot.** It hung toe-down until 45 % of its swing, so it came level late and the base of its toes passed at or under its standing height. It is now most toe-down where the capture walks' median puts it, 0.702 of a stride after its own strike, and turns toe-up from there.

The mean of the two legs, on the `walk` scenario, seed 1, 60 s, headless, read with the turns left in:

| | Knee at the strike, deg | Leg's reach at the strike | Foot most toe-down at, of the stride | Foot level again at | Toe's clearance, L | Ankle's range, deg |
| --- | --- | --- | --- | --- | --- | --- |
| Chisa before | 16.8 | 0.9893 | 0.775 | 0.929 | -0.013 | 31.0 |
| Chisa after | 14.5 | 0.9920 | 0.700 | 0.884 | 0.033 | 19.5 |
| Ellen before | 16.9 | 0.9891 | 0.750 | 0.927 | -0.000 | 29.3 |
| Ellen after | 14.9 | 0.9916 | 0.700 | 0.881 | 0.040 | 17.4 |
| Capture, median | 6.6 | 0.9982 | 0.702 | 0.899 | 0.025 | 24.3 |
| Capture, P5 to P95 | 2.7 to 15.2 | 0.9910 to 0.9997 | 0.671 to 0.732 | 0.854 to 0.915 | 0.010 to 0.051 | 13.6 to 28.9 |

`walk-form` version 10 passes on both rigs, where version 9 failed on the knee. Its new `swing-foot` line judges when the foot comes level and the toe's clearance; the walk before the fit fails it on both rigs.

The feet's largest miss of their targets rose with the straighter leg, from 0.0077 to 0.0135 model units on Chisa and from 0.0021 to 0.0038 on Ellen, and Ellen's largest contact skate from 0.0164 to 0.0183, against bars of 0.05. A planted ankle moves 0.0000 leg lengths before and after.

The longest step a rig may take follows the planned reach, so Ellen, whose reach limits her step, steps 0.599 leg lengths where she stepped 0.589, at 1.42 steps a second where she took 1.45. Chisa's step is not limited and keeps its length and rate. The trunk's, the head's, the pelvis's and the arms' fits are untouched, and their lines read as before on both rigs.

Outside the capture walks and not fixed here:

- The knee at the strike is inside the capture walks' range at its top, because of the rig's reach limit ([issue 236](https://github.com/lschneiderny/airi/issues/236)).
- The knee bends again before the other foot strikes: 23.2 and 23.3 degrees against 7.5 to 18.5 ([issue 234](https://github.com/lschneiderny/airi/issues/234)).
- The foot is on the floor when its reach peaks, where a person's is still 0.016 to 0.042 leg lengths up ([issue 235](https://github.com/lschneiderny/airi/issues/235)).
- The step is narrower than capture's: 0.467 and 0.477 spacings of the leg joints against 0.477 to 0.900 ([issue 237](https://github.com/lschneiderny/airi/issues/237)).
- The strides are more alike than capture's, which is not read like for like yet ([issue 238](https://github.com/lschneiderny/airi/issues/238)).

## The walk's arm swing, its form fitted (2026-12-11)

Issues [231](https://github.com/lschneiderny/airi/issues/231) and [232](https://github.com/lschneiderny/airi/issues/232): with its sizes fitted, the arm still swung like a pendulum with a straight elbow, and it moved slower than a person's. `lab:motion3d walk-arms` now reads the form of each joint's mean stride as well as its size ([lab-tools README](../../../packages/lab-tools/README.md#the-walks-arms)), and three things in the form were outside the 14 everyday 100STYLE walks. Each is fitted (`WALK_ARM_FIT`, held equal to `fixtures/motion3d/walk-arms-v2.json` by a test):

- **The elbow's bend.** The elbow bent through the front half of the swing and was held straight through the back half. A capture walk's elbow bends by a sinusoid once a stride and one twice a stride, and the styles agree on no further one. The second is fitted as two parts over the first's size, each the styles' median: 0.245 that peaks with the first, and 0.072 that peaks an eighth of a stride before it, so the elbow goes on straightening through the back swing. The whole form scales with the swing, so a stroll's smaller swing keeps it.
- **The clavicle's rise.** The clavicle turned forward and back and did not rise. Capture's rises 1.846 degrees with the forward swing.
- **The chest's nod.** The chest pitches forward with each step, and the arm rode it, so in the world the upper arm bobbed twice a stride. A capture walk's upper arm takes out 0.835 of that pitch.

The mean of the two arms, on the `walk` scenario, seed 1, 60 s, headless, read with the turns left in:

| | Elbow's share of its range above its mean | Elbow's second sinusoid, part in step | Part an eighth of a stride late | Shoulder up, deg | Share of the chest's pitch taken out |
| --- | --- | --- | --- | --- | --- |
| Chisa before | 0.651 | 0.498 | 0.014 | 0.09 | -0.301 |
| Chisa after | 0.618 | 0.271 | -0.068 | 1.54 | 0.570 |
| Ellen before | 0.650 | 0.486 | 0.035 | 0.07 | -0.327 |
| Ellen after | 0.620 | 0.268 | -0.056 | 1.49 | 0.529 |
| Capture, median | 0.585 | 0.245 | -0.072 | 1.85 | 0.835 |
| Capture, P5 to P95 | 0.534 to 0.638 | -0.245 to 0.594 | -1.107 to 0.050 | 0.49 to 4.32 | -0.014 to 1.819 |

The share of the pitch reads under the fit because the reading takes all of the upper arm's motion twice a stride, and the swing has some of its own that runs with the nod. The shoulder's rise reads under the fit because the clavicle's joint limit takes part of it ([issue 252](https://github.com/lschneiderny/airi/issues/252)). Neither was raised by hand.

The second sinusoid was first fitted as the styles' median size at the mean of their lags, 0.347 at 0.02 of a stride early. The styles' second sinusoids peak at different times, so that is a larger one than they share: the walk built on it read 0.636 and 0.639, at the top of capture's range. The two parts' medians are the values nearest the styles' own.

`walk-form` version 11 adds the line `arm-shape`: the elbow's share of its range above its mean and the share of the chest's pitch the upper arm takes out, each inside the capture walks' P5 to P95 over the steady stretches. Its `arm-swing` line also judges the shoulder's rise against the middle half. The walk before the fit fails both lines on both rigs and the fitted walk passes the whole report. The other lines keep their values but two that read the arm: `wrist-lags` reads 33.3 ms on both rigs where it read 8.3 and 16.7 (capture -86.9 to 47.5), and `arm-opposition` reads -0.770 and -0.772 on Chisa where it read -0.787 on both sides, and -0.741 and -0.752 on Ellen where it read -0.758 and -0.769.

The speed did not reach capture, and the size was left as fitted. The upper arm against the chest moves at 18.9 degrees a second on Chisa and 18.6 on Ellen where it moved at 18.2 and 18.0, against a middle half of 19.7 to 46.1. In the world it is slower than before, 21.0 and 21.2 where it moved at 23.2 and 23.5 (22.4 to 47.6), and so is the hand in space, 0.291 and 0.277 leg lengths a second where it moved at 0.318 and 0.302 (0.335 to 0.703): the arm no longer rides the chest's nod, which was motion a person does not make. What is left of the gap is not in the form of the mean stride. The generated walk steps 1.40 times a second against a capture median of 1.57, and it has almost none of the motion that does not repeat from stride to stride, 0.11 of a smooth swing's speed at the upper arm against a capture median of 0.93 ([issue 230](https://github.com/lschneiderny/airi/issues/230)). Of what this change may touch, only a larger swing would close it, and issue 202 fitted the size.

The hips, the trunk, the head, the legs and the feet are bit-identical before and after on both rigs, and so are the `idle` and `speak` scenarios. The fingers move by under 0.09 degrees, because they follow the forearm.

`lab:motion3d gate`, which informs, counts the clavicles as moving again: its two shoulder-to-upper-arm chain lines and, on Ellen, `coverage.arms` and `coverage.core` pass. The bar that read them as still holds the clavicle's turn about its own length, which a rig does not make ([issue 250](https://github.com/lschneiderny/airi/issues/250)); it was left as it is, because the rise fitted from capture puts the clavicles above it.

Worse, or outside the capture walks and not fixed here:

- The forearm now follows the upper arm more closely than a person's. The gate's two upper-arm-to-forearm chain lines passed at 0.67 to 0.71 and fail at 0.95 to 0.97 against an edge of 0.811, and `bilateral.hand.peakCorr` passed and fails on both rigs. The elbow's mean stride is plainer than any capture walk's: 1.113 and 1.111 of a smooth swing's speed against 1.145 to 1.505, where the held half read 1.327 and 1.310 ([issue 251](https://github.com/lschneiderny/airi/issues/251)).
- The upper arm against the chest has more of its range ahead of its mean, 0.583 and 0.575 where it had 0.490 and 0.483, since it now swings against the nod. Capture's P5 to P95 is 0.408 to 0.622 and its median 0.507.
- The clavicle's turn forward is still one sinusoid, 1.001 of a smooth swing's speed against 1.057 to 1.569 (issue 251).

## The walk from stride to stride, fitted (2026-12-12)

Issues [230](https://github.com/lschneiderny/airi/issues/230), [238](https://github.com/lschneiderny/airi/issues/238) and [251](https://github.com/lschneiderny/airi/issues/251): every stride of the walk was nearly the same. `lab:motion3d walk-strides` now reads each stride of a foot and compares two consecutive strides when the path keeps its curve and its speed between them, which makes the capture walks, whose actor circles a small floor, readable like for like ([lab-tools README](../../../packages/lab-tools/README.md#the-walk-from-stride-to-stride)). Within a style, strides on its straighter half and on its more curved half differ alike, so the variation is the walker's and not the path's.

The gait's arm swing, elbow bend, clavicle turn, chest pitch and pelvis travel now draw a size and a timing at every heel strike, from the walk's seed, by spreads fitted to the 14 everyday 100STYLE walks (`WALK_STRIDE_FIT`, held equal to `fixtures/motion3d/walk-strides-v1.json` by a test). Each part's mean stride stays at its fitted size. The feet, the heel strikes and the leash are those of the walk without variation, and a run replays from its seed.

How much each part changes from one steady stride to the next, as a share of its size and in strides; the `walk` scenario, seed 1, 60 s, headless, on `main` at defb28ad1 and after:

| Part | Chisa before, after | Ellen before, after | Capture P5 to P95 (median) |
| --- | --- | --- | --- |
| Upper arm size | 0.053, 0.282 | 0.034, 0.269 | 0.092 to 0.554 (0.279) |
| Upper arm timing | 0.007, 0.054 | 0.010, 0.056 | 0.018 to 0.187 (0.040) |
| Elbow size | 0.037, 0.360 | 0.047, 0.359 | 0.066 to 0.567 (0.239) |
| Elbow timing | 0.006, 0.052 | 0.008, 0.054 | 0.015 to 0.166 (0.046) |
| Clavicle forward size | 0.093, 0.377 | 0.092, 0.394 | 0.149 to 0.646 (0.338) |
| Clavicle forward timing | 0.008, 0.115 | 0.011, 0.116 | 0.021 to 0.191 (0.097) |
| Chest pitch size | 0.028, 0.238 | 0.026, 0.235 | 0.105 to 0.433 (0.169) |
| Chest pitch timing | 0.003, 0.023 | 0.007, 0.025 | 0.008 to 0.061 (0.017) |
| Pelvis travel size | 0.047, 0.158 | 0.064, 0.161 | 0.107 to 0.231 (0.151) |
| Pelvis travel timing | 0.004, 0.013 | 0.003, 0.012 | 0.005 to 0.024 (0.013) |

`walk-form` version 12 judges these (`strides-differ`): the walk on `main` fails it on both rigs, and the walk after passes. On `main`, after PR 268 faded the stand's trunk and arm answer under the gait, version 11 still passed whole on both rigs; after this change version 12 passes whole on both. `lab:motion3d gate` read the arm's joints as one signal ([issue 251](https://github.com/lschneiderny/airi/issues/251)); its lines now pass on both rigs:

| Gate line | Chisa before, after | Ellen before, after | Band |
| --- | --- | --- | --- |
| `chain.leftUpperArm-leftLowerArm.zeroLagCorr` | 0.963, 0.614 | 0.949, 0.617 | at most 0.811 |
| `chain.rightUpperArm-rightLowerArm.zeroLagCorr` | 0.971, 0.585 | 0.971, 0.575 | at most 0.811 |
| `bilateral.hand.peakCorr` | 0.876, 0.496 | 0.883, 0.524 | at most 0.564 |
| `bilateral.shoulder.peakCorr` | not read, 0.425 | not read, 0.395 | at most 0.852 |
| `dim.upper` | 2.16, 3.47 | 2.16, 3.43 | at least 2.726 |
| `dim.core` | 2.58, 3.85 | 2.61, 3.85 | at least 3.940 |

The arm also moves faster: the upper arm's swing at 24.0 and 23.4 degrees a second where it moved at 18.9 and 18.6, and the clavicle's turn forward at 5.67 and 5.33 where it moved at 2.90 and 2.77, each now inside the capture walks' middle half.

The cadence was not refitted. The walk steps 1.40 and 1.42 times a second where the capture walks' median is 1.58, because it walks slower: its walk ratio, the step length over the cadence, is 0.460 and 0.422 L s, inside the capture walks' 0.227 to 0.509, and within a capture style a faster walk takes longer steps more than quicker ones. `walk-form`'s `pace` line judges the walk ratio and passes before and after. The gate no longer counts the clavicles as still: `chain.rightShoulder-rightUpperArm.zeroLagCorr` and `bilateral.shoulder.peakCorr`, not read for want of motion before, read 0.70 and 0.42 on Chisa. [Issue 232](https://github.com/lschneiderny/airi/issues/232) stays open with these readings.

What got worse or stayed outside:

- The elbow's mean stride over one steady stretch is a little larger than before, 15.1 and 14.6 degrees where it was 12.9 and 12.4: over 11 strides the strides' own sizes do not average out. Over six 15-minute walks every part's mean stride is within 2 % of the walk without variation.
- The stride's length varies less than capture's and its time carries into the next stride more ([issue 270](https://github.com/lschneiderny/airi/issues/270)); the head's tilt varies less ([issue 271](https://github.com/lschneiderny/airi/issues/271)), and `dim.core` is still under its band; parts that vary together in capture, the upper arm's and the clavicle's timing, the chest's and the pelvis's size, vary apart ([issue 272](https://github.com/lschneiderny/airi/issues/272)). The gate counts 50 to 60 head spikes a minute before and after ([issue 273](https://github.com/lschneiderny/airi/issues/273)).
- Each joint's mean stride is as plain as before (issue 251's `shape`).

## The walking palm's facing, fitted (2026-12-12)

[Issue 203](https://github.com/lschneiderny/airi/issues/203): the owner said of the walk beside the reference walk, "Both sides have unnatural hand/finger positions and movement." `lab:motion3d walk-hands` now reads each hand from joint places: the wrist's bend both ways, the palm's turn and facing, the hand's line against the forearm, and the fingers' bend and spread ([lab-tools README](../../../packages/lab-tools/README.md#the-walks-hands)).

Which readings have a source: the wrist and the palm have walking capture, 26 walks of six people (the 14 everyday 100STYLE walks and 12 LAFAN1 walks, through the Geno retargets). The fingers have only standing and talking capture (BEAT, ZeroEGGS); no walking source on hand records them, so how fingers move with each step has none.

What was outside capture: the walking palm faced about 6 degrees forward of the thigh on Chisa and Ellen, where every capture walk turns it backward (7.3 to 46.3 degrees, median 21.4). The reference walk's captured palm reads 28 to 35 degrees back, inside capture; its fingers are the generated walk's own, which is the part both sides share. The held finger shape lies inside standing and talking capture. The wrist's bend with each stride was under capture's (0.4 degrees against 0.7 to 23.2); at commit 3c4cf2d87, the walk the owner judged, the wrist flopped with a larger swing (its bend toward the thumb ranged 15 to 19 degrees), which the arm refits have since reduced.

The gait now turns the walking forearm in by the capture walks' median, 21.446 degrees (`WALK_HAND_FIT`, held equal to `fixtures/motion3d/walk-hands-v1.json` by a test), and rolls with the swing about it. The `walk` scenario, seed 1, 60 s, headless, on `main` at 5db5c62f6 and after:

| Reading, mean of the two hands | Chisa before, after | Ellen before, after | Capture P5 to P95 (median) |
| --- | --- | --- | --- |
| Palm facing backward, deg | -6.13, 13.29 | -5.75, 13.71 | 7.30 to 46.34 (21.45) |
| Wrist's bend toward the palm over a stride, deg | 0.45, 2.16 | 0.37, 2.16 | 0.69 to 23.19 (9.60) |
| Palm's turn over a stride, deg | 6.85, 5.41 | 5.92, 4.87 | 9.29 to 41.38 (18.92) |

The palm lands short of the fit's median because the rigs' rest palm reads 6 degrees forward of the thigh ([issue 283](https://github.com/lschneiderny/airi/issues/283)); the value was not adjusted to the rig. With the palm turned, part of the wrist's existing trail goes to its bend toward the palm, which brings that bend inside capture. `walk-form` version 13 judges the facing (`palm-facing`): the walk on `main` fails it on both rigs and the walk after passes; every other line passes before and after on both. Only the hands and fingers of the walk change: the hand up to 21.7 degrees, the fingers up to 1.1 through their drag. The `idle`, `speak` and `talk` scenarios are bit-identical on both rigs, so the stand's and the talk's hands do not change.

Still outside or without a source:

- The palm barely turns with each stride and moves at a sixth of capture's speed ([issue 282](https://github.com/lschneiderny/airi/issues/282)).
- The stand's hanging palm reads 9 to 11 degrees forward of the thigh (issue 283).
- The walking fingers hold still; no walking capture records fingers ([issue 284](https://github.com/lschneiderny/airi/issues/284)).

## The generated talk, measured and its head fitted (2026-12-11)

The talk's first step by the [generated motion spec](https://github.com/lschneiderny/airi/issues/174), [issue 219](https://github.com/lschneiderny/airi/issues/219). Talk is read on the new `talk` scenario of `qa:motion3d`, whose voice is like the lip-sync level of a recorded voice, against 67 capture takes of one person talking (ZeroEGGS, CC BY-NC-ND 4.0: derived statistics only). `lab:motion3d report talk-form` reads a talk run against the takes' P5 to P95 ([lab-tools README](../../../packages/lab-tools/README.md#talk-against-talking-people)).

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

## The talk against many speakers, its head refitted and its trunk fitted (2026-12-12)

The talk's second pass for [issue 219](https://github.com/lschneiderny/airi/issues/219). The first pass read the talk against one performer, and [issue 247](https://github.com/lschneiderny/airi/issues/247) asked where that person lies among people.

**Bands over many speakers.** 449 speech takes of 30 speakers of BEAT (Apache-2.0), 8.6 hours of talk, are read through the retarget the one performer's takes use: the same joints, each set from its own zero pose, 120 Hz averaged to the 60 Hz the reading takes. `fixtures/motion3d/talk-v2.json` holds both sets as derived statistics, and each band says whether it is over the speakers or over one performer; every band is now over the speakers ([lab-tools README](../../../packages/lab-tools/README.md#the-talking-body)). The one performer's median lies outside the middle nine tenths of the speakers' medians on 17 of 69 quantities. Their head is livelier than every one of the 30 speakers', in every band of every axis, so the head fitted in the first pass was too lively: it read outside the speakers' band on all six runs.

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

## The stride's pace and the palm's turn, fitted (2026-12-12)

[Issue 270](https://github.com/lschneiderny/airi/issues/270): read as capture walks are, her stride time carried 0.6 to 0.8 of each difference into the next stride, where capture's carries 0.12, and her stride length changed less than capture's. Her pace drifted slowly instead of differing a little from step to step. [Issue 282](https://github.com/lschneiderny/airi/issues/282): the walking palm turned about a quarter as far with each stride as capture walks' palms.

What capture can tell: its walks hold a few strides on one curve at one speed, enough to read how much consecutive strides differ (`change`) and how much of that carries one stride on (`carry`), not a drift over 4 or 16 strides. So the 1/f source with time constants of 1, 4 and 16 strides is gone, and each step draws its own time and length from the stride form by `WALK_PACE_FIT`, the change and carry the walk-strides fit already reads (time 0.023 and 0.117, length 0.033 and 0.169). Those carries are under what an eased draw reads by itself (0.2), so the steps draw independently. One walk of 2 minutes holds about 20 runs of three strides, too few to read a carry: simulated, fitted strides read -0.4 to 0.9 over one minute and the old drift 0.2 to 1.7. `walk-form` v14 reports the pace (`stride-pace`) without judging it, and `lab:motion3d walk-strides <run>...` pools runs.

The palm's turn is read from capture in two parts against the hand's swing forward: the forearm's roll, 2.20 degrees either way 0.174 stride after it, and what the upper arm adds, 6.10 degrees 0.487 stride after it ([lab-tools README](../../../packages/lab-tools/README.md#the-walks-hands)). The gait turns the forearm and the upper arm by these, times the swing, on the upper arm's own stride draw (`WALK_HAND_FIT`, fixture `walk-hands-v2.json`). `walk-form` v14 judges the palm's turn in each steady stretch (`palm-turns`, P5 to P95 3.65 to 17.11 degrees).

The `walk` scenario, 60 s, headless, `main` at f949710f4 and after:

| Reading | Chisa before, after | Ellen before, after | Capture |
| --- | --- | --- | --- |
| Stride time carry, six seeds pooled | +0.79, +0.08 | +0.69, +0.11 | +0.12 (+0.07 to +0.17) |
| Stride length carry, six seeds pooled | +0.68, +0.18 | +0.57, +0.06 | +0.17 (+0.08 to +0.27) |
| Stride time change, seed 1 | 0.015, 0.023 | 0.022, 0.033 | 0.014 to 0.045 |
| Stride length change, seed 1 | 0.023, 0.024 | 0.009, 0.016 | 0.026 to 0.058 |
| Palm's turn over a stride, seed 1, deg | 1.74, 9.67 | 1.79, 9.93 | 3.65 to 17.11 (7.54) |

Ellen's stride length stays under capture's: her leg's reach limits it ([issue 236](https://github.com/lschneiderny/airi/issues/236)), and the fit does not fight the limit. The palm's mean facing is unchanged (13.15 and 13.66 degrees). Five fault cases were sealed before `palm-turns` and `stride-pace` were scored, and all five read as labelled. `idle`, `idle-scripted`, `speak` and `talk` are bit-identical on both rigs.

What got worse:

- The pelvis travel's change from stride to stride rose, a mean over six seeds of 0.180 to 0.222 on Chisa and 0.168 to 0.218 on Ellen, above capture's P95 on three seeds of each, and its carry fell: capture's travel change already holds its walkers' speed changes ([issue 292](https://github.com/lschneiderny/airi/issues/292)).
- `roll-every-step` fails on seed 1 on both rigs, and on 11 of 12 runs of seeds 1 to 6 against 4 of 12 before: the closing step at the stop near 49 s lands while she turns to the viewer, and the reading along her path counts it as a full step ([issue 293](https://github.com/lschneiderny/airi/issues/293)). Ellen's seed 1 also fails `skate` at the reversal near 34 s (feetMaxError 0.177), where seeds 2 to 6 on `main` already read 0.151 to 0.182 ([issue 276](https://github.com/lschneiderny/airi/issues/276)).
- The palm turns about 1.3 times capture's median, the upper arm's part reading larger than its drive, and the gate's right upper arm to forearm correlation rises over its edge, 0.59 and 0.58 before and 0.85 after against 0.811; the left rises to 0.76 ([issue 294](https://github.com/lschneiderny/airi/issues/294)). The gate's `dim.core` now passes on both rigs.

## The third pass's regressions, read again (2026-12-12)

The third pass ([PR 295](https://github.com/lschneiderny/airi/pull/295)) left three readings off capture: a closing step judged as a full step ([issue 293](https://github.com/lschneiderny/airi/issues/293)), the upper arm and forearm moving in lockstep ([issue 294](https://github.com/lschneiderny/airi/issues/294)), and the pelvis travel's change counting the stride's pace twice ([issue 292](https://github.com/lschneiderny/airi/issues/292)).

- **The closing step.** `walk-form` v15 reads a step's reach along her facing and still finds the step along the path. In the capture walks this judges fewer flat steps at the same bar (100STYLE heel strikes 8.3 % against 10.8 %, LAFAN1 31.9 % against 41.6 %). Seven labelled cases were sealed before scoring, Chisa's arrival steps and four flattened steps including version 6's trailing toe-off; all seven read as labelled.
- **The lockstep.** The upper arm's twist, not the forearm's roll, carried it: with the twist at 0 the gate's line read 0.60, and with the roll at 0 it stayed at 0.85. Each turn now draws its own size and timing (`WALK_STRIDE_FIT.armTurn`, `forearmTurn`, fitted in `walk-strides-v2.json`).
- **The travel.** In the capture walks the stride's pace explains 0.494 of the travel's change; the travel's own change is 0.092 of 0.151. The gait now draws that.

The `walk` scenario, seeds 1 to 6, 60 s, headless, at f949710f4 (before PR 295), at `main` and after:

| Reading | Before 295 | `main` | After | Capture |
| --- | --- | --- | --- | --- |
| `roll-every-step` failing, of 12 (v15 reading) | 3 | 3 | 3 | |
| Chain upper arm to forearm, failing of 12 runs | 0 | 8 | 0 | edge 0.811 |
| Chain upper arm to forearm, range | 0.47 to 0.70 | 0.68 to 0.89 | 0.10 to 0.69 | |
| `bilateral.hand.peakCorr` failing, of 12 | 9 | 1 | 0 | edge 0.564 |
| Pelvis travel size change, range | 0.107 to 0.219 | 0.154 to 0.266 | 0.125 to 0.200 | 0.107 to 0.231 |
| `strides-differ` failing, of 12 | 1 | 6 | 0 | |
| Palm's turn, deg | 1.74 to 2.72 | 7.55 to 10.03 | 6.00 to 10.37 | 3.65 to 17.11 |

`walk-form` v15 now fails only on `skate` (Chisa seeds 2, 3 and 5, Ellen seeds 1, 2, 3 and 5, unchanged from `main`, [issue 276](https://github.com/lschneiderny/airi/issues/276)), on `arm-shape` on Chisa seed 2, on `arm-swing` on Ellen seed 3, both as on `main`, and on Ellen's `roll-every-step` on seeds 1 to 3. `idle`, `idle-scripted`, `speak` and `talk` are bit-identical on both rigs.

What got worse or is new to watch:

- The gate's `smooth.armL.spikeRate` fails on 2 of 12 runs. On `main` the arms moved too little for it to be scored ([issue 299](https://github.com/lschneiderny/airi/issues/299)).
- `coverage.fingers` fails again on Chisa seeds 3 and 4 and Ellen seed 4, as before PR 295. The fingers are [issue 284](https://github.com/lschneiderny/airi/issues/284).
- The palm still turns more than capture's median: the swing alone turns it 4.5 to 4.8 degrees on the rigs, and the twist is added on top ([issue 298](https://github.com/lschneiderny/airi/issues/298)). Its size stays inside capture's band and is left as it is.
- With no draw of its own, the travel's change net of the pace already reads 0.068 to 0.132; with the draw, it reads 0.148 pooled, inside capture's 0.061 to 0.198 and above its median.
- Ellen's arrival step lands near flat on seeds 1 to 3 ([issue 296](https://github.com/lschneiderny/airi/issues/296)), and one of her heel strikes lands toe-down in a turn on seed 2 ([issue 297](https://github.com/lschneiderny/airi/issues/297)). Both happened before PR 295 too.

## The stand against standing people (2026-12-12)

Two passes fitted how she stands on her legs to capture of standing people. `STAND_FIT` and the bounds beside it (`HIPS_ROLL_FREE`, `PELVIS_SIDE_FREE`, `DRIFT_SLOW_SHARE`) are held equal to `fixtures/motion3d/stand-v2.json` by a lab-tools test, and `pnpm lab:motion3d stand <run>` holds a run to the fixture's lines.

- First pass ([PR 268](https://github.com/lschneiderny/airi/pull/268), issue 218). She parks on one leg and shifts about four times a minute, where she had parked 58 % of the time and shifted 0.9 times a minute. The pelvis parks 0.81 of the way from the middle of the feet to the ankle, the lower trunk rolls with the hips and the chest rolls back, and the lower trunk leans slowly fore and aft. The "Idle life" row above has its readings.
- Second pass ([PR 306](https://github.com/lschneiderny/airi/pull/306)). It fixed the first pass's two regressions: the sideways path repeating in runs of two to three minutes, and the contrapposto act's hip drop cut by the hips' roll bound, which is now read from capture. She favours one foot, as people do: `home-share` reads 0.74 on Chisa and Ellen against people's 0.518 to 0.949, where it read 0.504. Her pelvis drifts fore and aft: `pelvis-fore-slow` reads 0.0149 and 0.0147 leg lengths against the speakers' 0.0037 to 0.0317, where it read 0.0022 and 0.0021.

What got worse or is new to watch: `shift-time` reads 0.633 s against the relaxed actor's 0.553 to 0.627, though over 40 seeds the scheduler's crossing spreads wider than that band before and after ([305](https://github.com/lschneiderny/airi/issues/305)). In long stays Chisa's hanging hand passes through her coat more often ([303](https://github.com/lschneiderny/airi/issues/303)). A new arm pop on `speak` seed 1 comes from the MMD arm write ([304](https://github.com/lschneiderny/airi/issues/304)).

## The walk's head when the gaze is re-aimed (2026-12-12)

[PR 290](https://github.com/lschneiderny/airi/pull/290): while walking, the head stopped dead mid-turn when a gaze shift was re-aimed at a walk goal, and started again. Through the head's latency after a gaze shift the head and neck now keep driving toward their last goal. The restart's spikes are gone, and peak head acceleration against the chest while walking fell from 45.3 to 29.1 rad/s² on Chisa and from 43.1 to 32.6 on Ellen. The gate's `smooth.head.spikeRate` line is still outside capture: the spikes left are the starts of ordinary gaze shifts, which count because the walking head hardly moves between shifts ([288](https://github.com/lschneiderny/airi/issues/288)).

## The motion review site (2026-12-06 to 2026-12-12)

The owner judges motion on the motion review site (`apps/motion-review`); its README describes each part. It replaced the older blind-pair viewer and its Blender render step, which [PR 277](https://github.com/lschneiderny/airi/pull/277) removed.

- Scenes: `pnpm lab:motion3d review scene` makes a scene from a headless run and its reference recording ([PR 196](https://github.com/lschneiderny/airi/pull/196)). The site plays the two side by side on the model, with its real look and live hair and cloth ([PR 199](https://github.com/lschneiderny/airi/pull/199)), and does not freeze the picture for physics after a jump ([PR 222](https://github.com/lschneiderny/airi/pull/222)).
- Hide a body part to judge the rest ([PR 205](https://github.com/lschneiderny/airi/pull/205)), and follow a body part up close: a hand, the head or the feet ([PR 287](https://github.com/lschneiderny/airi/pull/287)).
- Marks and ratings ([PR 206](https://github.com/lschneiderny/airi/pull/206)). `pnpm lab:motion3d review findings` turns a scene's marks into findings an agent can file as issues ([PR 220](https://github.com/lschneiderny/airi/pull/220)).
- Fix reviews ([PR 226](https://github.com/lschneiderny/airi/pull/226)). `pnpm lab:motion3d review fix` puts the recordings before and after a fix on two sides without names and asks whether the fault is gone; `pnpm lab:motion3d review answers` reads the answers back. The site names the sides only once the answer is stored, and since 2026-12-12 it serves each recording's header without its run's commit.
- Word examples ([PR 275](https://github.com/lschneiderny/airi/pull/275)). `pnpm lab:motion3d review examples` makes, for each mark word, a run broken on purpose beside the run without the fault.
- Replays ([issue 346](https://github.com/lschneiderny/airi/issues/346), 2026-12-13). `pnpm qa:motion3d capture` records a headless run's final skeleton on every frame, and `pnpm -F @proj-airi/motion-review replay` puts two captured runs of one body motion side by side, each with the hair and cloth its own build and settings produced. A seek shows what playing through shows. The [motion review README](../../../apps/motion-review/README.md#replaying-captured-runs) has the steps.
- Rig inspector ([issue 347](https://github.com/lschneiderny/airi/issues/347), 2026-12-14). A replay side can carry the secondary report of its run, and the replay overlays bones, colliders, samples, inferred contacts and measured crossings on the recorded pose, with each body's pairs, rest allowances and the rule behind a disabled arm pair. The [motion review README](../../../apps/motion-review/README.md#inspecting-the-rig-behind-a-crossing) has the steps.
- Gap trace ([issue 339](https://github.com/lschneiderny/airi/issues/339), 2026-12-16). `pnpm lab:motion3d secondary-gap` reruns a native secondary report's recipe, checks it reproduces the run, and traces each substep around a crossing the report judged to lie between samples: sample clearances at each stage, the solver's tested pairs, and the crossing against every body of the part and the sheet under it. No traced crossing was a coverage gap, so the runtime is unchanged. The [lab-tools README](../../../packages/lab-tools/README.md#secondary-gap-trace) has the steps.
- Between-substep sweep ([issue 340](https://github.com/lschneiderny/airi/issues/340), 2026-12-17). At `6649da833`, [the sweep](../../../packages/lab-tools/README.md#secondary-sweep) traced all 41 crossings flagged as `between-updates` in 21 of the 108 approved runs. Every window contained a contact at the instant the solver tested it. The trace found no skipped candidate that touched and no missed impact that explained these crossings. The runtime stayed unchanged.
  - The tool classified 39 windows as caught. At 12.45 s another body pushed a sample into the forearm before its test, which explains why the earlier measurement at the start of the collision pass missed it. In two more windows the search reached its evaluation cap on a separate sample. The tool reports both as inconclusive. A separate check of the two moving capsules found positive clearance along both straight paths.
  - Across 184,800 scored substeps the sweep found 932 body contacts between tests. The deepest reached 90% of a sample’s reach after a one-frame turn. It also found 375 cloth pairs that came closer than their required separation between tests. These are distance measurements. They include a pair at the onset of a garment crossing the torso at 25 s, which leaves the cause of that crossing open.

## The secondary motion baseline (2026-12-15)

[Issue 337](https://github.com/lschneiderny/airi/issues/337), a slice of the secondary motion spec ([331](https://github.com/lschneiderny/airi/issues/331)), measures hair and cloth on the seven rigs before any solver tuning. `pnpm qa:motion3d secondary-baseline run` runs every rig, scenario, seed and replay rate on the pinned runtime, and `judge` reads each case against quality limits and per-rig regression limits. The owner [approved version 1](https://github.com/lschneiderny/airi/pull/364#baseline-decision) on 2026-12-16 without exemptions. Each applicable case must pass both checks. The [qa-tools README](../../../packages/qa-tools/README.md) explains how to judge a candidate. The final textured review remains open under [issue 344](https://github.com/lschneiderny/airi/issues/344).

[Issue 343](https://github.com/lschneiderny/airi/issues/343) adds retiming of clip actions around trusted timing: `planRetime` in `@proj-airi/motion-driver-humanoid/retime` keeps protected cue times and whole contact intervals on their original times, and the scene sends the planned duration to the director and paces the layer on it. No app source supplies trusted timing yet. Imported clips carry no contact marks, and speech audio has no start shared with the motion, so every app request keeps its original timing, and retiming is not adopted by default. Only a development build's `playClip` timing fixture retimes a clip. On one rig, the generated #331 fixture clip slowed the peak trunk turn speed from about 188 to 144–157 degrees per second, with the protected poses within replay noise. Hair and cloth were judged only on the textured clips, not measured.

## The 30-second baseline before the motion library (2026-12-16)

[Issue 366](https://github.com/lschneiderny/airi/issues/366), the first slice of the [library spec](https://github.com/lschneiderny/airi/issues/365), records the current generated motion before the library changes it. All times are scored seconds after a 10 s warm-up; add 10 for the trace clock. The [qa-tools README](../../../packages/qa-tools/README.md) has the commands.

The scene is the `performance` scenario, version 1, seed 1, on the development MMD rig (`AIRI_QA_MMD_MODEL`, leg length 9.71 model units, with eyes and fingers and no upper chest). Distances are in leg lengths: the walk goes 6.8 leg lengths to her right (66.0 model units on this rig). The camera is `lab:motion3d clip --camera progress` with front and side views. The cue clock: a look 58° right at 2.25, curious at 2.52, the goal at 4.25, a seeded glance back of 46° at 8.38, the arrival turn that faces her to the viewer by 14.0 (the walk's own, root yaw from 91° to −1°), a questioning tilt at 15, three phrases from 17.4 to 27.95 with ten accents, a look at 20.15, and a nod at 28.3.

| Measure, seed 1 | `performance` (directed looks) | `performance-attention` (ordinary attention) |
| --- | --- | --- |
| Gait modes | starting 4.25, walking 5.73, stopping 12.23, idle 14.15 | the same |
| Heel strikes, largest landing error, largest contact skate | 13 from 5.22 to 13.68; 0.0098; 0.0253 | the same |
| The glance back during the walk | a 46.7° gaze shift at 8.38 | none: the gaze stays on the route (`gaze-shift:0.00`, goal kind `travel`) |
| Arm collisions, penetration | 0, 0 | 0, 0 |

Travel arbitration drops the ordinary glance. Only the runner's directed look turns her head during the walk, so the directed take cannot stand for the app.

The walk reversal in `walk` version 3, seed 2, on the same rig reproduces the earlier reading exactly. The goal behind her comes at 33.0 and she stops. The right heel strikes at 34.367 as she starts back. The right foot's error is 0.0581, 0.0744 and 0.0806 over the three frames to the strike, above the 0.05 stage limit. The contact-point skate is 0.0659 on the next frame and falls to 0.0228 by the left lift-off at 34.533, 0.264 model units in total. These are measurements of the fault, not expected values.

VRM has no headless runner and no walk. Its baseline is the Three.js window stage's bundled idle, recorded live for 30 s on the bundled AvatarSample A, which the app build downloads, and on one private import. On Linux, inside a QA display:

```bash
pnpm qa:display up --name vrm-idle
pnpm qa:display run --name vrm-idle -- pnpm qa:app run --model packages/stage-ui/src/assets/vrm/models/AvatarSample-A/AvatarSample_A.vrm --say hello --record 30 --out .temp/qa/vrm-idle
pnpm qa:display down --name vrm-idle
```

The first launch in a fresh checkout can fail while Vite optimizes the Three.js dependencies and reloads the page; run it again. Neither shows travel. The desktop stage walks a VRM since issue 373 (below); this baseline predates it. Recordings, renders and the private models stay local.

## Where generated motion stands (2026-12-12)

The runtime holds no recorded take. `scripts/dev-tools/recorded-motion.test.ts`, which `pnpm verify` runs, fails if the shipped app gains a lab dependency, a motion file or a long numeric table in a body-motion package. Since 2026-12-16 it also approves the curated motion library's files by their manifest (next section). Each fitted constant is held equal to its fixture by a lab-tools test, and `pnpm verify` runs that test when the fixture alone changes.

What is fitted, by scene:

- Walk: the head's pitch with each step ([PR 201](https://github.com/lschneiderny/airi/pull/201)), the pelvis travel ([PR 224](https://github.com/lschneiderny/airi/pull/224)), the arm swing and its form ([PR 233](https://github.com/lschneiderny/airi/pull/233), [PR 264](https://github.com/lschneiderny/airi/pull/264)), the legs ([PR 239](https://github.com/lschneiderny/airi/pull/239)), stride-to-stride variation ([PR 278](https://github.com/lschneiderny/airi/pull/278)), the palm's facing ([PR 286](https://github.com/lschneiderny/airi/pull/286)), the head's re-aimed turns ([PR 290](https://github.com/lschneiderny/airi/pull/290)), the stride's pace and the palm's turn ([PR 295](https://github.com/lschneiderny/airi/pull/295)), and that pass's regressions ([PR 301](https://github.com/lschneiderny/airi/pull/301)).
- Stand: two passes ([PR 268](https://github.com/lschneiderny/airi/pull/268), [PR 306](https://github.com/lschneiderny/airi/pull/306)).
- Talk: the head, measured and fitted ([PR 249](https://github.com/lschneiderny/airi/pull/249)), refitted with the trunk against many speakers ([PR 280](https://github.com/lschneiderny/airi/pull/280)), and the chest's split over the trunk's links fitted, with the oscillators' form shown to be what the speakers cannot tell apart and the motion held to Natural's speech state ([issue 308](https://github.com/lschneiderny/airi/issues/308)).

The reports are at `walk-form` version 15, `talk-form` version 2 and the stand fit's version 2, and the gate at version 10.

The run is not done. The owner has not rated the stand, the walk or the talk in the running app. The stand's and the talk's first scene reviews, issues [190](https://github.com/lschneiderny/airi/issues/190) and [191](https://github.com/lschneiderny/airi/issues/191), wait for the owner; issue 190 also holds the owner's call on the stand's stillness between shifts ([259](https://github.com/lschneiderny/airi/issues/259)).

Open follow-up issues on the tracker on 2026-12-12:

- Stand: 253, 254, 255, 257, 258, 259, 262, 283, 302, 303, 304, 305.
- Walk: 231, 232, 234, 235, 236, 237, 251, 252, 271, 272, 276, 284, 288, 296, 297, 298, 299.
- Talk: 240, 242, 243, 244, 248, 265, 266, 269, 274, 279.
- Site: none.
- Still open on the tracker though a merged pull request answered them: 202 (PR 233), 203 (PR 286), 204 (PR 224), 207 (PR 239), 219 (PRs 249 and 280), 230 (PR 264), 238 (PR 278), 273 (PR 290).

## Library-driven acting (2026-12-16)

The [whole-body acting spec](https://github.com/lschneiderny/airi/issues/365) replaces generated-only motion with a curated offline library: motion matching for travel and directed selection for acting, played by a shared performer on MMD and Three.js VRM. The [curated motion library ADR](../adr/2026-12-16-curated-motion-library.md) records the source rule. The generated motion stays as the comparison.

| Ticket | Scope | Status |
| --- | --- | --- |
| [366](https://github.com/lschneiderny/airi/issues/366) | The 30-second performance and current MMD and VRM baselines | Done ([PR 377](https://github.com/lschneiderny/airi/pull/377)) |
| [367](https://github.com/lschneiderny/airi/issues/367) | The approved offline starter library: policy, tracks, travel index, validation, loading and the guard | Built: `packages/motion-library` holds starts, three strides and stops on both feet, a directed wave with either hand, and the idle the VRM stage now plays in place of `idle_loop.vrma` |
| [368](https://github.com/lschneiderny/airi/issues/368) | Match a walk and direct a wave on MMD and Three.js VRM | Built as a controlled trial: `@proj-airi/motion-driver-humanoid/library` and `pnpm lab:motion3d trial` (below). No app host plays it yet. |
| [369](https://github.com/lschneiderny/airi/issues/369) | New humanoid imports: calibration, the VRM Natural and Animation modes, failure and recovery | Built (below) |
| [370](https://github.com/lschneiderny/airi/issues/370) | Weight through short walks, turns, reversals and stops | Built in the controlled trial: turns on the spot, short steps, pivot stops, stride changes and reversals at a heel strike (below). In the app it plays through issue 373. |
| [371](https://github.com/lschneiderny/airi/issues/371) | Everyday acting: rests, support changes, glances, waves, nods, a bow, touch reactions, ordinary travel attention, a per-model style | Built: in the trial on both formats, and as directed acts in the app on MMD Natural and VRM Natural (below) |
| [372](https://github.com/lschneiderny/airi/issues/372) | Speech timing: library beats on the stresses of her played speech, with one opening lead-in | Built: in the trial on both formats, and in the app on MMD Natural while the library holds her standing and on VRM Natural (below) |
| [373](https://github.com/lschneiderny/airi/issues/373) | Matched desktop walking on Three.js VRM and MMD | Built: both renderers walk on the desktop stage with library travel (below) |
| [374](https://github.com/lschneiderny/airi/issues/374) | Interruptions, Stop walking and ordinary attention while she walks, on MMD and Three.js VRM | Built (below) |
| [375](https://github.com/lschneiderny/airi/issues/375) to [376](https://github.com/lschneiderny/airi/issues/376) | Display hand-off, platform verification | 375 built. 376 checks run on KDE Wayland and macOS (below); open on the owner's verdict, the defects found and the checks not yet run |

Done is the spec's 30-second performance on both formats, unseen rigs included, and live desktop walking and interruptions on both renderers, rated by the owner.

### The first matched walk and wave (2026-12-17)

Issue 368 plays the library on both formats in a controlled scene, through `decideBody` and one shared performer. The performer and its rig solver are in `@proj-airi/motion-driver-humanoid/library`; the MMD pose stage and the VRM writer are thin adapters. `pnpm lab:motion3d trial` runs the scene on real models in Node, with MMD grants and Ammo physics and VRM constraints and spring bones, and draws the final bodies ([lab-tools README](../../../packages/lab-tools/README.md#library-trial)).

Default scene, seed 1: a walk goal 4.6 leg lengths ahead at 1 s and a wave toward a point on her right at 2.4 s. On the development MMD rig and AvatarSample A, and on an untuned MMD import and an untuned VRM 0.x import, the performer chose `walk-start-left`, six everyday strides on alternating feet and `walk-stop-right`, and `wave-right` at 2.4 s; she arrived 0.038 leg lengths short. All 118 frames in which the wave owned more than half the arm also walked with a foot planted. Planted pivots on the final ankles stayed within 1e-5 leg lengths of the solver's world anchors, the leg solve never fell short (it moved an anchored ankle up to 0.09 to 0.14 leg lengths from where the retargeted track put it), and a second run on freshly loaded models reproduced the choices and every bone transform. Changing the inputs changed the choices: the rest loop's phase at 3.2 s started on the right foot, a goal 2.4 ahead took two strides fewer (and arrived 0.17 short, since a start, whole strides and a stop cannot land closer), urgency 0.9 chose the lively strides, a target on her left chose `wave-left`, in the matching tests a goal off to one side steps off with the foot on that side, and a goal behind her was refused as `needs-turn` and she stayed at rest. A goal one leg length ahead is overshot: the shortest walk with a stride runs 1.33, the goal then lies behind her, and she reports `needs-turn` instead of arriving.

Open: the owner has not watched the takes. The contact measures read the rig's heel and ball points carried by the final ankle, not the mesh's sole. No VRM 1.0 file was available, so that facing path has not run on a real model. The library has no turn, so the scene starts her facing her goal. Import calibration and the user rollout are issue 369; longer walks, turns and stops are issue 370.

### New imports (2026-12-17)

Issue 369 brings the library performer to imported models. `buildLibraryRig` calibrates every rig from its rest pose: rest axes, chain lengths, the joints present, and whether the legs can carry travel. Only hips are required. A missing optional trunk bone passes its turn to the bone below the gap, so the upper body ends where the full rig's does. Travel is withheld, with the reason, when a leg bone is missing, a leg is collapsed, the legs differ by more than a fifth, or an ankle rests off the floor; the rig still stands, rests and waves.

The VRM stage plays Natural through the performer by default, with Animation (the library idle as a clip) as the other mode, saved per model. A mode switch releases the mixer, the performer and its foot anchors before the new mode writes. A mode that cannot load leaves her in a calm standing pose, and the VRM settings show why, with Retry and a switch to the other mode; the saved choice stays. A library file that did not arrive stays failed in the browser's module map, so that Retry reloads the stage. MMD keeps the generated body under Natural; its calibration only decides whether she may walk, and the MMD settings and the body tools say why not when she may not.

On five VRM files (VRM 0.x, four without `upperChest`) and two MMD rigs, every import calibrated with travel available. Untuned imports of each format walked and waved in the trial with no contact drift and no reach error. In the running app, switching modes and back from the settings window released and restored the motion. A failed library load held the standing pose, and Retry from the settings window recovered it without a restart.

Open: no import in hand lacks a leg, so the withheld-travel path is checked by tests only. In the window the VRM stands at its origin under Natural; it walks on the desktop stage since issue 373.

### Weight through turns, short walks, reversals and stops (2026-12-17)

Issue 370 extends the library and its performer. The travel index has a `step` role, from rest back to rest, and a turn window on each entry: the other foot stays planted through it, and a turn wider than 15 degrees pivots on that foot's ball. New tracks on both feet: a 90-degree turn on the spot, a short step, a stop that pivots 90 degrees on the braking foot's ball, a short stop, and strides that shorten into and lengthen out of the short stride. `chooseTravel` rolls each candidate out to the goal, so she turns on the spot toward a goal behind her, takes short steps to a goal too near for a walk, and picks the stride lengths that land nearest. When the goal changes before a stride's stepping foot leaves the ground, the performer re-chooses at the same phase, and a goal behind a walking body is answered by a brake or a pivot, never another stride. The stops brake from the moment the foot loads instead of within two frames. The rig solver holds a planted foot's heading until it pivots on its ball and re-pitches a heel or ball roll to the rig's own foot.

`pnpm lab:motion3d trial` ran seed 2 on the development MMD rig and AvatarSample A, and on the untuned MMD and VRM 0.x imports from issue 368. The scenes were a walk of 6.8 leg lengths, a goal 4 behind her, a goal 1 ahead, and a walk to 6 reversed to 0 one update before and one update after the first left and right heel strikes from 4.2 s, once the director lets a new goal replace the first. Each reversal reached the director on the update it was scheduled for. On all four bodies, every scene passed the trial's checks. Planted pivots on the final ankles stayed within 1e-5 leg lengths of their anchors. The leg solve never fell short. Root speed stayed at or below 1.53 leg lengths a second. Every arrival was within 0.012 leg lengths, and `--repeat` reproduced the choices and every bone transform.

| Measure | Before (issue 368, default scene) | After |
| --- | --- | --- |
| Largest anchored-ankle correction | 0.14 MMD, 0.09 VRM | 0.026 to 0.044 on straight walks; 0.042 to 0.11 through turns and reversals, largest on the untuned MMD rig, whose foot is longest |
| Largest frame-to-frame change of root velocity | 0.56 (default scene) | 0.30 in the default scene; at most 0.43 in any scene, in the short steps |
| Goal behind her | `needs-turn`, stays | two turn steps, then the walk: 0.012 from the goal |
| Goal 1 leg length ahead | overshot, `needs-turn` | three short steps: 0.007 from the goal |
| Default scene arrival (4.6 ahead, seed 1) | 0.038 | 0.024. Across goals from 6 behind to 8 ahead, seeds 1 and 2, the largest arrival error is 0.175, for goals within one leg length |

In the reversals, the first choice after the cue was never a stride, and it came before the next free foot lifted. One update before the right heel strike she lands the step and stops over it. In the other three probes, she pivots over the newly loaded foot. She ran on 0.55 to 0.59 leg lengths toward the old goal: the rest of the landing stride and the brake. In the matching tests, the performer alone gets the reversal one update before and after both heel strikes of the walk's first strides, and brakes or pivots before the next free foot lifts. A seed 2 walk of 6.8 leg lengths chose `walk-start-left`, everyday strides, three lively strides at the end that land her nearer the goal, and `walk-stop-left`. Seeds 1 to 4 of a walk of 9 give different sequences.

Open: the owner has not watched the takes. The pivot through a 90-degree turn moves a long-footed rig's ankle up to 0.11 leg lengths from the track, because its ball sits further from its ankle than the reference body's. The contact measures still read the rig's heel and ball points carried by the final ankle, not the mesh's sole.

### Everyday acting (2026-12-18)

Issue 371 gives the performer everyday acting. The library adds two weight-shifted rests, a nod, a full-body bow, touch reactions on either arm and on the head, and a small wave with either hand; the directed wave now varies its three beats in height and reach, and the hand trails the forearm. `chooseAct` picks a track by intent: the side and direction of a wave, the region of a touch, and whether she is walking, which takes the small wave and refuses the bow. While she rests she changes support and rest after a varied hold, and every act eases in and back out over the pose she is in. Ordinary attention leads with the eyes, the head follows, and the gaze returns before a step that needs it, without changing the route or the footing. A per-model style, energy and arm carry, scales the acts and the hang of the resting arms within fixed limits, and the settings reset it to the calibrated default.

In the app, the same performer plays the acts. On VRM under Natural it owns the body as before: ACT's wave, nod and bow (VRM has no `perform_action` port yet, so the bow is offered as a gesture), touches on the arms and head, and the cursor or camera it looks at. On MMD under Natural the library owns her quiet standing: while she stands free of travel, speech, clips, touch-holds and gestures, the `library` pose stage takes the hips, trunk and head over 0.5 s, plays the library rest, follows Natural's attention with its eyes-first glance, and answers a poke with the library's touch reaction on the arm or head; the resting arms keep the generated arm guard, and the legs, fingers, feet and facing stay generated. The director's wave, nod or bow plays through the same stage over whatever owns the body. Speech, travel and the other generated states take the body back over 0.5 s, so there is still one writer per bone at a time. A label the user gave one of their own clips keeps that clip.

`pnpm lab:motion3d trial` ran seed 1 on the development MMD rig with AvatarSample A, and on the untuned MMD and VRM 0.x imports from issue 368. The `performance` scene walks 6.8 leg lengths, glances mid-walk at 8.38 s, watches the viewer, nods, waves, takes a touch on her right arm and nods again. `idle` holds 90 s of rests with looks, touches, a nod, a bow and a wave. `bow` asks for a walk during the bow, and a wave at 6.8 leg lengths runs over the matched walk. Every scene passed its checks on all four bodies: no contact drift, no reach error, no forearm inside the head front on or in profile, and the glance changed neither the route nor the footing. `--repeat` reproduced every bone transform.

| Measure | Before | After |
| --- | --- | --- |
| Glance at 8.38 s while walking, ordinary attention | Missed ([issue 366](https://github.com/lschneiderny/airi/issues/366) baseline); only forced gaze turned her, to 46.7 degrees | Eyes after 0.02 s, head after 0.14 s, peak gaze 43.4 degrees with the head at 22.6; returned before the next demanding step |
| Forearm clearance of the head in profile during a wave | Overlapped ([issue 368](https://github.com/lschneiderny/airi/issues/368)) | At least 0.086 leg lengths in the `performance` scene and 0.070 at the ends of the style range; measured in the head's own front and profile views |
| Wave beats | Three identical high beats from 3.0 to 4.2 s | Beats that vary in height and reach, with the wrist lagging; the small wave while walking |
| Wave over a walk | Not run | 68 frames, all travelling with a foot planted |
| Resting arm hang | Wide, as the issue 368 takes showed | 11.6 to 14.6 degrees from the side at the default style; 10.1 to 20.3 at arm carry -6 and +6 |
| Rests in a 90 s idle | The one idle loop | Eleven changes between three rests, on both support sides, holds of 6.4 to 12.9 s |

In the running app on Linux, an untuned MMD import (Natural) waved, nodded and bowed from replayed chat turns, the bow through `perform_action`; an untuned VRM import (Natural) waved with either hand, nodded and bowed from ACT, and answered a touch on the arm and on the head. On 2026-12-18 the untuned MMD import held the library's standing at full share in the app, shifted her weight, answered a poke on the body and a pat on the head with the library's reactions, turned her head after the cursor, and went back to the generated body while she spoke; the untuned VRM import turned its head a little after the cursor. Both were recorded full length, feet included, with the warning toast closed by hand and, for VRM, the camera distance raised from 1.58 to 4.2: the default VRM framing cuts her off at the thighs.

A wave to someone more than 50 degrees round turns her on the spot to face them first, so the waving hand no longer covers her face from the person waved to: in the untuned `performance` trial the hand's margin from the face, seen from that person, went from -0.036 to 0.177 leg lengths on MMD and was 0.193 on VRM. Under MMD Natural she must stand free for 1.5 s before the library takes her, and the generated body reads back the trunk the library shows, so its arm guard clears the resting arms around that trunk.

| `qa:motion3d clearance`, share of frames with an arm through the clothes | Before | After |
| --- | --- | --- |
| Development rig with a coat: idle, speak, walk | 51.7, 25.3, 25.5% | 23.6, 46.6, 17.7% |
| Untuned dress: idle, speak, walk | 46.0, 13.9, 9.8% | 22.9, 18.1, 8.2% |
| Swimsuit: idle, speak, walk | 2.3, 2.3, 2.3% | 0.0, 2.3, 2.3% |
| Long coat: idle, speak, walk | 0, 0, 0% | 0, 0, 0% |

Open: the owner has not watched the takes. Speech on the coated rig and the dress's deep piercing at idle (0.9 to 15.7% of frames) got worse, because the library and the generated body lean her toward different sides. Issue 389 fixed both: the arm guard now clears locked garments as well as the body, and the arms still plan on the body alone ([locked garments ADR](../adr/2026-12-18-locked-garments-guard-the-arms.md)). At seeds 1 and 2 the coat rig crosses in 3.0 and 0, 13.5 and 5.0, and 4.6 and 0.1% of idle, speak and walk frames, and the dress in at most 0.7%. Coat speech keeps crossings of the hair beside the coat while the generated speech stand rolls the hips 7 to 9 degrees under the hanging arm; the generated-only run shares them. Issue 376 carries the clothing sweep over the combined library speech. A glance at an ordinary cursor while the generated walk travels is still missed, because travel holds the gaze; issue 373 owns travel. In the app, MMD acts are refused while she counts the user as away, as every director action is; a fresh QA display starts away until its pointer moves. VRM attention in the app was seen, not measured. The default VRM camera crops her legs. The nod is small on both formats.

### Desktop walking on MMD and VRM (2026-12-18)

Issue 373 plays library travel on the desktop stage on both renderers. `createStageTravel` in `@proj-airi/motion-driver-humanoid/library` carries her root across the stage in model units and turns her to face the heading the director asks for once she has stopped. A Three.js VRM walks through `TravelStageHost` in `@proj-airi/stage-ui-mmd`, which hosts the same body director as the MMD scene, and Natural's idle schedule there supplies her wanders in roam mode. The VRM's motion stays the only writer of its pose. On MMD, `MMDLibraryTravel` replaces the generated gait on the desktop stage: it holds her legs and base pose with the leg IK off, Natural's torso, head, arms and eyes write on top of it, and a clip that takes her body takes it at once. The classic window keeps the generated body; `qa:motion3d diff` printed IDENTICAL for the walk, settle, idle-drive, speak and performance scenarios between base and tip. Under library travel the diagnostics `locomotion.source` reads `library`, and skate and foot error are measured at the heel, ankle or ball each planted foot pivots on.

In the running app on Linux, inside a QA display, AvatarSample A and an MMD import each walked to requested goals on both sides and arrived, went home, walked to the opened chat, chased the cursor after a sent chat, and stayed or roamed with Follow me. No page or main-process error was logged.

After the merge with the standing library (issue 386), the MMD walk takes her legs over from the groove and center where her stance left them, turns her on the spot about the center where her feet stand, and lets the library performer carry her attention while she walks: Natural's fixation becomes the performer's look target, her eyes lead and her head follows, and she returns her gaze to the walk line before a start, stop, turn or the goal.

Walking limits, measured on the MMD import (leg length 9.71 units) at 10 snapshots a second, the larger of two runs of five walks each:

| Phase | Largest skate per frame | Largest planted-foot drift |
| --- | --- | --- |
| Start | 0.002 leg | 0.015 leg |
| Straight walking | 0.002 leg | 0.015 leg |
| Stop | 0.002 leg | 0.013 leg |
| Turn on the spot | 0.001 leg | 0.014 leg |
| Taking her legs over, up to the first frame at full weight | 0.023 leg | 0.035 leg |
| Handing her legs back | 0.018 leg | 0.050 leg |

The take-over figure is one frame: the run that sampled the end of the cross-fade read about 0.02 leg there, and the run that sampled before it read 0.012 leg.

Before the fix for [issue 387](https://github.com/lschneiderny/airi/issues/387), a turn on the spot drifted the planted foot by 0.34 leg with 0.10 leg of skate.

Frame intervals over 20 s in the QA display (requestAnimationFrame, median and 99th percentile), with the machine under a load average near 5:

| Build | Window, idle | Desktop, idle | Desktop, walking |
| --- | --- | --- | --- |
| Base (main before this change), MMD import | not run | 33.3 / 33.4 ms | 33.3 / 50 ms |
| This change, MMD import | 33.3 / 33.4 ms | 16.7 / 33.4 ms | 16.7–33.3 / 33.4–50 ms |

No frame in these runs took more than 100 ms; the 2.3 s stall seen once in an earlier run did not return. The QA display renders the MMD scene slower than the user's desktop in both modes. `pnpm perf:cost check` measures the headless runner, which does not play library travel.

Open: the owner has not watched the walks. Natural's gaze arbiter refuses an ordinary cursor glance while she travels, so in the running app she looks at the cursor only near the goal or after she stops; a glance that the arbiter grants is carried by the walk. Since [issue 406](https://github.com/lschneiderny/airi/issues/406), handing her legs back keeps each planted heel or ball within about 0.007 leg while her hips return from the depth the walk left them at, and taking them over holds the feet within 0.0001 leg. Dragged to the left edge, her placement could overhang the display by about 15 px; issue 375 bounds the drag by her drawn rectangle. Relaunch was checked only as a reload, because the QA session starts each run with a fresh profile. VRM touch does not reach the mind, so a poke does not start a chase there. VRM measured no skate then; issue 407 added its `locomotion` and `feet` diagnostics. Stop and interruption behavior is issue 374, and crossing displays is issue 375.

### Interruptions and walking glances (2026-12-18)

Issue 374 makes the user's stops and redirects take effect at once and lets her glance while she walks ([library travel guards attention ADR](../adr/2026-12-18-library-travel-guards-attention.md)). Library travel guards her gaze itself, so Natural's arbiter no longer refuses an ordinary glance under it, and every walk caps a cursor glance at 1.5 s. A VRM with tracking off now hears the cursor through Natural, as MMD does, and looks at it only while Natural fixates it. The Controls Island shows Stop walking while she walks or a clip holds her walk, separate from Stop clip, and holds still under the pointer so the button can be hit on a moving character. Stop walking and a drag drop the goal in progress, the held goal, the corrective step and an asked wander, and leave her standing until a fresh request, a new wander or a moved cursor walks her. A goal the user asks for replaces the walk in progress without the 3 s dwell.

In the running app on Linux, inside a QA display, on the development MMD import (leg length 9.71 units) and AvatarSample A, with no page or main-process error from the change:

| Check | MMD | VRM |
| --- | --- | --- |
| Ordinary glance mid-walk, cursor ahead of her head | Head 30 to 50° toward it for about 2.1 s, then back along the route before the goal; root speed and planted feet unchanged against a walk without it | Natural fixated the cursor 2.7 to 4.25 s into the walk at full speed (about 400 px/s), head and eyes turned and came back, and she reached her goal |
| Same with cursor attention off | not run | No notice in 411 samples |
| Stop walking mid-walk | Goal gone at the first probe, 0.3 s after the click; settled in 2.5 s; stayed 26 s with the pointer resting on the Island; a fresh request walked her | Goal gone 4 ms after the click; settled in 0.9 s; stayed 24 s; a fresh request walked her |
| Stop walking while a bow holds the walk | The held goal dropped within 0.1 s while the bow played on; Stop clip afterwards started nothing. Stop clip alone released a still-current held walk | not run: VRM clips hold no walk |
| Touch during a bow | The bow ended at once with a touch reaction | not run: VRM touch did not reach the mind until [issue 444](#vrm-touch-through-the-mind-2026-12-19) |
| Redirect while waving, then again | Each became the goal at once; she braked and turned while the wave finished | Each became the goal within about 100 ms |
| Drag mid-step and release | Goal dropped on the first drag frame; she settled where released and only a later cursor move walked her | Release left her standing with no goal for 22 s with the cursor resting |
| `come_here` while another walk ends | not run | Accepted and replaced the walk to the chat at once; ended only on arrival. From the far side of the display it replaced a walk in progress and ended only on arrival about 850 px later |

A `come_here` whose chat stand spot lies within the host's arrival tolerance (0.25 leg) of where she already stands ends on the next idle frame, which is a genuine arrival, not a dropped request; a director test pins both cases.

Open: the owner has not watched the runs. A VRM `chat-read` glance has no target. A body grab of a walker at full speed often misses, because the stage window passes clicks through until the pointer is over her drawn pixels; the Island grip drags her reliably. When Stop walking appears, the Island's dock grows by one button. Foot contact under these interruptions was measured only on MMD, and the MMD contact gates are issue 406.

### Explicit walks over the cursor chase (2026-12-18)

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

### A changed explicit destination (2026-12-19)

[Issue 465](https://github.com/lschneiderny/airi/issues/465): on macOS at 6db6b0cb8, Go home during Come here was refused as `refractory` on both formats, and she walked on to the old goal. The mind's move refractory (60 s) covered every move tool. The director now lets a come-here or go-home replace the user's latest walk inside it when its destination lies more than the arrival tolerance away. It compares against the walk a closed gate holds before the one she walks, so successive changes, including one back to the first destination, each win. A repeat, a request after arrival, Stop walking or a drag, and one during a walk of her own still wait. A replacement no longer waits for her to stop talking when she already walks.

Nothing acknowledged the change before the body turned: after a goal reversal at seed 1, the travel performer kept eye and head yaw at 0.0° for over 70 updates while the stride braked. A new goal far round her (beyond the 0.2 leg arrival tolerance, more than 30° off her heading) now leads her eyes toward it on the update it arrives, and the head follows. In the same scene the eyes turn 9.4° on the cue update, and the head turns 3.5° by update 3 and about 47° by 0.5 s, while the turn step starts at update 45. The lead never starts for an unchanged goal, so an arrival straight ahead keeps eyes and head within 2° at 0.25 to 8 leg lengths, either way and at 30 and 60 Hz. A reversal home cued 0.36 to 0.38 leg out, still beyond the tolerance and needing a half turn, leads on its first update on both sides at both rates; a first cut that required 0.5 leg missed it. Within 10° of straight behind her, the matcher reads the goal on the side the eyes chose: over 48 seeded reversals the first turn went the eyes' way every time, where eyes that chose by bearing alone disagreed with the turn in 4. On MMD the travel eyes show the lead from rest, before the walk engages her body. On a VRM with tracking `none`, the look-at aims along it. Diagnostics report it as `attention.leading`.

Live on the KDE desktop stage, through the chat with the replay model, on the development MMD rig and AvatarSample A. A page sampler read every rendered frame's eye, head and hips bones apart from the director and the performer's diagnostics. Before the change, Go home during Come here was refused as `refractory` on both renderers, and she walked on to the chat. After it, Go home wins on both, and so does a third request back to the chat, and she arrives at the newest destination. On MMD the rendered eye bone turns 14.6° toward the new goal in the frame the director takes it. That matches the performer's own figure on every frame. The hips then turn the same way 0.25 to 1.1 s later, and the eyes return 1.1 to 2.8 s after the cue. They stay within 2.4° of rest over the last 2 s of an unchanged walk. On AvatarSample A the look-at range map turns a 90° look into at most 12° of eye bone. The lead's 20° therefore shows as about 3°, and the visible change is the eyes leaving the camera, at that 12° limit beside her, in the cue frame. After Stop walking or a drag, a move tool inside the refractory is still refused. A pointer that rests does not start a chase, and a fresh move does.

The 20 reversal scenes of issues 441 and 450 (`pnpm lab:motion3d trial --repeat`, both rig pairs) pass 19/19 checks with replay identical, and arrival error is unchanged. One scene changes by design. In the seed 2 mid-swing reversal the goal lands within 10° of straight behind her. She now brakes and turns toward the side her eyes chose, where she used to turn the other way mid-stride.

Review fixes, same day. From MMD rest the host leaves the travel performer unstepped, so on the update a Come here arrived no step played yet. The chat-sent glance still held her eyes there, and the lead showed one update (43 ms) later. A new lead with no step playing now takes her attention back as the first step would. Live, the from-rest Come here under that glance leads on its cue frame, with the rendered eye at 14.6°. A running lead no longer carries its 10° hold to a new destination: a goal that moves more than the arrival tolerance must lie 30° round her to lead. The `disableLookAt` switch now holds through library travel. Live, over 262 frames with the switch on, 161 of them walking a Come here and a Go home, the rendered eye stays at 0.000° and the performer's eye and head yaw at 0. Switched back on mid-reversal, the lead she still owes shows on that frame. A held goal that ages out on the update a new request arrives no longer waives the move refractory. The 20 reversal scenes and the eight `qa:motion3d` scenarios are unchanged, and the cost check reads 1.00x.

Open: the owner's look at turns that now lead with the eyes, including that brake turn. Whether a VRM whose look-at range is this small needs a stronger lead. Speech overlap live: in the QA session each replayed spoken clip ended within about 1 s, and a new chat message stops her speech. So no live change arrived while she spoke, and the director tests are the evidence for both speech gates.

### The floating chat on KDE Wayland (2026-12-18)

Issue 416 lets the stage see a floating chat as soon as KWin shows it. Electron emits no `move` for a native Wayland window, and the chat's rectangle is unreadable until the shown window binds to its compositor identity, so the opened chat stayed invisible to the stage until something else moved it. The chat now also listens to the compositor's rectangle reports, as the stage, widgets and caption windows already did. The chat grip's arrow keys now start from the rectangle main reads, not from `window.screenX`, which reads 0 there.

In the running app on Linux, inside a KWin QA display, with her standing still, no diagnostic walk, and no forced gaze or gait: on the base, 15 s after the Controls Island opened the chat, KWin showed it at 700, 220 and the stage still had no chat target. With the change, the stage target arrived 1.8 to 2.0 s (MMD) and 1.7 s (VRM) after the click and equalled KWin's rectangle. On the base, one Shift+Right on the grip put the chat at 64, 0; with the change it moved the attached chat by 1 px against the magnet, and two Shift+Left presses tore it free 128 px to the left.

Through the real composer with scripted replies, on the development MMD import (leg 9.71 units) and AvatarSample A, with no page or main-process error:

| Check | MMD | VRM |
| --- | --- | --- |
| Chat opened beside her home | The chat spanned x 700 to 1220 with her home at x 688, so it covered only her drawn figure, not her home point; she stepped beside the attached chat | Same; the chat flipped to her other side |
| Near `come_here` | Walked 0.43 leg and ended `arrived` 0.02 leg from the spot | Ended `arrived` 0.011 units from the spot without a walk |
| Chat placed with the grip keys | Free at x 1384, 762 px (2.7 legs) from her centre | Free at x 1400, 658 px from her centre |
| Distant `come_here`, after moving the pointer to its resting place had chased her away | Walked 2.6 legs and ended `arrived` 0.03 leg from the spot | Walked about 820 px and ended `arrived` 0.038 units from the spot |
| Tool calls | Both `come_here` calls accepted, none refused | Both accepted, none refused |
| A chat message mid-walk | The tool goal stayed | The tool goal stayed |
| Bounds after the distant arrival turn, x and width in px | Her drawn rectangle 945, 366; the chat 1384, 520 (KWin and the stage agree) | Her rectangle 1092, 217; the chat 1400, 520 (KWin and the stage agree) |
| Clearance from the chat after the arrival turn | 73 px | 91 px |
| Pointer resting after arrival | No chase for 8.7 s | No chase for 8.6 s |
| Fresh pointer move | The chase started at once | The chase started at once |

Open: the owner has not watched the runs, and the macOS retest is issue 376. A pointer drag on the grip moves the chat at about half the hand's speed under KWin (a 100 px drag moved it 50 px), because the renderer's pointer `screenX` counts from the window; the arrow keys place it exactly. After the MMD chat approach, the arrival turn left her 3.6 units back from where she arrived, the root travel that issue 409 owns.

### Automatic returns beside a chat over home (2026-12-19)

[Issue 431](https://github.com/lschneiderny/airi/issues/431): on macOS, 20 s after Come here settled her beside a free chat that spanned her home, the automatic walk home took her into the chat, on MMD and VRM. The main process now tells the stage whether the floating chat is attached. The desktop page marks a free chat that reaches more than 16 DIP across her rectangle at home (`chatCoversHome`), once for both renderers, and the director holds the automatic walk home while it does. A walk home under way when a chat moves over home ends where she is, and a held one goes. The saved home does not change; an attached chat follows its anchor and never counts; Go home, Come here, Stop walking, drags and entering the stage are unchanged.

In the running app on Linux, inside a KWin QA display, with the chat opened from the Controls Island, torn free and placed over her home with the grip's arrow keys, and Come here sent through the floating chat's composer with a scripted reply, sampled every 100 ms for 50 s after the arrival:

| Check | Base 95ddb973c | Change |
| --- | --- | --- |
| Walk home after Come here, home under the chat (MMD, VRM) | Started 18.9 s and 18.6 s after the arrival | None in 50 s |
| Clearance from the chat after 50 s (MMD, VRM) | Inside it: -429 and -367 DIP | 66 and 59 DIP |
| Home dragged near the left and right edges, both renderers | Not run | None in 50 s; 53 to 73 DIP clearance |
| Chat moved clear or folded | Not applicable | One walk home 2.1 to 3.6 s later, arrived within 0.05 units (MMD) and 0.003 m (VRM) |
| Chat moved back over home during the walk home (VRM) | Not run | The walk ended `cancelled` where she was |

Before the 16 DIP margin, moving the chat clear past her home let the magnet snap it flush against her home rectangle and let it go 2 to 3 DIP over the edge, so the walk home started and ended at once and waited another 20 s. `qa:motion3d diff` of `walk`, `idle` and `performance` printed IDENTICAL between the base and the change.

Open: the owner has not watched the runs, and the macOS retest is issue 376. A saved home beyond the reachable ground was measured at the saved point, not where she lands; issue 433, below, fixed that. The overlap test uses her rectangle at home projected from the current pose, a few DIP off under perspective.

### The reachable home after a height change (2026-12-19)

[Issue 433](https://github.com/lschneiderny/airi/issues/433): a taller character has a shorter ground line, so a home saved while she was smaller can lie beyond it. The director walked her to the nearest reachable point but judged her arrival at the saved point, the teleport after the resize put her at the saved point off the ground line, and the free-chat test projected her rectangle at the saved point. `slotHomeX` in `@proj-airi/stage-shared/stage-world` now turns a saved home into a world x on the ground line of the display she rests on, and the stage page passes that point as the scene's `homeX`. Her return, her arrival, the teleport and the chat clearance share it, for MMD and VRM. The saved home is unchanged, so she stands at it again once she is small enough. Explicit commands, drags, the display row and the Live2D frame are unchanged.

Synthetic: the `slotHomeX` tests in `row.test.ts` lay out one 1920 × 1080 display for a two-unit model and grow her from 200 to 900 DIP. Saved homes at x 80 and 1850 rest at the ground ends 270 and 1650 and return to 80 and 1850 after the shrink, an ordinary home at 960 stays, and a home saved past the display's right edge stays on that display's ground line though a neighbour's lies nearer.

Actual: in the running app on Linux, inside a KWin QA display. The Character height slider in Settings set 200 DIP (MMD), and the default 560 stood for VRM, whose settings have no Desktop stage section; there the height went through the same store action. A pointer drag dropped her at the left or right edge, the height went to 900 DIP, and she stood idle for 68 s. Then the chat opened from the Controls Island, was torn free and moved by its grip's arrow keys over her rectangle at the reachable home and clear of her rectangle projected at the saved home. Come here went through the composer with a scripted reply and took her beside it. The chat stayed 75 to 79 s after she arrived beside it, then moved clear or folded, and she was watched 70 s more and shrunk back. Samples every 100 ms; walks home are counted by the director's completed return-home goals, because a goal at the spot where she stands starts and ends between two samples.

| Check | Base 615ffb079 | Change |
| --- | --- | --- |
| Teleport after the resize (VRM, saved 168 and 1752 DIP) | To the saved home, drawn past the edge: rect x −25; right edge 1941 of 1920 | To 270 and 1650 on the ground line, all four runs |
| Free chat over the reachable home only (VRM left, 33 and 27 DIP in) | Counted clear; 20 s after Come here she walked home under it and stood 54 DIP inside it, then completed two more return-home goals where she stood, 20 s apart | Held beside it: no walk home in 75 to 79 s, at least 108 DIP from it; MMD both edges and VRM right also held, at least 105 to 109 DIP |
| After the chat cleared | Three more return-home goals where she stood, 20 s apart | One walk home on each run, then none in 70 s |
| Idle 68 s after the resize | No goal (she stood at the unreachable saved point) | None on three runs; MMD left had walked to the cursor first, one return was replaced by a cursor chase, the next arrived and held |
| Shrunk back | Not reached on the right edge (Controls Island off the screen) | At the saved home on all four runs, no goal in 25 s |
| MMD resize to 900 DIP | The stage froze on all three runs as the height changed, before it published a 900 DIP frame; the run that logged page errors showed Ammo `abort(OOM)` in `stepSimulation` | No error on the six runs that resized |

The clearance figures are from the hold after Come here. When the chat was first placed she still stood at home under it, after the chat approach: on MMD left it overlapped her by 77 DIP until Come here took her beside it. The Settings slider clicks reach the stage as cursor moves, so the MMD left run's first walk home was replaced by a cursor chase to the slider. The Ammo out-of-memory abort was seen only on the base; where her root stood when it aborted is not known, and it was not investigated further.

Open: the owner has not watched the runs, and the macOS retest is issue 376. VRM's model settings show no Character height control, so a VRM user changes the height only from an MMD or Live2D model's settings. At 900 DIP an MMD rest pose draws up to 31 DIP past the screen edge at a ground end, because the ground line keeps 0.3 of her height clear on each side; her root also settled up to 1.3 units past the ground end after the chat approach, the root travel that issue 430 owns.

### Depth through hand-backs and launches on MMD (2026-12-19)

[Issue 430](https://github.com/lschneiderny/airi/issues/430): on macOS, a session that opened the chat, moved it and sent Come here, then moved, closed and reopened it eight times, finished all ten walks and still failed three live gates. Library travel's turns on a pivot ball leave her off the ground line. MMD kept its stage root on the line and put that depth on her hips. When Natural took her legs back, her hips slid to the line over feet that stood off it, and the next walk swung them out again from the depth the travel had kept. The [root carries depth ADR](../adr/2026-12-19-library-travel-root-carries-depth.md) records the decision: the stage root carries her depth on MMD, as VRM's does. That ADR's status line says the owner chose this. The parent agent of the explore run made the choice under spec 365: it kept the residual depth that travel leaves her at, over a forced shuffle back to the line or a snap onto it. The owner has not reviewed it. A foot the library takes where it stands keeps its heading, and its ball when it stood on it. A stage goal more than a quarter leg off the line leads her back toward it, bending the walk by at most 10°.

Headless, on the 9.7-unit development rig with physics, the Mac trace's ten goals and facings in one continuous body, with Natural turning to the viewer between walks:

| Check | Base 95ddb973c | Change |
| --- | --- | --- |
| Moving contact skate, worst walk | 0.29 | 0.0013 |
| Moving foot error, worst walk | 1.31 | 0.013 |
| Release foot error, worst walk | 3.03 | 0.0036 |
| Release depth after the trace four times (40 walks) | 38.5 units and growing | -0.3 to 4.2 units, repeating with the trace |
| Worst arrival off the facing asked, 40 walks | 0° | 10.4°, inside the 20° tolerance |

In the running app on Linux, inside a KWin QA display, the same session as on macOS (development MMD rig, Natural idle, chat opened from the Controls Island and moved by its grip):

| Check | Base 95ddb973c | Change |
| --- | --- | --- |
| Moving skate, worst of the walks (automatic return) | 0.464 | 0.0025 |
| Moving foot error, worst of the walks (automatic return) | 1.37 | 0.0001 |
| Moving skate and foot error with Go home after each step | Not run | 0.0015 and 0.0011 |
| Moving skate and foot error on the untuned 9.4-unit rig | Not run | 0.0011 and 0.020 |
| Release foot error, worst walk | 0.52 | 0.045 |
| Largest depth off the line | 8.8 units | 4.5 units |

`qa:motion3d diff` of `walk`, `idle` and `performance` printed IDENTICAL between the base and the change: the generated gait does not move.

In a two-output KWin session, `qa:stage handoff` passed `stage-walk-skate` and `stage-handoff` on the development rig (skate 0.0044, foot error 0.00005, largest step back 0.030), the untuned rig (0.00006, 0.00006, 0.023) and both VRM samples (under 0.000005 m, step back 0.0075 m). One VRM run lost its DevTools target before walking and passed when run again.

Open: the owner has not watched the runs, and the macOS rerun is issue 376. Natural's turn on the spot can leave her standing on her toes with her legs at full reach. After 33 walks of the trace headless, both heels stood 2.3 units up with a resting foot error of 0.44. Launches from that stance err up to 0.20 and skate up to 0.038 headless, over the gates' 0.05 for the error. That is Natural's stance, not travel, and needs its own issue. Depth toward the viewer still changes what the viewer sees, as it did on the base. On the stage calibration a 20-unit model is drawn from about 100 units away, so each unit nearer makes her about 1% larger and sets her feet about 3 DIP lower. The floor line sits 8 DIP above the bottom of the work area. At the deepest live rest, 4.5 units, she was drawn 4.7% larger with her toes about 6 DIP past that edge; headless, the band let her rest up to 4.2 units nearer and pass 6.2 units mid-walk, about 12 DIP past it. Unbounded, 38.5 units would have made her 63% larger with her feet 188 DIP past it. A tighter bound in front of the line, from 0 to 0.2 leg, broke the landing on a goal that moves while she turns (issue 409), so the band stays symmetric. Her placement rectangle, which hit testing and the chat's clearance read, is projected at her x on the ground line on both renderers and ignores her depth, so at 4.5 units it is about 5% smaller than her drawing. A drag puts her back on the line; a walk to another display keeps her depth, and the band brings it back.

### Feet and placement at travel depth (2026-12-19)

[Issue 436](https://github.com/lschneiderny/airi/issues/436): since the root carries her depth on both renderers, the perspective stage camera drew her larger and lower whenever travel left her in front of the ground line, while her placement rectangle, hit testing, drag bounds and the chat's clearance read her as if she stood on it. The [orthographic stage ADR](../adr/2026-12-19-orthographic-desktop-stage.md) records the decisions, which the parent agent of the explore run made pending the owner's visual review: the stage camera draws orthographically, so depth no longer moves or scales her; gaze still aims from the viewer's eye; touch and VRM picking cast the drawn ray; her measured half width insets the ground line; and on MMD the floor row keeps a reserve for her soles above the 8 DIP toe margin. The camera does not move, and the window host, Live2D and world-space travel are unchanged.

The sole reserve exists because MMD's foot baseline is the lowest ankle or toe joint. Her soles draw below it by the thickness of her shoes, and a toe pitched down about a held ankle draws lower still. `measureSoleReserve` reads both from the bind pose once per load: the lowest foot vertex below the baseline, plus sin(15°) of the foot's reach from the ankle. On the two MMD rigs:

| Rig | Sole below the baseline | Foot reach | Worst live sink below the sole plane | Reserve |
| --- | --- | --- | --- | --- |
| Development (19.6 units) | 0.105 | 2.03 | 0.34 (sin 9.6° of the reach) | 0.63 units, 18 DIP at 560 DIP |
| Untuned (19.1 units) | 0.30 | 1.90 | 0.47 (sin 14.3°) | 0.79 units, 23 DIP at 560 DIP |

The lowest drawn vertex was always a foot bone (ankle or toe), never hair or cloth. VRM's baseline is its mesh bottom, its soles draw 8 to 12 DIP above the floor row, and it reserves nothing. The cost is a gap of about 13 DIP under MMD's feet in a level stance at 560 DIP.

In the running app on Linux, inside a KWin QA display at 1920 × 1080 (floor row 1072 without a reserve). One session per run: rest at home, real pointer drags to both edges, Come here and Go home through the chat composer, a click on her head at both edges, then 900 DIP with edge drags and a walk. The drawn extrema are the stage canvas's pixels, read back about five times a second; for MMD the lowest skinned vertex is computed beside them, because the canvas cannot show what passes its bottom edge, and it matched the drawn extrema within 1 DIP wherever both were on screen.

| Check | Base 748fd4a5d | Change on 748fd4a5d (first run) |
| --- | --- | --- |
| MMD development rig, samples with her feet at the bottom edge of the work area (560 DIP walks, edges and 900 DIP) | 1,097 of 1,606, depth −0.9 to 5.4 units | 2 of 1,586, depth −0.9 to 5.3 units; lowest drawn row 1067 at 560 DIP and 1061 at 900 DIP outside those 2 |
| MMD untuned rig, the same | 1,873 of 1,874 with the orthographic camera and no reserve | 0 of 1,844; lowest sole 1072 |
| VRM sample, lowest drawn row | 1077, rising with depth (to 0.42 m) | 1068 at any depth; floor row unchanged at 1072 |
| VRM rectangle against her drawing at home | 14 DIP below her soles, 21 to 42 DIP wider each side | 12 DIP below her soles (the VRM float above), 15 to 35 DIP wider |
| VRM at the edge drops | 85 and 72 DIP from the screen edges | 25 and 24 DIP |
| Head click at both edges | MMD: head; VRM: head | MMD: head at depth −0.18 and −0.14; VRM: head |

The 2 MMD samples at the bottom edge were isolated readings in the first fast turn after the change to 900 DIP, each with measured samples about 250 ms before and after it that sat above the floor row; how long the foot stayed low between them was not measured. Her root went from 0.14 to 2.5 units deep in about 0.25 s, and in the lower reading one ankle bone drew 107 DIP below the floor row. That is a foot excursion in library travel, not a resting pose; the reserve is not sized to it. MMD's placement rectangle keeps the arm swing margin of its bounds, so it stays 40 to 120 DIP wider than her standing drawing.

In the same display at e3245dae3 with this change, and with the Ammo reset patch of [issue 440](https://github.com/lschneiderny/airi/issues/440) installed (`@moeru/three-mmd-physics-ammo` 0.2.0-beta.3 with the workspace patch; the bundle the app served holds the patched order), the resize of issue 439 on the development rig with physics: a 200 DIP home saved at each edge, 900 DIP, a walk out and home, 200 DIP again and a walk out and home. At the right edge the resize teleported her 146 units each way, a long-distance reset; at the left, 0 and 0.06 units, an ordinary resize. On every phase the 874 physics bones' local rotations changed from one sample to the next, the farthest stayed under one model height from the centre bone, the renderer logged no error, she walked out and back at 200 DIP after each resize (up to 122 units), and no drawn or skinned sole reached the bottom edge: the lowest was row 1070. The height and sole sessions above, rerun at e3245dae3, again kept her feet off the bottom edge in every sample on both MMD rigs (lowest rows 1065 and 1071 at 560 DIP, 1056 and 1068 at 900 DIP); the low foot readings after the 900 DIP resize did not recur. An earlier run at 49bdf3e23 gave the same physics and placement results.

`qa:stage handoff` in a two-output KWin session passed `stage-walk-skate` and `stage-handoff` on the development rig (skate 0.0020, foot error 0.0020, largest step back 0.028), the untuned rig (0.0036, 0.00004, 0.032) and the VRM sample (under 0.000005 m, step back 0.0082 m). The VRM run lost its DevTools target before walking once and passed when run again.

With the second output at scale 1.5 (1280 × 720 DIP) and the first at 1, the same handoff passed on all three: she walked to the scaled display and back with the camera origin following (85.8 and 84.4 units on the MMD rigs, 6.5 on VRM), skate and foot error under 0.004, and the largest step back 0.033. In the compositor's capture on her arrival there, her lowest drawn rows were at about 705 (development), 707 (untuned) and 701 (VRM) of 720 DIP; below them is the stage window's own handle.

MMD's placement rectangle reaches the sole reserve below the floor line, so a click on her shoe lands on the stage. On the untuned rig at home, a real click 4 DIP above her lowest drawn sole reached the canvas 6 times in 6 with the change, and passed through the window 3 times in 3 with the rectangle ending at the baseline, 14 DIP above it.

Open: the owner has not judged how she looks, including the lost foreshortening when she walks toward or away from the viewer and the gap under MMD's feet. macOS is not run; the integrated recheck is issue 376. VRM's soles float 8 to 12 DIP above its floor row, because its baseline is the bottom of its mesh. In a profile turn at a ground end the untuned rig's hair swings up to 430 DIP past the screen edge at 900 DIP (270 at 560), and the development rig's right side reaches 4 DIP past it at 200 DIP; the ground line's inset is her standing width. In the first run, the 900 DIP turn after the resize teleport put one foot 107 DIP below the floor in 2 isolated samples; the clean reruns at e3245dae3 had none. A reserve of sin(15°) covers the worst pose measured on two rigs; a rig whose toe pitches further would still touch the bottom edge. Her measured half width, read from the rest pose at load, differed by up to 0.4 units between loads of the same MMD rig (6.18 to 6.45 on the development rig, 6.61 to 6.97 on the untuned one), so the inset moves by a few DIP from one load to the next.

### A walk that starts on the frame she is placed (2026-12-20)

[Issue 489](https://github.com/lschneiderny/airi/issues/489): in the integrated recheck of issue 436 on 4d950390c, the MMD development rig's right foot reached the bottom edge of the view at 560 and 200 DIP. Both samples, like the 107 DIP reading above, came on the first walk after a character height change. The change puts her at the reachable home, and a cursor chase started before a frame had kept the stance she then stood in. Library travel planted her feet where she had stood before the move, 0.7 to 0.8 leg away. Its rig solver lowers her hips until every planted leg reaches its anchor, so she crouched through the turn by up to 110 DIP at 560 DIP. When the turn gave way to walking, the first foot to lift hung from those hips below the floor. A host placement (`MMDBody.rebase`) now drops the kept stance feet as well as the anchors, and the walk plants her feet where the library stands them. A turn in place and a clip's yield keep them, because her feet do not move there.

Headless, without physics, the rig stood 300 frames, was placed 0.75 leg away and given a walk 8 legs off on the same frame, both directions; the control placed her one frame before the goal:

| Rig | Lowest skinned vertex below her standing floor, base → change | Hips lowered by the solver | Contact skate, foot error (units) | Control |
| --- | --- | --- | --- | --- |
| Development (leg 9.71) | 0.28 to 0.30 leg → 0.019 leg | 0.36 to 0.39 leg → 0 | 0.20 to 0.36, 1.4 to 2.3 → 0, 0 | 0.017 leg, unchanged |
| Untuned (leg 9.36) | 0.31 to 0.33 leg → 0.028 leg | 0.39 to 0.42 leg → 0.0006 | 0.19 to 0.39, 1.3 to 2.5 → 0.0001, 0 | 0.028 leg, unchanged |

In the running app on Linux, inside a KWin QA display at 1920 × 1080, each rig walked to the right and to the left edge at 560 DIP. With the cursor resting at that edge, the height then went to 200, 900 and 560 DIP, and each change brought her home and restarted the chase. Every snapshot of the 7 s after a change carried the drawn and skinned extrema and the library's solve, about every 100 ms. "Below standing" is the lowest skinned body vertex minus her settled bottom at that height; the margin is the view's bottom edge minus the lowest drawn row.

| Rig, build | Changes where the solver lowered her hips | Hips lowered | Below standing, worst | Bottom margin, worst |
| --- | --- | --- | --- | --- |
| Development, base (two runs) | 6 of 12 | 0.15 to 0.86 leg | 275 DIP (at 900 DIP), off screen | 0 DIP (canvas edge) |
| Development, change (two runs) | 0 of 12, all 12 planted on the placement frame | 0 | 9.3 DIP | 11 DIP |
| Untuned, base | 3 of 6 | 0.14 to 0.81 leg | 112 DIP (at 560 DIP), off screen | 0 DIP |
| Untuned, change | 0 of 6, all 6 planted on the placement frame | 0.0006 leg | 10.4 DIP | 8 DIP |

With the change, the lowest vertex sat 3 to 16 DIP below the floor row on the development rig and 8 to 33 DIP on the untuned one: the sole reserve and a rolling toe in the turns and steps, as at rest. Where both were on screen, the drawn bottom matched the skinned bottom within 0.9 DIP. `qa:stage handoff` passed `stage-walk-skate` and `stage-handoff` on both rigs, and `pnpm perf:cost check` read ok. Issues 436 and 376 stay open for the integrated recheck and the owner's review.

### Integrated verification on KDE Wayland and macOS (2026-12-19)

[Issue 376](https://github.com/lschneiderny/airi/issues/376) checks the spec's acting, walking and interruptions together at 95ddb973c. Four rigs ran: the development MMD import (leg 9.71 units), an untuned MMD import (leg 9.49 units), AvatarSample A, and an untuned VRM 0.x import without an upper chest. On Linux every live run used a headless KWin session of `pnpm qa:display` at 1920×1080 with one or two outputs, and every run except the `qa:stage handoff` probes added `--private-audio`. The pointer moved through KWin's EIS helper and the replay LLM and replay speech answered. Messages went through the floating chat's composer, except in the two baseline VRM takes, whose classic window has no floating chat and took them through the QA bridge. Only the `qa:stage handoff` probe requests its goals directly. Scores below are in raw model units unless they name legs.

Scores prove direction, size relative to the recipe, release, and detectability above the rig's idle noise. They do not prove naturalness, which only motion review judges.

#### Owner review material

The same 32-second scene ran on each rig: the pointer appears to her right at head height at 2.25 s; a message at 3 s makes her attend and walk toward it, 4.4 to 5.0 legs of measured root travel depending on the rig; a second message at 16 s gets a three-sentence spoken reply with a happy emotion at its start and a nod at its end. A second take of the same scene adds interruptions on 95ddb973c: at 7 s the pointer comes to rest on her mid-walk so she stops short, at 9.5 s and 12 s it moves left and back so she changes her mind, and at 21 s she is poked during the reply. Each take has a full-screen view and a close view that follows her upper body, at full speed, with the app's own audio from the private sink. The comparison side is the #366 baseline, f55c0b675, rerun with the same driver. That baseline's replay speech returned silence, so its takes use the replay speech fixture from e4db3ddca and no other change; its VRM stands in the classic window, because that build could not put a VRM on the desktop stage. Pairs are blind and randomly ordered; the mapping is kept apart from the review folder. The reply is audible on both sides of every pair. In the 12 full-screen takes, the first 10 ms window above the audibility threshold falls 19 ms before to 35 ms after the app's TTS start event, on the first video frame's clock; each close view carries the same audio as its full-screen take.

The owner has not judged these takes. Nothing here is approved.

#### Desktop walking, chat and interruptions on KDE

| Check | MMD | VRM |
| --- | --- | --- |
| Chat opened from the Controls Island | Chat at x 874 to 1394 after attaching; she turned toward it without a walking sample, reported `arrived` 0.30 units from the spot and came to rest 0.08 units from it, 69 px clear of the chat | Chat at x 56 to 576; she reported `arrived` 0.02 units from the spot, clear of the chat |
| Free chat placed with the grip keys to straddle her home (x 688) | Chat x 448 to 968 | Chat x 384 to 904 |
| Automatic return home, about 18.7 s after she settled away from home | Ended inside the chat: her x 503 to 872 | Ended inside the chat: her x 573 to 792 |
| Distant `go_home` from 3.6 legs (MMD) and 2.9 units (VRM), pointer resting | 23 walking samples, `arrived` 0.09 units from home, again inside the chat | 23 walking samples, `arrived` 0.006 units from home, again inside the chat |
| Near `go_home` | Accepted, no walk | Accepted, no walk |
| Distant `come_here` | 9 walking samples, rested 0.03 units from the spot, 71 px clear of the chat; the automatic return home took her away from it 18.7 s later | 9 walking samples, 59 px clear; the same return home 18.6 s later |
| Near `come_here` with the chat at the left edge | Stepped 0.6 leg and rested 68 px clear | Rested 51 px clear |
| Move tools 60 s apart or less | A second `come_here` 45 s after `go_home` was refused as `refractory` (`MOVE_TOOL_REFRACTORY_MS`) | not run |
| Fresh pointer move after an arrival | The chase started at once | The chase started at once |
| Stop walking on the Controls Island during `come_here` | Real pointer presses on MMD stopped her in 1 of 3 runs, the one pressed while she was `starting`. While she walked, the Island moved about 150 px within 0.6 s of the pointer reaching it, and the press landed on the canvas or nowhere. A DOM click on the button stopped her | A press while she was `starting` stopped her short of the goal |
| Repeated short chases (8 pointer moves 1.4 legs to alternate sides) | Development rig: skate and foot error at or under 0.00003 in 303 library frames over 11 goals. Untuned rig: at or under 0.0245 in 439 frames over 14 goals | not run |
| Two outputs: out and back, the refused move, out and back again | Both rigs crossed and returned. A KWin script, loaded before the app and armed while the pointer rests on the bottom pixel row, refused the stage window's move; she held for 10 s and was recovered home, and the next crossing succeeded. On the development rig the physics engine aborted with `abort(OOM)` twice at the hold, and from then on her hair, skirt, coat and tie were gone for the rest of the session. The untuned rig held twice with no error | Both rigs crossed, held through the refusal and crossed again, with no error |
| `qa:stage handoff` and `qa:stage gate` | Both rigs passed `stage-walk-skate` (skate up to 0.0036, foot error up to 0.00005) and `stage-handoff` (largest step back 0.036 and 0.030; last goal 0.055 and 0.052 away) | Both rigs passed: skate and foot error under 0.000004, step back up to 0.011, last goal within 0.001 |

The interrupted owner takes poke her at 21 s: on MMD the poke reaches the mind; on VRM she shows the touch expression and body reaction, but `onVRMInteract` never reports the touch to the mind. In all four interrupted takes the Stop walking button was gone once the pointer reached her: that pointer move ended the cursor chase first, so these takes could not press it.

The library's release, from weight below 1 to zero, held skate at or under 0.043 and foot error at or under 0.027 in 53 releases across the MMD crossing, chat and turn runs. The probe that `qa:stage handoff` writes stops at zero weight, so the second after it was scored from the drivers' diagnostics snapshots. In the second after zero weight, Natural's foot error reached 0.12 to 0.14 on the development rig and 0.06 to 0.12 on the untuned one, and 0.11 to 0.14 in the second after that. Natural's own foot error while she stood idle in the same runs had a median of 0.02 to 0.06 and peaks of 0.11 to 0.23, so this live reading cannot separate a release drift from Natural's standing noise. Headless, Natural's support ball drifts about 0.08 after the release as the heel lowers (issue 429).

#### Speech in the running app on KDE

Each probe sent five replies through the composer, standing still and again while she walked toward the pointer: an emphatic opening ("Wonderful! …"), a sentence with no long words, a longer stressed sentence, the same plain kind with Stop pressed when the first buffer was scheduled, and a plain reply after it.

| Measure | MMD | VRM |
| --- | --- | --- |
| Lead-in on an opening whose first buffer is one stressed word | 0 ms, standing and walking | 150 ms |
| Lead-in on a sentence with no long words (the playback heard 10 stresses in it) | 150 ms standing, 0 ms walking | 150 ms |
| Lead-in on a longer stressed opening | 0 ms | 0 ms |
| From the buffer-ready report to the TTS start notification, with a 150 ms lead-in | 181 to 201 ms | 149 to 162 ms |
| Silence between consecutive speech clips of one reply, on the audio clock | 111 to 161 ms | 1 to 15 ms |
| Stop clicked in the DOM when the first buffer was scheduled, inside a lead-in | Standing idle: no TTS start or end, no caption, silent output, no gesture seen at 1 frame a second | Standing idle, and turning on the spot during a chase: the same |
| The same click with no lead-in (MMD turning during a chase) | Stopped 76 ms after the first sound | not applicable |

In the 12 full-screen owner takes, the estimated audible onset came 19 ms before to 35 ms after the TTS start event. A Stop inside a lead-in while she walks mid-stride was not sampled on either format. The app's speech providers produce buffered clips only, so streamed playback was not checked in the running app; it is covered by the audio and response tests only. Late cues and retiming cannot be driven in the app either; the trial below covers them.

#### Headless trials

`pnpm lab:motion3d trial`, seed 1, `--repeat`, on two pairs: the development MMD rig with AvatarSample A, and the untuned MMD rig with the untuned VRM. Every run replayed every bone transform identically.

| Scene | Result on both pairs |
| --- | --- |
| `performance`, the recipe's 6.8-leg walk with ordinary attention | All 19 checks pass; contact drift 0.0000 leg, arrival error 0.0005 to 0.001 leg, forearm margin at least 0.094 leg |
| `--speech phrases`, `retimed`, `interrupted`, `late` | All 21 checks pass in each. Every stroke on its stress (offset 0.0 ms). Interrupted: the preparing offer was withdrawn before its stroke. Late: a 150 ms lead-in, with 130 ms of the first beat's preparation left out |
| `bow`, `idle` (90 s), a wave while walking, a left-hand wave | All checks pass (14, 19, 16 and 16) |
| A reversal at a heel strike, both feet, delivered just before and just after it, 18 s | 6 of 8 pass all 18 checks, with an overrun of 0.17 to 0.33 leg. Delivered just after the left heel strike, both pairs failed `stride toward the discarded goal 1 > 0`. Issue 441 found this a false failure of the check, not an extra stride: see below. With the 10 s length first used, every reversal run failed arrival, because the walk back had not ended |

#### Reversal during a brake (issue 441)

The trial's old check read only the travel choices made on or after the cue. Delivered one update after the left heel strike of the seed 1 walk to 4.6, the cue came at frame 301, one update after the director had chosen `walk-stop-short-right` at frame 300 for her arrival at the old goal. The check found no stop among the later choices and failed. The final bodies show a brake: the right foot lifts at frame 305 and lands at frame 330 beside the loaded left foot, 0.018 leg behind it, after moving 0.34 leg. The root slows from 0.98 leg a second at the cue to 0.08 at the landing, and a planted pivot stays on its anchor throughout. The cue one update before the strike chooses the same stop at frame 300. Its free step, its landing and its first frame toward the new goal (417) match the late cue frame for frame, so the late cue missed no redirect. The performer does not re-choose during a stop, so the stop was the first feasible step for either cue.

The check now reads the final body after the format's own frame: the first foot planted before the cue update to lift, the foot that carries her, the support pivot at the landing, the free ankle's travel and landing, and the hips' speed along the discarded direction. The step passes when that speed falls to 0.08 leg a second or less after the landing and before the next lift, and stays there until the next step lands: the root stops or turns, and a pause that gives way to more travel toward the old goal does not count. It fails when only the second step checks the root, when neither step does, or when a frame between the cue and the check has no foot on its anchor. The limit stays at zero failed steps, and the cue and strike timing did not change.

`pnpm lab:motion3d trial --repeat` passed all 19 checks on both pairs, the development MMD rig with AvatarSample A and the untuned MMD and VRM imports. It ran before and after both heel strikes on seed 1 (4.6 legs, reversed to -1) and seed 2 (6.8 legs, reversed to 0), plus one cue in mid-swing on each seed. Every repeat replayed identically, contact drift stayed under 1e-5 leg, the leg solve never fell short, and every arrival was within 0.012 leg.

| Cue | First free step on all four bodies | Root at landing, leg/s | Overrun, leg |
| --- | --- | --- | --- |
| Seed 1, left strike, before or after | Brake: right foot closes beside the left at frame 330 | 0.08 | 0.20, 0.17 |
| Seed 1 and 2, right strike, before or after | Brake: left foot closes beside the right at frame 300 | 0.12 | 0.29 to 0.33 |
| Seed 1, mid-swing at 4.3 s | The swinging foot lands, then the same brake as the right strike | 0.12 | 0.58 |
| Seed 2, left strike, before or after, and mid-swing at 4.78 s | Redirect: `walk-turn-right`, the right foot lands 0.24 to 0.29 leg behind the left on its ball, and the root already moves back | -0.11 | 0.30 to 0.66 |

After a brake she stands 0.6 to 0.8 s before her first turn step lifts (frames 330 to 377 on seed 1 left, 300 to 347 on the right strike), because the director waits for the stop's settle to end. Issue 450 shortened that wait: see below.

#### Turning back from a brake (issue 450)

A stop, or a brake turn, that leaves her goal behind her no longer plays its whole settle before the turn that answers the goal. The library lists one more exit on these tracks, the first frame after her hips come over the middle of her feet: 0.7 s into a stop (the key at 0.68 s, after the free foot has landed flat and as the trunk overshoots forward) and 0.8 s into a brake turn. The performer hands over there when the goal lies 0.2 leg or more from where the stop would leave her and more than 75° off her heading, or at once when such a goal comes after that exit. A stop that arrives, one that leaves her goal ahead of her for a short step, and one whose goal is withdrawn still play to their end. At the early exit only the foot that landed may anchor what comes next, so the turn pivots on it and her weight carries on across onto it; the foot that braked steps first. Only a turn on the spot takes over there; a goal that the matcher answers with a walk start, such as one far off to her side, waits for the settle, though the seeded draws of the turn it passed over can change what she picks after it.

Earlier exits were tried in memory on the development MMD rig and AvatarSample A. Handing over as soon as the landed foot is flat (0.567 s) lifts the next foot 8 frames sooner again, but her hips stand less far over the support foot when it lifts: 0.091 against 0.102 of half the foot spacing after a stop, and 0.063 against 0.090 after a brake turn, where they crossed the midline one frame before the lift. At the exit chosen, the share at the lift equals the full settle's in every scene below.

On the reference body, every reversal scene of the trial matrix at 60 Hz, before and after (frames):

| Cue | First visible change | Brake chosen | Free foot lifts, lands | Turn takes over | Hips cross the midline | Next foot lifts | Hips first travel back |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Seed 1, left strike, before (299) or after (301) | 311, 312 | 300 | 305, 330 | 366 → 342 | 339 → 339 | 377 → 353 | 417 → 393 |
| Seed 1 and 2, right strike, before (269) or after (271), and seed 1 mid-swing (257) | 262 to 272 | 270 or 271 | 275, 300 | 336 → 312 | 342 → 318 | 347 → 323 | 387 → 363 |
| Seed 2, left strike, before (301) or after (303), and mid-swing (286) | 286 to 304 | 302 or 303, `walk-turn-right` | 307, 340 | 368 → 350 | 373 → 355 | 379 → 361 | 341, unchanged |

The first visible change, the first frame whose pose departs from the same walk without the cue, and the free step itself did not move. The next lift comes 0.4 s sooner after a stop and 0.3 s sooner after a brake turn.

`pnpm lab:motion3d trial --repeat` ran the 20 reversal scenes of issue 441 (both heels before and after, and mid-swing, on seeds 1 and 2) on both pairs, the development MMD rig with AvatarSample A and the untuned MMD and VRM imports, at the base and with the change. Every run passed all 19 checks and replayed identically. On all four bodies the first free step, its landing, contact drift (under 1e-5 leg) and the forearm margins are unchanged; the next lift and the first travel back move as in the table. Later in some runs the walk back draws a different stride style, because the turn at the exit is chosen from fewer candidates and the seeded draws that follow shift: arrival error lies between 0.0053 and 0.0112 leg, against 0.0033 to 0.0113 at the base, and on seed 1 a run's largest root speed step moves between 0.353 and 0.392 leg a second, either way, while the largest of any run stays 0.424. Across the hand-over itself, on the development MMD rig and AvatarSample A, the largest frame-to-frame change of hip velocity rises from 0.072 to 0.082 leg a second, of the chest from 0.11 to 0.16 (MMD) and 0.19 (VRM), and of a hand from 0.15 to 0.17, all under the walk's own (0.28, 0.27 to 0.28 and 0.55 to 2.4).

Walks without a reversal behind her are unchanged in every run measured: 456 performer runs (seeds 1 to 8, three rest phases, goals from -6 to 8 leg lengths, goals off the line, a facing turn after arrival, a walk withdrawn mid-way, and goals moved on ahead or by 0.1 leg) replayed every frame identically with and without the new exits. Around the hand-over, a newer goal during the turn wins (she ended 0.002 leg from it), Stop walking before the exit leaves the stop to settle and Stop walking during the turn leaves her at rest with no restart, two reversals before the exit take the newest, and a goal behind her after an arriving stop's exit hands over on that update. A drag places her with a new performer, so nothing carries over. On stage travel with the reference body (seeds 1 to 3, eight starting headings, four depths, goals from -3 to 3 leg lengths, 576 runs), no stop hands over early to a goal still ahead of her; before the heading rule, 10 short corrections cut their settle to a forward step at 0.7 s.

In the running app on KDE, the pointer led her away and then swept back past her mid-walk, on the development MMD rig after a touch and on AvatarSample A after a message from the floating chat. In every real mid-walk reversal she went from stopping to turning 0.55 to 0.82 s into the stop, read from diagnostics snapshots about 0.1 s apart, while the stops that ended her walks back took 1.06 to 1.15 s; on MMD contact skate peaked at 0.0115 and foot error at 0.0047 model units (leg 9.71). On two outputs, `qa:stage handoff` passed `stage-handoff` and `stage-walk-skate` on both formats: the largest step back was 0.030 units on MMD and 0.008 m on VRM.

#### Offline, assets, cost and memory on KDE

- Every page target of the app requested only `http://localhost`, `http://127.0.0.1` and `data:` URLs during the speech probes. The main process's requests were not captured.
- `pnpm check:bundle` passed: the main window loads 199 chunks (13.39 MB) at startup; three, three-mmd, three-vrm, Tres and the motion library load only on demand; the build holds no motion data file; and none of its 953 renderer chunks contains the motion QA bridge.
- A file placed in `packages/motion-library/library/v1` without a manifest entry failed `scripts/dev-tools/recorded-motion.test.ts` ("is in the motion library but not listed in its manifest"); with it removed, all 7 tests passed.
- The development MMD rig rendered at about 33 frames a second in the QA display; the untuned MMD rig and both VRM rigs rendered at 60. In the 8 owner takes that logged frames, no frame took longer than 67 ms except one of 117 ms on the untuned VRM at the second message.
- The QA display's processes held 3.7 to 6.3 GB resident and the stage page's heap 0.28 to 0.98 GB at the start and end of each probe. The largest change within one probe was a heap growth of 91 MB on the development MMD rig over four replies.

#### macOS (2026-12-19, reported on the issue)

On 95ddb973c both formats passed real near and far Come here, Go home, mid-stride replacement, short and facing-away arrivals, Stop walking, drag, at least 5 s idle after a drag, a message that keeps her journey, and a stationary cursor. Held-goal cancellation and Stop clip passed, with a valid resume on MMD after 629.6 ms. Distant end and settled errors were 0.108 and 0.074 units on MMD against 2.428 before, and 0.0168 and 0.0087 on VRM against 0.1935. Both formats failed the automatic return home about 20 s after an arrival into an unchanged free chat straddling x 688 ([issue 431](https://github.com/lschneiderny/airi/issues/431)). The strict MMD foot gate failed in 3 of 3 sessions: the worst, clip-free repeated short approaches, read 2.799 skate and 2.828 heel drift with a visible lean, and a release read 4.524 drift at weight 0.0015 with no reach deficit and a walking ball of 0.502 ([issue 430](https://github.com/lschneiderny/airi/issues/430)); VRM passed under 0.000003. The MMD stationary arm passed. Stage work had a p95 of 4.4 to 4.5 ms against a 4 ms budget; the VRM meter recorded no frames. On the Mac the audio context stayed suspended from the start, three WebAudio errors came in each of five sessions, native CoreAudio output discovery timed out after 80 s, and the audio clock never advanced in 665 stage observations, so playback, its lead-in and its cancellation are unverified on macOS. There is no native fresh-cursor check and no paired verdict.

#### Open

- The owner's verdict on the blind takes.
- On KDE, a refused display move destroyed the development MMD rig's physics for the rest of the session (`abort(OOM)` in the Ammo heap at the hold). [Issue 440](https://github.com/lschneiderny/airi/issues/440) traced it to the reset that brings her home: Ammo's reset wrote each hair and cloth body's new place while the body was still dynamic, so Bullet swept its bounds from where she had walked to her home and paired the bodies along the whole jump. The reset completed with heap use at 18.5 MiB, the next update raised use to the fixed 64 MiB limit, and the update after it threw `abort(OOM)`. Updates kept throwing, including after a second reset during the next crossing. A physics reset far from her last place can exhaust it the same way, so a resize that teleports her home may too; that is not verified. The same two walk cycles with no refusal stayed at 18.4 MiB with no reset. A dependency patch now makes each body kinematic before the reset moves it (`patches/README.md`). On 2026-12-19, in the two-output KWin session, the development rig went through two refused moves per cycle over two cycles, with one reset per refused move. Its heap peaked at 18.3 MiB, every update succeeded, and she crossed again after each recovery with her hair and clothes drawn. The untuned rig ran the same at 11.2 MiB, AvatarSample A crossed, held and crossed again with no error, and all three passed `stage-walk-skate` and `stage-handoff`. The resize from issue 439 was not rerun.
- On KDE with MMD, Stop walking on the Controls Island misses while she walks, because the Island does not hold still under the pointer. On VRM only a press while she was `starting` was tried. [Issue 442](https://github.com/lschneiderny/airi/issues/442) fixed this (below); the macOS recheck stays with issue 376.
- Both formats' automatic return home ended inside a free chat that straddles her home ([issue 431](https://github.com/lschneiderny/airi/issues/431); its fix above landed after these runs). An explicit `go_home` also walked her into that chat; the fix leaves an explicit request as asked.
- After a distant `come_here` to a chat at the right edge, nowhere near her home, the ordinary automatic return home started about 19 s after she settled beside the chat.
- The strict MMD foot gate failed on macOS ([issue 430](https://github.com/lschneiderny/airi/issues/430)), and the KDE replay of that route failed on the same base (above). Pull request 435 fixed it after these runs; the macOS rerun is open. The KDE gates and short chases in this section used other routes and passed.
- On MMD an emphatic opening gets no lead-in, while a level sentence gets the full 150 ms, and consecutive speech clips play with 111 to 161 ms of silence between them (1 to 15 ms on VRM). [Issue 443](#speech-gaps-and-the-opening-lead-in-2026-12-19) removed the silence and traced the missing lead-in to the emotion gesture that holds her body.
- VRM touch did not reach the mind. [Issue 444](#vrm-touch-through-the-mind-2026-12-19) routes it there; the integrated recheck is open.
- Playback on macOS, streamed playback in the app, and late cues and retiming in the app are unverified. Release after zero weight on KDE cannot be told from Natural's standing noise. The 6.8-leg walk of the recipe does not fit across one 1920 DIP display on the VRM rigs, so the uninterrupted owner takes at 95ddb973c walk 4.4 to 5.0 legs.
- A reversal delivered just after a heel strike was a false failure of the trial's check (issue 441). Live app reversals remain open here.
- Not run from the issue's checks: the clothing clearance sweep of issues 404 and 405 with the integrated performer, the speech frame cost against the increase accepted in issue 405, live penetration and layering checks, velocity jumps, and the owner's look at whether the two-handed offer reads as a shrug on VRM.
- These results are for 95ddb973c. The fixes for issues 430, 431 and 435 landed after them, and issues 436 and 437 are open. Once those land and the defects above are repaired, the affected checks run again, together with a full-body clip taking over during turns, projected placement and repeated approaches.

### Natural's stance between repeated walks on MMD (2026-12-19)

[Issue 437](https://github.com/lschneiderny/airi/issues/437): after the depth fix of issue 430, the same trace run four times (40 walks) still left her on her toes at rest with her legs at full reach, and launches from that stance broke the moving gates. Headless, the fault needs the viewer straight ahead of her, so each arrival facing leaves her turned from home and Natural turns her back. It starts at the first walk, not after 33, and has two causes:

- Natural kept shifting her weight while library travel carried her legs, so her free heel was already lifted about its ball when travel handed a planted heel back. The hand-back keeps that heel where it stands, so the foot turned toe-down about it, its ball sank 0.15 units through the floor, and the leg could not reach the flat anchor planted there. The performer now takes `feetCarried` and centres her weight while another writer carries her feet, as it does through a turn; the free heel rises with her next weight shift after the hand-back.
- MMD's foot stage summed Natural's turn steps into a planned yaw that only the generated gait reset. Library travel hands her facing to the root, so after a few walks that ended facing away, her next turn set each foot down far from her hips: 135° after 23 walks, with legs too twisted to reach and heels standing up to 2.3 units. A rebase or a hand-back in place now resets it.

Headless, the trace four times with the viewer straight ahead, 60 Hz, physics, seed 1, 4 s rests:

| Check | Development rig, base 9e00d56d6 | Change | Untuned rig, base | Change |
| --- | --- | --- | --- | --- |
| Walks arrived | 40 of 40 | 40 of 40 | 40 of 40 | 40 of 40 |
| Moving skate, worst walk | 0.037 | 0.0001 | 0.043 | 0.0008 |
| Moving foot error, worst walk | 0.127 | 0.0046 | 0.186 | 0.032 |
| Walks over 0.05 moving error | 4 | 0 | 7 | 0 |
| Release foot error, worst walk | 0.0041 | 0.0017 | 0.0025 | 0.0010 |
| Resting foot error, worst walk | 0.448 | 0.000 | 0.464 | 0.001 |

In the running app on Linux, inside a KWin QA display, the issue 430 session four times (chat opened from the Controls Island, moved by its grip, Come here, then eight moves with the chat closed and reopened; automatic returns):

| Check | Development rig, base | Change | Untuned rig, base | Change |
| --- | --- | --- | --- | --- |
| Walks | 16 | 22 | 33 | 38 |
| Moving foot error, worst walk | 0.0010 | 0.0026 | 0.234 | 0.0048 |
| Release foot error, worst walk | 0.038 | 0.0052 | 0.843 | 0.0011 |
| Resting foot error, worst walk | 0.526 | 0.140 | 1.213 | 0.125 |

`qa:motion3d diff` printed IDENTICAL for `idle` and `performance` and DIFFERENT for `walk` from 10.5 s: library travel now stands her centred while it carries her, so her hips sit up to 0.81 units from where they were, and the right upper leg turns up to 15°. `lab:motion3d gate` gave the walk run the same verdicts at base and change; its one failure, the head spike rate, was 11.8 and is 12.2 per minute.

Open: in the running app she rests with a foot error of about 0.1 units on one leg even without walking. A two-minute idle session reached 0.123, with 30% of frames over 0.05, and the issue 430 runs show the same floor. The ankle misses its IK goal while the goal stands within the leg's length, so the solve does not converge. Headless runs with 20 s rests at 60 Hz and 30 Hz stayed under 0.031 because they attached library travel but not the standing library; [issue 448](https://github.com/lschneiderny/airi/issues/448), below, found and fixed the cause. The owner has not watched the runs; the macOS rerun is issue 376.

### Standing library and leg IK on MMD (2026-12-19)

[Issue 448](https://github.com/lschneiderny/airi/issues/448): with the standing library attached, a resting ankle stayed up to 0.17 units off its IK target while the target stood well inside the leg's reach. The headless issue 437 trace had attached library travel only, so it missed this. The foot stage seeded each knee and aimed each leg from the hips it had planned the feet from. Then the `library` stage moved and turned the hips, and CCD started from a stale seed and converged on a knee that was too straight. At the worst frame of the issue's reproduction, the hip-to-target distance was 0.975 of the leg's length, and the ankle sat 0.077 below its target. Running the leg seed after the library removed the error, and Bullet on or off gave the same values. Foot contact now plans the feet and moves the pelvis in `foot-contact`, as before, and a new `foot-seat` stage after `library` seeds, aims and writes the leg IK goals from the hips as they are posed in the end. The pelvis, trunk and head paths are bit-identical to before. Only the legs and feet move.

Headless, development and untuned rigs, 60 Hz, seed 1, viewer straight ahead:

| Check | Development rig, base 95abb5b12 | Change | Untuned rig, base | Change |
| --- | --- | --- | --- | --- |
| Issue reproduction, 14 s scored, standing library on: peak ankle error | 0.0779 | 0.00018 | not run | not run |
| Same, frames over 0.05 of 840 | 137 | 0 | not run | not run |
| Same, peak contact skate | 0.0029 | 0.0000012 | not run | not run |
| Same with the standing library off | 0.00017 | 0.00017 (identical) | not run | not run |
| The issue 437 trace four times (40 walks), both libraries: rest frames over 0.05 of 9,600 | 3,958 | 0 | 3,948 | 0 |
| Same, peak rest error | 0.140 | 0.00027 | 0.174 | 0.0014 |
| Same, worst moving error | 0.0001 | 0.0001 | 0.0172 | 0.0001 |
| Same, walks arrived | 40 | 40 | 40 | 40 |

`qa:motion3d diff` of `idle`, `idle-drive`, `speak`, `touch` and `walk` printed IDENTICAL for `root`, `channels` and `events` and DIFFERENT for `rot` from 1.5 s, when the library takes her standing. The largest difference is 7 to 8 degrees, in a lower leg. `lab:motion3d gate` verdicts are unchanged.

In the running app on Linux, inside a KWin QA display, each rig held a 120 s idle and walked one issue 430 cycle (chat moved by its grip, Come here, then eight moves with the chat closed and reopened), at base and with the change. The library held her standing fully for 77% to 90% of the resting samples. No resting sample on any run exceeded 0.05, at base or with the change: the resting error peaked at 0.0128 (base) and 0.0002 (change) in the development rig's idle, and at 0.0005 and 0.0003 in its walks; on the untuned rig it peaked at 0.0011 in both idles and 0.0013 and 0.0014 in the walks. Moving error peaked at 0.0053 (base) and 0.0013 (change) on the untuned rig and at 0 on the development rig. These sessions did not reproduce the earlier live floor of about 0.1, so the live runs show no regression but do not show the fix itself.

Open: the owner has not watched the change. The ticket's integrated rechecks run under issue 376.

### Hand-back after a full-body clip on MMD (2026-12-19)

[Issue 463](https://github.com/lschneiderny/airi/issues/463): on macOS, after a full-body clip, a walk held under it and Stop clip, the next release slid both heels 0.45 and 0.70 units in one frame, and a later release 0.66. Natural's foot contact does not plan while library travel holds her legs, and its contact weights stood still with it. A clip that owns the legs ducks those weights to 0, and the held walk took her legs in the frame the clip stopped, before the weights came back. At the next hand-back each leg IK target blended from the mixer's IK bones, near her bind stance beside the root, toward the held heel while the weights eased back in. While travel holds her legs the weights now take the weights the frame's clips and switches ask for (`MMDFootContact.hold`). They take them at once rather than over the usual 0.3 s, because a goal already within the arrival tolerance can hand the legs back a frame after the walk took them, and an eased weight then still slid her heels 0.025 on the test fixture.

| Check | Base 6db6b0cb8 | Change |
| --- | --- | --- |
| Live, KDE QA display, 9.7-unit development rig: release after clip, held walk, Stop clip (two rounds) | skate 0.60 and 0.64, error 0.31 and 0.52 | 0.0079 and 0.0018, error 0.0033 and 0.0037 |
| Live, untuned rig, same route (two rounds) | skate 1.01, error 0.77 (one round; the second was refused as refractory) | 0.0006 and 0.0058, error 0.0019 and 0.0018 |
| Live, release of the short approach before each clip | 0.013 to 0.015 | 0.0010 to 0.0095 |
| Headless, two real rigs, a VMD with leg IK tracks: 60 Hz, 30 Hz, a 0.3 s fade, physics, and a new goal one frame into the release | 0.90 to 0.96 on the development rig, 0.24 to 0.25 on the untuned rig, and again at the release after the new goal | 0.0002 to 0.0006 skate, at most 0.0030 error |

In the two-output KWin session the change passed `stage-walk-skate` (at most 0.00007 skate and error) and `stage-handoff` (largest step back 0.029 and 0.031) on both rigs. The release of the clean prefix was 0.0002 skate headless on both builds. The standing ankle error after a drag (0.070 on macOS) did not reproduce: after two drags of 260 DIP each in the same live session, the standing error peaked at 0.014 on the development rig and settled to 0.0002 within 1.5 s, and stayed at 0.0003 on the untuned rig. The drag was not measured on the base. A walk held under a clip that ducks only the lower body, which leaves the gait on, was not tried. The macOS repeat runs under issue 376.

### Standing reach after the library lets go on MMD (2026-12-19)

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

### Stop walking under the pointer on KDE (2026-12-19)

[Issue 442](https://github.com/lschneiderny/airi/issues/442): on KDE, a pointer aimed at Stop walking during a distant Come here or Go home rarely caught it. The Island rides on her top edge at her walking speed, 270 to 350 DIP/s, and held still only once the pointer was on it, so a move aimed at the button ended where the button had been. When the pointer did rest on it, KWin sometimes reported that the pointer had left the stage window; the Island's hover then read outside until the pointer moved, click-through released the window, and the press reached the desktop. A walk that ended under a resting pointer removed Stop walking and slid Chat under the press.

The desktop page now decides the hold in its frame loop from the host cursor (`resolveControlsHold`): the Island stays where it is while the cursor is within 64 DIP of it, and for 250 ms after it leaves. The window keeps the pointer while the host cursor is on the Island, whatever its hover says. Stop walking stays on a held Island after the walk ends and goes when the hold ends, and only MMD and VRM offer it. A new display or work area drops the hold. The Island is measured before the cursor first comes near her, and the approach check widens her rect by its size, so an Island wider than she is holds as well; at the 200 DIP minimum height the Island stayed inside her rect on MMD and stuck out 16 DIP below her feet on VRM, off the bottom of the screen.

In the running app on Linux, inside a KWin QA display, with the actual pointer through KWin's EIS: the cursor chase or a grip drag puts her far from the request's goal, the driver waits for Come here or Go home to start the walk, aims at Stop walking with a lead for its speed, corrects until the pointer rests on it, and presses there. Base results are from before the rebase onto the orthographic stage; change results are from the final code:

| Check | Base e3245dae3 | Change |
| --- | --- | --- |
| MMD, 1x | 1 of 3 presses stopped her; twice the pointer reached the button only as the walk ended and the press passed through | Mid-stride, while walking: right 1, left 1. One more press stopped her while she was already braking |
| VRM, 1x | 0 of 2: the Island slid 221 DIP from under the resting pointer once; once it held, but the press passed through | Mid-stride: right 2, left 1. One more while braking |
| MMD, 1.5x scale | not run | Mid-stride: right 1, left 1. Three more while braking, after a driver that waited 1.1 s between resting and pressing |
| VRM, 1.5x scale | not run | Mid-stride: right 1, left 1. One more while braking, and one on an Island still held after she arrived |
| MMD, a bow holds Come here | not run | The held goal dropped and the bow played on; Stop clip then ended the bow and started nothing |
| Pointer 40 DIP beside or above the Island, MMD and VRM 1x | not run | The Island held; the press passed through; she walked on; the Island followed her again after the pointer left |

No press missed while she walked. After every stop the goal was gone at the next probe, she braked and turned to rest within 4 s, no goal returned within 4 s, and the next request walked her. No walk started with a step the wrong way. Sixteen trials started no walk and were not counted: the goal was where she already stood, because the attached chat now sits beside her home and Come here stops at its near side, or a grip drag meant to move her home started under the chat. One narrow trial aimed the pointer off the screen and stopped the driver. VRM has no exposed action, so no user path holds a VRM walk.

Open: an attached floating chat stays above the stage window, so a walk under it hides Stop walking from the pointer, and a grip drag that starts under it does not reach her. A reversal at the start of a walk still carries her up to 9 units the old way (issue 441).

### VRM touch through the mind (2026-12-19)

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

### Work-area changes during desktop travel (2026-12-19)

[Issue 464](https://github.com/lschneiderny/airi/issues/464): on macOS the bundled VRM jumped home twice when the floor moved by 3 DIP, once in the middle of her arrival turn, and the jump left her under a free chat. The desktop stage page placed her at home on every new stage row, and any work-area change gives a new row. Main also bound the stage window to the home display on every display event, so on a display she had walked to the same change sent the window, and then her, home.

A new row now leaves her alone when every display keeps its id, order, origin and scale on the world x axis, no ground line shrinks, and her root is within reach (`rowKeepsRoot` in `@proj-airi/stage-shared/stage-world`). Her walk, goal, physics and performer carry on; the scenes take the new camera, and her placement, hit testing and the chat's clearance follow it. A display that arrives or leaves, a moved x axis, a new drawn size (including a work area short enough to cap her height), a shorter ground line, where a goal may lie beyond the new end, or a place out of reach still places her at home on the display the window covers. On `display-metrics-changed` main keeps the stage display while it is connected and resizes the window with its work area; added and removed displays still bring the window home.

In the running app on Linux, inside a two-output KWin QA display, a custom mode moved one output's height between 1080 and 1077 DIP, as the macOS floor did. Samples every 100 ms:

| Check | Base 6db6b0cb8 | Change |
| --- | --- | --- |
| At rest away from home | MMD jumped from 45.83 to home 24.02; VRM from 3.82 to 1.94 m | Stayed: MMD 45.94, VRM 3.83 to 3.84 |
| Mid-walk toward home | MMD jumped from 33.19 to home and dropped the goal; VRM goal ended `placed` | Walked on and arrived: MMD 23.995, VRM `arrived` 0.003 m |
| Stopping and the arrival turn | MMD from 44.55 to home; VRM from 3.68 m to home | Settled at the goal: MMD 0.115 away, VRM `arrived` 0.006 m |
| At rest on the other display | Window went home and she with it: MMD 119.22 to 24.02, VRM 9.19 to 1.94 m | Stayed on that display: MMD 118.76, VRM 9.16 to 9.21 m, then walked back |
| That display narrowed to 1400 DIP | not run | Placed at that display's reachable home: MMD 119.27 to 110.56, VRM 9.16 to 8.25 m |
| A free chat over home, she rests away from it, the floor moves and back, then 30 s | Placed home under the chat: her whole width inside it (MMD 369 DIP, VRM 212 DIP), and there 30 s later | Stayed beside it, 0 DIP inside, no walk home in 30 s; the chat still counted as covering home, and her home rectangle followed the floor (MMD y 494 to 491 to 494) |

`stage-handoff` and `stage-walk-skate` passed on both formats in the same session, and `qa:motion3d diff` of `walk`, `idle` and `performance` printed IDENTICAL between the base and the change.

The chat was opened from the Controls Island and moved over her home with its grip's arrow keys; its rectangle and the covering test were read from the stage page.

Open: any narrower display, and a wider display with a neighbour on its right, still place her at home. A metrics change during a crossing still ends the move as refused, as on the base, and the hand-off then holds. The macOS rerun belongs to issue 376.

### MMD desktop walking cost (2026-12-20)

[Issue 477](https://github.com/lschneiderny/airi/issues/477): on macOS at a4819f0e3 the locomotion stage took 1.8 to 2.2 ms at p95 while the MMD rig walked on the desktop stage, against 0.7 to 0.8 ms at idle, and the AIRI stage sum reached 5.0 ms against the 4 ms reference. That stage runs `MMDBody.advance` and `MMDLibraryTravel.apply`. Issue 476 owns the VRM measurement and the paired stage gate.

A throwaway headless harness drove library travel, which the `qa:motion3d` scenarios do not run, on the development rig (1,117 bones) and the untuned rig (580 bones). It ran one fixed journey at 60 Hz with physics: a walk, a reversal mid-walk, a stop, a new walk started during the release, a second walk, arrival and rest. It timed each call and counted world-matrix multiplications. On the development rig, a walking frame cost about 7,600 multiplications in the locomotion stage against none from travel at idle, which is about seven passes over the whole skeleton. `apply` updated every bone below each bone it wrote, after each write, about 4.8 passes. `advance` then refreshed the whole model again after the host's `setPose` had done so. The library performer's own step (`travel.step`, matching, the rig solve and pose composition) took about 0.12 ms with no single redundant part, and the performer ticks inside `advance` cost the same at idle and walking.

`apply` now updates each written bone alone. Every write reads its parent through `getWorldQuaternion`, which brings that bone's ancestors up to date, and one pass from the written bones that no other written bone holds updates everything below them at the end. While the library takes her legs from a stance, the planted-leg re-solve still updates each leg's bones after it turns them. `MMDBodyRoot` now states that `setPose` leaves the world matrices of the model and every bone up to date. All three hosts already did, so the body no longer refreshes them a second time. The stage boundaries, measurements and limits are unchanged.

| Check | Base 725119641 | Change |
| --- | --- | --- |
| Posed (before IK and physics) and final bone matrices, every frame of the harness journey, both rigs | reference | bit-identical |
| Locomotion stage multiplications per walking frame, development rig | 7,601 | 2,491 |
| `apply` walking mean, development rig (3 interleaved runs each, loaded host) | 0.415 to 0.425 ms | 0.141 to 0.159 ms |
| `followLibrary` walking mean, development rig | 0.169 to 0.171 ms | 0.084 to 0.096 ms |
| Locomotion stage walking mean, development rig | 1.24 to 1.32 ms | 0.88 to 1.02 ms |
| Locomotion stage walking mean, untuned rig | 0.91 to 0.98 ms | 0.68 to 0.89 ms |
| Locomotion stage idle mean, both rigs | 0.51 to 0.68 ms | 0.49 to 0.68 ms |
| `qa:motion3d diff`, 8 scenarios on the development rig and 3 on the untuned rig | | 11 of 11 IDENTICAL |
| `qa:stage handoff` in a two-output KWin session: `stage-walk-skate` and `stage-handoff` | PASS on both rigs. Walking skate and foot error at most 0.000043 and 0.000045; largest step back 0.033 | PASS on both rigs in 3 runs. Skate and foot error at most 0.000043 and 0.000040, except one snapshot of 0.0018 at the start of a turn in the first development-rig run, which a repeat did not show; largest step back 0.030 |

The harness timings are Node on a host that other sessions loaded. They rank the calls but do not predict the Mac's numbers. The harness measured no eye lead or foot contact separately: those read from the bone matrices, which did not change.

Open: the quiet macOS repeat with the app's meter alone, which says whether all three walking interactions now stay under 4 ms; no live frame timing was taken on Linux. Physics stays outside the AIRI sum and unchanged. The generated gait also lost the second refresh; its scenarios printed IDENTICAL. Reversal, release and a restart during release were driven only headless; the live runs covered the hand-off journey.

### MMD standing library cost (2026-12-20)

[Issue 477](https://github.com/lschneiderny/airi/issues/477), second step. On macOS at 14d392800, six matched Come here walks gave AIRI sums of 4.1, 3.8 and 4.00000006 ms when the standing library held the full share at the start, against 3.5, 3.6 and 3.7 ms at zero share. The library stage p95 was 0.6 against 0.2 ms, the median locomotion p95 was 1.4 ms in both groups, and the per-frame library mean before the request was 0.637 against 0.131 ms. An earlier retest at 4378518ab read 3.4 and 3.5 ms at idle, 4.0, 4.7 and 3.5 ms for Come here, 3.8 ms for both Open chat runs and 4.0 ms for both Go home runs, where each 4.0 was 4.000000059604645 ms before rounding. Physics p95 there was 25.5 to 27.3 ms and stays outside the AIRI sum.

A throwaway harness ran the `library` stage, which calls `createMMDLibraryBody.run`, alongside library travel on both rigs for 1,900 frames at 60 Hz with physics: standing at full share, speech, two waves, a nod, cursor attention, fades in and out of the share, a walk started at full share with the legs held, a reversal, a stop, a restart during the release, arrival and rest. On the development rig at full share the stage took about 0.58 ms and 7,246 world-matrix multiplications, against 0.12 ms and 1,127 at zero share. `layer` and the rig solve took 0.43 ms of that, the rig solve alone 0.03 ms, and the attention point conversion 0.075 ms at every share. `layer` refreshed the whole model at its start, the subtree under each bone after writing it, and the hips translator's subtree twice, about 5.5 passes over the skeleton in each frame, on top of the full refresh in the attention point conversion. The library performer's step took about 0.06 ms and has no redundant part.

`run` now refreshes the whole model once, after its last write, in the frames where it read an attention point or ran its layer; the old code refreshed it at least once in exactly those frames. Each write reads its parent through `getWorldQuaternion` or `translate`, which bring that bone's ancestors up to date, so the writes in between need no refresh. The public `toLibrary`, which the wave target calls outside the frame, keeps its own refresh. Ownership, stage boundaries, measurements and limits are unchanged.

| Check | Base 14d392800 | Change |
| --- | --- | --- |
| Posed (before IK and physics) and final bone matrices, every frame of the harness journey, both rigs | reference | bit-identical |
| Library stage multiplications per full-share frame, development rig / untuned rig | 7,246 / 3,711 | 1,292 / 755 |
| Library stage full-share mean, development rig (3 interleaved runs each, loaded host) | 0.583 to 0.591 ms | 0.200 to 0.206 ms |
| Library stage full-share p95, development rig | 0.655 to 0.659 ms | 0.230 to 0.263 ms |
| Library stage mixed-share mean, development rig | 0.605 to 0.622 ms | 0.231 to 0.249 ms |
| Library stage full-share mean, untuned rig | 0.363 to 0.372 ms | 0.160 to 0.164 ms |
| Library stage walking p95, development rig / untuned rig | 0.399 to 0.416 / 0.256 to 0.260 ms | 0.181 to 0.182 / 0.142 to 0.148 ms |
| Library stage zero-share mean, both rigs | 0.12 / 0.09 ms | unchanged |
| `qa:motion3d diff`, 8 scenarios on the development rig and 3 on the untuned rig | | 11 of 11 IDENTICAL |
| `qa:stage handoff` in a two-output KWin session: `stage-walk-skate` and `stage-handoff` | PASS on both rigs. Skate and foot error at most 0.000043 and 0.000051; largest step back 0.031 | PASS on both rigs. Skate and foot error at most 0.000043 and 0.000047; largest step back 0.040 in the first development-rig run, 0.031 in its repeat, and 0.030 on the untuned rig |

The harness timings are Node on a host that other sessions loaded. They rank the calls but do not predict the Mac's numbers; the Mac's per-frame means before the request, 0.637 and 0.131 ms, match the harness's 0.58 and 0.12 ms closely.

Open: the quiet macOS repeat of the matched Come here pairs, which says whether the full-share starts now stay under 4 ms. Locomotion p95 still reaches 1.4 ms there and is the largest remaining stage.

### VRM frame measurement on both hosts (2026-12-20)

[Issue 476](https://github.com/lschneiderny/airi/issues/476): `qa:stage measure` had no VRM numbers. Nothing fed VRM frames into the motion diagnostics' frame metrics, the window stage published no VRM snapshots, its VRM hit test reported no readback, and on Linux the tool moved a CDP pointer, which never reaches the hit test.

The VRM model now takes a frame meter and, only while a measurement runs, times its steps at the boundaries the runtime trace already used. `vrm.travel` and `vrm.motion` cover Natural's travel, posing and attention; the three-vrm steps and `render` count as renderer internals. Both hosts measure through `SceneFrameMeter`, which gives each shown model new metrics, so a rig switch or an unload ends a running measurement without a result. The window stage's VRM hit test reports each render-target read. On Linux inside a KWin QA display, `measure` circles the real pointer through KWin's EIS, and it rejects a run with no frames, no stages, no readback, a model change, or no running snapshot. `measure --pairs --model <model>` imports the model on a fresh profile for each run; the [QA tools README](../../../packages/qa-tools/README.md#stage-gates) has the recipe.

On 2026-12-20 at 81ba413c8, in a one-output KWin QA display at 1920×1080 with private audio, `qa:stage measure --pairs 3 --seconds 60 --settle 10` measured the bundled AvatarSample A and, as the control, the development MMD rig. Every run moved the real pointer through KWin's EIS (`load.pointer.method` `kwin`), and `qa:stage gate` passed `stage-frame-budget` on both:

| Check (limit) | VRM, AvatarSample A | MMD control |
| --- | --- | --- |
| Complete runs | 6 of 6 | 6 of 6 |
| Desktop p95 AIRI stages (≤ 4 ms) | 2.7, 2.7, 2.6 ms | 3.6, 3.5, 3.6 ms |
| Median desktop/window FPS (≥ 0.9) | 0.9947 (window 39.95 to 40.16 fps) | 1.151 (window 40.25 to 43.46 fps) |
| Desktop readback mean (≤ 1 ms) | 0.063 to 0.067 ms | 0.115 to 0.121 ms |
| Median desktop max − window max (≤ 1 ms) | −10.1 ms | −0.3 ms |
| Window readback mean, max | 3.66 to 4.78 ms, up to 16.7 ms | 0.123 to 0.136 ms, up to 3.1 ms |

On VRM the largest AIRI step is `vrm.travel` on the desktop, at a p95 of 1.4 to 1.5 ms, then `vrm.motion` at 0.9 to 1.1 ms on both hosts; `render` reads 0.9 to 1.0 ms and `three-vrm.springBone` 0.3 to 0.4 ms. The gate does not judge the window's readback. The window VRM hit test renders the whole scene into its own target and reads it back synchronously, so it costs about 30 times the MMD window's read, and its longest read took 16.7 ms. The headless `idle`, `walk` and `performance` runs were IDENTICAL between the base and the change, and `pnpm perf:cost check` read `ok`.

The 1-minute load average stayed between 2.7 and 4.4 during the measured runs, and a Linux run is never marked invalid for it. An earlier attempt on the same commit completed only window pairs 2 and 3 and desktop pair 3: the other three runs timed out on the 300 s quiet check, at load1 3.40 to 5.61. It is kept with its records and is not part of the result.

Open: the window VRM hit test's readback cost, the snapshot's `driver` field, which reads `classic` on a VRM scene, and the macOS pairs and owner review, which belong to issue 376.

### Rolling percentile reads during desktop travel (2026-12-20)

[Issue 483](https://github.com/lschneiderny/airi/issues/483): on macOS at ed137a212 every accepted VRM desktop action read an AIRI p95 sum of 4.5 to 4.9 ms against the 4 ms reference. In a profile, sorting for the rolling p95 took 55.9% of the samples inside travel. Each diagnostics publication calls `timings()` and `measurement()`, and while a measurement ran both sorted the same 600-sample window of every stage.

Each stage's rolling window now keeps its p95 until the next write to it, so a publication sorts each written stage once. The window, the index rule, the full-run p95 and the measurement lifetimes are unchanged. Node tests compare every read against a sort on every read through seeded MMD and VRM histories of 30,000 steps, with full and wrapped windows, zero times, ties, repeated reads and restarted measurements. On Linux, `frame-metrics.bench.ts` timed six frames and one publication on warm windows in three alternating rounds: 0.864 to 0.872 ms before and 0.440 to 0.454 ms after for the 16 VRM stages, 0.601 to 0.603 ms and 0.308 to 0.317 ms for 11 MMD stages. Six frames without a publication stayed at 0.009 and 0.006 ms.

On macOS the app's meter measured the change at runtime head 875328809 with the bundled VRM, in two quiet sequences of 1,326 scored frames each, after 738 and 748 priming frames. Each of the ten checks read an AIRI p95 sum under the 4 ms reference, after warm-up. The narrowest margin was 0.1 ms:

| Action | Previous stock run | Sequence A | Sequence B | `vrm.travel` p95 A / B |
| --- | --- | --- | --- | --- |
| Idle | 4.9 ms | 3.6 ms | 3.5 ms | 1.7 / 1.7 ms |
| Short turn | 4.5 ms | 3.5 ms | 3.6 ms | 1.6 / 1.7 ms |
| Later idle | 4.7 ms | 3.5 ms | 3.6 ms | 1.6 / 1.8 ms |
| Distant Come here | 4.7 ms | 3.9 ms | 3.7 ms | 1.9 / 1.8 ms |
| Go home | 4.6 ms | 3.6 ms | 3.6 ms | 1.7 / 1.8 ms |
| Median | 4.7 ms | 3.6 ms | 3.6 ms | 1.7 / 1.8 ms |

All six requests were accepted and arrived. Both distant approaches travelled 604 DIP and both returns 582 DIP, and every arrival ended within 2.8 DIP. The frame interval p95 stayed at 34.3 to 34.7 ms, and one later-idle interval reached 47 ms for a reason not yet known, so the change shows no frame rate gain. Both sessions had no page errors. The first launch was retried after its target closed, and sequence A logged one Chromium shared-image mailbox error before scoring. An earlier throwaway cache on the Mac read medians of 3.6 and 3.7 ms. These runs did not move the native pointer and give no readback cost or paired frame-budget verdict.

Open: fresh KDE timing with the real pointer and readback, for issue 376.

### Hit test reach for swinging feet (2026-12-20)

[Issue 482](https://github.com/lschneiderny/airi/issues/482): the desktop stage read the pixel under the cursor only inside her standing placement rectangle plus 8 DIP, and let every click through outside it. A turn or a stride draws a leg or a shoe past that rectangle: a planted trailing foot stays put on screen while the rectangle slides on. A click on that shoe reached the desktop.

The read planner and the click-through decision now share one bound on MMD and VRM: the standing rectangle widened to at least her height, about its center, with its top and bottom unchanged. Pixel alpha still decides inside it. In the added band only a limb or the desktop is drawn, so there one empty read releases the pointer without the hair-edge debounce, and a hit counts only when it was read at the current cursor. Placement, the Controls Island, the controls' hide check, Stop walking, drag limits, Live2D and the classic window keep the standing rectangle.

On 2026-12-20, in a one-output KWin QA display with private audio, the real KWin pointer and the stage page's own state were logged on every frame. AvatarSample A and the development MMD rig walked to a chat at the right edge and back, at 560 and 900 DIP, with the pointer held still at leg height on her path. The VRM rows at 560 DIP compare the base with the final change:

| Check | VRM base | VRM change | MMD change |
| --- | --- | --- | --- |
| Largest drawn overhang past either side of the standing rectangle | 52 DIP | 52 DIP at 560, 60 at 900 | 79 DIP at 900 |
| Frames drawn outside the area the hit test reads | 338 of 17,212 | 0 of 51,429 | 0 of 5,329 |
| Frames with a drawn shoe under the still pointer outside the old pad that held the pointer | 2 of 10, each one frame late as her rectangle passed | 6 of 11 | none crossed the pointer there |
| Leaving her body for an empty band pixel: release, and a click 300 ms later | not run (the old pad releases outside it at once) | 0 to 17 ms; passed through | not run |
| Readback calls with the pointer resting in the band, per second | none | about 29, mean 0.04 to 0.07 ms | about 28, mean 0.06 to 0.20 ms |

Over her body the same calls average 0.05 ms on VRM and 0.09 ms on MMD. A click on an empty band pixel passed through on both renderers. `pnpm perf:cost check` read `ok`. A still pointer re-reads every 100 ms, so a shoe that crosses it in less time can pass unread. Before review, the band kept the 250 ms debounce, and 2 of 2 real clicks on such a shoe reached her canvas; on the final change the shoe stayed 66 ms and the harness's click arrived about 180 ms after it saw the shoe, after the release. The canvas also draws the presence bubble about 52 DIP above her head after a message, at any height; it stays outside the bound. Native macOS clicks are open and belong to issue 376.

### VRM soles through full strides (2026-12-20)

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

### A walk resumed after Stop clip on MMD (2026-12-20)

[Issue 480](https://github.com/lschneiderny/airi/issues/480): at a4819f0e3 on KDE, `qa:stage measure --scenario action-preempt` failed `goal resume` on both MMD rigs. The held goal disappeared about 0.6 s after Stop clip, and no destination appeared in the samples. The held walk was not lost. The scenario posted the dance 1 s into mode `walking`, but library travel spends only about 1.4 s of a 600 DIP leg in that mode, and a stop finishes her current step. Under the dance she had already reached the goal: on main (9e1e4753a) the development rig held it at root 42.30 and came to rest at 44.97, with the goal at 44.98. After Stop clip the director issued the held goal, and on the next update it ended `arrived`, between two 100 ms samples. The base before library travel walked more slowly, so the goal was still distant there. On macOS at 9e1e4753a, one rig and an imported dance showed the same thing: 0.56 DIP remained against a 69.53 DIP tolerance, and arrival came 16.8 ms after the goal was issued. A distant held walk resumed there and arrived ([comment](https://github.com/lschneiderny/airi/issues/480#issuecomment-7889539453)).

The director and the stage are unchanged. `action-preempt` now posts the clip on the first `walking` sample, so her stop leaves the goal distant. The scenario follows the resumed walk until the director ends that goal. It records the goal the clip held, the issued goal, her root then, and the director's `goalEnd`. A new `resumed walk` check requires the held goal to be the one issued and her to leave idle for it. The director must also end it `arrived`, closer than she began. A clip that ends before Stop clip is posted fails `goal resume`. The frame measurement keeps its window, ending 500 ms after the goal is issued, and every limit is unchanged.

| Linux KDE, desktop stage, model units | Development rig, main | Development rig, change | Untuned rig, change |
| --- | --- | --- | --- |
| Root when the clip held the goal / where her stop left her / goal | 42.30 / 44.97 / 44.98 | 29.83 / 38.11 / 44.98 (197 DIP left) | 38.35 / 29.33 / 22.74 (197 DIP left) |
| `goal resume` | FAIL: no goal in any sample; trace: `arrived` at 44.96 | PASS: 0.619 s | PASS: 0.586 s |
| `resumed walk` | (not recorded) | PASS: 33 samples on the move, `arrived` at 45.04 | PASS: 28 samples on the move, `arrived` at 22.67 |
| `stage-gesture-walk` | PASS | PASS | PASS |
| action-preempt AIRI p95 (limit 4 ms) | 3.6 ms | 3.7 ms | 2.9 ms |
| Stop walking with the real pointer about 2 s before Stop clip | not run | Held goal cancelled, nothing issued; gate FAIL, as required (p95 3.8 ms) | Held goal cancelled, nothing issued; gate FAIL, as required (p95 3.0 ms) |

The action-preempt p95 at a4819f0e3 was 4.5 ms on the development rig. After issues 478 and 479 it is 2.9 to 3.8 ms on Linux in every run here. Drag cancellation was not repeated live; the director tests cover it. On a display too narrow for the walk, the clip could still hold a goal her stop reaches. `resumed walk` now fails that run instead of hiding it. Final integrated approval stays with [issue 376](https://github.com/lschneiderny/airi/issues/376).

### MMD arms through desktop travel (2026-12-21)

[Issue 495](https://github.com/lschneiderny/airi/issues/495): at 35a42a867 on KDE, `arms.penetration` read above zero in nearly every snapshot of library travel on both MMD rigs, and in the arrival frames she still blended out of it. Standing it read 0. The overlap was real, not a measurement defect. The capsules and the volumes are read from the same final pose, after IK and physics. A probe found the deepest contact at the forearm and fingertips, inside the clothing volumes of the upper body, with the elbow about 0.2 from the hips centerline against 2.1 standing. Head penetration stayed 0, and cloth contact is information only. The headless `qa:motion3d walk` reads 0 because it never attaches library travel and walks the generated gait.

Library travel writes the track's arms into the bones and returns that pose as the base. The arm stage then composed Natural's arm pose onto it. That pose is absolute, measured from the bind pose, so her rest hang was applied twice: about 12 degrees of the library's own plus Natural's 17, pushing the upper arm about 21 degrees past vertical into her trunk. The corrector never saw the walk's swing, and it cleared against the clip's trunk, not the travelling trunk.

The arm stage now writes on the clip pose, as standing does. The library's swing reaches the performer the way the generated gait's does. `MMDLibraryTravel` keeps the track's full-weight turns, and `MMDBodyPerformer.readTravelSwing` reads each side's shoulder flex and elbow from them. The new `armSwing` input of the humanoid performance opens that swing by the walking clearance, eases the back swing into the room behind the hip, and keeps the elbow at least as bent as the track, leading it by the track's own bend. Travel poses once a display frame, so each 120 Hz body tick reads the swing between the last two frames at its own time: without that, the follower's lead turned the uneven tick counts of a 90 or 144 Hz display into shoulder acceleration spikes, a p95 of about 3,800 degrees/s² against about 1,300 at 60 and 120 Hz, and with it the p95 is 900 to 1,300 at all four rates. The elbow's lead cut its lag behind the track from about 240 to about 33 ms in the fixture walk. The corrector clears the result against the trunk she shows: the library stage reads the trunk whenever travel holds weight, without a standing library too, and against the bind pose, because travel replaces the trunk of a clip that keys one. Against the clip pose, a fixture clip that turned the upper chest 30 degrees showed the corrector a 34-degree trunk while she showed 4.5. Limits, volumes, the standing gate and the generated gait are unchanged. A new `library-travel` test walks the fixture with arms, volumes and skin; it read 1.08 penetration before the change and 0 after, with the elbow clearance and the forward reach of the wrist bounded.

| Check, model units | Development rig, 35a42a867 | Development rig, change | Untuned rig, 35a42a867 | Untuned rig, change |
| --- | --- | --- | --- | --- |
| Live desktop travel on KDE, `arms.penetration` over starting, turning, walking and stopping | above 0 in 100%; median 1.47, max 2.03 | 0 | above 0 in 98 to 100%; median 1.27 to 1.44, max 1.85 | 0 |
| Travel while speaking with generated gestures / without a gesture | max 1.96 / 2.02 | 0 / 0 | max 1.71 / 1.85 | 0 / 0 |
| Standing after arrival, while travel still holds weight | max 1.96 in 3% | 0 | max 1.73 in 3% | 0 |
| Corrector: collision ticks, largest correction | 0, 11.2 degrees | 0, 13.4 degrees | 0, 12.5 degrees | 0, 8.0 degrees |
| Headless walk with library travel, 40 s, every mode | above 0 in 100%, max 2.15 | 0 | above 0 in 100%, max 1.82 | 0 |
| Wrist fore-aft swing in that walk, p5 to p95 (generated gait) | 3.66 (2.64) | 3.58 | 3.14 (2.42) | 3.12 |
| Library travel frame steps, headless mean of 2 runs a side | 2.028 ms | 2.027 ms | 1.365 ms | 1.418 ms |
| `qa:stage handoff`: `stage-walk-skate` and `stage-handoff` | | PASS; skate 0.000045, largest step back 0.036 | | PASS; skate 0.000032, largest step back 0.030 |
| `qa:stage measure --scenario gesture-walk` | PASS | PASS | PASS | PASS |
| `qa:stage measure --scenario action-preempt`: behaviour checks / AIRI p95 (limit 4 ms) | PASS / 3.5, 3.5 ms | PASS / 4.0, 4.0, 4.1 ms | PASS / 3.9 ms | PASS / 2.8 ms |

`qa:motion3d diff` printed 24 of 24 scenarios IDENTICAL, and `pnpm perf:cost check` said `ok`; neither attaches library travel. In the action-preempt runs on the development rig, every stage ran 20 to 30% slower in the change's worktree, the stages this change does not touch included; the base commit checked out in that worktree read 4.0 ms too. The cause is the worktree, not the change, and the untuned rig read lower on the change. `stage-frame-budget` passed at the first commit of the change, standing, with desktop p95 3.8 ms in three pairs.

The live runs stood her 12 s, gave a standing speech turn, sent her on three speech walks after a far cursor in both directions, and on a silent Go home walk; the Come here that followed did not start in any run, before or after. Generated speech gestures played during travel in every run. Library acts rarely overlap travel; the few snapshots that held one read 0 after the change.

Open: a run at the first commit of the change, on the untuned rig, showed one event while she turned during a starting generated gesture. The corrector reported no clear pose for 71 ticks, corrected up to 113 degrees, and two snapshots read up to 1.25. Three later runs, one at the final commit, showed none; the event is not explained. Standing, the library's speech beats still reach into her: `beat-offer` read up to 0.20 live on the development rig after arrival, and the `qa:motion3d speak` scenario fails `stage-arm-penetration` at 0.35 on the development rig, identically before and after the change. That is a standing case, not travel; see MMD standing library beats (issue 498) below. The macOS run and the integrated approval stay with [issue 376](https://github.com/lschneiderny/airi/issues/376).

### VRM arms and acting on the desktop stage (2026-12-21)

[Issue 496](https://github.com/lschneiderny/airi/issues/496): at 35a42a867 the VRM desktop stage published `arms` and `library` as null in every snapshot, so no QA run could check her arms against her body or see which act played, what it held, or what cut it short.

`VRMArms` builds the same body model as MMD from the VRM's skinned bind pose and measures each arm with the test capsules MMD uses (`armTestCapsules`, now shared from the body model) against the hard volumes, torso and thighs, on the skeleton as last drawn. It reads in the model's own frame, so root travel and turns do not move the reading, and in metres. VRM has no arm corrector, so it measures the whole volumes; the MMD gate measures volumes the corrector fitted to her rest. Head overlap uses the author's spring colliders on the head and neck, cloth contact the spring joints that hang from her trunk, and either reads null, never 0, on a model that has none; `correctionDeg` is always null. The stage host publishes the reading at most ten times a second, with the library's act, its time, weight and body groups, and the last act cut short (`readLibraryActs`). Unit tests cover a clear T-pose and hang, a swung-in arm on one side, the same reading after a root move and turn on VRM 0.x and 1.0, head overlap with and without colliders, a model with no trunk, and the animation mode; a motion test covers a bow cut short by a touch.

Offline, in headless Chromium with the app's VRM loader, the readings were checked against rendered frames (front, top and plain views with the volumes and capsules drawn). A T-pose read 0 on both rigs. The left arm swung in across the hips read 0 at 60 degrees, 0.03 at 80, 0.11 to 0.12 at 95 to 105 on the bundled AvatarSample A, and 0.05 to 0.17 on an untuned VRM, and the same after a root move. A hand over the head read 0 on the body and 0.069 on the head.

On 2026-12-21 at 3f5c592b8 plus this change, in a one-output KWin QA display at 1920×1080 with private audio, the live runs used real input only: the KWin pointer, the Controls Island and the chat send path with scripted replies. Every snapshot carried an arm reading: 1,036 rows on AvatarSample A and 1,020 on the untuned VRM, which has no spring colliders and so read head and cloth as null in all of them. Arms in metres:

| Check | AvatarSample A | Untuned VRM |
| --- | --- | --- |
| Standing, silent, 35 s: `stage-arm-penetration` | FAIL: max 0.036, span 34.9 s | FAIL: max 0.026, span 34.85 s |
| Head overlap, cloth contact standing | 0, 0 | null, null |
| Travel max L/R: turning, starting, walking, stopping | 0.019/0.033, 0.018/0.018, 0.025/0.019, 0.028/0.018 | 0.023/0.021, 0.044/0.038, 0.050/0.049, 0.046/0.029 |
| Foot error, contact skate (all modes) | under 3e-6 | under 5e-6 |
| Wave over a cursor chase | `wave-left` (torso, head, left arm), 17 of 23 snapshots walking, full weight; arms max 0.028 | `wave-left`, 13 of 23 walking; arms max 0.047 |
| Chat bow, then a press on her projected head | `bow` held hips, legs, torso, head and both arms; tilt rose 13 degrees; the press cut it at 0.88 s into `react-head-pat` (`interrupted`, 1 cut); arms 0 at the bottom of the bow, head 0 | the same, cut at 0.92 s; tilt rose 14 degrees |
| Replacement on a long route | `go_home` from the far edge, 3.2 m; with 2.08 legs of the old goal left while walking, `come_here` was accepted 216 ms later (`replaced`) and she arrived | 2.16 legs left; accepted 102 ms later, arrived |
| Speech, standing and walking, 6 audible turns a run | 26 to 27 speech beats a run, 3 to 5 while walking; a turn's first beat started 200 to 375 ms before its audible start, as its preparation, or 280 to 575 ms after it in the turns that open with a pause; arms max 0.034 standing, 0.019 walking; head 0 | 26 to 27 beats, 2 to 4 while walking, timed the same; arms max 0.028 standing, 0.050 walking; head null |
| Speech turn stopped before audio | none shown; one beat prepared at weight 0 in the walking run | none |

The standing failure is real, not a measurement defect. The deepest contact is the forearm near the elbow, inside the hips volume or the coat's trunk volume, which the body model fits to the clothed mesh. The library hangs the VRM arms from `rig.arms`, a joint-based estimate of the clearance of the hands from the hips, which sits closer in than the body model's mesh-based rest of 20 to 22 degrees. In the rendered frames her sleeves rest against the cardigan or coat panels at the hips; the front view shows contact, not an arm through her body. Speech adds nothing beyond the silent control: during speech the arms read at most 0.034 on AvatarSample A, against 0.036 silent, and 0.050 on the untuned VRM, against 0.050 silent while walking. The hang, the volumes and the gate threshold are unchanged; whether VRM should hang from the body model's rest is for the owner.

[Issue 501](https://github.com/lschneiderny/airi/issues/501) clears that overlap without changing the hang, the volumes or the gate. The deepest contact came in the rest weight shifts, when the arm on the loaded side closes from about 13.5 to about 10 degrees. Hanging from the body model's rest cleared standing and travel, but not the acts, and widened every stance by 7 to 9 degrees. Now `VRMMotion` builds the body model once at load and passes its hard volumes to the library rig (`body`). After each solve, the rig poses them on the frame's skeleton and opens an arm about the shoulder, along her facing, by the least angle that clears it. The cap is `ARM_CLEARANCE_MAX`, 12 degrees. When nothing up to the cap clears, the arm keeps the opening that overlaps least, and the rig reports the depth left (`report.armClearance`). The opening rises at once and eases back within 0.2 s, never through a volume. It moves the whole arm, so the elbow and wrist motion, the swing and act hands keep their shape. MMD passes no body, and its 24 `qa:motion3d` scenarios stayed identical. Headless, every frame of a 30-second trial on both VRMs read 0 in each phase and in five styles (default, `armCarry` ±6, `energy` ±1). The widest opening was 6.9 degrees on AvatarSample A, 8.4 at `armCarry` −6, and 1.5 to 6.6 on the untuned VRM. The swing amplitude, the wrist's largest frame-to-frame change, and the gesture extents (within 4 mm) were unchanged. On 2026-12-21 at the final code, the same live runs read 0 for arms in every snapshot on both rigs: 1,031 and 1,009 rows. `stage-arm-penetration` passed, with spans of 34.91 s and 34.90 s, including both weight shifts. Every travel mode, the wave over a walk and the bow (cut at 0.87 and 0.95 s) also read 0, and the foot error stayed under 4e-6. Six audible speech turns, standing and walking, read 0 on the build before review changed the release; they were not rerun. With `qa:stage measure` at the same settings, `stage-frame-budget` passed: desktop p95 AIRI stages 2.6 to 2.7 ms, FPS ratio 0.99. The `vrm.motion` mean rose from 0.68 to 0.75 ms to 0.88 to 0.94 ms (p95 1.2 to 1.3 ms). `pnpm perf:cost check` read `ok`. Live runs used the default style only. The style ends ran only headless, and macOS was not run. Two limits remain. A VRM without a neck bone builds no body model, so it gets no clearance and no measurement, as before. When no 1-degree step of the scan keeps the 0.0005 leg-length margin but none overlaps, a held opening can move to one of those steps, for example from 5.25 to 6 degrees, losing the margin but not touching her body.

The arm measurement runs inside the desktop publish, in the `vrm.travel` step. `qa:stage measure --pairs 3 --seconds 60 --settle 10` on AvatarSample A, in the same display, passed `stage-frame-budget`: desktop p95 AIRI stages 2.4, 2.4 and 2.6 ms (limit 4), median desktop/window FPS 1.0, desktop readback mean 0.062 to 0.070 ms. Desktop `vrm.travel` read a p95 of 1.2 to 1.3 ms and a mean of 0.34 to 0.40 ms, against a p95 of 1.4 to 1.5 ms in issue 476's runs at 81ba413c8; one desktop frame took 11.8 ms in that step, once in 3 minutes. Those runs are an older commit, not a same-day base. The load average reached 4.1 before the last desktop run, which waited for it.

`pnpm perf:cost check` read `ok` (MMD, headless: 0.99 to 1.02x). The arm measurement costs about 0.12 ms headless at most ten times a second; the body model builds once on the first published snapshot after load, about 112 ms.

Open: head and cloth readings on rigs without spring colliders, which stay null; the macOS runs and the integrated approval stay with [issue 376](https://github.com/lschneiderny/airi/issues/376).

### MMD standing library beats (2026-12-21)

[Issue 498](https://github.com/lschneiderny/airi/issues/498): standing, the library's speech beats reached into her trunk on both MMD rigs. The `qa:motion3d speak` scenario failed `stage-arm-penetration` at 0.351 on the development rig (seed 1: left 0.124 at 4.350 s, right 0.351 at 44.217 s), and live `beat-offer` read up to 0.20 after arrival. A stage probe read 0 on every frame after `body-arms` and the overlap only after the `library` stage: the library turns an arm in its own stage, after the performer's corrector has cleared it, so nothing cleared the beat. The contact was the forearm in the trunk volumes, not cloth.

The library now reports its arm weights, and the `library` stage clears each arm an act turned as drawn, against the trunk she shows this frame. `MMDBodyPerformer.clearDrawnArms` reads the drawn upper arm and forearm back into the corrector's channels by where they put the elbow and the wrist, and the core's new `clearArms` projects them with the corrector's projection, repeated until clear, without holding the pose to the performer's joint limits. Only the upper arm and the forearm turn; the twist bones, the hand and the fingers keep the act's turns. The library poses world targets, so the arm and the trunk are read against the bind pose, not the clip pose: an earlier version read them against the clip pose and, under `gesture-under-clip`, turned the right upper arm 43 degrees off the drawn beat. Volumes, limits, gates and the act selection are unchanged, with no per-rig value. Two node tests fail without the change: a stub library that crosses the forearm in front of her, with and without twist bones and under a clip that keys the upper arm (0.263 and 0.140 before), and a core test that the cleared elbow keeps its bend past the joint limit.

On the development rig at seed 1, the corrected frames moved the upper arm at most 4.0 degrees, the forearm 4.2, the elbow angle 0.8, the hand on the forearm 0.005; finger turns and the act sequence were unchanged.

| Check, model units | Development rig, before | Development rig, change | Untuned rig, before | Untuned rig, change |
| --- | --- | --- | --- | --- |
| `qa:motion3d speak`, 60 s, seeds 1 and 2 | max 0.351 / 0.354 | 0 / 0 | max 0.248 / 0.295 | 0 / 0 |
| `speak-phrases`, seeds 1 and 2 | max 0.313 / 0.352 | 0 / 0 | max 0.258 / 0.263 | 0 / 0 |
| `gesture-under-clip`, `touch`, `touch-sides`, seeds 1 and 2 | max 0.134 | 0 | max 0.048 | 0 except below |
| `talk`, `idle-acts`, `walk`, seeds 1 and 2 | 0 | 0 | single frames up to 0.017 | identical |
| `stage-arm-penetration` on the 60 s `speak` summaries | FAIL 0.351 | PASS | FAIL 0.248 | PASS |
| Live KDE at the final commit, standing 136 to 138 s with a 34 to 35 s speech phase of 214 to 227 beat rows; moving 52 to 56 s | `beat-offer` 0.20 after arrival | 0 in every row, `beat-offer` after arrival included | `beat-offer` 0.074 after arrival | 0 in every row, `beat-offer` after arrival included |
| `qa:stage measure --scenario gesture-walk` | | PASS; skate 0.0005 | | PASS; skate 0.00002 |
| `qa:stage measure --scenario action-preempt`: behaviour checks / AIRI p95 (limit 4 ms); `library` stage p95 | | PASS / 3.5 ms; 0.2 ms | | PASS / 2.9 ms; 0.2 ms |
| `qa:stage handoff`: `stage-walk-skate`, `stage-handoff` | | PASS; skate 0.00026, step back 0.028 | | PASS; skate 0.000027, step back 0.029 |

`qa:motion3d diff` against cf6fd2e1b printed 18 of 24 scenarios IDENTICAL; `speak`, `speak-phrases`, `gesture-under-clip`, `emotion-compose`, `touch` and `touch-sides` differ in arm rotations only, at most 4.0 degrees, with identical channels and events. The live runs took real input only, in a one-output KWin QA display with private audio: 12 s standing, a standing speech turn, a long standing speech phase, three speech walks and a silent Go home walk.

[Issue 504](https://github.com/lschneiderny/airi/issues/504): `emotion-compose` left 0.0003 and 0.013 on the left arm on two frames while `beat-left` faded in (0.154 before), and failed `stage-arm-penetration`. The performer wrote the upper-arm twist bone (`腕捩`) off its fixed axis and left the projection to the renderer's fixed-axis solve. The library's acts wrote the forearm through that unprojected twist, and the arm clearing read it, so the solve before the grants turned the twist bone 1.2 to 1.4 degrees after both and moved the forearm into the upper chest. The performer now writes each twist bone as that solve renders it whenever it writes the arm, and a clip that owns the arm keeps its keys. At the change, `emotion-compose` seed 1 on the development rig reads 0 (0.0129 before) and passes, with skate and foot error unchanged. In 51 headless base and tip pairs on both MMD rigs at seeds 1 and 2, no other gate reading changed, and root, channels and events stayed identical; arm rotations moved by at most 3.4 degrees. Live in KDE on both rigs, `gesture-walk` and `action-preempt` passed, and the arms read 0 in every row of standing, speech with library beats, and desktop walks. A before and after clip at normal speed is in the change's pull request. On the untuned rig, single frames with no act, up to 0.017 in `walk`, are unchanged: the corrector clears against the trunk of the previous frame ([issue 508](https://github.com/lschneiderny/airi/issues/508)). A clip key on a spine bone above the one the arms hang from can leave overlap the corrector does not see, because the core fits the spine to three controls and hangs the arm from its last link: [issue 502](https://github.com/lschneiderny/airi/issues/502). The macOS run and the integrated approval stay with [issue 376](https://github.com/lschneiderny/airi/issues/376).

[Issue 502](https://github.com/lschneiderny/airi/issues/502): a clip that keys a spine bone can turn her trunk into arms Natural owns, and the corrector did not see it, for two separate reasons. Measured on the small body fixture with the gate's own reading of the posed bones (`diagnostics.arms.penetration`, model units):

- The core hung both arms from the last spine link. On a four-link chain with the arms on the second link, a key on a link above the shoulders moved the shoulder the corrector cleared but not hers: a drawn arm kept 0.057 under a 15 degree roll and 0.214 under a -15 degree pitch, and 0.054 and 0.215 mirrored. `BodyArmTraits.parentLink` now names the link each arm hangs from, read from the clavicle's parent path. Without it the arm hangs from the last link, so VRM and three-link rigs do not change. All nine local MMD rigs have three links with the shoulders on the last.
- The corrector clears Natural's arms against the performer's own trunk, which leaves out a clip's turn of the hips or spine. A 15 degree roll of the chest left 0.270 on one resting arm and 0.145 on the other from the frame the key arrived. An act that rolled the chest a further 10 degrees over a clip, after the arms stage, left 0.30 under a half-weight clip and 0.53 under a full one. The library stage now ends with one clearance of the arms as drawn, against the trunk she shows that frame: all of an arm an act turned (issue 498), otherwise Natural's share of each arm while a clip owns any share of the hips or spine. The standing library's own ownership does not count as a clip. Each arm turns by its share of the clearing turn, within 2 percent in the fixture, so a clip keeps its share of an arm and a fully owned arm keeps the clip's key. As ownership evidence, not a clearance pass: a clip arm keyed into her side overlaps 0.73 on its own; as that clip fades in, the cleared arm reads 0.001, 0.17 and 0.40 at a quarter, half and three quarters.

After both, all 76 fixture probe cases read 0 (neutral, mirrored, and keys held, starting or ending on the frame). A one-frame 15 degree chest step turns the near arm 4.2 (left) or 3.2 (right) degrees on that frame. In 51 headless runs on both MMD rigs at seeds 1 and 2, plus four 40 second `gesture-under-clip` runs, `qa:motion3d diff` printed IDENTICAL between the base and the change, so neither rig moves. `gesture-under-clip` fails the arm check at its default length only because its standing span is 29.98 s; at 40 s it passes on both rigs and seeds, before and after. Live in KDE on both rigs, the arms read 0 in every row of standing, speech with library beats and desktop walks, and `gesture-walk` and `action-preempt` passed. `pnpm perf:cost check` read ok.

Open: the core fits the spine to three controls per axis, exactly on three links or fewer. On an evenly spaced four-link chain, a 15 degree key on the third link fits as -3.75, 3.60, 11.40 and 3.75 degrees, so the lower trunk volume the corrector clears against is 3.75 degrees off. In 120 cases on such a chain (keys on three links, roll and pitch up to 45 degrees, drawn and resting arms, both sides), the posed bones read 0 after the change (42 overlapped before, up to 0.87), so the residual stays inside the clearance margin. No local rig has more than three links. The untuned rig's single-frame overlaps with no act are unchanged and stay with [issue 508](https://github.com/lschneiderny/airi/issues/508). The macOS run and the integrated approval stay with [issue 376](https://github.com/lschneiderny/airi/issues/376).

[Issue 508](https://github.com/lschneiderny/airi/issues/508): on merged main after issues 502 and 504, the untuned MMD rig still failed the arm check in the same 13 frames of six headless runs: `idle-acts` seeds 1 and 2, `walk` seeds 1 and 2, `emotion-compose` seed 2 and `touch-sides` seed 2, up to 0.017. Every one is the first frame the standing library starts to hand her back, with no clip and, in all but one, no act. On that frame the library's share drops below 1, the generated body takes the hips, trunk and head again, and the lower spine link rolls 5.1 to 5.9 degrees while the link above it rolls back about as far. The median change between frames is 0.03 degrees. The hard volume on that lower link reached the resting arm Natural owns, the right arm in 12 frames and the left in one. The corrector cleared that arm against the trunk the library showed in the previous frame, so it caught up one frame late: on the base, each arm made its 1.3 to 1.7 degree clearing turn on the frame after the overlap. The `library` stage's final clearance of the arms as drawn now also takes Natural's share of each arm while the library turns her trunk, as it already did under a clip's trunk. The same turn now lands on the frame the trunk moves, and all 13 frames read 0.

In 51 headless base and tip pairs on both rigs at seeds 1 and 2, those frames are the only gate readings that changed. Root, channels and events are identical, so foot contact, skate and foot error are unchanged. Only arm rotations move: up to 1.66 degrees on the untuned rig and 0.23 degrees on the development rig. The largest per-frame turn of any upper arm or elbow rose by at most 0.015 degrees. The largest change of that turn between frames rose only on the elbow in `walk` seed 2, from 0.32 to 0.50 degrees, on the hand-back frame at 0.5 s. A node test rolls the chest 15 degrees on one frame while the library owns her standing, with no clip, and measures the posed bones. It read 0.106 on the resting arm on that frame before the change and reads 0 after. Live in KDE on both rigs, with real input and private audio, the arms read 0 in every row of standing, speech and desktop walks: 1,734 rows on the development rig and 1,863 on the untuned rig. These rows sample about seven times a second, so they cannot show a single frame. `gesture-walk` and `action-preempt` passed on both rigs. On the development rig, `action-preempt`'s frame cost read 4.0 to 5.1 ms, over its 4 ms limit, while another program loaded the machine. In three alternated pairs on a quieter machine it read 3.6 to 3.7 ms at the change and 3.5 to 3.7 ms before it. The extra clearance costs the `library` stage about 0.05 ms a frame, and `pnpm perf:cost check` read ok.

Open: the change clears the arm against the hand-back roll and leaves the roll itself, a one-frame turn of the lower spine that the library's hand-over at full share also shows, about 4 to 5 degrees, on the untuned rig. The development-rig `jump` fixture, `settle`'s 30 s span and the seed 2 `walk` skate fail as before. The macOS run and the integrated approval stay with [issue 376](https://github.com/lschneiderny/airi/issues/376).

### Feet on the ground through swing and roll (2026-12-21)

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

## Open across milestones

- Beat-matched dance playback (D4) is replaced: the [character mind ADR](../adr/2026-11-17-character-mind-direction.md) treats music as a stimulus that the mind answers with a groove episode, and the [character mind roadmap](character-mind-roadmap.md) tracks that step.
- Display hand-off: walking from one display to another. Built on 2026-11-10 ([display hand-off ADR](../adr/2026-11-10-display-hand-off.md)). On 2026-12-18 ([issue 375](https://github.com/lschneiderny/airi/issues/375)) MMD and VRM crossed and returned in a two-output headless KWin session, also to an output at 125% scale. A move the compositor refused held hand-off for 10 s and brought her home with one physics reset, and a later crossing succeeded; the refusal was checked between outputs of equal size only. A scale change from 100% to 125% now resizes the stage window with the work area. In that issue's runs, from library travel until issue 406, the MMD `stage-handoff` and `stage-walk-skate` gates failed in raw model units against their 0.05 limits, on the base and on the change alike: the turn on the spot that starts a walk stepped her root back by up to 1.6 units, contact skate read 0.13 to 0.36 and foot error up to 0.5 in turns and after the arrival turn, and some runs ended still turning, which failed `arrived`. At the MMD window transfers her root kept its walking step and skate stayed under 0.04. [Issue 406](https://github.com/lschneiderny/airi/issues/406) repaired the MMD contacts. The library rig had been calibrated from the pose she stood in when travel attached, not from the bind pose, so every planted foot pulled away from its anchor. The rig now reads the bind pose, and the release hands each planted heel or ball to Natural's leg IK without a jump. These gates judge raw model units: their 0.05 limit is about 0.005 leg on a rig 9.7 units long, ten times stricter than 0.05 leg. On 2026-12-18 in the QA display, two rigs, 9.7 and 9.4 units long, each walked to both sides twice, to the middle, a short distance, and home. Every turning, starting, walking and stopping phase held contact skate and foot error at or under 0.0002 units, against 0.064 and 0.25 before the bind-pose fix. The release, which the gate does not judge because she reports `idle`, peaked at 0.083 skate and 0.054 error on the first rig and 0.041 and 0.065 on the second, against 0.20 and 0.43 and 0.15 and 0.30 before. Most of the rest is the leg IK missing its target by about 0.03 units in the first release frames, while it starts from the library's nearly straight knee. In the two-output hand-off run, `stage-walk-skate` passed at 0.00006 skate and 0.00005 error, where the base failed at 0.13 and 0.16. `stage-handoff` still fails on root continuity, before and after issue 406, and one run after it also settled 0.33 units from her home goal. The library's turn steps still move her root back by up to 1.7 units between samples. [Issue 409](https://github.com/lschneiderny/airi/issues/409) owns the remaining root failures: shared root travel through turns, stops and arrival. [Issue 407](https://github.com/lschneiderny/airi/issues/407) measures VRM travel with the same contact definitions as MMD (`createContactMeter`), on the raw foot bones the renderer draws, and publishes the arrival tolerance and how each goal ended (`locomotion.goalEnd`), so a dropped goal reads `short` and a near arrival `arrived`. `qa:stage handoff` walks VRM too and ends each leg once she has settled, arrival turn included. On 2026-12-18 in the two-output KWin session the VRM sample crossed and returned twice: contact skate and foot error stayed under 0.000004 m, both goals arrived within 0.004 m, and `stage-handoff` failed only on a step back of 0.106 and 0.126 m at the turn that starts each walk, the same turn that steps the MMD root back. An MMD run on the same build passed `arrived` and still failed contact and root continuity as above. A new request was sent while she was 0.413 leg (MMD) and 0.411 leg (VRM) from a short goal. The first snapshot of the replacing goal came 622 ms (MMD) and 684 ms (VRM) later, after the original goal had finished its 3 s dwell, and the director settled within its own arrival tolerance on both formats. That was a director check, not a `stage-handoff` probe. [Issue 409](https://github.com/lschneiderny/airi/issues/409) kept the root moving toward the goal through turns, stops and arrival. A turn step pivots on the ball of one foot and her hips orbit that pivot. Travel now plans the orbit, picks the pivot foot that keeps her moving toward the goal, carries the hips along the chord of the turn instead of its arc, and walks a short goal it can reach instead of resting just outside the director's arrival tolerance. Near goals are shared evenly between short steps. A stop plans the turn to face that follows it, and that turn pivots on the foot that carries her on along the way she came by the least. The turn step leans its hips 0.006 leg onto the stance foot and eases them back over its last third. Travel settles into the even rest on both feet, and after a turn to face, the rest takes the hips over the middle of the feet in 1.2 s instead of 0.3 s. A stage goal follows her depth so she steers along its ground line, but a change of depth alone is not a new goal, so a curving walk no longer redirects a stride toward a goal that has not moved. On ca55b13 such redirects came in 22 of 4,032 fixed-goal stage walks in one headless sweep and 387 of 2,592 in another. The short stop brakes short by as much as it settles back over its feet, so its hips no longer overrun the landing and draw back, and both stops ease the hips into the stance over their last 0.6 s. Before that, a stop that ended just past the goal ran on past it fast enough for one sample to count as a step back: on 2026-12-18 one of four runs on the 9.7-unit MMD rig failed `stage-handoff` at 0.0528 units. On 2026-12-19, in the two-output KWin session, all twelve runs of the final build that walked passed `stage-handoff` and `stage-walk-skate`: five on the 9.7-unit MMD rig, three on the untuned 9.4-unit MMD rig and two on each VRM rig. One more run lost its DevTools target before walking. The largest step back between samples fell from 1.34 to 0.030 to 0.035 units on the 9.7-unit rig and from 1.30 to 0.023 to 0.030 units on the untuned rig, against the gate's 0.05, and on VRM from 0.106 and 0.126 m to 0.0018 to 0.0073 m. Both goals were reached in every run. The last goal was 0.050 to 0.059 units away on MMD and under 0.008 m on VRM. On MMD the stop's largest step back is now 0.019 to 0.024 units, against 0.027 to 0.053 before; the turns (up to 0.035) and the hand-back to Natural (0.022 to 0.028) are now the largest. Stops still end about 0.01 leg past the goal, and the turn to face brings her back. Headless, sampled at periods from 95 to 125 ms in 5 ms steps and phases in quarter-frame steps, braking peaks at 0.0043 leg, against 0.0062 before. A goal that moves while she turns toward it, as when an attached chat moved the approach goal from 0.86 to 0.25 leg away, now ends within 0.02 leg of it, against 0.43 leg on the base. A goal that moves once a step has begun still ends that step, and she stops within the arrival tolerance, up to 0.17 leg past the new goal. When a new goal reverses her while she walks, she still brakes toward the old goal, as on the base, because the library cannot chain a start into a stop. The release, which the gate does not judge, exceeded 0.05 on at least one leg of every MMD run of the final build: 0.032 to 0.086 skate and 0.056 to 0.114 error on the 9.7-unit rig, and 0.044 to 0.159 skate and 0.034 to 0.182 error on the untuned rig. It varies widely from run to run: the untuned rig's outward release measured 0.016 skate in one run and 0.109 in the next before these two changes. On 2026-12-19 ([issue 414](https://github.com/lschneiderny/airi/issues/414)) the release keeps each held heel or ball where the library left it. Two faults moved it. The leg IK started from the library's legs, which straighten as its weight fades while her pelvis lowers, so near full reach it missed the ankle by up to 0.19; it now starts from her own seeds. The toe IK cannot set the foot's roll about its toe line, so the foot rolled up to 1.7 degrees on the first Natural frame; the leg now twists about its hip-to-ankle line to keep the held roll and eases to its own, and the ankle target sits under the turn the foot will take, not last frame's, which at 30 Hz had missed by 0.033. In six desktop journeys and six with a new goal during the release, both stage gates passed, and the release peaked at 0.0039 skate and 0.0067 error on the 9.7-unit rig and 0.0016 and 0.0037 on the untuned rig. Once she is fully Natural, her standing foot's roll still follows the leg's twist while a raised heel settles, so the support ball drifts about 0.07 over the next second, as on the base. The crossing on physical displays and on macOS is not yet checked.
- A `go_to` tool. M3 added no `go_to` or `list_actions` tool.
- A Live2D stage mode. Built on 2026-12-01 as the [stage frame](glossary.md#stage-frame) ([renderer-neutral stage hosts ADR](../adr/2026-12-01-renderer-neutral-stage-hosts.md)); a Live2D character stands on the desktop stage but does not walk or hand off.

### Speech timing (2026-12-18)

Issue 372 moves speech acting to the library. Playback now reports a clip's start when its first sample is audible on the audio clock, so captions, the speaking state and lip sync start with the sound. Each decoded buffer is read for stresses before it is scheduled, streamed blocks in order, and the stresses reach the body on the playback clock. When a turn's first stress comes sooner than its beat can prepare, the opening buffer waits for the rest of that preparation: at most 150 ms, once per turn, less the time decoding took; a missing or weak stress adds nothing, and later clips never wait. A clip stopped during its lead-in is withdrawn without a start or a caption, and its prepared beat eases out from where it is, short of its stroke. The library adds beats with either hand, smaller quick beats and a two-handed offer: the hips shift first, the ribs follow, and the hand strokes on the stress. On MMD the library acts speech while it holds her standing, so speech no longer hands her back to the generated body; while she walks the generated body keeps speech. VRM Natural acts speech the same way.

`pnpm lab:motion3d trial --scene performance --speech phrases|retimed|interrupted|late`, seed 1, on the development MMD rig with AvatarSample A and on the untuned MMD and VRM 0.x imports, passed every check on all four bodies, and `--repeat` reproduced every bone transform:

| Take | Result |
| --- | --- |
| Three phrases, ten stresses | Ten beats, each stroke on its stress within a frame. For beats from a hand at rest, the hips began 310 to 330 ms before the stroke, the ribs 207 to 270 ms and the hand 150 to 180 ms |
| Retimed while the second phrase's first beat prepared | That beat moved 120 ms and struck on its new stress; the other strokes stayed on theirs |
| Interrupted at 22 s | The offer that was preparing was withdrawn before its stroke; the six stresses left were dropped |
| Opening stress 0.12 s in, last phrase's stresses 0.15 s ahead | Lead-in 150 ms; the opening beat and the late beat left out 130 and 103 ms of preparation and struck on their stresses |

In the running app on Linux (development MMD rig and AvatarSample A, Natural, replay speech that now hums one syllable a word), a turn while the library held her asked for the 150 ms lead-in, and the TTS start notification came 163 to 170 ms after the buffer was ready (elapsed time to the notification; the first audible sample was not measured in that run; see [the issue 376 verification](#integrated-verification-on-kde-wayland-and-macos-2026-12-19)); the turn's later buffers asked for none. On MMD a turn sent within two seconds of the model loading asked for none, because the library had not yet taken her standing, and neither does a turn that opens while a beat still plays. The beats played clear of the face and body on both renderers, and both returned to their rest.

| `qa:motion3d clearance`, speak, seed 1, 40 s, share of frames with an arm through the clothes, before with the locked-garment guard | Before | After |
| --- | --- | --- |
| Development rig with a coat | 13.5% (deep 13.5%) | 2.8% (deep 2.5%) |
| Untuned dress | 0.7% | 0.2% |
| Swimsuit | 2.3% (deep 1.3%) | 0.2% |
| Another long coat | 24.1% | 3.5% |

Open: the owner has not watched the takes. On MMD the library plays fewer gestures than the generated phrases did: it beats only stresses of strength 0.3 or more, 0.6 s apart, and the headless runner gives no lead-in, so an utterance that opens on a stress skips it. On VRM the offer's peak, palms raised, reads like a shrug; on MMD it raises both fists to shoulder height. A stop during the lead-in is proven by the audio and response tests, not in the running app. The untuned imports ran in the trial only.

### Speech gaps and the opening lead-in (2026-12-19)

[Issue 443](https://github.com/lschneiderny/airi/issues/443) measured the speech of one reply in the running app on Linux, in a KWin session of `pnpm qa:display` with a private audio sink: the development MMD rig and AvatarSample A, standing and in the middle of a walk, the same replayed turns and replay speech on each, before (main at a1496783d) and after the change. Every scheduled buffer was logged with its requested start, the audio clock at the call, its length and its `ended` time; a walk turn was sent only once the stage reported `walking`.

The silence between clips came from the playback, not from the animation's choice of lead-in. Each clip was handed to the playback only after the clip before it reported its end, then decoded and scheduled, and every step waited for the main thread. On MMD, where frames hold the main thread for 50 to 230 ms, the end event itself arrived 2 to 75 ms late, and the clip after it started 81 to 155 ms after the one before ended; on VRM, 1 to 6 ms. A written pause grew the same way: `<|DELAY 1|>` left 1203 to 1213 ms of silence on MMD. Now the speech pipeline hands each clip over as soon as its audio is ready, the playback group places it at the end of the clip ahead of it on the audio clock plus any written pause, and a marker between them fires when the earlier clip ends or when the later one starts, whichever comes first.

| Audio clock, ms | MMD before | MMD after | VRM before | VRM after |
| --- | --- | --- | --- | --- |
| Silence between clips of one reply, standing and walking | 81 to 155 | 0.0 | 0.7 to 6.0 | 0.0 |
| Silence of a written 1 s DELAY | 1203 to 1213 | 1000.0 | 1010 | 1000.0 |
| First sample scheduled before the clock it was scheduled at | up to 8 | 0 | 0 | 0 |

The last row is a second fault that gapless clips exposed: the playback read the time a buffer could play before the speech acting callback scanned its samples, and on MMD the scan took up to 11 ms, so the first buffer started late and, once clips met, the clip after it overlapped it by as much. The start is now read after the callback, and the time the callback took counts against the lead-in.

The lead-in already behaved as the spec asks. A turn takes at most 150 ms, once, on its first buffer (144.7 ms when 5.3 ms of it went to the callback), and none on later buffers. An emphatic opening with a happy emotion gets none on MMD because the emotion starts a `laugh` gesture about 235 ms before the first sound, and no beat may prepare while another act holds her body; a level opening gets 150 ms on MMD standing. MMD gets none while she walks, because the library does not act her while the generated body carries the walk. VRM takes 150 ms whenever the opening stress gets a beat.

The speaking state and caption start in the same callback, when the audio clock reaches the first sample. In these runs the start notice came 0 to 10 ms after the first sample on VRM and 0 to 73 ms after it on MMD, never before. The 163 and 170 ms of the speech timing section above run from the ready report to this notice, so they are the 150 ms lead-in plus a delay of this kind, not the time to the first sound. A Stop inside the lead-in, standing on both formats and mid-stride on VRM, left the output silent with no start notice, so no caption message was sent; the screen was not recorded; on VRM Stops 54 and 11 ms before the first sample did the same. On MMD a Stop posted 43 ms or less before the first sample reached the stage after the sound began, and the clip faded after 110 to 170 ms, as it did before the change. A clip that was already scheduled behind the stopped one stayed silent.

Streamed speech was checked in the audio package's browser tests on a real Web Audio clock, with a main thread held 60 of every 70 ms: buffered and streamed clips meet with 0.000 ms between them and keep a 300 ms pause exactly; no app provider streams. Open: the start notice on a busy MMD stage trails the sound by up to 73 ms, so the caption message is sent that late; the caption window was not recorded; the owner has not listened to the takes. The MMD before ranges are 80.7 to 155.3 ms and 1202.7 to 1212.7 ms in the saved traces of [PR 456](https://github.com/lschneiderny/airi/pull/456); the first report gave 81 to 164 and 1189 to 1213, which no saved trace shows. The next section settles Stop on MMD.

### Stop speaking inside the lead-in (2026-12-19)

[Issue 457](https://github.com/lschneiderny/airi/issues/457): on MMD a Stop pressed in the last 40 ms of the lead-in still let the opening through. The probe pressed the real Stop button in the floating chat at set offsets, in the running app on Linux (`pnpm qa:display` with a private audio sink), and recorded the sink. It logged the input, the bus messages, the gate's decision on the audio clock, the fade, the caption messages and the MMD library act. In its last runs it also recorded the stage and the chat window: the face as screenshots every 35 ms on VRM and every 135 ms on MMD, the whole stage and the chat at the screencast rate, and the caption channel's text drawn into the chat window, because the caption window opens only from the tray.

Each time is in ms from the first sample of the turn, on one of these clocks:

- **Render:** when the audio thread renders the first sample, estimated as the wall time of the `start` call plus the scheduled lead. The estimate is good to about 10 ms: a stop posted 8.4 ms after it on VRM still reached the gate 0.7 ms before the sample.
- **Gate:** the gate's own decision, the audio clock when it took a withdrawal or passed audio, minus the scheduled time of the first sample. This clock decides whether a stop came before render. It is good to one render quantum, 2.7 ms.
- **Output:** when the first sample leaves the device, predicted from `getOutputTimestamp` and checked against the recording on the turns that played. The output came 29 to 43 ms after render in these runs. The recording and the prediction agree within 0.2 to 13.5 ms in a run; that spread is the output calibration, not an uncertainty of the render clock.
- **Input** is the pointer-down event's timestamp. **Receipt** is when the chat page ran its handler, and **post** is when the stop left the chat window. The probe's dispatch time is when CDP sent the click. It is the trigger, not a threshold: the browser stamped the event 2 to 25 ms after it.

The cause was the main thread of the stage. On MMD it renders at 30 fps and is busy for most of each frame, so every message to the page waits about 32 ms for its turn; with no model or on VRM it waits 0.1 ms. The stop took two such deliveries, a lookup of the turns and then the interrupt, so input to stop on MMD took 33 to 113 ms. Inputs 69 ms or more before the first sample's output were silent, and inputs 38.9 and 10.9 ms before it played 109 and 123 ms of sound with a caption.

The stop now takes one delivery, and a worker receives it, off the page's main thread. The worker is the only one that picks turns: the first time it hears a request, from the bus or from the page, it fixes that request's turns as they stand and withdraws each one's playback gate. The page answers the bus and interrupts the turns the worker returns. It uses its own list only when there is no worker or the worker fails. Each delivery of a stop carries its own request id, so a retry is a new choice, and a turn that opens after the worker fixed a request's turns is never stopped by that request.

A gate is an AudioWorklet node between one response's clips and the playback mix, so it runs on the audio thread. While none of the response has passed it, a withdrawal silences it for good, and the clip announces its start, caption, speaking state and lip input only once its gate has passed audio. Once audio has passed, a withdrawal changes nothing, and the page's stop fades it over 100 ms as before. A gate cannot recall samples it has already passed, so a stop that reaches it after render always fades. A stop reaches only the gates of the turns it names, so a stale message cannot mute the next turn.

| Before the change, MMD standing | Main (two deliveries) | One delivery, no gate |
| --- | --- | --- |
| Input to stop at the playback | 33 to 113 | 8 to 37 |
| Inputs before output that still sounded | -38.9 and -10.9 (109 and 123 ms of sound) | -13.6 (93 ms of sound) |

At the final revision, pre-render stops on every rig and gait were silent, with no caption and no visible mouth movement:

| Rig, gait, trial | Input / post, render clock | Input, output clock | Gate | Result |
| --- | --- | --- | --- | --- |
| MMD standing, stop | -37.6 / -35.1 | -80.0 | withdrawn -32.7 | silent, no caption, mouth closed |
| MMD standing, stop | -8.9 / -6.4 | -44.5 | withdrawn -0.7 | silent, no caption, mouth closed |
| MMD standing, new message | post -17.9 | | withdrawn -22.0 | old turn silent; the new turn played at +2471 with its caption |
| MMD standing, stop | +22.2 / +24.6 | -13.9 | audible -0.7 | samples already rendered: 178 ms of sound, 100 ms fade |
| VRM standing, stop | -26.3 / -21.1 | -56.6 | withdrawn -22.0 | silent, no caption, mouth closed |
| VRM standing, stop | +1.2 / +8.4 | -40.0 | withdrawn -0.7 | silent, no caption, mouth closed: before render on the gate clock |
| VRM standing, new message | post -18.8 | | withdrawn -11.3 | old turn silent; the new turn played at +287 |
| VRM standing, stop | +32.2 / +33.6 | +3.5 | audible -0.7 | rendered: 124 ms of sound, 100 ms fade |
| VRM walking, stop | -9.9 / -7.8 | -45.1 | withdrawn -0.7 | silent, no caption |
| VRM stopping a walk, new message | post -19.6 | | withdrawn -22.0 | old turn silent; the new turn played at +223 |
| VRM walking, stop | +37.1 / +39.3 | -5.2 | audible -0.7 | rendered: 134 ms of sound, 100 ms fade |
| MMD walking, stop | +23.1 / +26.0 | | audible 0.0 | no lead-in; 100 ms fade |

A second MMD standing and VRM standing run gave the same results, with stops at -37.7, -9.6, -27.1 and -6.3 ms all silent. MMD walking had no lead-in on 19 turns, because the library does not act her while the generated body carries the walk, so there is no window before the first sample; stops at +23 and +62 ms and a new message at +20 ms faded over 100 ms. Before the final revision the same gate kept every MMD standing input from -97.5 to +1.6 ms silent.

What the screen showed, from the recorded frames:

- **Mouth:** on the played turns it opened from about +140 ms on both rigs and moved until the clip ended. On every cancelled turn it stayed closed.
- **Caption:** on the played turns the caption channel carried the text from +1 to +53 ms. On cancelled turns it carried none.
- **Gesture:** on MMD the lead-in beat that started before the stop (-119 to -15 ms) cleared by +113 to +223 ms, and no later beat played; a played turn went on to beats at +576 and +1380 ms. On VRM a cancelled turn kept its arms at rest, apart from a small lift from the lead-in at +88 to +188 ms; a played turn raised an arm at +95 ms and gestured again at +800 ms.

In one MMD run, recording the face slowed the chat window. A click sent 40.9 ms before render was stamped 16 ms before it, and the page ran its handler 7 ms after render. The stop reached the gate after render, so the clip faded after 162 ms of sound, like any stop after render. The gate cannot help when the chat window itself receives the input late. That run's numbers are not in the table.

The audio package's browser tests check the gate on a real Web Audio clock at 48 kHz, recording every output sample:

- A gate withdrawn before the first sample stays silent while the main thread is held 40 ms past it, for buffered and streamed clips. Every sample before a later marker clip is exactly zero.
- A gate withdrawn after audio fades and announces the clip.
- A withdrawal on a settled group leaves the next group alone.

Open, found here and not caused by this change: on MMD a turn's first sound comes 1.1 to 2.2 s after the send, against 0.1 to 0.3 s on VRM, on main as well. Checked on Linux KDE only; macOS is not checked.

### Authored pauses in streamed speech (2026-12-20)

[Issue 481](https://github.com/lschneiderny/airi/issues/481): a streaming provider received a whole reply as one text input, and its audio parts played back to back, so `<|DELAY 1|>` between two sentences left no silence. In the controlled replay of issue 376 on a4819f0e3, two sentences with 3.35 s of audio spanned 4.35 s in all four buffered runs and 3.35 s in all eight streamed runs.

`SpeechStream` now gives the provider each run of text between BREAK and DELAY pauses as its own input, so no audio part can span a pause, whatever parts the provider returns and whether or not they carry text. The first call starts with the speech, and each later one when the first text to speak after its pause is released, so it synthesizes while earlier audio still plays and a pause at the end starts none. A provider that ends its input early fails the speech, as before. The first part after a pause waits that pause after the end of the audio before it on the playback clock. Before any audio, a pause counts from when it was written, as in the buffered pipeline. Pauses around text that returned no audio add up. Other controls still arrive with the text. A pause after the last text is not held: the producer settles when its audio ends. Only a later producer of the same response could follow it, and the app opens one producer per response. No shipping provider streams.

The live runs replayed the same turns in the running app on Linux, in a KWin session of `pnpm qa:display` with a private audio sink: the development MMD rig and AvatarSample A, standing and walking toward the cursor. A controlled provider replaced only synthesis: it decoded the replay voice and returned 100 ms PCM blocks. The split variant returned one part per sentence of its input. The merged variant returned its whole input as one part without text. Everything after the provider, including the response, the playback, the speech acting, the captions, and the lips, was the app's own code. Each scheduled buffer was logged on the Web Audio clock. A Stop was pressed through the floating chat's Stop button 400 ms into the pause of a second pause turn, and the sink was recorded.

These are measurements from the earlier live replay, before the final changes to listener cleanup. The 12 saved runs cover both rigs standing and walking, with buffered, split and merged input. The pre-fix comparison uses the original replay above.

| Audio clock | Buffered | Streamed before | Streamed after, split | Streamed after, merged |
| --- | --- | --- | --- | --- |
| Span of the pause turn, 3.35 s of audio | 4.35 s | 3.35 s | 4.35 s | 4.35–4.363 s |
| Silence of a written 1 s DELAY | 1000.0 ms | none | 1000.0 ms | 1000.0 ms |
| Largest gap in the turn without a pause | none | no gap of 20 ms or more reported | 17.3 ms | none |

All 12 runs kept the full second of silence. Every walking pause began while the character was turning or walking. The first report grouped buffers less than 20 ms apart. Comparing each buffer's scheduled start with the preceding buffer's end gives the following details.

- With merged input on MMD while walking, two 6.7 ms gaps within the speech brought the total span to 4.363 s. With split input on the same walk, the control turn without a written pause had about 141 ms of gaps in total. The longest single gap was 17.3 ms. The other 11 control turns had no gaps.
- The first buffer took at most 150 ms of preparation. The buffer after the pause took none.
- The caption after the pause appeared 24 to 52 ms after output began on MMD and 26 to 30 ms before output began on VRM, with about 25 ms of output latency. The merged provider returned no text, so it showed no captions.
- The second sentence's stresses use its scheduled start on the playback clock. Its start notice sets speaking state and starts mouth movement.
- Stopping during the pause kept the following speech silent. The recorded output measured zero RMS from 0.3 to 3 seconds after Stop, and no caption followed. The next turn spoke in all 12 runs. Two streamed MMD walking runs had gaps of up to 6.7 ms in that next turn.

The final listener changes were tested with the response and playback code. The live replay ran on KDE only. The owner has not listened to the takes.
