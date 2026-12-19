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
  /** Deform the mesh and record the head marker's path. Parameters do not need it: the trace samples before deformation. */
  profile?: RigScreenProfile
}

export interface MindSession {
  trace: NaturalTrace
  events: MindActivityEvent[]
  /** The head marker's center per frame in % of model height (x right, y down), recorded only with `profile`. */
  head: { x: number[], y: number[] } | null
}

/** The scenario of a session: the opening mode at 0 s, then the given events, on the product posture home. */
export function mindScenario(options: Pick<MindSessionOptions, 'seed' | 'seconds' | 'mode' | 'events'>): MotionScenario {
  const events: MotionScenarioEvent[] = [{ kind: 'mode', at: 0, mode: options.mode }, ...options.events ?? []]
  return { version: 1, id: `mind-${options.mode}-${options.seconds}s`, seed: options.seed, durationSeconds: options.seconds, home: 'product', levels: ['t2'], events: events.toSorted((a, b) => a.at - b.at) }
}

/** The mean center of the head marker's drawables, in % of model height. */
function headCenter(profile: RigScreenProfile, drawables: DrawableSource): { x: number, y: number } {
  let x = 0
  let y = 0
  for (const index of profile.head.drawables) {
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
  const scale = 100 / profile.modelHeight / profile.head.drawables.length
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
  const head = profile ? { x: [] as number[], y: [] as number[] } : null
  const trace = runT2(scenario, runtime, {
    hz: options.hz,
    pep: options.pep,
    deform: profile !== undefined,
    // Two ten-minute sessions without deformation take seconds; the bound only stops a run that hangs.
    maxWallSeconds: 3600,
    afterFrame: profile && head
      ? (drawables) => {
          const center = headCenter(profile, drawables)
          head.x.push(center.x)
          head.y.push(center.y)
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
  return { trace, events, head }
}
