import type { AttendIntent, CharacterMind, ChatStimulus, CueGestureStimulus, MindIntent, MindStageHandle, MindStageSeed, MindStimulus, PerformerCapabilities, PerformerReport, RefractoryRemaining, TouchReactionIntent, TouchReport } from '@proj-airi/character-mind'
import type { FaceBaseline } from '@proj-airi/motion-driver-natural/baseline'
import type { CueGestureKind } from '@proj-airi/motion-driver-natural/cue-gestures'
import type { CursorReport } from '@proj-airi/motion-driver-natural/cursor-notice'
import type { IdleBehaviourKind, NaturalIdleDrive } from '@proj-airi/motion-driver-natural/idle-activities'
import type { IdleReport } from '@proj-airi/motion-driver-natural/idle-schedule'
import type { NaturalEpisode } from '@proj-airi/motion-driver-natural/mood'
import type { NaturalOrders } from '@proj-airi/motion-driver-natural/natural-motion'
import type { CharacterReading, IdleHabits } from '@proj-airi/stage-shared/character-state'
import type { AffectTrace, CatalogEntry, ExpressionPerformanceSettings, ExpressionRefusal, HoldCommand, Moment, MoodDose, PerformanceProfile, ReactionEpisode, SlotCommand } from '@proj-airi/stage-shared/expression-performance'
import type { AffectTraceRequest } from '@proj-airi/stage-shared/expression-performance/affect-trace-diagnostics'
import type { PerformanceEvent } from '@proj-airi/stage-shared/performance-state'
import type { TouchObservation } from '@proj-airi/stage-shared/situation'

import type { StageExpressionBackend } from '../../features/performance/expression-backend'
import type { PerformanceMoodSnapshot, PerformerRefusal } from '../../features/performance/runtime-state'
import type { ActionToolPort } from '../../tools/action'
import type { BodyToolPort } from '../../tools/body'
import type { VoicePort } from './mind-voice'
import type { SpeechEvent, StageDeciderTimers } from './stage-decider'
import type { ListedAction } from './stage-tools'

import { idleOrderOf, isMindStageIntent, permits } from '@proj-airi/character-mind'
import { faceBaselineOf, idleDriveOf } from '@proj-airi/stage-shared/character-state'
import { explicitExpressionCommand, isLlmEligible, primaryMapping, resolveEffectiveSettings } from '@proj-airi/stage-shared/expression-performance'
import { useNaturalMotionDiagnostics } from '@proj-airi/stage-ui-live2d/stores'
import { useIntervalFn } from '@vueuse/core'
import { computed, onScopeDispose, shallowRef, watch } from 'vue'

import { EMOTION_VALUES } from '../../constants/emotions'
import { useCharacterBehaviorSettings } from '../../features/character-behavior/settings'
import { usePerformanceRuntimeState } from '../../features/performance/runtime-state'
import { useExpressionPerformanceSettings } from '../../features/performance/settings'
import { useStageExpressionCatalogStore } from '../../stores/stage-expression-catalog'
import { localHourOf } from '../../utils/local-calendar'
import { StageDecider } from './stage-decider'
import { activeExpressionsOf, resolveExpressionName, toExposedActions, toExposedExpressions, useStageTools } from './stage-tools'

type SlotName = SlotCommand['slot']

/**
 * Moodless turns the conductor remembers, oldest dropped first. Reaction turns are single-pending and short, so a
 * turn falls out of this window long after its last episode was decided.
 */
const maxMoodlessTurns = 32

/** The active renderer's scene surface the conductor dispatches to. */
export interface StagePerformanceScene {
  setEmotion: (episode: NaturalEpisode) => void
  /** Reports each masked or missing entry once per batch; an empty result means every request was shown. */
  applySlots: (commands: SlotCommand[], now: number) => readonly ExpressionRefusal[] | void
  /** Natural only: sets or releases the held emotion; `now` shares the conductor clock. */
  applyHolds: (commands: HoldCommand[], now: number) => void
  onSpeech: (event: SpeechEvent, turnId: string, now: number) => void
  setMuted: (muted: boolean) => void
  /**
   * Plays the clip the user labeled `label` and exposed as a gesture; the MMD scene resolves the label and counts the
   * drops. The ACT's cue `gesture`, when set, travels along so the scene can record it as superseded by the clip.
   * A scene without clips, such as the Live2D scene, omits it and the label is dropped.
   */
  action?: (label: string, gesture?: { kind: CueGestureKind, count: number }) => void
  /**
   * Live2D and MMD Natural: seeds her mood. The scene reads `level` once now for its Natural controller and once for each
   * controller it creates later (a model reload), so a new controller starts from the mind's level; the controller then
   * decays it on its own clock. A scene without it starts each controller at rest.
   */
  seedMood?: (level: () => Omit<MoodDose, 'id'>) => void
  /**
   * Live2D and MMD Natural: performs the mind's reaction to a touch. A poke starts at its point. A pet `start` lets
   * the pet hand reach Natural and `end` withdraws it, so no pet shows that the mind did not grant.
   */
  reactToTouch?: (intent: TouchReactionIntent) => void
  /**
   * Live2D and MMD Natural: sets what shapes her self-directed idle behaviour, or switches it off with `null`. A scene
   * without it, such as a scenario sink, performs none.
   */
  setIdleDrive?: (drive: NaturalIdleDrive | null) => void
  /**
   * MMD under the Natural driver: tells the body director why she attends and to what, for clip endings, the
   * cursor window, and the approach to an opened chat. A scene without a body director, such as the Live2D scene, drops it.
   */
  attend?: (intent: AttendIntent) => void
  /** MMD Natural: the mind's presence answer, seeded again when a scene attaches or its driver becomes Natural. */
  setAway?: (away: boolean) => void
  /**
   * MMD Natural: the mind's settle, which the body director realises as she sits or rests; seeded again when a scene
   * attaches or its posture returns. A scene without a body director drops it.
   */
  setSettled?: (settled: boolean) => void
  /**
   * MMD Natural: the mind's director refractories as durations left, which the body director stamps on its clock at its
   * next frame; seeded again when a scene attaches or its body returns. A scene without a body director drops them.
   */
  setRefractory?: (remaining: RefractoryRemaining) => void
  /**
   * Live2D and MMD Natural: the orders of the scene's Natural performer now, or undefined while it has none (another
   * scene state, a model reload). The conductor hands it the mind's pass-through orders directly: gestures, mood
   * doses, the face baseline, idle acts and cues, beats, cursor episodes, chat reads, wakes, and desktop reactions.
   */
  natural?: () => NaturalOrders | undefined
}

export interface StagePerformanceConductorOptions {
  /** Undefined while no performance scene is mounted; decisions still advance the decider state. */
  scene: () => StagePerformanceScene | undefined
  capabilities: () => PerformerCapabilities
  settings: () => ExpressionPerformanceSettings
  catalog: () => readonly CatalogEntry[]
  /**
   * The character mind. It decides every emotion, its strength, and its hold before the decider picks entries.
   *
   * The mind answers on its own clock, in epoch milliseconds, and the conductor never passes it a time. A caller
   * that injects `clock` gives the mind the same clock in milliseconds, so that both count the same seconds.
   */
  mind: CharacterMind
  /**
   * Marks a moment the mind decided with one of the model's own expressions. The performer keeps the chance, the
   * pick, and the entry rest. Without it the moment is dropped.
   */
  markMoment?: (moment: Moment, intentId: string) => void
  /**
   * The voice channel, or undefined when this stage has none; the mind then decides no line and the situation
   * learns of no return.
   *
   * @default () => undefined
   */
  voice?: () => VoicePort | undefined
  /**
   * This stage's handle from the mind's host (`attachStage`), once attached. The conductor hands it the scene's idle
   * reports and tells it when the scene or the declaration changes. Without it the mind hears nothing of the idle
   * performer, and decides no idle act.
   *
   * @default undefined
   */
  mindStage?: () => MindStageHandle | undefined
  /** Decider seed, fixed for the lifetime of the conductor so traces can replay it. */
  seed: number
  /**
   * The card performance profile a signal plays under: the character of the signal's turn, or
   * the active card for a signal without a turn. `undefined` applies no profile.
   *
   * @default () => undefined
   */
  profile?: (turnId: string | undefined) => PerformanceProfile | undefined
  /**
   * The id of the mounted model, which keys the profile's mapping weights.
   *
   * @default () => ''
   */
  modelId?: () => string
  /**
   * Monotonic seconds shared with the Live2D performer, which composes on the same clock.
   * Tests inject a fake clock.
   *
   * @default () => performance.now() / 1000
   */
  clock?: () => number
  /**
   * Timer functions for decider deadlines and pause detection. Tests inject fakes.
   *
   * @default { setTimeout, clearTimeout }
   */
  timers?: StageDeciderTimers
}

const browserTimers: StageDeciderTimers = {
  setTimeout: (callback, ms) => setTimeout(callback, ms),
  clearTimeout: handle => clearTimeout(handle),
}

/**
 * Turns stage events into stimuli for the character mind and signals for the stage's decider, and dispatches what
 * they decide to the scene.
 *
 * State model: the conductor owns the stage's decider ({@link StageDecider}), the turn ids it last saw active, the
 * last muted flag, and the moodless turns. It validates inputs and dispatches. The mind decides each emotion, its
 * strength, and its hold, and owns the reaction history; the decider picks the entries that show it. An emotion, a
 * named expression, and a clear reach the mind first, and the decider then receives what the mind decided.
 *
 * Dispatch: every mind intent this stage performs goes through {@link StagePerformanceConductor.perform}, one exhaustive
 * switch on the intent kind, which checks it against this scene's declaration first. A second stage may declare fewer
 * channels than the newest stage that the mind follows; that miss emits a performer refusal. The mind's host hands this
 * stage the `MindStageIntent`s of every step through `perform`; a stimulus method performs the rest of its own
 * answer. Only the face path (`emotion`, `expression`, `clearExpression`) performs its face intents itself, because
 * the decider needs the stimulus they answer. Beats, baseline and idle drive remain continuous performer inputs.
 *
 * Moodless turns: `markMoodless(turnId)` marks every later emotion or expression stimulus of that turn `moodless`, so
 * the mind doses no mood for a reaction to a touch that already dosed it, and the reaction still shows on the face.
 *
 * Mood: the mind keeps her fast mood and sends each dose as a posture `mood` intent, which follows the episode it
 * belongs to. A scene that attaches or becomes Natural again gets the mind's level as a seed source
 * (`seedMood`), which it reads once for each Natural controller it creates.
 *
 * Playback: each clip start, clip end, and turn end reaches the scene's `onSpeech` first, then the decider, which
 * derives its timing events and applies their slots through the conductor.
 *
 * Character profiles: every signal is decided under the effective context of its character (see `profile` and
 * {@link StageDecider.context}). The profile's `expressiveness` scales an emotion's nominal intensity, clamped to
 * [0, 1], before the mind bands it. The mind doses each episode's mood under the settings of that context, so a later
 * decision under another profile cannot change the dose.
 *
 * Affect recording: an explicit session (see {@link StageDecider.startRecording}).
 */
export class StagePerformanceConductor {
  readonly seed: number
  private readonly decider: StageDecider
  private activeTurnIds: readonly string[] = []
  private muted = false
  private readonly clock: () => number
  /** Turns whose stimuli are moodless, in insertion order; see {@link maxMoodlessTurns}. */
  private readonly moodlessTurns = new Set<string>()
  /** The scene the host last heard about; a new one is seeded again. */
  private syncedScene: StagePerformanceScene | undefined
  private readonly refusalListeners = new Set<(refusal: PerformerRefusal) => void>()

  constructor(private readonly options: StagePerformanceConductorOptions) {
    this.seed = options.seed
    this.clock = options.clock ?? (() => performance.now() / 1000)
    this.decider = new StageDecider({
      seed: options.seed,
      settings: options.settings,
      catalog: options.catalog,
      profile: turnId => options.profile?.(turnId),
      modelId: () => options.modelId?.() ?? '',
      clock: this.clock,
      timers: options.timers ?? browserTimers,
      apply: (commands, at) => this.dispatchSlots(commands, at),
      refuse: refusal => this.refuse({ cause: null, kind: 'entry', ...refusal }),
    })
  }

  /** Plays the episode and hold the mind decided, then the picked slots. */
  emotion(name: string, nominal: number, source: 'act' | 'tool' | 'devtools', turnId?: string) {
    const emotion = EMOTION_VALUES.find(value => value === name)
    if (!emotion || !Number.isFinite(nominal)) {
      console.warn('[performance-conductor] Unrecognized emotion dropped:', name, nominal)
      return
    }
    const at = this.clock()
    const { context, expressiveness } = this.decider.context(turnId)
    const scaled = Math.min(1, Math.max(0, nominal * expressiveness))
    // A repeat that neither starts nor escalates an episode yields no intent, and the decider hears nothing.
    // An idle intent that fell due before the stimulus comes first; the mind's host performs it.
    const intents = this.options.mind.receive({ kind: 'emotion', source, emotion, nominal: scaled, turnId, moodless: this.moodless(turnId), settings: context.settings })
    const intent = intents.find(each => each.kind === 'emotion' || each.kind === 'release')
    if (!intent || !this.permitted(intent))
      return
    let slots: SlotCommand[] = []
    if (intent?.kind === 'emotion') {
      slots = this.decider.decide({ kind: 'reaction', intentId: intent.id, episode: intent.episode, turnId, at }, context).slots
      this.dispatchNatural(this.naturalEpisode(intent.episode, intents), intents, intent.hold, at)
    }
    else if (intent?.kind === 'release') {
      slots = this.decider.decide({ kind: 'neutral', intentId: intent.id, turnId, at }, context).slots
      this.dispatchNatural(null, intents, intent.hold, at)
    }
    this.dispatchSlots(slots, at)
  }

  /**
   * Shows an LLM-named expression. Only LLM-exposed face, effect, and prop entries
   * resolve (see {@link resolveExpressionName}); unknown names are dropped with a warning.
   *
   * Returns the resolved entry, or `undefined` when the request was dropped.
   */
  expression(name: string, holdSeconds: number | undefined, source: 'act' | 'tool', turnId?: string): CatalogEntry | undefined {
    const eligible = this.options.catalog().filter(isLlmEligible)
    const entry = resolveExpressionName(name, eligible)
    if (!entry) {
      console.warn('[performance-conductor] Expression is not exposed and was dropped:', name, 'available:', eligible.map(candidate => candidate.label))
      return undefined
    }
    if (holdSeconds !== undefined && (!Number.isFinite(holdSeconds) || holdSeconds <= 0)) {
      console.warn('[performance-conductor] Expression hold must be a positive number:', holdSeconds)
      return undefined
    }
    const at = this.clock()
    const { context } = this.decider.context(turnId)
    // The mind reads no catalog, so the conductor reads the entry's lease and its primary emotion mapping for it.
    // An entry without slots shows nothing and derives no reaction.
    const lease = explicitExpressionCommand({ expressionId: entry.id, holdSeconds, turnId }, context)?.[0]
    if (!lease) {
      this.refuse({ cause: null, kind: 'entry', entryId: entry.id, reason: 'missing-asset' })
      return undefined
    }
    const mapping = primaryMapping(context.catalog.find(candidate => candidate.id === entry.id))
    const intents = this.options.mind.receive({
      kind: 'expression-request',
      source,
      entryId: entry.id,
      lease: { holdSeconds: lease.holdSeconds, until: lease.until },
      mapping: mapping && { emotion: mapping.emotion, minBand: mapping.minBand },
      turnId,
      moodless: this.moodless(turnId),
      settings: context.settings,
    })
    const intent = intents.find(each => each.kind === 'entry')
    if (!intent || !this.permitted(intent))
      return undefined
    const request = intent
    const episode = request?.episode ?? null
    const decision = this.decider.decide({ kind: 'expression', intentId: intent.id, source, expressionId: entry.id, holdSeconds, episode, turnId, at }, context)
    this.dispatchNatural(episode && this.naturalEpisode(episode, intents), intents, request?.hold ?? null, at)
    this.dispatchSlots(decision.slots, at)
    return entry
  }

  /**
   * Releases one slot, or the face, effect, and prop slots when none is named. Saved defaults
   * and manual toggles are not slot leases, so they stay. The mind releases the held emotion when no slot is named.
   * The clear is also a decider signal, so an affect trace replays it like any other decision.
   */
  clearExpression(slot: SlotName | undefined, source: 'act' | 'tool' | 'devtools', turnId?: string) {
    const at = this.clock()
    const intent = this.options.mind.receive({ kind: 'expression-clear', source, slot, turnId }).find(each => each.kind === 'release')
    if (!intent || !this.permitted(intent))
      return
    const decision = this.decider.decide({ kind: 'clear', intentId: intent.id, source, slot, turnId, at })
    this.dispatchNatural(null, [], intent?.kind === 'release' ? intent.hold : null, at)
    this.dispatchSlots(decision.slots, at)
  }

  /**
   * Answers a classified touch through the mind and performs its answer in response order: body, mood, moment, attend.
   * The scenes classify only with posture declared. A finished pet or poke is first recorded in the situation.
   * `speaks: false` leaves it out of the situation and gives the mind no voice view: the touch starts no spoken
   * reaction and does not count toward a later touch's poke burst.
   */
  touch(report: TouchReport, options: { speaks?: boolean } = {}) {
    let observation: TouchObservation | undefined
    if (report.gesture === 'pet-end')
      observation = { kind: 'touch', gesture: 'pet', region: 'head', atMs: Date.now(), durationMs: report.durationMs }
    else if (report.gesture === 'poke')
      observation = { kind: 'touch', gesture: 'poke', region: report.region, atMs: Date.now() }
    const voice = observation && options.speaks !== false ? this.options.voice?.()?.observeTouch(observation) ?? null : null
    const { settings } = this.decider.context(undefined).context
    this.answer({ kind: 'touch', ...report, settings, voice })
  }

  /** Answers desktop events in one mind step. Voice observations always pass; each performer channel is checked against this scene. */
  desktop(events: readonly PerformanceEvent[]) {
    if (events.length > 0)
      this.answer(...events)
  }

  /** Asks the mind for a cue gesture and performs it only when this scene declares its kind. */
  gesture(kind: CueGestureKind, count: number, source: CueGestureStimulus['source'], turnId?: string) {
    this.answer({ kind: 'cue-gesture', gesture: kind, count, source, ...turnId !== undefined && { turnId } })
  }

  /** Sets the resting face of the mounted scene; the decider is not involved. */
  faceBaseline(baseline: FaceBaseline) {
    this.natural()?.setFaceBaseline(baseline)
  }

  /** Sends the drive while posture is declared, and null otherwise. The drive is a continuous performer input. */
  idleDrive(drive: NaturalIdleDrive | null) {
    this.options.scene()?.setIdleDrive?.(this.options.capabilities().posture ? drive : null)
    this.syncScene()
  }

  /** Hands a beat to the declared posture performer. Upstream drivers hear their own detector and receive no beat here. */
  beat(intervalSeconds: number) {
    if (this.options.capabilities().posture)
      this.natural()?.beat(intervalSeconds)
  }

  /**
   * Hands the mind what a performer stamped: the body director's clip ends, gesture clips, and accepted tools, and the
   * moment entries `useIdleProps` marked. The mind's host routes the `refractory` answer to every attached stage.
   */
  performerReport(report: PerformerReport) {
    this.options.mind.receive({ kind: 'performer-report', report })
  }

  /** Asks the mind for a named idle act. The mind's host routes its answer to attached stages. */
  idlePlay(kind: IdleBehaviourKind) {
    this.options.mind.receive({ kind: 'idle-play', act: kind })
  }

  /** Answers cursor reports on the mind clock, one step per report; a permitted episode goes only to this reporting scene. */
  cursor(reports: readonly CursorReport[]) {
    for (const report of reports)
      this.answer({ kind: 'cursor', report })
  }

  /** Answers a drag release; the attend reaches the scene only when it declares body. */
  interaction(source: 'drag') {
    this.answer({ kind: 'interaction', source })
  }

  /** Answers a chat send or unfold. Reading requires gaze; attending requires body. */
  chat(cue: 'sent' | 'unfold', words = 0) {
    const stimulus: ChatStimulus = cue === 'sent' ? { kind: 'chat', cue, words } : { kind: 'chat', cue }
    this.answer(stimulus)
  }

  /** Hands the scene's idle reports to the mind's host, which forwards them while posture is declared. */
  idleReport(reports: readonly IdleReport[]) {
    this.options.mindStage?.()?.report(reports)
  }

  /** Tells the mind's host that the scene or the declaration changed; a new scene is seeded again. */
  syncScene() {
    const scene = this.options.scene()
    const reseed = scene !== this.syncedScene
    this.syncedScene = scene
    this.options.mindStage?.()?.sync({ reseed })
  }

  /**
   * Performs one mind intent on this stage: the `MindStageIntent`s the mind's host hands it, and the answer to
   * each stimulus method's own step. It checks the intent against this scene's declaration first. An undeclared
   * intent emits a performer refusal, and an undeclared idle order also tells the host, which hands the mind the
   * dormant view; an undeclared settle or refractory drops silently, because the host seeds both when the channel
   * returns.
   */
  perform(intent: MindIntent) {
    if (!permits(this.options.capabilities(), intent)) {
      this.decline(intent)
      return
    }
    switch (intent.kind) {
      case 'touch-reaction':
        this.options.scene()?.reactToTouch?.(intent)
        return
      case 'mood':
        this.natural()?.addMood(intent.dose)
        return
      case 'moment':
        this.options.markMoment?.(intent.moment, intent.id)
        return
      case 'wake':
        this.natural()?.wake()
        return
      case 'desktop-reaction':
        this.natural()?.react(intent.reaction)
        return
      case 'away':
        this.options.scene()?.setAway?.(intent.away)
        return
      case 'attend':
        this.options.scene()?.attend?.(intent)
        return
      case 'chat-read':
        this.natural()?.chatRead({ cue: intent.cue, words: intent.words })
        return
      case 'gesture':
        this.natural()?.gesture(intent.gesture, intent.count)
        return
      case 'cursor-episode':
        this.natural()?.cursorEpisode({ requestId: intent.requestId, episode: intent.episode })
        return
      case 'observe-wake':
        this.options.voice?.()?.observeReturn({ kind: 'wake', cause: intent.wakeCause, atMs: intent.atMs, awayMs: intent.awayMs })
        return
      case 'observe-return':
        this.options.voice?.()?.observeReturn({ kind: 'return', atMs: intent.atMs, awayMs: intent.awayMs })
        return
      case 'idle-act':
      case 'idle-errand':
        this.natural()?.idle(idleOrderOf(intent))
        return
      case 'cue':
        this.natural()?.idleCue(intent.cue, intent.id)
        return
      case 'settle':
        this.options.scene()?.setSettled?.(intent.settled)
        return
      case 'refractory':
        this.options.scene()?.setRefractory?.(intent.remaining)
        return
      case 'emotion':
      case 'entry':
      case 'release':
      case 'emotion-gesture':
        // `emotion`, `expression`, and `clearExpression` perform these with the decider, which needs their stimulus.
        return
      case 'speak':
      case 'cancel':
      case 'drop':
        // The store's `MindVoice` runs every line, whoever stepped the mind.
        return
      default:
        intent satisfies never
    }
  }

  /** Starts the scene from what the mind's host seeds: her presence and refractories with body, her mood and settle with posture. */
  applySeed(seed: MindStageSeed) {
    const scene = this.options.scene()
    const { posture, body } = this.options.capabilities()
    if (body && seed.away !== undefined)
      scene?.setAway?.(seed.away)
    if (body && seed.refractories)
      scene?.setRefractory?.(seed.refractories)
    if (posture && seed.moodLevel)
      scene?.seedMood?.(seed.moodLevel)
    if (posture && seed.settled !== undefined)
      scene?.setSettled?.(seed.settled)
  }

  /** Forwards a clip label only with body declared, otherwise reports a performer refusal. */
  action(label: string, gesture?: { kind: CueGestureKind, count: number }) {
    if (!this.options.capabilities().body) {
      this.refuse({ cause: null, kind: 'action', reason: 'not-declared-by-stage' })
      return
    }
    this.options.scene()?.action?.(label, gesture)
  }

  /** Every emotion or expression of `turnId` from now on doses no mood. Marking a turn again keeps it marked. */
  markMoodless(turnId: string) {
    this.moodlessTurns.delete(turnId)
    this.moodlessTurns.add(turnId)
    const oldest = this.moodlessTurns.values().next()
    if (this.moodlessTurns.size > maxMoodlessTurns && !oldest.done)
      this.moodlessTurns.delete(oldest.value)
  }

  /**
   * `sentenceStart` comes from the speech clip. Streaming-provider clips have no sentence
   * alignment and leave it undefined, so they produce no `sentence_start`.
   */
  clipStart(turnId: string, clipId: string, sentenceStart?: boolean) {
    const at = this.clock()
    this.speech('clip-start', turnId, at)
    this.decider.clipStart(turnId, clipId, at, sentenceStart)
  }

  /** A stopped or failed clip ends its turn's speech leases at once; an ended clip extends them. */
  clipEnd(turnId: string, clipId: string, status: 'ended' | 'stopped' | 'failed') {
    const at = this.clock()
    this.speech(status === 'ended' ? 'clip-end' : 'clip-stopped', turnId, at)
    this.decider.clipEnd(turnId, clipId, status, at)
  }

  turnEnd(turnId: string) {
    const at = this.clock()
    this.speech('turn-end', turnId, at)
    this.decider.turnEnd(turnId, at)
  }

  /** Feeds the lipsync mouth level, unscaled in [0, 1], from the stage's animation-frame loop to the decider. */
  sampleVoiceLevel(level: number) {
    this.decider.sampleVoiceLevel(level)
  }

  /** Starts the decider's affect recording; see {@link StageDecider.startRecording}. */
  startRecording() {
    this.decider.startRecording()
  }

  /** The open affect recording as a trace that ends now; see {@link StageDecider.exportTrace}. */
  exportTrace(): AffectTrace | undefined {
    return this.decider.exportTrace()
  }

  /** Observes refusals without feeding them back into a mind policy. */
  onRefusal(listener: (refusal: PerformerRefusal) => void): () => void {
    this.refusalListeners.add(listener)
    return () => {
      this.refusalListeners.delete(listener)
    }
  }

  private refuse(refusal: PerformerRefusal) {
    for (const listener of this.refusalListeners)
      listener(refusal)
  }

  private permitted(intent: MindIntent): boolean {
    if (permits(this.options.capabilities(), intent))
      return true
    this.refuse({ cause: intent.cause, kind: intent.kind, reason: 'not-declared-by-stage' })
    return false
  }

  /** What `perform` does with an intent this scene does not declare. */
  private decline(intent: MindIntent) {
    if (intent.kind === 'settle' || intent.kind === 'refractory')
      return
    this.refuse({ cause: intent.cause, kind: intent.kind, reason: 'not-declared-by-stage' })
    if (intent.kind === 'idle-act' || intent.kind === 'idle-errand')
      this.syncScene()
  }

  /**
   * Steps the mind once and performs its answer in order. The host already handed the `MindStageIntent`s of the
   * step to the attached stages from inside `receive`, so this stage skips them.
   */
  private answer(...stimuli: MindStimulus[]) {
    for (const intent of this.options.mind.receive(...stimuli)) {
      if (!isMindStageIntent(intent))
        this.perform(intent)
    }
  }

  /** Cancels the decider's pending timers; the conductor sends no further timed signals. */
  dispose() {
    this.refusalListeners.clear()
    this.decider.dispose()
  }

  /**
   * Emits `turnEnd` for every turn that left the active list since the previous call.
   * Turns end independently: one turn draining never ends another, even when both overlap.
   */
  syncActiveTurns(turnIds: readonly string[]) {
    const ended = this.activeTurnIds.filter(turnId => !turnIds.includes(turnId))
    this.activeTurnIds = [...turnIds]
    for (const turnId of ended)
      this.turnEnd(turnId)
  }

  setMuted(muted: boolean) {
    const at = this.clock()
    this.muted = muted
    this.options.scene()?.setMuted(muted)
    this.decider.setMuted(muted, at)
  }

  /** The scene hears a playback event before the decider decides it, so the event's slots reach the scene after it. */
  private speech(event: SpeechEvent, turnId: string, at: number) {
    this.options.scene()?.onSpeech(event, turnId, at)
  }

  private moodless(turnId: string | undefined) {
    return turnId !== undefined && this.moodlessTurns.has(turnId)
  }

  /** The episode as Natural plays it: with the body gesture the mind ordered for it, only when this scene declares posture. */
  private naturalEpisode(episode: ReactionEpisode, intents: readonly MindIntent[]): NaturalEpisode {
    const gesture = intents.find(each => each.kind === 'emotion-gesture' && each.episodeId === episode.id)
    return { ...episode, ...gesture?.kind === 'emotion-gesture' && this.permitted(gesture) && { gesture: gesture.gesture } }
  }

  /** The orders of the mounted scene's Natural performer, when it has one now. */
  private natural() {
    return this.options.scene()?.natural?.()
  }

  /** Natural only: the episode first, then its mood dose, so neither a hold nor a dose precedes the episode it accompanies. */
  private dispatchNatural(episode: NaturalEpisode | null, intents: readonly MindIntent[], hold: HoldCommand | null, at: number) {
    const scene = this.options.scene()
    if (episode)
      scene?.setEmotion(episode)
    for (const intent of intents) {
      if (intent.kind === 'mood')
        this.perform(intent)
    }
    if (hold) {
      // Like dispatchSlots: a scene that mounted after the last mute change has not heard it, and its
      // performer would keep an unstarted speech hold for the full unstarted expiry.
      scene?.setMuted(this.muted)
      scene?.applyHolds([hold], at)
    }
  }

  private dispatchSlots(commands: SlotCommand[], at: number) {
    if (!this.options.capabilities().face)
      return
    if (commands.length === 0)
      return
    const scene = this.options.scene()
    // The model, and with it the performer's muted flag, can mount after the last mute change.
    scene?.setMuted(this.muted)
    for (const refusal of scene?.applySlots(commands, at) ?? [])
      this.refuse({ cause: null, kind: 'entry', ...refusal })
  }
}

function roundMood(value: number) {
  return Math.round(value * 10) / 10
}

/** The diagnostics store actions the stage answers lab affect-trace requests with. */
type AffectTraceAnswers = Pick<ReturnType<typeof useNaturalMotionDiagnostics>, 'completeAffectTrace' | 'failAffectTrace'>

/** Starts or exports the stage conductor's affect recording for a lab request. */
export function answerAffectTraceRequest(conductor: StagePerformanceConductor, answers: AffectTraceAnswers, request: AffectTraceRequest) {
  if (request.action === 'start') {
    conductor.startRecording()
    answers.completeAffectTrace(request.id, null)
    return
  }
  const trace = conductor.exportTrace()
  if (trace)
    answers.completeAffectTrace(request.id, trace)
  else
    answers.failAffectTrace(request.id, 'no-recording')
}

/** Mood drifts slowly, so state feedback samples it at this period instead of every frame. */
const MOOD_SAMPLE_MS = 2000

/** The slow mood changes over minutes, so the resting face is recomputed at this period; Natural filters each step. */
export const FACE_BASELINE_SAMPLE_MS = 1000

/**
 * Creates the stage window's conductor. Creating the performance settings store here also makes
 * the stage window, the synchronization leader in Electron, the owner of its leader-routed
 * actions, so switches changed in the settings window take effect.
 *
 * The stage renderer is the only writer of the performance runtime state, the only owner of
 * the expression tool executors, and the only window that answers lab affect-trace requests.
 *
 * Every {@link FACE_BASELINE_SAMPLE_MS}, and once at creation, it reads `characterReading` and sends its face baseline
 * and its idle drive, with the active card's `idleHabits`, to the scene; no reading sends the neutral baseline and a
 * drive that follows only the hour.
 */
export function useStagePerformanceConductor(options: Pick<StagePerformanceConductorOptions, 'scene' | 'capabilities' | 'profile' | 'mind' | 'markMoment' | 'voice' | 'mindStage'> & {
  renderer: () => string | undefined
  expressionBackend: () => StageExpressionBackend | undefined
  /** The body tool port of the active scene; undefined when it has no body support (Live2D, classic MMD). */
  bodyPort?: () => BodyToolPort | undefined
  /** The action tool port of the active scene; consulted only with body declared. */
  actionPort?: () => ActionToolPort | undefined
  /** The labeled clips of the active scene, exposed or not; read reactively. */
  listActions?: () => readonly ListedAction[]
  /**
   * Whether the scene can perform its listed actions now; defaults to body declared. VRM Natural plays its library
   * acts without declaring body, so the stage answers for it.
   */
  performsActions?: () => boolean
  /** Reads the Natural mood of the mounted model, or `null` when none runs. */
  mood: () => PerformanceMoodSnapshot | null
  /**
   * The active card's replicated character reading the resting face follows, or `null` for none.
   *
   * @default () => null
   */
  characterReading?: () => CharacterReading | null
  /**
   * The active card's idle habits, which the idle drive carries to Natural's weights; `undefined` for none.
   *
   * @default () => undefined
   */
  idleHabits?: () => IdleHabits | undefined
}) {
  const performanceSettings = useExpressionPerformanceSettings()
  const behaviorSettings = useCharacterBehaviorSettings()
  const expressions: StageExpressionBackend = {
    get catalog() { return options.expressionBackend()?.catalog ?? [] },
    get modelId() { return options.expressionBackend()?.modelId ?? '' },
    get llmEligibleEntries() { return options.expressionBackend()?.llmEligibleEntries ?? [] },
    get leases() { return options.expressionBackend()?.leases ?? { face: null, effect: null, prop: null } },
  }
  const runtimeState = usePerformanceRuntimeState()
  const catalogMirror = useStageExpressionCatalogStore()
  let publishedModelId = ''
  // Only the local renderer is watched. Receiving the mirrored snapshot in another window never republishes it.
  watch([() => expressions.modelId, () => expressions.catalog], ([modelId, catalog]) => {
    catalogMirror.publish(modelId, catalog)
    publishedModelId = modelId
  }, { immediate: true, deep: true })
  // The shared document; the conductor applies each signal's character profile on top of it.
  const settingsDocument = computed(() => ({ ...performanceSettings.document, ...behaviorSettings.document.emotion }))
  /**
   * The settings the Natural scene performs with: the document under the active card's profile.
   * Mood doses do not depend on it, because each episode carries its own character's gain. The
   * continuous parameters, mood decay and the band shapes, follow the active card: one model
   * shows one character over time. An equal result keeps its identity, so the scene does not
   * re-apply unchanged settings.
   */
  const settings = computed<ExpressionPerformanceSettings>((previous) => {
    const next = resolveEffectiveSettings(settingsDocument.value, options.profile?.(undefined)).settings
    return previous && JSON.stringify(previous) === JSON.stringify(next) ? previous : next
  })
  const conductor = new StagePerformanceConductor({
    ...options,
    settings: () => settingsDocument.value,
    catalog: () => expressions.catalog,
    modelId: () => expressions.modelId,
    seed: crypto.getRandomValues(new Uint32Array(1))[0],
  })

  watch([() => options.scene(), () => options.capabilities()], () => conductor.syncScene(), { immediate: true })

  const exposed = computed(() => options.capabilities().face ? toExposedExpressions(expressions.llmEligibleEntries) : [])
  const performsActions = () => options.performsActions?.() ?? options.capabilities().body
  const exposedActions = computed(() => performsActions() ? toExposedActions(options.listActions?.() ?? []) : [])
  const active = computed(() => activeExpressionsOf(expressions))
  const moodWanted = computed(() => settings.value.stateFeedback && settings.value.mood && options.capabilities().posture)
  const mood = shallowRef<PerformanceMoodSnapshot | null>(null)
  function sampleMood() {
    const value = moodWanted.value ? options.mood() : null
    const next = value && { valence: roundMood(value.valence), arousal: roundMood(value.arousal), tension: roundMood(value.tension) }
    if (JSON.stringify(next) !== JSON.stringify(mood.value))
      mood.value = next
  }
  useIntervalFn(sampleMood, MOOD_SAMPLE_MS)
  watch(moodWanted, sampleMood, { immediate: true })
  function sendFaceBaseline() {
    conductor.faceBaseline(faceBaselineOf(options.characterReading?.() ?? null, Date.now()))
  }
  useIntervalFn(sendFaceBaseline, FACE_BASELINE_SAMPLE_MS)
  sendFaceBaseline()
  function sendIdleDrive() {
    const now = new Date()
    const habits = options.idleHabits?.()
    conductor.idleDrive({
      ...idleDriveOf(options.characterReading?.() ?? null, now.getTime(), localHourOf(now.getTime())),
      // The scene narrows this, and the user's setting turns the drive off.
      rate: 1,
      ...habits && { habits },
    })
  }
  useIntervalFn(sendIdleDrive, FACE_BASELINE_SAMPLE_MS)
  sendIdleDrive()

  watch([exposed, exposedActions, active, mood], () => {
    runtimeState.publish({ exposed: exposed.value, exposedActions: exposedActions.value, active: active.value, mood: mood.value })
  }, { immediate: true })

  useStageTools({
    stage: conductor,
    performer: expressions,
    exposed: () => exposed.value,
    exposedActions: () => exposedActions.value,
    bodyPort: () => options.capabilities().body ? options.bodyPort?.() : undefined,
    actionPort: () => options.capabilities().body ? options.actionPort?.() : undefined,
  })
  const diagnostics = useNaturalMotionDiagnostics()
  watch(() => diagnostics.affectTraceRequest, (request) => {
    if (request && options.renderer() === 'live2d')
      answerAffectTraceRequest(conductor, diagnostics, request)
  })

  onScopeDispose(() => {
    catalogMirror.clear(publishedModelId)
    conductor.dispose()
  })

  return { conductor, settings }
}
