import type { MotionQaEvent, MotionQaState } from '@proj-airi/stage-shared/motion-scenario'

import { countShortRepeats } from '../t2/mind-activity'

/** The parts of a bridge `state` sample the timeline reads. */
export type TakeState = Pick<MotionQaState, 'modelLoaded' | 'performanceMode'> & Partial<Pick<MotionQaState, 'foreground'>> & {
  performance: Pick<NonNullable<MotionQaState['performance']>, 'away'> | null
}

/** One 1 Hz bridge `state` sample, `t` seconds after the take started; `state` is null when the call failed. */
export interface TakeStateSample {
  t: number
  state: TakeState | null
}

/** One bridge event, `t` seconds after the take started. */
export type TakeEvent = MotionQaEvent & { t: number }

export type TakePhase = 'watching' | 'idle'

/** Why a sampled second of a phase does not count toward its coverage. */
export type UncreditedReason = 'missing-sample' | 'model-not-loaded' | 'away' | 'asleep' | 'other-mode'

export interface TakeAct {
  /** Seconds into the take. */
  t: number
  behaviour: string
  /** The performance mode of the last state sample at or before the start; null before the first sample. */
  mode: string | null
  phase: TakePhase
  /**
   * `autonomous` for an order of the character mind's own schedule, `requested` for a manual order, `unordered` for a
   * start no idle-act order preceded within a second, such as a cue around a line or a performer-owned behaviour.
   */
  order: 'autonomous' | 'requested' | 'unordered'
  /** Seconds into the take of the matching end, or null when the take ended first. */
  endT: number | null
}

export interface TakePhaseSummary {
  phase: TakePhase
  plannedSeconds: number
  /** Seconds whose sample showed the phase's own mode, not away, not asleep, with the model loaded. */
  creditedSeconds: number
  uncredited: Partial<Record<UncreditedReason, number>>
  autonomousStarts: number
  distinctAutonomous: number
  /** Third starts of each A-B-A among the phase's consecutive autonomous starts, as `qa:live2d-mind pace` counts them. */
  shortRepeats: number
  cursorEpisodes: number
  /**
   * Seconds per frontmost app, as `<app> (own)` for AIRI's own windows or `<app> (other)`, `unknown` without a reading.
   * The frontmost app steers watching attention, so another session's window here means the take was not alone.
   */
  foreground: Record<string, number>
}

export interface TakeTimeline {
  phases: TakePhaseSummary[]
  acts: TakeAct[]
}

const SLEEP_BEHAVIOURS = new Set(['sleep'])
/** An order and its idle start are one mind step and one performer report apart. */
const ORDER_MATCH_SECONDS = 1

interface IdleActIntent {
  kind?: string
  act?: string
  requested?: boolean
}

function idleActIntents(event: TakeEvent): IdleActIntent[] {
  if (event.kind !== 'mind' || typeof event.payload.intents !== 'string')
    return []
  try {
    return (JSON.parse(event.payload.intents) as IdleActIntent[]).filter(intent => intent.kind === 'idle-act')
  }
  catch {
    return []
  }
}

/** One act the performer reported, paired from its `idle` start and end events. */
export interface IdleActSpan {
  /** Seconds of the start, on the clock of the events' `t`. */
  t: number
  behaviour: string
  /** See {@link TakeAct.order}. */
  order: TakeAct['order']
  /** Seconds of the matching end, or null when no end followed in `events`. */
  endT: number | null
}

/**
 * Pairs each `idle` start in `events` with the next end of the same behaviour, and names its order from the idle-act
 * intent of a `mind` step in `orders` at most a second before it. An end with no start in `events` is skipped.
 * `orders` defaults to `events`; pass a wider list when the starts are cut to a span but an order may precede it.
 */
export function pairIdleActs(events: readonly TakeEvent[], orders: readonly TakeEvent[] = events): IdleActSpan[] {
  const pending = orders.flatMap(event => idleActIntents(event).map(intent => ({ t: event.t, act: String(intent.act), requested: intent.requested === true, used: false })))
  const acts: IdleActSpan[] = []
  const open = new Map<string, IdleActSpan>()
  for (const event of [...events].sort((a, b) => a.t - b.t)) {
    if (event.kind !== 'idle')
      continue
    const behaviour = String(event.payload.behaviour)
    if (event.payload.phase === 'start') {
      const order = pending.find(candidate => !candidate.used && candidate.act === behaviour && event.t - candidate.t >= -0.05 && event.t - candidate.t <= ORDER_MATCH_SECONDS)
      if (order)
        order.used = true
      const act: IdleActSpan = { t: event.t, behaviour, order: order ? (order.requested ? 'requested' : 'autonomous') : 'unordered', endT: null }
      acts.push(act)
      open.set(behaviour, act)
    }
    else {
      const act = open.get(behaviour)
      if (act) {
        act.endT = event.t
        open.delete(behaviour)
      }
    }
  }
  return acts
}

/** Seconds a state sample describes; after that the take has no reading until the next one. */
const sampleLife = 2

/**
 * Reads a desktop take's samples and events into its coverage and acts. Each state sample stands for the time until
 * the next one, two seconds at most, so credited seconds follow the 1 Hz sampling and a gap is never credited. A second counts toward its
 * planned phase only when the sample shows that phase's mode, the user present, no sleep under way, and the model
 * loaded; anything else is reported by reason and never credited.
 */
export function summarizeTake(input: { watchSeconds: number, idleSeconds: number, states: readonly TakeStateSample[], events: readonly TakeEvent[] }): TakeTimeline {
  const total = input.watchSeconds + input.idleSeconds
  const phaseAt = (t: number): TakePhase => t < input.watchSeconds ? 'watching' : 'idle'
  const states = [...input.states].filter(sample => sample.t >= 0 && sample.t < total).sort((a, b) => a.t - b.t)
  const events = [...input.events].sort((a, b) => a.t - b.t)

  // Sleep spans from the performer's own reports.
  const sleeping: { from: number, to: number }[] = []
  let sleepFrom: number | null = null
  for (const event of events) {
    if (event.kind !== 'idle' || !SLEEP_BEHAVIOURS.has(String(event.payload.behaviour)))
      continue
    if (event.payload.phase === 'start') {
      sleepFrom ??= event.t
    }
    else if (sleepFrom !== null) {
      sleeping.push({ from: sleepFrom, to: event.t })
      sleepFrom = null
    }
  }
  if (sleepFrom !== null)
    sleeping.push({ from: sleepFrom, to: total })
  const asleepAt = (t: number) => sleeping.some(span => t >= span.from && t < span.to)

  const phases = new Map<TakePhase, TakePhaseSummary>(([['watching', input.watchSeconds], ['idle', input.idleSeconds]] as const).map(([phase, seconds]) => [phase, {
    phase,
    plannedSeconds: seconds,
    creditedSeconds: 0,
    uncredited: {},
    autonomousStarts: 0,
    distinctAutonomous: 0,
    shortRepeats: 0,
    cursorEpisodes: 0,
    foreground: {},
  }]))
  const addUncredited = (phase: TakePhase, reason: UncreditedReason, seconds: number) => {
    const summary = phases.get(phase)!
    summary.uncredited[reason] = (summary.uncredited[reason] ?? 0) + seconds
  }

  // Walk the take in sample intervals, split where a sample expires, where sleep starts or ends, and at the phase boundary.
  const cuts = [0, ...states.flatMap(sample => [sample.t, sample.t + sampleLife]), ...sleeping.flatMap(span => [span.from, span.to]), input.watchSeconds, total].filter((t, index, all) => t >= 0 && t <= total && all.indexOf(t) === index).sort((a, b) => a - b)
  let sampleIndex = -1
  for (let index = 0; index + 1 < cuts.length; index++) {
    const from = cuts[index]
    const to = cuts[index + 1]
    while (sampleIndex + 1 < states.length && states[sampleIndex + 1].t <= from)
      sampleIndex++
    const phase = phaseAt(from)
    const sample = sampleIndex >= 0 ? states[sampleIndex] : undefined
    const state = sample && from < sample.t + sampleLife ? sample.state : null
    const seconds = to - from
    if (state) {
      const app = state.foreground ? `${state.foreground.exeName ?? 'unknown'} (${state.foreground.ownProcess ? 'own' : 'other'})` : 'unknown'
      const foreground = phases.get(phase)!.foreground
      foreground[app] = (foreground[app] ?? 0) + seconds
    }
    if (!state)
      addUncredited(phase, 'missing-sample', seconds)
    else if (!state.modelLoaded)
      addUncredited(phase, 'model-not-loaded', seconds)
    else if (state.performance?.away)
      addUncredited(phase, 'away', seconds)
    else if (asleepAt(from))
      addUncredited(phase, 'asleep', seconds)
    else if (state.performanceMode !== phase)
      addUncredited(phase, 'other-mode', seconds)
    else
      phases.get(phase)!.creditedSeconds += seconds
  }

  const modeAt = (t: number) => {
    let mode: string | null = null
    for (const sample of states) {
      if (sample.t > t)
        break
      mode = sample.state?.performanceMode ?? mode
    }
    return mode
  }

  for (const event of events) {
    if (event.t >= 0 && event.t < total && event.kind === 'mind' && typeof event.payload.stimulus === 'string' && event.payload.stimulus.split(',').includes('cursor') && typeof event.payload.intents === 'string' && event.payload.intents.includes('cursor-episode'))
      phases.get(phaseAt(event.t))!.cursorEpisodes++
  }
  const acts: TakeAct[] = pairIdleActs(events.filter(event => event.t >= 0 && event.t < total), events)
    .map(act => ({ t: act.t, behaviour: act.behaviour, mode: modeAt(act.t), phase: phaseAt(act.t), order: act.order, endT: act.endT }))

  for (const summary of phases.values()) {
    const kinds = acts.filter(act => act.phase === summary.phase && act.order === 'autonomous').map(act => act.behaviour)
    summary.autonomousStarts = kinds.length
    summary.distinctAutonomous = new Set(kinds).size
    summary.shortRepeats = countShortRepeats(kinds)
  }
  return { phases: [...phases.values()], acts }
}

function clock(seconds: number) {
  const whole = Math.max(0, Math.floor(seconds))
  return `${String(Math.floor(whole / 60)).padStart(2, '0')}:${String(whole % 60).padStart(2, '0')}`
}

/**
 * The review sheet of a take: coverage per phase and every act start with its playback time, for a person to step
 * through the uncut video. It carries no verdict on how the motion looks.
 */
export function formatTakeReview(title: string, timeline: TakeTimeline): string {
  const lines = [`# ${title}`, '', '| Phase | Planned | Credited | Not credited | Autonomous starts | Distinct | A-B-A | Cursor episodes |', '| --- | --- | --- | --- | --- | --- | --- | --- |']
  for (const phase of timeline.phases) {
    const uncredited = Object.entries(phase.uncredited).filter(([, seconds]) => seconds >= 0.05).map(([reason, seconds]) => `${reason} ${seconds.toFixed(1)} s`).join(', ') || 'none'
    lines.push(`| ${phase.phase} | ${phase.plannedSeconds} s | ${phase.creditedSeconds.toFixed(1)} s | ${uncredited} | ${phase.autonomousStarts} | ${phase.distinctAutonomous} | ${phase.shortRepeats} | ${phase.cursorEpisodes} |`)
  }
  for (const phase of timeline.phases) {
    const apps = Object.entries(phase.foreground).filter(([, seconds]) => seconds >= 0.05).map(([app, seconds]) => `${app} ${seconds.toFixed(1)} s`).join(', ') || 'none'
    lines.push('', `Frontmost app while ${phase.phase}: ${apps}.`)
  }
  lines.push('', '| Start | End | Act | Order | Mode | Notes |', '| --- | --- | --- | --- | --- | --- |')
  for (const act of timeline.acts)
    lines.push(`| ${clock(act.t)} | ${act.endT === null ? 'open' : clock(act.endT)} | ${act.behaviour} | ${act.order} | ${act.mode ?? 'unknown'} | |`)
  if (!timeline.acts.length)
    lines.push('| | | none | | | |')
  return `${lines.join('\n')}\n`
}
