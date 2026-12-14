import { mulberry32 } from '@proj-airi/stage-shared/perf/usage'

/** Body movements the generator makes. `control` holds still for the same time. */
export const MOTION_KINDS = ['turn', 'stop', 'jump', 'crouch', 'reversal'] as const
export type MovingKind = typeof MOTION_KINDS[number]
export type MotionKind = MovingKind | 'control'

/** Demand levels, gentle to violent. Each level draws its amplitudes and durations from its own range. */
export const LEVELS = [1, 2, 3] as const
export type Level = typeof LEVELS[number]

/** MMD's standard gravity, which the jump falls under and the solver's default. */
export const GRAVITY = 98
/** Still time before the earliest movement, seconds. A seeded delay of up to `START_JITTER` follows it. */
const LEAD_IN = 0.5
const START_JITTER = 0.25
/** Still time after the movement ends, for settling, seconds. */
const HOLD = 3
/** The recipe's duration rounds up to a multiple of this, so 30, 60 and 144 Hz all update at its end. */
export const COMMON_STEP = 1 / 6

/** The skeleton at one time: where the hips are, how far the body has turned, and how deep it crouches (0 to 1). */
export interface BodyState {
  x: number
  y: number
  z: number
  /** Turn about the vertical axis, radians. */
  yaw: number
  crouch: number
}

/** One drawn value with its unit and the range its level draws from. */
export interface Drawn {
  value: number
  unit: string
  range: [number, number]
}

/** A stretch of the movement a reading can point back to. */
export interface MotionEvent {
  name: string
  start: number
  end: number
}

/**
 * A movement stated completely: the kind, level and seed it came from and every value drawn from them. Evaluated by
 * `bodyState`, it gives the same pose at the same time whatever the update rate.
 */
export interface MotionRecipe {
  kind: MotionKind
  level: Level | null
  seed: number
  /** When the movement starts, seconds. */
  start: number
  /** When the skeleton is still again, seconds. */
  motionEnd: number
  duration: number
  drawn: Record<string, Drawn>
  events: MotionEvent[]
  /** Knots of a quantity that is straight between them: time in seconds, then value. */
  knots: [number, number][]
}

type Ranges = Record<string, { unit: string, levels: [[number, number], [number, number], [number, number]] }>

/** Ranges per level. A later level is faster and larger; a duration range runs from its slow to its fast end. */
const RANGES: Record<MovingKind, Ranges> = {
  turn: {
    angle: { unit: 'degrees', levels: [[30, 60], [60, 120], [120, 180]] },
    duration: { unit: 'seconds', levels: [[0.6, 0.4], [0.4, 0.2], [0.2, 0.08]] },
  },
  stop: {
    speed: { unit: 'model units per second', levels: [[10, 20], [20, 35], [35, 50]] },
    braking: { unit: 'seconds', levels: [[0.4, 0.25], [0.25, 0.12], [0.12, 0.05]] },
  },
  jump: {
    height: { unit: 'model units', levels: [[1, 2], [2, 4], [4, 7]] },
    reach: { unit: 'model units', levels: [[2, 4], [4, 8], [8, 14]] },
  },
  crouch: {
    drop: { unit: 'model units', levels: [[1, 2], [2, 3.5], [3.5, 5]] },
    thighPitch: { unit: 'degrees', levels: [[30, 50], [50, 80], [80, 100]] },
    lean: { unit: 'degrees', levels: [[10, 20], [20, 35], [35, 50]] },
    duration: { unit: 'seconds', levels: [[0.6, 0.4], [0.4, 0.25], [0.25, 0.12]] },
  },
  reversal: {
    angle: { unit: 'degrees', levels: [[20, 40], [40, 70], [70, 100]] },
    swing: { unit: 'seconds', levels: [[0.6, 0.4], [0.4, 0.25], [0.25, 0.15]] },
  },
}

/** Time to reach walking speed before a stop, and time walked at it, seconds. */
const WALK_RAMP = 0.3
const WALK_TIME = 0.8
/** Time held at the bottom of a crouch, seconds. */
const CROUCH_HOLD = 0.6

function smoothstep(u: number): number {
  const v = Math.min(Math.max(u, 0), 1)
  return v * v * (3 - 2 * v)
}

/**
 * Draws a movement. The stream depends on the seed, kind and level only, never the rig, so every rig receives the
 * same movement for the same case and seed.
 */
export function motionRecipe(kind: MotionKind, level: Level | null, seed: number): MotionRecipe {
  const kindIndex = kind === 'control' ? MOTION_KINDS.length : MOTION_KINDS.indexOf(kind)
  const random = mulberry32((Math.imul(seed >>> 0, 0x9E3779B1) ^ (kindIndex * 97 + (level ?? 0) * 7919)) >>> 0)
  const start = LEAD_IN + START_JITTER * random()
  const drawn: Record<string, Drawn> = { start: { value: start, unit: 'seconds', range: [LEAD_IN, LEAD_IN + START_JITTER] } }
  const draw = (name: string): number => {
    if (kind === 'control' || level === null)
      throw new Error('control draws no amplitude')
    const { unit, levels } = RANGES[kind][name]
    const range = levels[level - 1]
    const value = range[0] + (range[1] - range[0]) * random()
    drawn[name] = { value, unit, range }
    return value
  }
  const sign = (): number => {
    const value = random() < 0.5 ? -1 : 1
    drawn.direction = { value, unit: 'sign', range: [-1, 1] }
    return value
  }
  let events: MotionEvent[] = []
  let knots: [number, number][] = []
  switch (kind) {
    case 'control':
      events = [{ name: 'still', start, end: start }]
      break
    case 'turn': {
      const angle = sign() * draw('angle') * Math.PI / 180
      const duration = draw('duration')
      knots = [[start, 0], [start + duration, angle]]
      events = [{ name: 'turn', start, end: start + duration }]
      break
    }
    case 'stop': {
      const speed = draw('speed')
      const braking = draw('braking')
      const stopAt = start + WALK_RAMP + WALK_TIME
      // Forward speed, straight between knots.
      knots = [[start, 0], [start + WALK_RAMP, speed], [stopAt, speed], [stopAt + braking, 0]]
      events = [{ name: 'walk', start, end: stopAt }, { name: 'stop', start: stopAt, end: stopAt + braking }]
      break
    }
    case 'jump': {
      const height = draw('height')
      const reach = draw('reach')
      const air = 2 * Math.sqrt(2 * height / GRAVITY)
      // Height, then forward distance covered at a constant speed in the air.
      knots = [[start, height], [start + air, reach]]
      events = [{ name: 'takeoff and flight', start, end: start + air }, { name: 'landing', start: start + air, end: start + air }]
      break
    }
    case 'crouch': {
      draw('drop')
      draw('thighPitch')
      draw('lean')
      const duration = draw('duration')
      knots = [[start, 0], [start + duration, 1], [start + duration + CROUCH_HOLD, 1], [start + 2 * duration + CROUCH_HOLD, 0]]
      events = [{ name: 'crouch down', start, end: start + duration }, { name: 'stand up', start: start + duration + CROUCH_HOLD, end: start + 2 * duration + CROUCH_HOLD }]
      break
    }
    case 'reversal': {
      const angle = sign() * draw('angle') * Math.PI / 180
      const swing = draw('swing')
      // Out to one side, across to the other and back twice, then home: the turn rate reverses at each extreme.
      const extremes = [angle, -angle, angle, -angle]
      knots = [[start, 0]]
      extremes.forEach((value, k) => knots.push([start + swing / 2 + k * swing, value]))
      knots.push([knots[knots.length - 1][0] + swing / 2, 0])
      events = knots.slice(1).map(([t], k) => ({ name: `reversal ${k + 1}`, start: knots[k][0], end: t }))
      break
    }
  }
  const motionEnd = Math.max(start, ...events.map(event => event.end))
  const duration = Math.ceil((motionEnd + HOLD) / COMMON_STEP - 1e-9) * COMMON_STEP
  return { kind, level, seed, start, motionEnd, duration, drawn, events, knots }
}

/** A quantity straight between knots, held at the first and last value outside them. */
function piecewise(knots: [number, number][], t: number): number {
  if (t <= knots[0][0])
    return knots[0][1]
  for (let k = 1; k < knots.length; k++) {
    if (t <= knots[k][0]) {
      const [t0, v0] = knots[k - 1]
      const [t1, v1] = knots[k]
      return v0 + (v1 - v0) * (t - t0) / (t1 - t0)
    }
  }
  return knots[knots.length - 1][1]
}

/** The distance a speed straight between knots covers from the first knot to `t`. */
function travelled(knots: [number, number][], t: number): number {
  let distance = 0
  for (let k = 1; k < knots.length && t > knots[k - 1][0]; k++) {
    const [t0, v0] = knots[k - 1]
    const [t1] = knots[k]
    const end = Math.min(t, t1)
    const vEnd = piecewise(knots, end)
    distance += (v0 + vEnd) / 2 * (end - t0)
  }
  return distance
}

/** The skeleton's state at `t`, exactly, for any `t`. */
export function bodyState(recipe: MotionRecipe, t: number): BodyState {
  const state: BodyState = { x: 0, y: 0, z: 0, yaw: 0, crouch: 0 }
  const { knots } = recipe
  switch (recipe.kind) {
    case 'control':
      break
    case 'turn':
      state.yaw = knots[1][1] * smoothstep((t - knots[0][0]) / (knots[1][0] - knots[0][0]))
      break
    case 'stop':
      // Forward is +z before any turn.
      state.z = travelled(knots, t)
      break
    case 'jump': {
      // A ballistic hop forward: the body leaves the ground at full speed and stops dead on landing.
      const [[start, height], [land, reach]] = knots
      const launch = Math.sqrt(2 * GRAVITY * height)
      const flight = Math.min(Math.max(t - start, 0), land - start)
      state.y = Math.max(launch * flight - GRAVITY * flight * flight / 2, 0)
      state.z = reach * flight / (land - start)
      break
    }
    case 'crouch':
      state.crouch = smoothstep(piecewise(knots, t))
      break
    case 'reversal':
      state.yaw = piecewise(knots, t)
      break
  }
  return state
}

/** The event a time falls in, or the last one before it. */
export function eventAt(recipe: MotionRecipe, t: number): MotionEvent | null {
  let found: MotionEvent | null = null
  for (const event of recipe.events) {
    if (event.start <= t + 1e-12)
      found = event
  }
  return found
}
