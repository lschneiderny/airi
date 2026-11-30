# Emotion silhouettes and touch sides

Date: 2026-11-24
Status: accepted. Replaces the emotion posture rows of architecture 4c as the [whole-body performer ADR](2026-11-11-whole-body-performer.md) adopted them, and corrects the side convention of its 4d touch reactions.

## Context

An animation audit of the MMD body reviewed every emotion's peak with the face hidden. Sad, flustered and love shared one silhouette, the hand to the chest. Happy, surprised, awkward, sleepy, question and curious stood within a few degrees of neutral, because 4c's rows are small trunk and shoulder offsets, which the layer scaled up uniformly (`scale`, 1.5 to 6 times). A larger copy of a small offset is still the same pose. Touch had two faults. Every poke also fires Natural's surprise impulse, and the surprise lifted both hands, so a poke read as a bilateral, low hands-out pose. The reaction layer also read the stage's touch `x` as her right. The stage reports `x` from the viewer's side, so `+x` is her left, and Natural turns the head away from `+x`. The trunk and the guarding arm flinched toward the poke, and a pet leaned away from the hand.

## Decision

1. **Each emotion is a whole pose, written at its final size.** `scale` is removed. A posture names the trunk's pitch, roll and yaw per segment (`hipsPitch`, `lowerPitch`, `midPitch`, `upperPitch`, `lowerRoll`, `midRoll`, `hipsYaw`, `lowerYaw`, `midYaw`), the pelvis height and depth, and three arm blocks: `arms` for both arms, `sideArm` for the arm on the emotion's side and `farArm` for the other one. Each block holds clavicle elevation and protraction, flexion, abduction, twist, elbow, pronation and wrist flexion. Support is a multiple of the side (`support: number | null`) instead of `'centre' | 'side'`. The shift is full from a clear pulse up and, below that, lies between the emotion's side and the stance she had when the emotion first asked for it, because the posture keeps the last planned support until its own next shift: a support held to the end of the episode left her on the emotion's leg through the next trial's baseline. A weaker band is the same pose scaled by its weight. Neutral writes nothing.
2. **Every emotion has its own line of action, weight, openness, height, asymmetry and tempo.**

   | Emotion | Silhouette |
   | --- | --- |
   | Happy | Lifts and opens: the chest arches up, the shoulders go back, the arms open forward and out with the palms forward; a quick underdamped arrival that bounces once. |
   | Sad | Folds inward and down: an 18-degree slump over hips that tuck under, the pelvis sinks, the shoulders drop and roll forward, the arms hang in with curled hands; a slow, overdamped arrival and a sigh. |
   | Angry | Squares up: the trunk hinges forward over a lowered pelvis, the shoulders rise and come forward, the arms stay in by the sides with the elbows bent and held back, fists. |
   | Think | The thinking hand at the chin, the other arm folded across the belly under it, weight on the side foot with the waist leaning over it. |
   | Surprised | Snaps back and up: the trunk arches back over retreating hips, the shoulders jump, both open hands come up in front with the wrists back; an underdamped startle that settles to 35 %. |
   | Awkward | The hand into the hair, the other arm drawn in, the shoulders hunched, and the hips and chest turned away as the weight retreats onto the far foot. |
   | Question | A palms-up shrug with a side bend: both forearms turn up, the near shoulder lifts and the trunk leans to the side over the far foot. |
   | Curious | Leans in from the waist with the arms drawn back, weight half onto the side foot. |
   | Love | Opens the chest toward the viewer and lifts it, the hand to the chest, the other forearm drawn in under it; a slow, soft arrival with a larger sway and a deeper breath. |
   | Flustered | Interrupts the reach and turns away: both half fists pulled in at the chest, the hips and trunk turned and the weight on the far foot; a fast, jittery tempo. |
   | Sleepy | Sags back and lists: the pelvis drops and slides forward under a trunk that leans back and rolls to the side, the arms hang heavy, the weight on the side foot; a slow sway and deep breath. |

   Tempo also differs in the modulation of the idle generators: happy quickens and widens its sway a little more (tempo 1.2, amplitude 1.3), love slows and widens it (0.8 and 1.4, breath 1.15), flustered widens it slightly (1.1), and sleepy now sways slow and wide (amplitude 1.5, against 4c's 0.6, because a drowsy body sways more, not less). Happy, sad, angry and surprised centre the weight; think and sleepy stand on the side foot and curious half on it; awkward, question, love and flustered retreat onto the far foot.
3. **The hand to the chest belongs to love alone.** Sad and flustered no longer request a form. Awkward requests `hair-touch`, only on a rig whose solver reached the hair key (`capabilities.hairTouch`), because an unreached form retries every tick.
4. **The far arm beside a held form comes in with the form.** A pose whose `farArm` completes a contact form (think, love, awkward) brings that arm in with a smooth step over weights 0.3 to 0.6, so a slight band does not hold an arm out across the body without the hand it supports.
5. **Touch `x` is read from the viewer's side.** A body poke turns, rolls and shifts the trunk away from the touch. The poked side's arm guards first (3 Hz, 0.6 damping, released after 0.6 s), bringing the forearm across in front of the side with the elbow a little out rather than clamping the arm in, which ran into a slim rig's torso proxy; and the far arm follows 0.12 s later through a softer response, at 0.35 of the guard when the poke is fully to one side. A head poke raises the poked side's guard and, on a rig that reaches it, requests the `hair-touch` form on that side for 1.4 s. A pet leans the trunk into the hand, rolls the near shoulder in and drops both shoulders. The give rises with a 0.25 s time constant and relaxes with 0.7 s, and the lean follows the same give, so both let go slowly after the hand leaves. The pet pulls the support to the hand's side with the give and returns it to the stance she had as the give lets go.
6. **A startle from a poke leaves the arms to the reaction.** A surprised pulse that starts within 0.25 s of a poke moves its arms and hands at a quarter of their size and keeps the trunk recoil, so the contacted side protects itself first instead of both hands presenting.

## Consequences

- Tests that pinned 4c's values were re-pinned: the surprised startle's held elbow, the slump size, the anticipation size and the touch side signs. New tests require every pair of emotions to differ in the trunk and weight by 3 degrees and in the arms by 5 degrees or a held form, and require the strong band to equal the clear band scaled by 1.5.
- The rest pose holds the clavicles about a degree above their lower limit, so the pet's shoulder drop saturates there. The roll-in and the lean carry the near side's give.
- Natural still owns the head. A strong sad pulse pitches Natural's head back about 13 degrees while the trunk slumps, which reads as a sad body under a lifted head. That is Natural's posture and is reported, not changed here.
- The hair-touch approach path is the gesture solver's; it is not changed here.

## Amendment (2026-11-25): accents in the stride, touch that answers the spot, sharper silhouettes

A second animation audit reviewed emotions during speech and walks, the touch sides, and the weaker bands.

1. **During a walk an emotion is an accent the stride absorbs.** Its arm joints hold for 0.3 s, then let go at her next change of stance foot (or 0.6 s later) to a fifth of their size through a 1.2 Hz critically damped follower, and come back when she stands. Hand shapes, the trunk and the pelvis stay. A held form is let go once absorbed, so love does not walk with a hand on the chest. A surprised pulse dips the pelvis 0.03 leg lengths while she walks (`startle`). The stride itself does not hitch: a startle that shortens or catches the next step needs a locomotion input, for example a step-scale or startle hook that the performer feeds the gait from the merged plan. That belongs to the walk and is not built here.
2. **The silhouettes are sharpened where the audit could not name them.**
   - Surprised throws both open hands up beside the head with the palms out and the chest back, so the recoil carries into both hands before it settles to its held share.
   - Question is the shrug: the elbows stay in, both forearms turn palms up, and the near shoulder lifts while the far one drops, an uneven lift.
   - Happy lifts through the chest, with a deeper upper-back arch and the pelvis forward, and opens the arms low and forward with the palms forward.
   - Sad takes the lower neck down 14 degrees with the slump (`neckPitch`), so the head goes down with the chest. Natural's head posture is still its own; the neck term is the emotion's. This replaces the consequence above that left a lifted head over a sad body.
   - The far forearm of love and think folds across the belly in front of the body instead of pointing forward, with enough shoulder flexion to clear a chested rig's torso proxy.
   - Flustered's fists sit a little wider and lower in front of the chest. Fists pulled into the chest met the bust proxy, and the projection stepped the upper arm.
   - The hand to chest anchor goes 0.15 arm lengths up from the chest seed, onto the upper chest above the bust, where at 0.05 it stopped on the front of the bust.
3. **During speech love ties its lift to the line.** While she speaks the chest lifts 4 degrees and the trunk turns 5 degrees toward the far, speaking hand, eased in and out over about half a second.
4. **A poke startle leaves the arms to the guard by region.** After a body poke a surprised pulse moves no arm or hand; after a head poke it keeps a quarter, as before.
5. **A body poke answers where it landed.** The trunk curls round the spot: the hips shift and the chest turns away while the waist leans away and the chest bends back toward the spot, so the poked flank closes in a C instead of the whole trunk leaning away. From 0.15 s she looks down at the spot through the neck for 0.8 s, further for a low poke. The far arm follows 0.3 s after the guard, not 0.12 s, in its own low shape, so the poked side stays the focus.
6. **A held pet inclines the head into the hand.** The neck rolls 8 degrees toward the hand with a small bow, and the near shoulder lifts to meet it while the far one drops, replacing the drop of both shoulders.

The touch reaction and sad now write neck channels. They add to Natural's head through the performer like every other layer term, and owned groups still receive none. Tests that pinned the earlier touch signs, the poke startle's arm share and the surprised held elbow were re-pinned.

## Amendment (2026-11-25): love's hand clears the body model, and a startle reaches the step

After the [body model](2026-11-25-body-model.md) replaced the trunk's authored bodies, a third audit checked the emotion poses against it and the combined performance.

1. **The hand to chest sits 0.075 arm lengths up from the chest seed, with the settling headroom.** At 0.15 the held hand met the author's neck and hair bodies and the forearm the mid-chest volume as the trunk and head moved under the held key: `emotion-bands` read up to 983 guard scans and cap hits on five of eight rigs. The form now keeps `KEY_HEADROOM` as the stroke keys do, because the trunk breathes, sways and bends under it; the chin and front-low contacts still take none. The hand still rests on the upper chest beside the sternum, a little lower than before. This supersedes the anchor height in item 2 of the amendment above.
2. **A surprise during a walk checks the stride.** Item 1 of the amendment above left the step unhitched. Each surprised pulse now raises a startle at the pulse's intensity (`BodyEmotionModulation.startleSeq` and `startle`). The stack passes it on with the layer's other modulation, counting every new one whatever the layer's weight, since a pulse's posture starts from zero weight on the tick that raises it. The performer reports it in `frame.startle`, and the host hands it to the gait on the next tick (`LocomotionInput.startle`). The gait alone answers, by its own rules: see the [natural walk refit ADR](2026-11-23-natural-walk-refit.md). A poke's startle is the same surprised pulse, so it reaches the step without its own path. Standing, nothing reads it.

### Consequences

- On eight rigs (seed 1) `emotions`, `emotion-bands`, `emotion-compose`, `touch` and `walk` read zero collisions, guard scans, cap hits, holds and penetration. `pops` fails only on one velocity step of the right upper arm at 200.65 s of `emotion-bands` on two rigs, which the run before this amendment shows too.
- Each emotion's peak on four rigs matches the reviewed boards of the earlier amendment, except that love's chest hand rests lower. On the reference rig the emotion table still passes `pairs-from-neutral` (22/22); its smallest separation reads 2.120 instead of 2.162 because love's trials vary more and widen the pooled sigma (10.41 to 10.61 degrees), not because any two emotions came closer.
- Love during speech is unchanged: the chest hand does not settle into the body as the line goes on, and the ribs do not carry its emphasis toward the speaking hand. That needs the speech emphasis in the emotion layer, and is not built.

## Amendment (2026-11-26): love's hand settles while she speaks, and the chest beats with the speaking hand

A fourth audit held the combined performance for love during speech: the chest hand stayed upright in front of the sternum at one height while the other forearm beat at waist height, so the two read as separate gestures. The consequence of the amendment above that left this unbuilt is replaced.

1. **While she speaks, the hand to chest settles into the body.** The emotion layer solves, once per rig through the gesture layer's own solver, a second key for the held hand to chest: the wrist 0.08 arm lengths lower on the chest (0.06, 0.04 or 0.02 where that does not clear) and toward it, the elbow as low as the joint limits let it hang, and the wrist flexed 20 degrees more so the hand lies on the chest. The key clears the trunk with the settling headroom, along the whole way from the held key, and its wrist must still end at least half the asked height lower; on a rig where none does, the hand stays held. The layer sends the offset of that key from the held one with its request, at her speaking's share (`MergedPerformancePlan.armForm.settle`), and the gesture layer adds it to the held key while the arm holds the form. The form is held whole above weight 0.5, so its settle is not scaled by the emotion's weight. Silent, the request carries no settle, and love's standing silhouette is unchanged.
2. **Each stroke of the speaking hand turns the chest toward it.** Love's `speech` gains `beat`: 3 degrees more of the turn toward the speaking hand at love's weight, starting as the gesture layer reports the stroke, peaking 0.12 s later with its hit and returning over 0.5 s, as that stroke's own torso pulse does. The hand on the chest rides the turn. Natural's voice emphasis is not the cue, because it reaches the body on few of the onsets the hand strokes. The beat does not lift the chest: a lift against the stroke's forward torso pulse halved the chest's pitch on each stroke.

### Consequences

- On Chisa, Chisa swimsuit, Ellen and Vivian (`emotion-compose`, seed 1, 14.2 to 16.6 s), the held wrist sits 0.03 to 0.04 leg lengths lower in the chest's frame and up to 0.03 further forward, where the body's surface lies lower on the chest, and the elbow 0.05 to 0.09 nearer the midline, as much lower and as much further back; the chest's turn range over the window grows from about 5.4 to 7.2 degrees. On eight rigs `emotion-compose`, and on four `emotions` and `emotion-bands`, read zero collisions, cap hits, guard scans and holds; `emotions` is bit-identical to the run before this amendment.
- On rigs whose trunk volumes stand out in front of the upper chest, the settled hand still stands a few centimetres off the upper chest in profile: the forearm rising from the lowered elbow crosses the trunk, and the solve holds the hand out until the forearm clears with the settling headroom.

## Amendment (2026-11-30): the gesture layer solves the settled key from the key the arm holds

Decision 1 of the amendment of 2026-11-26 had the emotion layer solve the settled key from the rest arm and send its offset as 26 joint angles. The gesture layer added that offset to the key the arm actually holds, which it solves from where the arm was when love came. When love comes while she is already speaking, a gesturing arm holds a different key from the rest arm's, the offset no longer leads to a lower key that clears, and the hand stays held: on the Ellen fixture rig love's hand did not settle at all for the rest of the line.

1. **The request carries a share, not angles.** `armForm.settle` is her speaking's share, from 0 to 1, sent for a form that settles. Hand to chest is the only such form, and its settle (0.08 to 0.02 arm lengths down, 0.03 in, the wrist 20 degrees more flexed) moves from the emotion layer to the form's own entry (`ARM_FORMS['hand-to-chest'].settle`).
2. **The gesture layer solves the settled key once per hold, from the key the arm holds** (`BodyReach.settledKey`), with the same search, headroom and half-the-drop rule as before, and goes on toward it by the share as before. The emotion layer no longer solves keys.

### Consequences

- Love's hand settles while she speaks on every fixture rig where a settled key clears from the key the arm holds, including when love comes during speech; on the Ellen fixture rig it now does, where before it stayed held.
- Motion changes only where the two keys differed, which is love during speech. Every other behavior is unchanged.

