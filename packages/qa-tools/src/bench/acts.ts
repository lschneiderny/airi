import type { MotionQaEvent, MotionQaEventsResult } from '@proj-airi/stage-shared/motion-scenario'

import type { IdleActSpan, TakeEvent } from '../take/timeline'

import { pairIdleActs } from '../take/timeline'

/**
 * Which idle acts the performer reported during a bench launch's measured span, read from the motion QA bridge's event
 * ring once before the span and once after it, so no bridge call falls inside the timed section. It never judges the
 * acts and never feeds the perf record.
 */

/** The bridge `state` fields that tell whether acts could run; each is null when the answer lacked it. */
export interface BenchActState {
  performanceMode: string | null
  away: boolean | null
  idleActivities: boolean | null
  modelLoaded: boolean | null
}

export interface BenchObservedAct {
  behaviour: string
  order: IdleActSpan['order']
  /** Seconds from the start of the span; negative for an act already running; null when its start was not read. */
  startSeconds: number | null
  /** Seconds from the start of the span; past the span's length for an act still running at its end; null when no end was read. */
  endSeconds: number | null
  /** Null when its start was evicted, so whether it began before the span is unknown. */
  runningAtStart: boolean | null
  /** Null when no end was read but events after the span start were evicted, so its end may have been lost. */
  runningAtEnd: boolean | null
  /** Seconds of the act inside the span; null when the coverage is not `observed`. */
  measuredSeconds: number | null
}

/**
 * `observed`: every event of the launch up to the after-read was read. `incomplete`: some were lost, and `gaps` says
 * which part of the record that leaves uncertain. `missing`: a read failed, and nothing is known about the span.
 */
export type BenchActCoverage = 'observed' | 'incomplete' | 'missing'

export interface BenchActObservation {
  coverage: BenchActCoverage
  /** Why the coverage is not `observed`; empty when it is. */
  gaps: string[]
  spanSeconds: number
  /** Acts that overlap the span, in start order. Empty with `observed` coverage is a span in which no act ran. */
  acts: BenchObservedAct[]
  /** Acts that started inside the span. */
  starts: number
  /** Behaviours of the acts that overlap the span. */
  behaviours: string[]
  /** Seconds of the span with at least one act running; null unless the coverage is `observed`. */
  actSeconds: number | null
  /** Stretches of the span with no act running, in seconds from its start; null unless the coverage is `observed`. */
  quiet: { from: number, to: number }[] | null
  state: { atStart: BenchActState | null, atEnd: BenchActState | null }
}

export interface BenchActReads {
  startMs: number
  endMs: number
  /** Every event the ring held, read before the span; null when the read failed. */
  before: MotionQaEventsResult | null
  /** The whole ring, read after the span; null when the read failed. */
  after: MotionQaEventsResult | null
  /** Raw bridge `state` answers next to each read; null when the read failed. */
  stateBefore: unknown
  stateAfter: unknown
}

/** Reads the act-relevant fields of a `state` answer without its schema, because a benched commit's contract can differ. */
export function readActState(state: unknown): BenchActState | null {
  if (typeof state !== 'object' || state === null)
    return null
  const record = state as Record<string, unknown>
  const performance = typeof record.performance === 'object' && record.performance !== null ? record.performance as Record<string, unknown> : null
  return {
    performanceMode: typeof record.performanceMode === 'string' ? record.performanceMode : null,
    away: typeof performance?.away === 'boolean' ? performance.away : null,
    idleActivities: typeof record.idleActivities === 'boolean' ? record.idleActivities : null,
    modelLoaded: typeof record.modelLoaded === 'boolean' ? record.modelLoaded : null,
  }
}

function round(seconds: number): number {
  return Math.round(seconds * 1000) / 1000
}

export function observeBenchActs(reads: BenchActReads): BenchActObservation {
  const spanSeconds = round((reads.endMs - reads.startMs) / 1000)
  const state = { atStart: readActState(reads.stateBefore), atEnd: readActState(reads.stateAfter) }
  const empty = { spanSeconds, acts: [], starts: 0, behaviours: [], actSeconds: null, quiet: null, state }
  if (!reads.before || !reads.after) {
    const failed = [!reads.before && 'before', !reads.after && 'after'].filter(Boolean).join(' and ')
    return { coverage: 'missing', gaps: [`the event read ${failed} the span failed`], ...empty }
  }

  // A reloaded renderer starts a new ring at seq 1: the second read then describes another page, not the span. The
  // first read's last event must still be in the ring as it was, unless the ring evicted it since.
  const anchor = reads.before.events.at(-1)
  const kept = anchor && reads.after.events.find(event => event.seq === anchor.seq)
  const evicted = anchor !== undefined && (reads.after.events[0]?.seq ?? reads.after.lastSeq + 1) > anchor.seq
  if (reads.after.lastSeq < reads.before.lastSeq || (anchor && !evicted && kept?.time !== anchor.time))
    return { coverage: 'missing', gaps: ['the event ring changed between the reads, so the stage page reloaded'], ...empty }

  const gaps: string[] = []
  const firstSeq = reads.before.events[0]?.seq ?? reads.before.lastSeq + 1
  if (reads.before.dropped > 0 || firstSeq > 1)
    gaps.push(`events 1-${firstSeq - 1} were evicted before the span, so an act already running at its start may be missing`)
  const expected = reads.after.lastSeq - reads.before.lastSeq
  const received = reads.after.events.filter(event => event.seq > reads.before!.lastSeq).length
  const lostAfterStart = received < expected
  if (lostAfterStart)
    gaps.push(`${expected - received} of ${expected} events after seq ${reads.before.lastSeq} were evicted before the after-read, so acts inside the span may be missing`)

  const toSeconds = (event: MotionQaEvent): TakeEvent => ({ ...event, t: (event.time - reads.startMs) / 1000 })
  const early = reads.before.events.map(toSeconds)
  const late = reads.after.events.filter(event => event.seq > reads.before!.lastSeq).map(toSeconds)
  const events = [...early, ...late]
  const span = spanSeconds
  // Across evicted events a start must not pair with the end of a later act of its kind, so each side pairs alone;
  // an act left open before such a gap has an unknown end.
  const paired: { behaviour: string, order: IdleActSpan['order'], t: number | null, endT: number | null, endUnknown?: boolean }[] = lostAfterStart
    ? [...pairIdleActs(early, events).map(act => ({ ...act, endUnknown: act.endT === null })), ...pairIdleActs(late, events)]
    : pairIdleActs(events)
  // An end whose start was evicted: the act ran from an unknown time.
  const matchedEnds = new Set(paired.flatMap(act => act.endT === null ? [] : [`${act.behaviour}@${act.endT}`]))
  for (const event of events) {
    if (event.kind === 'idle' && event.payload.phase === 'end' && !matchedEnds.has(`${String(event.payload.behaviour)}@${event.t}`))
      paired.push({ behaviour: String(event.payload.behaviour), order: 'unordered', t: null, endT: event.t })
  }

  const acts: BenchObservedAct[] = paired
    .filter(act => (act.t === null || act.t < span) && (act.endT === null || act.endT > 0))
    .map((act) => {
      const from = Math.max(0, act.t ?? 0)
      const to = Math.min(span, act.endT ?? span)
      return {
        behaviour: act.behaviour,
        order: act.order,
        startSeconds: act.t === null ? null : round(act.t),
        endSeconds: act.endT === null ? null : round(act.endT),
        runningAtStart: act.t === null ? null : act.t < 0,
        runningAtEnd: act.endUnknown ? null : act.endT === null || act.endT >= span,
        // Across lost events a start may pair with the end of a later act of the same kind, so no duration is trusted.
        measuredSeconds: gaps.length ? null : round(Math.max(0, to - from)),
      }
    })
    .sort((a, b) => (a.startSeconds ?? -Infinity) - (b.startSeconds ?? -Infinity))

  const covered = acts.map(act => ({ from: Math.max(0, act.startSeconds ?? 0), to: Math.min(span, act.endSeconds ?? span) })).sort((a, b) => a.from - b.from)
  const quiet: { from: number, to: number }[] = []
  let actSeconds = 0
  let cursor = 0
  for (const part of covered) {
    if (part.from > cursor)
      quiet.push({ from: round(cursor), to: round(part.from) })
    if (part.to > cursor) {
      actSeconds += part.to - Math.max(cursor, part.from)
      cursor = part.to
    }
  }
  if (cursor < span)
    quiet.push({ from: round(cursor), to: span })

  // With events lost, an act could hide in any stretch, so only a complete reading gives act time and quiet stretches.
  const complete = gaps.length === 0
  return {
    coverage: complete ? 'observed' : 'incomplete',
    gaps,
    spanSeconds,
    acts,
    starts: acts.filter(act => act.runningAtStart === false).length,
    behaviours: [...new Set(acts.map(act => act.behaviour))],
    actSeconds: complete ? round(actSeconds) : null,
    quiet: complete ? quiet : null,
    state,
  }
}

function describeState(state: BenchActState | null): string {
  if (!state)
    return 'unknown'
  return `${state.performanceMode ?? 'unknown'}${state.away ? ' (away)' : ''}`
}

/** One log line: the coverage, each act with its start in the span, the act time and the longest quiet stretch. */
export function formatBenchActs(observation: BenchActObservation): string {
  const { state } = observation
  const settings = state.atStart?.idleActivities === false ? ', idle activities off' : state.atStart?.idleActivities === null || !state.atStart ? ', idle activities unknown' : ''
  const mode = `mode ${describeState(state.atStart)} to ${describeState(state.atEnd)}${settings}`
  if (observation.coverage === 'missing')
    return `acts missing (${observation.gaps.join('; ')}); ${mode}`
  const acts = observation.acts.map((act) => {
    const start = act.startSeconds === null ? 'start unread' : act.runningAtStart ? 'running at start' : `${act.startSeconds.toFixed(1)} s`
    const end = act.runningAtEnd === null ? ', end unread' : act.runningAtEnd ? ', running at end' : ''
    return `${act.behaviour} ${act.order} ${start}${end}`
  })
  const times = observation.actSeconds === null || observation.quiet === null
    ? ''
    : `; act time ${observation.actSeconds.toFixed(1)} s, longest quiet ${Math.max(0, ...observation.quiet.map(part => part.to - part.from)).toFixed(1)} s`
  const span = `the ${observation.spanSeconds.toFixed(0)} s span`
  const body = acts.length
    ? `${observation.starts} started in ${span}: ${acts.join('; ')}${times}`
    : observation.coverage === 'observed' ? `none ran in ${span}` : `none read in ${span}`
  const gaps = observation.coverage === 'incomplete' ? ` (incomplete: ${observation.gaps.join('; ')})` : ''
  return `acts ${observation.coverage}${gaps}: ${body}; ${mode}`
}
