import type { SweepSubstep } from './sweep-tracer'

import { COLLIDER_BOX, COLLIDER_CAPSULE } from '@proj-airi/motion-driver-humanoid/secondary-solver'

/** Below this a clearance counts as contact, model units; above it rounding. Matches the gap trace. */
export const SWEEP_TOLERANCE = 1e-6
/** The most clearance evaluations one sweep may spend; the search is breadth-first and stops there deterministically. */
const MOST_EVALUATIONS = 1024

/** One collider's place at one instant, in the solver's frame. A box uses `a` as its centre and `axes` as its x, y and z axes. */
export interface ColliderPlace {
  readonly a: ArrayLike<number>
  readonly b: ArrayLike<number>
  readonly axes: ArrayLike<number>
}

/** A collider's shape, as the solver's collider table holds it. */
export interface ColliderShape {
  readonly kind: number
  readonly radius: number
  readonly half: ArrayLike<number>
}

/** Signed distance from a point to a placed collider's surface, negative inside: the solver's `solveCollisions` geometry. */
export function placedDistance(shape: ColliderShape, place: ColliderPlace, x: number, y: number, z: number): number {
  const { a, b, axes } = place
  if (shape.kind === COLLIDER_BOX) {
    const rx = x - a[0]
    const ry = y - a[1]
    const rz = z - a[2]
    let outside = 0
    let inside = -Infinity
    for (let axis = 0; axis < 3; axis++) {
      const o = axis * 3
      const past = Math.abs(rx * axes[o] + ry * axes[o + 1] + rz * axes[o + 2]) - shape.half[axis]
      if (past > 0)
        outside += past * past
      inside = Math.max(inside, past)
    }
    return outside > 0 ? Math.sqrt(outside) : inside
  }
  let cx = a[0]
  let cy = a[1]
  let cz = a[2]
  if (shape.kind === COLLIDER_CAPSULE) {
    const sx = b[0] - cx
    const sy = b[1] - cy
    const sz = b[2] - cz
    const ss = sx * sx + sy * sy + sz * sz
    const u = ss > 0 ? Math.min(Math.max(((x - cx) * sx + (y - cy) * sy + (z - cz) * sz) / ss, 0), 1) : 0
    cx += sx * u
    cy += sy * u
    cz += sz * u
  }
  return Math.hypot(x - cx, y - cy, z - cz) - shape.radius
}

/**
 * A collider moving through one substep and a sample moving through it, both straight from where they stood at its
 * start (`share` 0) to where they stand at its end (`share` 1). A box turns rigidly along the shortest arc, the spherical
 * interpolation the solver uses between updates; `turnBox` reads that turn after `from` and `to` change. Reused across
 * pairs, so a census allocates nothing per test.
 */
export class SweptPair {
  readonly from = { a: new Float64Array(3), b: new Float64Array(3), axes: new Float64Array(9) }
  readonly to = { a: new Float64Array(3), b: new Float64Array(3), axes: new Float64Array(9) }
  readonly start = new Float64Array(3)
  readonly end = new Float64Array(3)
  /** The clearance a contact needs: the sample's radius less its rest allowance. */
  reach = 0
  shape: ColliderShape = { kind: 0, radius: 0, half: [0, 0, 0] }
  private readonly now = { a: new Float64Array(3), b: new Float64Array(3), axes: new Float64Array(9) }
  /** A box's rotation at the start and end of the substep, `x, y, z, w` on the same hemisphere, and the angle it turns. */
  private readonly fromTurn = new Float64Array(4)
  private readonly toTurn = new Float64Array(4)
  private angle = 0
  /** Clearance evaluations so far; a test may zero it. */
  evaluations = 0
  /** `clearance` bound to this pair, for `sweptMinimum` and `sampledMinimum`. */
  readonly clearanceAt = (share: number): number => this.clearance(share)

  /**
   * Loads sample `sample` moving from its place in `from` to its place in `to`, and its candidate entry's collider
   * moving from where it stood at the previous substep to where it stands now, or standing still where it stands now
   * when not `moving`. Both arrays hold three numbers per sample, unless `toAt` gives where in `to` the end place starts,
   * as for the per-entry tested places.
   */
  load(substep: SweepSubstep, sample: number, entry: number, from: Float64Array, to: Float64Array, moving: boolean, toAt = sample * 3): void {
    const { samples, colliders } = substep.view.rig
    const c = samples.candidates[entry]
    const { was, now } = substep.view.colliderPlaces
    const first = moving ? was : now
    for (let k = 0; k < 3; k++) {
      this.from.a[k] = first.a[c * 3 + k]
      this.from.b[k] = first.b[c * 3 + k]
      this.to.a[k] = now.a[c * 3 + k]
      this.to.b[k] = now.b[c * 3 + k]
      this.start[k] = from[sample * 3 + k]
      this.end[k] = to[toAt + k]
    }
    for (let k = 0; k < 9; k++) {
      this.from.axes[k] = first.axes[c * 9 + k]
      this.to.axes[k] = now.axes[c * 9 + k]
    }
    this.shape = { kind: colliders.kind[c], radius: colliders.radius[c], half: colliders.halfExtents.subarray(c * 3, c * 3 + 3) }
    this.reach = samples.radius[sample] - samples.allowance[entry]
    if (this.shape.kind === COLLIDER_BOX)
      this.turnBox()
  }

  /** Reads the box's turn from `from.axes` to `to.axes` as two shortest-arc quaternions and the angle between them. */
  turnBox(): void {
    axesQuaternion(this.from.axes, this.fromTurn)
    axesQuaternion(this.to.axes, this.toTurn)
    const a = this.fromTurn
    const b = this.toTurn
    let cos = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3]
    if (cos < 0) {
      for (let k = 0; k < 4; k++)
        a[k] = -a[k]
      cos = -cos
    }
    this.angle = 2 * Math.acos(Math.min(cos, 1))
  }

  /** The sample's clearance at `share` of the way through: distance to the surface less `reach`, negative in contact. */
  clearance(share: number): number {
    this.evaluations++
    const { from, to, now } = this
    for (let k = 0; k < 3; k++) {
      now.a[k] = from.a[k] + (to.a[k] - from.a[k]) * share
      now.b[k] = from.b[k] + (to.b[k] - from.b[k]) * share
    }
    if (this.shape.kind === COLLIDER_BOX)
      boxAxes(this.fromTurn, this.toTurn, this.angle, share, now.axes)
    const { start, end } = this
    return placedDistance(this.shape, now, start[0] + (end[0] - start[0]) * share, start[1] + (end[1] - start[1]) * share, start[2] + (end[2] - start[2]) * share) - this.reach
  }

  /**
   * A bound on how fast the clearance can change per unit of `share`: how far the sample moves plus how far any point of
   * the collider moves. A distance to a set changes by no more than the point's move plus the set's.
   */
  lipschitz(): number {
    const { from, to, start, end } = this
    const sample = Math.hypot(end[0] - start[0], end[1] - start[1], end[2] - start[2])
    const moveA = Math.hypot(to.a[0] - from.a[0], to.a[1] - from.a[1], to.a[2] - from.a[2])
    if (this.shape.kind !== COLLIDER_BOX) {
      const moveB = this.shape.kind === COLLIDER_CAPSULE ? Math.hypot(to.b[0] - from.b[0], to.b[1] - from.b[1], to.b[2] - from.b[2]) : 0
      return sample + Math.max(moveA, moveB)
    }
    // A point of the box at offset r from its centre turns by at most `angle * |r|`, and |r| is at most the half-diagonal.
    const half = this.shape.half
    return sample + moveA + this.angle * Math.hypot(half[0], half[1], half[2])
  }
}

/** The unit quaternion `x, y, z, w` of a rotation whose x, y and z axes are `axes`, as the solver lays them out. */
export function axesQuaternion(axes: ArrayLike<number>, out: Float64Array): void {
  // Column i of the rotation is axis i: m[row][column] = axes[column * 3 + row].
  const m00 = axes[0]
  const m11 = axes[4]
  const m22 = axes[8]
  const trace = m00 + m11 + m22
  let x: number
  let y: number
  let z: number
  let w: number
  if (trace > 0) {
    const s = 2 * Math.sqrt(trace + 1)
    w = s / 4
    x = (axes[5] - axes[7]) / s
    y = (axes[6] - axes[2]) / s
    z = (axes[1] - axes[3]) / s
  }
  else if (m00 > m11 && m00 > m22) {
    const s = 2 * Math.sqrt(1 + m00 - m11 - m22)
    w = (axes[5] - axes[7]) / s
    x = s / 4
    y = (axes[3] + axes[1]) / s
    z = (axes[6] + axes[2]) / s
  }
  else if (m11 > m22) {
    const s = 2 * Math.sqrt(1 + m11 - m00 - m22)
    w = (axes[6] - axes[2]) / s
    x = (axes[3] + axes[1]) / s
    y = s / 4
    z = (axes[7] + axes[5]) / s
  }
  else {
    const s = 2 * Math.sqrt(1 + m22 - m00 - m11)
    w = (axes[1] - axes[3]) / s
    x = (axes[6] + axes[2]) / s
    y = (axes[7] + axes[5]) / s
    z = s / 4
  }
  const n = Math.hypot(x, y, z, w) || 1
  out[0] = x / n
  out[1] = y / n
  out[2] = z / n
  out[3] = w / n
}

/** Writes the axes of the rotation `share` of the way from `a` to `b`, which turn `angle` apart on one hemisphere. */
function boxAxes(a: Float64Array, b: Float64Array, angle: number, share: number, out: Float64Array): void {
  let wa = 1 - share
  let wb = share
  const sin = Math.sin(angle / 2)
  if (sin > 1e-9) {
    wa = Math.sin((1 - share) * angle / 2) / sin
    wb = Math.sin(share * angle / 2) / sin
  }
  let qx = a[0] * wa + b[0] * wb
  let qy = a[1] * wa + b[1] * wb
  let qz = a[2] * wa + b[2] * wb
  let qw = a[3] * wa + b[3] * wb
  const n = 1 / (Math.hypot(qx, qy, qz, qw) || 1)
  qx *= n
  qy *= n
  qz *= n
  qw *= n
  out[0] = 1 - 2 * (qy * qy + qz * qz)
  out[1] = 2 * (qx * qy + qz * qw)
  out[2] = 2 * (qx * qz - qy * qw)
  out[3] = 2 * (qx * qy - qz * qw)
  out[4] = 1 - 2 * (qx * qx + qz * qz)
  out[5] = 2 * (qy * qz + qx * qw)
  out[6] = 2 * (qx * qz + qy * qw)
  out[7] = 2 * (qy * qz - qx * qw)
  out[8] = 1 - 2 * (qx * qx + qy * qy)
}

export interface SweptMinimum {
  /** The smallest clearance found, within `SWEEP_TOLERANCE` of the true one whenever that dips below 0. */
  readonly minimum: number
  /** The share of the substep where it was found. */
  readonly share: number
  /** Whether the search ran out of evaluations before it could rule out a deeper dip. */
  readonly exhausted: boolean
  /**
   * The lowest the path could still dip where the search stopped: the smallest bound of the intervals it left unsplit
   * when it ran out, or `minimum` when it did not. A dip the search missed is no deeper than this.
   */
  readonly floor: number
}

/**
 * The smallest clearance along a path `clearance(share)`, share in [0, 1], whose end values are `start` and `end` and
 * which changes by at most `lipschitz` per unit share. Branch and bound: an interval whose ends read `f0` and `f1`
 * can dip no lower than `(f0 + f1 - L * width) / 2`, so it is split only while that could fall below both 0 and the
 * best found less the tolerance. The result is exact to the tolerance for any dip below 0, and says no dip where there
 * is none; it does not hunt the minimum of a path that stays clear.
 */
export function sweptMinimum(clearance: (share: number) => number, lipschitz: number, start: number, end: number): SweptMinimum {
  let best = Math.min(start, end)
  let bestShare = start <= end ? 0 : 1
  // Breadth-first, so a search that runs out has split the path evenly, and the result depends only on the inputs.
  const queue: number[] = [0, 1, start, end]
  let head = 0
  let evaluations = 0
  let exhausted = false
  let unsplit = Infinity
  while (head < queue.length) {
    const t0 = queue[head]
    const t1 = queue[head + 1]
    const f0 = queue[head + 2]
    const f1 = queue[head + 3]
    head += 4
    const floor = (f0 + f1 - lipschitz * (t1 - t0)) / 2
    if (floor >= Math.min(best, 0) - SWEEP_TOLERANCE)
      continue
    if (evaluations >= MOST_EVALUATIONS) {
      exhausted = true
      unsplit = Math.min(unsplit, floor)
      continue
    }
    const middle = (t0 + t1) / 2
    const value = clearance(middle)
    evaluations++
    if (value < best) {
      best = value
      bestShare = middle
    }
    queue.push(t0, middle, f0, value, middle, t1, value, f1)
  }
  return { minimum: best, share: bestShare, exhausted, floor: Math.min(best, unsplit) }
}

/**
 * The smallest distance between two points that move straight through one substep, from `p0` and `q0` to `p1` and
 * `q1`: their difference moves straight too, so it is the distance from the origin to a segment.
 */
export function sweptPairDistance(p0: ArrayLike<number>, p1: ArrayLike<number>, q0: ArrayLike<number>, q1: ArrayLike<number>): { distance: number, share: number } {
  const dx = p0[0] - q0[0]
  const dy = p0[1] - q0[1]
  const dz = p0[2] - q0[2]
  const ux = p1[0] - q1[0] - dx
  const uy = p1[1] - q1[1] - dy
  const uz = p1[2] - q1[2] - dz
  const uu = ux * ux + uy * uy + uz * uz
  const share = uu > 0 ? Math.min(Math.max(-(dx * ux + dy * uy + dz * uz) / uu, 0), 1) : 0
  return { distance: Math.hypot(dx + ux * share, dy + uy * share, dz + uz * share), share }
}

/** The smallest clearance along the path by plain sampling at `steps` even shares and both ends: the check on `sweptMinimum`. */
export function sampledMinimum(clearance: (share: number) => number, steps: number): number {
  let best = Infinity
  for (let k = 0; k <= steps; k++)
    best = Math.min(best, clearance(k / steps))
  return best
}
