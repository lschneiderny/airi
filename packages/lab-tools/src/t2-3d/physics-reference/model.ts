import type { SecondaryRig } from '@proj-airi/motion-driver-humanoid/secondary-solver'

import { COLLIDER_SPHERE } from '@proj-airi/motion-driver-humanoid/secondary-solver'

export type Vec3 = readonly [number, number, number]

/** Step and update times are sums of fractions; a time this close to a knot counts as on it. */
const KNOT_TOLERANCE = 1e-12

/**
 * One synthetic physics case, stated once and fed to both the secondary solver and the reference. Lengths are model
 * units, time is seconds, gravity is model units per second squared.
 */
export interface PhysicsModel {
  /** Particle rest positions on the skeleton at the origin, three numbers each. */
  rest: Float64Array
  /** 0 marks a particle the skeleton places. */
  inverseMass: Float64Array
  /** The share of velocity relative to the skeleton lost in one second, as the solver's rig reads the author's damping. */
  damping: Float64Array
  /** Inextensible bones, parents first. No joint limit and no spring: both sides model a free chain. */
  segments: { from: number, to: number, parent: number }[]
  /** Collision spheres centred on a particle (the end of a bone). `colliders` lists the eligible ones. */
  samples: { particle: number, radius: number, colliders: number[] }[]
  /** Sphere colliders. */
  colliders: { radius: number }[]
  gravity: Vec3
}

/**
 * A position over time through knots, straight between them. Its velocity is constant on each piece and jumps at a
 * knot. The solver interpolates its frame inputs the same way, so a trajectory whose knots fall on frame times reaches
 * both sides unchanged.
 */
export interface Polyline {
  times: number[]
  points: Vec3[]
}

/**
 * Where the skeleton carries every particle's rest position, at knots, straight between them: the solver's
 * `basePosition` at each update. A particle of inverse mass 0 sits there.
 */
export interface BaseMotion {
  times: number[]
  /** Per knot, every particle's base position, three numbers each. */
  poses: Float64Array[]
}

export interface PrescribedInputs {
  base: BaseMotion
  /** Per collider, its centre. */
  colliders: Polyline[]
}

/** Every particle's base position at `t`, and its velocity on the piece that starts at or before `t`. */
export function evaluateBase(base: BaseMotion, t: number, out: Float64Array, velocity?: Float64Array): void {
  const { times, poses } = base
  let k = 0
  while (k < times.length - 2 && t >= times[k + 1] - KNOT_TOLERANCE)
    k++
  const a = poses[k]
  const b = poses[k + 1] ?? a
  const span = (times[k + 1] ?? times[k]) - times[k]
  const u = span > 0 ? Math.min(Math.max((t - times[k]) / span, 0), 1) : 0
  const moving = span > 0 && t >= times[0] - KNOT_TOLERANCE && t < times[times.length - 1] - KNOT_TOLERANCE
  for (let i = 0; i < out.length; i++) {
    out[i] = a[i] + (b[i] - a[i]) * u
    if (velocity)
      velocity[i] = moving ? (b[i] - a[i]) / span : 0
  }
}

/** Position at `t`, and the velocity of the piece that starts at or before `t` (right-continuous). */
export function evaluate(line: Polyline, t: number, out: Float64Array, velocity?: Float64Array): void {
  const { times, points } = line
  let k = 0
  while (k < times.length - 2 && t >= times[k + 1] - KNOT_TOLERANCE)
    k++
  const t0 = times[k]
  const t1 = times[k + 1] ?? t0
  const a = points[k]
  const b = points[k + 1] ?? a
  const span = t1 - t0
  const u = span > 0 ? Math.min(Math.max((t - t0) / span, 0), 1) : 0
  for (let axis = 0; axis < 3; axis++) {
    out[axis] = a[axis] + (b[axis] - a[axis]) * u
    if (velocity)
      velocity[axis] = span > 0 && t < t1 - KNOT_TOLERANCE ? (b[axis] - a[axis]) / span : 0
  }
  // Before the first knot or past the last the point holds still.
  if (velocity && (t < times[0] - KNOT_TOLERANCE || t >= times[times.length - 1] - KNOT_TOLERANCE))
    velocity.fill(0)
}

export function segmentLength(model: PhysicsModel, s: number): number {
  const { from, to } = model.segments[s]
  const r = model.rest
  return Math.hypot(r[to * 3] - r[from * 3], r[to * 3 + 1] - r[from * 3 + 1], r[to * 3 + 2] - r[from * 3 + 2])
}

/**
 * The secondary solver's tables for the model, built through its public contract: no joint limit, no spring, one
 * sample per listed particle at the end of the bone that ends there, no allowance, no sheet.
 */
export function solverRig(model: PhysicsModel): SecondaryRig {
  const segments = model.segments
  const samples = model.samples
  const boneEndingAt = (particle: number): number => {
    const s = segments.findIndex(segment => segment.to === particle)
    if (s < 0)
      throw new Error(`sample particle ${particle} ends no bone`)
    return s
  }
  const candidates = samples.flatMap(sample => sample.colliders)
  let cursor = 0
  const candidateStart = samples.map((sample) => {
    const start = cursor
    cursor += sample.colliders.length
    return start
  })
  return {
    particleCount: model.inverseMass.length,
    inverseMass: Float64Array.from(model.inverseMass),
    damping: Float64Array.from(model.damping),
    segments: {
      count: segments.length,
      from: Int32Array.from(segments, segment => segment.from),
      to: Int32Array.from(segments, segment => segment.to),
      parent: Int32Array.from(segments, segment => segment.parent),
      restLength: Float64Array.from(segments, (_segment, s) => segmentLength(model, s)),
      limit: new Float64Array(segments.length).fill(Math.PI),
      restoreCompliance: new Float64Array(segments.length).fill(Infinity),
      endOnly: new Uint8Array(segments.length),
    },
    links: { count: 0, a: new Int32Array(0), b: new Int32Array(0), rest: new Float64Array(0), shorten: new Float64Array(0), lengthen: new Float64Array(0), compliance: new Float64Array(0) },
    bends: { count: 0, a: new Int32Array(0), b: new Int32Array(0), c: new Int32Array(0), segment: new Int32Array(0), low: new Float64Array(0), high: new Float64Array(0) },
    samples: {
      count: samples.length,
      a: Int32Array.from(samples, sample => segments[boneEndingAt(sample.particle)].from),
      b: Int32Array.from(samples, sample => sample.particle),
      t: new Float64Array(samples.length).fill(1),
      radius: Float64Array.from(samples, sample => sample.radius),
      carrier: new Int32Array(samples.length).fill(-1),
      candidateStart: Int32Array.from(candidateStart),
      candidateCount: Int32Array.from(samples, sample => sample.colliders.length),
      candidates: Int32Array.from(candidates),
      allowance: new Float64Array(candidates.length),
      hangsFrom: new Uint8Array(candidates.length),
      ringSide: new Int8Array(candidates.length),
      // Each sample its own joint group, all in one collision group: the fixtures have at most one sample per chain.
      group: Int32Array.from(samples, (_sample, k) => k),
      collisionGroups: new Int32Array(samples.length).fill(1),
      collisionMask: new Int32Array(samples.length).fill(-1),
      rest: Float64Array.from(samples.flatMap(sample => [0, 1, 2].map(axis => model.rest[sample.particle * 3 + axis]))),
    },
    colliders: {
      count: model.colliders.length,
      kind: new Uint8Array(model.colliders.length).fill(COLLIDER_SPHERE),
      radius: Float64Array.from(model.colliders, collider => collider.radius),
      halfExtents: new Float64Array(model.colliders.length * 3),
      boundRadius: Float64Array.from(model.colliders, collider => collider.radius),
    },
  }
}
