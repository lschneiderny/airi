# @proj-airi/stage-ui-mmd

MMD (MikuMikuDance) scene components, composables, and stores for Project AIRI.

## Drivers

Natural declares every performer channel. Classic declares none and uses
upstream emote, gaze, blink, global idle, and emotion-mapped `playAction`. The
body director never updates under classic. Stance slots, curated clip actions,
ACT action labels, `perform_action`, idle clips, and debug clips are Natural
only; the settings page marks those controls. Switching to classic withdraws
pending director requests and releases its layer before restoring upstream
idle playback. Returning to Natural reapplies its base without resetting its
director decisions.

## What it does

Renders PMX/PMD models with VMD/VPD motion support inside AIRI's stage,
reaching feature parity with the Live2D and VRM renderers:

- **Model loading** for `.pmx`/`.pmd`, from a packaged ZIP (model + textures)
  or a bare model URL. A ZIP with several model files loads the largest one,
  so an accessory packed beside the character (a weapon, an umbrella) is not
  taken for it.
- **Physics** for hair, skirts, and custom rigs via Bullet (Ammo.js) — rigid
  bodies and 6-DOF spring joints, toggleable at runtime.
- **IK** (CCD solver) and **append-bone ("grant")** propagation for standard
  and custom rigs.
- **Importable, mappable motions**: import VMD clips (persisted to IndexedDB,
  synced across windows), set one as the looping idle, play any through the
  body director, remove them, and map AIRI emotions to clips (Neutral and
  Sleepy map to no clip).
- **Idle activities**: under Natural she stretches, yawns, looks around, watches
  the screen, sighs, rolls her shoulders, shifts her stance, swings her arms and
  dozes on her own (`idleActivities` in character behavior,
  on by default), and plays the clips the user marked "Idle may use" now and
  then while her body is quiet: Natural's idle draw decides when (the
  `idle-clip` errand, listed in the drive while a clip is allowed), the scene
  picks the clip with `pickIdleClip` and asks the director, and the
  director's answer goes back to Natural. A model with a sleep clip sleeps through its
  stance; a model without one dozes on her feet (the performer's rest layer).
  A stance shift re-plants a foot: the foot stage plays the performer's
  `footSteps`, carrying the foot to the step's `offset` from its standing place
  (the bind ankle turned with the facing) at its yaw from the standing angle,
  without changing the facing. A step without an offset turns the foot about the
  root like a turn step. While the gait does
  not carry the feet, the foot stage also turns a standing foot toe-down about
  its ball for the performer's negative `FootPitch` channel (architecture
  5.1's ball pivot, through the gait roll's own ankle offset, before physics);
  diagnostics then measure that foot's contact at its ball. She clasps her
  hands and rocks now and then; a rig whose arms cannot reach the front-low
  anchor (Chisa and Ellen) rocks with hanging hands. In a bright mood she rises
  onto the balls of her feet (the heel rock). The scene emits `idle`
  and `self` events, which the stage forwards to the situation. See
  [the idle agency ADR](../../docs/ai/adr/2026-11-12-idle-agency.md).
- **Clip library**: every imported clip gets a derived kind and layer, and the
  user gives it a label and an "AI may use" switch per model. Gestures layer
  over idle, sitting and walking; full-body actions and dances pre-empt the
  walk through the director. See [Clip library and actions](#clip-library-and-actions).
- **Stance slots**: assign imported motions to a model's `idle`, `sit` and
  `sleep` slots (`stanceSlots` in `useMMDPerformanceSettings`). The character mind settles
  her in after two minutes idle and Natural sleeps while the user is away; the body director
  plays the sit or sleep clip for it with a 0.6 s eased cross-fade on the base
  layer, or rests or dozes her without a clip when the slot is empty. A sit or
  sleep clip never plays as the standing idle. The sit starts after 120 s of
  continuous idle mode as before, but anything that claims her in the mind (a
  touch, an engaged cursor, a chat cue) also restarts the count; the sleep starts when Natural falls
  asleep, 12 to 31 s after the user leaves, not as soon as the stance dwell
  allows. **Without an idle drive she never sits or sleeps**: with Idle
  activities off, under the classic motion driver, or in a host that sets no
  drive, the director no longer sits her after two minutes idle or sleeps her
  while the user is away, whatever clips are assigned (changed 2026-11-13).
- **Stage locomotion** (desktop stage only, `stageWorld` set): the body director
  also walks her to the chat after it unfolds, chases the cursor inside the attend
  window that the character mind's `attend` intent opens (a poke, pet start, drag
  or sent message; `attend(intent)` stamps `attend.untilMs` at the director time of
  the next frame, through `MMDAttendInbox`, under the Natural driver; under the classic driver the attend intent is not
  dispatched, so the director gets no attend window), returns home 20 s after the last reason and, with
  `roamMode` (in `settings/mmd/performance`, `'stay' | 'roam'`, default `'stay'`),
  wanders when Natural's idle draw asks for it (the `wander` errand, listed in
  the drive in roam mode on the desktop stage), so only under the Natural driver
  with Idle activities on (changed 2026-11-14). A wander walks over to where the
  cursor rests in 60 % of cases (`visit`), and always while the user is active;
  she then stays 45 to 150 s before she strolls home. Goals wait while she speaks, and a goal held longer than 30 s is
  dropped. `director` in the diagnostics snapshot reports `reason` (the
  locomotion reason), `goalX`, `urgency`, `pendingGoal` and the tool refractories;
  `stanceReason` is the stance's reason. The `requestGoal` command is the
  director's `debugGoal`. Without a stage world no goal is ever issued.
  `stopWalking()` on the scene and on `TravelStageHost` is the desktop stage's
  Stop walking: the director drops the walk and every queued goal at its next
  frame, as a drag does on each of its frames, and `director.standstill` stays
  true until something new walks her. `dragEnded(cursorX)` on `MMDStagePerformer`
  and `TravelStageHost` (the scene calls it when `setDragging` turns off, with
  the release point) settles her the same way on the next frame, even after a
  drag no frame saw, and measures a later cursor move from the release point.
  `director.goalEnd` is the director's own record of how its last walk goal
  ended and `director.arrivalHold` the cursor baseline that keeps the chase off
  after the user's walk arrives; the VRM host maps `goalEnd` into
  `locomotion.goalEnd`. Both hosts give the director the chat's stand spot from
  `chatStand`, the page's `chatTarget.coversHome`, and the cursor's reading time from `cursorPosition.sampledAt`. Under library travel `MMDBody`
  `travelGuarded` lets Natural's gaze arbiter admit ordinary glances while she
  walks, capped at 1.5 s, because the travel performer returns her gaze before
  each step that needs it; the generated gait keeps the eyes on the travel line.
  A corrective goal after a chase forwards `step: 'sidestep'` through the body
  to the gait. Within `SIDESTEP_MAX_LEGS` (0.6 legs) at departure she keeps her
  yaw and takes leading/trailing foot pairs; the locomotion diagnostics mode
  is `sidestepping` between preparation and settling. Longer goals still walk.
- **Morph-based lip-sync** driven by the shared wLipSync profile, mapping
  phonemes to the canonical あいうえお mouth morphs, with per-slot morph
  remapping for non-standard models.
- **Emotion expressions** via morph cross-fades.
- **Looking-at modes** (camera / cursor / disabled) with idle saccades, plus
  procedural blink.
- **Scene settings**: model transform, camera FOV, ambient + directional
  lights, albedo glow, render scale, physics gravity, and per-material opacity
  — all live, persisted, and synced across windows.

It builds on [`@moeru/three-mmd`](https://github.com/moeru-ai/three-mmd) for
PMX/PMD loading, VMD animation building, IK, append-bone propagation, toon
materials, outlines, and the shared runtime update order. Physics comes from
`@moeru/three-mmd-physics-ammo` and is loaded lazily, so the Ammo runtime is
initialized only after a live MMD model is mounted. That package bundles
`ammojs-typed`, which is Bullet compiled to WebAssembly and then translated to
plain JavaScript (wasm2js); it loads no WebAssembly module. One fixed physics
step costs about 10 ms of main-thread time for a full model.

### Secondary solver service

`./composables/mmd/secondary` runs a model's hair and cloth on the
[secondary solver](../../docs/ai/adr/2026-12-11-secondary-solver.md) in the
physics slot Ammo fills. Until the cutover only `qa:motion3d run --solver
secondary` installs it; the app keeps Bullet and has no switch.

- `readMMDSecondaryRig(pmx)` reads the author's physics rig once, after the arm
  collision setup, into the solver's tables. It follows the reading rules of
  the [spec](https://github.com/lschneiderny/airi/issues/209) and returns a
  `report`: the simulated bones, the ignored joints by kind, the dropped bodies
  (simulated, without a valid bone), and the bones held at their drawn
  rotation (under a bone physics moves but the reader does not simulate, or
  with no direction to swing). A sideways joint's link may shorten and
  lengthen as far as the joint's position limits, read in the joint's own
  frame, let its two bodies close in and part: many skirts let neighbouring
  panels part but not close in. Where a row of sideways joints that limit
  turning passes through a particle with exactly two such neighbours, and the
  row repeats down the sheet, the row bends there only as far as the two
  limits together allow, on its own side and no further than straight. Every bone and sideways link gets collision
  samples, with the joint group, collision groups and mask that contact
  between simulated bodies reads. A body whose centre lies off its bone's line
  by more than its radius also gets a sample at its centre that the bone
  carries. A box plate (middle half extent at least twice its smallest) on a
  chain with no sideways link from its first bone down gets carried samples
  across its face instead, at most 0.6 apart and only on the half of the bone
  nearest its end, so an arm that presses on the plate meets it where the
  author drew it and not only on its bone's line. A sample the author drew inside a collider may stay that deep in it.
  A round collider on the bone a sheet hangs from pushes the sheet's samples out
  level instead of up, so an arm that pins a skirt against the hips rarely lifts
  it over them. A sample whose level move would pass a capsule's end, or that
  sits right above the axis, keeps the push along the nearest surface, as hair
  and other single chains do.
- `createMMDSecondaryPhysics(mmd)` is the service; install it with
  `mmd.setPhysics(() => service)` after the arm collision setup. Each update reads the skeleton into the
  frame inputs, steps the solver and writes the simulated bones' rotations
  back, parents first; it writes no position. `reset()` writes every simulated
  bone's drawn rotation on the current skeleton itself. `stats()` counts its
  updates and substeps and gives the last bone stretch. The hang setting is a
  factory option, default 8 degrees.

## Headless work budget

`src/composables/mmd/work-budget.test.ts` measures **counts, not time**. It runs
the composed headless MMD stages on an asset-free body fixture, with hair, arms,
body colliders, seeded Natural input and real Ammo physics. After 60 warm-up
frames it counts matrix updates, CCD chain-link solves, physics updates, Bullet
substeps and pipeline stage calls over 600 frames at 60 Hz. The committed limits
are in `src/composables/mmd/work-budget.json`; each entry requires a reason.
The idle fixture's planted feet currently exit before the inner CCD solve, so
its zero IK budget does not describe the cost of walking or other poses.

Run the check with:

```sh
pnpm -F @proj-airi/stage-ui-mmd exec vitest run --project node src/composables/mmd/work-budget
```

To accept an intended increase, first print measured values:

```sh
AIRI_WORK_BUDGET_PRINT=1 pnpm -F @proj-airi/stage-ui-mmd exec vitest run --project node src/composables/mmd/work-budget
```

Print mode emits paste-ready JSON and bypasses the budget assertions. Review the
counts, edit the relevant `max` and `reason`, and explain the increase in the
commit body. Give the IK counter `ceil(measured * 1.05)` headroom because pose
changes affect early exits; other counters use the measured base values.
Re-measure after a rebase or a conflict in the budget file rather than choosing
one side's limits. This budget catches added work, not slower implementations;
use rendered performance measurements to investigate time costs.

## How to use

The package exposes the same scene contract as the other renderers, so it is
wired through `@proj-airi/stage-ui`'s `Stage.vue` automatically when the
selected model resolves to the `mmd` renderer:

```ts
import { MMDScene, useMMD } from '@proj-airi/stage-ui-mmd'
```

```vue
<MMDScene
  v-model:state="state"
  :audio-context="audioContext"
  :model-src="modelUrl"
  :cursor-position="cursorPosition"
  :current-audio-source="audioSource"
  :enable-orbit-controls="true"
  @error="onError"
/>
```

The component exposes `canvasElement()`, `captureFrame()`,
`setEmotion(name, intensity)`, `listMorphs()`, `listMotions()`, the clip
library surface `listActions()`, `action(label)` and `actionPort`, and, for
the desktop stage host, `setRootX(x, { teleport })`, `setDragging(on)` and
`walksWithLibrary`, which reads true once the motion library carries her travel.

Runtime configuration (physics/IK/grant toggles, gaze tracking, scale,
morph overrides, emotion→motion mapping) lives in the `useMMD` Pinia store and
is edited through the model settings panel.

The architecture, its boundaries and its open follow-ups are recorded in
[the 3D character motion ADR](../../docs/ai/adr/2026-10-30-3d-character-motion.md).
Stage mode, locomotion, the arm rest layer and the split physics-reset rule
are recorded in
[the full-screen stage and locomotion ADR](../../docs/ai/adr/2026-10-31-fullscreen-stage-and-locomotion.md).

### Model loading

Loads are latest-wins. Each load and dispose increments a load generation;
a model, physics initialization or motion registration that finishes for an
older generation is disposed and never acquires the scene or the expression
store. `disposeMMDObject` releases geometry, materials, their textures and
skeleton bone textures exactly once, including resources shared between parts.

`resolveFrameBounds` (`src/composables/mmd/camera-bounds.ts`) frames the
camera from the skeleton, so skirts and hair hanging below the feet do not
shrink the model. The bottom is the lowest ankle or toe bone, the top is the
higher of the mesh top and the 頭 bone plus 1.5 neck-to-head lengths, and the
width is the upper-arm span times 2.2. The whole mesh bounding box is used
only when 頭, 首 or both ankles are missing.

### Stage mode

`MMD.vue` accepts an optional `stageWorld` prop (`StageWorld` from `@proj-airi/stage-shared/stage-world`: work area,
`CameraCalibration`, ground line and `homeX`, from `@proj-airi/stage-shared/stage-world`).
Without it every classic code path is unchanged. With it the scene builds an
off-axis orthographic camera from the calibration (`applyStageCamera`, using
`makeOrthographic`; never `updateProjectionMatrix`), skips framing and orbit
controls, ignores the classic scale, position and rotation settings, caps the
drawing buffer at one pixel per DIP (`stagePixelRatio`), and stands the root at
`(homeX, -footBaselineY, 0)` with one physics reset. The calibration needs the
model height, so the host reads it from the `stageModel` diagnostics field
after the load. The foot baseline is a joint, so her soles draw below it; the
host raises the floor row by `stageModel.soleReserve`. `setRootX(x, { teleport })` writes the root x (`teleport: true`
resets physics once, `false` never does). A placement takes her feet along as
they stand and lets a turn step under way finish. One that takes her from
library travel ends the walk at once: her loaded foot stays beside her while the
swinging foot steps to its standing place, then the loaded foot steps in, and
the pose of the walk eases out meanwhile. One that takes her from the generated
gait re-plants both feet at their bind places. `characterPlacement`, the projected
rect of the skeleton bounds in work-area DIP, reaching the sole reserve below the floor
line so a click on her shoes reaches her, is exposed on the scene,
published in the diagnostics snapshot and emitted as a `placement` event.
`body/attention.ts` resolves cursor and chat points onto the plane `0.6 * D`
in front of her along the viewer's line of sight (`dipToPlane`) and uses the
calibration eye as the camera point. A touch casts the ray the camera draws at
the pointer (`stageRayAt`), because three's `setFromCamera` would cast a
perspective ray from the camera's type.

`StageWorld.row` is optional: a `StageRow` of every display she can walk to.
The host sets it only while it can move the stage window between displays.
With it, `rowInputs` gives the director every display's ground line as `reach`
and places the cursor and the chat by their screen positions, so they count on
whichever display they are on. A new calibration then means the window moved
to another display: the camera follows, and the root, the gait, and physics
stay as they are. In stage mode the scene also re-applies the pixel ratio when
the device pixel ratio changes, because displays can differ in backing scale.

On the stage under Natural, the scene hands her travel to the library performer (`body/library-travel.ts`,
`MMDBody.setLibraryTravel`). `createStageTravel` from `@proj-airi/motion-driver-humanoid/library` walks her to the
director's goals and carries the root. While it holds her legs, the leg and toe IK chains are off, the foot-contact stage
stands down, and the library pose becomes the base that Natural's torso, head, arm and eye stages write their deltas on,
so her gaze, gestures and breath ride on the walk. The pipeline's clean pose itself is never changed. At rest the library
fades out over 0.4 s and Natural's feet re-plant where she stopped. A rig the library cannot walk, or a library that
fails to load, keeps the generated gait. Window mode never uses it.

`./composables/mmd/travel-stage-host` (`TravelStageHost`, `createTravelStageHost`) gives another renderer the same
director, Natural idle schedule, body tool port and motion diagnostics on the desktop stage, without its own pose
writer: the VRM stage uses it. While a drag holds her it asks for no facing and
allows no turn to a wave, so she keeps her heading until the release.
It feeds Natural the cursor the renderer hands it in `TravelStageState.cursor`
while the `cursorAttention` source allows, forwards Natural's cursor reports through `reportCursor`, and reports
`gazeOnCursor` so the renderer looks at the cursor only while Natural fixates it. Load it with a dynamic import, as the
lazy 3D rule requires.

### Frame pipeline and diagnostics

The stage assembly builds the motion trace sampler
(`createMMDMotionTraceSampler(mmd, rig, pose)` in `motion-trace.ts`) and exposes
its `recorder`, header `rig` and per-frame `inputs` as `trace`. Give `rig` a model
key and asset hash and pass it in `recorder.start(header)`. The sampler's stage
runs last in the surface stages, after `morphs`, to read final bones after
physics. It never writes bones or changes motion, and returns immediately
while idle.

Each frame the assembly sets `inputs.channels` to the host's `trace.channels()`
(voice, speaking and the trace-axis world target) and the gait's locomotion mode
and weight. Omitted scalars become NaN. Set `inputs.wall` in seconds for a headless clock; null selects `performance.now()`.
Motion time is the sum of pipeline dt, rebased with wall time to frame zero.
The sampler derives bind rotations and offsets from the skeleton inverse bind
matrices, folds helper bones into canonical humanoid parents, excludes physics
bones, and duplicates the both-eyes fallback into both eye columns.
Root positions divide out the mesh's uniform world scale each frame so they use
the same model units as bind offsets and leg length.

The headless composition also imports `MMDStageAssembly` from
`./composables/mmd/stage-assembly`, which builds its body, sampler and stages,
`idleKindsOutOfReach` from `./composables/mmd/body`, `MMDNaturalAdapter` from
`./composables/mmd/natural/adapter`, and `MMDStagePerformer` from
`./composables/mmd/stage-performer`.

`MMDStagePerformer` is what an MMD stage performs under the Natural driver, and
`MMD.vue` and the headless QA runner are its two hosts. It keeps the character
mind's answers for her body and Natural: the attend causes, the away answer, the
settle, the refractories, the pet grant, the emotion hold, and the mood seed.
The performer keeps them across a model reload and a driver switch, and
`load()` gives each model a new `MMDStanceDirector`. `MMD.vue` still ends two of
them itself: it releases the held emotion when a model unloads or loads, so a
new model never inherits a held face, and its touch reset withdraws the pet hand
and grant when the touch classifier changes or touch turns off. As on Live2D,
`MMD.vue` hands the performer the preview of the user's latest manual expression
toggle (`setManualHold`, from `selectManualHold`), which outranks the mind's
hold while the toggle stays on; a model load does not release it. Each frame the
stage assembly calls `advanceNatural(dt, input, nowSeconds)` from its `natural`
stage, which adds the held emotion, and, only with body declared, `direct(frame)`
with the host's world, clip request, and drag. The frame step stamps the attend window and
refractories on the frame's director clock, adds the body's half of the world
(`MMDBody` `directorWorld`) and Natural's wander, runs the director, hands a
requested look to Natural, and sends the locomotion goal to the body. After the
host's reports of the frame the assembly calls `answerErrands(directorMs)`, which
answers Natural's idle errands (an unasked clip through the host's realiser,
which `MMD.vue` passes to the constructor); the scene's self report reads which
clip is unasked before a new errand changes it. In `MMD.vue` the order is:
`direct`, then the scene's `directed` step with the base motion it returns
(`setBaseMotion`), the clip action (`obeyAction`), the action port and the body
report (`reportBody`), then `answerErrands`, then the scene's `answered` step
with the body tool port.

For Node composition, import `MMDFramePipeline` from
`./composables/mmd/frame-pipeline`, `MMDFrameMetrics` from
`./composables/mmd/frame-metrics`, `readMMDRigProfile` from
`./composables/mmd/rig`, `MMDBodyPose` from `./composables/mmd/body/pose`,
and `bodyGazePoints` and `resolveBodyTarget` from
`./composables/mmd/body/attention`. `LAYER_FADE_SECONDS` and `stepLayerFade`
from `./composables/mmd/layer-fade` are the smoothstep clip-layer fade that
`playLayer` uses; the headless motion runner drives its claim clip with them.
These direct entry points avoid the browser audio runtime exported by the
general `./composables/mmd` barrel.

`MMDFramePipeline` owns a clean, pre-solver pose for each model. It restores
that pose before queued playback commands and mixer sampling, then captures
the clip pose before registered pose stages, IK, grants, and physics. Surface
stages apply expressions, blink, and lip-sync after physics. User edits of the
model transform and animation loops request a physics reset. In stage mode the
rule is split: per-frame root motion from the `locomotion` stage and a drag
(`setRootX` with `teleport: false`) never reset physics, so hair and skirts
feel the travel, and a teleport resets it once. During a measurement,
`measurement.physicsResets` counts the resets that callers requested
(`requestPhysicsReset`, for example a stage teleport); loop wraps are not
counted.

The pipeline clamps a frame's time to 1/20 s and lets physics catch up by at
most two of Ammo's fixed 1/65 s steps per frame
(`MMD_PHYSICS_MAX_STEPS_PER_FRAME`). A 60 Hz frame takes one or two steps (1.08
on average), so the cap applies only to frames later than about 30.8 ms. It
drops the simulated time beyond two steps instead of carrying it into later
frames. One Ammo step costs about 10 ms of main-thread time for a full model,
so an uncapped catch-up after one late frame made the next frames late as well.
Pose stages keep the full clamped time; only the physics clock slows on those
late frames.

The scene registers these pose stages in order: `natural`, `locomotion`,
`body-torso`, `foot-contact`, `body-head`, `body-arms`, `library`, `foot-seat`, `eyes`, `classic-gaze`,
`classic-face`, `lip-sync` and `bone-morphs`. Its surface stages are
`body-diagnostics`, `morphs` and `motion-trace`.
The Natural and body stages run only for the Natural driver; the classic
stages run only for Classic. Every stage is timed under its id.

The order has one owner: `composeMMDStages({ body, host })`
(`stage-composition.ts`) returns both lists from `MMD_POSE_STAGE_IDS` and
`MMD_SURFACE_STAGE_IDS`, which tools import from
`./composables/mmd/stage-assembly`, taking the body stages
from `MMDBody` and the rest from `host`. A host that does not run a stage
leaves it out, and the stage keeps its id and slot and does nothing. The stage
assembly composes it for `MMD.vue` and for the headless runner of
`@proj-airi/qa-tools`, and `qa:stage capture` refuses with `stage-composition-mismatch` when
the scene reports any other list.

`MMDStageAssembly` (`./composables/mmd/stage-assembly`) builds the motion parts
of an MMD stage for one loaded model, in this order: the `MMDBody`, the library
pose and rig, the trace sampler and its one body event listener, the composed
stages, and last the host's pipeline through `animator.bind`. The MMD scene
(`mountStageAssembly` in `MMD.vue`) and the headless runner each construct one.
It owns the bodies of the `natural` and `motion-trace` stages, which call the host's
closures, the library acts (`attachLibrary`), and library travel
(`syncLibraryTravel`, which reports each change through `walks`). A host, the
caller that mounts the stage, keeps the stage performer with its `load()` and
`unload()`, the Natural adapter, the mixer and its clips, physics, and the
construction of its pipeline. Every member of the inputs object is required: a
host without a stage, a step or library travel writes `undefined`, an empty
closure or `null`. The members marked with an issue 649 number are inputs the
scene and the headless runner feed differently. `frame(clock)` runs the slots
of `MMD_STAGE_FRAME_ORDER`: `direct` (the director), the host's `directed`,
`answer-errands` (Natural's idle errands), the host's `answered` and
`before-step`, and `step`, which reads the host's layer clip and steps its pipeline once. The
first four are skipped when `directorMs` is null. `MMDStageHostSteps` is
derived from the list, so a new host slot is a required key of every host.

Classic gaze is a pose stage: it composes head and eye aim with the clean
clip rotation before solvers and physics, rather than replacing VMD rotation
with a rest-relative gaze override.

`useMMDPerformanceSettings().motionDriver` reads the active model's choice from
`settings/mmd/performance` and defaults to `natural`. Natural seeds its shared controller with FNV-1a over the model
id's UTF-16 code units. Its pose stage advances Natural and prepares the face
channels; it writes no bone. The body performer (below) reads Natural's state
through `bodyFrame.intent` (`controller.bodyIntent()`) and poses the whole body.
Face and blink use separate morph-runtime layers; the face shows the larger of
Natural's blink closure and the performer's lid closure (`body.lidClose`).
Classic retains its gaze, blink and emotion composables. Switching drivers
clears procedural morph channels and starts a fresh Natural controller.
The scene, not the adapter, owns the held emotion (`EmotionHoldPerformer`, as
Live2D's `Model.vue` does) and passes it in each frame as `heldEmotion`, so a
driver switch keeps it; a model load releases it.

The adapter accepts performance, pep, voice, chat, head-width cursor
coordinates, screen inwardness and touch inputs. `Stage.vue` passes the resolved
`performance` state, Natural energy, the active card's `pep`, expression
performance settings, screen placement, chat target and activity, mouth level
and speaking state, and routes the stage performance conductor to this scene
when the MMD renderer is active (`selectStagePerformanceRenderer` in
`@proj-airi/stage-ui`). The MMD Natural driver declares `MMD_NATURAL_CAPABILITIES` and Classic declares `NO_CAPABILITIES`. The
exposed `setEmotion`, `applyHolds`, `applySlots`, `onSpeech`, `setMuted`,
`getMood` and `action` methods form the `StagePerformanceScene` surface. A sent
message or an opened chat reaches Natural only as the character mind's
`chat-read` intent, through the scene's `chatRead`; the adapter applies it after
the frame's chat input. The director receives chat activity only through
`attend`; `setAway` supplies the mind's presence answer. There are no raw chat
counters in this scene.

Each new `BodyIntent.look.seq` reaches `MMDNaturalAdapter.look(target, holdSeconds)`
once under Natural. The next frame resolves camera, cursor, and chat targets
into eye points, or asks Natural for an aside point for `away`. The gaze arbiter
starts or refuses the `look-tool` glance; missing cursor or chat targets are
refused, and higher-priority glances can interrupt the 8 s hold. Classic does
not perform it. `resolveBodyTarget(points, natural, gazeMode, intent, attention)`
keeps diagnostic and headless trace points from the resolver's attention and
the look request; it is not a second gaze writer.
`action(label, gesture?)` receives an ACT `action` label only with body declared and runs `resolveActAction`
(`src/composables/mmd/actions/resolve-act-action.ts`) against
`labeledClips(modelKey, motions)`: the label is compared exactly with the labels the user
curated and is never used as a clip name. An exposed gesture is queued for the
director with `source: 'act'`; a label no clip carries counts `unknown`, a
hidden clip `notExposed`, and an exposed action or dance `notGesture` (those
play only through `perform_action`). When the label plays, the ACT's cue
`gesture` counts `superseded`. Diagnostics publish
the rig profile and Natural event count, requested energy and the head bone's
local yaw in radians.

### Library pose stage

`createMMDLibraryStage(pose, rig)` (`./composables/mmd/library`) is the pose stage that plays a library rig pose from
`@proj-airi/motion-driver-humanoid/library`, and `readMMDLibraryRest(pose)` reads the rest joints the rig solver needs.
While a pose is set it writes the center translation and every mapped humanoid bone and turns the leg and toe IK
chains off; `release()` turns them on again. Only `pnpm lab:motion3d trial` registers it; the scene walks her with
`body/library-travel.ts` instead (see [Stage mode](#stage-mode)).

`createMMDLibraryBody(pose, rig, library, { style, onEnd })` is the library performer under MMD Natural. `MMDBody`
runs it in its `library` pose stage after `body-arms` once the scene or the headless runner attaches it with
`attachLibrary`. While she stands free (no travel, speech, sitting, stance or user clip, drag, pet, idle act, gesture or
cue), the body hands it the hips, trunk and head over 0.5 s and back over 0.5 s when one of those starts; the resting
arms (with the arm guard), legs, fingers, feet and facing stay generated. `MMDBodyPerformer.readTrunk` reads the trunk she shows back into trunk channels, and the body hands them to the performer as `BodyPerformanceInput.trunk`, so the collision corrector clears the resting arms against that trunk. While it owns them it plays the library rest, the eyes lead its attention to
Natural's target, and a poke plays the touch reaction for its region. `play(seq, act)` layers a directed wave, nod or
bow over whatever owns the body, eased by the act's own weight, and `onEnd` reports its end or refusal; `stop(seq)` eases
it out. The library never writes a leg bone on MMD, so foot contact and IK keep the feet; the legs seat after it.

### Body layers

`MMDBody` (`src/composables/mmd/body/`) owns the `locomotion`, `body-torso`,
`foot-contact`, `body-head`, `body-arms`, `library`, `foot-seat` and `eyes` pose stages for one model.
`foot-contact` plans the feet and moves the pelvis by the planner's offset; `foot-seat` seeds each knee, aims each leg
and writes the leg IK goals from the hips as every earlier stage left them, the standing library's last. A leg seeded
from the hips the feet were planned from left the CCD solve stuck up to 0.17 units off a reachable ankle target while
the library shifted her weight (issue 448). Before it seats the legs, `foot-seat` measures each planted standing leg
from those final hips. Where one stands past 0.99 of its length, it lowers the pelvis on the bone `foot-contact` moved.
That extra drop is part of the planner's drop: it shares the 6% cap and eases back the same way. On a rig without a
groove bone, the library moves the same center bone that `foot-contact` lowered. `foot-seat` first restores the share
of the drop that the library replaced. With full standing-library ownership, the heel lifted up to 0.17 units while
the cap still had room (issue 513). While the library holds any share of the hips, `foot-contact` leaves this check to
`foot-seat`. Counted from Natural's hips just below full share, the drop stepped up 0.15 units in one frame. An act
counts by its own weight: it can still hold the hips after her standing share has reached 0 (issue 542). That weight is
the library's hips pose weight in the previous frame, because the library poses after `foot-contact`. It is not the
translation's weight, which stays 0 on a rig where the library turns the hips but has no bone to move. `foot-seat` checks
the posed hips on every standing frame. While a clip owns part of the pelvis, the check counts the full planned drop and
only Natural's share of it is applied.
A foot that a clip partly holds gets a leg IK goal between its planted place and the clip's. Both checks then take the
smaller of the drops for the planted place and for that goal.
Under the Natural driver the whole body is posed by the pure performer of
`@proj-airi/motion-driver-humanoid/performance`, seeded with FNV-1a over the
model key; no stage maps Natural's head and body channels onto bones in fixed
shares. The adapter has six parts:

- `MMDBodyClock` (`body/clock.ts`): one 120 Hz clock. For each tick the
  `locomotion` stage steps the gait, then the performer with that tick's gait
  frame (the humanoid package's `writeGaitChannels` maps it onto `BODY_CHANNELS`). Display-rate inputs
  are blended linearly across the ticks of a frame, and the stages show the two
  latest ticks blended by the leftover fraction, so a seed moves the same at
  any frame rate.
- `readMMDBodyModel` (`body/body-model.ts`): the body model of the loaded
  rig, built once from the mesh geometry with its triangles, the rig profile
  and the PMX joints
  (`buildBodyModel` of `@proj-airi/motion-driver-humanoid/body-model`). The
  joints' limits and positions and the centre of each simulated rigid body
  give each simulated bone's mobility, and the rigid bodies' collision
  groups and masks say which simulated bones the simulator collides with a
  body that follows an arm; no rigid body's shape, size or rotation is read.
  The model opens the
  resting arm clear of a garment that collides with it, up to 30 degrees. A
  deform bone that copies a leg bone's whole rotation through an append
  transform moves with that leg bone.
- `buildBodyRigTraits` (`body/rig-traits.ts`): the rig's bind positions, spine
  chain, arm segments, feet and leg IK joints, with the colliders the arms
  clear and the body model's rest abduction as each arm's `restAbduct`. The
  colliders are the body model's hard volumes, from the hips to the shoulders
  and on the thighs, followed by the author's kinematic head and neck bodies
  (`buildMMDHeadColliders`), because the model fits no head. Its `clothing` is
  the rest shapes of the model's locked garments, which move with the bone they
  hang from (`lockedClothing`): the arm guard clears them, and the arms do not
  plan around them. A rig without
  hips, a spine, neck, head, two full arms or a leg length gets no performer.
- `prepareMMDSecondaryMotion` (`body/secondary-motion.ts`): runs once before
  `mmd.setPhysics`, in the animation manager and in the headless loader. For
  each garment of which the author already lets some body collide with some
  arm body, it lets every arm body collide with every body of the garment and
  changes no other pair: the arm's bone-following bodies move to an unused
  collision group. Pinched garments, garments kept apart from every arm
  body, hair, sleeves and bodies with an empty mask stay as authored.
- `MMDBodyIntent` (`body/intent.ts`): maps `NaturalBodyIntent`, the gaze goal,
  the director's stance, the gait and clip ownership into
  `BodyPerformanceInput`. Natural head terms are 30 degrees per unit; pep's
  `sway` term reaches the performer with the others, which leans the trunk by a
  share of its roll (see the humanoid performer README). The gaze
  goal follows Natural's gaze target (`intent.gaze.on`), first match wins: the
  facing still to come while walking or turning (the gait's `lookAhead`, so the
  head leads a turn and runs along the travel line on a straight walk); the cursor point, as a sustained goal, while
  Natural fixates the cursor; the chat point while Natural looks at the chat;
  otherwise the camera direction deflected by Natural's free fixation at 20
  degrees per unit, as a free goal. The host passes the cursor, chat and
  camera points through `bodyGazePoints`; in camera mode the camera stands in
  for the cursor. Without points the free fixation is taken around the facing.
  The undeflected camera direction (the facing without points) is passed as
  `viewerYaw`, where the feet return while the gaze is free.
- `MMDBodyPerformer` (`body/performer.ts`): writes the blended channels to
  bones from `context.clean`. `body-torso` writes the pelvis offset, the hips
  and the spine chain, spreading the three torso controls with
  `spineWeights` so the chain's total rotation is the same on one to four
  bones. `body-head` applies facing to the center bone, then neck and head.
  `body-arms` writes clavicles, arms, hands and fingers; it carries the
  canonical straight-down arm onto the bind arm, so the posed segments sit
  where the performer's own forward kinematics (and its arm collision
  corrector) put them. A calibrated hand is turned onto the performer's hand:
  its axis along the forearm and its palm toward the palm the performer's hand
  frame assumes, so wrist 0 and pronation 0 give the same palm on every rig
  whatever its bind roll; a usable `手捩` carries that roll with pronation.
  Upper-arm twist turns `腕捩` and pronation turns
  `手捩` where that bone sits directly between its joints and has a PMX fixed
  axis, and every joint below keeps its world pose, also under a clip that owns
  part of the arm: the joints are blended with the clip pose first and the twist
  split after; otherwise twist is written on the upper arm and pronation on the
  hand. Missing and physics-owned
  bones are skipped. `eyes` aims both eyes from their rendered parents at the
  far end of the performer's gaze line.

When the performer finds no clear arm pose against the supplied bodies, that
arm keeps its previous valid pose while the torso, head, eyes and legs move on;
`performance.collision` counts it with the latest side, depth and tick, and the
first one is logged. Body blinks and planned gaze shifts reach `body.onEvent`; the stage
assembly, which both hosts run on, passes them to the sampler's `bodyEvent`,
which records them as trace `marker` events labelled `blink` and
`gaze-shift:<amplitude>:<signed yaw>:<goal kind>` (degrees, the yaw positive toward
the character's left), stamped with the time of the frame that raised them.
The performer also turns the core's layer reports into markers:
`gesture-stroke:<form>:<left|right|both>:<unitSeq>` on the tick that reaches the
stroke's planned hit, `gesture-unit:start` and `gesture-unit:end`,
`cue:<kind>:<seq>`, `emotion-posture:<emotion>:<onset|release>` and
`reaction:<kind>`, and `act:<id>:<playing|finished|cancelled>` when the frame's act
feedback changes its sequence or state and `rest:<none|rest|doze>` when the rest
directive changes (neither is raised from the initial state, so no act or rest
marker appears without a producer). Every bone write also records the
largest angle between the written local rotation and the clean pose per written
group (`performance.writeDeviationRad`), measured on the bone, so a fully owned
group can be checked against the clip it should leave untouched.

Ducking follows clip ownership (below), not raw clip weights, and is applied
once per written group as `clean * slerp(I, delta, 1 - owned)`. Looping stance
clips duck the body fully but keep half of the head and neck gaze
(`STANCE_HEAD_ATTENTION`). The pelvis offset ducks by
`max(stance weight, owned root, owned lowerBody)`, the hips by
`max(stance, lowerBody)`, the spine by `max(stance, upperBody)`, head and neck
by the head ownership of non-stance clips plus half the stance weight, arms and
fingers by their own groups, and foot contact by the larger non-stance
ownership of `root`, either leg IK or `lowerBody`. An arm or finger gesture
therefore keeps breath, sway and planted feet, even during a walk. Stance clips
reduce contact only through their foot-IK tracks. Diagnostics publish `feet`
(`maxError`, `errorL`, `errorR`, `contact`), `lookAt` (`target`, `yaw`,
`pitch`, `turning`, `turns`) and `performance` while Natural drives the model.
The `setDebugFlag` command disables foot contact, or keeps head, neck and eyes
at the clip pose (`disableLookAt`), for QA.

Foot contact keeps mesh-local ankle anchors and writes leg IK targets, IK-bone
yaw and knee pre-bend before the IK solver; it measures ankle error after IK
and physics. It also plays the performer's turn steps.

The `body-arms` stage runs after `body-head` and before eyes. It poses the
finger bones the rig has (`fingerBones`, read through
`HUMANOID_FINGER_CANDIDATES`: thumbs `親指０/１/２` map to Metacarpal, Proximal
and Distal; a leading `０` is the metacarpal of the other fingers, which is not
written). On a side with a hand calibration (`hands`, read from bind bone
positions: a palm frame from the wrist and the knuckles, the wrist's bind bend,
and each finger's curl axis, bind spread and per-joint bind bend), a channel
angle means the same hand on every rig: wrist 0 holds the hand in line with the
forearm, as the performer's forward kinematics assume; curl 0 is a finger
straight along the palm, with half of each joint's own bind bend and half of the
whole finger's taken off, because bone centres zigzag inside straight fingers on
some rigs; spread turns each finger's first joint about the palm normal,
fanned about the middle finger, with spread 0 setting the fingers parallel; and
opposition folds the thumb's first joint across the palm, with the thumb curling
across the palm and partly into it, so the fist's thumb, opposed and curled at
its outer joints, lies across the outside of the index and middle fingers. A
side without a hand bone or two knuckles keeps the uncalibrated write: curls
about the model Z axis on top of the bind pose and the thumb about `thumbAxis`,
with spread and opposition unwritten. The gait's arm swing arrives in
the performer's channels, and so does the walk's hand: the humanoid package's `writeWalkHand` turns
the gait's hand closure into a blend of the rest hand toward the `open` shape
or the `fist`. A clip owns the arm and finger bones
it keys: `registerClip` builds a `ClipBoneMask` once and `body.ownership()`
returns `min(1, sum(weight * mask))` per group (`root`, `leftLegIk`,
`rightLegIk`, `lowerBody`, `leftArm`, `rightArm`, `leftFingers`, `rightFingers`,
`upperBody`, `head`). The performer's arms are written with weight `1 - owned`, and the
gait is enabled only while no clip owns `root` or a leg IK bone. A clip the body
never saw owns every group. `registerClip(name, clip, { forceGroups })` adds
groups the mask did not key, so a full-body action or dance that animates only
the upper body still stops the gait. `body.performing()` returns the clip the
animation manager reports on its layer (`MMDBodyInput.layerClip`) and its
captured weight, or `null` once that weight is 0. Diagnostics publish `arms` (`weight`, `owned`, `penetration`, `clothContact`,
`hangDeg`, `handBelowHip`, `headPenetration` and `correctionDeg`). `penetration` per side is the gate and must be 0: the overlap, in model units, of the
arm capsules (radius 0.12 of the segment, the hand reaching 0.65 of the forearm beyond the wrist) with the hard volumes
of the body model from the hips to the chest and the thighs: her body, her rigid clothing, and flesh on simulated bones,
fitted to the mesh, and the rest shapes of its locked garments. No rigid body of the author is in this gate. `clothContact` per side is
information only: the centerline overlap with the author's DYNAMIC (physics) bodies such as skirt plates, belts and
wings, which the simulation resolves; a body wider than 0.65 of the shoulder span is skipped. The test skips the first
half of the upper arm, because the shoulder joint sits beside the chest volumes by construction. The arms rest at the
abduction the body model solved at load (`BodyModel.rest`, per side), which reaches the performer as a rig trait
(`BodyArmTraits.restAbduct`): its seeded rest pose, the reference its corrector fits the volumes to and the pose every
arm form starts from all carry it, and nothing lifts the arms while frames run. The gate measures each volume and each
head body at the scale the performer's corrector fits it to that rest hang (`fitBody`,
`fitMMDArmVolumes`), and leaves out one fitted to nothing, so the gate and the corrector agree on what the arm
clears. Each volume is made once in two forms (`MMDArmVolume`): the performer's collider and the gate's copy. The
performer reports the fit by its collider, so each copy takes its own body's scale whatever the order of
`traits.colliders`, and a copy whose body the fit does not know is refused. The model's rest solve already clears every hard volume, so among them the fit finds only what the seed's own
rest pose leans on; a head body that reaches past the shoulders is shrunk until the rest hang clears it. While the gait
carries the feet the body passes the corrector the ankle targets the foot stage reaches (`meshAnkleTarget`), so it
sees the model's thigh volumes swing instead of holding them where they hang at bind. `hangDeg` reports the hang in
effect, in degrees below horizontal: the mean of the two rest hangs, or the override. `headPenetration` measures the
same capsules against the author's kinematic head and neck bodies, which the body model does not replace: a body
wider than 0.65 of the shoulder span and every simulated (hair) body is skipped. `correctionDeg` is the performer's
arm collision correction in effect. `bodyModel` (appended) summarises the model: its volume and garment counts, the pinched garments, the rest
abduction and what limited it per side, the volumes the rest solve shrank, and the status of the arm collision setup
(`armCollisions`, null until the model gets its physics).
`setDebugFlag` with `{ flag: 'armRestHangDeg', value }` (0-90, `null` restores the body model's rest) overrides the
hang on both sides for QA: the body hands the performer the difference from each side's rest as `armLift`, which moves
the arm only and leaves the rest reference, the fitted volumes and the arm forms as they are. The desktop stage measures its placement rect from the REST-POSED hands and fingertips
(`body.restPositions`, passed as `reachBones` of `resolveFrameBounds`) plus `ARM_SWING_REACH` of each one's
distance from the shoulder for the walking swing, so her hands stay inside the click-through rect without widening it to
the bind A-pose.

Pose stages read `context.clean` and write absolute transforms from that
snapshot; they must not modify the snapshot itself. `clipFootIK` records
which registered motions contain left/right foot IK position tracks.

The `mmd-motion-diagnostics` store publishes `{ type: 'snapshot', snapshot }`
at 10 Hz on `airi-stores-stage-ui-mmd-motion-diagnostics` while a scene runs,
including `loadedModelKey: null` when the scene has no model. Commands use
`{ type: 'command', name, value }` on the same channel. `startMeasurement`
and `stopMeasurement` capture every frame interval and stage duration, separate
from the 600-sample rolling FPS and timing readouts. A VRM scene measures
through `SceneFrameMeter` (`composables/mmd/scene-frame-meter`): it gives each
loaded VRM instance new metrics, so a model change, a reload or an unload ends a running
measurement without a result, records VRM frames only while a measurement runs,
leaves the stages in its `engineStages` option out of the per-frame AIRI time,
and on the window stage, where no travel host publishes, publishes the model key. `setDebugFlag`,
`advanceDirectorClock`, and `setOverlay` carry transient controls for the
body, director, and overlay consumers. `setPerformanceLayer` with
`{ layer, enabled }` turns one performance layer of the body performer on or
off for tuning; the stack eases it in or out. The body registers
`createPerformanceLayers`, so `performance.layers` lists `emotion`, `act`,
`gesture-left`, `gesture-right`, `cue` and `reaction`. The act layer plays
Natural's idle behaviour (`bodyIntent().idle`, mapped by `MMDBodyIntent`). Windows that never publish mirror the
latest stage snapshot they receive, so the devtools lab reads the stage's
state from the same store. Overlay toggles also travel as the Eventa event
`mmdOverlaySetEvent` on the same channel, and the snapshot's `overlays` field
reports the flags the stage draws, so a lab opened after a toggle starts with
the stage's state; the scene adds the IK helper,
touch-collider wireframes with the volumes the arms clear in a third colour (the body model's hard volumes and locked garments and the author's head and neck bodies, at the size the arm gate measures them, `MMDBody.armVolumes`), foot anchors, and look-at marker
(`src/composables/mmd/overlays.ts`) to its scene only while each flag is on
and disposes them when it turns off. The stage-mode overlays `floorLine`
(`y = 0` across the work area at `z = 0`), `groundLine` (`ground.minX` to
`ground.maxX`), `home` (a marker at `homeX`) and `goal` (a marker at the
director's `goalX`, labelled with the locomotion reason) read the stage world
every frame and stay hidden in classic mode; `armCapsules` draws the two
capsules per side that the arm penetration test sweeps (`mmdArmCapsules`).

#### Snapshot fields

The snapshot and command field names are a QA contract (`AGENTS.md`): the
stage gates read them, so fields are only ever appended. Every field is
published at 10 Hz by the scene (`MMD.vue`); `null` means the source is not
running (no model, the Classic driver, or the classic window).

| Field | Meaning |
| --- | --- |
| `loadedModelKey`, `driver` | The mounted model key (`null` without a model) and `natural` or `classic`. |
| `fps { last, mean60s }`, `timings { <stage>: { lastMs, p95Ms } }` | Rolling frame rate and per-stage timings over the last 600 samples. |
| `measurement` | The explicit measurement window: `state`, `durationMs`, `frames`, `fps`, `readbackMs { meanMs, maxMs }` (the host's alpha readback cost, `reportReadback`, over the last second of the window; a new window starts without samples), `physicsResets` (resets callers requested through `requestPhysicsReset`; loop wraps are not counted) and, once stopped, `intervals { overBudget, p95Ms, maxMs }` (appended): the frames whose interval exceeded 1000/60 ms, the 95th-percentile interval and the longest, over the whole window, and `frameStageMs { meanMs, p95Ms, maxMs }` (appended): the summed AIRI stage time of each frame over the whole window, where AIRI stages are all stages but `MMD_ENGINE_STAGES` (for a VRM, `VRM_RENDERER_STAGES`). While the window runs, each stage's `p95Ms` covers its last 600 frames; once it stops, `p95Ms` covers the whole window. `meanMs` and `maxMs` always cover the whole window. |
| `rig` | The `MMDRigProfile` of the loaded model. Its `spineChain`, `toeBend`, `twist` and `structure` fields are appended to the diagnostics snapshot, and `capabilities { gestures, headClearance, clasp, hairTouch, handInspect, selfTouch }` is the performer's load-time result: per side for the first two, `clasp` (appended) when both arms reach the two-hand clasp at the front-low anchor, `hairTouch` (appended) when both arms reach the hair tuck's keys clear of the head, and `handInspect` (appended) when both arms have finger bones and reach the hand inspect's keys, and `selfTouch` (appended), per self-touch act (`eye-rub`, `cheek-scratch`, `lip-tap`, `thigh-drum`), when both arms have finger bones and reach its key (`null` without a performer). The scene names the whole-body kinds the rig cannot perform (`idleKindsOutOfReach`: the clasp without `clasp`, the hair touch without `hairTouch`, the hand inspect without `handInspect`, a self-touch act without its `selfTouch` entry) in Natural's idle drive as `unreachable`, so she never draws them; the headless runner does the same. |
| `natural { events, energy, headYaw, held }` | Natural event count, requested energy, the head bone's local yaw in radians as `body-head` wrote it, and the emotion the scene held in the last Natural frame (`{ emotion, strength }` or null). |
| `feet { maxError, errorL, errorR, contact }` | Ankle error after IK and physics in model units, and the foot-contact weight. While library travel holds her legs (`locomotion.source` `library`), each error is instead a planted foot's distance from where it first stood on that landing and pivot, measured at the heel or ball the library's solver holds still, and `contact` is the share of feet planted. |
| `lookAt { target, yaw, pitch, turning, turns }` | The world-space sustained gaze point (the cursor or chat point while Natural looks at it, otherwise `null`), the head bone's local yaw and the neck plus head pitch channels in radians, whether the performer's turn planner is turning the center bone, and the turn count. |
| `director` | The body director (below). |
| `touch { lastRegion, hitBody, petActive, headScreenPoint, events }` | The touch classifier state; `headScreenPoint` is in canvas client pixels. `lastRegion` and `hitBody` follow every pointer event, so read a press before the next move or release. `hitBody` is false when the drawn mesh, such as a shoe on the desktop stage, gave the region. |
| `animation { idle, currentAction, actionsStarted, layer, physics }` | The looping base clip, the one-shot in progress, the one-shot count and the layered clip (`{ seq, name, state }` or null). `physics` (appended) is the physics service `init` installed, `{ backend: 'bullet' \| 'secondary', updates }`, where `updates` counts the secondary solver's updates (null on Bullet); null before physics starts. |
| `action { performing, lastActionSeq, refusal, retryAfterMs, drops }` | The action layer: the clip the director accepted (`{ name, layer, phase, seq }` or null), the last request it read, the last refusal (`refractory`, `busy`, `asleep`, `dragging`) with its retry time, and the ACT drop counters (`unknown`, `notExposed`, `notGesture`, `superseded`). |
| `clips [{ name, kind, layer, loop, label, exposed, downgraded, notes }]` | The imported clips of the loaded model with the effective kind and layer; `downgraded` marks a gesture override that forced a full-body clip onto the upper layer, and `notes` are the derivation notes (`no-animated-bones`, `bad-duration`, and so on). |
| `characterPlacement { x, y, width, height }` | Stage mode: the character's projected rect in work-area DIP with the root at its current x. |
| `stageModel { height, footBaselineY, halfWidth, soleReserve }` | Stage mode: the measured model height, foot baseline and half width (`stageHalfWidth`) in model units, which the host calibrates the camera and insets the ground line from. `soleReserve` (appended) is how far below the foot baseline, the lowest ankle or toe joint, her drawn soles may reach: the bind-pose sole depth plus a 15° toe pitch over the foot's reach (`measureSoleReserve`), from vertices of the mapped foot and toe bones, the leg and toe IK bones, the bones that copy them by append transform, and their children. The host raises the floor row by it. The VRM stage host reports its own reserve, with the same toe pitch (`TOE_PITCH_ALLOWANCE` in `@proj-airi/stage-shared/stage-world`). |
| `world { unitsPerDip, floorRowDip, ground { minX, maxX }, homeX, characterHeightDip, originX, reach }` | Stage mode: the calibration the world was built from. `unitsPerDip` converts work-area DIP to model units on the floor line, `floorRowDip` is the floor line's row, `ground` the reachable root x range, `homeX` the resting root x and `characterHeightDip` the configured height (`stageModel.height / unitsPerDip`). `originX` is the world x of the work area's left edge; it changes when the stage window has moved to another display. `reach` lists every display's ground line while she can walk between displays, and is `null` otherwise. |
| `locomotion { mode, position { x, z }, yaw, goalX, reason, urgency, speed, phase, weight, skate, leashClamps, enabled, skateContact, skateContactPeak, source, attention, posed }` | The gait in world units: `mode` (`idle`, `turning`, `walking`, `stopping`), the root position and yaw (`position.z` is the stage root's depth off the ground line, which library travel moves and the generated gait keeps), the body's goal and its reason and urgency (0 to 1), the speed and gait phase, the gait weight, `skate` (the largest per-frame horizontal world movement of a planted ankle; 0 when the feet stay planted), `leashClamps` (ticks on which the reach leash shortened root travel) and `enabled` (false while a clip owns the root or a leg IK bone). `skateContact` (appended) is `skate` measured at each planted foot's contact point: the ankle while the foot is flat (then it equals `skate` bit for bit), or the rig's heel or ball point when the foot stage's `measure(pivot)` names that kind: the ball is the toe bone (つま先), the heel lies under the ankle at the toe bone's height, both read from the bind skeleton (a rig without a toe bone reads the ankle). Only the pivot kind is the performer's report: the body passes each foot's gait roll pivot (`LocomotionFoot.roll`) while the gait weight is above 0, and the foot stage rolls the foot about the same heel and ball points (`MMDFootContact.rollGeometry`, on rigs with toe bones and toe IK bones). `qa:stage gate` judges it when present (owner decision O6), and `qa:stage measure` records it. `skateContactPeak` (appended) is the largest per-frame `skateContact` since the previous diagnostics snapshot (model units per frame): the scene resets it after each 10 Hz snapshot it publishes, so the stage measure sees a one-frame slide between snapshots. `source` (appended) is `generated` for the procedural gait and `library` for matched library travel on the desktop stage; under `library`, `phase` and `leashClamps` read 0, and `skate`, `skateContact` and `skateContactPeak` are measured at the heel or ball the library's solver holds still for each planted foot. `attention` (appended) is, under `library`, the travel performer's ordinary attention: `looking` while it turns her toward what she attends to rather than along her way, `leading` (appended) while its eyes lead toward a new goal far round her, from the update the goal arrives until she faces it, and its `eyeYawDeg` and `headYawDeg` toward her left; null under `generated`. `posed` (appended) is, under `library`, `{ skatePeak, errorPeak }`: the same pivot skate and planted-point error measured on the pose the pose stages leave, before IK, grants and physics, with landings of its own, the largest of each since the previous snapshot. Beside `skateContactPeak` and `feet.maxError` it tells a foot that Natural's layers moved from one that IK, grants or physics moved; null under `generated` and from the VRM stage host. |
| `arms { weight, owned, penetration { left, right }, clothContact { left, right }, hangDeg, handBelowHip, headPenetration { left, right }, correctionDeg { left, right }, bodyModel }` | The arm measurement: `weight` is one minus the larger arm ownership, `owned` the clip ownership per group (`leftArm`, `rightArm`, `leftFingers`, `rightFingers`, 0-1), `penetration` the deepest arm capsule-radius overlap of a hard volume of the body model per side in model units (the gate: 0), `clothContact` the deepest centerline overlap of a dynamic cloth body of the author (information only), `hangDeg` the rest hang in effect, `handBelowHip` whether both hands sit below the hips bone, `headPenetration` the same overlap with the author's kinematic head and neck bodies, and `correctionDeg` the performer's arm collision correction in degrees. Appended: `bodyModel { volumes, garments, pinchedGarments, restAbductDeg { left, right }, restLimit { left, right }, shrunkVolumes, armCollisions }` is the body model the arms clear: the counts of its hard volumes, its garments and the garments the resting arm sits inside; the rest abduction per side in degrees; what limited each side's rest (`volume`, `garment`, or `null`); the volumes the rest solve shrank or dropped; and the status of the arm collision setup (`applied`, `no-arm-bodies`, `no-soft-garments`, `no-free-group`, or `null` when the model has no physics). `bodyModel` is `null` when the rig lacks a bone the model needs. |
| `overlays` | The `MMDOverlayFlags` the stage draws. |
| `ownership` | The body's clip ownership per mask group (`root`, `leftLegIk`, `rightLegIk`, `lowerBody`, `leftArm`, `rightArm`, `leftFingers`, `rightFingers`, `upperBody`, `head`; 0-1) while the Natural driver runs. |
| `trace { state, frames, bones, seconds, refused }` | Scene recorder state (`idle`, `recording`, `stopped`), sample and bone counts, motion duration, and named refusal; null without a recorder or refusal. |
| `performance { tick, layers, support, shift { target, dwellS }, breath { speechLift, inhales }, gaze { kind, shiftDeg, eyeDeg, headDeg, trunkDeg, shifts, blinks }, correctionDeg { left, right }, collision { count, last }, corrector { capHits, guardScans }, writeDeviationRad { hips, torso, head, leftArm, rightArm, leftFingers, rightFingers }, gestureActivation { left, right }, arms { deg { left, right }, restDeg { left, right } } }` | The body performer while Natural drives the model: 120 Hz ticks since its reset, each performance layer as 1 on or 0 off, the weight support (+1 on the right foot), the scheduled support target and remaining dwell, the speech chest lift and phrase inhale count, the gaze goal kind with the last planned shift, eye, head and trunk angles in degrees and the shift and body-blink counts, the arm collision correction in degrees, the corrector's cap-hit and guard-scan arm ticks, this frame's largest write deviation from the clean pose per written group in radians, the gesture-layer weight applied to each arm, the nine displayed arm angles per side with their rest values in degrees, and the count of ticks on which an arm kept its previous pose for want of a clear one, with the last one (`side`, `depth`, `tick`). |
| `travel` | Whether the loaded rig may walk: `{ available: true }`, or `{ available: false, reason }` with `reason` `missing-leg-bones` (and `bones`), `collapsed-leg` or `feet-off-floor` (and `side`), `uneven-legs`, or `leg-ik-missing`. The shared library calibration reads it when the model loads; a rig that cannot walk refuses walk goals and the walk tools and still stands and acts. Null without a body. |
| `library { share, rest, act, looking }` | Appended. The library performer under the Natural driver: `share` is how much of her standing acting it owns (0-1, rising over 0.5 s while she stands free), `rest` the library rest or travel track it plays, `act` the act that plays or null, and `looking` whether its attention holds a look. Null without a library or under Classic. |

The `director` block carries `MMDStanceDiagnostics` plus `clockOffsetMs` (the
`advanceDirectorClock` total) and `centerY` (the センター bone's Y in model
units): `stance`, `sinceMs` (director-clock time at which the stance began; it
moves only on a stance change), `nowMs` (director-clock time of the last frame
the director decided; it advances every frame), `stanceReason` (why the stance
holds: `idle-timeout`, `away`, `rest-fallback`, `doze-fallback`, `dwell`,
`no-sleep-slot`, `idle`, `no-sit-slot` or `active`), `reason` (the locomotion reason: `approach-chat`,
`approach-cursor`, `return-home`, `wander`, `tool`, `debug`, `enter-stage` or
`stay`),
`goalX`, `urgency`, `pendingGoal { x, reason }` (a goal held while she speaks),
`moveRefractoryUntilMs` and
`lookRefractoryUntilMs` (director-clock times until which `come_here` and
`go_home`, or `look_at`, are refused; the character mind's refractories, which
the scene stamps at the next frame), `lastToolSeq`, `toolRefused` (whether the
last tool request was refused) and `toolRetryAfterMs` (how long the refused
request must wait, `null` when it was accepted), and, appended, `roamMode`,
`pendingWander { seq, pick, sinceMs }` (a wander Natural asked for, with the mind's
visit-share pick retained while the director
holds) and `wanderAnswer { seq, accepted }`. `nextWanderAtMs` was removed on
2026-11-14 with the wander interval it reported.

#### Commands

| Command | Value | Effect |
| --- | --- | --- |
| `startMeasurement`, `stopMeasurement` | none | Open and close the measurement window. |
| `setDebugFlag` | `{ flag: 'disableFootContact' \| 'disableLookAt', on }`, `{ flag: 'armRestHangDeg', value }` or `{ flag: 'physicsBackend', value: 'bullet' \| 'secondary' }` | Disables a body stage for QA, overrides the rest hang in degrees below horizontal on both sides (0-90; `null` restores the body model's rest), or picks the physics service of the next model load. Development builds only honour `physicsBackend`; production installs Bullet until the secondary solver cutover. `qa:bench-matched` uses it. |
| `advanceDirectorClock` | milliseconds | Adds to the director's clock only; Natural and physics keep real time. |
| `setOverlay` | `Partial<MMDOverlayFlags>` | Turns overlays on or off (the lab uses `mmdOverlaySetEvent`). |
| `requestGoal` | `{ x, urgency }` | The director's `debugGoal`: walks her to `x` on the ground line, clamped to `ground`, at `urgency` in [0, 1]. An urgency outside [0, 1] is rejected with one warning. |
| `setHome` | `{ x }` | Moves the resting root x the director returns to. |
| `setRoamMode` | `{ mode: 'stay' \| 'roam' }` | Awaits a leader action that updates `roamMode` in `settings/mmd/performance`. |
| `playClip` | `{ name, loop?, timing? }` | Queues the clip on the director as a `debug` request. The asleep, dragging, refractory and busy rules apply; `loop: true` skips only the gesture repeat cooldown. `loop` unset keeps the clip's curated or derived loop. An empty or non-string name is rejected with one warning. `timing` (development builds only) is a QA fixture, `{ points?, intervals?, endSeconds?, pace? }` in seconds from the clip start (`MMDClipTimingFixtureSchema`): the scene retimes the one-shot around it as motion with no audio dependency, and the director's `performing.durationMs` reads the planned duration. A malformed fixture is rejected with one warning, and one the clip cannot hold skips the play. |
| `stopClip` | none | Stops the running performance (a `debug` stop request). |
| `previewWalk` | `{ baseline: GaitBaseline }` | The card editor's walk preview: for 12 s on the director clock, the body walks with `baseline` in place of the card's walking baseline (the `walkBaseline` prop). The store's `previewWalk(baseline)` also sends `requestGoal` to a point `walkPreviewGoalX(snapshot)` picks, up to three leg lengths toward the side of the ground with more room, and sends nothing when the snapshot shows no stage world, Natural body or rig. A baseline outside `GaitBaselineSchema` is rejected with one warning. |
| `startTrace` | `{ scenario: { id, class, seed }, maxSeconds }` | Replaces stopped data and records final bones, up to 130 s. Refuses with `measurement-running`, `trace-recording`, `no-mmd-model` or `invalid-trace-request`. |
| `markTrace` | `MotionTraceEvent` | Adds a labelled event on the trace clock; malformed events report `invalid-trace-event`. |
| `stopTrace` | none | Stops sampling and sorts events; repeated stops are inert. |
| `drainTrace` | `{ requestId, from, count }` | Replies with `{ type: 'trace', requestId, header?, rot, root, channels, events? }`; header and events appear only at `from: 0`. Maximum chunk: 600 frames. Refuses with `trace-not-stopped`, `invalid-trace-range` or `no-mmd-model`. |

Trace replies stay inside the existing temporary raw diagnostics protocol.
The scene drops recorder buffers on model unload. Changing the driver stops
the trace. Frame measurements cannot start during recording. Natural's
additive `onEvent(listener)` returns an unsubscribe function and leaves its
existing event counter and seeded output intact. Impulse, hold, gesture and
touch events, gait events and director goal changes use the trace clock.

A malformed command is ignored with one `console.warn` per store; later valid
commands are still applied.

### Clip library and actions

At import, `syncMotions` in `MMD.vue` builds the clip's bone mask
(`buildMMDClipMask`), derives its meta with `deriveClipMeta` from
`@proj-airi/motion-driver-humanoid/clip-meta` (kind `gesture`, `action`,
`dance`, `stance` or `unusable`; layer `upper`, `full` or `none`), publishes it
through `useMMDClipMetadata`, and registers the clip with the animation manager and
the body. Action and dance clips are registered with `forceGroups` `root`,
`leftLegIk` and `rightLegIk`, so they stop the gait even when their mask keys
only the upper body. A clip that is removed and imported again under the same
name is derived and registered again without a model reload
(`composables/mmd/motion-registrations.ts`).

The `useMMDPerformanceSettings` store keeps per-model `clipCuration` in
`settings/mmd/performance`: `label`, `kind`, `loop`, `aiMayUse`, and `idleMayUse`.
Both permissions default to off. Await `setCuration`; it refuses a label that fails
`CLIP_LABEL_PATTERN` or that another clip of the model already uses.
`labeledClips(modelKey)` lists every clip with a label and a gesture, action or
dance kind, and `exposedActions(modelKey, motions)` the exposed ones. `removeMotion`
drops the clip's curation and invalidates its pending metadata load before
changing the motion list. Derived metadata is never persisted; the scene
recomputes it on load.

Every one-shot goes through one entry, `requestPerform`, which turns a clip
name into a `BodyActionRequest` for the director: the emotion map (`source:
'act'`), ACT `action` labels (`'act'`), `perform_action` (`'tool'`, through
`MMDActionPort`), and the Motion Lab and settings play buttons (`'debug'`).
The director accepts or refuses it, and the scene obeys `intent.action`: it
calls `animation.playLayer` when the request reaches `playing` and
`stopLayer` when the intent clears, and feeds the layer events back as
`actionFeedback`. An exposed action is never chosen as a standing base.

`playLayer` (`composables/mmd/animation-manager.ts`) plays a second layer
without replacing the base. Each usable clip is registered with `#upper` and
`#lower` partitions (`rig/clip-split.ts`). An `upper` layer plays the clip's
upper partition and splits the running base by the bones that partition keys:
those base tracks ease out, every other base track keeps full weight, and the
base recombines when the layer ends (in 0.25 s, out 0.3 s). A `full` layer
eases the whole clip in over 0.4 s, or 0.6 s for a dance. Dances never loop,
because the frame pipeline resets physics on every mixer loop; `playLayer`
ignores `loop` for a dance and reports `loop-ignored`.

A one-shot request can carry a time map from `planRetime`
(`@proj-airi/motion-driver-humanoid/retime`). `requestPerform` plans it before
the director reads the request and sends the map's duration as `durationMs`,
so retries, remaining time and the watchdog use the same duration as playback.
`playLayer` takes the map as `timeMap` and sets the layer's speed before each
mixer step so the clip shows `sourceAt(map, elapsed)`, measured from the
action's own time so rounding does not accumulate. The step that reaches the
map's end overshoots the clip, so the mixer reports `finished` on that step.
An absent or identity map, and a looping layer, leave the clip at its own
speed. Only a development build's `playClip` timing fixture plans a map today.

`MMDActionPort` (`composables/mmd/action-port.ts`) answers `perform_action`. It
submits the request and settles when the director's `lastActionSeq` reaches
it: success, or the refusal text for `refractory` (with `retryAfterSeconds`),
`busy`, `asleep` or `dragging`. The scene observes it every frame in both host
modes, so the tool works in the classic window. The design is recorded in
[the clip actions ADR](../../docs/ai/adr/2026-11-03-mmd-clip-actions.md).

### Touch

While Natural drives the model, the scene turns canvas pointer input into pokes
and pets (`src/composables/mmd/touch/`). Pointer rays hit the model's PMX rigid
bodies as analytic shapes (sphere radius, box half-extents, capsule radius and
cylinder height along Y), posed from bone matrices through a body-to-bone offset
stored at load; the Ammo world is never read. Bodies under 頭/首 are `head`, and
bodies under 上半身/上半身2/上半身3/下半身 are `body`. A model without usable rigid
bodies falls back to a skinned mesh raycast and the hit face's heaviest bone.

On the desktop stage the [shoe surface](../../docs/ai/context/glossary.md#shoe-surface)
decides a press at a shoe, because the author's bodies leave parts of a shoe
uncovered and reach into the empty space beside it. The rule applies when the
stage ray passes within 10 DIP of a posed shoe's bounds or meets a foot body. The
nearest drawn point under the ray then answers: a shoe is `body`, and any other
surface keeps the answer of the bodies. Over empty space, a foot or lower-leg body
(knee to ankle) is no touch, and a torso or head body still answers. The bounds and
the surface are skinned for that press (`MMDShoeSurface`), and the bounds three
keeps on the mesh stay as they are. The drawn point ignores materials with zero
opacity and does not read texture transparency. The shoe copy is skinned with linear
blend weights, while the renderer deforms SDEF-marked vertices differently, so a shoe
whose ankle vertices are marked for SDEF can differ from its drawn outline by a few
DIP at strong ankle bends. No such shoe was found on the rigs checked. Pointer moves
and releases read the bodies only, because the gesture classifier takes the region
from the press.

`NaturalTouchGestures` from `@proj-airi/motion-driver-natural/touch-gestures`,
the classifier Live2D uses, turns the samples into pokes and pets. `MMDTouch`
returns each as a `TouchReport` of `@proj-airi/character-mind`, a poke with its
region-relative point, and the scene emits it as a `touch` event without showing
anything. `Stage.vue` hands the report to the character mind, which decides the
body reaction, the mood dose, and a possible reaction line together, as on
Live2D. The scene performs the mind's `touch-reaction` intent through its
exposed `reactToTouch`, which its `MMDStagePerformer` performs: a poke calls
Natural's `poke`, and the classifier's pet hand (`holdPet`) reaches Natural only
between a pet `start` and its `end`. The mind's separate `attend`
intent reaches the stage performer's `MMDAttendInbox`: `touch` and `drag` increment `touchSeq`,
`chat-send` and `chat-unfold` increment `chatSeq`, and `chat-unfold` also increments
`chatOpenSeq` for the approach. Only cursor attends open the cursor window.
The scene keeps no raw touch, drag-release, sent-message, or unfold counters.
Classic runs no director and receives no attends; drag and chat activity do not control its upstream mapped actions.
`setAway(away)` stores the mind's presence answer for the director under Natural.
The conductor seeds it on scene attach and on a switch to Natural. Classic runs no director, so leaving does not end its mapped actions.
Natural's own performance input still carries the resolver's away overlay. The response is pre-physics head
and body motion. The scene also exposes `natural()`, the current Natural adapter's
`NaturalOrders`, or undefined while no adapter runs. Under Natural the stage
hands the mind's pass-through orders to it directly, among them `wake` and
`react` when the mind answers the user's return or a desktop event.
Character behavior supplies the shared touch, idle, cursor, and chat permissions.
The stage passes these read-only inputs to the scene; MMD gains the same cursor
and chat switches as Live2D. The scene plays ACT cue gestures (`natural().gesture`) and
mood doses (`natural().addMood`). `useMMDNaturalSettings` (`src/stores/natural-settings.ts`)
holds realisation only: `energy`, `touchPetRequiresHold`, and per-model
`emotionStrength`, stored at `settings/mmd/natural`. Await leader-routed
`update` and `reset`. The host initializes the behavior import before writing
this narrowed document. Its pre-document import keeps realisation values and
removes old keys after an acknowledged save. Diagnostics
publish `touch` with `lastRegion`, `hitBody`, `petActive`, `events`, and
`headScreenPoint` in canvas client pixels.

### Rig profile

For motion layers, `readMMDRigProfile(mmd.pmx)` (exported from
`@proj-airi/stage-ui-mmd/composables/mmd`) maps the PMX skeleton to the canonical
humanoid bones of `@proj-airi/motion-driver-humanoid` and reports leg IK chains,
the knee bend sign, leg length, foot baseline, eye bone source, physics-owned
bones and the waist-cancel flag. `toRigTraits(profile)` converts it to the
renderer-neutral `RigTraits`. Pose stages must not write physics-owned bones.

Each humanoid bone takes the first name candidate in `bone-map.ts` that exists
and is not physics-owned. `upperChest` (`上半身3`) must also lie after the
`chest` bone (`上半身2`) on `spineChain`, because the upper chest is the child of
the chest. Carlotta and Chisa parent `上半身2` to `上半身3`, so their
`上半身3` is a middle chain link like Ellen's and Vivian's `上半身1`, and
`upperChest` is missing on all four. The trace and the QA reports then measure
the neck and shoulders against `上半身2`, their true parent. Trunk motion reads
`spineChain`, not these names, and so do clip masks: `mmdClipMaskBones` lists
every `spineChain` link as `upperBody`, so a clip track on a middle link such
as `上半身1` or `上半身3` plays on the upper layer and owns the upper body.

The profile also reports structural facts for body adapters:

- `spineChain` contains `{ name, position }` entries in root-to-tip hierarchy
  order on the path from `上半身` to the neck, excluding the neck and
  physics-owned links. Positions are copied mesh-local, post-parse bind positions.
  Ellen and Vivian have `上半身`, `上半身1`, `上半身2`; Carlotta has
  `上半身`, `上半身3`, `上半身2`. Missing endpoints or a disconnected or
  cyclic path yield an empty chain.
- `toeBend.left/right` resolves the posable `左足先EX`/`右足先EX` deform
  controls, or `null`. The `つま先` bones remain toe positions and IK targets;
  their presence alone does not establish toe bend.
- `twist.left/right.arm/wrist` contains the posable main `腕捩`/`手捩`
  controls as `{ name, fixedAxis }`, or `null`. `fixedAxis` copies the parser's
  optional PMX `axisLimit` vector without normalizing it; absent axes are `null`.
  `body-arms` poses them as described for `MMDBodyPerformer`.
- `hands.left/right` is the hand calibration (`MMDHandCalibration`), or `null`
  without a posable hand bone and two posable knuckles. It holds unit `axis`
  (wrist to middle knuckle) and `normal` (out of the palm) at bind, the wrist's
  bind `flexion` and `deviation` from the forearm line, per finger the
  `curlAxis`, bind `spread` toward the thumb, per-joint `bend` (flexion
  positive) and the knuckle-to-tip `chord`, and for the thumb its `curlAxis`,
  `opposition` and `bend`, all in radians and post-parse model axes. It reads
  bone positions and fingertip tails only, never PMX local axes. A tail offset
  is negated in Z, as three-mmd leaves tail vectors in file axes.
- `structure` reports posable bone classes: `intermediateSpine` means a chain
  link beyond the mapped `spine` and `chest`; `shoulders`, `fingers` and `toes`
  have per-side booleans. Fingers means at least one mapped finger joint, and
  toes means a toe position or bend control. `eyes.left/right` reports separate
  eyes; `eyes.shared` reports a posable shared fallback only when neither
  separate eye is posable. These flags exclude mode 1 and 2 physics ownership
  and describe skeleton availability only.

The new fields are detached plain data. They do not change existing mappings,
clip ownership, eye-source selection or motion, and make no reach or clearance
claim.

### PMX morph runtime

`createMMDMorphRuntime` from `@proj-airi/stage-ui-mmd/composables/mmd`
provides the scene's runtime for group, vertex, bone, material and UV morphs.
The scene prepares procedural channels in pose stages, composes bone morphs
after the procedural pose and before physics, then applies surfaces after
physics. Classic expression, blink and lip-sync controllers write their own
layers instead of overwriting mesh influences.

Channels are persistent named weights. `setChannel(layer, name, weight)`
replaces that layer's value; `clearChannel(layer, name)` releases ownership.
An explicitly set clip channel can own a zero weight; an inactive zero mesh
influence does not mask Natural face output.
Optional channel alpha blends over lower layers; additive contributions sum
after layer composition. Priority is devtools, lipSync, blink, expression,
clip, naturalFace, from highest to lowest.

Before `applyBoneStage(cleanPose)`, supply fresh clip influences on the mesh
and a clean array of `{ position, quaternion }` in skeleton order.
Run the bone stage before physics, then `applySurfaceStage()` after physics.
Group vertex children stay baked into the group's position target; the runtime
expands only bone, material and base-UV children. Nested groups, Flip, Impulse
and additional-UV morphs are unsupported and reported once per model.

`setComposition({ speakEnv, exprEyeClosure })` supplies normalized speech and
eye-closure envelopes. Without an explicit speech envelope, a lip-sync channel
owns its target at full alpha. Standard vowel names identify lip-sync targets; PMX
Lip/Eye categories identify other mouth and eye morphs.
`setMaterialOpacityOverrides(overrides)` composes user opacity after the fresh
material morph state. Removing an override exposes the live morph value.
Opacity composition runs every frame, including on unmorphed materials.
`resetToBase()` clears channels and overrides and restores bind bones,
descriptor material values, base UVs and zero vertex influences.

### Expression catalog and store

`deriveMMDCatalog(morphs)` builds one `CatalogEntry` per PMX morph, with
the id `mmd:<morph index>:<name>`. Vowels and the blink and wink morphs are
`system`, material and UV morphs are `effect`, and every other morph is `face`.
The PMX panel sets the area: hidden for panel 0, eyes for the eyebrow and eye
panels, mouth for the mouth panel. Emotion mappings come from Japanese and
English name tokens. A repeated name keeps its own entry as a `duplicateOf`
alias of its first morph. A blank-named morph keeps its raw name for the
channel, gets the label `Morph <index>`, and defaults to a hidden `system`
entry the LLM cannot pick.

`useMMDExpressionStore` (Pinia id `mmd-expressions`) has the same settings API
as the Live2D expression store: `modelId`, `settingsSnapshot` (a
renderer-neutral `ExpressionPanelSnapshot`) and `applySettingsCommand`. It
satisfies `StageExpressionBackend`. Curation and rest sets persist under
`expression-catalog:${modelId}` and `expression-rest:${modelId}`, in the Live2D
document shape, through `ExpressionDocumentStore` in
`@proj-airi/stage-shared/expression-documents`. Deleting a combo uses its shared
cascade. `registerMorphs(modelId, runtime.morphs, runtime)` binds a
loaded model. `applySlots`, `onSpeech` and `activate` take explicit times in
seconds, and `update(now)` must run once per frame: it expires leases, advances
the fades and writes the morph-runtime `expression` layer. A finished release
clears its channel instead of holding a zero weight. The store ignores an
unknown expression id and warns once per model. The derived catalog and the
curated document are replaced whole, never edited in place, so `catalog`
entries are plain data: reading them on a lease change tracks no entry fields.
`applySlots` also returns one `missing-asset` refusal per entry when its catalog
entry or usable slot is missing, with its id and no label. Shown entries return
none. Slot claims still outrank manual claims, and the expression morph layer
still outranks clip morphs; reporting does not introduce new masking.

### Settings, expression panel, and Motion Lab

The MMD model settings expose the motion driver, Natural energy
(the `energy` Natural setting), the touch toggles and the per-model stance
slots (the `stanceSlots` map in `settings/mmd/performance`). Below the motion import list, a curation
table shows one row per clip with its derived kind and layer badge (plus
`downgraded` and `unusable` badges), a label input with an inline duplicate
error, a kind select, a loop toggle and the "AI may use" switch; its label
drafts are kept per model. The expression section is the shared
expression panel from `@proj-airi/stage-ui`, fed by `useMMDExpressionStore`;
MMD publishes no free parameters, so custom switches do not appear. In the
Electron app, Settings > System > Developer > MMD Motion Lab
(`/devtools/mmd-motion`) reads the diagnostics store from the main window's
stage and toggles its overlays. Its World card shows the `world` calibration,
`stageModel` and `characterPlacement`; its Locomotion card shows the
`locomotion` fields with the director's `reason`, `urgency`, `goalX` and
`pendingGoal`, posts `requestGoal` ("Walk here", a DIP offset from the
root along the floor line, at the walk urgency 0.6), `setHome` and `setRoamMode`; its Arms card shows
the `arms` fields; its Clips card lists `clips` with a Play button per row
(`playClip`, disabled with the derivation notes as its title for an `unusable`
clip) and a Stop button on the performing row (`stopClip`), reads out `action`
and `animation.layer`, and draws the `ownership` groups as a bar row; the
Director card keeps `stanceReason`.

### Checks

```bash
pnpm -F @proj-airi/stage-ui-mmd exec vitest run --project node
pnpm -F @proj-airi/stage-ui-mmd exec vitest run --project browser
pnpm -F @proj-airi/stage-ui-mmd typecheck
```

Pure motion math belongs in `@proj-airi/motion-driver-humanoid` or
`@proj-airi/motion-driver-natural` and is tested there in Node.

## When to use it

- Displaying MMD/MikuMikuDance characters (`.pmx`/`.pmd`) on the AIRI stage.
- When you need physics-driven secondary motion, IK, and VMD playback.

## When not to use it

- For VRM avatars use `@proj-airi/stage-ui-three`; for Live2D use
  `@proj-airi/stage-ui-live2d`; for Spine use `@proj-airi/stage-ui-spine`.
- In environments without WebGL support.

## Realisation settings ownership

Import `useMMDPerformanceSettings` from `@proj-airi/stage-ui-mmd/stores`. Use it
for durable MMD driver, height, roam, stance, and curation choices. Read its
projections and await `update`, `setMotionDriver`, `setStanceSlot`, or
`setCuration`; never assign a follower's whole map. The host awaits `initialize`
in the leader. Model selection awaits `selectModel` before publishing the model,
so an old unscoped driver can be claimed once without a default flash.

A new document wins over old keys. The first acknowledged save removes old
fork keys across every model; a failed save keeps them. `removeModel` drops
only that model's entries, and `reset` writes defaults instead of importing.
Use upstream `useMMD` for its display and physics preferences and motion files.
Do not put character behavior or derived clip metadata in the realisation document.

## Runtime clip catalog

`useMMDClipMetadata` is synced memory for the stage and its settings readers.
The stage starts a new model/library epoch with `beginLoad` and publishes only
plain derived clip values with `publish`. A completion with an older epoch
cannot register a clip or replace the current catalog. A fresh library epoch
republishes cached clips from their loaded masks, so removing or re-importing
one clip does not lose the others. Settings reads `clipFor(modelId, name)` and
sends no snapshot proposal.

Use this store for reproducible clip metadata, never for curation or Three
objects. Initialization and reset discard old metadata keys across all models.
The realisation settings owner coordinates reset and model/clip deletion.
