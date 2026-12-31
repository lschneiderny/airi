# Domain glossary

This file describes the code on `main`. A change that makes a statement here false updates this file in the same commit. These definitions win over the ADRs in `docs/ai/adr/`; the ADRs record the history behind them.

This file defines the domain terms that the client's code and documentation use for the character, her motion, and her presence on the desktop. It is for contributors and agents, not translators: `packages/i18n/glossary/terms.yaml` holds only user-visible, translatable terms (see "Glossary" in `packages/i18n/AGENTS.md`), and a term can appear in both files with different scope. Terms for checking a change and measuring its cost are in the [QA and performance glossary](../../../packages/qa-tools/GLOSSARY.md). Each definition describes the behavior of the code. When an ADR uses a term differently, the definition here wins, and the difference is listed under [Conflicting usages](#conflicting-usages).

Each entry names the defining path and its exported symbol. Symbols are cited by name, never by line number.

## Terms

<a id="performer-target"></a>

### Performer

The per-stage, renderer-side module (Live2D or MMD under Natural, and VRM on the desktop stage) that realises the mind's intents with continuous per-frame control and declares its capabilities. It may contain renderer deciders that act on intents and the renderer's own world. Within it, MMD's whole-body synthesizer turns Natural's intent, gaze goals, director stance, gait, and clip ownership into bone channels; the Live2D expression store and hold performer apply slot commands and emotion holds.

**Code:** `packages/character-mind/src/capabilities.ts` `PerformerCapabilities`, `permits`; `packages/stage-ui-live2d/src/composables/live2d/natural-motion-adapter.ts` `LIVE2D_NATURAL_CAPABILITIES`; `packages/stage-ui-mmd/src/composables/mmd/natural/adapter.ts` `MMD_NATURAL_CAPABILITIES`; `packages/motion-driver-humanoid/src/performance/index.ts` `createBodyPerformer`; `packages/stage-ui-mmd/src/composables/mmd/body/performer.ts` `MMDBodyPerformer`; `packages/stage-shared/src/expression-performance/hold.ts` `EmotionHoldPerformer`; `packages/stage-ui-mmd/src/composables/mmd/stage-performer.ts` `MMDStagePerformer`, the MMD stage's performance under Natural, which steps the director, the Natural adapter and the body each frame for the MMD scene and the headless runner; `packages/stage-ui/src/features/performance/renderer.ts` `VRM_STAGE_CAPABILITIES`; `packages/stage-ui-mmd/src/composables/mmd/travel-stage-host.ts` `TravelStageHost`.
**Not to be confused with:** the conductor, which dispatches; the mind, which decides episodes; and the renderer, which draws the model. Earlier narrower usages remain listed under [Conflicting usages](#conflicting-usages).

### Capability

A declaration of the mind channels and cue gesture kinds a performer can realise. It describes ability, not current assets or world geometry. The newest attached stage supplies it; voice always remains permitted.

**Code:** `packages/character-mind/src/capabilities.ts` `PerformerCapabilities`, `NO_CAPABILITIES`, `permits`.

### Refusal

An observer event naming a request that the performer declaration excludes. The mind records the stimulus sequence, intended kind, and `undeclared` reason without drawing for the refused episode. No policy reads the report. A conductor refusal uses `not-declared-by-stage`, so a second attached stage can report a narrower declaration.
Expression refusals use the same conductor observer path and carry an entry id
and reason without a label: a missing asset or usable slot, a protected manual
group, or another expression slot's protected group. The contract also names
clip masking, though neither current renderer gives clips ownership of an
expression slot. A refusal report never changes the existing composition.

**Code:** `packages/character-mind/src/types.ts` `Refusal`; `packages/character-mind/src/mind.ts` `MindStep`; `packages/stage-ui/src/features/performance/runtime-state.ts` `PerformerRefusal`; `packages/stage-ui/src/composables/performance/use-stage-performance-conductor.ts` `StagePerformanceConductor` (`onRefusal`).

### ACT and DELAY cues

Inline control markers that the model writes into a reply. `<|ACT {...}|>` carries an emotion, gesture, or expression for the stage to perform at the next matching speech timing event, and `<|DELAY n|>` pauses the stage and the speech track for at most 5 seconds. The chat runtime rewrites near-miss spellings such as `[ACT happy]` into real cues instead of speaking them, and a reply that holds only ACT cues and the decline marker `<|SILENT|>` is a wordless reply.

**Code:** `packages/pipelines-audio/src/llm-streaming-control/parsers/act.ts` `tokenAct`; `packages/pipelines-audio/src/llm-streaming-control/parsers/delay.ts` `tokenDelay`; `packages/stage-shared/src/stage-contract/index.ts` `STAGE_RUNTIME_CONFIG`.
**Not to be confused with:** the MOOD cue (`packages/stage-shared/src/character-state/cue.ts` `parseMoodCue`), which feeds the slow mood layer of the character state rather than the stage.
**Avoid:** "tags", "action tokens", "emotion tags".

### Approval mode

How the [Desktop Host](#desktop-host) treats the actions on one [lane](#lane) of a chat session: `ask`, `auto`, or `full`. The modes decide only the actions that a service holds for the Host's approval. The Computer Use MCP service holds an action under its own setting, and the modes do not apply to an action that it does not hold. Ask shows an approval card for each held action, except a narrow read-only command of the bundled Terminal without path arguments. Auto lets a policy and a model review decide in place of the owner, and only inside the scope that its grant keeps: one workspace on the terminal lane, or one app on the Computer Use lane. An Auto grant expires after 30 minutes, and the lane then returns to Ask. Full skips the approval card for each held action on the lane for the rest of the session and keeps no workspace or app. It does not change the other checks of the Host or of the service that executes the action. Only a chat window changes the mode of a lane. Before Auto or Full applies, the chat menu shows a note of what the mode allows, and the grant keeps the scope that the note showed. With Remember on for a mode, the menu skips its note on this device, and the scope is read when the mode applies. A turn that a [recipe card](#recipe-card) started uses Ask, unless the owner let that recipe keep the session's mode on the lane. A card that the work of another recipe reached uses Ask on every lane.

**Code:** `apps/stage-tamagotchi/src/shared/eventa/terminal-approval.ts` `ApprovalGrantMode`; `apps/stage-tamagotchi/src/main/services/airi/computer-use/action-manager.ts` `SessionApprovalMode`, `AUTO_GRANT_TTL_MS`; `apps/stage-tamagotchi/src/main/services/airi/computer-use/approval-grants.ts` `ApprovalGrants`; `apps/stage-tamagotchi/src/main/services/airi/computer-use/auto-policy.ts` `AutoScope`; the recipe's lanes in `packages/core-agent/src/runtime/recipe.ts` (`keepsSessionMode`).
**Not to be confused with:** the MCP service settings `actions`, `all`, and `never` (`services/computer-use-mcp/README.md`), which the modes do not change; a [host capability](#host-capability), which says what the platform can report, not what the character may do; and the [stage host](#stage-host), which says where she is drawn.
**Avoid:** "permission level", "trust level".

### Attend window

The span in which she attends to her user after an interaction, and the only time the MMD body director may chase the cursor. The [character mind](#character-mind) answers a poke, a pet start, a drag release, and a sent chat message (a `chat` `sent` stimulus) with a cursor-targeted `body` `attend` intent of `ATTEND_WINDOW_MS` (60 s), naming `attendCause` as `touch`, `drag`, or `chat-send`; a pet end opens none. A chat that unfolds yields a chat-targeted attend, without opening a cursor window. The intent carries a span, not a time: the MMD stage performer's `MMDAttendInbox` stamps `attend.untilMs` at the director time of the next frame, and the director reads the cursor's position from its world only to aim the walk. The conductor dispatches the intent only with body declared; under the classic driver it is not issued, so the director gets no attend window.

**Code:** `packages/character-mind/src/attention.ts` `ATTEND_WINDOW_MS`, `answerInteraction`; `packages/character-mind/src/chat.ts` `answerChat`; `packages/character-mind/src/touch.ts` `answerTouch`; `packages/stage-ui-mmd/src/composables/mmd/stage-performer.ts` `MMDStagePerformer` (`attend`); `packages/stage-ui-mmd/src/composables/mmd/stance.ts` `MMDAttendInbox`; `packages/motion-driver-humanoid/src/director/index.ts` `BodyDirectorInput` (`attend.untilMs`).
**Not to be confused with:** [cursor attention](#cursor-attention), which decides whether she notices the cursor with her gaze; and `BodyIntent.look`, a model-requested glance realised by Natural's gaze arbiter.
**Avoid:** "chase window" for the span (the chase is the director's walk inside it).

### Author's physics rig

The rigid bodies and joints a model's author built into an MMD file: bone-following bodies that stand for her body, simulated bodies on hair, cloth and ornaments, and spring joints between them, with limits, springs, and collision groups and masks. Today Bullet (Ammo) runs it; the [secondary solver](#secondary-solver) reads it into its tables.

**Code:** `mmd.pmx.rigidBodies` and `mmd.pmx.joints`; `pnpm qa:motion3d run --secondary` reads it in `packages/qa-tools/src/t2-3d/secondary/mmd.ts` `readSecondarySource`; the solver's tables are `packages/motion-driver-humanoid/src/secondary-solver/contracts.ts` `SecondaryRig`.
**Not to be confused with:** the body model, which takes only some facts from it; the rig profile, which maps the skeleton.
**Avoid:** "physics engine", "physics model".

### Avatar model

A character card's reference to one display model, with the card's own configuration for it, such as which Live2D expressions and motions the card enables. A card holds a list of avatar models and names a default. The selected avatar model is runtime state; the card is its only durable owner.

**Code:** `packages/stage-ui/src/types/avatar-model.ts` `CharacterAvatarModelReference`; `packages/stage-ui/src/services/avatar-model.ts` `createAvatarModelReference`; `packages/stage-ui/src/stores/modules/airi-card.ts` `useAiriCardStore` (`selectAvatarModel`).
**Not to be confused with:** a display model (`packages/stage-ui/src/stores/display-models.ts` `DisplayModel`), which is the imported or built-in model file that several cards can reference; and the per-model display settings, which belong to the display model and not to a card.
**Avoid:** "character model", "skin".

### Background task

One run of a background recipe. It runs in a new chat session of its own, with an empty history and the task text as its message. It never speaks, and it cannot start, propose, or judge recipes. The session keeps the task's status (`running`, `done`, `failed`, or `interrupted`), and every window reads the task list from the session metas. When it settles with a result, the parent conversation receives a notice.

**Code:** `packages/stage-ui/src/stores/chat.ts` `useChatStore` (`startRecipe`, `backgroundTasks`, `stopBackgroundTask`); `packages/stage-ui/src/types/chat-session.ts` `ChatSessionTask`, `ChatSessionTaskStatus`; `packages/core-agent/src/runtime/recipe.ts` `isBackgroundRecipe`.
**Not to be confused with:** an idle errand, which is her own unasked body behavior; and a notebook task (`packages/stage-ui/src/stores/character/notebook.ts` `useCharacterNotebookStore`), which is a reminder with a due time.
**Avoid:** "job", "agent run", "automation" (no trigger starts a task on its own).

### Beat clock

Natural's estimate of the beat of the music she hears, from the beats of the [beat sync](#beat-sync) detector. Its beat length is the median of the last 8 detected intervals, each folded by halving or doubling into 60 to 180 BPM. Its phase follows the beats' arrival on Natural's active time and moves by 0.3 of each hit's error. It locks after 4 beats that land within 0.2 beat of its prediction, anchors afresh after 4 misses in a row, and unlocks after 1.8 s without a beat or while Natural is suspended. It decides nothing: only a [groove](#groove) that the character mind already drew reads it.

**Code:** `packages/motion-driver-natural/src/beat-clock.ts` `advanceBeatClock`, `beatAt`, `BeatClockState`; `packages/motion-driver-natural/src/natural-motion.ts` `NaturalMotion` `beat`.
**Not to be confused with:** beat sync's controller, which springs the Live2D head on each beat under Universal and MAGIC; and the music detector (`advanceMusic`), which decides only whether music plays.

### Beat sync

A Live2D head dance to music. An audio detector reports beats, and a controller springs the head angles (`ParamAngleX`, `ParamAngleY`, `ParamAngleZ`) toward per-beat targets in one of four styles (`punchy-v`, `balanced-v`, `swing-lr`, `sway-sine`), and it releases the head after the beats stop. The user starts and stops it from the beat sync settings page; nothing starts it on its own. Both of its plugins write only under the Universal and MAGIC drivers: `pre` springs the head, and `layer` adds the beat offset on top of a manual pose, for example under MAGIC. Under Natural they write nothing; `pre` only advances the springs. Its detector is the one music detector: under Natural its beats tell the character mind when music starts and stops (see [Groove](#groove)), and the mind store also hands each beat to Natural's [beat clock](#beat-clock).

**Code:** `packages/stage-shared/src/beat-sync/detector.ts` `createBeatSyncDetector`, `listenBeatSyncBeatSignal`; `packages/stage-ui-live2d/src/composables/live2d/beat-sync.ts` `createBeatSyncController`, `BeatSyncStyleName`; `packages/stage-ui-live2d/src/composables/live2d/motion-manager.ts` `useMotionUpdatePluginsBeatSync`, `beatSyncMode`; stored parameters `packages/stage-ui/src/stores/settings/beat-sync.ts` `useSettingsBeatSync`.
**Not to be confused with:** the [groove](#groove), Natural's `sway` idle activity, which the character mind draws while it hears music; and the sway emotion gesture.
**Avoid:** "dance mode", "music sync" ("dance" also names an MMD clip kind).

### Body director

The pure function that decides what an MMD character's body does next: stance (stand, sit, sleep), locomotion goals such as chasing the cursor, visiting, wandering and walking home, and which clip action plays. It takes the mind's attend and away answers, Natural's idle and wander realisations, model or user requests, and the stage world including performance mode. It returns a `BodyIntent` plus memory for the next frame; it is the only part that decides what she does with her whole body.

**Code:** `packages/motion-driver-humanoid/src/director/index.ts` `decideBody`, `BodyDirectorInput`, `BodyDirectorMemory`; the MMD host wraps it in `packages/stage-ui-mmd/src/composables/mmd/stance.ts` `MMDStanceDirector`, which `packages/stage-ui-mmd/src/composables/mmd/stage-performer.ts` `MMDStagePerformer` `direct` steps for the MMD scene and the headless runner.
**Not to be confused with:** the performer, which turns the director's intent into bone channels and decides nothing; and the [stage director](#stage-director), which routes ACT cues.
**Avoid:** "body brain", "stance machine".

### Body model

What the character knows of her own body, built once at load from the mesh and its skin weights: [hard volumes](#hard-volume), [garments](#garment), measured limb radii, and each arm's [rest clearance](#rest-clearance). It is renderer-neutral. An adapter fills a `BodyMeshSource`. It covers her from the hips to the shoulders and her thighs; the head and the neck are not in it yet. No rigid body's shape enters it; of the author's physics rig it takes which bones are simulated, the joints, the collision groups and masks, and each simulated body's centre.

**Code:** `packages/motion-driver-humanoid/src/body-model/index.ts` `buildBodyModel`, `BodyMeshSource`, `BodyModel`; the MMD adapter is `packages/stage-ui-mmd/src/composables/mmd/body/body-model.ts` `readMMDBodyModel`.
**Not to be confused with:** the rig profile, which maps the skeleton and holds no surface; the author's rigid bodies, which drive the cloth simulation and still stand for her head and neck; and the avatar model, which is the asset.
**Avoid:** "collision mesh", "proxy bodies".

### Change clip

The video a pull request carries so a maintainer can see at a glance what a motion change did. For MMD body motion it is `lab:motion3d clip --compare` of the change's base and tip runs, side by side with each side named; for Natural or Live2D motion it is a short recording of the motion. It shows that the change did what it meant to do, never that the motion looks natural.

**Code:** `packages/qa-tools/src/evidence/pr-evidence.ts` `changeNeeds` (the `clip` need); `packages/lab-tools/src/t2-3d/cli/clip.ts` `clipMotion3d` (`--compare`).
**Not to be confused with:** a [fix review](#fix-review), which hides which side is which, plays the model's real look on the motion review site, and asks the owner whether a fault is gone; and a [clip](#clip), an imported MMD animation.
**Avoid:** "review clip", "before and after video".

### Channel

One part of her output with a single owner: gaze, head and posture, face and expression slots, body (stance, clips, locomotion), and voice. Under Natural on Live2D and MMD, the gaze channel's owner is Natural's gaze layer, whose [gaze arbiter](#gaze-arbiter) decides every glance. On VRM, `VRMModel.vue` sets the look-at target, as [Body ownership](body-ownership.md#library-performer) states.

**Code:** `packages/character-mind/src/types.ts` `MindIntent`; `packages/character-mind/src/capabilities.ts` `PerformerCapabilities`.
**Not to be confused with:** a Live2D parameter or an MMD bone, several of which make up one channel.

### Character-behavior settings

One user-wide synced settings document for idle activities, touch reactions, cursor and chat attention, emotion behavior, and speaking rules. Settings > Behavior edits it. The mind receives the idle, touch, and chat permissions as fast state; renderer realisation and sensor consent keep their own settings documents.

**Code:** `packages/stage-ui/src/features/character-behavior/settings.ts` `useCharacterBehaviorSettings`; `packages/stage-pages/src/pages/settings/behavior/index.vue`; the [behavior settings ADR](../adr/2026-11-22-character-behavior-settings.md).
**Not to be confused with:** a card's performance or character profile, or the conversation register, which keeps its own user settings document.
**Avoid:** "Natural settings" for these shared decision rules.

### Character context

The short `system:character` text rendered from the character state's reading. It is empty at rest; otherwise it holds at most two lines: a `Feeling:` line with mood words and reasons when her mood is off rest or a reason renders, and a `You two:` line that names the relationship stage. The runtime attaches it to the last user turn as runtime context, not to the system prompt.

**Code:** `packages/stage-shared/src/character-state/render.ts` `renderCharacterContext`, `characterRenderKey`; attached by `stageContexts` of `packages/stage-ui/src/stores/chat.ts` `useChatStore`.
**Not to be confused with:** the character state itself, which is the stored record; the situation block, which rides beside it on the same turn; and the character card's system prompt.
**Avoid:** "mood prompt", "character prompt".

### Character mind

The module that turns [stimuli](#stimulus) into [intents](#intent). Its core is the pure function `step` over the plain, serializable `MindState`. The thin class `CharacterMind` owns the clock, the random source, and the state, calls the core in-process, and persists nothing itself. Its slow state (`MindState.slow`) is her pacing memory, which the host loads from the active card's [character state](#character-state) and saves back; everything else in `MindState` is fast state. `reset(slow)` starts the mind over from a loaded slow state, keeping its clock and random stream. The app constructs one mind per window, in `useCharacterMindStore`, which resets it at each promotion and card switch; it outlives stage remounts, and only the leader's mind connects to the situation store's voice port, so only the leader's mind decides lines. A mounted stage hands that mind to its conductor and lends its body to the store's `MindHost`, which routes the mind's stage intents, seeds the stage, and arms the idle wake; the headless MMD runner hosts its mind with the same class. Today it owns the emotion half of the expression decision: for an emotion, a named expression, or a clear, it decides the reaction episode, its strength, and its hold. Under Natural it also answers a touch once: the body reaction, the mood dose, the moment, and a possible spoken line come from one `step` call (see [Touch reaction](#touch-reaction)). Under every driver it answers a [return](#return) and the desktop events of the performance state (see [Desktop reaction](#desktop-reaction)); it keeps the open away span and the screen-change refractory as fast state. Under every driver its [voice policy](#voice-policy) decides every reach-out and spoken touch line on voice ticks from the situation store. Its [idle policy](#idle-policy) decides her idle acts, sleep, and errands from the idle view the newest attached stage reports, and draws her [groove](#groove) only while the leader's mind hears music.

**Code:** `packages/character-mind/src/mind.ts` `CharacterMind`; `packages/character-mind/src/step.ts` `step`, `initialMindState`; `packages/character-mind/src/types.ts` `MindState`, `MindSlowState`; `packages/character-mind/src/touch.ts` `answerTouch`, `answerVoiceOutcome`; `packages/character-mind/src/presence.ts` `answerPresence`, `answerScreenChange`; `packages/character-mind/src/voice.ts` `answerVoiceTick`, `answerVoiceOutcome`; `packages/character-mind/src/idle.ts` `answerIdle`, `advanceIdle`; `packages/character-mind/src/music.ts` `answerMusic`; `packages/stage-ui/src/stores/character-mind.ts` `useCharacterMindStore`.
**Not to be confused with:** the decider, which stays as the asset picker and chooses the entries that show what the mind decided; the conductor, which sends stimuli to the mind and dispatches for one stage; and the chat orchestrator.
**Avoid:** "brain", "AI", "scheduler" for the whole module.

### Character state

The character's slow inner state for one character card, stored per card and hidden from the user except in devtools. The stored record holds three layers on their own clocks: mood (hours), temperament (days, a slow average of mood that becomes the mood baseline), and relationship (closeness, trust, familiarity, moved by discrete events). The record also holds her pacing memory (`pacing`): the [character mind](#character-mind)'s slow state, which its host writes back. A `CharacterReading` derived from the record feeds the prompt, the face baseline, the idle drive, and the reach-out urge.

**Code:** `packages/stage-shared/src/character-state/types.ts` `CharacterStateRecordV1`, `CharacterReading`, `CharacterPacingMemorySchema`; `packages/stage-shared/src/character-state/reducer.ts` `advance`, `applyEvent`; `packages/stage-shared/src/character-state/reading.ts` `readCharacter`; store `packages/stage-ui/src/stores/character-state.ts` `useCharacterStateStore`.
**Not to be confused with:** the Natural mood (see Mood), the fast afterglow that the layered-state ADR calls the moment layer, and the performance state (`packages/stage-shared/src/performance-state/index.ts`), which is the stage's current mode such as idle, listening, or talking.
**Avoid:** "affect state", "emotion state", "personality state".

### Classic

The MMD motion driver without Natural. Clips, the classic gaze controller, the classic emote, and the classic blink move her, and the body performer's stages do nothing. The body director does not run. Emotion mappings play directly through `playAction`; the global idle uses `setIdleMotion`. Stance slots, curated clip actions, body tools, and debug clips require Natural.

**Code:** `packages/stage-ui-mmd/src/stores/mmd.ts` `MMDMotionDriver` (value `'classic'`); `packages/stage-ui-mmd/src/composables/mmd/gaze.ts` `createGazeController`; `packages/stage-ui-mmd/src/composables/mmd/expression.ts` `useMMDEmote`; `packages/stage-ui-mmd/src/composables/mmd/blink.ts` `useMMDBlink`.
**Not to be confused with:** the classic window, which is the `window` stage host; and Universal, the Live2D driver that plays the model's own motions.
**Avoid:** "legacy driver", "vanilla".

### Clip

An imported VMD animation for an MMD model, classified once at import by the bones it animates into a kind (`gesture`, `action`, `dance`, `stance`, or `unusable`) and a layer (`upper`, `full`, or `none`). A gesture plays over idle, sitting, and walking; an action or dance pre-empts locomotion through the body director. A "clip action" is a clip played on request from an ACT cue, the expression tool, or debug.

**Code:** `packages/motion-driver-humanoid/src/clip-meta/index.ts` `deriveClipMeta`, `ClipKind`, `ClipLayer`; `packages/motion-driver-humanoid/src/clip-mask/index.ts` `buildClipBoneMask`; `packages/stage-ui-mmd/src/composables/mmd/action-port.ts` `MMDActionPort`, `MMDActionClip`.
**Not to be confused with:** speech clips (`packages/core-agent/src/voice/output/response.ts` `SpeechClip`), which are spans of synthesized audio, and the timeline an idle activity plays inside Natural.
**Avoid:** "motion" for an imported clip ("motion" also names Live2D motion groups), "animation file".

### Clip layer

How an MMD clip plays over the base clip. The base clip is the looping stance or idle clip that the body director chooses; `setBaseMotion` sets it and cross-fades over `BASE_CROSSFADE` (0.6 s). A clip action plays as a layer through `playLayer`: an `upper` layer takes only the bones its upper partition keys, so breath, sway, planted feet, and the walk continue, while a `full` layer and a dance take every bone the clip keys. Layers fade on a smoothstep with the times in `LAYER_FADE_SECONDS`, and a caller's `crossfade` replaces the fade-in.

**Code:** `packages/stage-ui-mmd/src/composables/mmd/animation-manager.ts` `createMMDAnimationManager` (`setBaseMotion`, `playLayer`), `PlayLayerOptions`, `BASE_CROSSFADE`; `packages/stage-ui-mmd/src/composables/mmd/layer-fade.ts` `LAYER_FADE_SECONDS`, `stepLayerFade`; `packages/motion-driver-humanoid/src/clip-meta/index.ts` `ClipLayer`; `packages/motion-driver-humanoid/src/director/index.ts` `BodyActionLayer`.
**Not to be confused with:** the morph layers of the MMD morph runtime (`packages/stage-ui-mmd/src/composables/mmd/morph-runtime/combine.ts` `MorphLayer`), and Natural's posture layers.
**Avoid:** "track" or "channel" for a layer.

### Collision query

Which of a rig's body colliders an arm pose enters, and how deep. It poses the colliders with the trunk and, while the gait carries the feet, with the legs, and measures the arm's sampled capsules against them. It moves nothing. Three callers ask it: the [body model](#body-model)'s rest solve, which measures the volumes as given; the fit, which shrinks each collider the rest hang enters (`fitBody`); and the corrector (`BodyCollision`), which pushes an arm out of what it reports and always starts from a fitted body.

**Code:** `packages/motion-driver-humanoid/src/performance/colliders.ts` `BodyColliders`; `packages/motion-driver-humanoid/src/performance/collision.ts` `fitBody`, `BodyCollision`.
**Not to be confused with:** the corrector, which holds each tick's correction and the guard; and the MMD arm gate (`MMDArms`), which measures the rendered pose against the host's own copies of the bodies.
**Avoid:** "collision" for the query alone.

### Combo

A user-defined expression that applies several catalog expressions together, each at its own strength, under one label and id prefixed `combo:`. It can carry emotion mappings and can be exposed to the model like any other expression.

**Code:** `packages/stage-shared/src/expression-performance/catalog.ts` `ComboDocumentSchema`, `ComboDocument`; `packages/stage-shared/src/expression-performance/combos.ts` `expandEntry`, `validateComboDocument`.
**Not to be confused with:** a reaction episode, which is one emotion at one intensity decided at run time.
**Avoid:** "preset", "expression group".

### Conductor

The stage-side class that turns stage events (ACT cues, expression tool calls, speech timing, touch, devtools pulses) into stimuli for the character mind and affect signals for the decider, under the active character profile. An emotion, a named expression, and a clear go to the mind first, and the decider then receives what the mind decided. The conductor dispatches both results: the mind's reaction episodes and holds to Natural, the decider's slot commands to the expression performer, while the stage's [scene handle](#scene-handle) plays upstream motion groups. Every mind intent it performs goes through `perform`, one exhaustive switch on the intent kind that first checks `permits` against the [stage](#stage)'s declaration; a miss emits `not-declared-by-stage` through `onRefusal`, except a settle or refractory, which the host seeds again when the channel returns. The emotion, expression, and clear stimuli perform their face intents themselves, because the decider needs the stimulus. It takes the mind as its `mind` option. Its `voice` option is the voice port (`VoicePort`, with `observeTouch`, `observeReturn`, `speak`, `cancel`, `drop`, `publishVoice`, and `connect`). The conductor does not connect to the port: `useCharacterMindStore` does, and its `MindHost` sends the cues of every line to the newest attached stage, whose conductor performs them through `perform`. Every `speak` intent goes to the voice port's `speak`, whose outcome it returns to the mind with the intent's `turnId`; a `cancel` or `drop` of a widget line goes to the port's `cancel` or `drop`; and every step that changes the voice state or its next widget deadline goes to `publishVoice`. Under Natural it also answers a touch (`touch`): it asks the voice port's `observeTouch` what the mind may see of the touch, sends the mind one `touch` stimulus, and dispatches the intents to the stage (`reactToTouch`, `addMood`), to its `markMoment` option, and to the voice port. Under every driver it sends the performance resolver's events of one call to the mind as one step (`desktop`); it performs the posture intents only under Natural, through `wake` and `react` on the stage's Natural orders (`natural()`), hands the `welcome-back` moment to `markMoment`, and hands the `observe-wake` and `observe-return` voice intents to the voice port's `observeReturn`. Under Natural it hands each idle intent to the stage as an order (`perform`) and the stage's idle reports to the mind (`idleReport`); under another driver the mind hears the dormant idle view. A requested play (`idlePlay`) goes to the mind as an `idle-play` stimulus. It also sends the face baseline and the idle drive to the stage. Its `StageDecider` holds the decider state, the timing events, and affect recording, and `useStageTools` registers the model-facing expression, body, and action tools; the conductor keeps the stimulus routing and `perform`.

**Code:** `packages/stage-ui/src/composables/performance/use-stage-performance-conductor.ts` `StagePerformanceConductor`, `useStagePerformanceConductor`; `packages/stage-ui/src/composables/performance/stage-decider.ts` `StageDecider`; `packages/stage-ui/src/composables/performance/stage-tools.ts` `useStageTools`, `createExpressionToolPort`; `packages/stage-ui/src/composables/performance/mind-voice.ts` `VoicePort`, `MindVoice`; `packages/stage-ui/src/stores/character-mind.ts` `useCharacterMindStore`.
**Not to be confused with:** the character mind, which decides the emotion and the response to a touch; the decider, which is pure and only picks entries; the [stage director](#stage-director), which routes the parts of an ACT cue; and the body director, which owns the MMD body.
**Avoid:** "performance manager", "orchestrator" (the chat orchestrator is a different module).

### Conversation register

The user owns the register in `settings/conversation`, outside character-behavior settings because it renders the prompt rather than controlling mind policy. A per-conversation value for scenes remains a follow-up in the [behavior settings ADR](../adr/2026-11-22-character-behavior-settings.md).

Whether she talks or texts with the user: `talking`, the spoken default, or `texting` with a flavor (`plain` or `discord`). The register renders a character-prompt section from fixed locale keys, which is the `register` prompt segment, and the texting register allows a closed set of ASCII faces that speech never reads.

**Code:** `packages/stage-shared/src/conversation-register/index.ts` `CONVERSATION_REGISTERS`, `ConversationRegister`, `renderRegisterSection`, `ASCII_FACES`; setting `packages/stage-ui/src/features/conversation/settings.ts` `useConversationSettings`.
**Not to be confused with:** the reply shape of the stage contract, which applies in both registers.
**Avoid:** "chat mode", "tone".

### Cursor attention

Her response to the mouse cursor near her face. The [character mind](#character-mind) decides each episode: whether she engages, the interest span, the notice dwell, and the cooldown, drawn on its own seeded stream when Natural reports that a notice is possible. Natural tracks the cursor and plays the episode: interest rises until it crosses `noticeLevel`, she notices the cursor, orients her gaze to it, and later releases or dismisses it. Permission drops to dismiss while the setting is off or her attention is `aside` or `screen`.

**Code:** the decision `packages/character-mind/src/attention.ts` `answerCursor`; the episode draw `packages/motion-driver-natural/src/cursor-notice.ts` `drawCursorEpisode`, `interestSpan`, and the contract `CursorReport`, `CursorOrder`; the performer `packages/motion-driver-natural/src/cursor-attention.ts` `NaturalCursorAttention`, `noticeLevel`; shared setting `packages/stage-ui/src/features/character-behavior/settings.ts` `useCharacterBehaviorSettings` (`cursorAttention`) for Live2D and MMD.
**Not to be confused with:** the body director's cursor chase on MMD (see Locomotion), which walks her toward the cursor only inside the [attend window](#attend-window) that the mind's `attend` intent opens, whether or not she noticed the cursor; Universal's eye tracking, which follows the mouse without episodes; and the screen-cursor host capability, which says whether a cursor reading can be trusted.
**Avoid:** "mouse tracking", "cursor follow".

### Decider

A pure, checkpointable state machine that picks the expression entries that show what the character mind decided. It turns affect signals into a `PerformanceDecision`: expression `slots` for the expression performer. A decision carries no episode, no hold, and no mood dose, and a touch is not a signal. Its input is the decided reaction episode (a `reaction` signal), never a raw emotion. Two kinds exist: the picker draws one expression per signal from weighted tickets with recency, and the planner extends the picker with planned holds and moments across a turn. The user's expression performance setting chooses the kind. Each stage runs its decider through a `StageDecider`, which owns the decider state, applies the card profile, derives timing events from playback, arms the decider's deadlines, and records affect traces; it needs no character mind.

**Code:** `packages/stage-shared/src/expression-performance/types.ts` `Decider`, `DeciderContext`; `packages/stage-shared/src/expression-performance/deciders.ts` `createDecider`; `packages/stage-shared/src/expression-performance/picker.ts` `createPickerDecider`; `packages/stage-shared/src/expression-performance/planner.ts` `createPlannerDecider`; `packages/stage-ui/src/composables/performance/stage-decider.ts` `StageDecider`.
**Not to be confused with:** the character mind, which decides the emotion, its strength, and its hold; the body director, which decides body behavior, not expressions; and the turn planner (`packages/motion-driver-humanoid/src/look-at/turn-planner.ts` `createTurnPlanner`), which plans head and body turns.
**Avoid:** "expression AI", "selector".

### Desktop Host

The part of the desktop app's main process that approves and dispatches the character's terminal commands and Computer Use actions for a chat. The bundled Terminal and the Computer Use MCP service prepare and execute them; main binds each action to the request and the tool call that asked for it. When an action needs the owner's decision, it sends an approval card to the chat windows and to the app's main window, takes the decision only over IPC from one of those windows, and consumes the approval once, before execution. An action that the lane's [approval mode](#approval-mode) allows gets no card. Cancelling a turn invalidates its waiting approvals. Each kind of action has its own [lane](#lane), and each lane of a chat session has its own mode.

**Code:** `apps/stage-tamagotchi/src/main/services/airi/computer-use/action-manager.ts` `PendingActionManager`; `apps/stage-tamagotchi/src/main/services/airi/computer-use/chat-surfaces.ts` `ChatSurfaces`; `apps/stage-tamagotchi/src/shared/eventa/terminal-approval.ts` `TerminalApprovalView`; `apps/stage-tamagotchi/src/renderer/libs/host-approvals.ts` `HostApprovals`; `apps/stage-tamagotchi/src/renderer/components/host-approval-cards.vue`.
**Not to be confused with:** a [host capability](#host-capability), which is what the platform and the desktop session can report for a presence signal; and the [stage host](#stage-host), the window or desktop stage that draws the character.
**Avoid:** "Host" alone where a host capability or the stage host could be meant; "terminal approval" for the whole path, because `TerminalApprovalView` also carries the Computer Use confirmation.

### Desktop reaction

A brief Natural response to a desktop event. The performance resolver reports the event (`presence` with a `wake`, or `screen-change`), and the character mind decides the reaction as a posture `desktop-reaction` intent, which Natural performs. `wake` fires when the desktop unlocks or resumes: a camera glance and nudge that also rouses her from idle sleep. `screen-change` fires when the screen content changes sharply: a glance at the screen, at most once every 10 s, and not in a call that also holds a wake.

**Code:** `packages/stage-shared/src/performance-state/index.ts` `PerformanceEvent`, `resolvePerformanceState`; decided by `packages/character-mind/src/presence.ts` `answerPresence`, `answerScreenChange`; performed by `packages/motion-driver-natural/src/natural-motion.ts` `NaturalMotion` (`react`) and `packages/motion-driver-natural/src/pending-actions.ts` `startPending`.
**Not to be confused with:** a reaction episode from the character mind; a touch reaction; and the `welcome-back` moment expression or ritual reach-out that the same return can start.
**Avoid:** "wake event" for both kinds, "screen reaction".

### Drive

The input that shapes Natural's idle behavior, set by the host from the slower character state and the desktop: slow mood energy, valence, and tension relative to her resting disposition, sleepiness by local hour, solitude since the last exchange, a pace multiplier, and optionally whether the host performs a whole body, which whole-body kinds are unreachable, and which idle errands it can realize. The first six fields are required; music is not one of them, because the character mind hears it as a [stimulus](#stimulus). Without a drive the idle activity layer is inert.

**Code:** `packages/motion-driver-natural/src/idle-activities.ts` `NaturalIdleDrive`, `packages/motion-driver-natural/src/idle-schedule.ts` `idleActivityWeights`; producer `packages/stage-shared/src/character-state/idle.ts` `idleDriveOf`, which returns the five-field `IdleDrive` (`packages/stage-shared/src/character-state/types.ts`).
**Not to be confused with:** the motion driver (Natural, Universal, MAGIC, or classic), which is the setting that chooses the motion system.
**Avoid:** "idle state", "idle mood".

### Emotion hold

The emotion her face and posture keep showing after a reaction episode, at a strength, either until her speech ends or for its own seconds. The character mind decides it with the episode, as the `hold` of an `emotion` or `entry` intent, and a clear or a neutral emotion releases it. The conductor hands it to the stage's hold performer, which keeps the latest hold, lets a manual expression toggle win while one is set, and resumes the hold when the toggle clears. Natural's hold layer shows it as face offsets and posture modulation.

**Code:** `packages/stage-shared/src/expression-performance/types.ts` `HoldCommand`; `packages/character-mind/src/types.ts` `MindIntent` (`hold` on `emotion`, `entry`, and `release`); `packages/stage-shared/src/expression-performance/hold.ts` `EmotionHoldPerformer`, `EmotionHold`; `packages/motion-driver-natural/src/hold.ts` `NaturalHoldLayer`.
**Not to be confused with:** a [held arm form](#held-arm-form), which keeps an arm in place; a slot lease, which keeps a picked expression entry on its slot; and the other holds listed under [Conflicting usages](#conflicting-usages).
**Avoid:** "the mind's hold" or "the hold" without naming it the emotion hold.

### Emotion impulse and emotion gesture

Natural's motion answer to a reaction episode or a poke. An impulse is additive and decays: a head pulse, a body lean, face hints, and an optional glance, none of which reset posture. An emotion gesture is a short head and body clip for some emotions (laugh, recoil, shake, drop, sway, tilt-in, look-away, nod-off) that ducks continuous posture motion while it plays. The character mind decides which clip an episode plays and keeps its cooldown per kind; Natural draws the clip's side and shape.

**Code:** `packages/motion-driver-natural/src/impulses.ts` `NaturalImpulses`, `HeadPulse`, `FaceHints`; `packages/motion-driver-natural/src/gestures.ts` `NaturalGestures`; `packages/motion-driver-natural/src/emotions.ts` `GestureKind`; routed by `packages/motion-driver-natural/src/pending-actions.ts` `startPending`.
**Not to be confused with:** cue gestures that an ACT cue's gesture field requests, which outrank an emotion gesture on the head; and an MMD clip of kind `gesture`.
**Avoid:** "emotion animation", "reaction gesture".

### Energy

On the character state, `energy` is one of the three mood axes (valence, energy, tension), from -1 (drained) to 1 (buzzing), bucketed for the prompt as drained, tired, steady, lively, or buzzing. Natural's idle drive carries the same axis relative to her resting disposition. Natural's `NaturalPerformanceEnergy` is a different thing: the cross-faded amplitude, shift-rate, and camera-fixation scales that posture and gaze read for the current performance mode and the user's energy setting.

**Code:** `packages/stage-shared/src/character-state/types.ts` `MoodAxes`, `EnergyBucket`; `packages/motion-driver-natural/src/energy.ts` `NaturalPerformanceEnergy`.
**Not to be confused with:** gesture gain and tempo in `packages/motion-driver-humanoid/src/performance/gesture-forms.ts` (`gestureGain`, `gestureTempo`), which take an energy argument from the performer's input.
**Avoid:** "arousal" for the character-state axis (Natural's mood uses `arousal`; see Mood).

### Expression documents

A display model's two stored expression records, its curated catalog and its [rest set](#rest-set), kept as one record. One rule keeps the pair consistent: removing catalog entries, or the library assets of stage items, removes them from every combo, drops a combo left with no members, and drops them from the rest set, for the loaded model and for every stored model alike. The stage window writes them; the only other writer removes a deleted display model's documents. Settings code only reads them and hears every change, from its own window or another.

**Code:** `packages/stage-shared/src/expression-documents/index.ts` `ExpressionDocumentStore`, `ExpressionDocumentReader`, `useExpressionDocuments`, `useExpressionDocumentReader`; `packages/stage-shared/src/expression-documents/transforms.ts` `ExpressionDocuments`, `withoutEntries`, `withoutItemAssets`, `restOfExisting`; `packages/stage-shared/src/expression-documents/storage.ts` `ExpressionDocumentStorage`.
**Not to be confused with:** the expression catalog a loaded model shows, which its expression store derives from the rig and the curated catalog; and the [item library](#item-library), which holds the asset files.
**Avoid:** "catalog" for the pair.

### Expression performance

The system that decides and plays expressions in response to affect: the expression catalog (per-model expressions, custom expressions, and combos with emotion mappings), the reaction rules that the character mind runs to decide the emotion, its strength, and its hold, the deciders that pick the entries, the scheduler of slot commands and holds, character profiles that scale intensity, and affect traces for replay. An affect trace is version 3: it records the deciders' signals, which carry the decided episodes and the intent ids that seed their picks, so a replay needs no mind. Its pure rules live in `stage-shared`; the conductor runs the mind and the deciders, and each renderer's expression store executes its slot commands.

**Code:** `packages/stage-shared/src/expression-performance/index.ts` (module barrel); `packages/stage-shared/src/expression-performance/settings.ts` `ExpressionPerformanceSettingsSchema`; `packages/stage-shared/src/expression-performance/catalog.ts` `ExpressionKindSchema`.
**Not to be confused with:** the performance state (the stage's current mode) and the whole-body performer for MMD.
**Avoid:** "emotion system", "expression engine".

### Finding

A [mark](#mark) joined with what an agent needs to act on it: the generators that can move the marked body part, the open issue for the same scenario, rig and body part, and what the recording's trace reads within a second of the mark, beside the same reading of the [reference recording](#reference-recording). The list of generators names candidates and does not say which one moved the part. A scene's findings are the marks of its latest session, in the session's order; a mark that was taken back is no finding. A finding is printed and never stored. Each one joins the open issue whose body carries its key or opens a new issue, so a [worst-first](#worst-first) list is a set of issues.

**Code:** `packages/lab-tools/src/t2-3d/review/findings.ts` `sceneFindings`, `issueKey`; `packages/lab-tools/src/t2-3d/review/part-reading.ts` `readPart`; `packages/lab-tools/src/t2-3d/review/body-part-generators.ts` `GENERATORS`; `packages/lab-tools/src/t2-3d/cli/review-findings.ts` `reviewFindingsMotion3d`.
**Not to be confused with:** a code review finding; and a failing [motion score](#motion-score), which this glossary also calls a finding in the plain sense.


### Fix review

One sitting in which the owner says whether a fix removed the fault it answers. The motion review site plays the recordings before and after the fix side by side, of the same scenario and seed on the same rig, and states the fault in the owner's own earlier words: the [marks](#mark) on the body part of the fix's issue, or a description quoted when the fix review was made. A hash of the recordings decides which recording is on the left, so the owner cannot foresee it, and the sides have no name while the owner answers. The owner answers two questions: is the fault gone (yes, partly or no, with the side on which it is gone), and did anything get worse (no, or yes with a mark on the side where the part looks worse). The site names the sides once the answer is saved.

"Yes" on the recording after the fix closes the fix's issue. "Partly", "no", and a fault seen gone on the recording before the fix leave it open. A mark that is worse on the recording after the fix is a new entry of the [worst-first](#worst-first) list. An answer can be taken back; an answer given after that is no longer blind, and the store says so.

**Code:** `packages/lab-tools/src/t2-3d/review/store.ts` `FixReviewSchema`, `AnswerSchema`, `storedFixReview`; `packages/lab-tools/src/t2-3d/cli/review-fix.ts` `reviewFixMotion3d`, `reviewAnswersMotion3d`; `apps/motion-review/src/page/fix-review-panel.vue` takes the answer.
**Not to be confused with:** a [scene review](#scene-review), which looks for what is worst in one recording.

### Foot placement

Where each foot of a standing MMD body is anchored on the ground and which way it points. The anchor stays fixed in the ground frame while she shifts her weight. A turn step, a re-plant or a walk gives a foot a new one. A drag carries it with her root when she is picked up standing. Picked up from library travel, she steps each foot to its bind place, the swinging one first; picked up from the generated gait, both feet re-plant there at once. A foot that rolls keeps its placement: the ankle moves about the ball, which stays where it stands.

**Code:** `packages/motion-driver-humanoid/src/foot-contact/index.ts` `FootAnchor`, `planFootPlacement`, `planFootSteps`; `packages/stage-ui-mmd/src/composables/mmd/body/feet.ts` `MMDFootContact` (`anchors`, `standingPivots`).
**Not to be confused with:** a [stance](#stance), the body's base pose; and [support](#support), whether the foot carries weight there.
**Avoid:** "stance" for where the feet stand.

### Frame slot

One named step of a host's frame around the MMD frame pipeline, owned by the [stage assembly](#stage-assembly) or by the host. `MMD_STAGE_FRAME_ORDER` lists the slots in the order `MMDStageAssembly.frame` runs them.

**Code:** `packages/stage-ui-mmd/src/composables/mmd/stage-assembly.ts` `MMD_STAGE_FRAME_ORDER`, `MMDStageFrameSlot`, `MMDStageHostSteps`.
**Not to be confused with:** a pipeline stage (`MMDFrameStage`), which runs inside the `step` slot; a frame step of the QA glossary, which is a timed step; and an expression slot or a stance slot.

### Garment

One piece of simulated geometry of the [body model](#body-model) that hangs from the hips or the spine: a skirt, a coat, a cape, a bow. Simulated chains that hang from the same bone are one garment when a triangle of the mesh ties them, or when that bone is not the hips or a spine bone. The model keeps its bones, the canonical bone it hangs from, and its rest shape. The arm guard does not treat a garment as an obstacle; the resting arm keeps clear of it within bounds, and the simulator moves it. A free-swinging garment that still holds the resting arm within those bounds is pinched.

**Code:** `packages/motion-driver-humanoid/src/body-model/contracts.ts` `BodyGarment`.
**Not to be confused with:** a [hard volume](#hard-volume), which includes rigid clothing, and flesh on short simulated chains.

### Gate

A pure check that decides whether the character may speak unprompted now. The hard gate (`hardReason`) holds for suppressors such as do-not-disturb, a hidden stage, an away or unknown presence, stale signals, the user speaking or typing, generation in progress, or a quiet app. The urge gate integrates a hazard over elapsed time, fires when the urge crosses a drawn threshold, picks a reason, and tracks social memory: unanswered messages, damping, double texts, the ritual day, and the last own-day turn. Its memory splits by owner: the user's slice (`UserGateMemory`: the floor's last fire, the hourly cap's fires, and the ritual day) is per user, and her pacing (`CharacterPacingMemory`: last-spoke time, unanswered openings, the reply wait, the damping, the own-day mark) is per character. The reaction policy is a separate gate for spoken touch reactions. The character mind runs both the urge gate and the reaction policy as its [voice policy](#voice-policy), and the situation store ticks it. "Reach-out gate" in comments means the urge gate together with the hard gate.

**Code:** `packages/stage-shared/src/situation/gate.ts` `hardReason`, `GateHardReason`, `GateOutcome`; `packages/stage-shared/src/situation/urge-gate.ts` `evaluateUrgeGate`, `UrgeGateMemory`, `UrgeGateDecision`, `UserGateMemory`, `CharacterPacingMemory`, `restoreGateMemory`; hazard math in `packages/stage-shared/src/situation/urge.ts` `accrue`, `drawThreshold`; run by `packages/character-mind/src/voice.ts` `answerVoiceTick`; ticked by `packages/stage-ui/src/stores/situation/index.ts` `useSituationStore` every `GATE_INTERVAL_MS`.
**Not to be confused with:** `pnpm verify --gate` in dev tooling, which is unrelated; `lab:motion3d gate`, which is a [motion score](#motion-score) and gates nothing; and the reaction policy (see Reaction).
**Avoid:** "opportunity gate" (the superseded design; see Conflicting usages), "cooldown".

### Gaze arbiter

The rule in Natural's gaze layer that decides between [glances](#glance) under the Natural driver, on both renderers. Each request names its source, and the arbiter ranks it by a fixed priority: the long-pet camera glance and a poke, then the desktop wake and the wake from sleep, then a chat read and the idle voice cues, then look tools, cue gestures, and emotions, then the screen change, then a noticed cursor, then idle acts. A request starts unless the running glance ranks higher; a lower one is refused and dropped, never queued. While the pet override holds, only the long-pet camera glance starts. On MMD, walking is an input that ranks between the chat class and the model's cues: while she walks, a lower request is refused, and a higher glance holds over the walk for at most 1.5 s. It runs at frame rate on Natural's active seconds, and the [character mind](#character-mind) does not rank glances.

**Code:** `packages/motion-driver-natural/src/gaze.ts` `NaturalGazeLayer` (`glance`, `orient`, `claim`, `setTravel`, `held`), `GLANCE_PRIORITY`, `TRAVEL_PRIORITY`, `GlanceSource`.
**Not to be confused with:** cursor attention, which decides whether she notices the cursor at all; and MMD's head and eye aim, which follows the gaze target the arbiter leaves.
**Avoid:** "gaze policy" (the mind has none), "glance queue".

### Glance

A held look that another layer asks Natural's gaze layer for: a saccade to a point, held for a set time, before her own fixations resume. A poke, an emotion impulse, a desktop reaction, a chat read, a cue gesture, an idle act, the wake from sleep, and the end of a long pet each ask for one, and the [gaze arbiter](#gaze-arbiter) decides which runs. The observer reports every glance started or refused as a `glance` event with its source as `cause`.

**Code:** `packages/motion-driver-natural/src/gaze.ts` `NaturalGazeLayer` `glance`, `GlanceRequest`; `packages/motion-driver-natural/src/frame-types.ts` `NaturalGlanceEvent`.
**Not to be confused with:** the cue `glance` gesture, one source of a glance; and the autonomous fixations (free, typing, cursor pursuit), which are not glances and rank below every one.
**Avoid:** "look" for a glance (the `look_at` tool and ACT `look` are other inputs).

### Groove

The character's response to music: an episode of Natural's `sway` idle act, which the character mind's [idle policy](#idle-policy) draws only while it hears music, at the act's usual odds, cooldown, and length. The mind hears music from one detector: upstream's [beat sync](#beat-sync) detector, whose beats count as music after 8 s with no gap over 1.8 s, outside game, call, and chat apps. The leader's mind store hosts the detector while the window leads and sends each start and stop as a `music` stimulus. On MMD the performer plays the same act as a body offset. A sway that starts while Natural's [beat clock](#beat-clock) is locked binds to it for its whole length: it takes 2, 4, or 8 beats per cycle, whichever is nearest its drawn period, and its bob reaches its low point on each beat. When the beats stop it keeps its last rate. A sway that starts without a lock sways at its drawn period, as it does without music detection.

**Code:** `packages/stage-shared/src/music/index.ts` `advanceMusic`, `nextMusicDeadline`, `MUSIC_SETTLE_MS`, `MUSIC_RELEASE_MS`; `packages/stage-ui/src/composables/performance/mind-music.ts` `MindMusic`; `packages/character-mind/src/music.ts` `answerMusic`, `MindState.music`; `packages/motion-driver-natural/src/idle-schedule.ts` `IdleContext`, `idleActivityWeights`; `packages/motion-driver-natural/src/idle-activities.ts` `NaturalIdleActivities` `grooveLock`, `groovePhase`.
**Not to be confused with:** beat sync, which moves the Live2D head on each beat under Universal and MAGIC; and the sway emotion gesture.
**Avoid:** "dance" (an MMD clip kind), "music mode". The act kind keeps the name `sway`.

### Hard volume

An obstacle of the [body model](#body-model) on the hips or a spine bone, from the hips to the shoulders, or on a thigh: her body, her rigid clothing, and flesh on simulated bones. The performer's corrector keeps the arms out of the hard volumes, and the resting arm always clears them. The head and the neck have no hard volume: there the corrector clears the author's kinematic rigid bodies.

**Code:** `packages/motion-driver-humanoid/src/body-model/contracts.ts` `BodyModel.volumes`; `packages/motion-driver-humanoid/src/performance/contracts.ts` `BodyCollider`; the MMD adapter pairs each with the arm gate's copy in `packages/stage-ui-mmd/src/composables/mmd/body/rig-traits.ts` `MMDArmVolume`, and the gate takes each copy's fit by its own volume (`fitMMDArmVolumes`).
**Not to be confused with:** a touch collider, which is an authored rigid body used as a hit target; and the author's head and neck bodies, which the arms clear beside the hard volumes and which no mesh fit made.

### Held arm form

A place an arm reaches for and holds on her body or head instead of stroking from: the hand to chest, the thinking hand, the hand over the mouth, the hair touch and its sweep, and the two-hand clasp. A layer only requests one: it writes the merged plan's single `armForm` slot on every tick it wants the form, with a settle share, and the latest layer in stack order wins. The gesture arms do the rest. They solve the form's keys on the gesture layers' fork of the [reach](#reach), take the arm there, settle it toward its [settled key](#settled-key), go on to a form that follows it, let one hand of a clasp go first, and bring the arm home when the request stops. Whichever performance holds an arm keeps it: a speech unit takes only a free arm, a requested form waits for a unit's arm to come home, and a clip claiming the arm takes it from either within 90 ms.

**Code:** `packages/motion-driver-humanoid/src/performance/gesture-arms.ts` `GestureArms` (`holdForm`, `free`, `yieldOwned`, `finish`), `ArmTrack`; `packages/motion-driver-humanoid/src/performance/gesture-forms.ts` `ARM_FORMS`; `packages/motion-driver-humanoid/src/performance/contracts.ts` `BodyArmForm`; `packages/motion-driver-humanoid/src/performance/stack.ts` `MergedPerformancePlan` (`armForm`).
**Not to be confused with:** a speech gesture's form (`SpeechGestureForm`), which strokes and recovers inside a phrase; an emotion's arm posture, the additive arm offsets of the emotion layer; and an [emotion gesture](#emotion-impulse-and-emotion-gesture), which is Natural's head clip.
**Avoid:** "emotion arm form" for all of them (acts, the rest and touch reactions request them too), "arm owner" (ownership is a clip's claim on a body group).

### Hide list

The part ids of her Live2D model that a [stage item](#stage-item) replaces while it draws (`hides`). At her `beforeModelUpdate`, after SDK pose and before her core update, the item layer sets each listed part to opacity 0 every frame, which also hides that part's child parts, and it restores a part's opacity, as captured when the layer attached to her model, once no drawn item lists it. A listed id her model lacks reports the item's state as `missing-part`.

**Code:** `packages/stage-shared/src/expression-performance/catalog.ts` `ItemExpressionDocumentSchema` (`hides`); `packages/stage-ui-live2d/src/composables/live2d/items/layer.ts` `Live2DItemLayer`; the order of her frame is in [Body ownership](body-ownership.md).
**Not to be confused with:** an expression that sets a part parameter; a hide list writes part opacity, never a parameter.

### Host capability

What the running desktop host can actually report for each presence signal (for example foreground window, idle time, screen cursor, system audio), each resolved as `live`, `degraded`, or `unavailable` with a reason, from facts about the platform, the Wayland session, and runtime failures. Consumers read the resolved capabilities instead of assuming a platform; only a `live` cursor reading is trusted.

**Code:** `packages/stage-shared/src/host-capabilities/index.ts` `HostCapabilities`, `resolveHostCapabilities`, `acceptCursorReading`, `acceptOrigin`, `acceptCursorAndOrigin`; producer `apps/stage-tamagotchi/src/main/services/electron/host-capabilities.ts` `getCurrentHostCapabilities`; store `packages/stage-shared/src/stores/host-capabilities.ts` `useHostCapabilitiesStore`.
**Not to be confused with:** the stage host (window or desktop), which is where the character is drawn; plugin host capabilities (`packages/stage-ui/src/stores/plugin-host-capabilities.ts`), which describe what plugins may call; and the [Desktop Host](#desktop-host), which approves and dispatches the character's terminal and Computer Use actions.
**Avoid:** "platform support", "feature flags".

### Idle activity

Something the character does on her own while nobody asks anything of her. The character mind's [idle policy](#idle-policy) chooses the activity from her drive. Natural gives it shape from the seed in the order.

On both Live2D and whole-body hosts she can stretch, yawn, look around, check in, peer at the screen, look up, follow a fly, zone out, nod off or sway. She sways only when the mind hears music (her [groove](#groove)). On Live2D her eyes lead her head as she looks up or follows the fly.

On Live2D, check-in, peer, look-up and fly-follow are the four focus acts. Each varies its timing, emphasis and expression with the order's seed and her mood, and the same order plays the same way. In a check-in she meets the user's eyes, dips her head and comes back up, sometimes twice, and closes her eyes in a brief smile only in a mood that smiles. Peering, she leans in for a second, closer look with a raised or knitted brow and eases back before the scan ends. Looking up, her eyes and brows go first, her chin follows, a tilt develops while she holds it, and her eyes come back before her head. Following a fly, her eyes find it and rest on it for a moment, then pursue one irregular path across the screen while her head trails them; once it is gone her eyes come back before her head. She does not blink during either look. While the user works (`watching`) she plays these acts with a smaller head movement.

A whole-body host also supports a sigh, shoulder roll, stance shift, clasped hands, hair touch, heel rock, arm swing, hand inspect, side bend, neck stretch, shake out, outfit look, shoulder look, head shake, eye rub, cheek scratch, lip tap, thigh drum, nape scratch, head rub, hand rub, hand wring, thumb twiddle, clap, push stretch, wrist glance, held clasp, hands on hips, hands behind the back and contrapposto (one hip cocked). The held clasp, the contrapposto, hands on hips and hands behind the back are postures, held 20 to 120 s, that settling in, walking or the user leaving also ends. Sleep is an activity the mind enters by rule while the user is away, never drawn. The layer also plays two idle cues around a reach-out or widget line, which the character mind's posture `cue` intent requests: `about-to-speak` and `let-go`.

A card's idle habits scale the odds of each family of activities and favour up to two signature acts; her mood still sets the odds they scale.

**Code:** `packages/motion-driver-natural/src/idle-activities.ts` `NaturalIdleActivities`, `IdleActivityKind`, `IdleCueKind`, `IdleBehaviourKind`; `packages/motion-driver-natural/src/idle-schedule.ts` `IdleOrder`, `IdleReport`, `IDLE_HABIT_FAMILY`; `packages/stage-shared/src/character-state/types.ts` `IdleHabits`.
**Not to be confused with:** an idle errand, which the host realizes in full; and Live2D idle motions under the Universal driver, which are model motion groups.
**Avoid:** "idle animation" (the Universal driver's setting), "idle behavior" for activities alone (`IdleBehaviourKind` also includes the cues).

### Idle errand

A long idle behavior that the character mind's idle policy decides, that Natural starts and records, and that the host realizes in its own form: a `pastime` with one of her props (Live2D), an `idle-clip` she plays unasked (MMD, only clips the user allowed for idle), or a `wander` along the ground (MMD roam mode). The host answers whether it took the errand, and each errand is paced by its own mean gap and refractory time. A pastime's hold and a wander's stay are drawn with the errand: Natural ends a pastime at its hold, while a wander runs until she leaves where it took her, and her walk home ends it.

**Code:** `packages/motion-driver-natural/src/idle-errands.ts` `IDLE_ERRAND_KINDS`, `IdleErrandKind`, `IDLE_ERRAND_PACING`, `IDLE_ERRAND_LINGER_SECONDS`, `IdleErrandReports`; `packages/stage-ui-mmd/src/composables/mmd/stance.ts` `wanderErrandAnswer`.
**Not to be confused with:** an idle activity, which Natural plays itself.
**Avoid:** "idle task", "idle job".


### Idle policy

The part of the character mind that decides her idle episodes. It runs the idle schedule (`packages/motion-driver-natural/src/idle-schedule.ts`) on the mind's clock and its seeded random source, over the idle view Natural reports: the mode, the drive, whether she is blocked or away, and which errands the host lists. Each decision is one `idle-act` or `idle-errand` intent, and the mind decides nothing more until Natural reports that the order started or was refused. It also decides when she settles in after a long idle, as a posture `settle` intent on each edge. `nextIdleWakeAt` names its next exact deadline, at which the `MindHost` sends an `idle-wake`. Natural keeps the cues and each act's shape.

**Code:** `packages/character-mind/src/idle.ts` `answerIdle`, `advanceIdle`, `answerIdlePlay`, `idleOrderOf`, `nextIdleWakeAt`, `SETTLE_SECONDS`, `followSettleView`, `interruptSettle`; `packages/character-mind/src/types.ts` `MindIdleState`, `MindIdleIntent`.
**Not to be confused with:** Natural's idle layer, which performs the orders and draws only their shapes; and the voice policy, which decides lines.
**Avoid:** "idle scheduler" for the whole policy (the schedule is its pure rules).

### Idle settle

She settles in after a long idle. Once the newest stage's idle view has been in `idle` mode, with a drive that performs a body, for `SETTLE_SECONDS` (120 s) of active idle time, the character mind sends a posture `settle` intent with `settled` true to every attached [stage](#stage). Natural then ends a held posture and refuses new ones, the idle schedule draws from its settled pool, and the MMD body director sits her or rests her at home. A stimulus that claims her, such as a touch, an emotion, a cue gesture, a screen change, a chat, or a wake, gets her up and starts the count over; a view that does not let her settle gets her up and stops the count. A reset seeds every stage unsettled.

**Code:** `packages/character-mind/src/idle.ts` `SETTLE_SECONDS`, `followSettleView`, `interruptSettle`; `packages/character-mind/src/types.ts` `SettleIntent`, `MindIdleState` (`settle`); `packages/character-mind/src/host.ts` `MindStageSeed` (`settled`); `packages/motion-driver-natural/src/natural-motion.ts` `NaturalMotion` (`settle`).
**Not to be confused with:** a held arm form's settle share toward its [settled key](#settled-key), and music's settle delay; see [Conflicting usages](#conflicting-usages). The director's answer to it is a stance, not a stance named settle.
**Avoid:** "settle" alone where another meaning could apply.

### Insertion layer

Where a [stage item](#stage-item) draws in her Live2D draw order: `behind` draws before her first drawable, `above` right after a named drawable's current draw position, and `front` after her last drawable. Positions are read from her render orders every frame, so an `above` item follows a motion that reorders her drawables, and items at one position draw in list order. An `above` item whose drawable her model lacks draws in front and reports `missing-layer`.

**Code:** `packages/stage-shared/src/expression-performance/items.ts` `StageItemLayerSchema`; `packages/stage-ui-live2d/src/composables/live2d/items/insertion.ts` `resolveInsertionSegments`, `Live2DItemInsertionLayer`.
**Not to be confused with:** a [clip layer](#clip-layer), which is an MMD animation playing over the base clip.
**Avoid:** "z-index", "depth".

### Intent

Only declared performer channels and gesture kinds are issued; voice is always permitted.

What the character mind emits in answer to a stimulus, for one [channel](#channel). Each intent carries an `id` and a `cause`, the sequence number of the stimulus it answers. On the face channel: `emotion` (a reaction episode with its hold), `entry` (a named expression entry, with the episode and the hold that its emotion mapping gave, or none), `release` (a neutral reset or a clear), and `moment` (`poked`, `petted`, or `welcome-back`, which the performer may mark with one of the model's expressions). On the posture channel: `gesture` (an ACT or devtools cue gesture of its kind and count, sent to the scene only under Natural), `touch-reaction` (a poke at its point, or a pet `start` or `end`), `mood` (a dose for Natural's mood), `wake` (a gentle end of idle sleep, which does nothing while she is awake), `desktop-reaction` (`wake` or `screen-change`), `cue` (`about-to-speak` before a reach-out or widget line, `let-go` when she declines one; never for a touch line, and performed only under Natural), `idle-act` (an idle activity or sleep, with the seed of its shape and whether it was requested), `idle-errand` (an idle errand with its pick and hold), and `settle` (she settles in after a long idle, or gets up, on each edge; only a body director realises it). The conductor hands the idle intents to the scene only under Natural, and Natural answers each with a report. On the gaze channel: `cursor-episode` (a [cursor attention](#cursor-attention) episode for one report's `requestId`), which the conductor returns only to the scene that reported, and `chat-read` (she reads the chat after a typed send of `words` words or when it unfolds, a [glance](#glance) Natural times and holds), which the conductor sends to the scene only under Natural. On the body channel: `attend` (a target and `attendCause`: `touch`, `drag`, or `chat-send` opens the cursor [attend window](#attend-window) for `windowMs`; `chat-unfold` asks for an approach to the chat without a cursor window), and `away` (the mind's presence answer on each away edge), which the conductor sends to the scene only under Natural; classic receives neither. On the voice channel: `speak` (one line, with a `turnId` and a `VoiceLine`: a `reaction` about a touch, a `reach-out` with its topic and reason, or a `widget` line with its topic and supplement), `cancel` (stop a widget line past its caller's deadline), `drop` (give up a widget request that did not start in time), `observe-wake`, and `observe-return` (a desktop wake and a return for the situation). The conductor dispatches each: an expression intent becomes a signal for the decider and, under Natural, an episode and a hold for the scene; a touch intent goes to the scene, to the moment marker, or to the voice port.

**Code:** `packages/character-mind/src/types.ts` `MindIntent`; produced by `packages/character-mind/src/expression.ts` `answerEmotion`, `answerExpressionRequest`, `answerExpressionClear`, and `packages/character-mind/src/touch.ts` `answerTouch`, and `packages/character-mind/src/presence.ts` `answerPresence`, `answerScreenChange`, and `packages/character-mind/src/voice.ts` `answerVoiceTick`, `answerVoiceRequest`, `answerVoiceOutcome`, and `packages/character-mind/src/idle.ts` `answerIdle`, `advanceIdle`, `answerIdlePlay`, and `packages/character-mind/src/attention.ts` `answerCursor`, `answerInteraction`; `idleOrderOf` turns an idle intent into Natural's order; `VoiceLine` names the three lines; `TouchReactionIntent` names the two `touch-reaction` forms; `AttendIntent` names `attend`.
**Not to be confused with:** `BodyIntent`, the MMD director's per-frame output.

### Item library

The device-wide store of imported stage item files (images, GIFs, and Live2D zips), kept in IndexedDB and shared by every model and card on the device. Each asset has a stable id that a model's [stage item](#stage-item) names, and the library never holds a placement. It holds at most 200 assets and refuses a further import as `library-full`. Any window may write it under a Web Lock, and each write tells the other windows over a BroadcastChannel, with removed asset ids but never file bytes.

**Code:** `packages/stage-ui/src/stores/stage-item-library.ts` `useStageItemLibraryStore`; `packages/stage-ui/src/database/repos/stage-items.repo.ts` `StageItemAsset`, `stageItemsRepo`.
**Not to be confused with:** the stage items of one model, which are stored in that model's curated catalog; and the display models, which are imported character models.

### Lane

One kind of action that the [Desktop Host](#desktop-host) approves on its own: `terminal`, the commands of the bundled Terminal, or `computer_use`, the Computer Use actions. A grant names one lane. The request of a turn that a recipe card started and a recipe each list the lanes that keep the session's mode. Each lane of a chat session has its own [approval mode](#approval-mode).

**Code:** `packages/stage-shared/src/terminal-approval.ts` `HOST_LANES`, `TurboLane`; `packages/core-agent/src/runtime/recipe.ts` `RecipeHostLane`.
**Not to be confused with:** a presence signal of a [host capability](#host-capability), which the platform resolves on its own; the two [stage host](#stage-host) modes, `window` and `desktop`; and a [channel](#channel) of the character mind.
**Avoid:** "turbo lane". `TurboLane` is the code's name for the type.

### Leader and follower windows

Each Electron renderer runs synced Pinia stores. The leader window owns synced actions: it writes persistent storage and holds the situation and the gate. Follower windows replicate state from it and route actions to it. Chat actions are routed by role instead: they run in the window that holds the speech-player role, which the window that renders the stage takes, and in the leader when no window holds it. In the fork the leader renders the stage, so the leader runs chat turns. The [character mind](#character-mind) connects to the voice port only in the leader; a follower's mind is never connected and decides no line, and no follower renders a stage today. Main sets the role through the `synced-leader` query: the main window and the desktop stage window get `true`, and every other window (settings, chat, caption, devtools, widgets) gets `false`.

**Code:** `apps/stage-tamagotchi/src/main/windows/main/query.ts` `mainWindowQuery`; `apps/stage-tamagotchi/src/renderer/window-context.ts` `resolveRendererWindowContext`; `packages/stage-ui/src/libs/pinia/setup-synced.ts` `setupSynced`, `LeadershipMode`; `packages/stage-ui/src/libs/pinia/synced-context.ts` `syncedRoles`.
**Not to be confused with:** the arm "followers" of the body performer (`packages/motion-driver-humanoid/src/performance/gesture-arms.ts` `followerInverse`), which are lagging joints.
**Avoid:** "main window" as a synonym for the leader (the desktop stage window can lead), "master and slave".

### Leader tenure

The per-window module that runs the work a window does only while it leads. Its holders are the stores that lead: the character state, the situation, the character mind, the chat store, and the character orchestrator. A term is one leadership period: it starts when the window becomes the leader and ends when the window stops leading or the tenure is disposed. Each term gives every holder a new effect scope, starts the holders in the order the host lists them, and stops them in the reverse order, so a holder can rely on the holders before it for its whole term. The desktop app lists the character state before the situation, which feeds it, and the situation before the mind, which connects to its voice port.

**Code:** `packages/stage-ui/src/libs/pinia/leader-tenure.ts` `LeaderTenure`, `LeaderTenureHolder`; `apps/stage-tamagotchi/src/renderer/App.vue`.
**Not to be confused with:** the leadership token of tier 2 storage, which a term's writes carry but the tenure does not issue.
**Avoid:** "leadership listener", "election" for the tenure itself.

### Lipsync

The mouth writer during speech. On Live2D a final-stage plugin writes `ParamMouthOpenY` absolutely while she speaks, blends back to the motion value over a 200 ms release, holds 0 for a 500 ms handoff, and reports ownership every frame so Natural masks its mouth write. On MMD the `lip-sync` stage writes vowel and mouth morphs on the `lipSync` morph layer, above expressions. The VRM and MMD lip-sync nodes read the played speech through the stage's `connectSpeech` callback.

**Code:** `packages/stage-ui-live2d/src/composables/live2d/motion-manager.ts` `useMotionUpdatePluginLipSync`; `packages/stage-ui-live2d/src/composables/live2d/lipsync-handoff.ts` `lipSyncReleaseMs`, `lipSyncHandoffHoldMs`; `packages/stage-ui-mmd/src/composables/mmd/lip-sync.ts` `useMMDLipSync`.
**Not to be confused with:** Natural's silent mouth (`silentMouthOpen`), which moves the mouth only outside speech.
**Avoid:** "lip sync" and "lip-sync" in prose (the code says `lipSync`), "mouth flap".

### Local diagnostics

Information AIRI keeps on the device to help explain how the app behaved, including IO traces and performance recordings. Each recorder has its own controls, independent of consent to send usage analytics and error reports.

**Code:** `apps/stage-tamagotchi/src/main/services/airi/io-trace-recording/index.ts` `IOTraceRecordingService`; `apps/stage-tamagotchi/src/main/services/airi/perf-recording/index.ts` `PerfRecordingService`; `apps/stage-tamagotchi/src/main/services/airi/window-history/index.ts` `WindowHistoryService`; `apps/stage-tamagotchi/src/main/services/airi/window-inspection/session.ts` `InspectionSession`.

The [window diagnostics design](../adr/2026-12-28-window-diagnostics.md#two-independent-permissions) distinguishes **window history**, a record of earlier changes to AIRI windows, from **live inspection**, a read of their current state during a [session the user authorizes](../adr/2026-12-28-window-diagnostics-access.md#live-inspection). A [window marker](../adr/2026-12-28-window-diagnostic-reports.md#what-a-marker-preserves) is a timestamped snapshot of AIRI windows that the user saves when they notice a problem, even with recording off. The [live inspection protocol](window-inspection-protocol.md) defines what such a session can read.

### Locomotion

An MMD character walking across the desktop stage. The body director picks a ground goal and an urgency with a reason (`approach-chat`, `tool`, `debug`, `approach-cursor`, `return-home`, `enter-stage`, `wander`, or `visit`) in its `BodyIntent`, and the scene runs a deterministic procedural gait toward the goal that moves the root, pelvis, and feet. It needs the desktop stage host; under the window host the root never moves.

**Code:** `packages/motion-driver-humanoid/src/director/index.ts` `decideBody`, `BodyDirectorInput` (`attend.untilMs`), `RETURN_HOME_DELAY_MS`; `packages/character-mind/src/attention.ts` `ATTEND_WINDOW_MS`; `packages/motion-driver-humanoid/src/types/index.ts` `BodyIntent` (`locomotion`); `packages/motion-driver-humanoid/src/locomotion/index.ts` `createLocomotion`; `packages/stage-ui-mmd/src/composables/mmd/body/locomotion.ts` `MMDLocomotion`.
**Not to be confused with:** the `wander` idle errand, which only asks the director for a wander goal; and roam mode, the MMD setting that allows wanders and visits.
**Avoid:** "movement", "pathing", or "roaming" for locomotion as a whole.

### Long-term memory

Facts the character keeps across sessions. Each entry has an index line and a body and belongs to one character card or, without an owner, to every card; the entries live in IndexedDB, one record for each entry id. The model reads, writes, and forgets entries through memory tools, and an unprompted turn carries only the read tool. The card's index lines form the `memory` prompt segment. Any window may write, and a write invalidates the other windows over a BroadcastChannel.

**Code:** `packages/stage-ui/src/types/memory.ts` `MemoryEntry`; `packages/stage-ui/src/stores/memory.ts` `useMemoryStore`; `packages/stage-ui/src/database/repos/memory.repo.ts` `memoryRepo`; `packages/stage-ui/src/tools/memory.ts` `READ_MEMORY_TOOL_NAME`, `WRITE_MEMORY_TOOL_NAME`, `FORGET_MEMORY_TOOL_NAME`, `composeMemoryHeader`.
**Not to be confused with:** the character state, which holds mood and relationship rather than facts; and the gate's inner state (`packages/stage-ui/src/features/situation/inner-state.ts` `useSituationInnerState`), which holds urge-gate memory and conversation threads.
**Avoid:** "knowledge base", "RAG", and "memory" alone where the gate's memory could be meant.

### MAGIC

Markovian Animation Generator with Illusory Conditioning: a Live2D motion driver that fits a VAR or AR-HMM model to a bundled motion dataset and generates seeded parameter frames. The user picks a MAGIC profile, which selects the dataset. With eye tracking on, MAGIC also turns the generated pose toward the cursor.

**Code:** `packages/motion-driver-magic/src/fit.ts` `fit`, `MagicModel`; `packages/stage-ui-live2d/src/composables/live2d/live2d.ts` `Live2DMotionDriver`; `packages/stage-ui-live2d/src/composables/live2d/focus-bias.ts` `createLive2DFocusBias`.
**Not to be confused with:** Natural, which is procedural and rule-based rather than fitted to data.
**Avoid:** "Magic" in prose (write it in capitals), "AI motion".

### Mark

One thing the owner says looks wrong in a [scene review](#scene-review): a moment of the recording, a body part from a fixed list (head, neck and shoulders, trunk, hips, each arm, each hand, each leg, feet), an optional plain word (stiff, floaty, jerky, sliding, too much, too little, off-balance, clipping) and an optional note. The owner presses one key at the moment and clicks the part; the word and the note can follow. A mark belongs to a review session, which is named by the time it started, and has an order in it, because the owner marks the worst thing first. The marks of a scene's latest session are its [worst-first](#worst-first) list.

The review store only appends. A mark is known by its session and its order: a later mark with the same two revises it, and a retraction takes it back. The store lists each mark as last revised and keeps a mark that was taken back apart from the listed ones, so it can be put back.

**Code:** `packages/lab-tools/src/t2-3d/review/store.ts` `MarkSchema`, `RetractionSchema`, `storedScene`; `apps/motion-review/src/page/review-panel.vue` makes marks; `apps/motion-review/src/body-parts.ts` names the body parts.
**Not to be confused with:** a review flag of the Natural motion lab (`natural-review-flags-*.json`), which marks a moment of a Live2D idle on the running model.

### Moment expression

An expression entry that the user tagged for a moment lasting seconds (`welcome-back`, `check-in`, `held-back`, `waking`, `petted`, `poked`, `yawning`, `zoning-out`, `peering`). She shows it as an idle claim for some of those moments: with a 0.6 chance, at most once per entry every 60 s, and for the time in `MOMENT_HOLD_MS` or the length of the idle act, capped at 20 s. Only the Live2D expression store shows moments. `welcome-back`, `poked`, and `petted` come from the character mind's `moment` intent; the others come from Natural's idle reports, which name the mind's intent that started the act, the `let-go` cue, or the sleep. Each moment draws from that intent's seed, so every stage picks the same.

**Code:** `packages/stage-shared/src/expression-performance/moments.ts` `MomentSchema`, `Moment`, `MOMENT_SETTINGS`, `MOMENT_HOLD_MS`, `chooseMomentEntry`; run by `packages/stage-ui/src/composables/performance/use-idle-props.ts` `useIdleProps`.
**Not to be confused with:** a pastime, which is an idle errand gated by occasions that last minutes; and a reaction episode, which the character mind decides and the decider shows with entries picked by emotion.
**Avoid:** "reaction expression", and "moment" alone for the expression.

### Mood

Two codes use this word. The character-state mood is the slow layer: three axes (valence, energy, tension) built from contributions (model MOOD cues, touch, unanswered reach-outs, replies, returns, significant exchanges, rituals) that decay over hours toward the temperament baseline. The fast mood is an afterglow of reaction episodes and touches (valence, arousal, tension) that decays in seconds. The character mind holds it once per character and sends every dose; each Natural controller keeps a copy, seeded from the mind when it is created or becomes Natural again, that decays on its active seconds and modulates Natural's motion scales.

**Code:** `packages/stage-shared/src/character-state/types.ts` `MoodState`, `MoodAxes`, `MoodSource`; `packages/stage-shared/src/character-state/mood.ts` `pruneMood`; `packages/character-mind/src/mood.ts` `MindMoodState`, `moodEpisodeDose`; `packages/motion-driver-natural/src/mood.ts` `NaturalMood`; `packages/motion-driver-natural/src/mood-modulation.ts` `modulateByMood`.
**Not to be confused with:** temperament, the days-long average that sets the mood baseline; and the performance state's mode.
**Avoid:** "emotion" for the slow layer (an emotion is one `PerformanceEmotion` of an episode).

### Motion check

A deterministic test of a motion change that gates landing: the model tests, the headless rig runs, the identity diff that requires every scenario the change must not move to print `IDENTICAL` at its base and its tip, the headless work budget, and the arm clearance sweep. A motion check proves what the change did, not whether it looks natural.

**Code:** `packages/qa-tools/src/t2-3d/affected.ts` `decideAffected`; `packages/qa-tools/src/t2-3d/diff.ts` `diffTraces`; `packages/stage-ui-mmd/src/composables/mmd/work-budget.test.ts`; which checks a change needs is in [Testing and QA](testing.md#checks-by-change-type).
**Not to be confused with:** a [motion score](#motion-score), which measures and never gates; and [motion review](#motion-review), where a person judges naturalness.

### Motion driver

The setting that chooses which motion system moves a model. Live2D has Natural, Universal, and MAGIC; MMD has Natural and classic. The choice is stored for each display model, and the fork's default is Natural. Natural's idle activities, cursor attention, emotion motion, and touch reactions run only under the Natural driver.

**Code:** `packages/stage-ui-live2d/src/composables/live2d/live2d.ts` `Live2DMotionDriver`; `packages/stage-ui-mmd/src/stores/mmd.ts` `MMDMotionDriver`.
**Not to be confused with:** the idle drive (see Drive), which is Natural's input for idle behavior.
**Avoid:** "motion mode", "animation driver".

### Motion review

How a person judges whether her motion looks and feels natural, and how that judgment reaches the agents who tune and design motion. The owner judges on the motion review site (`apps/motion-review`): a [scene review](#scene-review) for what is worst in a whole motion, and a [fix review](#fix-review) for whether a fix removed its fault, later and in their own time; nothing waits for a judgment, and it never gates landing. Agents read earlier judgments before tuning a motion and before designing new motion. An agent that cannot make a motion come right files a review request: the runs, its attempts, and where the motion differs from people, as a question for a person instead of another attempt.

Motion review judges naturalness. Intent, whether a change did what it meant to do, is judged by [motion checks](#motion-check), [motion scores](#motion-score), the [change clip](#change-clip), and an agent looking at rendered frames. An agent never judges naturalness, and an agent's look at a grey mesh is not a motion review.

**Code:** `packages/lab-tools/src/t2-3d/cli/review.ts` `reviewMotion3d`; `apps/motion-review`; the rules are in [Testing and QA](testing.md#motion-review).
**Not to be confused with:** the review of a pull request, which judges the change from its evidence; and the Natural motion lab's review flags (`natural-review-flags-*.json`), which mark moments of a Live2D idle on the running model.
**Avoid:** "motion backlog", "review backlog", "visual review" for a person's judgment of naturalness, and "reviewed" for an agent's look at frames.

### Motion score

A number that research tooling reads from a headless MMD run and compares with a band, a recipe, or human capture: `lab:motion3d gate`, its topic reports, and `realism`. A score measures intent (direction, size relative to the recipe, release, and detectability above the rig's idle noise), informs tuning, and never gates landing. A failing score is a finding, never a reason to retune the scorer.

**Code:** `packages/lab-tools/src/t2-3d/cli/gate.ts` `gateMotion3d`; `packages/lab-tools/src/t2-3d/reports`; `packages/lab-tools/src/t2-3d/cli/realism.ts` `realismMotion3d`.
**Not to be confused with:** a [motion check](#motion-check), which gates; and the [gate](#gate) of the voice policy.
**Avoid:** "gate", "quality gate", and "acceptance" for a score; the command keeps the name `gate`.

### Natural

The procedural motion driver for Live2D and MMD characters. `NaturalMotion` owns autonomous posture, gaze, body, face, blink, breath, idle activities, and touch responses without model or renderer state, and each host adapts its output to parameters or bones. It is its host's one inbox: the host hands it one frame input per frame and queues orders (an episode, a poke, an idle order) without a time, and Natural applies them at its next `advance` in one fixed order, dropping stale orders while it does not drive the model. On MMD, Natural's output is intent that the body performer turns into a whole-body pose.

**Code:** `packages/motion-driver-natural/src/natural-motion.ts` `NaturalMotion`, `NaturalFrameInput`; driver choices `packages/stage-ui-live2d/src/composables/live2d/live2d.ts` `Live2DMotionDriver` and `packages/stage-ui-mmd/src/stores/mmd.ts` `MMDMotionDriver`.
**Not to be confused with:** Universal and MAGIC (Live2D only) and classic (MMD only), the other motion drivers.
**Avoid:** "natural motion v2", "procedural mode".

### Notice

A message that tells a conversation about something the owner did not say: the result of a settled background task, a terminal outcome, the report of a recipe card, or a line of a card that no press of the owner led to. It is stored at once as a user-role message marked with its source, and the character mind decides whether a `notice` line answers it. Each request renders it with a prefix that says it is not from the owner, and the request that delivers it lets the model stay quiet. Sensors and the character state do not count it as owner speech. Only the owner's own conversation receives notices.

**Code:** `packages/stage-ui/src/features/notice/owner.ts` `NoticeOwner`; `packages/stage-ui/src/stores/chat.ts` `useChatStore` (`notifyConversation`); `packages/character-mind/src/voice.ts` `answerNoticeRequest`; `packages/core-agent/src/runtime/chat-orchestrator-runtime.ts` `createChatOrchestratorRuntime` (`submitNotice`, send option `notice`).
**Not to be confused with:** a Spark Notify, which enters the situation and waits for the gate; the presence notice and the host notice settings, which tell the user about missing host signals; and the trigger message of an unprompted turn.
**Avoid:** "notification" (upstream's account inbox uses that word, and the fork does not ship it), "system message".

### Outfit item

A [stage item](#stage-item) of kind `outfit`, worn over her and usually paired with a [hide list](#hide-list) for the parts it replaces. It takes no expression slot and never reaches the chat model, whatever its stored switch says, and a combo that contains it takes no slot either. Under Natural, a touch outside her own head and body regions that lands on a shown outfit as it was last drawn counts as her body.

**Code:** `packages/stage-shared/src/expression-performance/catalog.ts` `itemEntryFromDocument`; `packages/stage-shared/src/expression-performance/combos.ts` `entrySlots`; `packages/stage-ui-live2d/src/composables/live2d/items/layer.ts` `Live2DItemLayer` (`outfitAt`); `packages/stage-ui-live2d/src/composables/live2d/touch-regions.ts` `live2DTouchRegionAt`.
**Not to be confused with:** an expression of kind `outfit` that the model file itself defines, which toggles her own parameters.
**Avoid:** "skin".

### Own-day reach-out

An unprompted turn whose reason is something from her own day, improvised when the turn is considered rather than stored. Its selection weight recovers after each use, and the urge gate stamps `lastOwnDayAtMs` when one is spoken. When the idle layer reports what she was doing, the reason text names it.

**Code:** `packages/stage-shared/src/situation/reasons/collect.ts` (reason kind `'own-day'`); `packages/stage-shared/src/situation/reasons/types.ts` `REASON_TEXT`; `packages/stage-shared/src/situation/urge-gate.ts` `recordUrgeFireOutcome`, `CharacterPacingMemory`.
**Not to be confused with:** a ritual reach-out (greetings tied to the logical day) and a thread continuation.
**Avoid:** "diary", "daily story".

### Parameter link

The link of a Live2D [stage item](#stage-item) that mirrors her (`link: 'parameters'`). At her `beforeModelUpdate` the item captures her final parameter values, and after its own motion update it writes them by parameter id into each parameter it shares with her, except its own physics outputs, so its physics runs on her values. A linked item has no SDK eye blink, and it never writes her parameters. Without a link (`none`), a Live2D item only plays its own idle motion group.

**Code:** `packages/stage-shared/src/expression-performance/catalog.ts` `ItemExpressionDocumentSchema` (`link`); `packages/stage-ui-live2d/src/composables/live2d/items/mirror.ts` `Live2DParameterMirror`; `packages/stage-ui-live2d/src/composables/live2d/items/live2d-item.ts` `Live2DItemModel`.
**Not to be confused with:** a pin, which moves an item with her mesh but copies no parameters.

### Pep

A character's baseline amount of extra motion under Natural, a number in [0, 1]. 0 is calm Natural and leaves every frame unchanged. From 0 to 0.25 pep turns her posture shifts into attention shifts: rarer head moves that follow a wide, held fixation of the eyes, and a head that stays while her attention does. Pep also scales a whole-upper-body sway (the torso leans, the head tilts after it and dips on each swing, with swings started by speech onsets while she talks), faster and more frequent blinks, and a closed-eye smile while her mood valence is positive. The controller eases a new pep over 1 s, and the performance mode, the user energy setting, the mood, held emotions and idle acts still scale the sway, which also steps back under gestures and acts.

**Code:** `packages/motion-driver-natural/src/natural-motion.ts` `NaturalFrameInput` `pep`; `packages/motion-driver-natural/src/gaze.ts` `NaturalAttentionShifts`; `packages/motion-driver-natural/src/posture.ts` `NaturalPostureLayers` `aimShare`; `packages/motion-driver-natural/src/sway.ts` `NaturalSwayLayer`; `packages/motion-driver-natural/src/smile-closure.ts` `NaturalSmileClosure`.
**Not to be confused with:** the mood axis `energy` of the character state; `NaturalPerformanceEnergy` and the user energy setting, which scale all of Natural's motion per performance mode (see Energy); the idle liveliness scorer in `packages/stage-ui-live2d/src/composables/live2d/natural-motion/liveliness.ts`, which measures motion for a QA gate; and the `sway` idle act of the [groove](#groove).
**Avoid:** "liveliness" and "energy" for pep.

### Persistence tier

The six places that client state may live, chosen in order: 1, a synced settings document; 2, leader-only localStorage written by explicit command with a leadership token; 3, localStorage keyed by display model id and written by the stage window; 4, IndexedDB; 5, synced Pinia memory, replicated and not persisted; 6, per-window memory. Plain refs, in localStorage or in the client databases, and a main-process ring with disk recording are closed to new state. Upstream's per-model display settings are plain refs stored once for each display model, under `avatar-model.<model id>.`; they are not tier 3. A copy that the app can download or rebuild is a cache, not a tier. A store that persists anything registers in the state registry.

An upstream plain-state exception names its adopted revision, writers, and exact keys in that registry. A mixed owner registers its settings separately from its repository so that a tier describes the locations it actually owns. An exception preserves upstream behavior; it does not claim that snapshots have one persistence writer.

**Code:** `packages/stage-ui/src/persistence/state-registry.ts` `PersistenceTier`, which adds the closed plain-ref tier and caches. Examples: `packages/stage-shared/src/composables/use-settings-document/index.ts` `useSettingsDocument` (tier 1); `packages/stage-ui/src/features/situation/inner-state.ts` `useSituationInnerState` (tier 2); `packages/stage-ui/src/libs/pinia/setup-synced.ts` `setupSynced` (tiers 1 and 5).
**Not to be confused with:** leader and follower windows, which decide who writes, not where.
**Avoid:** "storage layer", "cache level".

### Posture

Natural's continuous head, body, and eye pose: homes, drift, shifts, and continuous motion layered per axis and scaled by the performance energy and mood. On Live2D the adapter writes posture to the head, body, and eyeball parameters and overwrites them at full weight. On MMD the body performer turns it into torso, head, and eye rotations.

**Code:** `packages/motion-driver-natural/src/posture.ts` `NaturalPostureLayers`, `postureHomes`; `packages/stage-ui-live2d/src/composables/live2d/natural-motion-adapter.ts` `Live2DNaturalMotionAdapter` (`composePosture`); `packages/stage-ui-mmd/src/composables/mmd/body/performer.ts` `MMDBodyPerformer`.
**Not to be confused with:** a stance, which is the MMD body's base pose; and emotion impulses and gestures, which add to posture.
**Avoid:** "pose" for posture alone.

### Presence

Whether the user is at the desktop, as the situation reads it: `here`, `idle` (no input for 60 s), `away` (300 s, or the screen is locked or the system suspended), or `unknown` (the desktop sample is missing or older than 5 s). Idle time counts from the later of the last desktop input and the user's last turn. The situation's presence decides the gate's holds, the greeting and sign-off, and the `went-away` event, not returns. A [return](#return) is decided separately, by the performance resolver's `away`, which turns true after 300 s without input or while the screen is locked or the system suspended, and never on an unknown reading.

**Code:** `packages/stage-shared/src/situation/types.ts` `PresenceState`, `SituationPresence`.
**Not to be confused with:** "situational presence", the feature name in the ADR for the whole situation-to-reach-out pipeline; the presence bubble (`packages/stage-shared/src/presence-bubble/content.ts` `resolvePresenceBubbleContent`), which shows thinking and unread state beside the character; and the presence notice (`apps/stage-tamagotchi/src/renderer/composables/use-presence-notice.ts` `usePresenceNotice`), which tells the user which signals this host lacks.
**Avoid:** "online status", "AFK".

### Presence bubble

The small panel beside the character's head. It shows one thing at a time: animated thinking dots while a chat turn generates, or an unread count. The real state sets only `thinking`; an unread count comes only from the devtools override.

**Code:** `packages/stage-shared/src/presence-bubble/content.ts` `PresenceBubbleContent`, `resolvePresenceBubbleContent`; `packages/stage-shared/src/presence-bubble/advance.ts` `PresenceBubbleAdvancer`; override `packages/stage-ui/src/stores/presence-bubble.ts` `useSettingsPresenceBubble`.
**Not to be confused with:** presence, the user's here, idle, away, or unknown reading; and the presence notice about missing host signals.
**Avoid:** "typing indicator", "status bubble".

### Prompt segment

One named part of the system prompt of a character turn. `composePrompt` sorts the segments by `PROMPT_SEGMENT_ORDER` (`format`, `card`, `register`, `contract`, `actions`, `memory`, `toolset`, `voice`, `control`, `unprompted`, `plugin`, `stickers`, `spark`), fits each to its budget under its overflow policy (`fixed`, `warn`, `truncate`, or `drop-oldest`), and drops empty ones. The first four form the stable prefix that the provider's prompt cache depends on; the rest form the per-request tail.

**Code:** `packages/stage-shared/src/stage-contract/compose.ts` `PROMPT_SEGMENT_ORDER`, `PROMPT_SEGMENT_BUDGETS`, `PromptSegmentId`, `OverflowPolicy`, `composePrompt`; built in the app by `packages/stage-ui/src/stores/chat/prompt.ts` `useChatPrompt` (`buildChatPromptSegments`).
**Not to be confused with:** the situation block and the character context, which ride on the last user turn and are not segments; and the audio playback `OverflowPolicy` in `packages/pipelines-audio/src/managers/playback-manager.ts`.
**Avoid:** "prompt section", "prompt block".

### Rating

How far the owner says a scene is: "not there", "close" or "acceptable". A rating belongs to a scenario and a rig, for example the walk on the primary rig. It records the commit of the recording it was given on. It carries forward to every other recording of that scenario and rig until the owner rates again, so the latest rating is the one that stands. The primary rig's standing rating says how far the scene is. A rating is part of [motion review](#motion-review), so it never gates landing.

**Code:** `packages/lab-tools/src/t2-3d/review/store.ts` `RatingSchema`, `standingRating`; `apps/motion-review/src/page/review-panel.vue` takes a rating.

### Reach

A rig's reach, fitted to its rest pose: the body colliders fitted once to the rest hang, and the arm keys solved against them, which are the ready and stroke keys, the held arm forms, and the paths between them with their headroom. The fit depends only on the rig traits and the rest pose, so one reach serves the corrector and every performer made again for the same rig. A layer that moves an arm solves its keys on its own fork, which keeps the fit, because some keys' searches also read the caller's pose; the keys searched from the rest clavicles are the rig's, and every fork shares them. Whether the rig can clasp, tuck its hair or inspect its hand (`clasp`, `hairTouch`, `handInspect`) is a question to its reach.

**Code:** `packages/motion-driver-humanoid/src/performance/reach.ts` `BodyReach`, `bodyReach`; `packages/motion-driver-humanoid/src/performance/collision.ts` `FittedBody`; `packages/motion-driver-humanoid/src/performance/stack.ts` `PerformanceContext` (`reach`); the host reads its fit through `packages/stage-ui-mmd/src/composables/mmd/body/performer.ts` `MMDBodyPerformer` (`colliderFit`).
**Not to be confused with:** the [body model](#body-model), the volumes read from the mesh that the reach fits; the corrector (`BodyCollision`), which holds each tick's pose and correction; and a reach-out, which is an unprompted chat turn.
**Avoid:** "gesture keys" for the whole module, "collision" for the fit.

### Reach-out

An unprompted turn: a chat turn that the character starts on her own when the gate fires in the mind's [voice policy](#voice-policy), with a reason (a situation topic, a thread continuation, a ritual, an own-day thought, a double text, or an urgent event) and an instruction that always offers the decline marker. The model can decline with `<|SILENT|>` or answer with only a look. Only one unprompted turn is pending at a time, and user messages bypass the gate.

**Code:** `packages/stage-ui/src/stores/chat.ts` `useChatStore` (the `submitUnprompted` control it hands to `observeChat`), `ChatUnpromptedPayload`, `ChatUnpromptedResult`; decided by `packages/character-mind/src/voice.ts` `answerVoiceTick` through `packages/stage-shared/src/situation/urge-gate.ts` `evaluateUrgeGate`; run by `packages/stage-ui/src/stores/situation/index.ts` `useSituationStore` (`speak`) in `packages/stage-ui/src/stores/situation/voice-line.ts` `VoiceLineSlot`.
**Not to be confused with:** a spoken reaction to touch (see Reaction), which goes through `submitReaction` and its own policy; a forced turn from devtools, which skips the urge; and a notice turn, which answers a finished background task and is not an unprompted turn.
**Avoid:** "proactive message", "ping", "nudge".

### Reaction

Three codes use this word. An expression reaction episode is one decided emotion at a nominal intensity and band, the unit the character mind decides and sends to Natural; the decider receives it to pick entries. A spoken touch reaction is a short line after a long pet (`pet-soft`) or a poke burst (`poke-protest`), decided by the character mind's [voice policy](#voice-policy) with its reaction policy and run through `VoicePort` `speak` and `submitReaction`. A body reaction is the MMD performer's physical response to a poke, pet, or drag.

**Code:** `packages/stage-shared/src/expression-performance/types.ts` `ReactionEpisode`; `packages/stage-shared/src/expression-performance/reaction-strength.ts` `acceptReaction`, called only by `packages/character-mind/src/expression.ts` `answerEmotion` and `answerExpressionRequest`; `packages/stage-shared/src/situation/reaction-policy.ts` `ReactionKind`, `reactionPolicy` (called by `packages/character-mind/src/touch.ts` `answerTouch`), `settleReaction` (called by `answerVoiceOutcome`); `packages/motion-driver-humanoid/src/performance/contracts.ts` `BodyReactionKind`.
**Not to be confused with:** Spark Notify reactions (`packages/core-agent/src/agents/spark-notify/plugins/reaction.ts` `createSparkNotifyReactionPlugin`), which are the notify agent's output, and chat message reactions (`packages/stage-ui/src/stores/chat.ts` `ChatReactionPayload`).
**Avoid:** "response" for any of the three.

### Recipe

A named set of steps, or one question with an action for each answer, that the owner wrote or approved. A recipe is usable only while it is enabled and approved; a model proposal waits unapproved and disabled. A recipe is used in three ways: a code word at the start of the owner's message, such as `/tidy`, invokes it, the model starts it with the use-recipe tool, or a decision recipe asks its question through the judge tool and code picks what follows. A background recipe runs as a background task; any other recipe gives its steps to the conversation. A recipe can also bring a code module with cards, tools, and a storage of its own (see [Recipe card](#recipe-card)). No timer or sensor starts a recipe. A card that is already in a chat can set a timer for itself. What it then reports is a notice, and the mind decides whether she answers it.

**Code:** `packages/core-agent/src/runtime/recipe.ts` `Recipe`, `RecipeDecision`, `usableRecipes`, `commandRecipeOf`, `judgeDecision`; store `packages/stage-ui/src/stores/recipes.ts` `useRecipesStore`; tools `packages/stage-ui/src/tools/use-recipe.ts` `createUseRecipeTool`, `packages/stage-ui/src/tools/judge-recipe.ts` `createJudgeRecipeTool`, `packages/stage-ui/src/tools/propose-recipe.ts` `createProposeRecipeTool`.
**Not to be confused with:** long-term memory, which holds facts and not steps; and the toolset prompt, which says how to use a tool.
**Avoid:** "skill" in prose (the stored field `skills` holds the invoked recipes of messages from older versions), "macro", "workflow".

### Recipe card

A card in a chat bubble whose look and behavior come from the script of a [recipe](#recipe). It draws one part of a reply. The script answers events: a press of the owner, an event that the model sends, and a timer that the script set. It can change its part, store a value for its recipe, ask the character, fetch, or report a line, which becomes a [notice](#notice). Work that a card starts keeps the mark of the card, so the desktop Host asks for it unless the owner granted the recipe that lane. When the work of another recipe reached the card, it is *mixed*, and the Host asks on every lane.

**Code:** `packages/stage-ui/src/stores/chat/card-runtime.ts` `useCardRuntimeStore`; `packages/stage-ui/src/libs/bubble-cards/part-runtime.ts` `CardPartRuntime`; `packages/stage-ui/src/libs/bubble-cards/index.ts` `mixesRecipes`; `packages/core-agent/src/types/chat.ts` `ChatSlicesPart`, `ChatCardSender`.
**Not to be confused with:** a character card, which defines a character; and a reply card that the model draws without a recipe.
**Avoid:** "widget", which is a window of its own (see [Widget reaction](#widget-reaction)).

### Recycle bin

The device's store of deleted characters. Deleting a character moves her card there. Her chats, memories, and [character state](#character-state) stay in their own stores, hidden, and a restore brings all of them back. After 7 days the leader purges her: the card, chats, memories, threads, and character state go for good.

**Code:** `packages/stage-ui/src/stores/trash.ts` `useTrashStore`; `packages/stage-ui/src/database/repos/trash.repo.ts` `trashRepo`; `packages/stage-ui/src/libs/trash-retention.ts` `TRASH_RETENTION_DAYS`.
**Not to be confused with:** an archived chat, which is not deleted.

### Reference recording

A stored headless MMD run of captured human motion on one rig: a scored trace and a [pose recording](../../../packages/qa-tools/README.md#pose-recording). [Motion review](#motion-review) shows it beside the generated motion of the same scenario and rig, so the owner can see what is missing. It is used in review only. The app does not ship it, and nothing plays it at runtime.

The reference recordings of the walk and the stand were made at `463daef0a`, the last commit whose performer played captured motion, on six rigs. They are in the QA store under `reference-recordings/463daef0a`, never in the repository, and no later checkout can record them again. `lab:motion3d clip --compare --pose trace` poses one from its stored trace. A recording made with a local library stays on the local network and is never attached to a pull request or an issue. Talk has no reference recording.

**Code:** `packages/qa-tools/src/t2-3d/pose-recording.ts` `PoseRecorder`, `parsePoseRecording`; `packages/lab-tools/src/t2-3d/cli/clip.ts` `clipMotion3d` (`--pose trace`). The rule is in the [generated motion ADR](../adr/2026-12-05-generated-motion.md).
**Not to be confused with:** the reference clips of `lab:motion3d reference`, the human takes that the motion scores' bands are fitted to; and the reference video of `lab:natural`.
**Avoid:** "captured base", "captured library" for a recording; both name the playback that was removed.

### Refractory

A time after an episode during which the same kind of episode is refused or plays smaller. Under Natural the character mind holds her refractories once per character, as fast state on its clock: the body director's clip refractories (after an action or a dance, and the repeat window of a gesture clip) and tool refractories (movement and look), the poke surprise dedupe, and the rest of a moment expression entry. Performers report what they stamped and read the refractories back, so a model reload, a driver switch, or a stage remount keeps them, and a card switch clears them. The voice and desktop refractories (a spoken touch reaction, a screen change) were in the mind already.

**Code:** `packages/character-mind/src/refractory.ts` `MindRefractoryState`, `PerformerReport`, `reportRefractory`, `refractoryRemaining`, `pokeSurprise`; `packages/motion-driver-humanoid/src/director/index.ts` `BodyRefractory`, `BodyDirectorReport`; `packages/stage-ui-mmd/src/composables/mmd/stance.ts` `MMDRefractoryInbox`, kept by `packages/stage-ui-mmd/src/composables/mmd/stage-performer.ts` `MMDStagePerformer`.
**Not to be confused with:** a cooldown of an emotion gesture (`EMOTION_GESTURE_COOLDOWN_SECONDS`) or of an idle errand, which the same mind keeps under those names; and the conductor's emphasis refractory, a timing rule of the expression decider.
**Avoid:** "cooldown" for the director's refractories.

### Reply shape

The stage-contract rules for what a reply looks like: spoken and short unless the content or the user asks for more, from a person rather than an assistant (no offers of help, recaps, or check-ins), with at most one question that she wants answered, and allowed to be only an ACT cue plus `<|SILENT|>`. A token cap per request backs the rules.

**Code:** `packages/stage-shared/src/stage-contract/index.ts` `STAGE_CONTRACT_KEYS` (key `response`, the locale string `base.prompt.response`), `REPLY_MAX_TOKENS`.
**Not to be confused with:** the register section of the character prompt, which decides whether she talks or texts.
**Avoid:** "response format", "output style".

### Rest clearance

The abduction at which a resting arm clears the [hard volumes](#hard-volume) and, within bounds, the [garments](#garment) of the [body model](#body-model). It is solved once at load, per arm, and reported with what limited it. It reaches the performer as a trait of the rig, so the arm rests there, the corrector fits its proxies to that rest, and every arm form starts from it.

**Code:** `packages/motion-driver-humanoid/src/body-model/rest.ts` `solveRest`; `BodyModel.rest`; `packages/motion-driver-humanoid/src/performance/contracts.ts` `BodyArmTraits.restAbduct`.
**Avoid:** "hang solver", which named the removed runtime solver.

### Rest set

The expression entries a model wears when it loads and after a reset: the resting look a user saves for the model. It is one of the model's [expression documents](#expression-documents), and at load it keeps only the entries that exist then. Until a user saves one, a model starts with none on, except that a Live2D watermark the rig can switch off starts switched off.

**Code:** `packages/stage-shared/src/expression-documents/transforms.ts` `ExpressionDocuments` (`rest`), `restOfExisting`; `packages/stage-shared/src/expression-performance/catalog.ts` `RestSetSchema`; `packages/stage-ui-live2d/src/stores/expression-store.ts` `useExpressionStore` (`restSet`, the `save-defaults` command).
**Not to be confused with:** the [rest clearance](#rest-clearance) and the MMD body's rest posture, which are about the arms and body; and a [stance](#stance).
**Avoid:** "defaults" for the saved look, although the command is named `save-defaults`.

### Return

The end of an away span: the performance resolver's `away` turns false after it was true. The resolver reports it as a `presence` event, and the character mind answers it once, under every driver: a gentle wake from idle sleep, the `welcome-back` moment, and an `observe-return` voice intent. A desktop wake in the same call is part of the same response.

**Code:** `packages/stage-shared/src/performance-state/index.ts` `resolvePerformanceState`, `PerformanceEvent`; answered by `packages/character-mind/src/presence.ts` `answerPresence`.
**Not to be confused with:** a desktop wake, an unlock or resume, which can come while the user is still away; the situation's `returned` event and `welcome-back` ritual, which are the gate's answer to the mind's `observe-return`.
**Avoid:** "welcome back" for the return itself, "unlock".

### Rig animation

A looping motion that a Live2D rig's author drew for it, such as eating or sleeping, offered as an expression entry with an `animation:` id and kind `prop`. The entries come from the motion files that the rig's `.vtube.json` binds to a `TriggerAnimation` hotkey. While an entry shows, the scene loops its motion file on her model; one rig animation shows at a time. The user can switch it on, and can allow it as a pastime, for sleep, or for a moment like any entry.

**Code:** `packages/stage-ui-live2d/src/utils/expression-catalog/derive.ts` `deriveAnimationEntries`, `animationFileOf`; `packages/stage-ui-live2d/src/stores/expression-store.ts` `animationTarget`; `packages/stage-ui-live2d/src/components/scenes/live2d/Model.vue` `loopAnimation`.
**Not to be confused with:** an idle motion, which the Universal driver plays from the rig's idle group; an MMD [clip](#clip) played as an `idle-clip` errand; and a [stage item](#stage-item), which is drawn on her and moves none of her parameters.
**Avoid:** "hotkey animation", "idle clip" for Live2D.

### Scene handle

A [stage](#stage)'s access to the renderer that is selected now: its performance scene, capabilities, and expression backend, one `cue` entry, and the body tools, actions, and mood that the conductor reads. A cue is a motion group, an exposed action, a library act, or a queued feeling (an emotion, an expression, or both). The handle sends a cue to the [conductor](#conductor) or to the renderer's own method and ignores a cue that the renderer does not support. It exists without a mounted scene and without an attached stage. A cue can select another renderer, so the [stage director](#stage-director) reads the handle again for each cue.

**Code:** `packages/stage-ui/src/features/performance/scene-handle.ts` `StageSceneHandle`, `SceneCue`, `createSceneOperations`; `packages/stage-ui/src/features/performance/renderer.ts` `selectStagePerformanceRenderer`.
**Not to be confused with:** `MindStageHandle`, which the mind's host returns to an attached stage; `StagePerformanceScene`, the mounted scene that the conductor dispatches to; and a [scene session](#scene-session), which is a chat session.

### Scene review

One sitting in which the owner watches a scene whole and says what is worst about it. A scene is one pose recording of a scenario on one rig, such as the stand, the walk or the talk, with a recording of captured human motion on the same rig beside it where one exists. The owner [marks](#mark) the worst thing first: the moment, the body part, and one plain word if one fits. The owner also gives the scene a [rating](#rating): "not there", "close" or "acceptable". The marks of a scene's latest review are the list that agents fix from the top. A scene review is [motion review](#motion-review) of one whole motion, so it never gates landing.

**Code:** `packages/lab-tools/src/t2-3d/review/store.ts` `Scene`, `Mark`, `Rating`, `ReviewStore`; `packages/lab-tools/src/t2-3d/cli/review-scene.ts` `reviewSceneMotion3d`; `apps/motion-review` plays a scene and takes its marks and its rating.
**Not to be confused with:** a [fix review](#fix-review), which asks whether one fix removed one fault; a [scene session](#scene-session), which is a chat session; and a Live2D or MMD scene component, which draws the model.

### Scene session

A chat session bound to an external scene, for example a Discord channel, where the character answers other people. Its replies return as text and never speak on the host. It gets no recipe tools, no reply cards, and no notices. A session without a binding is the owner's own conversation.

**Code:** `packages/stage-ui/src/types/chat-session.ts` `ChatSessionMeta` (field `bindings`); `packages/stage-ui/src/stores/chat.ts` `useChatStore` (`isOwnerSession`); `packages/core-agent/src/runtime/chat-orchestrator-runtime.ts` `createChatOrchestratorRuntime` (send option `scene`).
**Not to be confused with:** a Live2D or MMD scene component, which draws the model; and a background task's session, which is the owner's and has no binding.
**Avoid:** "channel session", "group chat" (a session holds one character today).

### Secondary motion

What hair, cloth, tails and ornaments do in response to her movement and gravity: drape, swing, trail and settle. On an MMD model it comes from the author's physics rig. `pnpm qa:motion3d run --secondary` measures it: piercing, layer crossing and rest jitter.

**Code:** `packages/qa-tools/src/t2-3d/secondary/measure.ts` `SecondaryMotionMeasure`; the arm collision setup in `packages/stage-ui-mmd/src/composables/mmd/body/secondary-motion.ts`; the [secondary solver](#secondary-solver) that will compute it.
**Not to be confused with:** the performer's motion, which drives the skeleton the secondary motion hangs from; and the scalar secondary dynamics of `@proj-airi/motion-driver-humanoid/dynamics`, which smooth her own channels.
**Avoid:** "physics" for the motion itself, "jiggle".

### Secondary solver

The particle solver that computes [secondary motion](#secondary-motion) from the [author's physics rig](#authors-physics-rig). Each simulated bone is a segment between two particles; the author's joints become soft cone limits, springs and links; particles are pushed out of the author's bone-following bodies. It steps fixed substeps of 1/240 s with a carry, so the motion does not depend on the frame rate, and the rest-sag rule (`applyHang`) holds garments near their drawn shape. It is renderer-neutral and deterministic. The app still runs Bullet until the cutover of the [secondary solver ADR](../adr/2026-12-11-secondary-solver.md).

**Code:** `packages/motion-driver-humanoid/src/secondary-solver/solver.ts` `SecondarySolver`; `packages/motion-driver-humanoid/src/secondary-solver/hang.ts` `applyHang`.
**Not to be confused with:** Bullet (Ammo), the rigid-body runtime it replaces; and the arm guard's collision corrector, which keeps her own arms out of her body.
**Avoid:** "physics engine", "cloth simulator".

### Settled key

The key a held arm form settles to while she speaks: for love's hand to chest, lower on the chest with the elbow down and the wrist flexed, so the hand lies on the body. The emotion layer asks for it as a share of her speaking (`armForm.settle`); the [gesture arms](#held-arm-form) solve it once per hold from the key the arm holds, and go on toward it by that share only along a way that keeps a settled key's headroom.

**Code:** `packages/motion-driver-humanoid/src/performance/reach.ts` `BodyReach` (`settledKey`); `packages/motion-driver-humanoid/src/performance/gesture-arms.ts` `GestureArms` (`finish`), `ArmTrack` (`settleTo`); `packages/motion-driver-humanoid/src/performance/gesture-forms.ts` `ARM_FORMS` (`settle`), `ArmFormSettle`; `packages/motion-driver-humanoid/src/performance/stack.ts` `MergedPerformancePlan` (`armForm.settle`).
**Not to be confused with:** a ready hand sinking toward its hang and a retracting arm homing (`ArmTrack.sinking`, `ArmTrack.homing`), and the `RISE.settle` wait, which are about an arm coming to rest; and the rest layer's settled share, which is the rest posture.
**Avoid:** "settle offset" for the request, which is a share, not angles.

### Shoe surface

The drawn triangles of an MMD model that hang on a foot by more than half of their skin weight, in the current pose. On the desktop stage it decides a press at the outline of a shoe. A bare foot counts as a shoe.

**Code:** `packages/stage-ui-mmd/src/composables/mmd/touch/shoe-surface.ts` `MMDShoeSurface`; the foot bones come from `packages/stage-ui-mmd/src/composables/mmd/sole-reserve.ts` `footBoneTest`.
**Not to be confused with:** a touch collider, which is an authored rigid body used as a hit target; and the sole reserve, which is how far below her foot baseline the soles may draw.

### Situation

The leader window's bounded, unpersisted model of what is happening around the character: presence, the current and recent apps, busy state, a ring of salience-scored events (app switches, long sessions, returns, touches, notifications), conversation threads, context sources, her own recent activity, and stage facts. A pure reducer folds sensor observations into it, and the gate picks topics from it.

**Code:** `packages/stage-shared/src/situation/types.ts` `SituationState`, `SituationEvent`; `packages/stage-shared/src/situation/reducer.ts` `reduceSituation`, `advanceSituation`, `markShown`, `markAddressed`; store `packages/stage-ui/src/stores/situation/index.ts` `useSituationStore`.
**Not to be confused with:** the character state, which is her inner state and persists per card; and the situation block, which is the rendered prompt text.
**Avoid:** "context" alone (context sources are one part of it), "world state".

### Situation block

The short flat-bullet text that renders the situation into the prompt under a `[Situation <time>]` header: presence, activity, her own activity, up to two unshown `New:` events, the conversation line, context lines, and the stage line. Lowest-priority bullets are dropped whole until the line and character budgets hold, and rendering marks the events it showed.

**Code:** `packages/stage-shared/src/situation/render.ts` `renderSituation`, `SITUATION_MAX_LINES`, `SITUATION_MAX_CHARS`; her own line from `packages/stage-shared/src/situation/self.ts` `selfLine`.
**Not to be confused with:** the character context (`packages/stage-shared/src/character-state/render.ts` `renderCharacterContext`), which renders her mood and relationship.
**Avoid:** "situation prompt", "context block".

### Speech beat

A library act that strokes a hand on a stress of her speech: the hips shift, the ribs follow and the hand prepares, so the stroke lands on the stress. The stresses come from the played audio, found in each decoded buffer before it is scheduled, and reach the body on the playback clock. When the first stress of a turn comes sooner than its beat can prepare, her first sound waits for the rest of that preparation, the speech lead-in: at most 150 ms, once per spoken turn, less the time decoding already took; a stress that is not known adds no wait. Under Natural on VRM and on MMD while the library holds her standing.

**Code:** `packages/motion-library/authoring/speech.ts` `speechClips`; `packages/motion-driver-humanoid/src/library/performer.ts` `speechLead`, `LibrarySpeech`; `packages/pipelines-audio/src/speech-accents.ts` `createSpeechAccentTracker`; `packages/core-agent/src/voice/output/response.ts` `SPEECH_LEAD_LIMIT_MS`; `packages/stage-ui/src/composables/performance/speech-acting.ts` `SpeechActing`.
**Not to be confused with:** a speech onset, which the generated MMD body detects from the mouth level as the sound plays; and the [beat clock](#beat-clock) of music.

### Speech output host

The part of a mounted [stage](#stage) that plays replies and times her acting to them. It owns the playback, the gate of each response, the speech acting, the record of the clips she acts to, the turns whose caption reset waits for their first words, and the registration of the window's voice output. It tells the [conductor](#conductor) when a clip of a turn that can move the stage starts to sound, and when that clip ends while the host still tracks it: a character change drops the record, and a clip withdrawn before playback is never reported. It calls the stage for special tokens, captions, the speaking state, and the speech provider. After a Stop of the user it asks the stage to clear the caption once and passes on no later text of that turn. The stage creates one in its setup and disconnects it on unmount, which cancels the responses that still play.

**Code:** `packages/stage-ui/src/composables/performance/speech-output-host.ts` `SpeechOutputHost`, `SpeechOutputStage`; used in `packages/stage-ui/src/components/scenes/Stage.vue`.
**Not to be confused with:** the voice host, the window whose voice store connected its output (see [voice room](#voice-room)); and the [stage director](#stage-director), which routes the ACT cues that the speech reaches.

### Spark Notify

Notebook reminders have trusted local `task-reminder` provenance, a stable schedule revision, priority, and effective due time. Before due they supply context only; due critical reminders outrank immediate plugin events, while other priorities enter the due hazard. One settled attempt consumes that occurrence. Protocol source names cannot grant local reminder authority. Upstream avatar notifies retain their original pacing under the CM8 D2 ruling.

A `spark:notify` protocol event that tells the character something happened, and the agent that handles it. Plugins and the server channel send notifies, and the client makes two of its own: an avatar touch notify under the Universal and MAGIC drivers, and a reminder for a due notebook task. The client folds each notify into the leader's situation as an observation, so the gate decides whether she speaks about it. A notify that asks for a [widget reaction](#widget-reaction) is also a `voice-request` stimulus, which only the leader serves. Only for a notify addressed beyond the character, or one that forces a command, the character orchestrator also runs the commands-only Spark Notify agent, which emits `spark:command` events.

**Code:** `packages/stage-ui/src/stores/situation/sensors/notify.ts` `ingestSparkNotify`; `packages/core-agent/src/agents/spark-notify/agent.ts` `createSparkNotifyAgent`; used in `packages/stage-ui/src/stores/character/orchestrator/store.ts` `useCharacterOrchestratorStore`; `packages/stage-ui/src/libs/avatar-touch/notify.ts` `toAvatarTouchSparkNotify`.
**Not to be confused with:** Spark Command (`packages/core-agent/src/agents/spark-command/tools.ts` `createSparkCommandTool`), the outgoing command tool.
**Avoid:** "push notification", "spark event" without naming notify or command.

### Stage

A mounted renderer that the character mind's host attaches: the Live2D, MMD, or VRM stage of a window, or the headless MMD runner. A stage declares its [capabilities](#capability), takes the host's seed, and performs the intents the host routes to it: idle acts, errands, settles, and refractories go to every attached stage, and the cues around a line go to the newest. A VRM stage declares capabilities only on the desktop stage. In `Stage.vue`, only some renderer selections give the conductor a performance scene (`StagePerformanceScene`): Live2D and MMD while their scene component is mounted, and VRM while its measured model is on the desktop stage. Without a performance scene, the stage stays attached and declares no capabilities. VRM in the classic window, Spine, and tachie are in that state, yet each can still show an ACT emotion through the renderer's own expression, animation, or image. A stage's conductor performs the answers to the stimuli the stage itself raises. Only the newest stage's capabilities and idle reports reach the mind; when it detaches, the mind hears the next one.

**Code:** `packages/character-mind/src/host.ts` `MindHost` (`attach`), `MindStage`, `MindStageHandle`, `MindStageSeed`, `MIND_STAGE_ROUTES`; `packages/stage-ui/src/composables/performance/use-stage-performance-conductor.ts` `StagePerformanceScene`; `packages/stage-ui/src/features/performance/renderer.ts` `selectStagePerformanceRenderer`; `packages/qa-tools/src/t2-3d/runner/stage.ts` `Motion3dStage`.
**Not to be confused with:** a [stage host](#stage-host), the Electron window mode; a [stage item](#stage-item); and the [performer](#performer), the renderer-side module a stage runs.
**Avoid:** "scene" for a stage, because a [scene session](#scene-session) is a chat bound to an external scene. Code names such as `StagePerformanceScene` still use the word; see [Conflicting usages](#conflicting-usages).

### Stage assembly

The module that builds the motion parts of an MMD [stage](#stage) for one loaded model (the body, the library pose and rig, the trace sampler, the composed pipeline stages) and runs the shared section of each frame in the order of its [frame slots](#frame-slot). The MMD scene and the headless runner each construct one and hand it their inputs. A host builds its own frame pipeline, Natural adapter and stage performer.

**Code:** `packages/stage-ui-mmd/src/composables/mmd/stage-assembly.ts` `MMDStageAssembly`, `MMDStageAssemblyInputs`, `managedAnimator`.
**Not to be confused with:** stage composition (`composeMMDStages`), which orders the stages inside one pipeline step; and the [performer](#performer) `MMDStagePerformer`, which steps the director, Natural and the body.

### Stage contract

The register-neutral part of the system prompt that tells the model how to drive the stage: the ACT cue syntax and emotion list, the MOOD cue, the emoji restriction, and the reply shape. It renders without reading locale or application state and composes after the formatting rules and the character card.

**Code:** `packages/stage-shared/src/stage-contract/index.ts` `renderStageContract`, `stageContractEmotions`; segment order `packages/stage-shared/src/stage-contract/compose.ts` `PROMPT_SEGMENT_ORDER`; wired by `packages/stage-ui/src/composables/use-airi-runtime-prompt.ts` `useStageContractPrompt`.
**Not to be confused with:** the host capability contract, which is about desktop signals; and the cue contract fixtures in `packages/core-agent` (`CUE_CONTRACT_FIXTURES`), which test the parser.
**Avoid:** "system prompt" for the contract alone.

### Stage director

The shared module that decides which calls one ACT cue makes and in which order, how long the cue's `look` lasts, and which turns it reports to the conductor as still active. It writes the look, then sends a motion group to the [scene handle](#scene-handle), the cue gesture to the [conductor](#conductor), an exposed action and a library act to the scene handle, and the emotion and expression to its host. It reads the scene handle again for each cue it sends there, because a cue can select another renderer. `Stage.vue` checks the session, normalizes the cue, and queues the emotion and expression. The headless Live2D runner (T2) passes only the emotion of a marker, without a turn, and plays it at once.

**Code:** `packages/stage-ui/src/composables/performance/stage-director.ts` `StageDirector`, `StageDirectorHost`; used in `packages/stage-ui/src/components/scenes/Stage.vue` and `packages/qa-tools/src/t2/scenario-sink.ts` `runScenarioSink`.
**Not to be confused with:** the [body director](#body-director), which decides where an MMD character goes and what her body does; and the [conductor](#conductor), which turns each call into a stimulus for the mind and dispatches the answer.
**Avoid:** "director" alone, which means the body director.

### Stage frame

The rectangle a Live2D character draws into on the desktop stage. It is as tall as the character height and three quarters as wide, its bottom edge stands on the bottom of the work area, and its centre is the display's saved home, the same home an MMD character walks back to. The Controls Island grip moves it along the bottom edge; a press on her stays a touch. She draws into it as she draws into the classic window, so her own Live2D scale and position apply inside it.

**Code:** `packages/stage-shared/src/stage-placement/frame.ts` `stageFrameRect`; `apps/stage-tamagotchi/src/renderer/composables/use-stage-frame-placement.ts` `useStageFramePlacement`.
**Avoid:** "Live2D window" (the classic window is the window host), "Live2D stage mode".

### Stage host

The Electron window that hosts the character. `window` is the classic 450x600 window. `desktop` is the full-screen, click-through desktop stage on the home display, where an MMD or VRM character can walk and a Live2D character stands in a [stage frame](#stage-frame); it is off by default behind the Desktop stage setting, which is the only switch between the two and applies at the next launch. Other renderers (Spine, tachie) get `window`. `AIRI_STAGE_HOST=window|desktop` overrides the setting and the renderer in development builds only.

**Code:** `apps/stage-tamagotchi/src/shared/eventa/index.ts` `StageHostMode`, `StageHostState`; `apps/stage-tamagotchi/src/main/windows/stage/config.ts` `buildStageHostState`; `apps/stage-tamagotchi/src/renderer/composables/use-stage-host-wiring.ts` `useStageHostWiring`.
**Not to be confused with:** the host in host capabilities (the platform and desktop session); the [Desktop Host](#desktop-host), which approves and dispatches the character's terminal and Computer Use actions; and the Godot VRM stage sidecar (`engines/stage-tamagotchi-godot`, launched from `apps/stage-tamagotchi/src/main/services/airi/godot-stage`), which renders VRM models in a separate process.
**Avoid:** "overlay mode", "fullscreen mode", "Kirie" (a removed Godot/CEF host app).

### Stage item

An image, GIF, or Live2D model drawn on her Live2D model as an expression entry with an `item:` id and kind `prop`, `effect`, or [`outfit`](#outfit-item). Each model stores its items in its curated catalog, each naming an [item library](#item-library) asset and holding a placement (position, rotation, scale, flip, anchor, an [insertion layer](#insertion-layer), and an optional pin that moves it with her mesh), a [hide list](#hide-list), and for a Live2D item a [parameter link](#parameter-link). An item whose asset is missing on the device stays stored but leaves the catalog. At most 16 items show at once, 4 of them Live2D models; a show past either cap is refused `item-limit`. Items draw inside her render pass and write none of her parameters, and their GIFs and Live2D models run on an item clock that stops while the stage is paused.

**Code:** `packages/stage-shared/src/expression-performance/catalog.ts` `ItemExpressionDocumentSchema`; `packages/stage-shared/src/expression-performance/items.ts` `StageItemPlacementSchema`, `MAX_SHOWN_ITEMS`, `MAX_SHOWN_LIVE2D_ITEMS`; `packages/stage-ui-live2d/src/composables/live2d/items/layer.ts` `Live2DItemLayer`.
**Not to be confused with:** an expression of kind `prop` that the model file itself defines, which toggles her own parameters; and an MMD prop, which no stage item covers.
**Avoid:** "accessory", "sticker".

### Stage session

A chat session whose character is on [stage](#stage). Several sessions of that character are stage sessions at once, and none is while the stage has no character. Which sessions are stage sessions changes when another character takes the stage, so code asks at the moment it acts. A line that she starts herself goes to her open conversation, whatever chat a window shows.

**Code:** `packages/stage-ui/src/stores/chat/session-store.ts` `useChatSessionStore` (`isStageSession`, `stageSessionId`, `ensureStageSession`).
**Not to be confused with:** a [scene session](#scene-session), which is bound to an external scene; and the active session of a window, which is the chat that the window shows.
**Avoid:** "active session" for the session of the character on stage.

### Stance

The MMD body's base pose, which the body director holds: `stand`, `sit`, or `sleep`, each played by a looping stance clip that the user assigns, or a procedural `rest` or `doze` when no clip is assigned. The character mind's idle policy settles her in after 120 s of active idle, and the director sits her or rests her at home on its `settle` intent; Natural's `asleep` maps to sleep. A performing clip other than a gesture forces a stand, and a stance holds for at least 3 s.

**Code:** `packages/motion-driver-humanoid/src/types/index.ts` `BodyIntent` (`stance`); `packages/motion-driver-humanoid/src/performance/contracts.ts` `BodyRest`; `packages/motion-driver-humanoid/src/director/index.ts` `STANCE_MIN_DWELL_MS`, `IDLE_TO_SIT_MS`; `packages/stage-ui-mmd/src/composables/mmd/stance.ts` `MMDStanceDirector`.
**Not to be confused with:** posture, Natural's continuous pose; the `shift-stance` idle activity, a weight shift while standing; and [foot placement](#foot-placement), where the feet stand.
**Avoid:** "pose" or "state" for a stance.

### State registry

The one list of every piece of persisted renderer state. Each registration names its owner, the files that write it, its persistence tier, its locations in browser storage, and an optional owner reset. No two registrations claim the same storage, and a browser test fails when creating or resetting the owners writes storage that no registration owns.

**Code:** `packages/stage-ui/src/persistence/state-registry.ts` `stateRegistry`, `StateRegistration`, `resetRegisteredState`.
**Not to be confused with:** the main-process files, which `setupStoredData` and `setupWindowHistory` delete.
**Avoid:** "storage keys list", "persistence manifest".

### Stimulus

The `performer` stimulus sets the newest stage declaration in fast state and is replayed after a reset. The `behavior` stimulus similarly replays the user's idle, touch, and chat permissions; it does not persist state or send a settings proposal.

An observation the character mind answers. Alongside declaration and behavior updates, the core accepts: `emotion` (an ACT emotion, a tool call, or a devtools pulse, with a nominal strength already scaled by the card's expressiveness), `expression-request` (the model named an entry; the conductor reads the entry's lease and primary emotion mapping, so the mind needs no catalog), `expression-clear`, `touch` (a `TouchReport` from a scene: a poke with its point, a pet start, a pet end, or a pet cancellation from cleanup, with what the leader's voice channel shows of it, or `null`), `voice-outcome` (what became of a `speak` intent, named by its `turnId`), `voice-tick` (the situation store's 2 s tick, with a `VoiceView` and `forceTiming`), `user-turn` (the user sent a turn), `voice-request` (a widget or plugin asks her to speak, with its topic, supplement, and timeout), `presence` (the resolver's `away` changed or a desktop wake appeared), `screen-change` (the screen content changed sharply), `idle` (Natural's idle reports: its view, and the starts, ends, and refusals of the orders it was given), `idle-wake` (the `MindHost` wake at `nextIdleWakeAt`), `idle-play` (a requested idle act), `music` (the music detector's edge: whether she hears music from now on), `cursor` (a `CursorReport` from the reporting Natural performer: a notice it could start, with the cursor's band and what made it possible), `interaction` (the user dragged her and let go; `source` is `drag`), `chat` (the user typed and sent a message, `cue: 'sent'` with its word count and never its text, or the host's chat unfolded, `cue: 'unfold'`), and `cue-gesture` (an ACT or devtools cue gesture, with its kind, count, source, and the ACT reply's `turnId`).

**Code:** `packages/character-mind/src/types.ts` `MindStimulus`, `TouchReport`; sent by `packages/stage-ui/src/composables/performance/use-stage-performance-conductor.ts` `StagePerformanceConductor` (`emotion`, `expression`, `clearExpression`, `touch`, `desktop`, `idleReport`, `idlePlay`, `cursor`, `interaction`, `chat`, `gesture`); `idle-wake` comes from `MindHost`, and `music` from `useCharacterMindStore`, `music` through `packages/stage-ui/src/composables/performance/mind-music.ts` `MindMusic`; the voice stimuli come from `packages/stage-ui/src/stores/situation/index.ts` `useSituationStore` through `VoicePort` `connect`, to which `packages/stage-ui/src/stores/character-mind.ts` `useCharacterMindStore` connects.
**Not to be confused with:** an affect signal, which is the decider's input and carries what the mind already decided.
**Avoid:** "event" alone, "trigger".

### Support

Whether a foot carries weight at its [foot placement](#foot-placement). A foot is loaded while its contact weight is full, foot contact is on and no step moves it. A loaded foot loses its support when the hip stands farther from the ankle target than the leg reaches, so the ankle leaves the target. Foot contact lowers the pelvis to prevent that, by at most 6% of the leg's length. The ankle and its pivot are bones: a still pivot does not show that the drawn shoe touches the floor.

**Code:** `packages/motion-driver-humanoid/src/foot-contact/index.ts` `createFootContact` (`step`, `reachPosed`), `POSED_REACH_SHARE`; `packages/stage-ui-mmd/src/composables/mmd/body/feet.ts` `MMDFootContact` (`seat`, `measure`).
**Not to be confused with:** a [stance](#stance); and the gait's and the performer's `support` number, the side her weight leans to, positive for the right foot.

### Synced settings document

The persistence tier for one feature's user-facing settings: one Valibot-validated document in a synced Pinia store, persisted privately to localStorage, whose `update` and `reset` actions are leader-routed so followers never write storage. Each stored field is validated on its own, so an invalid field falls back to its default while valid siblings survive.

**Code:** `packages/stage-shared/src/composables/use-settings-document/index.ts` `useSettingsDocument`, `SettingsDocument`; examples `packages/stage-ui-live2d/src/composables/live2d/natural-settings.ts` `Live2DNaturalSettings`, `packages/stage-ui-mmd/src/stores/natural-settings.ts` `MMDNaturalSettings`, and `packages/stage-ui/src/features/performance/settings.ts` `useExpressionPerformanceSettings`.
**Not to be confused with:** synced Pinia memory (runtime state replicated but not persisted) and plain refs such as `useProfileSetting`, a tier closed to new state.
**Avoid:** "settings store" for the document (a store may hold other state too).

### Touch reaction

Under the Natural driver, the one response that the character mind decides for a poke or pet when touch reactions are enabled. The scene classifies the touch, reports it as a `TouchReport`, and shows nothing until the conductor hands it the mind's intents. The response has up to four parts, each with its own pacing in the mind's state: Natural's body and face response every time (a poke nudge, surprise, and glance; the pet face and a pet gaze override; on MMD a body reaction from the performer), a mood dose to Natural's mood, a moment expression on Live2D for a poke and a finished pet, and a spoken line (`pet-soft` or `poke-protest`) when the reaction policy decides one and the leader's voice channel can take it. Under Universal and MAGIC, upstream's touch system answers instead: an additive head and body reaction, the model's own touch motion group on a tap, and an avatar touch notify that lets her speak through the gate.

**Code:** `packages/stage-ui-live2d/src/composables/live2d/touch.ts` `createLive2DTouchReaction` (Universal and MAGIC); `packages/motion-driver-natural/src/touch.ts` `NaturalPetLayer`; `packages/motion-driver-natural/src/touch-gestures.ts` `NaturalTouchGestures`; `packages/stage-ui-mmd/src/composables/mmd/touch/touch.ts` `MMDTouch`; `packages/character-mind/src/touch.ts` `answerTouch`; `packages/character-mind/src/types.ts` `TouchReport`, `TouchReactionIntent`; `packages/stage-ui/src/composables/performance/use-stage-performance-conductor.ts` `StagePerformanceConductor` (`touch`); `packages/stage-ui/src/stores/situation/index.ts` `useSituationStore` (`observeTouch`, `speak`); `packages/stage-shared/src/expression-performance/touch-affect.ts` `touchAffect`; `packages/stage-shared/src/situation/reaction-policy.ts` `reactionPolicy`, `ReactionKind`; `packages/motion-driver-humanoid/src/performance/contracts.ts` `BodyReactionKind`.
**Not to be confused with:** a reaction episode (see Reaction), which comes from the character mind; and a desktop reaction.
**Avoid:** "touch response" for one part without naming it.

### Universal

The Live2D motion driver inherited from upstream: it plays the model's own motion groups, idle eye movement, and mouse tracking, and it answers a tap or a pat with upstream's touch reaction. The conductor sends it motion groups for emotions, as it does MAGIC.

**Code:** `packages/stage-ui-live2d/src/composables/live2d/live2d.ts` `Live2DMotionDriver` (value `'universal'`).
**Not to be confused with:** classic, the MMD driver that plays clips without Natural.
**Avoid:** "default driver", "legacy driver".

### Voice policy

The part of the character mind that decides when she speaks unasked. It runs inside `step`, on the mind's clock and its seeded random source, under every driver. On each `voice-tick` from the situation store, and on a `voice-request`, it restores the gate memory of a new run, laying the run's user slice and her pacing from the slow state over a promotion, and evaluates the urge gate; a fire yields one `speak` intent with a `reach-out` line. It also rolls the spoken touch line, and it defers widget reactions: a `voice-request` waits until nobody is busy, then yields a `speak` with a `widget` line, and a deadline yields `drop` or `cancel`. A waiting request goes before a reach-out. A reach-out, a widget line, and a touch line share one open line, which stays open until its `voice-outcome`. A spoken touch line, a spoken widget line, and a user turn update the gate memory. After each step that changes it, the mind publishes the gate memory; the store keeps it as a read model and saves the user's slice, and the mind keeps her pacing in `MindState.slow`.

**Code:** `packages/character-mind/src/voice.ts` `answerVoiceTick`, `answerVoiceRequest`, `answerVoiceOutcome`, `answerUserTurn`, `nextVoiceWakeAt`, `WIDGET_START_WAIT_MS`, `WIDGET_DEADLINE_MARGIN_MS`; `packages/character-mind/src/types.ts` `MindVoiceState`, `VoiceView`, `VoiceLine`; port `packages/stage-ui/src/composables/performance/mind-voice.ts` `VoicePort`, `MindVoice`.
**Not to be confused with:** the urge gate's and the reaction policy's pure rules in `packages/stage-shared/src/situation`, which the voice policy calls; and the situation store, which ticks the policy and runs its lines.
**Avoid:** "voice", "TTS policy", "speech policy".

### Voice room

What one window knows of the voice host: the responses it speaks, whether the user speaks into its microphone or speech-to-text still finishes their input, and whether the host is connected. Each window keeps one, with one subscription to the speech bus and one watch of the Web Lock that the host holds while connected. A host whose window crashes sends nothing more, so the room learns that it ended when its lock is released, and drops what it reported. A new host connection replaces the previous one and clears nothing.

**Code:** `packages/stage-ui/src/stores/voice-room.ts` `useVoiceRoomStore`, `VoiceRoomHost`; host side `packages/stage-ui/src/stores/voice.ts` `connectOutput`.
**Not to be confused with:** the voice host itself, the window whose `useVoiceStore` connected its output; and the voice controls (`useVoiceControlsStore`), which send input and message commands to the host.
**Avoid:** "voice bus", "voice mirror".

### Web host

The fork's browser app, built for a phone and kept apart from upstream's retired web app. It holds one test page so far, which plays a Live2D model from a file on the device and shows the frame rate. The [web host ADR](../adr/2026-12-24-web-host-and-demo-mode.md) records what it will hold.

**Code:** `apps/stage-web-host/src/phone-test.vue`; `apps/stage-web-host/src/frame-meter.ts` `createFrameMeter`.
**Not to be confused with:** the [stage host](#stage-host), which is the Electron window; the host in host capabilities, which is the desktop platform and session; and upstream's web app, stage-web, which stays retired and is not in this repository.
**Avoid:** "web app", "Stage Web", "mobile app".

### Widget reaction

A spoken reaction that a plugin or widget asks for with a [Spark Notify](#spark-notify). It reaches the character mind as a `voice-request` stimulus, served only by the leader. The [voice policy](#voice-policy) holds it until she and the user are quiet, then yields a `speak` with a `widget` line, which runs as an unprompted turn on the `base.prompt.unprompted-widget` instruction; the model may decline with `<|SILENT|>`. A request that does not start within `WIDGET_START_WAIT_MS` is dropped, and a line not spoken by the caller's deadline is cancelled. The caller always gets a `ChatUnpromptedResult`, and the widget gets the spoken text or its fallback.

**Code:** `packages/stage-ui/src/stores/mods/api/context-bridge.ts` `useContextBridgeStore` (`performSparkNotifyReaction`); `packages/stage-ui/src/stores/situation/index.ts` `useSituationStore` (`requestVoice`, `cancel`, `drop`); `packages/character-mind/src/voice.ts` `answerVoiceRequest`; `packages/character-mind/src/types.ts` `VoiceRequest`.
**Not to be confused with:** a reach-out, which the gate fires; a touch reaction; and a notice turn, which speaks outside the mind.
**Avoid:** "forced turn", "forced reaction".

### Word example

A run with one generator broken on purpose so that the fault one [mark](#mark) word names is plain, shown beside the unbroken run of the same scenario, seed and model. It teaches the owner what the word looks like. Its recipe names a fault of the headless runner, a QA-only override that only `qa:motion3d run --fault` applies, so the example can be made again on a later commit. It is not review material: the review store lists it apart from scenes and fix reviews and takes no mark, rating or answer for it.

**Code:** `packages/qa-tools/src/t2-3d/runner/faults.ts` `MOTION3D_FAULTS`; `packages/lab-tools/src/t2-3d/review/word-examples.ts` `WORD_EXAMPLES`; `packages/lab-tools/src/t2-3d/review/store.ts` `ExampleSchema`; `apps/motion-review/src/page/word-help.vue` shows them.
**Not to be confused with:** a [fix review](#fix-review), which shows a real fix and asks the owner about it; and a labelled fault case of `lab:motion3d inject`, which edits a stored trace to test a report.
**Avoid:** "demo", "bad example".

### Worst first

The order in which the generated motion of a scene (the stand, the walk, the talk) is fixed while the owner rates it "not there". The owner watches the whole motion, with a [reference recording](#reference-recording) beside it where one exists, and marks the worst thing about it: the moment, the body part, and one plain word if one fits. An agent fixes only the top of the scene's list, by refitting that generator to human capture or by changing its form. The owner then watches the whole motion before and after the fix and says whether the fault is gone and whether anything got worse. Each entry of a worst-first list is one GitHub issue.

A generator's hand-tuned constants stay as they are until it reaches the top of a list. From then on its numbers come from a committed fit.

**Code:** none yet. The rule is in the [generated motion ADR](../adr/2026-12-05-generated-motion.md) and its [spec](https://github.com/lschneiderny/airi/issues/174).
**Avoid:** judging one aspect, such as an arm swing, while another fault is glaring.

## Conflicting usages

- **Gate.** The [situational presence ADR](../adr/2026-10-19-situational-presence.md) describes an "opportunity gate" with `evaluateGate`, `promotionGateMemory`, and `visibilityRegainGateMemory`. That section is superseded: the code exports `evaluateUrgeGate`, `promotionUrgeMemory`, and `visibilityRegainUrgeMemory` from `packages/stage-shared/src/situation/urge-gate.ts`. Comments in `packages/stage-ui/src/stores/situation/index.ts`, `packages/stage-ui/src/stores/situation/sensors/notify.ts`, and `packages/stage-ui/src/features/situation/settings.ts` still say "opportunity gate", and `packages/stage-ui/src/stores/devtools/situation-observability.ts` keeps a devtools function named `evaluateGate` that asks the leader for the urge-gate evaluation. Motion tooling uses "gate" for a [motion score](#motion-score): the command `lab:motion3d gate`, its gate versions, and the [body motion quality gate ADR](../adr/2026-11-11-body-motion-quality-gate.md); none of them gates landing. `pnpm verify --gate` is the upstream-sync check.
- **Character state layers.** The [layered character state ADR](../adr/2026-11-03-layered-character-state.md) names four layers: moment, mood, temperament, relationship. The stored record `CharacterStateRecordV1` holds three; the moment layer is Natural's `NaturalMood`, which lives in `packages/motion-driver-natural` and is not part of the character state.
- **Mood.** `MoodState` in `packages/stage-shared/src/character-state/types.ts` (valence, energy, tension; hours) and `NaturalMood` in `packages/motion-driver-natural/src/mood.ts` (valence, arousal, tension; seconds) are different models under the same word.
- **Energy.** The mood axis `energy` (`MoodAxes`, `NaturalIdleDrive`) and `NaturalPerformanceEnergy` in `packages/motion-driver-natural/src/energy.ts` (mode-driven motion scales plus the user's energy setting) share the word but not the meaning.
- **Drive.** The [idle agency ADR](../adr/2026-11-12-idle-agency.md) gives `NaturalIdleDrive` eight fields, including a sleep permission the code no longer has. The code has six required fields and adds the optional `body`, `unreachable`, and `errands`. The producer type `IdleDrive` in `packages/stage-shared/src/character-state/types.ts` has only the first five.
- **Reaction.** `ReactionEpisode` (expression performance), `ReactionKind` (spoken touch reactions), and `BodyReactionKind` (MMD body response) are three unrelated meanings. Name the one you mean.
- **Performer.** The [expression performance ADR](../adr/2026-10-18-expression-performance.md) calls the Live2D expression store "the Live2D performer". The [whole-body performer ADR](../adr/2026-11-11-whole-body-performer.md) and the code use "performer" for the MMD body synthesizer (`createBodyPerformer`, `MMDBodyPerformer`), and the expression code names only `EmotionHoldPerformer`, which both renderers share.
- **Clip.** MMD animation clips (`ClipKind`), speech clips (`SpeechClip`), audio playback clips (`PlaybackClip` in `packages/pipelines-audio/src/playback.ts`), the internal timeline of an idle activity in `NaturalIdleActivities`, and the [change clip](#change-clip) a pull request carries all use "clip".
- **Live2D clip.** The Live2D code also says "clip" for the playback of an SDK motion group: `getClipOwnedIds` in `packages/stage-ui-live2d/src/composables/live2d/motion-manager.ts` and `clipResidual` in `packages/stage-ui-live2d/src/composables/live2d/natural-motion-adapter.ts`. That is not the glossary Clip, which is an imported MMD animation.
- **Presence.** The ADR title "situational presence" names the whole feature, while the code's `PresenceState` is only the user's here, idle, away, or unknown reading. The presence bubble and the presence notice are separate UI features.
- **Host.** "Host" means the platform and desktop session in `HostCapabilities` (`HostId`), the Electron window mode in `StageHostMode`, a settings-panel injection in `packages/stage-ui/src/components/scenarios/settings/model-settings/desktop-stage.ts` (`DesktopStageHost`), and the caller that mounts an MMD stage, the scene or the headless runner (`MMDHostWorld`, `MMDHostStageId`, the stage assembly's inputs). The voice host is a window, and the [speech output host](#speech-output-host) is a module of the stage in it.
- **Classic.** "Classic" names the MMD motion driver (`MMDMotionDriver` value `'classic'`), and the Stage host entry and the [full-screen stage ADR](../adr/2026-10-31-fullscreen-stage-and-locomotion.md) also call the `window` stage host "the classic window".
- **Gesture.** An MMD clip kind (`ClipKind` and `BodyActionKind` value `'gesture'`), Natural's emotion gestures (`GestureKind` in `packages/motion-driver-natural/src/emotions.ts`), and the gesture field of an ACT cue are three different things.
- **Presence bubble.** The [presence bubble ADR](../adr/2026-09-24-presence-bubble-in-canvas.md) describes an unread state shown after a turn ends with the chat window hidden. In the code, only the devtools override in `useSettingsPresenceBubble` sets `unreadCount`; the real state shows thinking only.
- **Overflow policy.** `OverflowPolicy` in `packages/stage-shared/src/stage-contract/compose.ts` (prompt segment budgets) and `OverflowPolicy` in `packages/pipelines-audio/src/managers/playback-manager.ts` (audio playback queueing) share a name.
- **Touch.** Two touch systems share the word. The fork's touch reaction (`NaturalTouchGestures`, pokes and pets) runs under Natural, and upstream's (`createLive2DTouchGestureTracker`, taps and pats) runs under Universal and MAGIC. A poke and a tap, and a pet and a pat, are the same pointer gestures under different names.
- **Expression.** The fork's Live2D expression store (`useExpressionStore`) and upstream's Live2D context expressions (`createLive2D` in `packages/stage-ui-live2d/src/contexts/live2d.ts`), which a card's avatar model enables, both apply expressions to one model. The glossary's expression performer is the fork's store.
- **Task.** A background task (`ChatSessionTask`) is a recipe run. A notebook task in `useCharacterNotebookStore` is a reminder with a due time. They are unrelated.
- **Notice and notify.** A notice is a stored chat message about finished background work. A Spark Notify is a protocol event that enters the situation. The host notice settings (`useHostNoticeSettings`) are about a third thing, the banner on missing host signals.
- **Stage and scene.** The mind's host and this glossary call a mounted renderer a [stage](#stage) (`MindStage`). The conductor calls the same thing a scene (`StagePerformanceScene`), a [scene handle](#scene-handle) gives access to the selected renderer even while no stage is attached, the Vue components that render a model live under `components/scenes/`, and a [scene session](#scene-session) is a chat bound to an external scene such as a Discord channel.
- **Settle.** The [idle settle](#idle-settle) is the mind settling her in after a long idle (the `settle` intent). A held arm form's settle share moves the arm toward its [settled key](#settled-key), and a ready hand's sinking and a retracting arm's homing (`ArmTrack.sinking`, `ArmTrack.homing`) and the `RISE.settle` wait are about an arm coming to rest. `MUSIC_SETTLE_MS` is how long beats must run before they count as music.
- **Hold.** The [emotion hold](#emotion-hold) keeps an emotion on her face and posture. A [held arm form](#held-arm-form) keeps an arm in place. A speech phrase holds her body channels while its hands gesture (the phrase hold in `gestures.ts`). A slot lease's `until: 'hold'`, an idle errand's `holdSeconds`, and a chat read's hold are durations, not holds of their own.
