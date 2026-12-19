import type { IdleContext, IdleDecision, IdleOrder, IdleScheduleState, IdleView } from '@proj-airi/motion-driver-natural/idle-schedule'

import type { MindIdleIntent, MindIdleState, MindIntent, MindRandom, MindState, MindStimulus, Refusal } from './types'

import { advanceIdleSchedule, applyIdleEdge, dormantIdleView, initialIdleSchedule, nextIdleDeadline } from '@proj-airi/motion-driver-natural/idle-schedule'
import { seedRng } from '@proj-airi/stage-shared/situation'

import { refusedAnswer } from './capabilities'
import { checkpointStream, drawSeed } from './random'

type Stimulus<K extends MindStimulus['kind']> = Extract<MindStimulus, { kind: K }>
interface Answer { state: MindState, intents: MindIntent[], refusals?: Refusal[] }

/**
 * Seconds by which a step may fall short of a deadline and still reach it. A wake armed at `nextIdleWakeAt` comes back
 * as milliseconds on the mind's clock, and the round trip through `atMs` loses a few ulps.
 */
const DEADLINE_SLACK_SECONDS = 1e-6
/** The urge's shortfall at a hazard crossing that is float rounding, relative to the threshold. */
const CROSSING_SLACK = 1e-9
/**
 * Active seconds of continuous idle with a body drive after which she settles in: the director's idle-to-sit time
 * (architecture 4f), which `IDLE_TO_SIT_MS` documents for the reports.
 */
export const SETTLE_SECONDS = 120

export function initialMindIdleState(): MindIdleState {
  return { view: null, activeSeconds: 0, atMs: null, schedule: initialIdleSchedule(), pending: null, started: null, settle: { since: null, settled: false }, random: null }
}

/**
 * Whether the view lets her settle: its mode is `idle` and its drive performs a body. An inactive view keeps the count,
 * because the idle clock stops with it.
 */
function settles(view: IdleView | null): boolean {
  return view !== null && view.mode === 'idle' && view.drive?.body === true
}

/** The settle intent for a changed `settled`, or none. */
function settleEdge(before: MindIdleState['settle'], after: MindIdleState['settle'], id: string, cause: number): MindIntent[] {
  return before.settled === after.settled ? [] : [{ id, cause, channel: 'posture', kind: 'settle', settled: after.settled }]
}

/**
 * Follows the idle view: a view that does not let her settle clears the count and gets her up; one that does starts the
 * count at the current active time unless it runs.
 */
export function followSettleView(state: MindState, id: string, cause: number): Answer {
  const idle = state.idle
  let settle = idle.settle
  if (!settles(idle.view))
    settle = settle.since === null && !settle.settled ? settle : { since: null, settled: false }
  else if (settle.since === null)
    settle = { since: idle.activeSeconds, settled: false }
  return settle === idle.settle
    ? { state, intents: [] }
    : { state: { ...state, idle: { ...idle, settle } }, intents: settleEdge(idle.settle, settle, id, cause) }
}

/**
 * Starts the count over at the current active time after a stimulus that claims her, as Natural's `interrupt` stood her
 * up (CM9c, decision D11). Nothing changes while the view does not let her settle.
 */
export function interruptSettle(state: MindState, cause: number): Answer {
  const idle = state.idle
  if (!settles(idle.view) || (idle.settle.since === idle.activeSeconds && !idle.settle.settled))
    return { state, intents: [] }
  const settle = { since: idle.activeSeconds, settled: false }
  return { state: { ...state, idle: { ...idle, settle } }, intents: settleEdge(idle.settle, settle, `${cause}-settle`, cause) }
}

/** When she settles in, in active seconds, or null while she is settled or does not count. */
function settleDeadline(settle: MindIdleState['settle']): number | null {
  return settle.since === null || settle.settled ? null : settle.since + SETTLE_SECONDS
}

type IdleStream = ReturnType<typeof checkpointStream>

/**
 * Runs the schedule from `from` to `to` in pieces that end at its deadlines, so the rate is constant over each piece and
 * a hazard crossing lands exactly on its deadline. Stops at the first decision. Every decision is taken at the time
 * of its deadline, because the schedule's due checks (rest, cooldowns, refractories) read the start of the span it is
 * given: deciding at the start of a longer piece would make the pick depend on how the time was split.
 */
function runSchedule(schedule: IdleScheduleState, view: IdleView, context: IdleContext, from: number, to: number, stream: IdleStream): { schedule: IdleScheduleState, decision: IdleDecision | null, at: number } {
  const random = stream.random
  let at = from
  // A zero span at the start applies what a new view changes (the away run, the errand listing, a dormant drive) and
  // draws a threshold that is due, so the deadlines below read the current course.
  const opened = advanceIdleSchedule(schedule, view, context, at, 0, random)
  schedule = opened.state
  if (opened.decision)
    return { schedule, decision: opened.decision, at }
  let checkedAt: number | null = at
  for (;;) {
    const deadline = nextIdleDeadline(schedule, view, at)
    const reaches = deadline !== null && deadline <= to + DEADLINE_SLACK_SECONDS
    const end = reaches ? Math.max(at, deadline) : to
    if (end > at) {
      const checkpoint = stream.checkpoint()
      const advanced = advanceIdleSchedule(schedule, view, context, at, end - at, random)
      if (advanced.decision) {
        // The urge crossed at `end`, the earliest deadline: take the decision there instead, with the draws undone.
        stream.restore(checkpoint)
        schedule = { ...schedule, urge: schedule.threshold ?? schedule.urge }
      }
      else {
        schedule = advanced.state
      }
      at = end
    }
    // Each deadline is checked once at its own time; a second deadline at the same time means nothing more is due.
    if (!reaches || checkedAt === at)
      return { schedule, decision: null, at }
    checkedAt = at
    const shortfall = schedule.threshold === null ? 0 : schedule.threshold - schedule.urge
    if (shortfall > 0 && shortfall <= CROSSING_SLACK * Math.max(1, schedule.threshold!))
      schedule = { ...schedule, urge: schedule.threshold! }
    const checked = advanceIdleSchedule(schedule, view, context, at, 0, random)
    schedule = checked.state
    if (checked.decision)
      return { schedule, decision: checked.decision, at }
  }
}

/** What the schedule reads of the rest of the mind. */
function idleContextOf(state: MindState): IdleContext {
  return { music: state.music.playing, settled: state.idle.settle.settled }
}

/** Brings the schedule up to `idle.activeSeconds` and turns a decision into an intent with its seed. */
function decide(idle: MindIdleState, context: IdleContext, from: number, id: string, cause: number): { idle: MindIdleState, intents: MindIntent[] } {
  if (idle.view === null || !idle.view.active || idle.random === null || idle.pending !== null)
    return { idle, intents: [] }
  const stream = checkpointStream(idle.random)
  const { schedule, decision, at } = runSchedule(idle.schedule, idle.view, context, from, idle.activeSeconds, stream)
  let intent: MindIntent | null = null
  // The seed is drawn after the decision's own draws.
  if (decision?.kind === 'act')
    intent = { id, cause, channel: 'posture', kind: 'idle-act', act: decision.act, seed: drawSeed(stream.random), requested: false }
  else if (decision?.kind === 'errand')
    intent = { id, cause, channel: 'posture', kind: 'idle-errand', errand: decision.errand, pick: decision.pick, holdSeconds: decision.holdSeconds }
  return {
    // A deadline reached within the slack moves the clock onto it, so the next step does not fall short of it again.
    idle: { ...idle, activeSeconds: Math.max(idle.activeSeconds, at), schedule, random: stream.checkpoint(), pending: intent?.id ?? null },
    intents: intent ? [intent] : [],
  }
}

/**
 * Advances the idle clock to `nowMs` before a stimulus. Time counts only while the last view is active. Any stimulus
 * may carry a decision that fell due, so the idle draws depend on the deadlines and edges, not on how often the
 * other channels step.
 */
export function advanceIdle(state: MindState, cause: number, nowMs: number): Answer {
  if (!state.performer.posture)
    return { state: { ...state, idle: { ...state.idle, atMs: nowMs } }, intents: [] }
  const idle = state.idle
  const from = idle.activeSeconds
  const span = idle.atMs === null || idle.view?.active !== true ? 0 : Math.max(0, nowMs - idle.atMs) / 1000
  const advanced = { ...idle, atMs: nowMs, activeSeconds: from + span }
  if (span === 0 && idle.atMs === nowMs)
    return { state, intents: [] }
  const context = idleContextOf(state)
  const settleAt = settleDeadline(idle.settle)
  if (settleAt === null || settleAt > advanced.activeSeconds + DEADLINE_SLACK_SECONDS) {
    const { idle: next, intents } = decide(advanced, context, from, `${cause}-idle-due`, cause)
    return { state: { ...state, idle: next }, intents }
  }
  // She stands until the settle deadline and is settled for the rest of the span, so a decision on either side reads
  // the pool of its own time. At most one decision comes: the second run waits while the first one's is pending.
  const at = Math.max(from, settleAt)
  const standing = decide({ ...advanced, activeSeconds: at }, context, from, `${cause}-idle-due`, cause)
  const settle = { since: idle.settle.since, settled: true }
  const settledIdle = { ...standing.idle, activeSeconds: Math.max(standing.idle.activeSeconds, advanced.activeSeconds), settle }
  const settled = decide(settledIdle, { ...context, settled: true }, at, `${cause}-idle-due`, cause)
  return {
    state: { ...state, idle: settled.idle },
    intents: [...standing.intents, ...settleEdge(idle.settle, settle, `${cause}-settle-due`, cause), ...settled.intents],
  }
}

/** Seeds the idle stream from the mind's source at the first idle stimulus. */
function seeded(idle: MindIdleState, rng: MindRandom): MindIdleState {
  return idle.random === null ? { ...idle, random: seedRng(drawSeed(rng)) } : idle
}

/**
 * Applies the reports of one performer frame in order, then decides at the current time. A view with no drive is
 * dormant: it clears the follow-up, the away run, and the pending intent, and the policy decides nothing.
 */
export function answerIdle(state: MindState, stimulus: Stimulus<'idle'>, cause: number, rng: MindRandom): Answer {
  if (!state.performer.posture)
    return { state, intents: [] }
  let idle = seeded(state.idle, rng)
  const stream = checkpointStream(idle.random!)
  const at = idle.activeSeconds
  let { schedule, pending, started, view } = idle
  for (const report of stimulus.reports) {
    switch (report.kind) {
      case 'view':
        view = state.behavior.idleActivities ? report.view : dormantIdleView(report.view.active)
        if (view.drive === null) {
          schedule = { ...schedule, followUp: null, awaySince: null }
          pending = null
        }
        break
      case 'started':
        schedule = applyIdleEdge(schedule, { kind: 'started', act: report.act }, at, stream.random)
        started = { seq: report.seq, intentId: report.intentId, at }
        if (report.intentId !== null && report.intentId === pending)
          pending = null
        break
      case 'ended': {
        const woken = report.how === 'woken' || report.how === 'woken-on-request'
        const sleptSeconds = woken && started?.seq === report.seq ? at - started.at : null
        schedule = applyIdleEdge(schedule, { kind: 'ended', act: report.act, how: report.how, sleptSeconds }, at, stream.random)
        break
      }
      case 'refused':
        // The fire is spent: the threshold was redrawn when it was decided.
        if (report.intentId === pending)
          pending = null
        break
      case 'errand-started':
        schedule = applyIdleEdge(schedule, { kind: 'errand-started', errand: report.errand }, at, stream.random)
        if (report.intentId === pending)
          pending = null
        break
      case 'errand-ended':
        schedule = applyIdleEdge(schedule, { kind: 'errand-ended', errand: report.errand }, at, stream.random)
        break
    }
  }
  idle = { ...idle, view, schedule, pending, started, random: stream.checkpoint() }
  const followed = followSettleView({ ...state, idle }, `${cause}-settle`, cause)
  const decided = decide(followed.state.idle, idleContextOf(followed.state), at, `${cause}-idle`, cause)
  return { state: { ...state, idle: decided.idle }, intents: [...followed.intents, ...decided.intents] }
}

/**
 * A requested play starts at once; the performer keeps its own test, and its `started` report stamps the cooldowns.
 * With idle activities off the request is refused as `disabled`, so its sender sees why nothing plays.
 */
export function answerIdlePlay(state: MindState, stimulus: Stimulus<'idle-play'>, cause: number, rng: MindRandom): Answer {
  if (!state.behavior.idleActivities)
    return { state, intents: [], refusals: [{ cause, kind: 'idle-act', reason: 'disabled' }] }
  if (!state.performer.posture)
    return refusedAnswer(state, cause, 'idle-act')

  const idle = seeded(state.idle, rng)
  const stream = checkpointStream(idle.random!)
  const seed = drawSeed(stream.random)
  return {
    state: { ...state, idle: { ...idle, random: stream.checkpoint() } },
    intents: [{ id: `${cause}-idle-play`, cause, channel: 'posture', kind: 'idle-act', act: stimulus.act, seed, requested: true }],
  }
}

/** The order a performer carries out for an idle intent. */
export function idleOrderOf(intent: MindIdleIntent): IdleOrder {
  return intent.kind === 'idle-act'
    ? { id: intent.id, kind: 'act', act: intent.act, seed: intent.seed, requested: intent.requested }
    : { id: intent.id, kind: 'errand', errand: intent.errand, pick: intent.pick, holdSeconds: intent.holdSeconds }
}

/**
 * The earliest wake the host must arm, in epoch milliseconds of the mind's clock, or null: none while no active view
 * reports or while nothing is due. The settle deadline counts also while an intent waits for its answer, which holds
 * only the schedule.
 */
export function nextIdleWakeAt(idle: MindIdleState): number | null {
  if (idle.view === null || !idle.view.active || idle.atMs === null)
    return null
  const scheduled = idle.pending !== null || idle.random === null ? null : nextIdleDeadline(idle.schedule, idle.view, idle.activeSeconds)
  const settleAt = settleDeadline(idle.settle)
  const deadlines = [scheduled, settleAt === null ? null : Math.max(idle.activeSeconds, settleAt)].filter(deadline => deadline !== null)
  return deadlines.length === 0 ? null : idle.atMs + (Math.min(...deadlines) - idle.activeSeconds) * 1000
}
