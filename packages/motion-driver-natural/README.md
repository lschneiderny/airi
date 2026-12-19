# Motion Driver Natural

Renderer-neutral Natural motion controller and pure motion layers.

## Usage

```ts
import { NaturalMotion } from '@proj-airi/motion-driver-natural'

const motion = new NaturalMotion({ seed: 41 })
motion.impulse(episode)
const frame = motion.advance(now, { cursor, chat, voice, performance: { state, energy: 0.5 } })
```

The root exports the controller, frame contracts, rig traits, touch regions,
emotion episodes, and speech onset detector. `./frame-types` also holds
`NaturalTouchGesture`, the touch event every renderer's classifier emits, and
`./emotion-strengths` holds the per-model emotion strength record and its
storage parser, which every Natural renderer's settings use. `./touch-gestures`
holds `NaturalTouchGestures`, the poke and pet classifier both renderers feed
with pointer samples; each renderer keeps its own hit-testing. Individual layers are available
through source subpaths, such as `@proj-airi/motion-driver-natural/gaze`.
Times are monotonic seconds; seeded inputs preserve deterministic output.

The controller is its host's one inbox. `advance(nowSeconds, input)` is its only
timed call: it steps the grid to `nowSeconds` on the inputs it holds, hands the
steps' cursor and idle reports to their listeners, then applies `input` (a
`NaturalFrameInput`) and the orders queued since the previous call, in one fixed
order, and returns the frame. So everything a host sends takes effect from the
next grid step. A field left out of `input` keeps its value, and a host may
rebuild the whole record every frame: Natural applies a `placement` or `chat`
only when it changed. Orders (`impulse`, `gesture`, `addMood`, `setMood`,
`idleCue`, `idle`, `cursorEpisode`, `beat`, `answerIdleErrand`, `wake`, `react`,
`poke`, `chatRead`, `look`) take no time; a listener may send one while
`advance` reports, and it applies in that call. The configuration setters
(`setEmotionStrengths`, `setPerformanceSettings`, `setFaceBaseline`,
`setReviewGains`, `setRigTraits`) take effect at once.

`NaturalOrders` is the view of a controller that a stage scene lends its
host: the orders the character mind decides as they are (`gesture`, `addMood`,
`setFaceBaseline`, `idleCue`, `idle`, `cursorEpisode`, `beat`, `wake`, `react`,
`chatRead`). A scene exposes it as `natural()`, so the stage's conductor sends
these orders without a forwarding method per order. The orders a scene shapes
first (an emotion episode, a touch, a held emotion, the idle drive) stay on the
scene.

`input.driving` tells the controller whether it drives the model (true until
a host says otherwise). `suspend(suspended)` is a paused or hidden stage: it
takes effect at once, and queued orders wait for the next `advance`. Either
freezes the grid. While it does not drive, the controller drops every order
it receives except an idle order, which it refuses so the mind hears an
answer, and a cursor order; it keeps a mood level until it drives again; it
plays no pet, held emotion, or idle drive; and `onIdleBehaviour` reports a
behaviour in progress as ended. `endIdleBehaviour()` ends it for a host that
stops advancing the controller.

`input.expressionTilt` composes a frame-local head offset in normalized
units, with an explicit weight. It also adjusts the eye compensation for that
offset. The input never changes the seeded processes or the body intent and
disappears on the next call without it.
`EXPRESSION_TILT_WEIGHT` is 0: Live2D declares ownership of expression tilts
without changing its rendered motion. A positive weight is future motion tuning.

The layers are blink, breath, gaze, posture, body, face and face hints,
impulses, hold, gestures, cue gestures, mood and mood modulation, energy,
cursor attention, placement, speech emphasis, pending actions, touch, idle
activities, and pep's sway and closed-eye smile. Each layer that draws does so from
its own seeded stream, so a change in one layer does not reshuffle another.
Cursor attention draws nothing: it plays the episodes the character mind draws.
The controller advances every layer on a fixed 120 Hz grid and interpolates
between grid states, so the frame rate does not change the motion.

`setRigTraits` tells the controller which body axes the rig's physics derives
from the head. It reports those axes as `null`. While any axis is derived, it
also smooths the idle posture term with `HungBodySmoothing` (two low-passes of
0.12 s), because on such a rig every start and reversal of the head rings
through the parts that hang from it. Gestures, reactions, emphasis, the pet
tilt and idle acts are added after the smoothing. The trait draws nothing, so
every other layer is unchanged, and a rig without the trait is unchanged.

Desktop events reach the controller as orders, like pokes.
`motion.react('wake' | 'screen-change')` starts a desktop reaction: `wake`
lifts the head, glances at the camera, and rouses her from sleep with a start;
`screen-change` glances at the screen. `motion.wake()` ends a sleep with the
gentle wake (the eyes reach the camera as the lids open), even while the user
is still away; awake, she ignores it, so a caller may send it on every return.
The `performance` input starts no reaction, and `away` turning false does not end a sleep: only `wake`, or a
`react('wake')` or a touch with a start, does.

Every held glance goes through one gaze arbiter in `NaturalGazeLayer`
(`./gaze`). A caller passes `glance({ source, point, hold }, at)` with a
`GlanceSource`; `GLANCE_PRIORITY` ranks it (a touch, then a wake, then a chat
read or an idle voice cue, then look tools, cue gestures, and emotions, then a screen
change, then a noticed cursor, then idle acts). The request starts unless the
running glance (`claim`) ranks higher, and `glance` returns its hold's end, or
`null` when it was refused and dropped. While the pet override holds, only the
`pet-end` glance starts. `orient` asks for the cursor notice the same way and
returns whether it started. To add a glance caller, rank its source in
`GLANCE_PRIORITY`; do not add a guard at the caller. The observer gets a `glance`
event for every start and refusal, with the source as `cause` and an `outcome`.

The `chat` input (`{ target, typing }`) is where the chat sits and whether the
user types, never text. A sent message or an unfolded chat arrives as
`chatRead({ cue, words })`, a read the character mind decided; it applies after
the frame's chat input, so a chat that unfolds on the read's frame already has
its target. Natural draws the read's delay on its `chat`
stream, holds longer for more words, and drops the read while chat is disabled,
without a target, while she talks, or when the arbiter refuses it.

`look(target, holdSeconds)` queues a tool glance. A target is a normalized eye
point, or `camera`, `cursor` or `chat`, which Natural resolves from the frame
that applies the look; `away` asks Natural to draw an aside side, and `null` or
a missing cursor or chat target reports a missing-target refusal. It uses the arbiter's `look-tool` priority 4.
An 8 s tool hold survives autonomous posture-led fixations and yields to a
higher-priority glance or pet override. Observer points are null only for a
missing-target refusal. No humanoid dependency is needed by this package.

After `advance()`, `motion.bodyIntent()` returns the cached `NaturalBodyIntent`
for the frame it most recently produced. Call `advance()` before the first read;
reading earlier throws. Repeated reads return the same snapshot without stepping
or consuming events. `NaturalMotionFrame` keeps its original shape; intent is
not a frame property. `NaturalBodyIntent` is exported from the root and
`./frame-types`. It is a detached, read-only snapshot of state already
computed by Natural: head posture and its slow component, the seven additive head
terms (emphasis, impulse, pet, held, emotion gesture, cue, sway), posture shift sequence
and final amplitude/rate scales and activity gain, gaze ownership and saccades,
breath phase/effective period/amplitude scale, host voice and its slow envelope
and onsets, mood, energy, held affect, touch, and cursor attention.

Intent is assembled after the grid loop and describes its next endpoint; the
legacy pose, face, blink, breath and fixation remain interpolated. `intent.time`
is the frame's active seconds, so the grid endpoint may be up to one tick ahead.
At grid endpoints after the origin, the posture plus seven head terms, clamped to
[-1, 1], equals the reported head before breath pitch is added and clamped again.
`head.slow` is an alternative to `head.posture`, not an additional term.
Gaze ownership chooses pet override, cursor, chat, aside, then free. Pet coordinates
are the eased hand. Held affect reports the raw target and eased level, including
its retained side after release; `head.held` reports the term actually applied.
The energy reaction deadline starts at negative infinity before any reaction.

Emphasis, impulse, emotion gesture, cue, poke and desktop reaction records are
`null` before their first start. Each has its own `seq`, starting at 1 and advancing
once per accepted start, independently of observers and reads. Multiple starts
between frames advance the sequence for each start and retain the latest payload.
Records remain after their motion ends. Impulses include accepted escalations and
poke surprise episodes; every poke advances its own record even when surprise is
deduplicated. Refused gestures/cues do not advance a sequence; queued cues advance
only when they start. A cue reports its actual start and end; other records use
`at`, the grid-step start, except emphasis uses the speech detector's active time
at acceptance. Emphasis carries magnitude, tau, kind and side (1 for an unsided
nod); an emotion gesture carries its resolved kind, side, sampled lifetime and
the exact strength times band scale passed to its clip. Pokes preserve their
region-relative input coordinates. Desktop reactions carry `wake` or
`screen-change`. Reading intent draws no randomness and changes no frame output.

Two adapters consume the controller. `Live2DNaturalMotionAdapter` in
`@proj-airi/stage-ui-live2d` writes Live2D parameters, and `MMDNaturalAdapter`
in `@proj-airi/stage-ui-mmd` writes MMD bones and morph-runtime layers. Live2D
keeps the trace recorder, rig profile, scorers and QA gates, because they
read Live2D parameters. The architecture is recorded in
[the 3D character motion ADR](../../docs/ai/adr/2026-10-30-3d-character-motion.md),
and what each renderer performs is in
[the interaction portability ADR](../../docs/ai/adr/2026-11-04-interaction-portability.md).

## Pep

Pep is a character's baseline amount of extra motion, a number in [0, 1].
The frame input's `pep` sets it from the next grid step, and the grid
eases the applied value toward it over 1 s, so a card switch never pops. Pep
adds four things:

- Attention-led head motion ([ADR](../../docs/ai/adr/2026-11-25-attention-led-head-motion.md)),
  at the share `min(1, pep / 0.25)`. Every posture shift becomes an attention
  shift: the eyes go first (`NaturalAttentionShifts` `share` rises from 0.3 to
  1) to a wide fixation (`NaturalGazeLayer` `beginAttentionShift`: desk and
  side fixations up to 2.5 times as far from the camera, held up to 0.8 s
  longer), and the shift follows to where they look (`NaturalPostureLayers`
  `aimShare` and `aim`, one head unit of yaw and 0.8 of pitch per eye unit,
  with a fifth of the random offset kept). The head stays when the aim moved
  less than 0.08 head units since the previous shift, and while a glance, the
  chat or the petting hand holds the eyes. Holds between shifts are up to 6
  times as long and at most 12 s (`holdLimit`). It adds no random stream.

- A whole-upper-body sway (`./sway`, `NaturalSwayLayer`, stream `sway`): the
  body leans to a drawn side and size through an underdamped follower, the
  head tilt trails the lean through a faster one with a small counter yaw, and
  each swing start dips the head pitch. While she talks, a speech onset starts
  the next swing once the running one is 0.45 s old; swings come about every
  1.1 s while she talks and 1.5 s while she is silent, and the lean returns
  to the centre between swings with a 1.5 s time constant. The head term is the
  intent's `head.sway` and enters the eye compensation, so the gaze holds its
  target through a swing; the body term adds to the body lean.
- Faster and more frequent blinks: the blink interval is divided by
  `1 + 1.25 pep` and the lid times are multiplied by `1 - 0.42 pep`.
- A closed-eye smile (`./smile-closure`, `NaturalSmileClosure`, stream
  `smile`): while the mood valence is above 0.15 the eyes close into a smile
  for 0.35 to 1.6 s, at up to 6 per minute times pep, full at valence 0.65. It
  adds to `eyeSmile` and closes the lids through the blink factor. A closure
  that falls due while a glance holds, the cursor or the chat is fixated, the
  pet override holds, an idle act runs or holds the eyes, a blink moves the
  lids, or the user is away is dropped.

The sway's weight is pep times the posture amplitude scale (capped at 2) times
the posture continuous scale, the last two eased over 0.15 s. The amplitude
scale carries the performance mode, the user energy, the mood, held emotions,
idle acts, the pet and the cursor calm, and the continuous scale steps back
under emotion gesture clips, cue gestures and idle acts. Both layers step every
grid step whatever the pep, so their draws depend only on time and inputs. At
pep 0 they add and multiply nothing, so every frame and intent is bit-identical
to a controller that never receives a pep. The sway's constants are starting
values, named at the top of `src/sway.ts`.

## Idle activities

`./idle-activities` holds `NaturalIdleActivities`, the layer of self-directed
idle behaviour: stretch, yawn, look-around, check-in, peer, zone-out, nod-off
and sway, sleep while the user is away, and the two reach-out cues
`about-to-speak` and `let-go`. The layer performs; it does not schedule.
`@proj-airi/character-mind`'s idle policy decides each act and errand from
the view the layer reports, and the host hands its orders to `idle`.

```ts
const off = motion.onIdleReports(reports => mind.receive({ kind: 'idle', reports }))
motion.idleCue('about-to-speak', 'cue-1')
motion.idle({ id: 'i-1', kind: 'act', act: 'yawn', seed: 7, requested: false })
motion.advance(now, { idleDrive: { energy: 0, valence: 0, tension: 0, sleepiness: 0.8, solitude: 0.5, rate: 1 } })
const { seq, behaviour } = motion.idleState
```

- The layer is inert until the frame input carries an `idleDrive`. Without one it
  reports the dormant view (`dormantIdleView`, `drive: null`) and refuses
  every order, so seeded traces and gates that never set a drive are
  unchanged.
- `onIdleReports` hears the reports at the end of each `advance`: the view,
  only when a field changed (the drive compared by value with
  `sameIdleDrive`), and `started`, `ended`, `refused`, `errand-started` and
  `errand-ended`. `idle(order)` starts the ordered act or errand at the
  next step, or refuses it: while blocked, while another act runs, while
  suspended, and with no drive. A `refused` report names the first rule that
  stopped the order (`IdleRefusalReason`). Each act's shape comes from
  `createRandomStream(order.seed)`; the layer's own `stream('idle')` draws
  only the cues' shapes.
- `./idle-schedule` holds the idle schedule as pure rules over plain JSON
  state, in active seconds, with every draw passed in: when an act or an
  errand starts and which one, the rest after each behaviour, the sleep delay
  while the user is away, and the stretch or yawn after a long sleep. The
  performer tells it what it saw: `IdleView` once per step and an `IdleEdge`
  for each start and end. `advanceIdleSchedule` runs a span of time and
  returns at most one `IdleDecision`; its `IdleContext` carries what the mind
  adds to the view, whether it hears `music`, which alone lets the pick weigh
  `sway` (the groove); `applyIdleEdge` applies an edge; `nextIdleDeadline`
  names the earliest time the schedule could decide, the hazard's crossing
  included. The mind runs the schedule on its own clock and stream; Natural
  only reports what it saw and performs the orders. The lint block
  `airi/idle-schedule-pure` keeps the module and `./idle-errands` free of
  clocks, timers and `Math.random`. `IdleReport` and `IdleOrder` are the
  contract with `@proj-airi/character-mind`'s idle policy, which composes the
  schedule: the reports a performer sends and the orders it receives. They
  live here because this package must not import the mind.
- `./cursor-notice` holds the cursor episode draw as a pure rule:
  `drawCursorEpisode(band, random)` decides whether she engages a cursor in a
  `CursorBand` and draws the episode's interest span, notice dwell and
  cooldown, in that order, with the constants it reads. A near cursor always
  engages and draws no engagement. `@proj-airi/character-mind` draws it on
  its own stream; the lint block `airi/idle-schedule-pure` keeps the module
  free of clocks, timers and `Math.random`. `CursorReport` and `CursorOrder`
  are the contract with the mind's attention policy.
- `NaturalCursorAttention` draws nothing. Where a notice is possible it
  reports a `CursorReport` (band and opportunity) through `onCursorReports`
  at the end of the `advance`, and starts nothing until the host hands the
  mind's answer to `cursorEpisode(order)`. The order starts the episode
  at the next grid step, or is dropped when the report is no longer awaited,
  the cursor left, or permission closed; the next step may then report
  anew. While it awaits an order it reports no other opportunity.
- `idleActivityWeights` and `idleActivityRate` in `./idle-schedule`, and
  `idleEnergyOffset` in `./idle-activities`, are the pure rules that turn a
  drive into odds, pace and an energy offset. A drive's `habits`, the card's
  idle habits, scale each kind's odds by its family's (`IDLE_HABIT_FAMILY`)
  and give a signature act three times its odds; without
  them the odds are the drive's alone.
- An activity yields within 0.4 s to speech, thinking, listening, touch, an
  emotion, a cue gesture and a noticed cursor.
- A requested order (`requested: true`, from a preview or scripted QA)
  replaces the running act when a drawn activity could start too. A requested
  sleep ends after 24 s.
- `motion.idleLidFactor` is the part of the frame's `blinkFactor` that a
  behaviour or pep's closed-eye smile closes on purpose. A renderer whose blinks are switched off applies
  it alone. It is not a frame field, so recorded frames keep their shape.
- `idleState.seq` increments at every start. `IdleBehaviourReports` turns
  per-frame reads of it into start and end reports; the controller uses one for
  `onIdleBehaviour`, which both renderer adapters forward. An attached observer
  also receives `idle` events.
- The layer is the one idle performer for both renderers. A host that performs
  a whole body (MMD) sets `body: true` in the drive. That unlocks the
  whole-body kinds (`sigh`, `shoulder-roll`, `shift-stance`, `clasp-hands`,
  `hair-touch`, `heel-rock`, `arm-swing`, `hand-inspect`) and settling in after 120 s of
  continuous `idle` mode. Without `body` those kinds weigh 0 before the single
  draw, so a Live2D drive draws exactly as before they existed. `shift-stance`
  takes architecture 4e's weight 1.2: the MMD body re-plants a foot. It lasts
  2.2 to 2.8 s, 4e's 1.2 to 1.8 s and a second, because the body's weight
  transfer, fitted to capture of standing people, takes a second longer to
  unload the foot that re-plants.
  `clasp-hands` takes 4e's weight 0.7: the MMD body clasps both hands at the
  front-low anchor and rocks. A host lists the whole-body kinds its body cannot
  perform in the drive's `unreachable` (the MMD scene: the clasp on a rig whose
  arms cannot reach that anchor, the hair tuck on a rig without the tuck), and
  those weigh 0. `heel-rock` takes 4e's weight: 0 unless valence is
  above 0.3, then 0.8; the MMD body rises onto the balls of its feet, or, as
  variant 1, bounces on its heels.
  `hair-touch` takes 4e's weight 0.5 (refractory 300 s): the MMD body tucks
  its hair on a rig whose arms reach the tuck clear of the head (the MMD scene
  lists it in `unreachable` elsewhere). `hand-inspect` (4e act 5, refractory
  300 s) lasts 3.2 to 4.4 s, draws the curled or the flat hand as its variant,
  and asks the gaze arbiter for one `idle-act` glance down toward the hand from
  0.5 s until 1.1 s before its end. The frame's `gaze.claim` names who holds
  the running glance, so a host can aim that glance at the hand itself while
  `idle-act` holds it. The scripted kinds (`IDLE_SCRIPTED_KINDS` in
  `idle-scripts.ts`: `side-bend`, `neck-stretch`, `shake-out`, `look-up`,
  `outfit-look`, `shoulder-look`, `fly-follow`, `head-shake`, and the
  self-touch kinds `eye-rub`, `cheek-scratch`, `lip-tap`, `thigh-drum`, `nape-scratch`,
  `head-rub`, the hands-together kinds `hand-rub`, `hand-wring`,
  `thumb-twiddle`, `clap` and `push-stretch`, `wrist-glance`, and the held
  postures `clasp-hold`, `hands-on-hips` and `hands-behind`) are whole-body
  kinds timed by a phase table: at the start the layer resolves the act's
  timing record once from the order's seed, its variant and each phase's
  length, takes its end from their sum, and carries the lengths in the record's
  `phases`, so a body host plays the same phases from the same start. Phases
  that look ask for `idle-act` glances (consecutive phases with the same look
  share one). The idle variance plan's kinds (`hand-inspect` and the scripted
  kinds) are drawn on a body host at odds below the 4e acts', each raised by
  the drive its catalogue names: tension raises the self-touch and upkeep acts,
  tiredness the side bend, the eye rub and the head shake, and solitude the
  boredom acts. The rate does not change, so they take a share of the same
  starts. While
  she is settled in, nothing that needs her arms, her shoulders or a standing
  posture is drawn (`stretch`, `peer`, `shoulder-roll`, `arm-swing`, `hand-inspect`,
  `side-bend`, `shake-out`, `outfit-look`, `shoulder-look`, the self-touch kinds and the three above), and a stretch that would follow a long sleep becomes a yawn. The
  sigh, the yawn and the foot re-plant (`shift-stance`) still play, as
  architecture 4f allows; so do the head and
  gaze kinds (`look-around`, `check-in`, `zone-out`, `nod-off`, `sway`), a
  recorded deviation from 4f's list.
- A held posture (the idle variance plan's 3.4) holds for a lognormal 20 to
  120 s (`POSTURE_HOLD`): `clasp-hold`, `hands-on-hips` (both hands, or
  the lead one as its variant 1) and `hands-behind` as a scripted kind's hold
  phase, and
  `contrapposto`, the hip cocked over one leg, between a 1.5 s shift in and
  out. Energy raises the contrapposto and tension lowers it; energy and
  tension both raise hands on hips; solitude raises hands behind the back and
  tension lowers them.
  Beside what ends any act, the layer ends a posture, with one `ended` report,
  once she is settled in (`NaturalMotion.settle`, from the mind's `settle`
  intent), walks (`traveling`), or the user leaves, and refuses one ordered
  then, even one ordered in the same batch as the settle, or on a host whose
  drive lacks `body` or lists it in `unreachable`. An ordinary act
  plays on when she settles in.
- With `body`, the draw prefers kinds she has not shown recently: a kind
  started `t` seconds ago weighs `t / 300` of its odds until 300 s have
  passed. 300 s is about five acts of 60 s each, so each of the other kinds
  of her settled pool can come first. A ten-minute idle then shows more of
  what she can do. Without `body` the odds are unchanged.
- `bodyIntent().idle` carries the latest behaviour as an
  `IdleBehaviourRecord` (its timing, side and drawn parameters, kept after it
  ends) and `settled`, so a body host plays its own form of each behaviour. The
  frame Live2D draws does not change.
- `beat(intervalSeconds)` hands Natural a beat the music detector heard,
  with the detector's seconds since its previous beat. `./beat-clock` turns the
  beats into a beat clock on active time: the beat length is the median of the
  last 8 intervals, and the phase follows the beats' arrival, stamped at the
  next grid step, through a phase-locked loop. Four beats near the prediction
  lock it, and 1.8 s without a beat or a suspension clears it. A `sway` that
  starts while the clock is locked binds to it for its whole length: it takes
  2, 4 or 8 beats per side-to-side cycle, the count nearest its drawn period,
  and its head bob lands on the beat every half cycle. Its phase eases toward
  each correction of the clock over 0.25 s and keeps its rate when the beats
  stop. A sway that starts unbound plays exactly as before. The bind emits a
  `groove-lock` observer event, and `bodyIntent().idle.groovePhase` carries the
  bound sway's phase for a body host; it is null without beats.
- The mind's same draw decides the long behaviours a host realises in full, the
  errands of `./idle-errands`: a `pastime` with one of her own props (Live2D),
  an `idle-clip` the user allowed for idle and a `wander` in roam mode (MMD). A
  host lists the errands it can realise now in the drive's `errands`; absent,
  none is drawn and the draw is exactly as before. Each errand adds its rate
  (`IDLE_ERRAND_PACING`, the constants of the timer it replaced) to the one
  hazard while it is eligible, and a crossing shares the start between the acts
  and the errands by rate, so the acts keep their pace and each errand keeps
  its old long-run rate. `idleErrand` and `bodyIntent().idle.errand` hold the
  latest `IdleErrandRecord` (kind, start, a pastime's drawn end, and `pick`, a
  uniform for the realiser's choice of prop or clip). The realiser answers
  with `answerIdleErrand(seq, 'done' | 'refused')`; a refused errand is spent
  and keeps its refractory. Natural ends a pastime when she is spoken to, the
  user leaves or she sleeps. `IdleErrandReports` turns per-frame reads of the
  record into start and end reports, and its `close` ends the errand in
  progress for the reader when the controller stops driving the model.

[The idle agency ADR](../../docs/ai/adr/2026-11-12-idle-agency.md) records the
design, the pacing numbers and the rendered Live2D pass.

## Motion review

`./review` holds the seam a reviewer uses to find the idle layer that looks
wrong on a running model.

```ts
motion.setReviewGains({ shifts: 0, shiftRate: 1, drift: 1, wobble: 1, eyes: 1, body: 1 })
const { head, eyes, act, owner } = motion.reviewState()
```

- `setReviewGains` scales what a layer contributes to the frame: the size of
  posture shifts, the drift of the rest pose, the continuous wobble, how far
  the eyes leave the camera, and how far the body follows the head.
  `shiftRate` changes how often posture shifts start.
- Every gain is 1 by default, and a gain of 1 leaves every frame
  bit-identical, so seeded traces and gates are unchanged.
- A gain never stops a layer's random process. The other layers and every later
  draw stay as they were, and the same motion returns when the gain goes back
  to 1. `shiftRate` is the exception: it moves the shift schedule.
- A changed gain eases in over 0.25 s.
- `reviewState` names what drives the head and the eyes at the latest grid
  step: the posture shift in progress with its size, the gaze target
  (`GazeTargetKind` in `./gaze`), the idle behaviour and errand in progress,
  and any owner outside idle life (a pet, the cursor, a gesture, an emotion).
  It draws nothing.
- The idle acts have no gain. A host withholds the idle drive to switch them
  off.

## Reference statistics

The idle posture shape was fitted to human head motion from two private VTS desk recordings, 7525 s pooled and resampled to 30 Hz. The recordings are never committed, so these aggregates are the only copy in the repository. They show quiet desk work, so use them as a reference for idle liveliness only, not for emotion or speech.

| Quantity | Human value |
| --- | --- |
| Frames faster than 2 deg/s | 57% |
| Move rate (runs above 2 deg/s, gaps up to 0.1 s merged) | 0.49 per second |
| Hold q10 / q50 / q90 / q99 | 0.13 / 0.37 / 1.9 / 7.3 s |
| Hold lognormal fit (mu, sigma) | -0.82, 1.02 |
| Move amplitude q10 / q50 / q90 / q99 | 0.28 / 0.88 / 6.4 / 31 deg |
| Move duration median / q90 | 0.40 / 2.9 s |
| Speed CV over 60 s windows | 0.775 |
| Dwell above or below median speed, q50 / q90 | 20 s / 70-80 s |
| Quick reversals of at least 0.25 deg, yaw / pitch / roll | 0.44 / 0.88 / 0.35 per second |

`posture.ts` draws its holds from the lognormal fit. Sources: `.omo/ulw-research/20261024-181357/verify-wave3-step-regimes.md` for the step structure and `verify-recording-reversals.md` in the same run for the reversals.

## Checks

```bash
pnpm -F @proj-airi/motion-driver-natural exec vitest run
pnpm -F @proj-airi/motion-driver-natural typecheck
```

Any numeric change to a layer changes the seeded Live2D trace hashes. Make such
a change deliberately, never as part of a move or rename.

## When to use

Use this package for autonomous posture, gaze, face, blink, breath, speech,
emotion, cursor attention, placement, touch, and self-directed idle behavior
across renderers.

## When not to use

Keep model parameter writes, rig discovery, rendering, stores, trace recording,
and QA scoring in their renderer or tooling packages. This package does not
depend on Three.js, Vue, Pinia, three-mmd, or stage UI packages.
