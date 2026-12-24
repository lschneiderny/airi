import type { NaturalIdleDrive } from '@proj-airi/motion-driver-natural/idle-activities'
import type { MotionScenario } from '@proj-airi/stage-shared/motion-scenario'
import type { PerformanceMode } from '@proj-airi/stage-shared/performance-state'
import type { NaturalTrace } from '@proj-airi/stage-ui-live2d/composables/live2d/natural-motion/trace'

import type { MindActivityEvent } from './mind-activity'
import type { DrawableSource, T2Runtime } from './runner'
import type { ScenarioMindScriptEvent } from './scenario-sink'
import type { RigScreenProfile } from './screen-motion'

import { LIVE2D_NEUTRAL_DRIVE, MindActivityLog } from './mind-activity'
import { runT2 } from './runner'
import { headExcursions } from './screen-motion'

type MotionScenarioEvent = MotionScenario['events'][number]

export interface MindSessionOptions {
  seed: number
  seconds: number
  /** The mode the session starts in; scenario `events` may change it. */
  mode: PerformanceMode
  /** False runs the same scenario as Natural's base idle, without the mind's idle decisions. @default true */
  mind?: boolean
  drive?: NaturalIdleDrive
  script?: readonly ScenarioMindScriptEvent[]
  /** Scenario events besides the opening mode, such as speech that interrupts an act or a later mode change. */
  events?: readonly MotionScenarioEvent[]
  hz?: number
  pep?: number
  /**
   * Deform the mesh and record the head anchor's path, when the profile found an anchor. Parameters do not need it: the
   * trace samples before deformation.
   */
  profile?: RigScreenProfile
}

export interface MindSession {
  trace: NaturalTrace
  events: MindActivityEvent[]
  /**
   * The head anchor's center per frame in % of model height (x right, y down), the marker `headExcursions` and the head
   * controls validate; recorded only with a `profile` that found an anchor.
   */
  anchor: { x: number[], y: number[] } | null
}

/** The scenario of a session: the opening mode at 0 s, then the given events, on the product posture home. */
export function mindScenario(options: Pick<MindSessionOptions, 'seed' | 'seconds' | 'mode' | 'events'>): MotionScenario {
  const events: MotionScenarioEvent[] = [{ kind: 'mode', at: 0, mode: options.mode }, ...options.events ?? []]
  return { version: 1, id: `mind-${options.mode}-${options.seconds}s`, seed: options.seed, durationSeconds: options.seconds, home: 'product', levels: ['t2'], events: events.toSorted((a, b) => a.at - b.at) }
}

/** The mean center of `indices`, drawables of the rig, in % of model height. */
function centerOf(profile: RigScreenProfile, indices: readonly number[], drawables: DrawableSource): { x: number, y: number } {
  let x = 0
  let y = 0
  for (const index of indices) {
    const positions = drawables.vertexPositions[index]
    const vertices = positions.length / 2
    let sumX = 0
    let sumY = 0
    for (let v = 0; v < positions.length; v += 2) {
      sumX += positions[v]
      sumY += positions[v + 1]
    }
    x += sumX / vertices
    y += sumY / vertices
  }
  const scale = 100 / profile.modelHeight / indices.length
  // Cubism canvas y points up; the path reads y down like the picture.
  return { x: x * scale, y: -y * scale }
}

/**
 * Runs one session on a rig through the stage pipeline with the production character mind deciding idle acts on its
 * deadlines, and logs what the mind ordered and what Natural reported. With `mind: false` the same scenario runs as the
 * base idle, for a paired trace on the same rig and seed. Equal options give equal results.
 */
export function runMindSession(runtime: T2Runtime, options: MindSessionOptions): MindSession {
  const scenario = mindScenario(options)
  const log = new MindActivityLog()
  for (const event of scenario.events) {
    if (event.kind === 'mode')
      log.mode(event.at, event.mode)
  }
  const { profile } = options
  const anchor = profile && profile.headAnchor.length > 0 ? { x: [] as number[], y: [] as number[] } : null
  const trace = runT2(scenario, runtime, {
    hz: options.hz,
    pep: options.pep,
    deform: profile !== undefined,
    // Two ten-minute sessions without deformation take seconds; the bound only stops a run that hangs.
    maxWallSeconds: 3600,
    afterFrame: profile && anchor
      ? (drawables) => {
          const point = centerOf(profile, profile.headAnchor, drawables)
          anchor.x.push(point.x)
          anchor.y.push(point.y)
        }
      : undefined,
    mind: options.mind === false
      ? undefined
      : {
          drive: options.drive ?? LIVE2D_NEUTRAL_DRIVE,
          script: options.script,
          // A request is logged when it is sent, so one the mind declines still shows beside its refusal.
          onRequest: (act, at) => log.request(at, act),
          onStep: (step, at) => log.step(step, at),
          onIdleReports: (reports, at) => log.reports(reports, at),
        },
  })
  // Mode entries were logged up front; keep every event in time order, ties in the order they were logged.
  const events = log.events.toSorted((a, b) => a.at - b.at)
  return { trace, events, anchor }
}

/**
 * How far a run moved the head away from where its paired base idle had it between `from` and `to` seconds: the peak
 * distance of the offset between the two head anchors from that offset at `from`, in % of model height. The base
 * idle's own drift cancels. Null when either session has no anchor path.
 */
export function anchorDeviation(run: MindSession, base: MindSession, from: number, to: number, hz: number): number | null {
  const a = run.anchor
  const b = base.anchor
  if (!a || !b)
    return null
  const first = Math.round(from * hz)
  const last = Math.min(a.x.length - 1, b.x.length - 1, Math.round(to * hz))
  const dx = a.x[first] - b.x[first]
  const dy = a.y[first] - b.y[first]
  let peak = 0
  for (let frame = first; frame <= last; frame++)
    peak = Math.max(peak, Math.hypot(a.x[frame] - b.x[frame] - dx, a.y[frame] - b.y[frame] - dy))
  return Number(peak.toFixed(3))
}

/** Rig parameters whose output shows where she turns and looks; a rig that lacks one leaves it out. */
const lookParameters = ['ParamAngleX', 'ParamAngleY', 'ParamAngleZ', 'ParamEyeBallX', 'ParamEyeBallY']

const round = (value: number) => Number(value.toFixed(3))

/**
 * Each start with its end and how far the rig moved during it in the run and in the paired base idle: the peak change of
 * each look parameter from its value at the start, in the parameter's units, and the head marker's peak travel from its
 * position at the start, in % of model height.
 */
export function mindActs(events: readonly MindActivityEvent[], hz: number, mind: MindSession, base: MindSession, measured: boolean) {
  const ends = new Map(events.flatMap(event => event.kind === 'end' ? [[event.seq, event] as const] : []))
  const lastAt = mind.trace.t.at(-1) ?? 0
  /** The trace keeps its own sample rate; its window spans the samples from `from` to `to`. */
  const traceWindow = (session: MindSession, from: number, to: number) => {
    const first = session.trace.t.findIndex(t => t >= from)
    const after = session.trace.t.findIndex(t => t > to)
    return [first, (after < 0 ? session.trace.t.length : after) - 1] as const
  }
  /** The anchor's peak travel from where it was at `from` and its excursions until `to`; null on an unmeasured rig. */
  const headOf = (path: MindSession['anchor'], from: number, to: number) => {
    if (!path || !measured)
      return null
    const first = Math.round(from * hz)
    const last = Math.min(path.x.length - 1, Math.round(to * hz))
    let travel = 0
    for (let frame = first; frame <= last; frame++)
      travel = Math.max(travel, Math.hypot(path.x[frame] - path.x[first], path.y[frame] - path.y[first]))
    const excursions = headExcursions(path.x.slice(first, last + 1), path.y.slice(first, last + 1), hz)
    return { peak: round(travel), movements: excursions.movements, returns: excursions.returns }
  }
  const seeds = new Map(events.flatMap(event => event.kind === 'order' ? [[event.intentId, event.seed] as const] : []))
  const parameterPeaks = (session: MindSession, from: number, to: number) => Object.fromEntries(lookParameters.flatMap((id) => {
    const [first, last] = traceWindow(session, from, to)
    const values = session.trace.channels[id]
    if (!values)
      return []
    let peak = 0
    for (let frame = first; frame <= last; frame++)
      peak = Math.max(peak, Math.abs(values[frame] - values[first]))
    return [[id, round(peak)]]
  }))
  return events.flatMap((event) => {
    if (event.kind !== 'start')
      return []
    const end = ends.get(event.seq)
    const to = end?.at ?? lastAt
    return [{
      act: event.act,
      origin: event.origin,
      seed: event.intentId === null ? null : seeds.get(event.intentId) ?? null,
      start: round(event.at),
      end: end ? round(end.at) : null,
      how: end?.how ?? 'running',
      parameters: { run: parameterPeaks(mind, event.at, to), base: parameterPeaks(base, event.at, to) },
      head: { run: headOf(mind.anchor, event.at, to), base: headOf(base.anchor, event.at, to), deviation: measured ? anchorDeviation(mind, base, event.at, to, hz) : null },
    }]
  })
}
