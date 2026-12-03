import type { AffectSignal, AffectTrace, CatalogEntry, DeciderContext, ExpressionPerformanceSettings, ExpressionRefusal, PerformanceDecision, PerformanceProfile, SlotCommand, TimingEvent } from '@proj-airi/stage-shared/expression-performance'

import { SpeechOnsetDetector } from '@proj-airi/motion-driver-natural/speech-emphasis'
import { applyMappingWeights, createDecider, resolveEffectiveSettings, withAffectTrace } from '@proj-airi/stage-shared/expression-performance'

export type SpeechEvent = Extract<AffectSignal, { kind: 'speech' }>['event']
type Decider = ReturnType<typeof createDecider>
type DeciderState = ReturnType<Decider['initial']>
type TimerHandle = ReturnType<typeof setTimeout>

/** Timer functions for decider deadlines and pause detection. */
export interface StageDeciderTimers {
  setTimeout: (callback: () => void, ms: number) => TimerHandle
  clearTimeout: (handle: TimerHandle) => void
}

/** An affect recording keeps at most this many entries; the next one marks it truncated. */
export const maxAffectTraceEntries = 20_000

/** The turn a signal belongs to; deadline and muted signals belong to none. */
function turnOf(signal: AffectSignal): string | undefined {
  if (signal.kind === 'timing')
    return signal.event.turnId
  return signal.kind === 'deadline' || signal.kind === 'muted' ? undefined : signal.turnId
}

export interface StageDeciderOptions {
  /** Decider seed, fixed for the lifetime of the stage so traces can replay it. */
  seed: number
  settings: () => ExpressionPerformanceSettings
  catalog: () => readonly CatalogEntry[]
  /**
   * The card performance profile a signal plays under: the character of the signal's turn, or the active card for a
   * signal without a turn. `undefined` applies no profile.
   */
  profile: (turnId: string | undefined) => PerformanceProfile | undefined
  /** The id of the mounted model, which keys the profile's mapping weights. */
  modelId: () => string
  /** Monotonic seconds; the conductor shares its clock. */
  clock: () => number
  timers: StageDeciderTimers
  /**
   * Applies the slot commands of a decision this module reaches on its own: playback, timing events, pauses,
   * deadlines, and mute changes. {@link StageDecider.decide} returns its decision instead.
   */
  apply: (commands: SlotCommand[], at: number) => void
  /** Hears each entry a decision could not show. */
  refuse: (refusal: ExpressionRefusal) => void
}

/**
 * The decider one stage runs: it owns the decider state, feeds the decider the signals it derives from playback and
 * its own clock, and records affect traces. It needs no character mind, so a reaction episode or a named entry is
 * any signal its caller builds.
 *
 * State model: one decider state, seeded once, and the playback it has seen. A decider switch in the settings keeps
 * the seed, so both deciders replay from the same randomness.
 *
 * Timing events: it derives `TimingEvent`s from playback and sends them to the decider as `timing` signals, each
 * carrying its turn id:
 * - `sentence_start` on a clip start whose clip begins a sentence;
 * - `pause` once per gap, when no clip of the turn starts within `timing.pauseSeconds` after a clip end and the turn
 *   has not ended;
 * - `utterance_end` once per turn, on its first turn end;
 * - `emphasis` on a voice onset while a clip plays, at most once per `timing.emphasisRefractory`.
 *
 * Deadlines: after every decision it arms one timer for `decider.nextDeadline`; a newer decision re-arms or cancels
 * it. When the timer reaches the deadline, it yields once through a zero-delay timer, so playback callbacks queued
 * for the same instant and pauses due by then reach the decider first. The deadline is sent only if no decision since
 * then cancelled or replaced it. Its signal time is the deadline itself, or the latest signal time if that is later.
 * Timers start only from these inputs; `dispose` cancels every pending timer.
 *
 * Character profiles: every signal is decided under the effective context of its character (see `profile`):
 * `resolveEffectiveSettings` scales the mood dynamics and `applyMappingWeights` scales or disables catalog mappings.
 * {@link StageDecider.context} also returns the profile's `expressiveness` for the caller that scales an emotion.
 *
 * Affect recording: an explicit session (see {@link StageDecider.startRecording}).
 */
export class StageDecider {
  readonly seed: number
  private decider: Decider
  private kind: ExpressionPerformanceSettings['decider']
  private state: DeciderState
  /** The armed deadline timer, or its same-instant yield, and the decider deadline it serves. */
  private deadline: { at: number, handle: TimerHandle } | undefined
  /** The latest signal time the decider received; deadline signals never go back before it. */
  private lastSignalAt = Number.NEGATIVE_INFINITY
  /** Pending pause timers by turn id, with the signal time each pause is due at. */
  private readonly pauses = new Map<string, { at: number, handle: TimerHandle }>()
  /** Turns whose utterance already ended; a repeated turn end sends no second `utterance_end`. */
  private readonly endedTurns = new Set<string>()
  /** The clip that plays now; voice onsets become emphasis events of its turn. */
  private playing: { turnId: string, clipId: string } | undefined
  private readonly onsets = new SpeechOnsetDetector()
  private lastLevelAt: number | undefined
  private lastEmphasisAt = Number.NEGATIVE_INFINITY
  private timingSeq = 0
  /** The open affect recording and the JSON of the last context it recorded. */
  private recording: { trace: Omit<AffectTrace, 'endAt'>, context: string } | undefined

  constructor(private readonly options: StageDeciderOptions) {
    this.seed = options.seed
    this.kind = options.settings().decider
    this.decider = this.createTracedDecider(this.kind)
    this.state = this.decider.initial(this.seed)
  }

  /** Applies the card profile of a turn's character, or of the active card, to the settings and the catalog. */
  context(turnId: string | undefined): { context: DeciderContext, expressiveness: number } {
    const profile = this.options.profile(turnId)
    const { settings, expressiveness } = resolveEffectiveSettings(this.options.settings(), profile)
    const catalog = applyMappingWeights(this.options.catalog(), this.options.modelId(), profile)
    return { context: { catalog, settings }, expressiveness }
  }

  /**
   * Decides one signal under `context`, by default the effective context of the signal's turn, and returns the
   * decision for the caller to apply. Its refusals already reached `refuse`.
   */
  decide(signal: AffectSignal, context = this.context(turnOf(signal)).context): PerformanceDecision {
    if (context.settings.decider !== this.kind) {
      this.kind = context.settings.decider
      this.decider = this.createTracedDecider(this.kind)
      this.state = this.decider.initial(this.seed)
      if (this.recording)
        this.recording.trace.truncated = true
    }
    this.recordContext(context)
    const result = this.decider.decide(signal, context, this.state)
    for (const refusal of result.decision.refusals ?? [])
      this.options.refuse(refusal)
    this.state = result.state
    this.lastSignalAt = Math.max(this.lastSignalAt, signal.at)
    this.armDeadline()
    return result.decision
  }

  /**
   * A clip of `turnId` started at `at`. `sentenceStart` comes from the speech clip; streaming-provider clips have no
   * sentence alignment and leave it undefined, so they produce no `sentence_start`.
   */
  clipStart(turnId: string, clipId: string, at: number, sentenceStart?: boolean) {
    this.cancelPause(turnId)
    this.playing = { turnId, clipId }
    this.speech('clip-start', turnId, at, clipId)
    if (sentenceStart)
      this.timing('sentence_start', turnId)
  }

  /** A stopped or failed clip ends its turn's speech leases at once; an ended clip extends them. */
  clipEnd(turnId: string, clipId: string, status: 'ended' | 'stopped' | 'failed', at: number) {
    if (this.playing?.clipId === clipId)
      this.playing = undefined
    this.speech(status === 'ended' ? 'clip-end' : 'clip-stopped', turnId, at, clipId)
    if (!this.endedTurns.has(turnId))
      this.armPause(turnId)
  }

  turnEnd(turnId: string, at: number) {
    this.cancelPause(turnId)
    if (this.playing?.turnId === turnId)
      this.playing = undefined
    this.speech('turn-end', turnId, at)
    if (this.endedTurns.has(turnId))
      return
    this.endedTurns.add(turnId)
    this.timing('utterance_end', turnId)
  }

  /**
   * Feeds the lipsync mouth level, unscaled in [0, 1], from the stage's animation-frame loop. Onsets use the Natural
   * emphasis detector. They become `emphasis` events only while a clip plays, and the refractory period applies to
   * emitted events only.
   */
  sampleVoiceLevel(level: number) {
    const at = this.options.clock()
    const dt = this.lastLevelAt === undefined ? 0 : Math.max(0, at - this.lastLevelAt)
    this.lastLevelAt = at
    if (!this.onsets.step(dt, level) || !this.playing)
      return
    if (at - this.lastEmphasisAt < this.options.settings().timing.emphasisRefractory)
      return
    this.lastEmphasisAt = at
    this.timing('emphasis', this.playing.turnId)
  }

  /** The stage's mute flag changed at `at`. */
  setMuted(muted: boolean, at: number) {
    this.options.apply(this.decide({ kind: 'muted', muted, at }).slots, at)
  }

  /**
   * Starts an affect recording and replaces any open one. The trace starts from a copy of the decider state and the
   * effective context of the active card. Every later decider signal is appended in order, with the episode its
   * caller decided, so a replay needs no mind. A context entry precedes the first signal whose effective context
   * differs from the last recorded one, so replay applies settings, catalog, and profile changes exactly where the
   * live decider saw them. A recording keeps at most {@link maxAffectTraceEntries} entries; the next entry marks it
   * truncated and stops it. A decider switch also marks it truncated, because the switch resets the decider state.
   */
  startRecording() {
    const context = JSON.stringify(this.context(undefined).context)
    this.recording = {
      context,
      trace: {
        version: 3,
        decider: this.kind,
        checkpoint: structuredClone(this.state),
        initialContext: JSON.parse(context) as DeciderContext,
        entries: [],
        truncated: false,
      },
    }
  }

  /**
   * Returns the open recording as an affect trace that ends now, or `undefined` when no recording is open. Recording
   * continues, so a later export contains this one.
   */
  exportTrace(): AffectTrace | undefined {
    const trace = this.recording?.trace
    return trace && { ...trace, entries: [...trace.entries], endAt: this.options.clock() }
  }

  /** Cancels the pending deadline and pause timers; the decider receives no further timed signals. */
  dispose() {
    if (this.deadline)
      this.options.timers.clearTimeout(this.deadline.handle)
    this.deadline = undefined
    for (const turnId of [...this.pauses.keys()])
      this.cancelPause(turnId)
  }

  private speech(event: SpeechEvent, turnId: string, at: number, clipId?: string) {
    this.options.apply(this.decide({ kind: 'speech', event, turnId, clipId, at }).slots, at)
  }

  private timing(kind: TimingEvent['kind'], turnId: string) {
    const at = this.options.clock()
    const event: TimingEvent = { id: `timing-${++this.timingSeq}`, kind, turnId, at }
    this.options.apply(this.decide({ kind: 'timing', event, at }).slots, at)
  }

  private armPause(turnId: string) {
    this.cancelPause(turnId)
    const seconds = this.options.settings().timing.pauseSeconds
    const handle = this.options.timers.setTimeout(() => {
      this.pauses.delete(turnId)
      this.timing('pause', turnId)
    }, seconds * 1000)
    this.pauses.set(turnId, { at: this.options.clock() + seconds, handle })
  }

  private cancelPause(turnId: string) {
    const pause = this.pauses.get(turnId)
    if (!pause)
      return
    this.options.timers.clearTimeout(pause.handle)
    this.pauses.delete(turnId)
  }

  /** Re-arms the deadline timer for the decider's current state; an unchanged deadline keeps its timer. */
  private armDeadline() {
    const at = this.decider.nextDeadline(this.state)
    if (at === this.deadline?.at)
      return
    if (this.deadline)
      this.options.timers.clearTimeout(this.deadline.handle)
    this.deadline = undefined
    if (at === null)
      return
    const handle = this.options.timers.setTimeout(() => this.fireDeadline(at), Math.max(0, (at - this.options.clock()) * 1000))
    this.deadline = { at, handle }
  }

  /**
   * The timer reached `due`. Playback callbacks queued for the same instant run before a timer created now, so the
   * deadline yields once; the yield replaces the record, which keeps `armDeadline` able to cancel or replace the
   * deadline meanwhile.
   */
  private fireDeadline(due: number) {
    const handle = this.options.timers.setTimeout(() => this.deliverDeadline(due), 0)
    this.deadline = { at: due, handle }
  }

  private deliverDeadline(due: number) {
    const pending = this.deadline
    // Pauses due by the deadline are playback-derived events, so the decider sees them first.
    for (const [turnId, pause] of [...this.pauses].sort(([, a], [, b]) => a.at - b.at)) {
      if (pause.at > due)
        break
      this.cancelPause(turnId)
      this.timing('pause', turnId)
    }
    // A decision since the timer fired cancelled or replaced this deadline; it is obsolete.
    if (this.deadline !== pending)
      return
    this.deadline = undefined
    const at = Math.max(due, this.lastSignalAt)
    this.options.apply(this.decide({ kind: 'deadline', at }).slots, at)
  }

  /** The trace wrapper records each signal before the decider sees it. */
  private createTracedDecider(kind: ExpressionPerformanceSettings['decider']): Decider {
    return withAffectTrace(createDecider(kind), signal => this.record({ type: 'signal', signal }))
  }

  private record(entry: AffectTrace['entries'][number]) {
    const trace = this.recording?.trace
    if (!trace || trace.truncated)
      return
    if (trace.entries.length >= maxAffectTraceEntries) {
      trace.truncated = true
      return
    }
    trace.entries.push(entry)
  }

  /** Records the context as plain JSON when it differs from the last recorded one. */
  private recordContext(context: DeciderContext) {
    const recording = this.recording
    if (!recording || recording.trace.truncated)
      return
    const json = JSON.stringify(context)
    if (json === recording.context)
      return
    recording.context = json
    this.record({ type: 'context', context: JSON.parse(json) as DeciderContext })
  }
}
