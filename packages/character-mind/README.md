# Character Mind

The pure core of the character mind and its thin shell. The mind receives stimuli and answers each with intents on channels; the stage's performers realise the intents. The design is recorded in [the character mind ADR](../../docs/ai/adr/2026-11-17-character-mind-direction.md).

## Usage

```ts
import { CharacterMind } from '@proj-airi/character-mind'

const mind = new CharacterMind({ seed: 41 })
mind.receive({ kind: 'performer', capabilities })
const stop = mind.onStep(({ atMs, intents, refusals }) => console.info(atMs, intents, refusals))
const intents = mind.receive({ kind: 'emotion', source: 'act', emotion: 'happy', nominal: 0.6, turnId, settings })
```

- `step(state, stimuli, nowMs, rng)` is the core. It is a pure function over `MindState`, which is plain JSON. `nowMs` is epoch milliseconds and must not run backwards between calls.
- `CharacterMind` is the shell. It owns the clock, the random source, and the state, and it never passes the core an earlier time than the last one. It persists nothing itself: the host saves `state.slow` (`MindSlowState`, her pacing memory) and hands it back through the `slow` option or `reset(slow)`, which starts the state over from `initialMindState(slow)` and keeps the random stream and the monotonic clock. `onStep` listeners see every step in order: a step that a listener causes reaches every listener after the step that caused it.
- `seededRandom(seed)` is the shell's random source: the same seed gives the same draws.
- The package entry exports only what other packages use: the shell, `MindHost`, and the state, stimulus, and intent types and constants they name. `step`, the per-stimulus answers, `initialMindState`, and `seededRandom` stay internal; the package's own tests import them from their modules.

### Capabilities and refusals

The newest attached stage declares `PerformerCapabilities` through a `performer`
stimulus. Fast state starts at `NO_CAPABILITIES`; the host replays the declaration
after each reset and when the stage or its driver changes. Voice remains
permitted without a performer. Random policies refuse before drawing or changing
episode state; deterministic mixed answers retain their permitted channels.
`step` and `MindStep` report `refusals`, naming the stimulus sequence (`cause`),
intent kind, and reason: `undeclared` for a channel the stage does not declare,
and `disabled` for an `idle-play` while idle activities are off, so the devtools
lab can show why a request plays nothing. Refusals are observer data only.

### Behavior permissions

The `behavior` stimulus carries `idleActivities`, `touchReactions`, and
`chatAttention`. They start true in `MindState.behavior`, remain fast state,
and are replayed by the host after every reset. Idle off makes reported views
dormant and decides no act, errand, or sleep, independently of the performer.
Touch off produces no touch intent or draw; withdrawing permission closes an
open pet without a dose. Chat attention off produces neither `chat-read` nor
chat `attend`. Cursor tracking remains a continuous performer permission.
Emotion behavior travels in each stimulus under its character profile;
speaking rules travel in the situation's `VoiceView`.

### Stimuli and intents

| Stimulus | Intents |
| --- | --- |
| `performer` | None. Sets the declaration before any idle decision; without posture, idle is dormant. |
| `behavior` | None. Sets decision permissions before any due idle decision; idle off makes the view dormant. |
| `emotion` | `face`: `emotion`, with the episode and its hold, when the emotion starts or escalates an episode. `release` with scope `neutral` when a neutral resets the reaction state. Nothing for a repeat that does neither. |
| `expression-request` | `face`: `entry`. With an emotion mapping and held emotions on, it carries a hold for the entry's lease, and the episode when the request started one. |
| `expression-clear` | `face`: `release` with the named slot as its scope, or scope `all` and a hold release when no slot is named. |
| `touch` | With touch reactions enabled, one response, decided together. `posture`: `touch-reaction` for every touch, a poke at its point or a pet `start` or `end`, and `mood` when `touchAffect` returns a dose. `face`: `moment` (`poked` or `petted`) for a poke and a finished pet. `voice`: `speak` when `reactionPolicy` decides a line, with no `cue`: her body already answered the touch. `body`: `attend` for a poke and a pet start, after the others (see below). |
| `voice-tick` | In the order posture, voice: `cue` `about-to-speak` and `speak` with a `reach-out` line when the urge gate fires. A new `run.id` first restores the gate memory: a promotion with `run.user` (the user's floor, hourly-cap fires, and ritual day) and `slow.pacing` laid over it and normalized (`restoreGateMemory`). A shown edge eases her in (`visibilityRegainUrgeMemory`). Widget deadlines and requests come first (see below). The gate skips while a line is open, a widget request waits, or `unpromptedPending` is set. |
| `voice-outcome` | `posture`: `cue` `let-go` when she declined a reach-out or a widget line; otherwise none. It settles the line named by `turnId` and closes it. A touch line (`reaction:<eventId>`) settles its pending attempt; a `spoken` one always starts the refractory and the gate's floor. A widget line's `spoken` starts the gate's floor (`recordExternalSpeech`) and never counts as an unanswered opening. A reach-out applies its outcome to the gate (`recordUrgeFireOutcome`); `refused` restores the gate fields of before the fire, with its draws spent. A reach-out that opened in an earlier run only starts the floor when spoken, because the restore replaced the memory its outcome would update. |
| `voice-request` | `posture` `cue` `about-to-speak`, then `voice` `speak` with a `widget` line, at once when nobody is busy; otherwise the request waits. A new `run.id` first restores the gate memory, and deadlines are handled first, as at a tick. |
| `user-turn` | None. `recordUrgeUserTurn` at the mind's clock: unanswered openings become damping, and an armed double text clears. |
| `presence` | One response, in the order posture, face, voice, body. A desktop wake: `posture` `desktop-reaction` `wake` and `voice` `observe-wake`. A return: `posture` `wake` (unless the wake reaction already rouses her), `face` `moment` `welcome-back`, and `voice` `observe-return`. Away turning true opens the span. Each away edge yields one `body` `away` intent with the new boolean; repeated readings yield none. |
| `screen-change` | `posture`: `desktop-reaction` `screen-change`, unless one was stamped less than `SCREEN_CHANGE_REFRACTORY_MS` (10 s) ago or a desktop wake is in the same `step` call. |
| `idle` | `posture`: `idle-act` or `idle-errand` when the idle schedule decides at the current time after the reports are applied (see below). |
| `idle-wake` | Nothing of its own. Like every stimulus, it first brings the idle clock up to `nowMs`, which can yield `posture` `idle-act` or `idle-errand`. |
| `idle-play` | With idle activities enabled, `posture`: `idle-act` with `requested: true`, at once. With them off, no intent and an `idle-act` refusal with reason `disabled`. |
| `music` | None, and no draw. It sets `MindState.music.playing`, fast state that a reset clears. While it is true the idle schedule may draw the groove, the `sway` act (`IdleContext` `music`). Like every stimulus, it first brings the idle clock up to `nowMs` under the old value. A `music` stimulus before the first `idle` report leaves the idle stream's seed unchanged. |
| `cursor` | `gaze`: `cursor-episode` for the report's `requestId`, at once: whether she engages, the interest span, the notice dwell, and the cooldown (see below). |
| `interaction` | `body`: `attend`, at once, for a drag release (`source: 'drag'`). |
| `chat` | With chat attention enabled, a typed send (`cue: 'sent'`, with its word count): `gaze` `chat-read` with the words, then `body` `attend`. A chat that unfolds (`cue: 'unfold'`): `gaze` `chat-read` with 0 words, then `body` `attend` targeting `chat` with `attendCause: 'chat-unfold'`. No draw; the performer draws the read's delay and hold and drops it without a chat target or while she talks. |
| `cue-gesture` | One `posture` `gesture` intent of the requested kind and count, without a draw. ACT cues name their reply with `turnId`; devtools requests take the same path. The conductor steps the mind under every driver and dispatches the intent only under Natural; the performer queues or refuses it when a running cue holds its channels. |

A scene reports a touch as a `TouchReport`: a poke with its region and a point relative to that region, a pet start, a pet end with its duration, or a pet cancellation. A cancellation comes from cleanup, such as a model swap, pause, touch-off, or driver change; the mind answers it only by ending a pet it granted, with no dose, moment, attend, draw, or line. The `touch` stimulus adds the settings and a `TouchVoiceView`, which is what the voice channel shows of the touch the situation just recorded. Without a view (a pet start, a follower window, no running gate) the mind decides no line and leaves its voice state untouched. The caller runs a `speak` intent and returns what became of it as a `voice-outcome` with the intent's `turnId`.

### The voice policy

`voice.ts` decides when she speaks unasked: spoken touch reactions and reach-outs of the urge gate. The gate's rules stay in `@proj-airi/stage-shared/situation`; the mind composes them on its own clock and source. The store builds a `VoiceView` for every tick and keeps the user's slice of the gate memory: the mind publishes its gate memory, and the store carries that slice in `VoiceRun.user` and saves it. After each answer that changes the gate memory, the core sets `slow.pacing` to `pacingMemoryOf(gate)` when a field differs and keeps the object otherwise, so the host can tell a change by identity; a null pacing stays null while the gate holds none. A touch line and a reach-out share one line slot, `MindVoiceState.line`, because chat runs one unprompted turn at a time. While it holds a line the gate skips; a touch line decided while a reach-out holds the slot leaves the slot alone, and chat refuses it.

Widget and plugin turns arrive as `voice-request` stimuli and wait in `MindVoiceState.requests`, oldest first. A request starts only when nobody is busy: `userSpeaking` is not `false`, `userTyping`, `characterSpeaking`, `generating`, `queued > 0`, `unpromptedPending`, or an open line all hold it. The gate's hard holds and settings do not apply. Then the mind yields `speak` with a `widget` line and opens the line with `speakBy`. At each tick and request the deadlines come first: a request still waiting at `startBy` (`WIDGET_START_WAIT_MS`, 20 s, after the request) yields `drop`, and a widget line still open at `speakBy` (the caller's `timeoutMs` less `WIDGET_DEADLINE_MARGIN_MS`) yields `cancel` and closes. A waiting request goes before a reach-out: the gate skips while one waits, and the waiting topics are the only topics held from the gate (`UrgeGateInput.heldTopics`). `nextVoiceWakeAt(voice)` returns the earliest deadline; `MindVoice` in `stage-ui` publishes it as `wakeAtMs` after each step, and the situation store ticks the mind then.

### The idle policy

`idle.ts` decides when she starts an idle act or an idle errand, which one, when she falls asleep while the user is away, and the stretch or yawn after a long sleep. The rules stay in `@proj-airi/motion-driver-natural/idle-schedule`, the package's one runtime dependency besides `stage-shared`; the mind imports only `/idle-schedule`, `/idle-errands`, and `/cursor-notice`, and types from `/idle-activities`. Natural's performer sends `IdleReport`s in an `idle` stimulus: its `view` (drive, mode, away, blocked, settled, what runs), and the edges `started`, `ended`, `refused`, `errand-started`, and `errand-ended`. `MindState.idle` keeps the view, the schedule, and `activeSeconds`, the mind's clock counted only while the view is `active`.

- Before every stimulus the idle clock catches up to `nowMs` and the schedule runs in pieces that end at its deadlines, so a hazard crossing lands exactly on its deadline and each decision is taken at its own time. `nextIdleWakeAt(idle)` returns the next deadline in epoch milliseconds, or null while no active view reports, while nothing is due, or while an intent waits. `MindHost` arms one wake at it through the scheduler its host gives it and sends `idle-wake`: in the app a timer of `useCharacterMindStore`, in the headless MMD runner the frame loop before each advance.
- A decided intent waits in `pending` until the performer reports it `started` (or `errand-started`) or `refused`; no other decision is taken meanwhile. A refusal spends the fire.
- Idle off makes every reported view dormant, and a view with no drive is dormant: it clears the follow-up, the away run, and `pending`, and the policy decides nothing.
- Each act carries a 32-bit `seed`, drawn after the decision's own draws, from which the performer draws its shape.
- `idleOrderOf(intent)` turns an `idle-act` or `idle-errand` intent (`MindIdleIntent`) into the `IdleOrder` that Natural's `idle` performs.
- The policy draws from its own stream, `MindIdleState.random`, seeded by one draw of `rng` at the first `idle` or `idle-play` stimulus. The idle draws therefore do not depend on how often the other channels draw.

### Cursor attention

`attention.ts` decides each cursor episode. The reporting Natural performer sends a `CursorReport` in a `cursor` stimulus when a notice is possible: its `requestId`, the cursor's band (`near`, `medium`, or `far`), and the opportunity. `answerCursor` draws the episode with `drawCursorEpisode` from `@proj-airi/motion-driver-natural/cursor-notice`, on its own stream, `MindState.attention.random`, which one draw of `rng` seeds at the first `cursor` stimulus. The policy keeps no other cursor state: the performer drops an order it no longer awaits, which costs only its draw.

`attention.ts` also decides when she attends to her user. A poke and a pet start (`answerTouch`), a drag release (`answerInteraction`), and a sent message (`answerChat`) yield one `body` `attend` with `target: 'cursor'`, `attendCause` of `touch`, `drag`, or `chat-send`, and `windowMs: ATTEND_WINDOW_MS` (60 s). An unfolded chat yields `target: 'chat'` and `attendCause: 'chat-unfold'`, with no cursor window; a pet end yields none. Nothing is drawn. The numeric `cause` still correlates the stimulus. The MMD inbox counts these intents for clip endings and chat approaches and stamps the cursor window on the next director frame. The conductor dispatches attends only under Natural; classic receives none.

### Return and desktop events

A **return** is the end of an away span: a `presence` stimulus with `away: false` after one with `away: true`. The mind opens the span at the step's `nowMs` and keeps it in `MindState.presence`. A desktop wake (`wake` set, `unlock` or `resume`) while she is still away keeps the span open; the later return still gets its response. `observe-wake` carries the open span at the wake time as `awayMs`, or null when no span was open, and `observe-return` carries the whole span. The voice channel decides whether she says anything about either.

The body `away` intent reaches the MMD director only under Natural. `MindHost` seeds a newly attached scene, or one returning to Natural, from `MindState.presence.away`; classic keeps the director away input false. The resolver's mode remains continuous world state.

The `wake` intent is idempotent: the performer ends idle sleep with it and ignores it otherwise, so the mind need not know she sleeps. A desktop wake does not stamp the screen-change refractory, and screen changes while she is away still react.

The mind decides the emotion, its strength, its hold, and the reason. It reads no catalog: the caller reads a named entry's lease and primary emotion mapping from the catalog of the rendered model and sends them with the request. Which entries show an emotion stays with each performer.

Every stimulus advances `MindState.seq`. An intent's `cause` is the sequence number of the stimulus it answers, and its `id` is unique within one mind.

Every draw comes from `rng`, in the order of the stimuli: one for the jitter of each new emotion episode, one for each spoken touch reaction that reaches its roll, one for the threshold of a gate run restored by promotion, five for each gate fire (and a `no-topic` hold), one that seeds the idle stream, and one that seeds the attention stream. A refused fire keeps its draws spent. `MindState` holds no random source, so a replay needs the same state and the same draws.

`nowMs` reaches `reactionPolicy` as milliseconds and `touchAffect` and `acceptReaction` as seconds (`nowMs / 1000`). Everything in `MindState` but `slow` is fast state: it is not saved, so the pacing of touch doses and spoken reactions, the urge, and its threshold start over with every mind and every reset.

### Hosting the mind

`MindHost` (`host.ts`) hosts one mind for the stages that perform it, in the app (`useCharacterMindStore`) and in the headless MMD runner alike. It reads no framework, clock, or timer of its own: the host passes a `MindWakeScheduler` that arms one wake and returns its cancel.

```ts
const host = new MindHost(mind, (atMs, wake) => {
  const timer = setTimeout(wake, Math.max(0, atMs - Date.now()))
  return () => clearTimeout(timer)
})
const handle = host.attach({ capabilities, perform, seed, beat })
handle.report(idleReports)
handle.sync({ reseed: true })
host.reset(slow, [musicStimulus])
```

- Callers still step the mind with `mind.receive` and perform the intents that answer their own stimulus. The host listens to every step and hands each `cue` to the newest stage and each `idle-act`, `idle-errand`, `settle`, and `refractory` to every stage, whoever caused the step. `MIND_STAGE_ROUTES` is the one list of these kinds and their routes: `MindStageIntent` derives from it, and a caller skips the kinds `isMindStageIntent` names, because the host performs them.
- The mind hears the newest stage's capabilities, only when they differ from `state.performer`, and only its idle reports. `newest()` returns that stage. While that stage declares no posture the mind hears the dormant view, and when posture returns it hears the stage's latest view. A newer stage that attaches, and a newest stage that detaches, hand the mind the dormant view.
- `seed` starts a stage from the mind: `away` and `refractories` for a stage with a body, `moodLevel` and `settled` for one with posture. The host seeds at attach, on `sync({ reseed: true })` after a new scene, and when a stage regains a body or posture.
- `reset(slow, replay)` resets the mind, seeds every stage `settled` and `refractories`, declares the newest capabilities, sends `replay`, re-opens an away span open at the reset, and hands the latest view to the new state.
- After every step the host arms one wake at `nextIdleWakeAt` and sends `idle-wake` when it fires.

## Checks

```bash
pnpm -F @proj-airi/character-mind exec vitest run src/step.test.ts
pnpm -F @proj-airi/character-mind typecheck
```

## When to use

Use this package for a decision about what the character does at event rate: which emotion episode starts, how strong it is, and how long it is held, how she answers a pet or a poke with her body, her mood, and her voice, how she answers the user's return and desktop events, when the urge gate lets her reach out, and when she starts an idle act or errand or falls asleep. Drive the core from tests with scripted stimuli and a seeded random source.

## When not to use

- Keep per-frame control (fixation, springs, blending) and the choice of a model's assets in the performers and their packages.
- Keep the shape, interruption, settling, and cue acceptance of idle acts in Natural; the mind only decides which act starts and when. Do not import Natural's performer: only its pure idle subpaths.
- Do not import Vue, Pinia, a store, or a renderer here, and do not read a clock or a global random source outside `mind.ts`. The `airi/character-mind-pure` lint blocks enforce both.
- Put a pure rule that the asset deciders also use in `@proj-airi/stage-shared`; the mind composes it from there.
