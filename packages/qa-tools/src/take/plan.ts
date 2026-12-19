import { AWAY_INPUT_IDLE_SECONDS, WATCHING_INPUT_IDLE_SECONDS } from '@proj-airi/stage-shared/performance-state'

export interface Point {
  x: number
  y: number
}

export interface Rect extends Point {
  width: number
  height: number
}

/** One action of the scripted user while she watches: a key press (`input`) or a pointer move. */
export type ScriptedUserStep
  = | { atMs: number, kind: 'input' }
    | { atMs: number, kind: 'move', from: Point, to: Point, durationMs: number }

export interface ScriptedUserOptions {
  /** The same seed gives the same user, so a retake replays the same input. */
  seed: number
  watchSeconds: number
  /** The display the pointer moves on, in global display points. */
  display: Rect
  /** The stage window: the pointer stays this far outside it, as a user working beside her does. */
  avoid: Rect
  /** Distance kept from the display edge and from `avoid`, in points. Default 30. */
  margin?: number
}

/** Seconds between pointer moves: the bounds of the uniform draw. Typing fills the time between them. */
const movePause = { min: 4, max: 20 }
/** Seconds between two key presses while typing. */
const typingGap = { min: 1.5, max: 4.5 }
/** Milliseconds one pointer move takes. */
const moveDuration = { min: 400, max: 1800 }

function mulberry32(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6D2B79F5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function between(random: () => number, range: { min: number, max: number }) {
  return range.min + random() * (range.max - range.min)
}

function outside(point: Point, rect: Rect, margin: number) {
  return point.x < rect.x - margin || point.x > rect.x + rect.width + margin || point.y < rect.y - margin || point.y > rect.y + rect.height + margin
}

/**
 * Plans the scripted user of a desktop take's watching span: typing every 1.5-4.5 s, so the input idle time stays
 * under the watching threshold, and a pointer move every 4-20 s to a random point beside the stage window. The plan
 * ends before `watchSeconds`; the idle span has no input at all.
 */
export function planScriptedUser(options: ScriptedUserOptions): { start: Point, steps: ScriptedUserStep[] } {
  const random = mulberry32(options.seed)
  const margin = options.margin ?? 30
  const { display, avoid } = options
  const pick = (): Point => {
    for (let attempt = 0; attempt < 1000; attempt++) {
      const point = {
        x: Math.round(display.x + margin + random() * (display.width - 2 * margin)),
        y: Math.round(display.y + margin + random() * (display.height - 2 * margin)),
      }
      if (outside(point, avoid, margin))
        return point
    }
    throw new Error('The stage window leaves no room on the display for the scripted pointer')
  }

  const endMs = options.watchSeconds * 1000
  const steps: ScriptedUserStep[] = []
  const start = pick()
  let at = 0
  let point = start
  while (at < endMs) {
    const pauseEnd = at + between(random, movePause) * 1000
    while (at < endMs && at < pauseEnd) {
      steps.push({ atMs: Math.round(at), kind: 'input' })
      at += between(random, typingGap) * 1000
    }
    if (at >= endMs)
      break
    const to = pick()
    const durationMs = Math.round(between(random, moveDuration))
    if (at + durationMs >= endMs)
      break
    steps.push({ atMs: Math.round(at), kind: 'move', from: point, to, durationMs })
    point = to
    at += durationMs
  }
  return { start, steps }
}

/**
 * The input idle time the take reports at `elapsedMs`. While watching it is the time since the scripted user's last
 * input. The idle span starts at the watching threshold and runs at the rate that ends `idleSeconds` short of the away
 * threshold by `awayMarginSeconds`, never faster than real time, so a five-minute idle span stays present.
 */
export function takeInputIdleSeconds(options: { elapsedMs: number, watchSeconds: number, idleSeconds: number, lastInputMs: number, awayMarginSeconds?: number }): number {
  const watchMs = options.watchSeconds * 1000
  if (options.elapsedMs < watchMs)
    return Math.max(0, (options.elapsedMs - options.lastInputMs) / 1000)
  return WATCHING_INPUT_IDLE_SECONDS + idleRampRate(options.idleSeconds, options.awayMarginSeconds) * (options.elapsedMs - watchMs) / 1000
}

/** How fast the reported input idle time runs during the idle span, relative to real time. */
export function idleRampRate(idleSeconds: number, awayMarginSeconds = 10): number {
  const room = AWAY_INPUT_IDLE_SECONDS - WATCHING_INPUT_IDLE_SECONDS - awayMarginSeconds
  return idleSeconds > 0 ? Math.min(1, room / idleSeconds) : 1
}

/** The pointer positions of one move at `frameMs` steps with smoothstep easing, ending exactly on `to`. */
export function movePath(step: Extract<ScriptedUserStep, { kind: 'move' }>, frameMs = 16): { atMs: number, point: Point }[] {
  const path: { atMs: number, point: Point }[] = []
  for (let at = 0; at < step.durationMs; at += frameMs) {
    const s = at / step.durationMs
    const e = s * s * (3 - 2 * s)
    path.push({ atMs: at, point: { x: Math.round(step.from.x + (step.to.x - step.from.x) * e), y: Math.round(step.from.y + (step.to.y - step.from.y) * e) } })
  }
  path.push({ atMs: step.durationMs, point: step.to })
  return path
}
