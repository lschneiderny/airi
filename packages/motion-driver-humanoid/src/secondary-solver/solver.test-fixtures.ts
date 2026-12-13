import type { ColliderKind, SecondaryRig } from './contracts'
import type { SecondarySolver } from './solver'

type Vec3 = readonly [number, number, number]

/** A made-up author's physics rig: particles at their rest positions, mass 0 for one the skeleton places. */
export interface RigSketch {
  particles: { at: Vec3, mass: number, damping?: number }[]
  segments: { from: number, to: number, parent: number, limitDegrees?: number, compliance?: number, endOnly?: boolean }[]
  links?: { a: number, b: number, slack?: number, shorten?: number, compliance?: number }[]
  bends?: { a: number, b: number, c: number, segment: number, low: number, high: number }[]
  /**
   * Each sample may touch every collider it names, at no allowance. Samples of different joint groups (default 0) keep
   * apart; every sample may touch every other.
   */
  samples?: { a: number, b: number, t: number, radius: number, colliders: number[], group?: number, carrier?: number, at?: Vec3, hangsFrom?: boolean, ringSide?: number | number[] }[]
  colliders?: { kind: ColliderKind, radius?: number, halfExtents?: Vec3 }[]
}

export function buildRig(sketch: RigSketch): { rig: SecondaryRig, rest: Float64Array } {
  const rest = new Float64Array(sketch.particles.flatMap(particle => [...particle.at]))
  const distance = (a: number, b: number): number => Math.hypot(rest[b * 3] - rest[a * 3], rest[b * 3 + 1] - rest[a * 3 + 1], rest[b * 3 + 2] - rest[a * 3 + 2])
  const links = sketch.links ?? []
  const bends = sketch.bends ?? []
  const samples = sketch.samples ?? []
  const colliders = sketch.colliders ?? []
  const candidates = samples.flatMap(sample => sample.colliders)
  let cursor = 0
  const candidateStart = samples.map((sample) => {
    const start = cursor
    cursor += sample.colliders.length
    return start
  })
  const rig: SecondaryRig = {
    particleCount: sketch.particles.length,
    inverseMass: new Float64Array(sketch.particles.map(particle => particle.mass > 0 ? 1 / particle.mass : 0)),
    damping: new Float64Array(sketch.particles.map(particle => particle.damping ?? 0.5)),
    segments: {
      count: sketch.segments.length,
      from: new Int32Array(sketch.segments.map(segment => segment.from)),
      to: new Int32Array(sketch.segments.map(segment => segment.to)),
      parent: new Int32Array(sketch.segments.map(segment => segment.parent)),
      restLength: new Float64Array(sketch.segments.map(segment => distance(segment.from, segment.to))),
      limit: new Float64Array(sketch.segments.map(segment => (segment.limitDegrees ?? 180) * Math.PI / 180)),
      restoreCompliance: new Float64Array(sketch.segments.map(segment => segment.compliance ?? Infinity)),
      endOnly: Uint8Array.from(sketch.segments, segment => segment.endOnly ? 1 : 0),
    },
    links: {
      count: links.length,
      a: new Int32Array(links.map(link => link.a)),
      b: new Int32Array(links.map(link => link.b)),
      rest: new Float64Array(links.map(link => distance(link.a, link.b))),
      shorten: new Float64Array(links.map(link => link.shorten ?? link.slack ?? 0)),
      lengthen: new Float64Array(links.map(link => link.slack ?? 0)),
      compliance: new Float64Array(links.map(link => link.compliance ?? 0)),
    },
    bends: {
      count: bends.length,
      a: Int32Array.from(bends, bend => bend.a),
      b: Int32Array.from(bends, bend => bend.b),
      c: Int32Array.from(bends, bend => bend.c),
      segment: Int32Array.from(bends, bend => bend.segment),
      low: Float64Array.from(bends, bend => bend.low),
      high: Float64Array.from(bends, bend => bend.high),
    },
    samples: {
      count: samples.length,
      a: new Int32Array(samples.map(sample => sample.a)),
      b: new Int32Array(samples.map(sample => sample.b)),
      t: new Float64Array(samples.map(sample => sample.t)),
      radius: new Float64Array(samples.map(sample => sample.radius)),
      carrier: new Int32Array(samples.map(sample => sample.carrier ?? -1)),
      candidateStart: new Int32Array(candidateStart),
      candidateCount: new Int32Array(samples.map(sample => sample.colliders.length)),
      candidates: new Int32Array(candidates),
      allowance: new Float64Array(candidates.length),
      hangsFrom: Uint8Array.from(samples.flatMap(sample => sample.colliders.map(() => sample.hangsFrom ? 1 : 0))),
      ringSide: Int8Array.from(samples.flatMap(sample => sample.colliders.map((_collider, k) => Array.isArray(sample.ringSide) ? sample.ringSide[k] : sample.ringSide ?? 0))),
      group: new Int32Array(samples.map(sample => sample.group ?? 0)),
      collisionGroups: new Int32Array(samples.length).fill(1),
      collisionMask: new Int32Array(samples.length).fill(-1),
      rest: new Float64Array(samples.flatMap(sample => sample.at ? [...sample.at] : [0, 1, 2].map(axis => rest[sample.a * 3 + axis] + (rest[sample.b * 3 + axis] - rest[sample.a * 3 + axis]) * sample.t))),
    },
    colliders: {
      count: colliders.length,
      kind: new Uint8Array(colliders.map(collider => collider.kind)),
      radius: new Float64Array(colliders.map(collider => collider.radius ?? 0)),
      halfExtents: new Float64Array(colliders.flatMap(collider => [...(collider.halfExtents ?? [0, 0, 0])])),
      boundRadius: new Float64Array(colliders.map(collider => collider.halfExtents ? Math.hypot(...collider.halfExtents) : collider.radius ?? 0)),
    },
  }
  return { rig, rest }
}

/** A chain of `links` bones hanging from a placed root at the origin, each `length` long, along `direction`. */
export function chainSketch(bones: number, direction: Vec3, options: { length?: number, mass?: number, limitDegrees?: number } = {}): RigSketch {
  const length = options.length ?? 1
  const particles = Array.from({ length: bones + 1 }, (_, i) => ({
    at: [direction[0] * length * i, direction[1] * length * i, direction[2] * length * i] as Vec3,
    mass: i === 0 ? 0 : options.mass ?? 1,
  }))
  const segments = Array.from({ length: bones }, (_, i) => ({ from: i, to: i + 1, parent: i - 1, limitDegrees: options.limitDegrees }))
  return { particles, segments }
}

/** The skeleton's pose of the rig's root: a turn about the z axis through the origin, then a move. */
export interface RootPose {
  turn: number
  move: Vec3
}

/** Writes every particle's base position for the root pose: the rest positions carried rigidly. */
export function placeRig(solver: SecondarySolver, rest: Float64Array, pose: RootPose): void {
  const cos = Math.cos(pose.turn)
  const sin = Math.sin(pose.turn)
  for (let i = 0; i < rest.length; i += 3) {
    const x = rest[i]
    const y = rest[i + 1]
    solver.basePosition[i] = x * cos - y * sin + pose.move[0]
    solver.basePosition[i + 1] = x * sin + y * cos + pose.move[1]
    solver.basePosition[i + 2] = rest[i + 2] + pose.move[2]
  }
}

/** The angle in degrees between a segment's simulated direction and its base direction. */
export function bendDegrees(solver: SecondarySolver, segment: number): number {
  const { from, to } = solver.rig.segments
  const p = solver.position
  const q = solver.basePosition
  const a = from[segment] * 3
  const b = to[segment] * 3
  return angleDegrees(
    [p[b] - p[a], p[b + 1] - p[a + 1], p[b + 2] - p[a + 2]],
    [q[b] - q[a], q[b + 1] - q[a + 1], q[b + 2] - q[a + 2]],
  )
}

/** The angle in degrees between two segments' simulated directions in two solvers on one rig. */
export function directionDifferenceDegrees(one: SecondarySolver, other: SecondarySolver, segment: number): number {
  const { from, to } = one.rig.segments
  const a = from[segment] * 3
  const b = to[segment] * 3
  const p = one.position
  const q = other.position
  return angleDegrees(
    [p[b] - p[a], p[b + 1] - p[a + 1], p[b + 2] - p[a + 2]],
    [q[b] - q[a], q[b + 1] - q[a + 1], q[b + 2] - q[a + 2]],
  )
}

function angleDegrees(u: Vec3, v: Vec3): number {
  const cross = Math.hypot(u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0])
  const dot = u[0] * v[0] + u[1] * v[1] + u[2] * v[2]
  return Math.atan2(cross, dot) * 180 / Math.PI
}
