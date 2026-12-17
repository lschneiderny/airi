import type { SecondaryRig, SecondarySolver } from '@proj-airi/motion-driver-humanoid/secondary-solver'

import { COLLIDER_BOX, COLLIDER_CAPSULE } from '@proj-airi/motion-driver-humanoid/secondary-solver'

export type Vec3 = [number, number, number]

/** Fields and helpers of the solver this lab tool reads although the solver keeps them private. */
interface SolverInternals {
  readonly position: Float64Array
  readonly nowA: Float64Array
  readonly nowB: Float64Array
  readonly nowAxes: Float64Array
  readonly wasA: Float64Array
  readonly wasB: Float64Array
  readonly wasAxes: Float64Array
  readonly contactPairs: Int32Array
  readonly contactDistance: Float64Array
  readonly contactCount: number
  readonly activeStart: Int32Array
  readonly activeCount: Int32Array
  readonly active: Int32Array
  readonly carried: Float64Array
  readonly at: number
  readonly gravity: readonly [number, number, number]
  placeCarried: (s: number, at: number) => void
}

/** The solver methods the trace wraps on one instance. */
export const TRACED_METHODS = ['step', 'substep', 'solveCollisions', 'solveContacts', 'solveSegments'] as const
export type TracedMethod = typeof TRACED_METHODS[number]

// NOTICE:
// Reads private solver state and wraps private methods by name, so the shipped solver has no trace hook.
// Root cause: the solver exposes no per-substep view of samples, candidates or colliders.
// Source: motion-driver-humanoid secondary-solver/solver.ts; `assertTraceShape` fails on a rename.
// Removal condition: the solver gains a zero-cost public diagnostics view.
function internals(solver: SecondarySolver): SolverInternals {
  return solver as unknown as SolverInternals
}

/** Throws unless every wrapped method and read field exists on the solver, so a rename fails here and not silently. */
export function assertTraceShape(solver: SecondarySolver): void {
  const proto = Object.getPrototypeOf(solver) as Record<string, unknown>
  const missing: string[] = [...TRACED_METHODS, 'placeCarried'].filter(name => typeof proto[name] !== 'function')
  for (const field of ['position', 'nowA', 'nowB', 'nowAxes', 'wasA', 'wasB', 'wasAxes', 'carried', 'contactDistance']) {
    if (!(Reflect.get(solver, field) instanceof Float64Array))
      missing.push(field)
  }
  for (const field of ['activeStart', 'activeCount', 'active', 'contactPairs']) {
    if (!(Reflect.get(solver, field) instanceof Int32Array))
      missing.push(field)
  }
  for (const field of ['at', 'contactCount']) {
    if (typeof Reflect.get(solver, field) !== 'number')
      missing.push(field)
  }
  if (!Array.isArray(Reflect.get(solver, 'gravity')))
    missing.push('gravity')
  if (missing.length)
    throw new Error(`the secondary solver no longer has ${missing.join(', ')}; update the gap trace`)
}

/**
 * Signed distance from a point to a collider's surface as the solver places it at the current substep: negative inside.
 * Sphere and capsule by their radius, a box by its half extents along the substep's axes.
 */
export function colliderDistance(rig: SecondaryRig, nowA: ArrayLike<number>, nowB: ArrayLike<number>, nowAxes: ArrayLike<number>, c: number, x: number, y: number, z: number): number {
  const { colliders } = rig
  const c3 = c * 3
  if (colliders.kind[c] === COLLIDER_BOX) {
    const rx = x - nowA[c3]
    const ry = y - nowA[c3 + 1]
    const rz = z - nowA[c3 + 2]
    let outside = 0
    let inside = -Infinity
    for (let axis = 0; axis < 3; axis++) {
      const o = c * 9 + axis * 3
      const past = Math.abs(rx * nowAxes[o] + ry * nowAxes[o + 1] + rz * nowAxes[o + 2]) - colliders.halfExtents[c3 + axis]
      if (past > 0)
        outside += past * past
      inside = Math.max(inside, past)
    }
    return outside > 0 ? Math.sqrt(outside) : inside
  }
  let ax = nowA[c3]
  let ay = nowA[c3 + 1]
  let az = nowA[c3 + 2]
  if (colliders.kind[c] === COLLIDER_CAPSULE) {
    const sx = nowB[c3] - ax
    const sy = nowB[c3 + 1] - ay
    const sz = nowB[c3 + 2] - az
    const ss = sx * sx + sy * sy + sz * sz
    const u = ss > 0 ? Math.min(Math.max(((x - ax) * sx + (y - ay) * sy + (z - az) * sz) / ss, 0), 1) : 0
    ax += sx * u
    ay += sy * u
    az += sz * u
  }
  return Math.hypot(x - ax, y - ay, z - az) - colliders.radius[c]
}

/** A read-only view of one solver instance: where its samples and colliders are now, and which pairs it tests. */
export class SolverView {
  private readonly view: SolverInternals

  constructor(readonly solver: SecondarySolver) {
    assertTraceShape(solver)
    this.view = internals(solver)
  }

  get rig(): SecondaryRig {
    return this.solver.rig
  }

  /** Where the solver has sample `s` now, from its particles, or for a carried sample from its bone at the substep's time. */
  sample(s: number): Vec3 {
    const { samples } = this.rig
    const p = this.view.position
    if (samples.carrier[s] >= 0) {
      // Writes only the solver's scratch `carried`, which it refills before every read of its own.
      this.view.placeCarried(s, this.view.at)
      return [this.view.carried[0], this.view.carried[1], this.view.carried[2]]
    }
    const a = samples.a[s] * 3
    const b = samples.b[s] * 3
    const t = samples.t[s]
    return [p[a] + (p[b] - p[a]) * t, p[a + 1] + (p[b + 1] - p[a + 1]) * t, p[a + 2] + (p[b + 2] - p[a + 2]) * t]
  }

  /** Where the solver has particle `p` now. */
  particle(p: number): Vec3 {
    const { position } = this.view
    return [position[p * 3], position[p * 3 + 1], position[p * 3 + 2]]
  }

  /** The gravity the solver steps with. */
  get gravity(): [number, number, number] {
    return [...this.view.gravity]
  }

  /** Signed distance from a point to collider `c` at the current substep. */
  distance(c: number, point: Vec3): number {
    return colliderDistance(this.rig, this.view.nowA, this.view.nowB, this.view.nowAxes, c, point[0], point[1], point[2])
  }

  /**
   * How far sample `s` stands clear of the collider of candidate entry `entry`, as the solver tests it: the distance to
   * the surface less the sample's radius plus its rest allowance. Negative means the solver pushes it.
   */
  clearance(s: number, entry: number): number {
    const { samples } = this.rig
    return this.distance(samples.candidates[entry], this.sample(s)) - samples.radius[s] + samples.allowance[entry]
  }

  /** Whether the solver tests candidate entry `entry` of sample `s` in this update. */
  active(s: number, entry: number): boolean {
    const start = this.view.activeStart[s]
    for (let k = start; k < start + this.view.activeCount[s]; k++) {
      if (this.view.active[k] === entry)
        return true
    }
    return false
  }

  /** Whether a push on sample `s` can move its particles; `solveCollisions` skips a sample that cannot before testing it. */
  mobile(s: number): boolean {
    const { samples, inverseMass } = this.rig
    const t = samples.t[s]
    return inverseMass[samples.a[s]] * (1 - t) * (1 - t) + inverseMass[samples.b[s]] * t * t > 0
  }

  get at(): number {
    return this.view.at
  }

  /** Where the colliders stand at the current substep (`now`) and stood at the one before it (`was`): ends and box axes. */
  get colliderPlaces(): { readonly now: { a: Float64Array, b: Float64Array, axes: Float64Array }, readonly was: { a: Float64Array, b: Float64Array, axes: Float64Array } } {
    const { view } = this
    return { now: { a: view.nowA, b: view.nowB, axes: view.nowAxes }, was: { a: view.wasA, b: view.wasB, axes: view.wasAxes } }
  }

  /** The update's contact pairs: two samples each, the distance each keeps, and how many there are. */
  get contacts(): { readonly pairs: Int32Array, readonly keep: Float64Array, readonly count: number } {
    return { pairs: this.view.contactPairs, keep: this.view.contactDistance, count: this.view.contactCount }
  }

  /** Writes sample `s`'s place now into `out` at `offset`, as `sample` reads it. */
  sampleInto(s: number, out: Float64Array, offset: number): void {
    const { samples } = this.rig
    const p = this.view.position
    if (samples.carrier[s] >= 0) {
      this.view.placeCarried(s, this.view.at)
      out[offset] = this.view.carried[0]
      out[offset + 1] = this.view.carried[1]
      out[offset + 2] = this.view.carried[2]
      return
    }
    const a = samples.a[s] * 3
    const b = samples.b[s] * 3
    const t = samples.t[s]
    out[offset] = p[a] + (p[b] - p[a]) * t
    out[offset + 1] = p[a + 1] + (p[b + 1] - p[a + 1]) * t
    out[offset + 2] = p[a + 2] + (p[b + 2] - p[a + 2]) * t
  }

  /** Writes every sample's place now into `out`, three numbers each. */
  samplesInto(out: Float64Array): void {
    for (let s = 0; s < this.rig.samples.count; s++)
      this.sampleInto(s, out, s * 3)
  }

  /**
   * Calls `onRead` with the index and value of every element the solver reads from its broad-phase list (`active`) or
   * its contact list (`contactPairs`) until the returned function puts the list back. Each pass reads an element right
   * before it tests that entry or pair, so the call sees the solver's state at the test. The values are unchanged.
   */
  interceptReads(field: 'active' | 'contactPairs', onRead: (index: number, value: number) => void): () => void {
    const { solver } = this
    const list = Reflect.get(solver, field) as Int32Array
    Reflect.set(solver, field, new Proxy(list, {
      get(target, key) {
        const value = Reflect.get(target, key) as unknown
        if (typeof key === 'string' && typeof value === 'number') {
          const index = Number(key)
          if (Number.isInteger(index))
            onRead(index, value)
        }
        return value
      },
    }))
    return () => Reflect.set(solver, field, list)
  }
}
