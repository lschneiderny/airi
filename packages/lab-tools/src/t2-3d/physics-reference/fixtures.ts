import type { PhysicsModel, PrescribedInputs, Vec3 } from './model'

import { SECONDARY_SUBSTEP } from '@proj-airi/motion-driver-humanoid/secondary-solver'

/** MMD's standard gravity, as the solver's default. */
export const GRAVITY: Vec3 = [0, -98, 0]
/** The author's damping every fixture uses: 90% of the velocity relative to the skeleton is lost in one second. */
export const DAMPING = 0.9

interface FixtureBase {
  id: string
  description: string
  model: PhysicsModel
  inputs: PrescribedInputs
  duration: number
}

/** A hanging chain under prescribed anchor motion. */
export interface ChainFixture extends FixtureBase {
  kind: 'chain'
  tip: number
  /** When the anchor's prescribed motion ends, seconds. */
  motionEnd: number
}

/** A swinging pendulum with a closed-form small-angle answer. */
export interface PendulumFixture extends FixtureBase {
  kind: 'pendulum'
  length: number
  startAngle: number
}

/** A sphere collider moving in a straight line past a garment sample at the end of a hanging bone. */
export interface ContactFixture extends FixtureBase {
  kind: 'contact'
  sample: number
  collider: number
  /** Whether the rig lists the collider for the sample. An excluded pair is a control: no side may test it. */
  eligible: boolean
  speed: number
  /** The collider's closest approach to the sample's rest centre, model units. */
  offset: number
  /** When the collider passes closest to the sample's rest centre, seconds. */
  crossing: number
  expect: 'between-step-miss' | 'caught' | 'clear' | 'excluded'
}

export type Fixture = ChainFixture | PendulumFixture | ContactFixture

const still = (model: PhysicsModel): PrescribedInputs['base'] => ({ times: [0], poses: [Float64Array.from(model.rest)] })

/** The rest positions turned about the vertical axis through the origin. */
function yawed(rest: Float64Array, angle: number): Float64Array {
  const cos = Math.cos(angle)
  const sin = Math.sin(angle)
  const out = new Float64Array(rest.length)
  for (let i = 0; i < rest.length; i += 3) {
    out[i] = rest[i] * cos + rest[i + 2] * sin
    out[i + 1] = rest[i + 1]
    out[i + 2] = -rest[i] * sin + rest[i + 2] * cos
  }
  return out
}

function hangingChain(bones: number, length: number, direction: Vec3, root: Vec3 = [0, 0, 0]): PhysicsModel {
  const rest = new Float64Array((bones + 1) * 3)
  for (let i = 0; i <= bones; i++) {
    for (let axis = 0; axis < 3; axis++)
      rest[i * 3 + axis] = root[axis] + direction[axis] * length * i
  }
  return {
    rest,
    inverseMass: Float64Array.from({ length: bones + 1 }, (_value, i) => i === 0 ? 0 : 1),
    damping: new Float64Array(bones + 1).fill(DAMPING),
    segments: Array.from({ length: bones }, (_value, i) => ({ from: i, to: i + 1, parent: i - 1 })),
    samples: [],
    colliders: [],
    gravity: GRAVITY,
  }
}

/** Frames of the turn, each 1/60 s; the knots fall on the solver's 60 Hz updates. */
const TURN_FRAMES = 3
const TURN_START = 0.5

/**
 * Four 2-unit bones hanging straight down from a point 2 units behind the turn axis, as hair hangs from the back of a
 * head. At 0.5 s the skeleton turns 90 degrees about the vertical axis in three 60 Hz frames and stops. The base pose
 * is given at each frame and is straight between frames, as the solver interpolates it.
 */
function hairTurn(): ChainFixture {
  const model = hangingChain(4, 2, [0, -1, 0], [0, 0, -2])
  const turn = Math.PI / 2
  const times = [0, ...Array.from({ length: TURN_FRAMES + 1 }, (_value, k) => (TURN_START * 60 + k) / 60)]
  const poses = times.map(t => yawed(model.rest, turn * Math.min(Math.max((t - TURN_START) * 60 / TURN_FRAMES, 0), 1)))
  return {
    kind: 'chain',
    id: 'hair-abrupt-turn',
    description: 'A hanging four-bone hair chain 2 units behind the turn axis; at 0.5 s the skeleton turns 90 degrees in 50 ms and stops, then the chain settles.',
    model,
    inputs: { base: { times, poses }, colliders: [] },
    duration: 6,
    tip: 4,
    motionEnd: TURN_START + TURN_FRAMES / 60,
  }
}

/** One 2-unit bone drawn 0.05 rad off vertical and released under gravity. */
function pendulum(): PendulumFixture {
  const length = 2
  const startAngle = 0.05
  const model = hangingChain(1, length, [Math.sin(startAngle), -Math.cos(startAngle), 0])
  return {
    kind: 'pendulum',
    id: 'pendulum-small-angle',
    description: 'One 2-unit bone drawn 0.05 rad off vertical and released: a damped small-angle pendulum with a closed-form answer.',
    model,
    inputs: { base: still(model), colliders: [] },
    duration: 3,
    length,
    startAngle,
  }
}

const SAMPLE_RADIUS = 0.4
const COLLIDER_RADIUS = 0.6
const GARMENT_LENGTH = 4
/** Mid-substep, so the fast collider's states at the substeps either side lie symmetrically about the sample. */
const CROSSING = 0.25 + SECONDARY_SUBSTEP / 2

function garment(options: { id: string, description: string, speed: number, offset: number, eligible: boolean, expect: ContactFixture['expect'] }): ContactFixture {
  const model = hangingChain(1, GARMENT_LENGTH, [0, -1, 0])
  model.samples = [{ particle: 1, radius: SAMPLE_RADIUS, colliders: options.eligible ? [0] : [] }]
  model.colliders = [{ radius: COLLIDER_RADIUS }]
  const duration = 8
  const path = (t: number): Vec3 => [options.speed * (t - CROSSING), -GARMENT_LENGTH, options.offset]
  return {
    kind: 'contact',
    ...options,
    model,
    inputs: { base: still(model), colliders: [{ times: [0, duration], points: [path(0), path(duration)] }] },
    duration,
    sample: 0,
    collider: 0,
    crossing: CROSSING,
  }
}

export function fixtures(): Fixture[] {
  return [
    pendulum(),
    hairTurn(),
    garment({
      id: 'garment-fast-crossing',
      description: 'A 0.6-unit sphere crosses a 0.4-unit garment sample 0.5 units off its centre at 600 units/s: 2.5 units per substep against a 1.73-unit chord.',
      speed: 600,
      offset: 0.5,
      eligible: true,
      expect: 'between-step-miss',
    }),
    garment({
      id: 'garment-slow-crossing',
      description: 'The same crossing at 60 units/s: 0.25 units per substep, so substep states overlap.',
      speed: 60,
      offset: 0.5,
      eligible: true,
      expect: 'caught',
    }),
    garment({
      id: 'garment-near-miss',
      description: 'A clean near miss: the fast sphere passes 1.05 units from the sample centre, 0.05 units outside their summed radii.',
      speed: 600,
      offset: 1.05,
      eligible: true,
      expect: 'clear',
    }),
    garment({
      id: 'garment-excluded',
      description: 'An intentional exclusion: the slow crossing with the collider left off the sample\'s eligible list.',
      speed: 60,
      offset: 0.5,
      eligible: false,
      expect: 'excluded',
    }),
  ]
}
