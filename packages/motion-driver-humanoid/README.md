# `@proj-airi/motion-driver-humanoid`

This package defines renderer-neutral humanoid rig and body-intent types and
deterministic motion algorithms for reusable character motion drivers.

## Entry points

- `./body-model`: `buildBodyModel`, which fits her hard volumes, soft garments, limb radii and rest arm clearance to a
  skinned mesh in its bind pose; `lockedClothing`, the locked garments' rest shapes the arm guard also clears;
  `armTestCapsules` and `armTestSamples`, the arm test's capsules and sample points, which a host uses to measure a
  rendered arm against the volumes; `summariseBodyModel`, the counts and rest a diagnostic reports; and the
  `BodyMeshSource` and `BodyModel` contracts.
- `./clip-mask`: `buildClipBoneMask`, which reports which bone groups a clip animates.
- `./clip-meta`: `deriveClipMeta`, `effectiveLayer` and `slugLabel`, which turn a clip bone mask, duration and name into a layer, kind, loop flag and label.
- `./director` exports the pure stance, locomotion, clip, and look-request director. It also issues
  `visit` walks toward the cursor, keeps her where a wander or a visit took
  her for 45 to 150 s, and accepts `idle` clip requests as the weakest source.
- `./idle-clips`: `pickIdleClip`, which picks the clip the user allowed for
  idle that she plays when Natural's idle draw starts an unasked clip: each
  clip rests for its kind's repeat time and the last one is not picked again
  while another rests. Natural decides when; the caller sends the pick to the
  director as an `idle` request.
- `./dynamics`: `secondOrderCoefficients`, `advanceSecondOrder`, `createLagChain`,
  `createInertializer`, `softLimit` and `minJerk`, for scalar secondary motion.
- `./noise`: `deriveSeed`, `gaussian`, `createDriftNoise` and
  `createActivityGate`, for independent seeded drift and moving holds.
- `./foot-contact`: planted foot anchors, eased contact, shared pelvis reach
  correction, signed knee pre-bend, body-turn step arcs, and placed-step arcs
  (`planFootPlacement`).
- `./library`: the library performer that plays `@proj-airi/motion-library` on any humanoid. `chooseTravel` is motion
  matching over the travel index: from the live pose's ankles, speed and the lean that says which foot carries her,
  the goal's distance, turn and urgency, and the entry that just ended, it scores every start, stride, stop and step the
  role allows (or keeping still) and rejects entries by role, chaining, support and facing. Each candidate is rolled
  out greedily to the goal through the entries that chain from it, so a short walk takes the strides that land on it,
  a goal behind her turns on the spot first, and one too near for a walk takes short steps that share the way evenly.
  The plan counts the turn she takes to `facing` once she stops, which moves her along her way, so the stop or the
  last step lands short of the goal by that much. From rest, toward a goal ahead, she takes a way that ends within
  0.02 leg of it even when a walk that overshoots would be quicker. A stride that suits the
  urgency carries on; another style plays as an accent or where its stride lands her nearer the goal, and the seed
  breaks near ties. `chooseAct` is directed selection for a wave, nod, bow, touch reaction or speech beat (by stress strength: the offer for the strongest, the small beat for weak ones): the hand whose aim points
  at the person, timed to the asked beat, preferring the arm the gait swings forward and the small wave while she
  walks; the reaction for the touched region; never a whole-body act while she walks; and the seed and the last choice
  vary near ties.
  `createLibraryPerformer` plays one timeline in leg lengths: travel entries aligned on the foot that stays planted,
  stretched up to 10 % (a short step up to 30 %) to land on the goal and turned toward it within each entry's turn window about the planted
  foot's pivot, the rest loop between walks. When the goal changes before a stride's stepping foot has loaded, the
  performer re-chooses at the same phase, so a reversal brakes or pivots over that foot instead of taking another
  stride toward the old goal. Acts layer over whatever she does: the arms crossfade into the act over its preparation
  and back over its recovery, the trunk and head add the act's turn, and an act that interrupts another eases the arms
  over 0.3 s. A whole-body act (the bow) plays in place of her rest, holds a goal until it ends, and returns to her rest
  from where it left her. A wave to someone more than 50 degrees round her side first takes a step that turns her on the
  spot until they are 15 degrees off her front, so the waving hand stays off her face as they see it. Someone behind her
  takes a second turn, and the wave is chosen when it ends. A host that
  keeps her feet and facing passes `turnToWave: false`. `cancel()` ends the act that plays from where it is, easing a
  layered act out and blending a whole-body act back into her rest. The frame's `act` names the act
  that plays, its time, its weight and the body groups it holds; `readLibraryActs` folds frames into a
  `LibraryActReading` that also keeps the last interruption, which act cut which, for a host's diagnostics. Speech (`LibraryIntent.speech`)
  hands it the stresses still to come and those that sounded in the last `SPEECH_SYNC_SECONDS`, 0.05 s, as seconds from
  now, each with an id of its own that every delivery repeats, and it times a speech beat to each one strong enough: it
  chooses the beat once the stress is within the beat's preparation and starts it so the stroke lands on the stress
  within a frame, with the hips shifting first, the ribs next and the hand last. While a beat prepares,
  each delivery turns its clock toward its own stress, still to come or just sounded, and keeps it when the stroke then
  lands within 0.05 s of the stress. Otherwise, or when the stress is not listed any more, the beat is dropped, and a
  stress still to come gets another if there is time. A stress gets at most one stroke, and none when it is too close
  for any preparation. The performer knows only what the last delivery said: when the playback stops or slips after it,
  the stroke lands off its stress by that much.
  `speechLead(stress, allowance)` says how long her first sound should wait for the opening beat to prepare, within the
  allowance, and `cancelSpeech()` eases out a beat that has not struck. At rest she changes which leg carries her at a loop exit after a few breaths, chosen from the
  seed. Ordinary attention (`look`) leads with the eyes and lets the head follow with a spring, within limits that
  narrow while she walks, and it returns to her way before a start, stop, turn or nearby goal. A goal that differs from
  the one her eyes last answered and lies beyond `ARRIVE_TOLERANCE` and more than 30° round her starts a lead on that
  update (`attention.leading`): the eyes go toward it and the head follows, before any step turns her, until she faces
  it within 10°. A goal that only drifts never starts one; a running lead keeps its 10° hold while its goal moves less
  than `ARRIVE_TOLERANCE`, and a goal that moves further must lie 30° round her to lead afresh. From rest, such a goal
  takes her attention back from any look on the update it arrives, as her first step would. `attend: false` keeps her
  eyes and head off every look and lead, for a host's look-at switch, and leaves her steps as they are. Within 10° of straight behind
  her, the matcher reads the goal on the side the eyes chose, so the turn goes where she looks. A per-model style
  (`energy`, `armCarry`) scales acts and the rest hang, and zero for both is the calibrated default. A 0.3 s blend
  smooths every switch. A library without turns reports a goal behind her as a `needs-turn` fallback and stays at rest; keeping
  still answers a goal she has not reached only when no entry would bring her within `ARRIVE_TOLERANCE` of it, and
  that is a `too-near` fallback. A step from a stance swings her round its planted foot's pivot, and the matcher plans
  with where that orbit leaves her hips: a turn on the spot pivots on the foot nearer the goal, so her hips move toward
  it, and through the turn they cross along the orbit's chord. After a walk, each turn to `facing` (two for a facing
  further round than one turn step) pivots on the foot that carries her on along the way she came by the least, or
  moves her least when neither does, so the end of a walk never runs backward. A turn on the spot ends in the stance's
  width with its hips over the middle of the feet; the matcher plans with where that exit leaves them. Travel ends in
  the even rest, on both feet, and she moves her weight onto one leg only after a few breaths. After a turn to face,
  her hips settle over her feet over the 1.2 s of a change of rest instead of the 0.3 s blend, so what is left of the
  pivot does not slide her back along the way she came. `buildLibraryRig` reads a rig's rest joints
  (library axes, rest rotations at the identity, as MMD bones and the normalized VRM humanoid rest) and calibrates it:
  only hips are required, a missing trunk bone passes its turn to the bone below, and `travel` is withheld with a reason
  (`travelStatus`) when a leg bone is missing, a leg is collapsed, the legs are uneven, or an ankle rests off the floor;
  such a rig still stands and waves, and `restingLibraryPose` is its calm standing pose. It also measures how far the
  resting arms must hang out to clear the hips (`arms`), which the solver applies against the library's own hang. A
  renderer that measured her body passes its hard volumes as `body` (`LibraryBodyVolume`, each on the library bone it
  moves with); the solver then opens each arm, resting or acting, about her chest's forward axis at the shoulder just
  far enough that the arm test clears them on the solved pose, up to `ARM_CLEARANCE_MAX`, and eases an opening it no
  longer needs back within 0.2 s, never through a volume. When nothing up to the cap clears, it keeps the opening that
  overlaps least. `report.armClearance` gives each side's opening and the overlap left. MMD
  passes no body: its arm guard clears the resting arms. `createRigSolver` turns library frames into
  that rig's world rotations: each limb through its rest turn from the T-pose, root travel scaled by the rig's leg
  length, and each planted heel or ball anchored on the ground where it landed by a two-bone leg solve, lowering the
  hips when a leg cannot reach. A planted foot keeps the heading it landed with unless it pivots on its ball; a foot
  planted where it already stood (`plant`) keeps the heading of its heel-to-ball line, and keeps that turn off the
  track while it pivots on its ball, until it lifts. A
  heel or ball roll is re-pitched up to 25 degrees so a rig with a longer or higher foot keeps its ankle near the
  track's. A ball rolls on the toe joint (`heldPivots`), and planted toes bend there instead of dipping under the
  ground; a flat foot's ball never tips below its heel; a lifted foot's ankle rises just enough to keep its heel, ball
  and toe sole on the ground or above it, because the tracks, authored on the reference body, carry a late-swing heel
  and a toe-off ball a little below it. Hosts that measure planted feet read the points `heldPivots` gives. A foot
  `plant` seeds with `onBall` keeps its ball where it stands until the track's own pitch sets the heel down, so a
  takeover from a stance on the balls of the feet does not lift or slide the toe joints.
  `libraryActRequest` turns an act into a director request whose duration is the act's longest track.
  `createLibraryTrial` drives a controlled scene through `decideBody`: goal cues are debug walk goals, wave and nod
  cues gesture requests and a bow a full action, touch and look cues go to the performer, and the trial reports each
  act's end to the director as a host does.
  An intent's `facing` turns her on the spot toward that heading once she has rested half a second without a goal, as
  toward the viewer after an arrival; that turn ends without a second `arrive`. `createStageTravel` is how an app stage
  plays travel: it takes the director's goal and facing in model units, withholds goals from a rig that cannot walk,
  and returns her root (x, z and heading) with the rig pose relative to it, so the renderer places a node at the root
  and writes the pose under it. A goal is a place on the ground line: within a quarter leg of the line she walks to it
  at the depth she stands, and beyond that the goal leads her back toward the line, bending the walk by at most 10°
  (`stageGoalDepth`), because turns on the spot otherwise carry her ever further toward the viewer. Its `mode` maps the playing entry to the director's locomotion modes, and the director's
  `arrivalTolerance` input lets a stop that lands within a fraction of a step count as arrived.
- `./acting`: the acting contract that settings stores and stage routing read without loading the motion library: the
  act labels a host offers (`LIBRARY_ACT_LABELS`), the director clip ids that name them, and the per-model
  `LibraryStyle` with `clampStyle`. Settings stores keep a map of styles by model id through
  `sanitizeLibraryStyles`, read it with `libraryStyleOf` and change it with `nextLibraryStyles`.
- `./look-at`: `createTurnPlanner`, the turn-step contracts, and `aimEyes`.
- `./locomotion`: `createLocomotion`, a deterministic procedural gait with root
  motion, planted world foot anchors, body channels, and arm swing.
- `./retime`: `planRetime`, `sourceAt` and the `TimeMap` contract, which plan a clip's playback time around trusted
  cue times and contact intervals before the director accepts it.
- `./performance`: `createBodyPerformer`, a pure whole-body performer on a
  120 Hz grid, its rig/input/frame contracts, channels, FK, arm-key solver,
  collision corrector, and extensible `PerformanceLayer` contract. Its act
  layer plays the whole-body form of the idle behaviour Natural's idle layer
  started (`BodyPerformanceInput.idle`); it schedules nothing itself. A stance
  shift moves her weight fully onto one foot and, once the other carries 5 % of
  it (support 0.9), re-plants that foot: one `BodyFootStep` in
  `frame.footSteps`, 0.5 s, lifting 0.045 L. A foot that stood near straight
  turns out 8 to 12 degrees, and a turned-out foot comes back to within 3
  degrees of straight, so the front view sees its angle change. The step's
  `offset` sets the foot down at another width, -0.02 to 0.08 L out from its
  standing place and at least 0.05 L from where it last stood, and -0.03 to
  0.05 L forward. A placement is absolute, so re-plants never add up. The host's
  foot stage plays the step. A foot let go in the air lands before her weight
  moves; once it lands, her weight settles onto it, so she stands on one leg
  again. A hand clasp (4e act 6) asks the gesture layer for the
  two-hand `clasp` at the front-low anchor, lets the hand away from Natural's
  side go first, and rocks the pelvis fore and aft by 0.012 L, two to four
  rocks below 0.35 Hz, with both feet turning onto their balls by the lean of
  the legs while it goes forward; a rig that cannot reach the anchor rocks with
  hanging hands. A heel raise (4e act 11) lifts the pelvis 0.012 L and turns
  both feet toe-down 14 degrees through their `FootPitch` channels, which the
  host's foot stage turns about each ball, two or three times; its variant 1
  bounces on the heels, twice as many raises at 0.6 of the size, each 0.3 to
  0.45 s. A hair tuck
  (4e act 8) asks the gesture layer for `hair-touch` from 0.1 s, the combing
  fingertips at the side of the head at the tragion, the palm toward the head
  where the wrist allows it, then for `hair-sweep` from
  0.9 s, one ear breadth further back, which the arm reaches from the held touch
  without going home, and lets go 0.9 s before the end; the head tilts 4 degrees
  toward the hand (`TUCK_TILT`). A hand inspect (4e act 5) asks for
  `nail-curl` (variant 0, the palm up with the fingers curled) or `nail-flat`
  (variant 1, the hand flat with its back up) from 0.1 s and lets go 1 s before
  the end. While Natural's own idle glance holds the gaze
  (`input.gaze.idleAct`), the act aims the gaze at the key's wrist from the
  eyes (`traits.eyes`, the bind midpoint of the eye bones; the head bone on a
  rig without them), because the key is only half an arm length away; a higher
  glance takes the claim and the hand stays up unseen. The scripted kinds
  (`BodyScriptedKind`) have no `case` of their own: one interpreter plays their
  phase tables (`ACT_SCRIPTS` in `act-scripts.ts`, idle variance plan 3.1).
  Each phase moves to a pose (trunk, head and each arm, degrees from rest,
  mirrored by the act's side) on a minimum-jerk path from the last, with an
  optional wave on top eased in and out over the phase; Natural times the
  phases (`BodyIdleAct.phases`), and the act plays from Natural's start
  (`BodyIdleAct.start`), so it ends when Natural ends it. Arm offsets go through
  the relaxed followers' inverse, as the stretch's do, on the pose as the
  release fades it. Natural's glances aim the gaze as the look-around's do,
  only while its `idle-act` claim holds. Every table ends at rest, and the
  host's test checks that each kind has as many phases as Natural times. The
  self-touch kinds (`BodySelfTouchKind`: eye rub, cheek scratch, lip tap,
  thigh drum, nape scratch, head rub) take the lead hand to the key of the arm
  form of their name (the index fingertip on the eye, the cheek or the lips, as
  the thinking hand's; the hanging hand moved in onto the side of the thigh; the
  fingertips behind the head at the nape or on the back of the head, reached
  from behind with the elbow up and out and the shoulder on its other branch,
  `otherShoulderBranch`, abducted past 90 degrees). The act does not blend
  toward the key itself: it asks the gesture arms to hold the form
  (`plan.armForm`, with the seconds of its rise and of its way home, `actKey`),
  so the hand travels the reach a gesture's does, cleared of the body and fed
  forward through the active followers, and goes home cleared of the body. A
  joint-space blend on the act layer's relaxed followers arrived 0.05 to 0.07
  arm lengths short of the key as the motion began, and stepped the upper arm
  at the end of the lip tap's rise on the QA rigs. The motion, a wave of the
  wrist or of the finger curls (`curl`), rides the held key as offsets
  (`plan.armOffsets`), because the gesture layer's override replaces the act
  layer's arm channels. Let go early, the arm comes home over its last phases
  or the act's own release, whichever is shorter, and its offsets fade over
  the same time, so the arm frees no later than the act does. A rig without the act (`selfTouch`: no finger
  bones, every finger bone for the lip tap, the drum and the nape scratch, or the key out of
  reach) plays nothing, and the face acts fade over 1 s when let go, the acts
  behind the head over 1.2 s. Those go home over their last two phases through
  the form's via (`ARM_FORMS[form].off`): the elbow opens 30 degrees and lifts
  the hand off the head before the arm lowers, because the elbow trails its
  course and a straight way down brought the hand onto the head, and let go
  while the hand still rose, the reach's upward speed carried it in. The head
  stays ahead until the hand is off (`holdHead`), so a look does not turn the
  head into the hand; the eyes take the look at once.
  While the hand is on the face or the head, Natural's `idle-act` claim holds the gaze and the act
  aims it straight ahead on her body, level, so the head stays where the key
  was solved. The hands-together kinds (`BodyHandsKind`: hand rub, hand wring,
  thumb twiddle) take both hands to the two-hand `clasp` keys, held by the
  gesture arms as the self-touch keys are, 4 degrees further forward at the shoulders because the
  clasp's lower palm lies on the body's surface; the rub bends both elbows
  together so the hands slide along each other, the wring turns both forearms,
  and the twiddle circles the thumbs (`thumb`, `opposition`) about a pose
  centred inside their limits. Since S4b two more take both hands to their own
  two-hand key (`HANDS_KEYS`), which `BodyReach` solves for both arms together
  as it does the clasp: the clap, whose palms meet at the midline in front of
  the chest at the end of its second phase after rising apart (the arms reach
  the key over 1.75 phases, `reach`, and the open hands' offsets close on it), and the push
  stretch, whose hands go out at shoulder height, fingers interlaced and palms
  out, before the shoulders come forward. A rig without the act (`hands`: its
  key out of reach, or for the twiddle not every finger bone) plays nothing,
  and they fade over 1 s when let go. The wrist glance (`wristGlance`) lifts the
  forearm across the front, the back of the wrist toward her eyes, and aims the
  claimed gaze at the key's wrist as the hand inspect does. Since S5a the held
  posture `clasp-hold` takes both hands to the clasp key and holds them still
  for Natural's 20 to 120 s hold while breath and sway play on, under `hands`
  like the others. Since S5b `contrapposto` holds her weight on the drawn leg
  and, in proportion to the weight she carries, takes the pelvis a quarter
  further over the stance foot (the rest's 1.25 gain), drops the free hip 2
  degrees more and counter-tilts the chest 2.5 degrees more, eased over 1.5 s
  each way; without leg joints the pelvis term is left out. Since S5c
  `hands-on-hips` holds both hands, or the lead one (variant 1), at the `hip`
  arm form, under `hands`: the palm rests on the front of the hip between the
  hip joint and the crest (ANSUR II's women), elbow out, solved from her side
  round toward the front until the hand clears the body. The key is solved at
  rest, so the act stands her square (`plan.support` 0) until the way home. The
  gesture arms hold the key itself, so weight shifts and the redrawn hanging
  pose, which carried a key taken as offsets from rest up to 0.09 and 0.12 arm
  lengths off the hip, do not move the hand. Since S5d `hands-behind` holds
  both hands at the `back-hold` arm form, low on her back near the midline,
  the right hand over the left, the wrist neutral since the hands are hidden
  from the front, and stands her square as hands on hips does. The hands go in
  and come out through a via (`BACK_HOLD_VIA`, offsets on the held key: the
  forearms turned 30 degrees out and the arms 10 degrees further out), so the elbows swing back before the hands turn in behind her;
  let go, the forearms turn out in half the release. A
  stretch's elbows fold to bring each hand along the straight line from where
  it hangs to where it reaches (Morasso 1981), the far arm 120 ms behind, fed
  through the relaxed arm followers' inverse (`followerInverse` with `used` 0);
  an arm swing pushes both arms forward together at the relaxed upper-arm
  follower's period, the forearm swinging on through the elbow and the hand
  trailing it through the wrist, and each hand flicks open (`open` for 0.15 s)
  at its arm's forward peaks (4e act 7). A shoulder roll (4e act 2) circles one
  clavicle forward, up, back and down over 1.8 s, carries the upper arm round
  after it and turns the chest a little; the head rides along with a small
  tilt.
- `./motion-trace`: `MotionTraceV1`, little-endian float32 block codec, canonical
  humanoid parents, and `MotionTraceRecorder`. The recorder accepts plain vectors
  and rest-normalised world quaternions in +Y up, +Z forward axes, removes hips
  heading and stores parent-relative rotations with continuous quaternion signs.
  Call `start(header)`, `sample(time, wall, readN, rootPos, channels)`, `event(e)`,
  `stop()`, then `drain(from, count)`. Times are seconds; samples rebase time and
  wall to frame zero, while event times are already relative to frame zero.
  Samples outside recording are inert; starting again discards the old capture.
  Drain is non-destructive and supports arbitrary ranges across 600-frame chunks;
  only the first range includes the header (with total frames) and sorted events.
- `./secondary-solver`: `SecondarySolver`, the particle solver for hair, cloth and ornaments on the author's physics
  rig, its table contracts (`SecondaryRig`), and `applyHang`, the rest-sag rule.
- `./types`: canonical humanoid and finger bones, rig traits, positions, rotations (with `rotationToMatrix` and `mirrorRotation`), and body intents.

## Usage

```ts
import type { BodyIntent, HumanoidBoneName, RigTraits } from '@proj-airi/motion-driver-humanoid/types'

import { decideBody, initialBodyDirectorMemory } from '@proj-airi/motion-driver-humanoid/director'
import { createFootContact, planFootSteps } from '@proj-airi/motion-driver-humanoid/foot-contact'
import { aimEyes, createTurnPlanner } from '@proj-airi/motion-driver-humanoid/look-at'
```

Create one foot-contact planner per rig with mesh-local bind hip, knee, and ankle
positions. Call `step(input, dt)` with explicit seconds, the requested pelvis
translation, and the previous solved ankle positions/yaws. Weights are in [0, 1].
Use an ankle baseline (not the toe or mesh minimum) for `footBaselineY`. The
returned pelvis offset includes the drop and lateral clamp; apply it before IK.
Apply the returned foot targets and knee pre-bends before the renderer's IK pass.
Bind hips must already be reachable within a 6% leg-length drop; this planner
handles stance sway, not vertical teleports or locomotion.

Contact eases over 0.3 seconds. Anchors stay fixed until contact has fully released
and is requested again. Clip foot weights and ducking reduce the contact target;
animated knees receive no pre-bend. Renderer adapters retain ownership of bone
rotations and solving IK.

`planFootSteps(turnSteps, anchors, pivot, swingHeight = 0.3)` accepts newly issued
commands with `foot`, relative `yawDelta` (radians), and `duration` (seconds). Play
the returned steps sequentially, sampling each with elapsed seconds. Each arc lifts
`swingHeight` model units at its midpoint and lands at the anchor rotated about the
pivot. Feed the landed ankle back to the contact planner after releasing that foot.
`setAnchors(anchors)` re-bases the planted anchors without re-easing contact, for
example when the gait hands its final anchors back after a walk.

```ts
import { createTurnPlanner } from '@proj-airi/motion-driver-humanoid/look-at'

const turns = createTurnPlanner()
const frame = turns.step({ targetYaw: 0.5, facingYaw: 0 }, 1 / 120)
```

Target and facing yaw use the stance frame: +Z forward, positive yaw toward +X.
Feed actual facing back each frame; when the facing command is applied directly,
feed back `frame.facingYaw`. The whole-body performer plans the head and torso
toward a gaze target; this planner only decides when the feet turn the body.

`aimEyes` computes per-eye world-aligned angles from world positions and a
target; adapters must account for each animated eye parent's orientation before
applying these angles. Neither helper imports renderer math types.

A continuous yaw error above 60 degrees starts a turn after 0.5 seconds; an
error above 90 degrees starts immediately. Turns finish planted steps, aim for
15 degrees remaining, stop below 20 degrees, and wait 1.5 seconds before
restarting. Pass `home: true` when the target is where the body rests facing,
such as the viewer: a continuous error above 20 degrees then starts a turn after
0.15 seconds, so the feet follow a look home closely, and the turn takes equal
steps of at most 22.5 degrees that end on the target. `turnSteps` contains events emitted once at step start, alternating
left/right feet, each lasting 0.4 seconds with at most 22.5 degrees of signed yaw
(45 degrees per pair). The facing follows each step on a minimum-jerk profile,
so it starts and ends every step at rest. A turn ends with both feet on the new
facing: when its last step leaves the other foot more than 3 degrees off it,
`stance` names the foot that stepped last for 0.3 seconds, and then the other
foot squares up in a step of yaw 0. The performer centres her weight while a
turn's steps go and leans her 0.7 onto `stance` for the square-up, both in
about half a second. Event timestamps are elapsed seconds since controller
creation. A foot-contact adapter consumes the events; this module never moves
feet or writes bones.

Pass `allowTurn: false` while another planner owns facing, such as locomotion:
no turn steps are planned and `facingYaw` passes through. Pass `feetCarried:
true` while another writer carries her feet, such as a gait or library travel
through its hand-back: she stands centred, as through a turn, so neither heel is
lifted about its ball when the writer hands a planted heel back.

Time is supplied only through `dt` in seconds, with no clocks or randomness.
Dwell, step and refractory boundaries are split inside a tick rather than
quantized to it. Non-finite target angles become zero; coincident or non-finite
world targets aim eyes forward. Negative or non-finite `dt` advances no time.

### Locomotion

```ts
import { createLocomotion } from '@proj-airi/motion-driver-humanoid/locomotion'
import { WALK_URGENCY } from '@proj-airi/motion-driver-humanoid/types'

const locomotion = createLocomotion({ traits, seed: 7 })
locomotion.rebase({ x: homeX, yaw: 0 })
const frame = locomotion.step({ now, goalX, urgency: WALK_URGENCY, arriveFacing: 0, enabled: true, idleSupport, plantedFeet }, 1 / 120)
```

`traits` are `GaitTraits`: leg length L, ankle baseline, bind hip-to-ankle height,
bind ankles, and bind hip joints (`bindHips`). Pass the hips: without them each hip is taken to sit above its ankle, and
a rig whose ankles stand behind its hips walks with its feet ahead of its body and its knees bent. Step on the fixed 120 Hz grid. Positions are world model units on
the ground line (y = 0, travel along x). Yaw 0 faces the camera, and walking faces
+/-90 degrees. The reference step is 0.625 L at 1.44 Hz, so `v_ref = 0.9 L` per
second; `urgency`, in [0, 1], scales it by `urgencySpeedShare`, linear through (0, 0.4), (0.3, 0.6), (0.6, 1) and
(1, 1.35), so `STROLL_URGENCY` (0.3) and `WALK_URGENCY` (0.6) from `./types` keep the former stroll and walk speeds
exactly. Speed ramps at up to `v_ref` per second,
leaves rest at a quarter of that, and stops exactly at `goalX`. The stride, the swing, the foot roll, the pelvis and the
turns were refitted to walking adults on 2026-11-23; the
[natural walk refit ADR](../../docs/ai/adr/2026-11-23-natural-walk-refit.md) holds the measures.

A walk shorter than one reference step turns toward the goal before moving. For longer walks, a start that must turn up to
100 degrees opens with the foot on the side it turns to and
turns the body over its first 2.0 steps from standing, about the loaded hip until the first strike and then about the new
stance hip, its gaze half a step ahead so the eyes and head leave first, or
over 2.4 steps when it carries an on-spot turn's yaw rate; a wider turn first turns the excess on the spot through `planFootSteps`
(at most 45 degrees per 0.45 second step), and the walk takes the last 90 degrees over without a stop. From the first
braking tick after departure the body turns to `arriveFacing` over 2.6 steps, longer for a turn wider than 90 degrees.
A new arrival facing during braking changes the target from the current yaw and yaw rate. A goal behind her that is worth
a walk is a reversal instead: from the first braking tick the body turns toward the new heading through the viewer over
2.8 steps at a steady rate, half done at 40 percent of them, without turning sooner than a foot set before the goal can
bear; its first step past the viewer lands at least 0.2 L ahead of the planted foot along the new
heading, but no more than 0.35 L ahead of the standing root, and once that step lands the same walk sets off the other way with the turn still under way, without a
settle or a turn on the spot. Its gaze runs 0.8 step ahead of the turn, so the eyes and head leave first. A goal that
comes during the settle starts a new walk at once. The look-ahead of every turn stays within 40 degrees of her facing,
and the trunk's lean into a turn scales with the speed. Each foot lands
turned toward where the body faces a step later, at most 42 degrees from her facing at the landing and within 55
degrees of every facing its stance sweeps (at the middle of them when a reversal sweeps more), and the trunk
leans into the turn. After the root stops, closing steps bring the feet to their bind stance at her facing, and the gait
returns to `idle` after both feet have been planted for 0.45 seconds. A turn without a walk still turns on the spot: it
leaves and reaches its facing at rest, the first step eases in, the last eases out, and the steps between are linear. A walk starts with a 0.22 second preparation (architecture 5.4): the root holds while the phase carries the
weight onto the stance foot, the pelvis dips 0.008 L and the trunk draws back 1.5 degrees; the first foot lifts as it
ends. The trunk's lean follows an under-damped response (omega 5 rad/s, zeta 0.55), so it overshoots once as she stops,
and the pelvis dips 0.006 L over the settle.

The ordinary modes are `idle`, `turning`, `starting`, `walking`, and `stopping`.
An optional `step: 'sidestep'` on the input requests a lateral correction. At
departure, a goal within exported `SIDESTEP_MAX_LEGS` (0.6 L) keeps the current
yaw, including at arrival, and uses `starting`, `sidestepping`, then `stopping`.
The limit is a tuning value from the owner's ruling of 2026-11-21 to step onto
a resting pointer without turning. The leading foot opens the stance and the
trailing foot closes it, using the existing swing, plant, and support cycle.
Each pair travels at most the reference step length (0.5 L), with minimum-jerk
root travel, flat feet, and a pelvis reach floor for the lateral stance. Both
feet land before the next pair or the settle. Withdrawing or replacing the goal
finishes the current pair before yielding; disabling or rebasing retains the
gait's immediate-stop behavior. A farther goal follows the ordinary walk,
including its arrival turn. Omitting `step` preserves the ordinary gait.

A startle checks a walking stride. `LocomotionInput.startle` takes the performer's `frame.startle` from the previous
tick (a sequence number and a strength in [0, 1]); a new sequence number while a walk is under way slows the root's
travel by up to 0.8 and the step rate by up to 0.6 of the strength over a 0.7 s sin² bump (`CATCH`), so the step in the
air lands late and short and the next keeps the walk's period. The speed law carries on from the unchecked speed.
Standing, turning on the spot, sidestepping or settling, and with the input omitted or unchanged, the gait is untouched
([natural walk refit ADR](../../docs/ai/adr/2026-11-23-natural-walk-refit.md)).

No two strides are the same. `createLocomotion({ variability })` (default `fittedStrideVariability`) varies stride
time and stride length from step to step by `WALK_PACE_FIT`, fitted with `WALK_STRIDE_FIT` to the 14 everyday walks of
100STYLE: consecutive steady strides differ by 2.3 % in time and 3.3 % in length, and carry 0.117 and 0.169 of their
difference into the next. Each is a log-normal draw with a mean of 1 for every step from the stride form
(`variability.pace`), on the streams `deriveSeed(seed, 0)` and `deriveSeed(seed, 1)`; `2` and `3` are unused. The
carries are under what a draw eased from one heel strike to the next reads by itself (0.2), so the steps draw
independently. Capture holds a few strides on one curve at one speed, too few to read a drift over 4 or 16 strides, so
nothing varies slower than a step. Before issue 270 a 1/f source with time constants of 1, 4 and 16 strides set the
coefficients of variation to Beauchet et al. 2005's 1.8 % and 3.9 %; its strides changed less than capture's and
carried 0.6 to 0.8 of their difference into the next. A stride's time scales the step rate and its length the speed
command, with the cadence law evaluated at the unvaried speed so the two stay independent; the goal is still reached
exactly. One walk of 2 minutes holds too few strides to judge the carry, so
`walk-form` reports it and `pnpm lab:motion3d walk-strides <run>...` pools several runs.

The walk's form differs from stride to stride too (`variability.form`, 1 by default). Each arm's upper arm swing, elbow
bend and clavicle turn, the palm's two turns, the chest's pitch with each step and the pelvis's travel forward and back
draw a size and a timing at every heel strike, each on a stream of its own from `deriveSeed(seed, 4)` on (`StrideForm`,
`locomotion/stride-form.ts`). Their spreads, and how much of its difference a stride carries into the next, are
`WALK_STRIDE_FIT`, fitted to the 14 everyday walks of 100STYLE over consecutive strides on the same curve at the same
speed and held equal to `packages/lab-tools/fixtures/motion3d/walk-strides-v2.json` by a lab-tools test; change them
only by fitting again (`pnpm lab:motion3d walk-strides fit`). The travel's size draws its own change net of the
stride's pace, 0.092 of the whole 0.151, since the stride's time and length already move it (issue 292). A size is log-normal with a mean of 1, and each draw eases
from one heel strike to the next, so no part steps. Strides that peak at different times average to a smaller mean
stride, as capture strides do, so each swing takes the factor that keeps its mean stride at its fitted size
(`StrideSwing.keep`): over six 15-minute walks the mean strides stay within 2 % of a walk that does not vary. The varied
pelvis travel never lowers the pelvis past the room the reach floor leaves, so the feet, the heel strikes and the leash
are those of the walk without variation. Before this, only the arm's timing drifted, by 0.007 to 0.010 of a stride from
stride to stride against capture's 0.040, and every size repeated. Pass `{ pace: 0, form: 0 }`
for a periodic walk (the structural tests do).

Planted foot targets are frozen world anchors. Landing targets are re-planned until
75% of the swing, so the stance stays symmetric about the hip while the speed
changes. A full stride's stance is centred 0.14 of the step behind the hip joints and 0.55 of their spacing wide; a foot
set down beside a stopped root stands on the bind ankle line. The pelvis drop is the design bob, sized from the
planned stance spans, the true hip joints and each foot's roll, plus a reach floor that may lower it by at most 0.05 L
for off-centre stances. The bob plans the leading leg to reach `WALK_LEG_FIT.reach` of its length at a heel strike,
0.998, the median of the 14 everyday walks of 100STYLE, as far as the rig's leg holds it: a rig's leg IK misses its
target past 0.993 L, so every rig plans at 0.992 L, one thousandth inside that limit, where the knee is 14 to 15
degrees bent at the strike (capture 2.7 to 15.2). The swinging foot is most toe-down `WALK_LEG_FIT.hangAt` of a stride
after its own heel strike, 0.702, and turns toe-up for the next strike from there. A lab-tools test holds both values
equal to `packages/lab-tools/fixtures/motion3d/walk-legs-v1.json`; change them only by fitting again
(`pnpm lab:motion3d walk-legs fit`). A leash shortens root travel if a planted ankle would end farther than 0.993 L
(`GAIT_REACH_SHARE`) from its hip;
`leashClamps` counts those ticks and stays zero in normal driving. `frame.body` holds
`GaitBodyChannels` (pelvis translation with positive `pelvisLateral` toward the
character's right, and torso rotations in radians); `writeGaitChannels` from `./performance` maps a whole frame,
arm swing and hand included, into the performer's `gait.channels`, which blends them by `frame.weight`. While `frame.weight > 0`, the gait owns the foot
targets: seed it with the contact planner's planted anchors (converted to world),
and hand `frame.feet` back through `setAnchors` when it returns to idle. Pass
`frame.root.yaw` to the turn planner as `facingYaw` with `allowTurn: false` while moving.
`frame.body.lowerBodyYaw` turns the pelvis by `6 deg * strideScale` with the leading leg, and `frame.body.twist`
carries it up the spine as a counter-rotation (lower, mid and upper torso at -0.25, -0.55 and -0.35 of it, 0.03, 0.06
and 0.09 steps late) with a head counter of minus the torso's yaw 80 ms later, so the head stays near the travel
line (architecture 5.2). Each lag is a link of architecture 3a's lag chain, a critically damped response to the
segment below (`f = 1 / (pi lag)`), so the segments are not samples of one phase: each answers a change of stride, a
start or a stop with its own dynamics. `chestCounterYaw` keeps its old meaning for other readers.
`frame.armSwing` swings the arms as pendulums the trunk drives (Pontzer et al. 2009, J Exp Biol 212:523; Meyns, Bruijn
& Duysens 2013, Gait Posture 38:555), not as copies of the leg phase: the drive is the shoulder girdle's counter-rotation
(the upper torso's twist link over the full pelvis twist, times the step rate over the reference rate, so its size is
`speed / v_ref` at a steady walk). The clavicle takes it at once and protracts with the forward swing (`clavProt`),
and in the ordinary walk rises with it (`clavElev`); each upper arm takes it 25.9 ms later, the reference walks' median shoulder-to-upper-arm lag (bands-v5 walk
`chain.shoulder-upperArm.lagMs` p50); the elbow bends after its upper arm, and the performer passes that swing to the
elbow's follower without its cascade link or drag (architecture 5.3 as the drive's target). In the ordinary walk the
sizes, the lags and the form are `WALK_ARM_FIT`, fitted to the 14 everyday walks of 100STYLE and held equal to
`packages/lab-tools/fixtures/motion3d/walk-arms-v2.json` by a lab-tools test: as the mean of the two arms at a full
stride, the upper arm swings 11.413 degrees from back to front about its 2 degrees of flexion, as far forward as back;
the elbow bends 13.062 degrees more at its most bent than at its straightest, 0.035 of a stride after its upper arm;
and the clavicle turns 1.824 degrees forward and back and rises 1.846 degrees with the forward swing. The elbow's bend
is a sinusoid once a stride and one twice a stride: 0.245 of the first's size peaks with it and 0.072 an eighth of a
stride before it, each the styles' median, so the
elbow goes on straightening through the back swing and at its straightest is as it hangs. The upper arm swings forward
against the chest by 0.835 of what the chest pitches forward with each step (`WALK_PITCH_FIT`), so it does not ride the
chest's nod. Before the fit the sizes were 35, 34 and 6 degrees, set from other clips and by eye, the elbow trailed by
40 ms and was held straight through the back half of the swing, the clavicle did not rise, and the arm rode the nod. A sidestep keeps its own sizes: flexion `2 deg + (16 deg forward - 12 deg back)`, the
clavicle 3 degrees and the forward hand 3 degrees toward the midline (`abduct`). In the ordinary walk each arm takes
its own stride form (`variability.form`), so the two arms are not mirror copies of one phase. A start, a stop or a halt
reaches the arms through the trunk's links, so a halted walk leaves each arm on its swing and lets it settle instead of
dropping it in a tick; the performer's followers (architecture 3a) are the pendulum that finishes the motion. The right
arm swings 0.781 of the left (every swing term times 0.781), the mean left-dominant asymmetry of adults walking
overground (directional arm swing asymmetry index 21.9, Killeen et al. 2018,
https://www.nature.com/articles/s41598-018-31151-9); the fitted sizes are the two arms' mean, so the left arm takes
1.123 of them and the right 0.877. In the ordinary walk the palm also turns with each stride as
capture walks' does (`WALK_HAND_FIT`, fitted to 26 capture walks of six people): the forearm turns 2.201 degrees either
way, 0.174 stride after the hand is furthest forward, and the upper arm 6.1 degrees, 0.487 stride after it, both
times the arm's swing share. Each turn draws its own size and timing at every heel strike (`StrideForm`,
`WALK_STRIDE_FIT.armTurn` and `forearmTurn`), as the capture walks' turns go their own way from the arm's swing. Until
issue 294 both took the upper arm's draw, so one signal moved the upper arm and, through the twist bone of an MMD rig,
the forearm: the gate read them in lockstep. On the rigs the swing alone turns the palm 4.5 to 4.8 degrees at the
upper arm's lag, and the twist's drive adds about its own size on top, so the palm turns more than the fit; its size
stays inside capture's band. Before issue 282 the arm rolled 2.5 and 4.5 degrees with the elbow's timing, set by hand, and the
palm turned about a quarter of capture's. It turns about a palm that faces backward of the thigh: the walk turns
the forearm in by `WALK_HAND_FIT.palmBack`, 21.446 degrees, fitted to 26 capture walks of six people and held equal to
`packages/lab-tools/fixtures/motion3d/walk-hands-v2.json` by a lab-tools test; change it only by fitting again
(`pnpm lab:motion3d walk-hands fit`). Before the fit the walk held the rest's palm to the thigh. The performer feeds the
turn through its followers' inverse, as it does the other swung joints. The wrist and fingers come from the performer's
followers.
`frame.lookAhead` is the world yaw she is about to face: during a turn it sweeps from the facing the turn starts at to the
final facing as a minimum-jerk move over every step but the last, so it never steps and leads the body by one step;
otherwise it is the walk heading. `lookAhead - root.yaw` is the turn the gaze leads by, so a host can aim the gaze there
and let the head lead the turn (architecture 5.5).
With `traits.foot` (each foot's ankle height and heel and ball distances) every foot also carries
`roll` (architecture 5.1): it strikes on the heel at `14 deg * min(1, strideScale)`, is flat from 12 % of the stance,
rises onto the ball from 62 % to `-32 deg * min(1, strideScale)` at lift-off, and swings back through flat to the next
strike. `roll.ankleOffset` is the ankle's displacement from `target` as the foot rotates about `roll.pivot`, so that
point holds still; `target` keeps its meaning. Without `traits.foot`, and in turns, every roll is 0.
`ballRoll(foot, pitch)` is the same ball-pivot roll for a standing foot the gait does not carry, such as the
performer's heel raise: a host turns the foot toe-down about its ball by the performer's negative `FootPitch` channel.
`input.style` (`GaitStyle`, default `NEUTRAL_GAIT_STYLE`) sizes the walk without changing its structure: speed,
stride at a given speed, bounce, foot lift, roll, pelvis twist and list, step width, the torso's counter-twist, arm
swing, elbow carry (eased so the forearm never rises past 85 degrees from hanging at the front of a wide swing), arm
hang, trunk lean, head carriage (`frame.body.neckPitch`), the wrist's carriage beyond the rest's
10 degrees of extension (`armSwing[side].wristFlex`, palmar positive) and the hand's closure (`frame.handCurl`: 1 the
rest hand; `writeWalkHand` in `./performance` blends it into the `open` shape toward the low end of
`GAIT_STYLE_BOUNDS.handCurl` and into the `fist` toward the high end, as offsets from `DEFAULT_ARM_REST_POSE`), the push
off the trailing foot (`push`: above 1 a deeper toe-off and a quicker swing start, below 1 a slow swing start, never less
toe-off than the gait's), the knee's give after each strike (`load`, up to a bounce of 2's loading dip) and the chest's
fold (`fold`: chest pitch, the shoulders rounded by half of it, the head keeping half off its line of sight). Like every arm
term, the hand rides the gait's weight: standing, the hand shape stays the emotion layer's. Ratios are 1 and offsets 0 in the
neutral style, which reproduces the refitted walk exactly, and `GAIT_STYLE_BOUNDS` holds each value inside the range
acted walking styles span. Between walks the style follows its input at once; a walk or a turn under way eases into a
new one with a 0.5 s time constant, so a change shows within a step or two. A bouncy style bends the knee after each
heel strike, not at it; a list wider than the gait's lowers the pelvis by how far it raises the stance hip; the style's
roll acts on full strides only, and the roll is scaled against the style's own full stride.
The rig limits a style's step: `stepLimit` is the longest full step, as a share of the gait's, whose trailing leg asks
a bob of at most 0.06 L at lift-off, with the leg reaching as far as the plan above lets it. A rig whose ball sits under its ankle (stilettos, short robot feet) gets a limit
under 1 and walks with shorter, quicker steps, shorter still when the goal's urgency hurries her, until her top
cadence slows the walk instead; a rig without `traits.foot` is not limited. `frame.limited` names the
style values the rig held below the style's ask, and `qa:motion3d run` records each change as a `gait-limit` marker.
The performer eases each walking arm's back swing into the room the rig has behind the hip (`BodyCollision.backSwing`,
probed once per rig in 1 degree steps up to 36 degrees): the swing is unchanged to half the room and never passes it,
so a wide style's swing slows into a tail or a skirt instead of stepping off it. A walking arm opens at least 1.5
degrees beyond its rest hang, or to the gait's floor of 12 degrees out at the back of the swing and 16 at the front
where that is wider. The pelvis travels forward and back with each step about the walk's average progress by a fit to the same walks
(`WALK_TRAVEL_FIT`, which a lab-tools test holds equal to `walk-travel-v1.json`): its forward speed swings by 0.143 of
the walking speed, and it is furthest forward 0.369 step after the heel strike. The upper body follows the pelvis
through each step: the chest rolls against the pelvis list by
0.35 of it, 0.06 step behind; the trunk's three links, the neck and the head pitch with each step by a fit to the 14
everyday 100STYLE walks (`WALK_PITCH_FIT`, which a lab-tools test holds equal to `walk-pitch-v1.json`): the three
links of the trunk 0.24, 0.98 and 0.50 degrees, the neck 0.15, and the head's own link by what leaves the head pitching
0.49 degrees in the world; and the elbow trails the shoulder by 0.04 s.
`walkStyleFrom({ mood, energy, baseline, urgency })` turns the performer's mood, the host energy, a character's
`GaitBaseline` (a card's walking baseline, owned by `@proj-airi/stage-shared/character-state`) and the goal's urgency
into a style (the walk style ADR, `docs/ai/adr/2026-11-23-walk-style.md`); a calm mood at resting tension and energy
0.5 with no baseline gives the neutral style. Valence, arousal and energy extend the wrist and sadness, fatigue and
tension let it drop toward the forearm's line; tension closes the hand toward a fist, most with arousal, and a calm
positive mood opens it; a baseline's `armCarry` extends the wrist a little and opens the hand, and its `armSwing` above 0
closes it a little. Each mood also shows in the legs and trunk: arousal and gladness push off harder, fatigue and
sadness slowly; tension loads the step, most with arousal, and fatigue loads it too, and a push below 1 rises out of
the loaded knee slowly; sadness folds the chest, narrows and shortens the step, less as arousal rises, fatigue folds it
a little and gladness opens it. Tension alone lowers the step, but with arousal the foot lifts clear. Tension squares the shoulders to the path and holds the elbow lower, so an angry walk carries it 8 degrees.
Fatigue bends her from the hips more than at the neck. An arm swing wider than the walk's comes from the shoulder: the
elbow's front bend gives back what the shoulder adds. An urgency above `WALK_URGENCY` leans the trunk forward, up to 6
degrees more at 1; at or below it, or omitted, the urgency changes no style value.

`rebase` teleports the root, re-plants both feet at the bind ankle offsets, and
makes the next frame `idle`; use it for drag and teleports. The seed only breaks
first-foot ties.

`decideBody(input, memory)` from `./director` returns a `BodyIntent` and the
next memory. It realises Natural's long idle states (`input.idle`): it sits
when Natural has settled her in (after 120 s of idle, `IDLE_TO_SIT_MS`) and
sleeps when Natural sleeps, with the matching stance clip, or, when the slot is
empty, sets `BodyIntent.rest` to `rest` or `doze` for the performer's
clip-free rest layer. It refuses both while she must stand, and holds each
stance for at least 3 seconds (`STANCE_MIN_DWELL_MS`). It has no timer of its
own: with both `idle` flags false (no idle drive) she never sits or sleeps. The
clip-free rest takes its architecture 4f pelvis lateral gain of 1.25: the
pelvis goes further over the stance foot than the posture takes it, by a
quarter of the stand's offset before it was fitted (`UNFITTED_FULL_SUPPORT`).
A stance shift while she rests changes her legs: the act takes her full weight
to the leg she did not stand on, re-plants the foot she leaves, and the rest
layer keeps her on the new leg, so over a long rest she stands on each in turn. Her hands are clasped low in front (the two-hand
`clasp` at the front-low anchor) or hang, chosen per rest by the seed, one in
two; a rig that cannot reach the anchor keeps them hanging. The rest's
tension is 4f's 0.2 and the doze's 0.1 on 4c's K scale, read as an offset from
its neutral 0.40 (`followerK`, below), so her arms hang looser while she rests
and looser still while she dozes. So that a rest or a doze reads apart from
standing in one still, both round the chest, drop the shoulders and bring them
forward, and let the hanging arms go heavy: the upper arms roll in and the
elbows let go. The rest tilts the head toward the stance leg. The doze droops
the head between nods and sinks the pelvis a further 0.002 L, and each nod's
sink takes the chest, the lower trunk and the knees with it; between nods the
chest and knees give a little in a slow aperiodic drift. The settling rolls down
from the pelvis through the chest to a later head dip. On waking, the trunk lets
go within 0.8 s, before the head and gaze come back, and her weight comes back
to 0.6 of the leg she rested on, so her legs stand up with her chest and the
free knee keeps a little softness.

On a stage with a ground line, `decideBody` also owns where she goes:
`BodyIntent.locomotion` carries the goal x, its reason (`approach-chat`,
`approach-cursor`, `return-home`, `wander`, `tool`, `debug`, `enter-stage` or
`stay`) and the urgency, which `GOAL_URGENCY` sets per reason: a wander ambles at 0.2, a visit, the walk home and the
corrective step onto the cursor stroll at 0.3, an unfolded chat draws her at 0.5, a tool and an entry walk at 0.6, and a
chase hurries at 0.75. She approaches the chat on a new `attend.chatOpenSeq`, and walks there for the come-here
tool too, stopping at `chat.standX`, the one spot beside the chat that the host measures from her body width and
the chat window (`chatStand` in `@proj-airi/stage-ui-mmd`). Until she arrives the goal follows that spot, because the
chat window can still slide into place after it opens; on arriving for the chat she turns toward `chat.x`.
She chases the cursor while
`attend.untilMs` is open (the host stamps it from the character mind's `attend`
intent, 60 s after a poke, pet start, drag or sent message; the conductor
dispatches it only under the Natural driver, so under the classic driver the
director gets no attend counters or window), returns home
`RETURN_HOME_DELAY_MS` after the last reason, and wanders in roam mode only,
when Natural forwards the mind's idle draw (`input.wander`, a new `seq` per wander).
The errand's `pick` chooses a visit below `VISIT_SHARE` (0.6) when one is possible;
the director draws only the wander position, and keeps that pick while a wander
waits. On arrival she stays for the errand's `lingerSeconds`, which the mind drew
with it, before she walks home; `memory.wanderStay` names the errand until she
leaves where it took her, and the host ends the errand then.
The walk home waits while `chat.coversHome` is true: the desktop page found a free chat overlapping her rectangle at
home. It starts on the first frame after the chat closes, folds, attaches or moves clear. A walk home already under way
when a chat moves over home ends where she is (`goalEnd` outcome `cancelled`), a walk home a clip holds goes, and the
walk home comes back `RETURN_HOME_DELAY_MS` later. An attached chat never counts, because it follows its anchor. Go home is the user's own request and still walks
under the chat. The saved home does not change.
A wander goes at least three leg lengths, or, where three legs fit on neither
side, half the longer free side but never less than one leg length. The
director holds an asked wander while she cannot walk yet and refuses it without
ground, outside roam mode, on arrival from another goal, without room to wander,
or after `PENDING_GOAL_TTL_MS`; `memory.wanderAnswer` reports the answer, which
the host passes back to Natural. Without an idle drive nothing asks, so she
never wanders. A chase or a visit ends at once, before `GOAL_MIN_DWELL_MS`,
when the cursor on the stage comes within its stop distance (`CHASE_STOP_LEGS`,
`VISIT_STOP_LEGS`); a chase waits until its predicted rest point reaches the
cursor. Under the owner's D16 ruling of 2026-11-21, once that chase has stopped,
`memory.cursorStepPending` allows one corrective stroll onto the cursor, clamped
to her zones, before the goal dwell. She must be idle with no goal, still inside
the attend window, with the cursor on stage within `CHASE_STOP_LEGS` and farther
than `STEP_ONTO_CURSOR_MIN_LEGS` (0.15 legs, a tuning value). This corrective
goal alone carries `BodyIntent.locomotion.step: 'sidestep'`; the gait applies
the departure limit above. Issuing any goal,
resting within that threshold, or losing the range, stage cursor, or attend
window spends the correction; its own arrival never arms another. A visit
ended within reach lingers as on arrival. A visit due with the cursor already that
close arrives in place without walking. A goal waits while
she speaks and is dropped after `PENDING_GOAL_TTL_MS`; a goal the user asks for
while she already walks replaces that walk at once, speech or not. Tool requests are
refused inside the movement or look refractory of the `refractory` input, except
a come-here or go-home whose destination lies more than the arrival tolerance from
the user's latest walk, the one a closed gate holds or else the one she walks: it
replaces that walk. A repeat of it, or any move tool once it has ended, a Stop
walking or drag has cancelled it, or while she walks on her own, is refused. The
boundary is fixed: the director chooses goals and never moves the
root; locomotion integrates the position, gait phase, step targets, arm swing
and root yaw, and never chooses a goal.

The optional `reach` input lists every ground line she may walk to, for a row of
displays; `ground` stays the one she stands on. A goal with a destination (the
chat, the cursor, home, a tool, the debug goal) clamps to the nearest zone, so it
can cross from one zone to another, while a wander stays on `ground`. The stretch
between two zones is a wing that no display shows. There a clip that stops her
(an action or a dance) is refused as `busy`, and a root at rest gets an
`enter-stage` goal to the nearest zone. Without `reach`, `ground` is the only
zone and neither wing rule applies.

The director keeps no refractory of its own. The character mind keeps them once
per character, so a model reload keeps them: `decideBody` returns `reports` of
what it stamped (`BodyDirectorReport`: a counted clip end, an accepted gesture
clip, an accepted tool), and the host stamps the durations the mind answers
into the `refractory` input (`BodyRefractory`) on the director clock at its next
frame. A host without a mind passes `NO_BODY_REFRACTORY`.

`NO_WORLD_BODY_INPUT` supplies inert world inputs for the classic window. The
MMD stance director spreads it only when the scene has no stage world; in stage
mode the scene supplies the ground, root, home, clip ownership, speech, chat,
cursor, tool and leg-length inputs.

The director also performs clips. A `BodyActionRequest` (`gesture`, `action` or
`dance`, layer `full` or `upper`, source `act`, `tool` or `debug`) is decided in
a fixed order, first match wins: an empty `clipId` from `tool` or `debug` stops
the running performance; then `asleep` (away or sleeping), `dragging`, the
gesture repeat cooldown of the `refractory` input (per clip, refused without a
retry time), the action and dance refractories of the `refractory` input, and `busy` (a full clip
runs, or a gesture arrives while any clip runs). A request whose source is
`debug` and whose `loop` is true skips the gesture repeat cooldown and no other
rule, so the Motion Lab and the QA gates can keep a gesture playing. An action
or dance replaces a running upper clip. A gesture plays at once, also while she
sits, walks or speaks; an action or dance waits in `settling` until she has
stood for `STAND_SETTLE_MS` and locomotion is idle, or for `SETTLE_TIMEOUT_MS`,
and without a timeout while she speaks.
A refusal still advances `lastActionSeq` and names `actionRefusal` with
`actionRetryAfterMs`. An accepted clip is `BodyIntent.action`, `settling` until
the body is clear and then `playing`; the adapter echoes `actionFeedback`, and
`PERFORM_WATCHDOG_MS` ends a one-shot that never reports. A full clip closes the
locomotion gate, parks the goal in progress as the pending goal, and hands the
pending goal a fresh time to live when it ends. Touch and drag attends end broad
clips; chat attends end looping or unasked clips. The mind's `away` answer ends
a performance and refuses new clips. A move tool ends looping clips. Every host supplies
`attend`, `away`, `actionRequest`, `actionFeedback` and
`dragging`, with or without a stage world; `NO_WORLD_BODY_INPUT` no longer
defaults them. Classic receives no attends and keeps `away` false. Dragging
in progress remains world and keeps its existing clip rules. The resolved
performance mode stays a continuous world input.

Stop walking (`stopWalkingSeq`, a counter the host raises) and every frame of a
drag cancel her travel at once: the goal in progress, the goal a full clip holds,
the corrective step onto the cursor and a wander she was asked for, which is
refused. A drag also issues no goal while it lasts. She then holds a
`standstill` until a new goal is issued, and the walk home waits. The stop, the
drag and the user's own walk request (`tool`, `debug`) each answer the attend
window open at that moment (`answeredAttendUntilMs`): the chase answers only
another window, so a cursor left resting cannot pull her off the user's answer.
The chase never replaces the user's own walk, not even in a newer attend window,
for example one a touch opened during the walk. When that walk arrives the
window is released and `arrivalHold` takes over: the chase waits for a cursor
reading taken after the arrival (`cursorSampledAtMs`, on the director clock)
that lies more than `CHASE_STOP_LEGS` from where the cursor was. A stationary
cursor, a move during the walk and a late reading taken before the arrival only
move that baseline. Stop walking, a drag and the user's next walk request end
the hold; a walk of her own, such as the walk home, keeps it.
While the standstill holds, the chase also waits until the cursor moves a chase
stop distance from where it was when she was stopped or dropped
(`standstillCursorX`), so the attend window a drag release opens does not walk
her to a cursor that stayed where it let her go. The end of a drag
(`dragEnd`, a counter the host raises on release with the pointer's release
position) does the same cancel and standstill on the next frame, so a drag that
began and ended between two frames still settles her, and the release position
is the cursor baseline, since the frame's own cursor sample can lag it. Unlike
the stop it leaves the attend window open, so a cursor that moves after the drop
can still walk her.
The user's request also replaces a goal in progress at once, without waiting out
`GOAL_MIN_DWELL_MS`; locomotion turns her at her first safe support. A fresh
request, a new attend, a new wander and the walk back onto a display she was
left off still walk her; the last keeps the standstill. Stop walking leaves a
clip playing, and Stop clip (an empty `clipId`) then releases no walk, because
the held goal went with the stop. Stop clip alone still releases a goal the clip
holds.

`memory.goalEnd` records how the director gave up its last walk goal, on that
frame (`BodyGoalEnd`): `arrived`, `reached-cursor` (a chase or visit within its
stop distance), `replaced`, `held` (a full clip parked it), `cancelled` (Stop
walking or a drag) or `no-ground`. A goal that arrives on the same frame a new
one is issued ends `arrived`; a request that lands while she is still stopping
replaces the goal.

The director's performance input contains only `mode`; resolver attention and
point geometry belong to the diagnostic mapper and the gaze performer. An
accepted look tool produces `BodyIntent.look { seq, target, holdMs }` while
its override holds. The host performs each new sequence once through Natural's
gaze arbiter, with the same 8 s hold and existing tool refractory.
`BodyLookTarget` belongs to `./types` and is also exported by `./director`.

`MMDBody` and `MMDStanceDirector` in `@proj-airi/stage-ui-mmd` are the first
consumers. The architecture is recorded in
[the 3D character motion ADR](../../docs/ai/adr/2026-10-30-3d-character-motion.md);
locomotion, rest pose and clip masks in
[the full-screen stage and locomotion ADR](../../docs/ai/adr/2026-10-31-fullscreen-stage-and-locomotion.md);
clip metadata and clip performances in
[the clip actions ADR](../../docs/ai/adr/2026-11-03-mmd-clip-actions.md).

## Rotations and clip masks

`RestRelativeRotation` is intrinsic YXZ Euler: `R = Ry(yaw) * Rx(pitch) * Rz(roll)`.
`rotationToMatrix` and `matrixToRotation` convert it, and `mirrorRotation` flips
yaw and roll for the right side. Bind frames must be world-aligned (MMD and
normalized VRM bones both are).

`buildClipBoneMask(tracks, bones)` runs once per clip. A quaternion track counts as
animated when a key differs from identity, or from the first key, by more than
0.5 degrees. A position track counts when a key is more than 0.01 units from the
origin or from the first key. Identity-keyed tracks own nothing. Groups are `root`,
`leftLegIk`/`rightLegIk`, `lowerBody` (hips, FK legs, and caller-listed helper bones), `leftArm`/`rightArm` (plus bones listed under
`bones.helpers`), `leftFingers`/`rightFingers`, `upperBody` (spine, chest, upper chest, and the bones listed under
`bones.helpers.upperBody`, which an adapter fills with the rig's whole spine chain so an unnamed trunk link
is grouped by its place on the chain), and `head`.
The all-parent bone (`全ての親` or `master`) belongs to `root`.

## Clip metadata

`deriveClipMeta(mask, durationMs, name)` classifies a clip once at import. Rules, first match wins:
a non-positive or non-finite duration or a mask with no animated group is `unusable` on layer `none`;
a name matching idle, stand, sit or sleep (also Japanese) is a looping `stance`; a clip that animates
the root, leg IK or `lowerBody` is a `dance` from `DANCE_MIN_MS` (20 s) and an `action` below it;
an upper-only clip is a `gesture` up to `GESTURE_MAX_MS` (6 s) and an `action` above it. Dances and
gestures never loop; actions loop when the name contains loop, ループ, repeat or ends in `_l`.
`slugLabel` gives the ascii label (`CLIP_LABEL_PATTERN`), or `null` with the `non-ascii-name` note.
`effectiveLayer(meta, kindOverride)` keeps any gesture on the `upper` layer.

## Retiming

`planRetime({ sourceSeconds, timing, endSeconds?, pace? })` plans one playback of a clip before the director accepts
it. It returns a `TimeMap`: monotonic, piecewise-linear knots from playback seconds to source seconds, both starting at
0. `timeMapDuration(map)` is the effective duration the request carries, and `sourceAt(map, t)` is the source time shown
at playback time `t`.

- `timing: null`, an unmarked import or a cue without a reliable schedule, keeps the original timing. So does
  `audio: 'independent'`, because settling or speech can delay the clip while that audio advances.
- Otherwise every protected point and every moment inside a protected interval plays at its original time. Overlapping
  or touching protected spans merge. Inside each free gap, `pace` spans of source time redistribute playback time
  while both gap ends stay fixed. The free tail after the last protected time stretches to `endSeconds`, which may not
  be shorter than the clip.
- Timing outside the clip, an inverted interval, a shortened end or a non-positive pace weight throws `RangeError`.
  The planner also rejects weights that overflow or collapse distinct playback times.

No app source supplies trusted timing yet. Imported clips carry no contact marks, and speech audio has no start shared
with the motion, so every app request keeps its original timing. A development build's `playClip` diagnostics command
can carry a QA timing fixture, which the scene plans as motion with no audio dependency.

## Dynamics primitives

`./dynamics` holds pure building blocks for scalar secondary motion, used by the body performer.

```ts
import { advanceSecondOrder, secondOrderCoefficients } from '@proj-airi/motion-driver-humanoid/dynamics'

const coefficients = secondOrderCoefficients({ f: 2, zeta: 0.7, r: 0 }, 1 / 120)
const state = { y: 0, v: 0, x: 0 }
advanceSecondOrder(state, 0.1, coefficients)
```

`advanceSecondOrder` mutates caller-owned `{ y, v, x }` without allocating; `x`
is the previous target. It solves `y + k1*y' + k2*y'' = x + k3*x'` exactly for
a target moving linearly across the tick. Frequency `f` is positive Hz, damping
`zeta` is limited to [0.3, 1], and response `r` is dimensionless. Negative `r`
anticipates, underdamping overshoots, and `r = 2` removes steady ramp lag.
Cache coefficients for each parameter and tick set. Target slope is capped at
20 units/s (rad/s for angles). Route larger cuts through inertialisation;
the full target is remembered even when its slope is capped.

`createLagChain(delays, dt).step(driver)` starts at zero and cascades critically
damped followers. Delays are positive seconds per link, with
`f = 1 / (pi * delay)`. Its returned array is borrowed and changes next tick.
`createInertializer(channelCount, dt)` holds borrowed `positions` and `velocities`
offset buffers. Call `cut(channel, previousPosition - newPosition,
previousVelocity - newVelocity)` before reading them at the cut instant.
Add them to the new layer output to preserve position and velocity. Repeated cuts
add to the current offsets. `step(omega = 9)` applies exact critically damped
decay and returns the position buffer; `reset()` zeroes both buffers on rebase.
Omega is positive in inverse seconds; channel indices must be in range.

`softLimit(value, min, max)` requires `min < max`, preserves the middle 80% of
the interval, and uses smooth tanh knees approaching the bounds. Asymmetric
ranges are normalised about their midpoint. `minJerk(u)` clamps progress to
[0, 1] with zero endpoint velocity and acceleration.

All inputs must be finite and time steps are nonnegative seconds. Fixed-tick
constructors keep their `dt`, and a zero tick advances no state. No step method
allocates. Copy borrowed buffers when you keep a past frame. Use these primitives
for renderer-neutral motion synthesis, not for bone writes or wall-clock scheduling.

## Noise primitives

`./noise` holds seeded aperiodic drift and moving holds, used by the body performer.

```ts
import { createActivityGate, createDriftNoise, deriveSeed } from '@proj-airi/motion-driver-humanoid/noise'

const dt = 1 / 120
const drift = createDriftNoise({ seed: deriveSeed(7, 0) })
const gate = createActivityGate({ seed: deriveSeed(7, 1) })
const offset = 0.01 * gate.step(dt) * drift.step(dt)
```

Drift sums three equal-variance OU processes (default time constants 0.9, 3.5,
14 seconds), divided by sqrt(3), then low-passes once (default 0.15 seconds).
It returns normalised noise; multiply by the channel SD and a regional gate
outside the primitive. `taus` is a triple of positive seconds; `filterTau = 0`
bypasses filtering. The gate uses a unit OU (default `tau = 8` seconds) passed
through a logistic curve into [`floor`, 1], with default `floor = 0.15`.
Both processes start at zero latent state. Each instance owns its stream.
Assign permanent stream indices with `deriveSeed(seed, index)` and append new
indices so adding a channel cannot shift existing sequences. `gaussian(random)`
consumes exactly two uniforms in [0, 1) per draw. These are local copies of
Natural's helpers, so the two packages stay independent and Natural's random
streams never change.

Time steps are finite, nonnegative seconds. A zero tick consumes no draw and
returns the current value. No step method allocates.

## Whole-body performance

```ts
import { BODY_TICK, createBodyPerformer } from '@proj-airi/motion-driver-humanoid/performance'

const performer = createBodyPerformer({ traits, seed: 7 })
const reference = performer.restChannels()
// In the adapter's fixed clock, after the gait has advanced by BODY_TICK:
const frame = performer.step(input)
// Copy frame.channels before the next step if retaining it for interpolation.
```

The performer owns posture, seeded support transfers, aperiodic sway, breath,
arm rest and secondary dynamics, gaze planning, layer composition, soft limits,
and final arm collision correction. It never integrates root position, chooses
a director goal, reads a clock, writes a bone, or imports Natural. The MMD body
of `@proj-airi/stage-ui-mmd` poses every bone from it under the Natural driver.

How she stands on her legs is fitted to capture of standing people
(`STAND_FIT` in `performance/posture.ts`, a copy of the `fit` of
`packages/lab-tools/fixtures/motion3d/stand-v2.json`; see
[The stand against standing people](../lab-tools/docs/motion3d/stand.md)). She parks on one leg and shifts to the
other after a leg drawn from a log-normal, between 2.1 and 39.9 s. Like the
people of every source she favours one foot, drawn once by the seed: a leg on
it has a median of 16.7 s, a leg on the other 6.1 s. Full support, which a layer plans as 1, is the median stay: the
middle of her leg joints 0.81 of the way from the middle of her feet to the
ankle. The scheduler draws each stay's depth from how one person's stays differ
(0.6 to 1.5 times the median, and no deeper than over the ankle). A shift takes
0.57 s between the two points 0.3 of the way to either ankle, about 1.3 s from
a tenth to nine tenths of its way. The same transfer carries the support a
layer plans, so a planned shift takes that long too. For each half ankle
spacing her weight is to a side, the hips roll 9.0 degrees and yaw 2.5, the
lower trunk rolls 3.8 degrees with the hips against the world (a spine that
hangs from the hips takes what their roll leaves of it), and the mid and upper trunk roll
6.7 and 3.3 degrees back, so the shoulders tilt against the hips by less than
the hips roll. The hips roll about the joint of the leg she stands on: the
pelvis comes down by what the roll would lift that joint, because the foot
planner checks each leg's reach without the hips' rotation. The clavicles add
under a fifth of a degree. The lower trunk
also leans fore and aft on a slow drift of its own, and the pelvis drifts fore
and aft as standing people's does (0.014 leg lengths slower than 0.1 Hz). Both
take the stand's amplitude and not the torso's activity gate: the gate moves at every tick, and
on a lean of this size that is a step in speed. While a walk or a turn
carries her, the trunk's and the arms' answer to her weight and the lean go
out as the gait's weight comes in: the gait already takes the pelvis and the
hips over. `UNFITTED_FULL_SUPPORT`
(0.38) is the offset of full support before the fit: what the rest and the
contrapposto act add to the stand keeps the size it had against it. The pelvis
channel's sideways bound is free as far as the capture parks
(`PELVIS_SIDE_FREE`, 0.19 leg lengths), and the hips' roll as far as the
capture rolls them (`HIPS_ROLL_FREE`, 9.3 degrees), which leaves the
contrapposto act its whole cock of the hip.

A support transfer stands her in contrapposto through the whole body.
The arms cross with the legs: the arm over the stance leg hangs long, drawn in
3 degrees against the hip with its elbow 4 degrees straighter, and the other arm
rolls in 3 degrees, its elbow bends 11 and its hand turns in 8, through an
underdamped follower, so the elbows and hands settle after her weight has
arrived. As the weight leaves a foot, its heel rises up to 6 degrees, toe-down
about its ball through the foot's `FootPitch` channel, so the free knee bends forward. The lift starts at support
0.35, deepens at low arousal, and eases down while a turn steps. The heel
follows in about half a second of its own, so a quick transfer never sets it
down at the weight's speed, and a lift under 0.1 degrees is left flat. Each new
support target also re-settles the hanging arms. The elbow, the forearm's
pronation, the wrist and the finger curl find a new hang, drawn per shift and
per side. The settle follows the shoulder's arrival over the stance and exists
only while she stands on one leg.

`step` advances exactly `BODY_TICK` (1/120 second), regardless of display rate.
The adapter supplies interpolated continuous inputs, consumes discrete events
once, and interpolates the previous and current channel buffers for display.
The frame, channel array, diagnostics, and turn-event array are borrowed until
the next `step` or `reset`. `restChannels()` returns an owned, collision-cleared
snapshot of the seed's initial reference. `reset()` rewinds all streams, timers,
filters, layer state and collision correction; use it on a teleport or rebase.

The complete plain-data contracts are in
[`contracts.ts`](src/performance/contracts.ts). `BodyRigTraits` supplies finite
model-space bind geometry, one to four spine positions in hierarchy order,
the spine's parent relationship, arm segment vectors, feet and structural
capabilities. Axes are +X character left, +Y up, +Z forward. Upper-arm and
forearm vectors are bind-position differences; lengths are derived once.
Canonical bind frames are world-aligned. Physics-owned bones are removed by the
adapter; partial-finger mapping and toe IK stay with it.

`BodyCollider` attaches a sphere, Y-axis capsule or box to `hips`, `spine0`
through `spine3`, `neck` or `head`. Its centre and intrinsic YXZ rotation are in
that ancestor's rest-aligned frame. Sizes are model units; capsule length
excludes the caps and box sizes are half-extents. Ancestors must exist in the
supplied chain. An empty collider list requests a proportional torso capsule
and head sphere. Only kinematic obstacles belong here. A body on a leg bone
keeps `hips` as its ancestor and names its `leg` segment (side, `thigh` or
`shin`). With `BodyRigTraits.legs` (the leg IK chains' hip, knee and ankle bind
joints) and a gait input that carries the feet (weight above 0, `ankles` set to
the ankle targets the leg IK reaches that tick), the corrector turns those
bodies with the leg as the MMD foot stage seeds its IK: the knee bends until hip
to ankle spans the target, the hip turns the leg onto it, both scaled by the
gait weight. Without the gait they stay with the hips, as at bind, so a still
body is corrected exactly as before. While the gait carries the body, every
proxy also has a soft skin outside its margin, 0.1 of the shorter arm segment
thick at gait weight 1 and thinner by the weight while the gait blends in or
out: an arm `x` deep in the skin of thickness `s` is pushed back by
`x^2 / 4s` up to `x = 2s` and by `x - s` beyond, before the hard projection
runs. The push starts with zero slope and never leaves the arm inside the
margin, so a thigh swinging into the hand, or a trunk the walk twists into the
upper arm, slows it over several ticks instead of stopping it in one. In the
skin a forearm contact bends the elbow by 0.3 of the clearing turn's flexion
part, which stays continuous where the turn crosses from flexion to extension;
the hard projection bends it by 0.3 of the whole turn, signed by flexion. Without
the gait every proxy keeps the hard projection, which gesture paths are planned
to graze. Both projections push every contact at once: each asks for its own
smallest clearing turn, and the step is their mean weighted by each turn's
fourth power. The most demanding contact governs, a new contact's share grows
from nothing, and the push keeps its speed when the deepest contact moves to
another segment or proxy, where the same depth asks a larger turn of a shorter
lever.

`BodyPerformanceInput.head.attitude` is Natural's posture alone, converted to
radians, and `head.terms` keeps the seven other terms separate. `head.slow` is the
slow posture component. The adapter reads `controller.bodyIntent()`, resolves
the gaze goal and the viewer's direction (`viewerYaw`, the camera before
Natural's fixation deflects it), converts Natural units, and maps breath, voice,
mood, energy, latest event records, directive, clip ownership and root velocity. Inputs are
finite; amplitudes/rates are nonnegative, weights/tension/voice are [0,1],
valence/arousal and forced support are [-1,1]. Event times are active seconds.
Positive support names the RIGHT foot, so its pelvis displacement is negative X.
The performer follows `attitude`, `pet` and `held` through separate neck and
head responses, with the neck starting each turn and the head following, and
the speech- and cue-timed terms `emphasis`, `impulse`, `gesture` and `cue`
through one fast follower so an accent keeps its beat. Pep's `sway` term is
already shaped by Natural, so it is added without a follower: the spine chain
takes a third of its roll (0.5, 0.3 and 0.2 of that share over the lower, mid
and upper trunk), so she leans from the waist, and the neck and head take the
rest of the roll and all of its yaw and pitch, so the head's world tilt is the
sway's roll. The pelvis, hips and feet are not moved. A zero sway adds nothing,
not even a zero. In a gaze shift the neck
also follows the head plan through its own, faster response. Both responses
hold their direction in space while the facing changes, so feet that turn the
body under a head already on its target leave the head there; the gaze trunk
stays a share of the body. Underneath these,
the neck and head counter-rotate part of the trunk's world rotation from
posture and breath (0.5 of yaw, 0.6 of pitch and roll, 80 ms late), so the
head stays near level while the body sways; the trunk's share of Natural's head
yaw, the trunk's share of the sway roll and the gaze trunk are intent and are
not cancelled. The trunk carries 0.6
of that share while the gaze holds a target or travels and all of it for a free
gaze; a change of gaze kind moves the share through the same lag links as the
head yaw it scales, so the trunk never steps on it. At idle the head also
wanders slowly on the performer's own seeded streams (a gated drift, its
velocity smoothed at 0.25 Hz), scaled by `posture.amplitude` and eased to 0.3
while the gaze holds a sustained target or shifts.

The channel table contains 77 scalars: pelvis XYZ in leg lengths; hips,
three torso controls, neck and head in intrinsic YXZ radians; and per side nine
arm angles, fifteen finger curls, spread, thumb opposition, foot pitch and toe
bend. Arm angles use a straight-down, palm-toward-thigh reference:
`U = Rx(-flex) Rz(side * abduct) Ry(-side * twist)`, then
`F = U Rx(-elbow) Ry(-side * pron)` and
`H = F Rz(-side * wflex) Rx(wdev)`. Positive foot pitch lifts the toes.
`channelGroup` assigns each channel one clip group; pelvis and hips belong to
`lowerBody`. `BodySkeleton` evaluates this FK in borrowed scratch transforms
and `spineWeights` distributes the three controls without changing their sum.
Each arm hangs from the spine link its `BodyArmTraits.parentLink` names, or the
last link without one, so a chain that runs above the shoulders turns the neck
there and not the arms.
The adapter must apply arm bind-frame conversion and compensate clavicle
rotation, rather than treating these angles as bone-local Euler deltas.
`solveArmKey` performs load-time two-bone IK in this same reference; targets
use arm lengths, swivel and returned angles use radians. A geometrically
unreachable key returns null. Check its limits and clearance before playback.
Each arm follower trails its parent through a drag term (architecture 3a).
The elbow trails the upper arm's swing in the world, its flex rate minus the
trunk pitch rate, so the plumb line's counter-rotation of the upper arm against
a pitching trunk (stillness in the world) never swings the forearm. That trail
yields to a walk's weight, because the gait times the elbow itself. The hand
trails the forearm's swing in the world (upper-arm flex rate plus elbow rate
minus the trunk pitch rate) about the elbow's axis, split between deviation and
flexion by pronation: it bends back as the forearm swings forward and flops
through as the swing turns, loosening as the fingers do. Each finger
joint trails the curl-plane velocity of the segment it hangs from (the wrist's
flexion plus the same digit's joints nearer the palm), with gains that grow
toward the tip, so a swung hand's fingers lag by a few degrees, more and later
at the tip. The trail shrinks with tension and with the digit's curl toward a
fist, where it is zero.

Each hand lives between the layers that pose it (`HandLife` in
[`hand-life.ts`](src/performance/hand-life.ts)). Its constants are fitted
from the glove capture of the ZeroEGGS talk takes (`HAND_FIT`, which a lab-tools
test holds to `pnpm lab:motion3d fingers fit`'s output). The hand holds one of
four rest kinds (`open`, `relaxed`, `curled`, `closed`) and re-settles among them
in short moves, about twice a minute when calm, more when tense or excited and
less when tired. While she speaks it articulates: moves along the hand's first
three synergies, at the ZeroEGGS style's timing and 0.7 of its size, mixed by
mood (`handStyleMix`). When she stops, it goes home within a second. Idle,
awake and apart from the walk, a hand now and then fidgets: a thumb rub, a curl and
release, a ripple across the fingers, or a tap. A fidget is one to three
seconds of texture that claims neither the arm nor the gaze. All of these are
the rest hand, which a layer that poses the hand replaces. A gesture's hand
shape is the articulation while it holds, and so is the hand of an act's key the
gesture arms hold. An emotion's hand shape and the arm swing's flick count from the living hand
(`PerformanceContext.hand`), so the life does not show through them. A small tremor along the synergies
and each joint rides under every layer, scaled by the arm's activity gate.
Terms that several arm joints receive at once (breath, weight, gait swing, a
layer's key) pass each joint's lag link before its follower, with delay
`s_j + max(0, tau_upper - tau_j)`: architecture 4a's start offsets (0 ms for
clavicle and upper arm, 30 elbow, 60 pronation, 90 wrist, 130 fingers) plus
the faster distal follower's head start in ramp lag. Shared motion therefore
reaches the arm from shoulder to fingertip by construction; each joint's own
noise and its drag bypass the link, and so does a walk's elbow swing, which
the gait has already timed behind the upper arm. The wrist-placing joints (flex, abduct,
twist, elbow) take a layer's target past the link where the layer feeds them
forward (`LayerOutput.fed`, collected per channel as `PerformanceStack.fed`).
The gesture layer does so once an arm is prepared, easing in over 0.1 s, and
stops at the retraction; the preparation keeps the links and their order. The
link's state follows what it passes on, so it takes the joint back without a
step and filters the retraction and a clip's claim; with nothing fed its
arithmetic is unchanged.
Nonnegative channels use a C1 lower knee that preserves zero exactly; the
generic tanh lower knee would bend an otherwise neutral toe. Their upper knee
and all signed channel limits use the shared `softLimit` primitive.

The frame's `gaze` is the planned stance-frame direction, not the raw target.
Aim each eye from its rendered head transform toward that line and clamp to
the rig's eye limits; `eyes` is the canonical FK residual for diagnostics.
Large unreachable shifts saturate the eyes until head/body turning catches up.
`lidClose` is closure [0,1], whereas Natural's `blinkFactor` is openness:
the adapter combines `max(1 - blinkFactor, lidClose)`.
`createTurnPlanner().step({ targetYaw, facingYaw, allowTurn, home }, dt)` plans
the dwell, hysteresis, refractory and planted-step timing of body turns. While
the gaze is free, or holds a goal within 8 degrees of the viewer, the performer
passes `viewerYaw` as a home target, so after a far look the feet step back to
face the viewer and a free glance never turns them. The gaze trunk takes a share
of a goal's yaw beyond 25 degrees of the facing, a free goal's too, so on a look
home the chest turns with the head while the feet come round under it. Its
frame and event array are borrowed until the next call.

Optional `layers` are performer-owned instances, reset at creation and reset.
Their order is emotion, act, gesture, cue, reaction after base, gaze and gait.
A layer's optional `plan` may replace support and gaze before the generators;
its `step` then emits masked additive or override targets, weight, sequence and
optional additive channels, morph requests, foot-step events and act feedback.
The stack supplies smooth entry/exit and inertializes sequence changes,
taking the new target as at rest.
Mixed override/additive output supports arm gestures with additive torso
motion. The context exposes full intent, capabilities, initial rest, the
last tick's channels and support, the posture's support target
(`shiftTarget`), the gesture layers' report and arm activation (`gesture`,
this tick's for a layer after them in stack order, the last tick's before),
the merged plan, tick and time. Layers never read the frame's diagnostics,
which are for hosts. Besides support and gaze, a
plan may request an arm form (`armForm`: hand to chest, the thinking hand, the
hair touch or an act's key, for the gesture layer to hold, with an optional
`settle` that moves the held key by its offsets while the arm holds it, and
optional `seconds` and `home` that time the reach and the way home on an act's
phases), an act's motion on the held form (`armOffsets`), `suppressHeadCue`, which hands the
head cue to the cue layer, and `suppressHeadEmphasis`, which hands the speech
emphasis nod to the gesture layers' head beat. A step may also return its `gesture`, `cue`,
`emotion` or `reaction` report; the frame's diagnostics carry the latest one
of each kind, and `diagnostics.gesture.activation` is the weight the stack
applied to each arm through gesture-order layers. Hosts turn report sequence
changes into trace events. `HAND_SHAPES` holds architecture 4a's hand shapes
as data, each digit written out: `relaxed` is the rest hand (a curl cascade
toward the little finger and a soft fan), `open` the presenting hand (palm-up,
press, frame), `flat` only the chop's blade, `cup` a hold, `fist` and `point`
close to the knee of the finger limits with the thumb across the outside of the
index and middle fingers, `thinking` the thinking hand's index raised to the
face over curled fingers, `comb` the hair tuck's fingers bent at the knuckles
into the hair, and `wrap` the clasp's upper hand curled round the lower one. The emotion layer
moves the whole hand (thumb, spread and opposition included) from the hand she
holds, the rest hand plus the walk's, toward the open or fist shape with
`addHandShape`, so an angry fist on a closed walking hand stays a fist. The
gesture layer shapes each stroke and arm form from them. Every blend between
shapes follows the hand's closing order (`blendHand`): a closing finger leads
with its knuckle and rolls its tip in last, the thumb folds over the fingers
last, and an opening hand retraces that path, so a partly closed hand never
hooks its fingertips; the gesture layer's segments time their finger channels
the same way. Layers implement clip admission/cancellation
from `input.owned`; generators and followers keep integrating beneath clips.
The adapter applies `1 - owned[group]` exactly once at bone writes.

`createPerformanceLayers({ traits, seed })` (`src/performance/layers.ts`) returns
every layer below in one list, which the MMD body registers: the emotion layer,
the gesture layers, the cue layer and the reaction layer. Without speech, emotion,
cue, touch or arm-form input each stays at weight 0 and the output is
bit-identical to a performer with no layers. Each tick the performer copies
`plan.suppressHeadCue` and `plan.suppressHeadEmphasis` to the posture, and feeds the stack's `modulation` (the
emotion layer's tempo, amplitude and breath depth, blended by that layer's
weight) to the posture's `tempo` and `amplitude` and the breath's `depth`; each
sighing onset of a layer with weight calls `sigh()` once, and so does each new
`deepBreaths` count (the act layer's sigh and yawn, which take 4c's sigh
inhale). The stack runs after
the generators, so the modulation reaches them one tick (8 ms) later. The
layer's `tension` is not fed to a generator. A layer's `followerK` is 4c's K
for the arm followers, read as an offset from its neutral `NEUTRAL_K` (0.40):
the followers, and every layer that inverts them, take
`clamp(mood tension + (followerK - 0.40), 0, 1)` (`PerformanceContext.tension`,
clamped inside `armResponse`), so at the neutral K they read Natural's mood
tension exactly. Only the clip-free rest (0.2) and doze (0.1) set it.

`createEmotionLayer()` (`src/performance/emotions.ts`) is the additive emotion
posture layer of architecture 4c. Each emotion
in `BODY_EMOTIONS` is a whole pose with its own silhouette, so that with the face
hidden no two emotions share one (the [emotion silhouettes ADR](../../docs/ai/adr/2026-11-24-emotion-silhouettes.md)
lists each). A posture writes the trunk's pitch, roll and yaw per segment, the
lower neck's pitch (sad's head goes down with its chest), the pelvis height and
depth, and three arm blocks (`arms` on both sides, `sideArm`
on the emotion's side, `farArm` on the other), at the weight
`held.level x held.strength`, or at an unheld pulse's intensity, through its own
second-order response (so happy bounces once, surprise rings and sad and sleepy
arrive slowly). A weaker band is the same pose scaled by its weight.
An unheld pulse holds its body pose as long as the held face of the same
episode: it rises with Natural's impulse attack, keeps its full intensity for
the band's `faceHold` (the face hint), and keeps the emotion's `heldShare` of it
for as long as the expression system holds a turnless episode's face
(stage-shared `held.turnlessSeconds`, `emotionHold`), then releases with the held
face's `held.releaseTau`. So the body holds the pose about 4 s, as the face does,
and a startle settles to its held share. A pulse of the same emotion during the
hold continues from the current pose; a pulse of another emotion releases the
earlier one from where it stands, as the held face switches. A slight pulse
moves no body. A held emotion releases with Natural's held `releaseTau`, so a
hold that switches emotion at full level crossfades instead of dropping the old
posture in one step. A surprised pulse that starts within 0.25 s of a poke
moves its arms and hands at a quarter of their size after a head poke and not at
all after a body poke, so the touch reaction's guard leads.
While she walks an emotion is an accent the stride absorbs (`STRIDE`): its arm
joints hold for 0.3 s, then let go at her next change of stance foot (or 0.6 s
later) to a fifth of their size through a 1.2 Hz critically damped follower, and
come back when she stands. Hand shapes, the trunk and the pelvis stay, a held
form is let go once absorbed, and a surprised pulse dips the pelvis 0.03 leg
lengths while she walks (`startle`). Each surprised pulse also raises a startle at
its intensity (`startleSeq`, `startle` in the layer's modulation); the stack counts
every new one whatever the layer's weight, the performer reports the latest in
`frame.startle`, and the host hands that to the gait, which checks the stride. While she speaks, love's chest lifts 4 degrees and its trunk
turns 5 degrees toward the far, speaking hand, eased in and out over about half
a second (`speech`). Each stroke turns the chest 3 degrees more toward the
stroking hand at love's weight (`beat`): the hand the last frame's gesture report
names, which for a gesture under way as love came may be love's own side. A
two-hand stroke does not turn it. The beat starts as that report enters
`stroke`, peaking 0.12 s later with the stroke's hit and returning
over 0.5 s, so the hand on the chest rides the line's emphasis. On the same
follower the held hand to chest settles into the body: the request carries her
speaking's share (`armForm.settle`, from 0 to 1) for a form that settles
(`ARM_FORMS[form].settle`). The gesture layer solves the form's settled key once
per hold, from the key the arm holds (`BodyReach.settledKey`): 0.08 to 0.02 arm
lengths lower on the chest with the elbow as low as the joint limits let it hang
and the wrist flexed 20 degrees more, cleared with the settling headroom along the
way from the held key. Once the hand has reached the form's key it goes on toward
the settled key by the share in a new segment, and takes each such key only where
the way from its own held key keeps that headroom. Silent, the request carries
none, and the gesture layer holds the form's own key again. Neutral writes nothing, nor does any emotion term reach a group
owned above 0.5. Think requests the thinking hand, love the hand to chest and
awkward the hair touch (only where `capabilities.hairTouch` says the rig reaches
it), through `plan.armForm` while their weight exceeds 0.5; the far arm beside a
held form comes in smoothly between weights 0.3 and 0.6. `support` is a
multiple of the emotion's side: happy, sad, angry and surprised centre the
weight, think and sleepy stand on the side foot and curious half on it, and
awkward, question, love and flustered retreat onto the far one. The shift is
full from a clear pulse up; below that the support lies between the emotion's
side and the stance she had when the emotion first asked for it, so a release
ends on her own stance. (The posture keeps the last planned support until its
own next shift, 4 to 75 s later.) The layer's
`modulation` exposes 4c's tempo, amplitude, tension and breath depth for the
generators, and `sighSeq` counts sighing onsets. The posture's `tempo` and
`amplitude` and the breath's `depth` and `sigh()` are the hooks the performer feeds from that modulation; each is exact at its neutral
value.

`createCueLayer()` (`src/performance/cues.ts`) realises
Natural's cue gestures on the whole body, after architecture 4b. It plays the nod
(with a 1-degree lift first) and the shake (toward Natural's side, no
anticipation) on the head itself, at Natural's period and amplitude, and sets
`plan.suppressHeadCue` so `BodyPosture.suppressHeadCue` drops Natural's cue term
from the head accent; the performer copies that flag each tick, so the head
nods once. The shrug lifts both clavicles unequally with the far one 40 ms late,
the lean forces the support to the cue's side, and the glance plans the gaze 14
degrees to the side while the upper torso follows the head's turn through a
250 ms link. `CUE_SCALES` holds each cue's below-neck size as a multiple of 4b's
terms; during a shake the upper torso turns against the head by 0.62 of the
head's shake, 90 ms late. Every term is additive and starts and ends at rest with zero slope;
owned groups receive none.

`createReactionLayer()` (`src/performance/reactions.ts`) adds
architecture 4d's touch reactions. The stage reports touch `x` from the
viewer's side, so `+x` is her left. A body poke curls the trunk round the
point: the hips shift and the chest turns away from it while the waist leans
away and the chest bends back toward it, so the poked flank closes in a C (and
the belly bends in on a low poke), through a 3.5 Hz, 0.45-damped step released
after 0.25 s, which peaks at 0.16 s and rings once. From 0.15 s she looks down
at the spot through the neck for 0.8 s (12 degrees down, further for a low poke,
12 degrees turned and 6 tilted toward it), after Natural's poke nudge has thrown
the head away. The poked side's arm guards first (3 Hz, released after 0.6 s): the
forearm comes across in front of the side with the elbow a little out, because
an arm clamped in ran into a slim rig's torso proxy and stopped in one frame.
The far arm follows 0.3 s later through a softer response, at 0.35 of the guard for a
poke fully to one side and equal to it for a central one; toward a side it
takes its own low shape (`FAR_GUARD`), the shoulder drawn in and the hand low,
so the poked side stays the focus. A poke within
Natural's 2 s dedupe window flinches at 0.6. A head poke raises the poked side's
guard, requests the hair touch on that side for 1.4 s where the rig reaches it,
and lets the upper torso follow 30 % of Natural's head pulse, 90 ms late. A pet
leans the trunk into the hand, inclines the head into it through the neck
(8 degrees of roll and a 3 degree bow), lifts and rolls in the near shoulder
and drops the far one,
pulls the support to the hand's side with the give (fully once it is half in)
and back to the stance she had as the give lets go, eases the finger curl,
and lets the trunk follow Natural's stroke rock (0.35 upper, 0.18 mid). The lean
and the shoulders give with a 0.25 s time constant and relax with 0.7 s, so they
let go slowly after the hand leaves; the far shoulder's drop saturates a degree
below the rest pose, at the clavicle's limit. Arm terms yield to an arm a gesture
layer moves; owned groups receive none. Drag is not realised yet.

`gait.channels` is already mapped to this table (`writeGaitChannels`): pelvis, hips and feet override
by gait weight, and torso/arm terms add. `armLift` is a host's per-side override
of the hang, in radians added to the rig's rest abduction, and 0 otherwise. No gait or clip contract changes here.
`trunk` hands the performer the hipsYaw to headRoll channels she shows while
another writer turns her trunk. The collision corrector clears the arms against
them, and the frame keeps the performer's own trunk channels. `spineControls(weights, bones, out)` turns a rig's
spine bone angles on one axis back into the lower, mid and upper controls, for
a host that reads a trunk off the skeleton.
Missing leg IK zeroes pelvis/foot channels and reduces weight rotations.
One spine bone receives all controls at reduced amplitude and collapses the
weight cascade to its longest torso delay. Missing clavicles/fingers/toe bend
drop those channels; missing twist limits pronation to 60 degrees. In this
slice, adapters keep pronation on the hand and upper-arm twist on the arm;
dedicated twist-bone writes belong to the later adapter work.

`createGestureLayers({ traits, seed })` returns the co-speech gesture layers:
two override layers, one per arm, and an additive body layer, sharing one
planner. They follow architecture 4a with plan 3.1, and the
[speech gesture phrases ADR](../../docs/ai/adr/2026-11-24-speech-gesture-phrases.md).
Register all three, in order. Gesture liveliness is the drive, the energy
raised 0.3 x arousal and 0.1 x valence (`gestureDrive`). A unit starts on an
utterance's speaking edge, or later on an onset that strokes, outside a
refractory of
2.5 s + 3 s x (1 - drive) after speaking ended, or 0.4 s + 1.2 s x (1 - drive)
after a unit lowered while speech went on. Below drive 0.4 a unit opens only on
an emphasis or a loud onset, and a stroke needs a voice level up to 0.5 above
the S2 rule unless it carries an emphasis, so a calm speaker gestures seldom.
A one-hand unit whose hand has no ready key that clears from where it hangs
opens with the other free hand.
A weaker onset past the speaking edge opens a unit whose hands only lean, 0.3
of the way to their ready keys (`LEAN`); the next onset that strokes raises
them the rest of the way, and they stroke it. Leaning hands let go as ready
hands do, and a unit that only leaned leaves no refractory.
A unit plays phrases (`src/performance/phrases.ts`): each has its hands, a
place (`centre`, `low`, `side`, `high`, or two hands' `inner`), a theme and two
to four strokes, drawn from their own seeded stream with drive weighting each
choice; place and theme differ from the phrase before. At a phrase's end the
hands go on into the next phrase, prepared again from where they are to its
place, with the other hand taking over or both joining, or below drive 0.4 they
may lower instead. A hand that the next phrase brings in from rest only
leans, and the phrase begins on the next onset that strokes: that hand rises
and strokes it, and the hand that has the thought keeps it until then. A
two-hand stroke that takes along a hand that has just risen waits until both
hands are prepared, led by the hand that was already up. Each recovery returns to a ready key floated within the
place, the elbow up or down by turns, the hand back as it rises and forward as
it falls, so a lowered hand stays out in front of the body. A hand's beats go
down and forward, then shallower and further forward, then diagonally out to
its side, by turns (`BEAT_PATHS`), so no two consecutive beats share a path. A phrase's theme stroke (palm-up, press,
frame) sets its hand: the ready key turns 0.6 of the way to the theme's forearm
and wrist with the hand half-way to its shape, and the phrase's beats keep that
palm. Outside a set phrase the hand at the ready key is half way from the rest
hand to the open one (`READY_HAND`): the rest hand's cascade, held palm down in
front of the body, reads as a claw. The arm prepares to the phrase's ready key, strokes on every onset that passes the gate's S2 voice-peak
rule (accepted emphases major, others 0.6), at least 0.45 s apart and at most
six per unit, holds with a 1.5 % A drift, and retracts to where it came from at
1.3 times its preparation, after 0.4 s of quiet, after speaking ends or at the
unit's caps. From drive 0.6 up the speaker holds the hands through up to
0.4 s + 0.6 s x drive of quiet instead, and hands at rest in a phrase that has
stroked go on to the next phrase's place in the pause. A hand rises only to say
something: an onset that opens a unit, or finds its lead hand still preparing,
strokes as soon as the preparation lets it, within 0.6 s of the onset, and the
unit lowers its hands only after that stroke (`RISE`). A unit that has played
its sixth stroke lowers its hands at its phrase's end instead of drawing another
phrase, and in a two-hand phrase a hand that has risen and not stroked yet beats
with the lead, 30 to 90 ms behind it. A hand does not hold still at its ready
key: from the moment it arrives it sinks toward its hang over 2.4 s, and its
fingers relax to the hang's hand over 1.1 s (`SINK`). A stroke still leaves from wherever the sinking hand is, its key
lowered as far as the wrist has come down (the raised key when the lowered one
does not clear the body), so the beat keeps most of its size. A hand with nothing more
to stress lets go: once it has waited 1.1 s of speech with no stroke leaving,
it retracts while speech goes on, alone when the other hand of the unit still
strokes, and the next stroking onset raises it again. A hand that lets go
after the full wait goes home in the time its sink had left, carrying the
sink's speed, so a thought's last accent runs into one continuous fall; a pause
or the end of speech lowers a hand that has not waited out its wait at a
retraction's pace. A unit's weight ramps out once the arm is home, so the
hang, which the corrector may hold out of the body, takes a resting arm (an
emotion arm form's arm too). An arm form let go while it still moves (an idle
behaviour cut short) starts home from where its plan is, with the plan's
velocity and acceleration, and the followers receive the inverse of that whole
path, so the cut adds no step to their target (architecture 4e: an act's exit
can start from any tick). On the way, home is cleared
every tick against the body as it is posed then, by the corrector's own
projection (`BodyCollision.project`), because the trunk moves during a unit:
the weight shift that often comes with the retraction rolls the stance hip out
under that arm. Home keeps a settled key's headroom (`KEY_HEADROOM`) from that
body, as the rest hang keeps it from the rest trunk, so the arm settles there
without reaching the corrector's margin.
Only paths through the
ready key are cleared, so a retraction lets a stroke in flight land, and from a
stroke or hold first goes back to the ready key along the stroke over the
recovery time (an arm already recovering finishes its recovery), then home on
the preparation's path. Drive scales size and
tempo, and selects among forms: in a phrase without a theme the default emphasis form is palm-up at 0.25,
press at 0.10 + 0.25 x drive, and beat otherwise. A beat's hand closes 0.45 of
the way to a cup; through every hold the hand eases 0.35 of the way back toward
the ready hand, and the recovery opens it fully. The body layer holds the
phrase: the trunk turns 2 degrees x gain (upper) and 1 (mid) toward a
one-handed phrase's hand, leans forward 2.4 degrees x (drive - 0.3), the head
and neck tilt toward the hand, the gesturing shoulder rises by the place (0.3
to 2.8 degrees x gain) and the free one settles 1.5; each stroke also lifts its
shoulder 1.5 degrees x gain with the torso pulse, or presses it down by half
that on a press or chop. Standing, a unit that lowers its hands asks, 0.6 of the
time, for the weight on the other foot for 1.5 s (`plan.support`), unless an
earlier layer holds the support. The forms are 4a's beat, palm-up, press, point, chop and frame at unit
A's amplitude scale (`GESTURE_FORMS`); the chop cuts nearly straight down, so
it reads apart from a beat's forward fall whatever hand the phrase set, and the
palm-up offer goes 1.4 times as far toward the listener as out to the side.
Keys are solved per rig with
`solveArmKey` and pushed along the proxy gradient until key and path clear;
a contact on the upper arm swings the elbow out by 5 degrees instead (up to
the arm forms' 80), since pushing the hand barely moves the upper arm off the
trunk, so a downward chop's elbow flares past the body's side instead of
leaving the chop unperformed.
A two-hand stroke's second hand plays the same stroke 40 to 70 ms later at
0.85 amplitude, its hand shape 0.3 of the way back toward the relaxed hand so
the two hands do not mirror, and holds as long as the lead hand, so both hands
recover together and every two-hand stroke of a unit keeps that lag.
A unit's preparation, recoveries and retraction legs carry an overlapping
corrective submovement 40 % of the time, as human arm movements do
(`CORRECTION`): in the plain transition's time, the primary aims 0.72 of the
way over 0.8 of it, and from 0.65 of it a second submovement carries on to the
key, ending when the plain transition would. A hand carried on into a new
phrase, or joining one, always takes the corrected transition: it homes in on
its new place, and the plain moves alone read smoother than the talk reference.
The draw comes from its own
seeded stream (`deriveSeed(seed, 141)`), one per transition, and a two-hand
stroke's second hand takes the first hand's, so forms, hands, lags and holds
keep their draws. A transition whose submovements the followers could not
take in their share of the time stays plain. Strokes and emotion arm forms
keep one segment.
Every segment's wrist-placing channels (flex, abduct, twist, elbow) are fed
forward through their followers' inverse, so the arm moves along the path its
keys were cleared on, without its followers' lag or overshoot. A prepared
arm's joints take no cascade link, so a stroke lands at 4a's
duration, or later when the inverse would ask a follower for more than its
20 rad/s input slope: a segment then lasts the shortest time the followers can
take, the velocity it carries from the motion before it included. The ready key is cleared along its path from the arm's
starting pose, as stroke keys are along theirs from where the arm is (a stroke
may cut a recovery short), and it keeps
a headroom of 0.05 of each segment beyond the corrector's margin
(`KEY_HEADROOM`), because the arm settles and holds there; where no reachable
ready key clears that headroom, the one that clears the margin is used. A hand
carried on into the next phrase takes its new place only along a path that
keeps that headroom as well, because its followers lag the plan and leave the
path it was cleared on; where neither the place nor the centre clears so, it
keeps its ready key. A
stroke key keeps that headroom too where it can, because the trunk turns and
leans under the phrase; otherwise it clears the margin. A stroke is cleared
at its end, the post-stroke hold's 1.5 % A drift included, and its key lies
on that cleared path. Every other
channel of a segment also stays within that slope, so a large forearm, wrist or
finger turn arrives after the hit, and each new segment continues the planned
motion's velocity, never the inverse's. The report marks a stroke at the apex the lead wrist actually shows
on the performer's output, so a marker's time is the motion's. Its hand names
the hands that stroke from the stroke's start, so a two-hand unit's one-hand
stroke reports that hand as it enters `stroke`. The layers also
hold `plan.armForm` (hand to chest, thinking hand) at contact anchors found as
architecture 6.3 says: a hand point marches in from 1 A in front of the seed to
the body's surface, and the key backs off from it while the elbow swings out,
until the pose and its path from rest clear the proxies' margin with every
joint 2 degrees inside its limit. The hand to chest also keeps the settling
headroom (`KEY_HEADROOM`), because the trunk breathes, sways and bends under the
held hand; the chin and front-low contacts take none. While a form is held, a
request's `settle` moves its key by those offsets. The thinking hand puts the index fingertip on the face
instead of the wrist at an anchor: the fingertip point marches in at the chin
seed, toward the midline where the face is narrower than the anchor's side
offset, and the wrist tries a hand length from it in 600 directions, the hand
turned at the wrist to point there with the palm toward the head or rolled from
it by up to 90 degrees; the palm clears the proxies by the hand capsule's
radius, and the most upright hand wins. A hand whose fingers point up from the
wrist wins over one that points down nearer the face, which counts only where
no step has one. The search starts from the rest clavicles, as the hair tuck's
does, so the key stays the same wherever her shoulders stand when she thinks;
searched from the shoulders of the moment, a fraction of a degree of clavicle
elevation could turn the held upper arm by 50 degrees. The elbow's 142 degree limit keeps the
fingertip a few hundredths of an arm length off the face on the real rigs. A
rig with no such key takes the wrist anchor. An arm keeps whichever performance
holds it, and speech uses the other hand.
The two-hand contact `clasp` (6.3's front-low anchor, the hips' midline pushed
forward; 4e act 6 and 4f's rest) is requested for `both` hands: it starts
only when both arms are free and both keys solve, and both arms travel for the
longer preparation so the hands meet together. A request for one side of a held
clasp lets the other hand go first. Both keys are solved together, one hand
over the other: each wrist stands half a hand length to its own side of the
midline (further out in 0.1 steps, to 0.9, where no key clears), each hand
points across the body past the midline with the palm toward the body, turned
at the wrist and tilted down from level by the least of 0, 15, 30, 45 and 60
degrees that both wrists reach, and the right hand lies a hand's thickness
(0.12 of the forearm, the hand capsule's radius less the margin) in front of
the left one, on a plane at the body's surface that both back off from
together. The anchor's height is "hands clasped
just below waist" on ANSUR II's women (Gordon et al. 2014, TR-15/007, female
means): the top of the hands at the waist (omphalion, 98.01 cm), the wrists one
hand breadth (7.82 cm) below it, over the trochanterion (84.54 cm), which
stands for the hip joint, the leg IK chains' `hip` joints; the lateral
malleolus (6.27 cm) stands for the ankle, so the hip-to-ankle span 78.27 cm
is the rig's `legLength`. The wrists sit (98.01 - 84.54 - 7.82) / 78.27 =
0.072 L above the hip joints (`FRONT_LOW_HEIGHT`); a rig without leg joints
does not clasp. A rig that cannot reach the anchor does not clasp, as 6.3
states; all ten test rigs and the fixture rigs reach it. A refused form is not
searched again.
The hair tuck's two keys (4e act 8) put the fingertips, not the wrist, on the
side of the head: the hand's end, a hand length from the wrist along the hand
as the wrist bends it, the palm toward the head (Moore 1985: "running her palm
along the surface of her hair"). The anchor is 6.3's temple seed, the head bone
pushed sideways and marched in, at the tragion's height; the sweep goes one ear
breadth back. ANSUR II's women give the sizes, scaled by the widest span of the
head proxies across the head bone against the head breadth (14.78 cm): the
tragion 12.65 cm under the top of the head, the ear 3.32 cm broad. Each key
tries the wrist a hand length from the fingertips in 600 directions, solves the
arm to it, and turns pronation and palmar flexion so the hand ends at the
fingertips; the first back-off step with a key clear of the proxies inside the
limits wins, the touch by limit margin and the sweep by the smallest joint
change from the touch. Both keys clear the head rolled toward the hand as the
act rolls it (`TUCK_TILT`): solved against the upright head, Aemeath's held
hand met the rolled one and the corrector's push stepped the upper arm. The
act asks for the sweep at 0.9 s, after the wrist has turned the fingertips onto
the anchor. `capabilities.hairTouch` holds when both arms reach both
keys: a key clear of the proxies at the side of the head, with its path from
rest, is the head clearance 4e's precondition asks for, so the conservative
`headClearance` probe (a wrist outside a sphere round every head proxy) no
longer gates it. On the ten test rigs every arm reaches both keys except
Lucilla's and Sigrika's, so the other eight tuck. The reach to the touch passes
a via pose (`BodyReach.tuckVia`): the elbow and the forward flex lead while
the upper arm stays low, so the hand comes up in front of the chest before it
goes out to the temple, and the way home from the touch or the sweep goes back
through it. At the via the hand is straight along the forearm, the fingers
leading, with the palm toward the head's side, so the hand rises and falls
thumb edge first; half the key's pronation and wrist extension there stood
the hand upright with the palm to the viewer, a wave. The second leg starts while the first still moves and carries its
velocity and acceleration, so the hand does not stop at the via. Straight from
rest the arm swung out to the side like a wave. When either leg's path goes
deeper into the proxies than the arm stands when the reach starts, the reach
goes straight: a hang a little inside the margin sent the swimsuit Chisa's
hand straight up, palm forward. Among the pairs of keys, after facing and
headroom, one whose way in and out keeps the palm turned at least 45 degrees
away from the viewer goes first (`TUCK_PALM_OUT`), and the sweep's candidates
come from every back-off step up to the first with a facing one: a sweep a
little off the hair with the palm along it beats one on the hair that turns
the palm out. The hand inspect's keys (4e act 5) are a place in the air, not a contact: the
`face-front` seed is 4e's key, the wrist 0.10 A toward the midline from the
shoulder joint, 0.30 A below it and 0.45 A in front, with the elbow 30 degrees
out. `nail-curl` takes 4e's pronation of -60 with the `cup` hand and the wrist
flexed 15; `nail-flat` turns the palm down (pronation 80) with the `flat` hand
and the wrist extended 30, so the back of the hand faces her. Both rise 1.3
times as long as the gesture layer's preparation for their wrist distance
(`pace`): the key folds the elbow far over a short wrist path, and at the
plain pace the elbow's acceleration stepped past the act layer's bound.
`capabilities.handInspect` holds when both arms have finger bones and reach
both keys. The performer searches the
clasp's, the tuck's and the hand inspect's keys when `capabilities.clasp`,
`capabilities.hairTouch` or `capabilities.handInspect` is first read, once per rig and seeded rest pose, since the rest hang decides
which keys clear the body. The gesture layer's own search, at the first
request, solves the tuck from the rest clavicles as the clasp's does: from
the live shoulders, 4 degrees above rest after a shoulder roll, no key cleared
on the Chisa rigs and the refusal held for the rest of the run.
Each lead stroke also nods the head (the speech head beat, MMD only): neck
and head pitch down together by 3 degrees for a major stroke (Graf et al. 2002,
about 3 to 5 degrees per accent nod), 0.6 of that for a minor stroke, 0.6 more
while walking and at a gaze that is not free, split 0.35 neck (30 ms first) and
0.65 head; it rises by minimum jerk over the stroke to its apex on the stroke's
landing and returns over 0.25 s, and a clip owning the head scales it by
`1 - 2 x owned.head`. While a unit runs the layers plan `suppressHeadEmphasis`,
so `BodyPosture` leaves Natural's emphasis term out of the head accent and the
head keeps one posture; outside a unit Natural's nod plays as before. The beat
is pitch only and added after the generators, so it sums with the gaze head
that is held in space while the feet turn. Any clip
claim on a performing arm takes it within 90 ms; a two-handed unit then goes
on one-handed with the arm it still has. Without speech or an arm form
the layers stay at weight 0 and the output is bit-identical to having none.
While she speaks and may gesture, the body layer also moves the head on its
own (`TalkHead` in `performance/talk-head.ts`, MMD only): in each of yaw, pitch
and roll, three oscillators between 0.5 and 2 Hz and three between 2 and 6 Hz,
whose rates wander inside the band so no stretch repeats. One level scales
the whole motion and moves by minimum jerk to a new level every 0.72 s, each
drawn log-normally about 1 inside its middle nine tenths (0.33 to 3.0), so
the head is livelier in one second and calmer in the next
(`TALK_HEAD_VIGOUR`). The six gains (`TALK_HEAD_FIT`, 0.1 to 0.85 degrees) and
the level's spread and seconds are fitted so the motion alone reads as the
median over 30 speakers of capture of people talking: in each band of each
axis, in how much its speed varies from second to second, and in how much of
one second's speed carries into the next. It is not
timed to the voice's onsets, because a person's head moves no more after an
onset than at any other time. It eases in over the layers' enter time and out
over the arms' exit time, takes the gain of her drive as a stroke's size does,
yields to a clip owning the head as the beat does, and is split 0.35 neck and
0.65 head. It adds to the gaze head, the stand's head wander, the head beat
and the phrase's tilt, and goes on while a clip holds both arms or she walks.

The talking head gives way to what else moves or holds the head. It eases out
while the merged plan holds the head (`holdHead`), while the cue layer plays a
nod or a shake (`suppressHeadCue`), and while a layer aims a look
(`plan.gaze`), and eases in again after. Under a gaze that is not free it
eases to 0.6 of its size over the enter time. It follows the gain of her drive
with a critically damped lag of the enter time and keeps it while it eases
out, because her energy steps when an utterance ends. On a rig with eyes, its
turn and its nod are scaled to the room the eyes have left before their limit,
so the eyes can turn against the head and the line of sight holds: each is
multiplied by the room over the largest size it can have at its vigour's
level (`TalkHead.reach`, all six oscillators at their peaks together), at most
1. The room is read from the last frame's `eyes.aimYaw` and `eyes.aimPitch`,
the eyes' residual before their limits, and the share is followed with the
same lag: a look can take the eyes to their limit in two frames, and a turn
cut to the room as fast changed the head's speed by over 200 degrees a second
in one tick. Until the share has followed, the eyes sit at their limit and the
line of sight goes with the head. The gaze leaves the eyes up to 12 degrees
off the head's axis, so a look 12 degrees or more up or down leaves the nod
2.3 degrees of room on a rig whose eyes pitch 14.3 degrees. The tilt does not
turn the line of sight
and is not limited.

While she speaks and stands, the body layer also moves the chest and the hips
(`TalkTrunk` in `performance/talk-trunk.ts`, MMD only). It has the talking
head's form with a slow band under the head's two, 0.1 to 0.5 Hz, where a
person's nod and lean of a second and longer fall: the nod and the tilt have
all three bands and the turn the upper two, because the phrase's hold already
turns the trunk toward the hand that gestures. The gains (`TALK_TRUNK_FIT`,
0.03 to 1.1 degrees) are fitted so the motion alone reads as the speakers'
median in each band of each axis, for the chest and for the hips. The head's
vigour level scales it, so a livelier second is livelier in head and trunk. A
share of the chest's motion on each axis is the hips' own
(`TALK_TRUNK_FIT.link`, the speakers' median correlation of the two: 0.86 for
the turn, 0.22 for the nod, none for the tilt), and the rest is the chest's.
The hips' part goes to the hips' additive channels and the chest's is split
over the lower, mid and upper trunk as the speakers' chests are
(`TALK_TRUNK_SPLIT`, fitted per axis: the lower link takes 0.73 of the turn,
0.62 of the nod and 0.52 of the tilt, and the upper link 0.04 to 0.16), on
top of the stand's generators, the stroke's pulse and the phrase's hold; it
writes none of their channels' targets. It eases in and out with the talking
head and never exceeds the head's share, so it gives way to an act, a cue and
a look as the head does, follows the same gain of her drive, yields to a clip
owning the hips or the torso, and stops while she walks or sits. The chest's
turn and nod carry the head, so they are scaled to the eyes' room with the
head's, and the room is measured against the head's and the chest's reach
together.

`lab:motion3d talk fit` writes the fit to lab-tools'
`fixtures/motion3d/talk-v2.json`, and a lab-tools test holds the constants
equal to that file. The form of the head's and the trunk's oscillators
(`TALK_FORM`) is not fitted, because the speakers cannot tell its values apart;
its comment states the ranges a lab-tools test swept.

Both play only while Natural's body intent says she speaks (`voice.speaking`)
and she can perform: not while she listens, is sleepy, rests or sleeps. A pause
in the voice inside an utterance does not stop them, and the voice's level does
not start them. Silent, they add nothing, and the oscillators do not advance.
While a layer drives an arm channel, that channel keeps its own idle noise (a
moving hold) and its passive drag yields to the activation, as the plumb line
and pendulum already do; the drag returns as the activation falls.

Collision runs after dynamics and limits, using the same lower-half upper-arm
and extended-forearm sample capsules as the MMD gate, with its clearance margin.
At load each proxy is fitted to the rest hang (`fitBody`): a proxy
that either rest arm enters, with a settled key's headroom (`KEY_HEADROOM`)
beyond the margin, shrinks about its own centre, by bisection, to the largest
scale that both rest arms clear. The rig's own hang is where its arms rest
against the body, so no proxy holds an arm away from it: a rig's hair or bust
collision bodies often reach past its shoulders or thighs (Robin's chest body is
a horizontal capsule wider than her shoulders, which no pose of a hanging arm
cleared, so both arms froze). The headroom keeps a resting arm clear while the
trunk sways, so the gesture layer's path from that arm starts clear. A proxy
whose scale reaches 0 is left out, since the arm's own sampling radius round
its centre would still repel the arm. The MMD adapter scales its own copies of
the bodies by the same factors, which it reads from the performer
(`colliderFit`), and leaves out the same ones. The fit is keyed by each
`traits.colliders` or `traits.clothing` entry itself, not by its place in the list, so a host looks
up each copy's scale by the collider it made the copy with, and the order of the
colliders cannot hand one collider's fit to another. Each collider is fitted
alone, so a collider object listed twice has one scale and one key. The fit belongs to the rig's
reach (`BodyReach`), which `bodyReach` makes once per rig and rest pose: the
corrector starts from its fitted body (`FittedBody`), and each layer that
solves arm keys solves them on its own fork of it (`PerformanceContext.reach`,
`BodyReach.fork`). A fork keeps the fit and starts with no refused keys,
because some keys' searches read the caller's pose. The keys searched from the
rest clavicles (the fingertip forms, the hand on the hip, the two-hand keys and
the hair tuck's pair) are the rig's, and every fork shares them. So a rig is
fitted once, and each of those keys is searched once, by the capability probe or
by whichever performer on the rig asks first. A rig with `traits.clothing` gives
the corrector a second fit (`guardBody`): the same colliders and the clothing,
each fitted alone to the rest hang, with the reach's back swing and
capabilities, so the guard clears the clothing and the arms still plan on the
body.
Which colliders a pose enters is a query of its own (`BodyColliders`): it
poses a set of colliders with the trunk and the legs (`prepare`) and measures
an arm's sampled capsules against them (`measure`, `distance`). The fit, the
corrector, the reach's key searches and the [body model](#body-model)'s rest
solve all ask it. The rest
solve measures the volumes as given, because the fit would shrink what the
solve opens the arm for; the corrector (`BodyCollision`) always starts from a
fitted body, and pushes the arm out of what the query reports. It reads the
rest pose it starts from and never writes it: the performer limits each rest
channel (`limitChannel`) before the fit, and the fit clears the rest hang, so
the rest needs no correction.

The rest hang is a trait of the rig. Each arm rests at `BodyArmTraits.restAbduct`,
with the default pose's other angles and the seed's offsets: the seeded rest
pose, `restChannels()`, the reference the proxies are fitted to and the pose
every arm form's path starts from all carry it. A host that measured the rig
states where the hanging arm clears its body (the [body model](#body-model)'s
rest abduction); a rig nobody measured takes `DEFAULT_ARM_REST_POSE.abduct`.
With a body model's hard volumes as the proxies, the model's rest solve has
already opened the arm clear of them, so among them the fit shrinks only what
the seed's own rest pose leans on: the seed draws the hang up to 2 degrees inside the
solved one, and the fit keeps `KEY_HEADROOM` where the solve keeps 0.03 of the
segment.
Corrections persist and decay. When gradient steps leave more than half the
margin (0.015 of a segment), a continuous guard weight moves the arm toward
the guard pose: it follows the smallest clearing weight (16 samples, because
clearance need not be monotone among obstacles, then 10 bisection steps)
through a critically damped response at 14 rad/s, and never falls below the
weight that keeps the depth inside that budget. Until it catches up, proxy
depth up to the budget is allowed, so `penetration` can be positive by that
much. `capabilities.gestures` checks each
guard at load. `headClearance` additionally solves and clears a reachable
head-side anchor within joint limits; later acts still validate their own keys.
If the guard is blocked, that arm loses gesture capability and correction
returns toward its initial rest instead. Guard blending also resets twist,
so the checked endpoint and the applied endpoint are the same pose.
When no pose of an arm keeps the budget, that arm is held: its arm, hand and
finger channels follow the requested pose from where they were at the
persistent correction's rate (0.3 s), while the rest of the body moves on, so a
hold is a last resort that lets go rather than a freeze, and
`diagnostics.collisions` counts the tick with its side, remaining depth and
tick; the performer never throws for it. `diagnostics.corrector` counts the arm
ticks on which a fallback ran: `capHits` when the 6 degree step cap bounded a
projection step, and `guardScans` when the guard weight was searched because a
contact survived projection beyond the budget, or while the guard still eased
out of one. The counters observe the corrector and
never change a channel. A host that lets another writer turn an arm after the
performer, such as the MMD library's acts, clears that arm with `clearArms`: it
takes every channel of the pose as she shows it, trunk included, and moves each
arm it names by the same projection, repeated until it clears (at most four times), without
holding it to the joint limits and without touching the twist, hand or finger
channels. It keeps no state and leaves the performer's own correction alone.
Proxy clearance proves neither post-physics
clearance nor interpolation safety on an imported asset; the adapter unit owns
those rendered gates.

The three-bone weight curve divides the former mid-torso roll share between
mid and upper controls, preserving the total tilt while giving the upper
joint its own arrival. Small fixations below the recruitment threshold do not
start a head turn; slow pursuit beyond it recruits the head with a gentle
creep. These resolve the note's unspecified upper roll and its conflicting
small-shift creep/zero-head descriptions. All tuning remains private; tests
assert signs, ordering, bounds, clearance, replay and response shape.

## Body model

```ts
import { buildBodyModel, lockedClothing } from '@proj-airi/motion-driver-humanoid/body-model'

const model = buildBodyModel(source)
const arm = (side: BodySide) => ({ ...skeleton.arms[side], restAbduct: model.rest[side].abduct })
const traits: BodyRigTraits = { ...skeleton, arms: { left: arm('left'), right: arm('right') }, colliders: [...model.volumes, ...headBodies], clothing: lockedClothing(model) }
```

`buildBodyModel` tells every part of the character where her body is. An adapter fills a `BodyMeshSource` once at
load: the bind-pose vertex positions, four bone indices and weights a vertex, the triangles, each bone's parent and
bind position, the canonical bones (hips, one to four spine bones, neck, head, both arms, both legs), and the simulated bones, each
with its mobility and whether the simulator collides it with an arm. The source names no renderer type. The build is
pure and deterministic.

| Part | Meaning |
| --- | --- |
| `volumes` | Hard obstacles as `BodyCollider`s on the hips and the spine bones, from the hips to the shoulders, and on the thighs: her body, her rigid clothing, and flesh on simulated bones. A thigh volume keeps the hips as its bone and carries `leg`, so the corrector turns it with the gait. The neck and the head have none (rule 4). |
| `garments` | Simulated geometry that hangs from the hips or the spine, one entry a piece: its bones, the canonical bone it hangs from, its rest shape as colliders, the mobility of most of its cloth, `pinched`, and `locked` (rule 9). |
| `limbs` | Each arm segment's measured radius as a share of its length. |
| `rest` | Per arm: the rest abduction in radians, and what limited it: a volume that had to shrink, by its index, or by a null index when the solve dropped it; or a garment the arm still overlaps. |
| `report` | Vertex counts by kind, and every volume that was narrowed, shrunk or dropped with its reason. |

The rules, in the order the build applies them:

1. No volume, garment shape or radius of the model comes from the author's physics rig: the model reads no rigid
   body's shape, size or rotation. An adapter reads five things from the rig of the secondary-motion simulator for
   it, and nothing else: which bones are simulated; each joint's limits and its position; the centre of each
   simulated body; and the collision groups and masks. The limits act on the distance from the joint to the body's
   centre, which gives the bone's `mobility`, so that centre is the lever of rule 3. The collision filter says only
   which simulated bones collide with an arm. The model ends at the shoulders (rule 4), so the head and the neck are
   the one place where a host still hands the performer bodies of its own, which may be the author's.
2. A vertex belongs to the arm when an arm bone weighs on it, or when it lies within 1.25 measured limb radii of the
   bind-pose arm from the middle of the upper arm down. Arm vertices never form an obstacle.
3. A simulated bone is flesh when its chain is at most two bones deep and moves at most half the shoulder span. Its
   vertices join the hard volumes. A deeper chain is a garment whatever its mobility, because rigs that lock every
   cloth joint still let the cloth trail on soft joints. A garment is one piece: chains that hang from the same
   unsimulated bone and that the mesh or the skeleton ties. Under the hips or a spine bone, which carry everything,
   two chains are one garment when a triangle has corners on both, where a corner sits on the chain of its vertex's
   dominant bone. The strips of a skirt are then one garment, and a bow that hangs from the same bone is another, so
   a host that lets the arms push the skirt does not push the bow with it, and each has a rest shape, a mobility and
   a `pinched` flag of its own. Under any other bone all the chains are one garment, because the author gave them a
   bone of their own. Chains under different bones never join. A chain that carries no vertex is a garment without a
   rest shape.
4. The trunk is fitted in height slices below the shoulders, one capsule a slice, as wide and as deep as the slice, on
   the canonical bone that carries most of it. The capsule lies along the longer of the two extents, so a slice that
   is deeper than it is wide keeps its depth. Each thigh gets a capsule along the bone. The neck and the head get no
   volume. The hands go to the head for the thinking hand, the hair tuck and the covered mouth, which need the
   skull, the jaw and the face; one sphere on the head serves none of them (the body model ADR has the
   measurements), and a head fitted to the mesh is a later reader of the model. Until then a host adds the bodies it
   has for the head and the neck after the model's volumes.
5. Beside the upper arm, from the shoulders down to an upper arm's length below them, a hard volume ends inside the
   shoulder joints. An upper arm that hangs or rises straight from its joint therefore clears the trunk, and neither
   a wide shoulder shell nor the rim of an armhole holds or lifts an arm. A garment's rest shape is narrowed down to
   the armpit only, because a coat does hang outside the shoulder joints.
6. The resting arm clears the hard volumes: the solve takes the smallest abduction from the default 12 degrees up to
   22 at which the performer's own arm test (`BodyColliders.measure`) clears them. A volume no such abduction clears
   shrinks until one does, and `report.adjustments` names it.
7. Garments add up to `REST_GARMENT_CLEARANCE_MAX` (6 degrees) to bring the arm's capsule clear of their rest
   shapes, and clear of a free-swinging garment by 3 degrees more, because loose cloth settles and sways outside its
   bind shape. When no abduction in that range clears them, the arm settles at most 4 degrees out, where it overlaps
   them least. An arm whose centreline still lies inside a free-swinging garment then opens, to at most 28 degrees,
   to the smallest abduction that takes it out of them all, or else leaves it inside the fewest. The garments are
   tested together, as in rule 8, so the arm does not open out of one into another when an abduction clears both.
   Where none does, and where rule 8 opens the arm for a colliding garment, it can end inside one. A free-swinging garment that
   still holds the centreline of either arm at its final rest, after rule 8, is `pinched`; a host must not let it
   collide with the arms. A garment with locked joints (mobility of 0.05 of the shoulder span or less) is never
   pinched.
8. A garment the simulator collides with the arm is a body to the arm. When the arm's capsule still overlaps the rest
   shape of one and the arm's centreline is out of it, the arm opens to the smallest abduction that clears every such
   garment with the clearance a hard volume gets, up to 30 degrees, the widest rest the runtime hang solver before
   the body model allowed. The garments are tested together, so the arm never opens past one of them into another,
   and the result does not depend on their order. An arm that leans on the edge of such a garment keeps it moving,
   because the simulator pushes the garment off the arm on every step. A garment that holds the arm's centreline is
   left out of the test, because the simulator drapes its cloth around the arm; the arm can still open to clear the
   others. An arm that no abduction up to 30 degrees clears of all of them stays where rule 7 left it.
9. A locked garment is rigid clothing to the arm guard. Its joints hold it where it was bound (rule 7's mobility of
   0.05 of the shoulder span or less), so it moves with the bone it hangs from and cannot swing off a hanging arm.
   `lockedClothing` lists their rest shapes, and a host hands them to the performer as `BodyRigTraits.clothing`.
   The guard clears them each tick as it clears the volumes, fitted to the rest hang (`guardBody`), so the resting
   arm stays where it rests and the guard moves the arm only when the trunk carries the garment toward it, as when a
   weight shift juts the hip under a hanging hand. The arms do not plan around them: a rest shape is coarser than the
   cloth, so the keys, the capabilities and the back swing come from the volumes alone, and the rest solve treats
   the garments by rule 7 only. A free-swinging garment stays out of
   the guard: the simulator moves it, and rules 7, 8 and 10 of the body model ADR decide how the arm and the cloth meet.

The model reaches the performer as three rig traits: its volumes as the first entries of `BodyRigTraits.colliders`,
before the host's head and neck bodies, `lockedClothing` as `BodyRigTraits.clothing`, and `rest[side].abduct` as each
arm's `BodyArmTraits.restAbduct`. The performer then
rests the arm where the model says, fits its proxies to that rest (`fitBody`, which by rule 6 finds among
the model's volumes only what the seed's own rest pose leans on), and starts every arm form from it. The rest solve
measures the volumes unfitted. The MMD adapter of `@proj-airi/stage-ui-mmd` builds both traits, with the author's
kinematic head and neck bodies after the volumes. The head, the neck, hair, sleeves, what hangs from a leg, the shins
and the feet are not fitted.

## Secondary solver

```ts
import { applyHang, SecondarySolver } from '@proj-airi/motion-driver-humanoid/secondary-solver'

applyHang(rig, authorCompliance, hangDegrees)
const solver = new SecondarySolver(rig, { gravity: [0, -98, 0] })
// Each frame: write the skeleton's pose, then step.
solver.basePosition.set(restOnCurrentSkeleton)
solver.colliderA.set(colliderCentres)
solver.step(seconds)
// Read `solver.swing` per segment and write the bone rotations, parents first.
```

The secondary solver moves hair, cloth and ornaments. A reader in the renderer package turns the author's physics rig
into a `SecondaryRig` once at load: particles with an inverse mass (0 for one the skeleton places) and the author's
linear damping, one segment per simulated bone, links for sideways joints and quad diagonals, bends where a row of
sideways links passes through a particle, collision samples
on the line between two particles with their joint group and collision groups and mask, and spheres, capsules and
boxes to collide with. A sample may instead be carried rigidly by a segment off its line (`samples.carrier`); it
meets colliders only. Each frame the reader writes the frame inputs: every particle's position at rest on the
current skeleton (`basePosition`), every carried sample's (`sampleBase`), and every collider's pose.
The outputs are the particle positions and, per segment, the swing that turns the bone from its rest direction on the
current skeleton to its simulated one. The solver adds no twist and moves no bone head.

- It steps fixed substeps of 1/240 s (`SECONDARY_SUBSTEP`) at fixed simulated times. An update adds its seconds to a
  carry and runs every whole substep in it. Each frame input is interpolated by time between the last update and this
  one; a box turns by the shortest arc. At most 8 substeps (`SECONDARY_MAX_SUBSTEPS`) run per update; a longer update
  spans its change of pose with 8 and drops the rest of its time.
- A substep solves bone length, the joint spring, the joint limit, links, bends, long range attachments, collisions,
  contact, and bone length again. Joint limits are soft: a substep takes back `SECONDARY_LIMIT_RELAXATION` (16%) of a
  violation.
- Damping takes the author's share of a particle's velocity relative to where the skeleton carries its rest position,
  not relative to the world. A particle with damping 1 therefore moves with the skeleton and its limits, as a fully
  damped body moves with its joints under Bullet. A segment marked `endOnly` moves only its end for its length, its spring and its limit in the joints pass, never its head.
- The joint spring is a torque, as Bullet's is: it turns the bone toward its rest direction and its parent the other
  way. A further child's spring leaves the parent alone, because its head is off the parent's end.
- The last pass runs from the roots to the tips. It puts a further child's head where its parent's swing carries it,
  because a drawn bone cannot twist, then moves each bone's end onto its rest length from its head. A head's velocity
  gives back 90% of its child's move in this pass, or the child's mass share of that when the child is lighter.
- A link holds the distance between two particles inside its range: it may fall short of its rest value by
  `links.shorten` and pass it by `links.lengthen` before it turns hard, with an optional spring toward rest inside.
- A bend keeps a particle's signed height over the line between its two neighbours in a row inside `bends.low` and
  `bends.high`. The height is measured across the bone that ends at the particle, so its sign tells which side of the
  line the particle is on, and a row cannot settle folded over onto its other side. Bends are soft, as joint limits are.
- Long range attachments hold each moving particle within its shortest path through bones and links from the nearest
  particle the skeleton places. They are derived from the tables when the solver is built.
- Collision candidates are found once per update, within 2 units of the path each collider's centre travels in it.
  A sample may rest inside a collider by as much as it does in the rest pose (`samples.allowance`). A carried sample
  turns about the segment's head from where the skeleton points the segment to where it points now, and its push moves the head and the end by their share at
  its place along the bone.
- A sheet's sample leaves a collider by at most half its radius a substep, plus how far the collider closed on it in
  that substep. A round collider on the bone the sample's chain hangs from (`samples.hangsFrom`) pushes it out level.
  On a row that closes round the body, the reader classes each round collider once by the side of the sheet it stays
  on (`samples.ringSide`), and a sample found on that side leaves along its sheet's normal; there the closing counts at
  most four times. A sample in reach of colliders classed on both of its sides, such as a hand pressing a skirt onto a
  thigh, leaves along their nearest surfaces.
- Contact keeps two samples of different joint groups apart when their collision groups and masks let them touch:
  at least the smaller of their distance in the rest pose and the sum of their radii, shared by inverse mass, with no
  friction. Contact pairs are found once per update on a hashed grid of the samples, within 0.25 units of reach.
  A sample is on a sheet when a bend's row passes through its end or head, or ends there. A pair of a sheet's sample
  and a sample off every sheet keeps the side of the sheet it met on, from the update the pair is found until it is
  no longer found: a sample that has come to the other side is pushed to the mirror of where it stands, in full right
  across the sheet's sample and fading out at one radius beside it. Two sheets keep the line between them.
- `applyHang` writes the rest-sag rule into `segments.restoreCompliance`: a spring toward the rest direction that holds
  the mass below each segment at the hang angle under MMD's gravity of 98 (`REST_SAG_GRAVITY`), or the author's spring
  where that is stiffer. The solver reads the table every substep, so a new hang angle applies without a reset.
- `reset()` puts every particle at its base position and every swing at identity, and clears velocities, the carry
  and the last frame inputs. The first `step` resets by itself.
- `boneStretch()` reports the largest share by which a segment's length differs from its rest length.

The solver uses `Float64Array` positions, no clock and no randomness, so two runs give identical arrays. The
[secondary solver ADR](../../docs/ai/adr/2026-12-11-secondary-solver.md) records why it replaces Bullet and what it
does not model.

## Checks

```bash
pnpm -F @proj-airi/motion-driver-humanoid exec vitest run
pnpm -F @proj-airi/motion-driver-humanoid typecheck
pnpm exec publint packages/motion-driver-humanoid --pack false
```

## When to use it

Use these canonical types at boundaries between humanoid motion algorithms and
renderer-specific adapters. Positions use model units, rotations use radians,
and time values use seconds where applicable.

## When not to use it

Do not put renderer integration or Three.js, Vue, Pinia, or MMD runtime types
in this package. Use renderer-specific packages to adapt these contracts to a
particular rig.
