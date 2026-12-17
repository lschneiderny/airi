import type { SweepSubstep } from './sweep-tracer'

import { COLLIDER_BOX, COLLIDER_CAPSULE } from '@proj-airi/motion-driver-humanoid/secondary-solver'

/** Below this a clearance counts as contact, model units; above it rounding. Matches the gap trace. */
export const SWEEP_TOLERANCE = 1e-6
/** The most clearance evaluations one sweep may spend; the search is depth-first and stops there deterministically. */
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
 * start (`share` 0) to where they stand at its end (`share` 1). A box's axes blend and renormalise, which turns them along
 * the shortest arc. Reused across pairs, so a census allocates nothing per test.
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
  /** Clearance evaluations so far; a test may zero it. */
  evaluations = 0
  /** `clearance` bound to this pair, for `sweptMinimum` and `sampledMinimum`. */
  readonly clearanceAt = (share: number): number => this.clearance(share)

  /**
   * Loads sample `sample` moving from its place in `from` to its place in `to`, and its candidate entry's collider
   * moving from where it stood at the previous substep to where it stands now, or standing still where it stands now
   * when not `moving`.
   */
  load(substep: SweepSubstep, sample: number, entry: number, from: Float64Array, to: Float64Array, moving: boolean): void {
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
      this.end[k] = to[sample * 3 + k]
    }
    for (let k = 0; k < 9; k++) {
      this.from.axes[k] = first.axes[c * 9 + k]
      this.to.axes[k] = now.axes[c * 9 + k]
    }
    this.shape = { kind: colliders.kind[c], radius: colliders.radius[c], half: colliders.halfExtents.subarray(c * 3, c * 3 + 3) }
    this.reach = samples.radius[sample] - samples.allowance[entry]
  }

  /** The sample's clearance at `share` of the way through: distance to the surface less `reach`, negative in contact. */
  clearance(share: number): number {
    this.evaluations++
    const { from, to, now } = this
    for (let k = 0; k < 3; k++) {
      now.a[k] = from.a[k] + (to.a[k] - from.a[k]) * share
      now.b[k] = from.b[k] + (to.b[k] - from.b[k]) * share
    }
    if (this.shape.kind === COLLIDER_BOX) {
      for (let axis = 0; axis < 3; axis++) {
        const o = axis * 3
        let x = from.axes[o] + (to.axes[o] - from.axes[o]) * share
        let y = from.axes[o + 1] + (to.axes[o + 1] - from.axes[o + 1]) * share
        let z = from.axes[o + 2] + (to.axes[o + 2] - from.axes[o + 2]) * share
        const n = Math.hypot(x, y, z) || 1
        x /= n
        y /= n
        z /= n
        now.axes[o] = x
        now.axes[o + 1] = y
        now.axes[o + 2] = z
      }
    }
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
    // A blended, renormalised axis turns no faster than its chord over the blend's shortest length, the midpoint's.
    let turn = 0
    for (let axis = 0; axis < 3; axis++) {
      const o = axis * 3
      const chord = Math.hypot(to.axes[o] - from.axes[o], to.axes[o + 1] - from.axes[o + 1], to.axes[o + 2] - from.axes[o + 2])
      const middle = Math.hypot(from.axes[o] + to.axes[o], from.axes[o + 1] + to.axes[o + 1], from.axes[o + 2] + to.axes[o + 2]) / 2
      turn += this.shape.half[axis] * chord / Math.max(middle * middle, 1e-6)
    }
    return sample + moveA + turn
  }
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
