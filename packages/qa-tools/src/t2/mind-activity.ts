import type { MindStep } from '@proj-airi/character-mind'
import type { IdleBehaviourKind, NaturalIdleDrive } from '@proj-airi/motion-driver-natural/idle-activities'
import type { IdleReport } from '@proj-airi/motion-driver-natural/idle-schedule'
import type { PerformanceMode } from '@proj-airi/stage-shared/performance-state'

/**
 * The neutral drive of a pacing run: Natural's documented all-zero drive ("a rested daytime character who talked a
 * moment ago") at the default rate, on a host without a whole body, with no errands listed. No music, sleep pressure,
 * errand, request or interruption reaches the run.
 */
export const LIVE2D_NEUTRAL_DRIVE: Readonly<NaturalIdleDrive> = { energy: 0, valence: 0, tension: 0, sleepiness: 0, solitude: 0, rate: 1 }

/**
 * Who started a behavior: the mind's own schedule, a manual request (`idle-play`, as the lab sends it), or the body
 * language around a line (`cue`), which no order starts.
 */
export type ActivityOrigin = 'autonomous' | 'manual' | 'cue'

/** One thing a mind run saw, at sim seconds `at`. */
export type MindActivityEvent
  = | { at: number, kind: 'mode', mode: PerformanceMode }
  /** A manual request was sent, as the lab sends `idle-play`; the mind's answer, if any, follows as an order. */
    | { at: number, kind: 'request', act: IdleBehaviourKind }
  /** The mind dispatched an idle act order. */
    | { at: number, kind: 'order', intentId: string, act: IdleBehaviourKind, requested: boolean, seed: number }
  /** The mind refused before any dispatch, for a channel the stage did not declare. */
    | { at: number, kind: 'declined', intentKind: string, reason: string }
  /** Natural refused a dispatched order. */
    | { at: number, kind: 'refused', origin: ActivityOrigin, act: IdleBehaviourKind, intentId: string }
    | { at: number, kind: 'start', origin: ActivityOrigin, act: IdleBehaviourKind, intentId: string | null, seq: number }
  /** `how` other than `finished` is an interruption: she let it go before its end. */
    | { at: number, kind: 'end', origin: ActivityOrigin, act: IdleBehaviourKind, seq: number, how: 'finished' | 'released' | 'woken' | 'woken-on-request' }

/**
 * Turns the mind's steps and Natural's idle reports into one timeline that keeps autonomous starts, manual requests,
 * refusals and interruptions apart. Feed it every step and report batch in the order they happen.
 */
export class MindActivityLog {
  readonly events: MindActivityEvent[] = []
  private readonly orders = new Map<string, { act: IdleBehaviourKind, requested: boolean }>()
  private readonly running = new Map<number, ActivityOrigin>()

  mode(at: number, mode: PerformanceMode) {
    this.events.push({ at, kind: 'mode', mode })
  }

  request(at: number, act: IdleBehaviourKind) {
    this.events.push({ at, kind: 'request', act })
  }

  step(step: Pick<MindStep, 'intents' | 'refusals'>, at: number) {
    for (const intent of step.intents) {
      if (intent.kind !== 'idle-act')
        continue
      this.orders.set(intent.id, { act: intent.act, requested: intent.requested })
      this.events.push({ at, kind: 'order', intentId: intent.id, act: intent.act, requested: intent.requested, seed: intent.seed })
    }
    for (const refusal of step.refusals)
      this.events.push({ at, kind: 'declined', intentKind: refusal.kind, reason: refusal.reason })
  }

  reports(reports: readonly IdleReport[], at: number) {
    for (const report of reports) {
      switch (report.kind) {
        case 'started': {
          const origin = this.originOf(report.intentId)
          this.running.set(report.seq, origin)
          this.events.push({ at, kind: 'start', origin, act: report.act, intentId: report.intentId, seq: report.seq })
          break
        }
        case 'ended': {
          const origin = this.running.get(report.seq) ?? 'cue'
          this.running.delete(report.seq)
          this.events.push({ at, kind: 'end', origin, act: report.act, seq: report.seq, how: report.how })
          break
        }
        case 'refused': {
          const order = this.orders.get(report.intentId)
          // Only idle-act orders are logged; an errand's refusal has no act.
          if (order)
            this.events.push({ at, kind: 'refused', origin: order.requested ? 'manual' : 'autonomous', act: order.act, intentId: report.intentId })
          break
        }
        default:
          break
      }
    }
  }

  private originOf(intentId: string | null): ActivityOrigin {
    const order = intentId === null ? undefined : this.orders.get(intentId)
    if (!order)
      return 'cue'
    return order.requested ? 'manual' : 'autonomous'
  }
}

/** One timeline of a pacing run: a session of one seed. */
export interface PacingSession {
  seed: number
  durationSeconds: number
  events: readonly MindActivityEvent[]
}

export interface WaitDistribution {
  /** Completed waits: from the start of a mode span, or the end of the behavior before, to an autonomous start. */
  n: number
  /** Waits still open when their span ended; they are not in the quantiles. */
  censored: number
  mean: number | null
  p10: number | null
  p25: number | null
  p50: number | null
  p75: number | null
  p90: number | null
  max: number | null
}

export interface ModePacing {
  /** Spans of this mode: a session, or the part of one between mode changes. */
  spans: number
  /** Spans with no autonomous start; they count in every mean. */
  emptySpans: number
  autonomousStarts: number
  meanStartsPerSpan: number | null
  meanDistinctPerSpan: number | null
  /** Autonomous starts that ended before their end, counted in the starts as well. */
  interruptedStarts: number
  /** Autonomous orders Natural refused; they are not starts. */
  refusals: number
  manualStarts: number
  waits: WaitDistribution
  /** The third start of each A-B-A among consecutive autonomous starts of a span, overlaps allowed. Null share for no starts. */
  repeats: { count: number, starts: number, share: number | null }
}

export interface PacingReport {
  inputs: PacingInputs
  modes: Partial<Record<PerformanceMode, ModePacing>>
}

/** What makes two pacing reports comparable: equal inputs on another revision. */
export interface PacingInputs {
  seeds: number[]
  minutes: number
  hz: number
  modes: PerformanceMode[]
  drive: NaturalIdleDrive
  rig: string
}

/** Linear-interpolation quantile of sorted values. */
function quantile(sorted: readonly number[], q: number): number | null {
  if (sorted.length === 0)
    return null
  const position = (sorted.length - 1) * q
  const below = Math.floor(position)
  const above = Math.min(sorted.length - 1, below + 1)
  return sorted[below] + (sorted[above] - sorted[below]) * (position - below)
}

function distribution(waits: number[], censored: number): WaitDistribution {
  const sorted = waits.toSorted((a, b) => a - b)
  return {
    n: sorted.length,
    censored,
    mean: sorted.length === 0 ? null : sorted.reduce((sum, wait) => sum + wait, 0) / sorted.length,
    p10: quantile(sorted, 0.1),
    p25: quantile(sorted, 0.25),
    p50: quantile(sorted, 0.5),
    p75: quantile(sorted, 0.75),
    p90: quantile(sorted, 0.9),
    max: sorted.at(-1) ?? null,
  }
}

/** Counts the third start of every A-B-A (A differs from B) in a sequence of acts, overlapping runs included. */
export function countShortRepeats(acts: readonly IdleBehaviourKind[]): number {
  let repeats = 0
  for (let index = 2; index < acts.length; index++) {
    if (acts[index] === acts[index - 2] && acts[index] !== acts[index - 1])
      repeats++
  }
  return repeats
}

interface Span {
  mode: PerformanceMode
  from: number
  to: number
  events: MindActivityEvent[]
}

/** Splits a session at its mode changes; a session starts in `idle`, as the stage does. */
function spansOf(session: PacingSession): Span[] {
  const spans: Span[] = []
  let current: Span = { mode: 'idle', from: 0, to: session.durationSeconds, events: [] }
  for (const event of session.events) {
    if (event.kind === 'mode') {
      if (event.mode === current.mode)
        continue
      current.to = event.at
      if (current.to > current.from || current.events.length > 0)
        spans.push(current)
      current = { mode: event.mode, from: event.at, to: session.durationSeconds, events: [] }
      continue
    }
    current.events.push(event)
  }
  spans.push(current)
  return spans
}

/**
 * Pacing per mode over sessions, as #418 asks for it: mean autonomous starts and distinct acts per span including empty
 * spans, the waits before autonomous starts, and the share of short repeats. History resets at every session and mode
 * boundary. Refusals are not starts, interrupted starts are, and manual and cue starts are left out of the sequence.
 */
export function summarizePacing(sessions: readonly PacingSession[], inputs: PacingInputs): PacingReport {
  const byMode = new Map<PerformanceMode, Span[]>()
  for (const session of sessions) {
    for (const span of spansOf(session))
      byMode.set(span.mode, [...byMode.get(span.mode) ?? [], span])
  }
  const modes: PacingReport['modes'] = {}
  for (const [mode, spans] of byMode) {
    let starts = 0
    let distinct = 0
    let empty = 0
    let interrupted = 0
    let refusals = 0
    let manual = 0
    let repeats = 0
    let censored = 0
    const waits: number[] = []
    for (const span of spans) {
      const acts: IdleBehaviourKind[] = []
      const autonomousSeqs = new Set<number>()
      /** When she was last free: the span start or the latest end. Null while a behavior runs. */
      let freeSince: number | null = span.from
      for (const event of span.events) {
        if (event.kind === 'start') {
          if (event.origin === 'autonomous') {
            acts.push(event.act)
            autonomousSeqs.add(event.seq)
            if (freeSince !== null)
              waits.push(event.at - freeSince)
          }
          else if (event.origin === 'manual') {
            manual++
          }
          freeSince = null
        }
        else if (event.kind === 'end') {
          if (autonomousSeqs.has(event.seq) && event.how !== 'finished')
            interrupted++
          freeSince = event.at
        }
        else if (event.kind === 'refused' && event.origin === 'autonomous') {
          refusals++
        }
      }
      if (freeSince !== null && span.to > freeSince)
        censored++
      starts += acts.length
      distinct += new Set(acts).size
      if (acts.length === 0)
        empty++
      repeats += countShortRepeats(acts)
    }
    modes[mode] = {
      spans: spans.length,
      emptySpans: empty,
      autonomousStarts: starts,
      meanStartsPerSpan: spans.length === 0 ? null : starts / spans.length,
      meanDistinctPerSpan: spans.length === 0 ? null : distinct / spans.length,
      interruptedStarts: interrupted,
      refusals,
      manualStarts: manual,
      waits: distribution(waits, censored),
      repeats: { count: repeats, starts, share: starts === 0 ? null : repeats / starts },
    }
  }
  return { inputs, modes }
}

/** Why two reports cannot be compared, or null when their inputs match. */
export function pacingMismatch(a: PacingInputs, b: PacingInputs): string | null {
  const fields = ['seeds', 'minutes', 'hz', 'modes', 'drive', 'rig'] as const
  const differing = fields.filter(field => JSON.stringify(a[field]) !== JSON.stringify(b[field]))
  return differing.length === 0 ? null : `inputs differ in ${differing.join(', ')}`
}
