# stage-ui-live2d

## Purpose

This package provides AIRI's shared Live2D renderer, model controls, expressions, and persisted settings.

## Usage

Use the shared model settings to select a motion driver.
Natural is the default. It generates continuous autonomous motion from layered random processes and reacts to what the character and the user are doing. Idle activities, sleep, pastimes, moments, and reach-out cues run only under it.
Universal uses model motions, idle eyes, and mouse tracking.
MAGIC retains its dataset-based motion controls.

The scene exposes its performer capabilities: Natural declares posture, face,
gaze, and the nod, shake, and glance cue gestures. It declares no body channel;
shrug and lean cannot be realised on the head and bust. Universal and MAGIC
declare no mind capabilities.

Under Universal and MAGIC, ACT emotions play upstream motion groups and ACT
expressions execute through the Live2D context. Automatic fork expression
picks stop there; the expression panel, manual switches, and saved rest set
remain available.

### Expressions

ZIP imports and OPFS-restored archives discover every `.exp3.json`, including files absent from the model settings references. URL-loaded models discover only expressions referenced by their model settings; remote folders are not enumerated.
Each expression keeps its own activation and composes in activation order with its file's blend modes and fade times. Missing or invalid fade times use one second.
Save expression defaults stores the manually active expressions, including combos, as the model's rest set. Reset all expressions returns to that set.
Rest sets use `expression-rest:${modelId}` with `{ version: 1, active: string[] }`, through `ExpressionDocumentStore` in `@proj-airi/stage-shared/expression-documents`. Previous parameter defaults are not loaded; save the desired defaults once again.
A model without a saved rest set starts with each `system` expression that only hides art switched on, so a watermark the rig can switch off does not show. The switch is measured on the loaded model (`expressionOnlyHidesArt`): it must hide at least one drawable and show none. Saving defaults replaces this, including with an empty set.
The Expression system setting, stored as `settings/live2d/expression-enabled`, turns this runtime on for the Universal and MAGIC drivers. The Natural driver always runs it, because its eyelid and expression ownership assume it, so the settings page hides the toggle under Natural and `live2dExpressionActive` reports the state in effect. A fresh profile starts with the Expression system on. While it is off under Universal or MAGIC, the model keeps the SDK expression manager and eye blink, the catalog stays empty, and no expression fires automatically or reaches the LLM.

The [expression performance ADR](../../docs/ai/adr/2026-10-18-expression-performance.md) records the contracts below. The [expression combos and reactions ADR](../../docs/ai/adr/2026-10-24-expression-combos-and-reactions.md) records combos, areas, duplicates, masks, and the claims model, and it supersedes the passages that these sections replace.
The [Natural emotion revamp ADR](../../docs/ai/adr/2026-10-19-natural-emotion-revamp.md) records held emotions, gestures, and the per-model emotion strength.

### Expression catalog

Each discovered expression has a catalog entry with a label, a kind (`face`, `effect`, `outfit`, `prop`, `system`, `unsorted`, or `combo`), an optional area, an optional pick-one group, a reviewed flag, an optional inverted display flag, an LLM-exposed flag, and emotion mappings.
The label comes from the model settings `Name`, else from the archive's first `.vtube.json` hotkey for that file, else from the file name.
Kinds and groups are suggestions. Expressions of the same suggested kind that share a parameter form a pick-one group when at least one of them sets a non-zero value on it. Expressions that share only zero values form no group. Parameters of `system` expressions, such as a watermark hide, never form groups.
The English and Chinese label lexicon suggests mappings for face and effect entries. It skips negated labels, assigns weight 0.5 to face mappings in the eyes, mouth, or cheeks areas and weight 1 otherwise, and uses `clear` as the minimum band for faces and `strong` for effects. Default LLM access is chosen by kind. Review entries and edit labels, kinds, areas, "Choose one with" fields, mappings, and display inversion in Settings > Models > Live2D. Each mapping has an emotion, a weight from 0.1 to 5, and a minimum band.
Edits are stored per model in `expression-catalog:${modelId}` as `{ version: 1, overrides: CuratedOverride[] }`.

- `face` and `effect` entries are eligible for automatic selection. Duplicates and `unsorted` entries are never picked automatically.
- `face`, `effect`, and `prop` entries are eligible for LLM access when exposed. Outfits, system expressions, duplicates, and `unsorted` entries never reach the LLM.

An entry's `area` is one of whole looks, eyes, mouth, cheeks, effects, outfit and hair, props, hidden, or unsorted. The area is derived from parameter and display names, and an entry override can set it or clear it with `area: null`, which falls back to the derived area. The panel groups entries by area. The Reactions picker gives a new mapping weight 0.5 when the entry's area is eyes, mouth, or cheeks and weight 1 otherwise, and marks every mapping below weight 1 with a ½ marker.

When several expression files write identical parameters, they collapse into one primary entry. The primary lists the others as aliases, shown as "Also: ...", and each alias offers a "Show {label} separately" action that removes the collapse for that member.

A combo is a catalog entry of kind `combo` with members whose strengths range from 0 to 1. Its slots are the distinct slot kinds of its usable members. A combo with an outfit, system, or unsorted member is manual-only: only the user and saved defaults can turn it on, and the Combos card shows a manual-only note without the AI marker. A combo's area is its stored area, else the shared area of its members, else whole looks.

A custom expression drives one parameter that no other expression uses. It is stored in `expression-catalog:${modelId}` as a custom document with a label, kind, area, value, and mappings. The parameter list offers only free switches.

Activations resolve through claims. A slot activation that conflicts with a pick-one member masks that member instead of skipping the activation, and releasing the claim restores the member. A switch hidden by another active expression shows a "Hidden by ... while it is active" line.

The stage window owns `useExpressionStore`. Other windows render its `settingsSnapshot` and send `Live2DExpressionSettingsCommand` values, including `toggle`, `set-active`, `save-defaults`, `reset-all`, `update-entry`, `reset-entry`, `create-combo`, `update-combo`, `update-custom`, and `delete-custom`.

### Rig animations

A rig's author often draws loops for it, such as eating or sleeping, and binds each to a VTube Studio hotkey. Each motion file that the archive's `.vtube.json` binds to a `TriggerAnimation` hotkey, and that the loaded model can play, gets a catalog entry with the id `animation:<motion file>` and the hotkey's name as its label (`deriveAnimationEntries` in `utils/expression-catalog/derive.ts`). The scene reports the model's motion files with `setMotionFiles`.

An animation entry is a `prop` in the props area. It has no parameters, so the composer writes nothing for it. While the entry shows, the scene loops its motion file (`loopAnimation` in `components/scenes/live2d/Model.vue`, fed by the store's `animationTarget`), under every driver. Switching it off fades the motion out over the file's own fade-out time, and the parameters the motion moved return to the values they had before it started. Switching to another animation lets the first one fade out before the second starts. The loop plays whichever motion group its file is in, the idle group included. Part opacities that a motion file animates are not returned.

A rig's animation entries share one pick-one group, so one animation shows at a time. A new entry is not exposed to the LLM and she never uses it on her own. The entry editor edits it like any entry, so "On her own" makes it a pastime or keeps it on while she sleeps, an occasion or a moment times it, and "Suggest tags" covers it. A motion that plays over the loop, such as an ACT motion, replaces it, and the loop resumes when that motion ends. The [rig animations ADR](../../docs/ai/adr/2026-11-26-live2d-rig-animations.md) records the design.

### Expression slots

Under Natural, the Root context's active expression controls and temporary
previews form a frame-scoped parameter lease above the catalog claims. The
fork composer is their only parameter writer. A preview ends immediately
when the context withdraws it; the underlying slot and its transition remain
alive. Universal and MAGIC retain the context's direct plugin and release.

The expression store executes the decider's slot commands in three slots: `face`, `effect`, and `prop`. The scene exposes `applySlots`, `onSpeech`, and `setMuted` for the stage performance conductor.
`applySlots` returns one refusal per entry for missing assets or slots, protected
manual groups, and protected groups owned by another slot. Each report contains
the entry id and reason only; shown entries and clears produce no report.
The scene also exposes `applyHolds`, which sets or releases the held emotion; see Held emotions below.
Each slot holds at most one transient lease on top of the rest set and manual toggles. Releasing a lease never turns off an expression that the rest set or a manual toggle also owns.
A speech-bound lease lasts while its own speech turn plays. It releases after the turn ends, plus a short grace, or at once when the turn's playback is stopped. A muted lease, or a lease with an explicit hold, releases after its hold. Every lease releases within `slots.holdCap` seconds.

### Natural layers

Natural is composed of independent layers. Each layer that draws does so from its own seeded random stream, so retuning one layer does not reshuffle another. Cursor attention draws nothing: it plays the episodes the character mind draws.
The `NaturalMotion` controller from `@proj-airi/motion-driver-natural` advances every layer on a fixed 120 Hz grid and interpolates between grid states, so the frame rate does not change the motion.
The controller and its pure layers live in `packages/motion-driver-natural`, shared with the MMD renderer. This package keeps the Live2D adapter (`natural-motion-adapter.ts`) and, under `src/composables/live2d/natural-motion/`, the rig profile, trace recorder, scorers, reference stats, and QA gates. The [3D character motion ADR](../../docs/ai/adr/2026-10-30-3d-character-motion.md) records the split.

- Posture moves the head through a slow home drift, slow continuous motion whose activity waxes and wanes, and heavy-tailed posture shifts along min-jerk paths. The holds between shifts follow Luke's desk recordings (median about 0.3 s), and slow activity spells make shifts sooner and larger for tens of seconds, then calmer. Activity changes only while a shift moves, so a held pose never starts shivering mid-hold. A shift that a gesture or gaze postpones gives the delay back from the following holds, so the shift rate is unchanged.
- Gaze picks fixation targets (camera, desk, and peripheral points) independently of the head and compensates the eyes for the slow head pose (posture shifts, drift, cursor bias, plus emphasis, impulse, pet, hold, and gesture heads), not for the sub-second continuous wobble. While look-up or fly-follow holds the eyes, the act's own head is left out of that compensation, so the eyes keep their aim in the head and the head adds to the look.
- Body follows the head with a lag of 150 to 300 milliseconds, drawn again at each posture shift.
- Face adds slow brow, mouth-form, and eyelid micro-activity, plus occasional silent mouth openings. Mouth-form and eyelid micro-activity are low-passed (0.3 s), so they do not flicker frame to frame.
- Blink schedules blinks at irregular intervals, with occasional double blinks, and starts a nearly due blink early at a large gaze shift. Look-up and fly-follow hold blinks through their defining beat; a blink that falls due waits until her eyes go back.
- Breath drives the breath channel and couples a very small pitch movement to the head. On a rig whose physics reads the breath channel, the breath spans that parameter's whole range (see below).
- Speech emphasis turns onsets in the lipsync mouth level into occasional small head beats while the character speaks: 80% are pitch-down nods and 20% are roll tilts to a random side.
- Impulses add short head gestures and decaying face hints for emotions and desktop reactions.
- The hold layer keeps the face, posture, and pacing of the current held emotion; see Held emotions below.
- Gestures play short emotion-specific head clips, such as a laugh chuckle or a sleepy nod-off. The laugh also pulses the smile and, while the character is silent, the mouth.
- Mood keeps a decaying afterglow of recent emotions that tints posture, gaze, speech emphasis, and mouth form.
- Touch reacts when the user pokes the model or pets its head with the cursor; see Touch below.
- Energy scales posture amplitude, posture shift rate, and gaze target choice from the performance state and the user's Energy setting.
- Screen-aware attention uses the horizontal center of the bottom layer of displays as its placement reference. It eases a small resting head turn toward that reference and fades the turn while cursor attention is engaged. Peripheral and aside glances favor the screen side near an edge. During screen attention and watching mode, desk fixations and screen-change glances use an inward screen point.
- Idle activities make her do things on her own while nobody asks anything of her: stretch, yawn, look around, check on the user, lean in to watch the screen, zone out, nod off, and sway to music. While the user is away she falls asleep with closed eyes, her head nodding slowly, and wakes when the stage asks her to. Two cues frame a reach-out: a lifted look before she may speak, and letting it go when she stays silent. See Idle activities below.
- While the chat is visible, typing can draw periodic chat fixations with a partial head follow. A typed send and an opened chat reach the character mind as a `chat` stimulus, and the mind's `chat-read` intent reaches the model through the scene's `chatRead`: a delayed reading glance sized by word count for a send, and a brief glance for an unfold. The adapter applies a read after the frame's chat input, so a chat that just opened has its target, and drops it while the chat setting is off or no chat target exists. When talking starts, active and pending chat attention ends at once, so replies keep gaze on the camera. Chat text is not sent to Natural.

Live2D `screenLean` controls the inward screen placement. Character behavior supplies `chatAttention` and `cursorAttention` separately; the stage passes them to the scene. All three default to true.

### What Natural owns and what it never writes

`Live2DNaturalMotionAdapter` writes all Natural values inside the SDK focus update, which runs before physics.
The SDK brackets each model update with `saveParameters()` and `loadParameters()`, so every Natural write is an overlay on that frame's post-motion values. Natural values never feed back into the next frame.

The expression composer reports its final contribution relative to the clean
base, in model parameter units. The adapter converts head XYZ contributions to
normalized head units and supplies them to Natural with
`EXPRESSION_TILT_WEIGHT = 0`. Thus expressions are posture inputs without
changing today's motion. Motion curves, manual poses and SDK focus are not
mistaken for expression contributions; physics exclusions and clip residuals
keep their existing rules.

Natural owns these channels when the model has them:

- head XYZ (`ParamAngleX`, `ParamAngleY`, `ParamAngleZ`);
- body XYZ (`ParamBodyAngleX`, `ParamBodyAngleY`, `ParamBodyAngleZ`), except an axis that rig physics derives from the head;
- eye XY (`ParamEyeBallX`, `ParamEyeBallY`);
- face micro-offsets on brows, eye smile, and mouth form, and the eyelid composition (eye smile comes only from emotion hints);
- cheek (`ParamCheek`), which a pet and a held emotion with a cheek value raise; otherwise Natural leaves it at its base value with a 0 offset. Natural resolves blush using the rule below, never cheek inflation. ZIP and restored-directory models retain CDI names. Traces sample the resolved physical parameter under the canonical `ParamCheek` channel;
- Natural blink, while the user's auto-blink setting is on;
- breath (`ParamBreath`), unless manual breath control is active.

Natural's breath value moves between 0.33 and 0.57. The Cubism SDK's own breath, which rig authors tune against, moves `ParamBreath` between 0 and 1. On a rig whose physics takes `ParamBreath` as an input (`Live2DRigProfile` `breathFeedsPhysics`), parts hang from the breath, and a quarter of the authored range leaves them moving by less than a pixel. On such a rig the adapter writes the same breath wave over the parameter's whole range: fully out is the minimum and fully in is the maximum. While she speaks the wave is 0.6 times as deep, as on every rig. A rig whose physics does not read the breath keeps Natural's value.

On a rig whose physics derives a body axis from the head, every part that hangs from the head answers each start and reversal of the head command. For such a rig Natural smooths its idle posture (the posture shifts, the drift, the wobble, and the cursor bias) with two cascaded low-passes of 0.12 s (`HungBodySmoothing` in `motion-driver-natural`), which delays it by about 0.24 s. Gestures, reactions, speech emphasis, the pet tilt, and idle acts are added after the smoothing and keep their timing and size. The eyes compensate for the smoothed pose.

Blush resolution first excludes every candidate whose id or CDI display name contains any of these case-insensitive substrings: `puff`, `inflat` (including inflate and inflation), `swell`, `鼓`, or `膨`. This exclusion also applies to exact `ParamCheek`, even if another metadata entry labels the same id as blush. Among the remaining candidates, preference is:

1. Exact `ParamCheek`, including when CDI is absent or its name is neutral or blush-related.
2. The first conventional alias in model parameter order: optional `param` prefix with optional `_` or `-`, followed by `cheek` with optional digits, `blush`, or `hoppe`, matched case-insensitively against the entire id.
3. The first CDI entry in metadata order whose id exists in the model and whose trimmed display name exactly matches `Cheek`, `Blush`, `hoppe`, `脸红`, `臉紅`, `赤面`, or `頬染め`, case-insensitively.
4. No blush channel.

Missing or malformed optional CDI is ignored without throwing; conventional-id resolution remains available.

Blush grows toward the end of the resolved parameter's range that lies farther from its default. Most rigs store blush as `[0, 1]` with default 0, so blush rises. Some rigs, such as Hiyori Free's `ParamCheek`, store it as `[-1, 0]` with default 0, so blush falls toward -1. Without this, the range clamp would remove every blush on those rigs.

Natural never writes these channels:

- any parameter that model physics outputs;
- a body axis that physics derives from the head; the adapter skips it and the model's physics remains authoritative;
- mouth opening (`ParamMouthOpenY`) while the character speaks and for 0.7 seconds after speech ends, so lipsync owns mouth opening; other face offsets, including mouth form, still compose;
- a face channel that a playing explicit motion clip animates.

Head, body, and eye posture fades out while manual or spring motion control is active or an exclusive owner holds the model.
On a channel that an explicit clip animates, posture keeps only 10% of its offset.
Under the Natural driver, Natural owns the posture channels: at full posture weight the adapter writes its head and body value outright, replacing what motions or expressions left on that channel this frame. Beat sync writes nothing under Natural: its `pre` plugin only advances its springs (`beatSyncMode` returns `silent`). Face channels compose instead. This is the supported precedence, not a gap; an expression or beat that needs to move the head must do it through Natural (a gesture, hold, or impulse), not by writing the parameter.
Eyelids that an expression closes stay closed, and a blink closes open eyelids fully.
While Natural is selected, the SDK blink plugin is off and Natural's own blink scheduler replaces it.

### Natural observer and QA seams

`NaturalMotion.setObserver(observer)` reports what the controller performed. Pass `null` to stop reporting. The adapter exposes its controller as `natural`.

- `impulse`: an emotion episode started, with its band, clamped intensity, and side.
- `hold`: the held emotion or its side changed. A release, or held emotions switched off, reports `emotion: null`.
- `gesture`: a gesture clip started. For angry, it names the clip it chose, `shake` or `drop`.
- `attention`: the cursor episode changed phase to `notice`, `engage`, `release`, or `dismiss`, with its distance in head widths.
- `touch`: the controller performed a `poke`, `pet-start`, or `pet-end`, with an optional `head` or `body` region.

Each observer event carries `at`, the active time of the grid step that first performs it. The controller observer's `touch` event is separate from the scene's `touch` emit. The scene emit forwards gesture-classifier events, including pet duration.
The observer receives values the controller already computed. It adds no random draw, and no event is built while no observer is attached, so motion is bit-identical with or without one.
An observer that throws is reported with `console.error`, and the step continues.

The `emotionTable` constructor option replaces the `naturalEmotions` recipe table for scorer mutation tests. Production code leaves it at the default.

These subpath exports load in plain Node without pixi, Vue files, or `window`, so QA tools can run the controller outside the renderer:

- `@proj-airi/motion-driver-natural` and its layer subpaths;
- `@proj-airi/stage-ui-live2d/composables/live2d/natural-motion/*`, for example `natural-motion/trace` or `natural-motion/speech-fixture`;
- `@proj-airi/stage-ui-live2d/composables/live2d/natural-motion-adapter`.

The emotion hold performer and the slot lease rules live in `@proj-airi/stage-shared/expression-performance`.

### Performance state

The stage resolves a `PerformanceState` from `@proj-airi/stage-shared/performance-state` and passes it to the Live2D scene as the `performance` prop.
Its mode is `talking`, `listening`, `thinking`, `watching`, or `idle`.
Each mode has its own posture amplitude, shift rate, and camera-fixation probability, and Natural cross-fades between them, so a mode change never makes the pose jump.
While the user is away from the desktop, Natural settles to smaller and less frequent movements.
The stage hands the resolver's presence and screen-change events to the character mind, and the scene performs its posture intents under Natural through the orders its exposed `natural()` returns: `react(reaction)` (a desktop `wake` lifts the head slightly, glances at the camera, and rouses her from sleep with a start; a `screen-change` glances at the desk) and `wake()` (the gentle wake when the user returns; awake, she ignores it). `natural()` returns the running Natural controller's `NaturalOrders`, or undefined while no model runs; the stage hands it the mind's gestures, mood doses, face baseline, idle acts and cues, beats, cursor episodes, and chat reads directly.

### Energy

Natural has an Energy setting, the `energy` field of the Natural settings document, from 0 (calm) to 1 (energetic). The default is 0.5.

The Live2D realisation document, `useLive2DNaturalSettings` at `settings/live2d/natural`, holds `energy`, `screenLean`, `touchPetRequiresHold`, `touchHeadScale`, and `emotionStrength`. Only leader-routed `update` and `reset` persist it. The host initializes the character-behavior import before its first write. Old `screenAwareness` becomes `screenLean`; the pre-document import retains realisation fields and removes its old keys after an acknowledged save.
The settings page shows it as a slider only while Natural is selected.
Energy `E` scales posture amplitude by `0.7 + 0.6E` and posture shift rate by `0.6 + 0.8E`. It also sets the probability that a speech onset becomes an emphasis to `0.15 + 0.2E`.
At the default of 0.5, Energy leaves every layer at its unscaled behavior.
Resetting Live2D settings restores the default Energy.

The stage also passes the active card's pep (`CharacterProfile.pep`, 0 to 1) to the scene as the `pep` prop. The adapter hands it to Natural in each composition's frame input (`NaturalFrameInput.pep`), so a new adapter, after a model swap or a driver change, has it from its first frame.

### Idle activities

Idle activities is the user-wide `idleActivities` switch in character behavior, enabled by default. The stage supplies it to the Natural scene.

The stage sends the scene an idle drive once a second through `setIdleDrive`: her slow mood relative to its resting value, sleepiness from the local hour, and the time since the last interaction. Music is not in the drive: the character mind hears it as a stimulus. The scene hands it to the adapter, or `null` while the setting is off. `idleCue` plays the reach-out cues. The adapter reports each behaviour's start and end through `onIdleBehaviour`, and the scene emits them as `idle` events, which the stage forwards to the situation so the model knows what she was doing. A behaviour in progress is reported as ended when another driver takes over or the model unloads.

Natural gives the four focus acts a head-and-face form on Live2D. During a check-in she dips her head, sometimes twice, and briefly closes her eyes when her mood lets her smile. When she peers at the screen she leans in for a closer look partway through. When she looks up, her eyes and brows go up first, her chin follows a moment later, a tilt develops while she holds the look, and her eyes return to where she was looking before her head settles. When she follows a fly, her eyes find it and rest on it briefly, then pursue one irregular path across the screen while her head trails them, and once it is gone her eyes go back before her head. Neither act blinks until her eyes go back. Timing, emphasis and expression vary with the order's seed and her mood. While the user works she plays them with 0.6 times the head movement.

The [idle policy](../../docs/ai/context/autonomous-behavior.md) sets the pace: a mean wait of 30 s while the user pauses and 75 s while the user works, plus a rest, and an act she started regains its full odds over five minutes.

Closed eyes ride on the blink factor while auto-blink is on; while it is off the adapter applies the controller's `idleLidFactor` alone, so sleep, a stretch, a yawn, a nod-off and pep's closed-eye smile still close the eyes. `idlePlay` plays one behaviour by name; the Natural devtools page (Idle behaviours) sends it from one button per behaviour, for review. The [idle agency ADR](../../docs/ai/adr/2026-11-12-idle-agency.md) records the design.

### Her own expressions

A catalog entry can carry `idleUse`: `activity` makes it a pastime she picks up for a few minutes while nobody needs her, such as a game or a snack, and `sleep` keeps it on while she sleeps, such as a pillow. The entry editor of the expression panel offers the choice as "On her own". The default is never.

A pastime can also carry `occasions`, such as `morning` for a slice of bread or `gaming` for a controller. She then picks it up only during one of them, and before a pastime that suits any time. The editor offers the occasions once "As a pastime" is chosen, and the panel lists which occasions the model's pastimes cover. The list of occasions is fixed and knows no rig; see `resolveOccasions` in `@proj-airi/stage-shared/expression-performance`.

An entry can carry `moments`, such as `check-in` for a wink or `poked` for puffed cheeks. She then shows it for a few seconds at some of those moments. It needs no `idleUse`: tagging a moment is the permission.

The panel's "Suggest tags" asks the user's chat model for all three and shows its answer as proposals. Nothing is written until the user applies them. The Natural motion lab's "Pastimes and moments" section starts a pastime or a moment by hand and can name the occasions itself.

The expression store holds what she picked as claims of their own (`idleActive`, set with `setIdleClaims`). They outrank the user's switches and yield to slot leases, so an expression the model asks for still shows. Changing a switch by hand drops them. Natural's idle draw decides when a pastime starts and ends: while the model has an entry marked as a pastime that the user has not switched on, the scene lists `pastime` in the drive's `errands`, the adapter reports each pastime through `onIdleErrand`, and the scene emits it as an `errand` event. The stage's `useIdleProps` (`@proj-airi/stage-ui`) shows the entry, answers through the scene's `answerIdleErrand` when it cannot show one or puts it away early, and tells the situation, so the model knows what she was busy with. It needs the Natural driver and the Idle activities setting.

### Screen-aware attention

While enabled, missing head or screen measurements retain the last valid placement rather than resetting the eased turn.
Turning the setting off, removing the host placement prop, changing drivers, or replacing the model clears that cached measurement.

The `screenLean` realisation setting turns toward the horizontal center of the bottom-layer displays. The turn eases inward and fades while the cursor is engaged. Side glances favor the inward direction, and desk fixations use the screen point. Character behavior independently enables chat targets and typing fixation with `chatAttention`; disabling screen lean no longer disables chat attention.

### Emotions by intensity band

When Natural drives the model, the stage performance conductor sends each chat emotion to the scene's `setEmotion(episode)` as a `NaturalEpisode` instead of playing the emotion's motion group. A `NaturalEpisode` is a `ReactionEpisode` with an optional `moodGain`.
The episode's band decides which body parts react:

- `slight`: face hints only;
- `clear`: face hints, a head pulse, and a glance;
- `strong`: face hints, a head pulse, a glance, and a body lean. No band raises the posture amplitude or shift rate scales; only desktop reactions and pokes do, through a fixed x1.3 / x1.5 overlay for 2 s.

With held emotions on, the held posture also moves the body at clear, and emotions with a gesture play the gesture instead of the head pulse and body lean. While that gesture is cooling down, such an episode adds no gesture, head pulse, or body lean.
ACT markers name the band with `slight`, `clear`, or `strong`. A marker without an intensity means clear.
Repeats of the same emotion habituate. A stronger repeat within 2 seconds escalates the running reaction and adds only the missing amplitude. Neutral starts no reaction.
An impulse adds to every other layer, so it never resets the pose.
The body lean skips a body axis that rig physics derives from the head.
With the `bands` switch off, Natural treats every episode as clear.
Band timings and gains come from `naturalBands` in the `settings/expression-performance` document.
Universal and MAGIC still play the emotion's motion group for every emotion, repeats and neutral included.
The `love`, `flustered`, and `sleepy` emotions play the Happy, Awkward, and Idle motion groups there.

### Cue gestures and mood doses

The scene's `gesture(kind, count)` plays an explicit conversation cue under Natural: `nod` and `shake` (count 1-3), or `glance`. It drops `shrug` and `lean`: a Live2D head and bust barely show them, so only the MMD body performs them. `NaturalCueGestures` in `@proj-airi/motion-driver-natural/cue-gestures` owns these clips. Its `CueGestureKind` is separate from the emotion recipe's gesture kinds, and the `heldEmotions` switch does not gate it.

- A nod dips the head pitch 0.22 per 0.45 s dip, each dip 0.8x the previous one. A shake yaws the head at 2 Hz with amplitude 0.25 for 0.5 s per count, and the body yaw follows at 0.25x.
- A glance moves only the eyes, 0.35 to one side, for a 0.6 s hold.

Cues occupy head, body, and eye channels. Cues on disjoint channels run together. Repeating a cue that is still active does nothing. A conflicting cue waits in a one-slot queue: it starts when its channels free up within 1.5 s and is dropped otherwise, and a newer conflicting cue replaces the waiting one. While a cue owns the head, an emotion episode plays no recipe gesture.

The scene's `addMood(dose)` adds a `MoodDose` (`id`, `valence`, `arousal`, `tension`) to the Natural mood with the same clamps as emotion episodes. Natural applies each dose id once and ignores doses while the `mood` switch is off.
Both calls take effect on the next Natural grid step. Under Universal or MAGIC, the adapter discards them without writing a parameter or replaying them later.

### Held emotions

While the `heldEmotions` switch is on, which is the default, Natural holds each emotion for as long as it lasts instead of showing a short reaction.
The character mind decides a hold with each episode, and the conductor passes it to the scene's `applyHolds` only while Natural drives the model:

- An emotion of a speech turn is held while that turn speaks, and then for half of its hold: 2 s, or 4 s for a lingering emotion (sad, sleepy, love, flustered, think). An emotion without a turn, such as a lab pulse, is held for `held.turnlessSeconds` seconds, 4 by default.
- An explicit expression whose catalog entry maps to an emotion holds that emotion for as long as the expression's own slot lease lasts. Its primary mapping is the one with the highest weight.
- Neutral, and a clear that names no slot, release the hold.
- A manual expression toggle in Settings previews the emotion of its primary mapping while it stays on, on Live2D and MMD alike. Saved defaults never hold an emotion.

The held emotion eases in over `held.onsetTau` and out over `held.releaseTau`, and a switch to another emotion glides without a jump.
While it lasts, Natural adds the emotion's face to brows, eyes, eye smile, mouth form, and cheek, and keeps a head and body posture bias at every band. It also changes blink intervals, breath period, posture amplitude, camera and desk gaze, and the size and frequency of speech nods.
A pet overrides the held face on the channels that the pet shapes. A repeated pulse of the held emotion adds a smaller accent, so the face does not saturate.
The `naturalEmotions` table in `@proj-airi/motion-driver-natural/emotions` holds every per-emotion value: the impulse, the mood coefficients, the held recipe, and the gesture.

Gestures are short head clips: a laugh for happy, a recoil for surprised, a head shake or drop for angry, a sway for awkward, a tilt-in for love, a look-away for flustered, and a nod-off for sleepy. Sad, think, question, and curious have none.
A gesture plays only at the clear and strong bands, and each kind has a cooldown. The body follows a gesture only at strong.
The laugh is a chuckle of 2 or 3 head bounces at 2.6 to 3.2 Hz, with a smile that follows its lift and a mouth opening on each bounce. Its smile applies with held emotions on and the mouth only while no speech is active or recent; both stay inside the rig's parameter range. The other gestures move only the head and body.
Gestures draw from their own random stream, so idle motion and the other layers keep their sequences.
While a gesture clip is active, Natural ducks the idle continuous head motion (not drift or posture shifts) by up to 0.45 at strong with full strength, 0.27 at clear. The duck eases in over 0.15 s, holds until the clip's head offset has fallen under 10% of its peak (at most 2 s), and eases out over 0.3 s. It applies only with held emotions on, so the clip stays visible above the idle jitter.

Turn the switch off to compare with the earlier behavior: Natural then shows only the short band reaction.

### Emotion strength

Each model has its own emotion strength per emotion, stored in the `emotionStrength` field of the Natural settings document by stage model id. Values range from 0 to 2, and a missing value means 1.
The strength scales the held emotion. While held emotions are on, a strength of 0 means Natural does not perform that emotion at all: no reaction, no gesture, no mood dose, and no held face.
While Natural is selected, the settings page shows an Emotion strength group with one slider per emotion and a reset button for the selected model.
Resetting Live2D settings clears every model's strengths.

### Mood

Natural keeps a mood with valence, arousal, and tension. Each episode adds a dose by band, intensity, and emotion, and the mood decays exponentially in active time.
The mood coefficients of every emotion, including `love`, `flustered`, and `sleepy`, live in the `naturalEmotions` table.
A non-zero mood scales posture amplitude and shift rate, biases camera fixation, modulates speech emphasis acceptance, and shifts mouth form. Emphasis acceptance follows arousal: positive arousal raises it, and negative arousal, such as a sad mood, lowers it.
A held emotion's pacing changes apply after the mood's, and the mood's mouth-form tint stays additive.
At exactly zero mood, Natural skips modulation and draws no randomness, so idle motion is unchanged.
The `mood` switch turns accumulation and modulation off. The constants come from `moodDynamics` in the same settings document.
Character card profiles scale mood strength and mood length:

- Each episode's `moodGain` is its band's mood gain under the profile its signal was decided in, and `NaturalMood.add` doses the episode with it. An episode without `moodGain` uses the performer's own band gain.
- Mood decay and the band shapes follow the active card's profile, because the scene receives the settings document under that profile.

### Cursor attention

Natural has its own Cursor attention setting, enabled by default.
It does not change Universal's mouse tracking preference or saved idle animation.
When cursor attention is enabled, Natural maps the cursor from the center of measured eye-feature drawables, in units of the interaction head box width. The tracker uses an authored head or face hit area when available; otherwise it identifies visible face features moved by standard eye-open, eyeball, brow, and mouth parameters, without settling physics. That face-feature box expands by `faceToHeadScale` (1.6) around its center. If face measurement fails, the physics-inclusive head box is used. The presence bubble continues to use that physics-inclusive box. The character mind decides each episode: Natural reports each opportunity with the cursor's distance band, the scene emits it as `cursorReports`, and the stage returns the mind's episode through `cursorEpisode`. She notices every near cursor, and the mind independently decides whether she engages medium and far cursors. Engagement starts with a notice glance, then progresses to full attention. Pursuit stays under 1.5 eye units per second. Once the cursor has moved one way for about 0.1 seconds, catch-up saccades aim up to 0.1 eye units ahead and land still pursuing at the cursor's speed, so fast sweeps are not chased by stale endpoints; a jump or reversal never extrapolates. Attention fades when the cursor rests or disappears; `Live2D.vue` does not expire Natural's cursor position after one second.
Resetting Live2D settings restores Universal and enables both cursor preferences.

### Touch: poke and pet

Natural has a Poke and pet setting, the `touch` field of the Natural settings document, enabled by default.
A second setting, `touchPetRequiresHold`, counts strokes as petting only while the left mouse button is held. It is off by default.
A third setting, Head area for petting, scales the touch head box around its center for the selected model, from 0.5× to 2×. This box uses an authored head or face hit area, otherwise the face-feature measure expanded by `faceToHeadScale` (1.6) and extended up to the top of the physics-inclusive head box, otherwise the physics-inclusive head box. The setting is stored per stage model id in the `touchHeadScale` field of the Natural settings document.
The settings page shows these settings only while Natural is selected. Touch does nothing under Universal or MAGIC, and nothing while the stage is paused.

`NaturalTouchGestures` from `@proj-airi/motion-driver-natural/touch-gestures` classifies pointer input on the Live2D canvas, mapped into model canvas space. The MMD scene uses the same classifier, so the rules below hold on both renderers:

- A hover poke commits at 90 ms while the press is held and remains eligible, or on an earlier eligible release within 400 ms and 5% of the scale. With the held-button setting, a poke commits only on an eligible release within 400 ms and 5% of the scale. Before commit, travel beyond 5% permanently rejects the press as a drag, even if the pointer returns.
- A pet is at least 0.35 head widths of travel within 1.5 seconds, with at least half of the trail time inside the true head box. The trail allows overshoot into a margin zone around the head. Without a held button, travel must reverse direction at least once, so a cursor passing over the head is not a pet.
- A pet ends after 600 ms without movement over the head, 250 ms after the pointer leaves the expanded margin zone (or the head region when head geometry is unavailable), when the held button is released, or when the pointer leaves the canvas.

The scene updates the classifier every rendered frame while a pet is active or a poke press is pending. This lets a resting pointer end an idle pet or commit an eligible hover poke.

The touch head region follows this fallback order: authored `head` or `face` hit area, face-feature measure expanded by `faceToHeadScale` (1.6), then physics-inclusive head box. Face features stop near the brows, so with the face measure the touch box keeps that box's width and bottom but starts at the top of the physics-inclusive head box, where the hair or hood ends; the crown can then be petted. The cursor unit keeps the unextended box. Face features are visible drawables moved by the rig's standard eye-open, eyeball, brow, and mouth parameters, measured without settling physics. Parameter presence is checked against the real parameter table because Cubism returns virtual indices for absent ids. The per-model head-scale setting applies after this selection. The presence bubble still uses the physics-inclusive head box.
The body is the box around the drawables the renderer currently draws, not the padded model canvas.

To see these regions, open Devtools > Natural Motion Lab and turn on Show touch regions. The main window's stage then draws an SVG overlay with the head box after the head scale, the pet margin zone, the cursor-unit box, the body box, the eye anchor, the canvas pointer, the host cursor, and the pet trail. The overlay is in viewport pixels, mapped through the same transforms as touch, so a pointer dot that drifts from the real cursor shows a mapping fault. The lab shows where the head box came from (authored hit area, face features, or head with hair), how many drawables each measurement selected, each box in model units and screen pixels, the region under the pointer, and the pet checks against their thresholds. Copy snapshot puts that readout, with the trail and transforms, on the clipboard as JSON. The overlay state is not saved, and a reloaded main window starts with it off. `buildLive2DTouchDebug` in `composables/live2d/touch-debug.ts` builds both the overlay and the snapshot; the store carries them with the `touchOverlaySetEvent` and `touchOverlaySnapshotEvent` Eventa events.

A poke turns and rolls the head away from the poke point; vertical position also sets pitch, so a top-of-head poke pushes down. It starts a short surprise impulse and glances at the camera for 0.9 seconds. A head poke moves more than a body poke.
A pet fades in over about a second and out over about two. While it lasts, the eyes close to a quarter of their openness and smile, the mouth smiles, the cheek and brows rise, the head bows slightly and rolls with the hand, and posture drift calms.
Cursor attention melts into the hand during a pet, with both horizontal and vertical hand position shaping the head response. A pet lasting more than 3 seconds ends with one 1.2 second camera glance.

In the Electron stage window, clicks reach the canvas only over opaque pixels, because the window is click-through elsewhere. Hover pets still work there, because the window forwards pointer movement while it is click-through.

`Live2DScene` emits a `naturalTouch` event for every poke, pet start, and pet end, as a `TouchReport` of `@proj-airi/character-mind`; a poke carries its point inside the box of its region, from -1 to 1 on each axis. The scene itself shows nothing for a touch. In `@proj-airi/stage-ui`, the stage hands the report to the character mind, which decides the body reaction, the mood dose, the moment, and a possible short line together. The scene then performs the mind's `touch-reaction` intent through its exposed `reactToTouch`: a poke goes to Natural's inbox through the adapter's `poke`, and the pet hand reaches Natural only between a pet `start` and its `end`. A reset of touch (a model swap, touch switched off, a pause) withdraws the pet hand. The [nonverbal channels ADR](../../docs/ai/adr/2026-10-31-nonverbal-channels.md) records the reaction line.

### Liveliness score and reference stats

`scoreLiveliness` in `natural-motion/liveliness.ts` scores a timestamped parameter trace against reference bands. The bands come from recordings of a human performer in `natural-motion/reference-stats.ts`.
The report lists every metric with its value and band, any hard failures, a score, and `pass`.
The liveliness gate test scores generated Natural motion with it, so every motion change is checked in the test suite. The gated metrics, seeds, and timings come from `naturalIdleLivelinessGate` in `natural-motion/gates.ts` (see Natural QA).

Score a trace from the repository root. The trace is JSON with `t` (seconds), `channels`, `ranges`, and optional `valid`. The command prints the report and exits 0 only when `pass` is true.

```bash
pnpm exec tsx packages/stage-ui-live2d/scripts/score-natural-trace.ts <trace.json>
```

Add `--reference` to score a recording against the reference bands as measured. Generated mode judges blinks on physiological bands, which the tracker recordings do not meet, so a recording fails without `--reference`.
Generated mode also reports mouth-opening SD without a band: Natural opens the mouth during silence only slightly and rarely, so it cannot match the tracker's mouth noise.

```bash
pnpm exec tsx packages/stage-ui-live2d/scripts/score-natural-trace.ts --reference <trace.json>
```

To regenerate the reference stats, first export each `.riggold` recording to a trace from the repository root. The export requires `uv` and Python 3.13; `uv` installs `pyarrow` and `numpy` from the script header.

```bash
uv run --python 3.13 packages/stage-ui-live2d/scripts/export-riggold-trace.py <recording.riggold> <trace.json>
```

Then extract the reference from every exported trace. This command overwrites `natural-motion/reference-stats.ts` and prints the session ids and any band widenings.

```bash
pnpm exec tsx packages/stage-ui-live2d/scripts/extract-natural-reference.ts <trace.json> [<trace.json> ...]
```

The committed reference uses two sessions, and its provenance comment names them.
If you extract from a different set of recordings, update that comment to match.
Recordings and exported traces are private. Write them under `.omo/evidence/`, which git ignores, and never commit them. Only the derived statistics in `reference-stats.ts` are committed.

### Natural QA

The liveliness gate test (`natural-motion/liveliness-gate.test.ts`) is the only Natural gate check. It reads its gates from `natural-motion/gates.ts`. Each gate has an `id` and an integer `version`, and lists its metrics, thresholds, windows, trial counts, and seeds. Change a gate only by editing that file, and bump `version` when you do.

The test runs at T0. The qa-tools runners for T1 simulation and T3 rendered captures were removed on 2026-11-17; `pnpm qa:live2d-rig` runs the real headless rig (T2) without a gate. See [`@proj-airi/qa-tools`](../qa-tools/README.md#t2-status). The committed gate ids are `natural-idle-liveliness` and `natural-talking`.

| Gate | Id | What it judges |
| --- | --- | --- |
| `naturalIdleLivelinessGate` | `natural-idle-liveliness` | Idle liveliness metrics in generated mode, seeds 1-3, 180 s warm-up, 1800 s scored. |
| `naturalTalkingGate` | `natural-talking` | Talking head speed relative to silence; onset enrichment is reported, not gated. |

Both gates carry the same `limitation`. Liveliness scores compare idle motion statistics with the desk VTS reference bands. They do not prove naturalness, which stays a visual review. The desk VTS recordings are valid for idle liveliness only.

To compare Natural's frame cost before and after a runtime change, run the micro-benchmark from this package on the same machine. It prints the median of 5 runs, each of 10,000 idle adapter compositions on a stub rig:

```bash
node --expose-gc --import tsx scripts/bench-natural.ts
```

### Natural motion lab

The Natural motion lab is a devtools page for tuning Natural on the rendered model.
In the Electron app, open it from Settings > System > Developer > Natural Motion Lab (route `/devtools/live2d-natural-motion`).
The lab UI is `NaturalMotionDevtools` from `@proj-airi/stage-ui/features/devtools/motion/natural`.
The lab runs in the devtools window, and every control and capture applies to the character in the main stage window.

The lab provides these controls:

- Performance state: when the override is on, the selected mode (`idle`, `watching`, `listening`, `thinking`, or `talking`) replaces the resolved mode at once. When it is off, the stage resolves the mode from its real signals.
- Energy: the energy override and its 0 to 1 slider are disabled while "Override the performance state" is off, because only the state override carries the energy to the stage. While they are off or disabled, Natural uses the user's Energy setting.
- Emotions: choose `slight`, `clear`, or `strong`, and each emotion button sends that emotion at the band's default intensity through the same stage emotion queue that chat replies use. Lab pulses belong to no speech turn, so their expressions follow the hold rule.
- Affect trace: "Start recording" starts an affect recording in the stage's performance conductor, and "Export affect trace" downloads the recording as `AffectTrace` JSON for `scripts/replay-affect-trace.ts`.
- Motion review: finds the idle motion that looks wrong. See [Motion review](#motion-review).
- Trace capture: buttons start a 60, 300, or 600 s capture, and a cancel button stops it.

The override and emotion pulses live in the `natural-performance-override` store in `@proj-airi/stage-ui`. That store is replicated across windows and not persisted.

Captures and affect traces go through the `useNaturalMotionDiagnostics` store, which carries requests and results between windows on a BroadcastChannel.
The stage's performance conductor answers affect-trace requests. The lab window that requested an export saves the trace through the sink that `setAffectTraceSink` sets, which downloads a JSON Blob by default.
Affect-trace messages are Eventa events from `@proj-airi/stage-shared/expression-performance` on the same channel; capture messages are still raw objects. A failed request carries a code (`no-recording` or `save-failed`), which the lab translates.
The stage's model listens for frames only while a capture request is pending.
It samples in the SDK `beforeModelUpdate` event. That event fires after Natural composition, physics, and pose, and before the SDK restores the saved parameters, so the trace records the values that are actually rendered.
`NaturalTraceRecorder` keeps one frame per 1/30 s slot. It records head, body, eye, eyelid, eye smile, brow, mouth, cheek, and breath parameters that the rig has, together with their ranges.
A capture request can name `extraParameterIds`, such as a ForBOOTH expression switch (`Param60`). The recorder adds columns for the ones the rig has.
A trace has `version: 2` and an `events` list on the sample clock.
While a capture runs, the stage attaches the Natural observer, so the list holds every impulse, hold change, and gesture that Natural performed.
It also holds the scenario events that `markCaptureEvent` receives in the stage window. The scorer ignores events.
The capture also records metadata: the model id, the driver, the energy, the posture home, the capture time and duration, and adapter counters.
The adapter counters are the mean posture weight, the number of body writes, and the number of channels left to physics. They show what Natural wrote during the capture, and they stay at zero body writes on a rig whose physics derives the body from the head.
If the model is unloaded during a capture, the capture fails.

When a capture ends, the stage scores the trace with `scoreLiveliness` in generated mode and sends the result to the lab.
The lab shows the score, pass or fail, the frame count, the model id, any hard failures, and a table with each metric's value, reference band, and result.
Download trace saves the trace as `natural-trace-<ISO>-<model>.json`. Colons and path characters in the name become `-`.
The file has the same `{ t, channels, ranges }` shape as the CLI input, so you can score it from the repository root with the same command as above:

```bash
pnpm exec tsx packages/stage-ui-live2d/scripts/score-natural-trace.ts <trace.json>
```

Keep these caveats in mind:

- A 60 s capture always fails `minuteAngleYRange`, because that metric is the range of per-minute mean head pitch, and a 60 s capture yields only one minute. Use a 300 or 600 s capture to judge a result.
- Keep the main stage window visible during a capture. The stage samples only frames that it renders, and a gap longer than 200 ms splits the trace.
- In the Electron app, Download trace may show a native save dialog.
- Captured traces are private evidence. Keep them under `.omo/evidence/` and never commit them.

### Motion review

The Motion review section of the lab answers "which idle motion looks wrong?" on the rendered model, without restarting it.

- **Layer gains.** Sliders from 0 to 200 % scale posture shifts, drift, wobble, the eyes, and body follow, and one slider sets the posture shift rate. A switch turns the idle acts off. "Show one layer alone" sets every other layer to 0. The gains are the controller's review gains (`@proj-airi/motion-driver-natural/review`): a layer's random process keeps running under any gain, so the same motion returns at 100 %.
- **Compare.** "Current" runs the motion as it ships and "Tuned" runs the slider settings. Both run on the same model and the same random streams.
- **Caption.** "Show the cause on the stage" draws four lines in the top-left corner of the main window: the head (the shift in progress with its size in degrees and whether a glance came with it, or how long the pose has been held), the eye target, the idle act, and the mode. The text is a developer readout built from controller identifiers and is not translated.
- **Flags.** "Flag this moment" asks the stage to record the moment. The stage answers with a `NaturalReviewFlag`: the variant, the settings in effect, the review state, the caption, and every change of the 10 s before the flag (`NaturalReviewLog`). The lab lists the flags and downloads them as `natural-review-flags-<ISO>.json`. Flags stay in memory only.

The settings travel on the `useNaturalMotionDiagnostics` channel as Eventa events (`reviewSettingsEvent`, `reviewFlagRequestEvent`, `reviewFlagEvent`). They are not persisted: a stage that reloads runs the shipped motion until the lab sends settings again, which it does when the page opens and on every change. The stage follows the review state only after it has received settings once, so a stage without a lab pays nothing. The review reaches Live2D Natural only. Under another driver the controls are disabled and a flag request gets no answer.

Changed gains move every liveliness statistic. Run a capture or a gate only under "Current".

### Live2D context

Each `Live2DRoot` owns one isolated renderer context. The context runs beside the expression catalog above: it registers the expressions and motions of the loaded model, and it writes no expression parameter until an expression is activated through it.

Use `Live2DScene` when a Stage surface needs a complete Live2D renderer. Pass a
`Live2DContext` when the parent must inspect or control that renderer.

Use the context APIs for expression and motion registration. Character-owned
control policies select which registered controls AIRI can use.

```ts
import { createLive2D } from '@proj-airi/stage-ui-live2d'

const live2d = createLive2D({
  controlPolicy: () => characterAvatarModel.config.controls,
})

await live2d.expressions.execute({ name: 'happy', duration: 3 })
await live2d.motions.execute('motions/wave.motion3.json')
```

## Motion layers

`Live2DScene` combines several motion sources on one model.

- The focus target of Pixi follows the cursor, follows the idle eye focus, or goes back to the center.
  `resolveLive2DFocusTargetMode` selects the mode.
- A manual pose, for example a MAGIC pose, comes from `useLive2DMotionControl`. Pass
  `{ broadcast: false }` to `setPose` for a source that runs in each renderer.
- With `focusBias`, the scene biases a manual pose toward the cursor. `createLive2DFocusBias` owns the fade and the gains.
  The head turns part of the way, and the eyes cover the rest. The generated motion continues under the bias.
- A tap or a pat on the canvas plays a reaction from `createLive2DTouchReaction`, and the scene emits `touch`.
  `Model.touchAt` resolves the head or the body from the author hit areas, the head box, or the drawable bounds.

## Physics rate

The vendored Cubism 4 runtime simulates physics in one step of the frame time, so a rig swings differently at 30, 60, and 144 frames a second, and differently from how its author saw it in the Cubism editor.
`utils/live2d-fixed-rate-physics-registration` wraps the factory's `createPhysics`, so a physics file that declares `Meta.Fps` is simulated in steps of `1 / Fps` seconds under every driver, for her model and for Live2D items (`evaluatePhysicsAtFixedRate` in `composables/live2d/fixed-rate-physics.ts`, a port of the Cubism 5 SDK's evaluation).
Each frame shows the outputs of the two latest steps, blended by the time left over, so the outputs trail the simulation by up to one step.
A file without `Meta.Fps` keeps the runtime's evaluation.

Measured over 300 s of idle at pep 0 with `pnpm qa:live2d-rig --idle 300 --hz <rate>`, ForBOOTH's picture made 10.1, 3.1, and 1.5 quick reversals a minute at 30, 60, and 144 Hz before the change, and 3.1, 3.1, and 2.9 after it.

## Several WebGL contexts

The vendored Cubism 4 runtime draws every model with one shared shader, `CubismShader_WebGL`, whose programs belong to one WebGL context. Any other canvas that draws a Live2D model shares that shader, for example `loadLive2DModelPreview` during an import or the model settings preview. `patches/pixi-live2d-display.patch` keeps each context's programs, and each renderer points the shader at its own context in `preDraw`. Before this fix, the model on the stage drew with the preview's context after an import preview. It disappeared until the next model swap. If the import did not switch models, it stayed hidden. `utils/cubism-shader-context.browser.test.ts` covers the fix.

The symptom is this line in the Electron `app.log`, about once a frame, during a model load or after it:

```text
GL_INVALID_OPERATION: glDrawElements: Must have element array buffer bound.
```

Chromium stopped writing these lines after 256 of them in one run, so a quiet log after a burst does not mean the draws recovered. To find the draw that causes it, wrap `drawElements` in the stage page before it loads, for example with `Page.addScriptToEvaluateOnNewDocument` over CDP. Count the calls made while `gl.getParameter(gl.ELEMENT_ARRAY_BUFFER_BINDING)` is `null` and record their stacks. Wrap `bindBuffer` too, and check whether the bound buffer was created on the context that binds it. Then load, reload, and swap models. Take a screenshot after each step and check that the expected model is visible.

## Stage items

`Live2DItems`, exported from `packages/stage-ui-live2d/src/components/scenes/live2d/index.ts`, draws the shown stage items beside her model. Each item is an expression catalog entry, so the expression store decides which items show. The layer draws each item between two of her draw segments through the vendored range draw (`drawSegments`) in `patches/pixi-live2d-display.patch`. Animated GIFs advance on item-local time through `gifFrameAt` and do not change her motion clock.

Each item list the layer receives is planned first by `planLive2DItemChanges` (`composables/live2d/items/changes.ts`), a pure function of the shown items' fields and the wanted items. A new file URL, or a new link on a Live2D item, loads the item again. A placement or hide list that changed in value places it again; a fresh copy of an unchanged document changes nothing. Live2D items past `MAX_SHOWN_LIVE2D_ITEMS`, in list order, never load. The layer runs the plan and rebuilds its draw segments only when the plan loads, removes, or places something.

An item's `hides` list sets the listed parts to opacity 0 with `setPartOpacityByIndex` at her `beforeModelUpdate`. The layer captures her part opacities once, in `partBaseline`, when it attaches to her model. A part returns to its baseline once no drawn item lists it, and destroying the layer restores the baseline of each part it hid, unless her model is already destroyed. A linked Live2D item copies her parameters at `beforeModelUpdate` through `Live2DParameterMirror` and applies them at `afterMotionUpdate`. Physics outputs are excluded from that copy.

## When to use

Use this package to render Live2D models in AIRI hosts.
Use Natural for continuous autonomous movement that responds to speech, listening, thinking, desktop activity, emotions, and pokes and pets, with optional cursor attention.
Use the expression catalog and slots to let emotions and the LLM show a model's own faces, effects, and props without disturbing outfits or saved defaults.
Natural controls head, body, eye, face, blink, and breath channels before the model's physics pass.
Model physics remains authoritative, so torso movement depends on the rig.

## When not to use

Do not use Natural to play recorded or authored motion; use model motions or MAGIC for that.
Do not use Natural to control physics outputs directly, or to drive the mouth during speech; lipsync owns the mouth.
Do not use the expression store to decide which expression to show; the decider in `@proj-airi/stage-shared/expression-performance` owns that choice.
Use a different renderer package for VRM, MMD, or other model formats.

Do not store Character state or cross-window state in this package. Keep that
state in `@proj-airi/stage-ui` and pass the required configuration to the
Live2D context.

Do not use the renderer context as persistent storage. Its state ends when its
owning Vue scope or renderer is disposed.
