import type { PhysicsModel, PrescribedInputs } from './model'

import { evaluate, evaluateBase, segmentLength } from './model'

/** Largest constraint error the projections leave, as a share of the bone length. */
const PROJECTION_TOLERANCE = 1e-12
const PROJECTION_ITERATIONS = 100
/** A sample counts as touching a collider within this share of their summed radii past it. */
const TOUCH_TOLERANCE = 1e-9

export interface ReferenceOptions {
  /** The integration step, seconds. Every knot of the inputs must fall on a whole step. */
  dt: number
  duration: number
  /** Record every `recordEvery` steps, from step 0. */
  recordEvery: number
}

export interface ReferenceRun {
  /** Recorded times, seconds. */
  times: number[]
  /** Per recorded time, every particle's position, three numbers each. */
  positions: Float64Array[]
  /**
   * Per sample and collider in `model.samples[s].colliders` order, the closed intervals in which the pair's straight
   * path between steps came within reach (geometric hits), seconds, and those of them in which the reference neither
   * pushed the sample out nor gave it a contact impulse: a hit between two clear states its response did not answer.
   */
  contacts: { sample: number, collider: number, intervals: [number, number][], unanswered: [number, number][] }[]
  /** Largest bone length error after projection, as a share of the bone's length. */
  worstConstraintError: number
}

/**
 * An independent reference for the synthetic fixtures. A free chain of point masses in maximal coordinates: gravity,
 * linear drag at rate `-ln(1 - damping)` against the velocity of the particle's base, and bones held at length by Lagrange
 * multipliers solved exactly at every evaluation. Classic fourth-order Runge-Kutta between steps, then a mass-weighted
 * projection of positions and velocities back onto the bones. Contact is a hard kinematic sphere: every step checks
 * every eligible pair along the step's straight path, with no broad phase, pushes a penetrating sample out onto the
 * surface and removes its approaching normal velocity. A velocity jump of the skeleton, at a knot, reaches the chain as
 * an impulse through the same velocity projection.
 *
 * It shares no code with the secondary solver. It is a numerical reference for these simple cases, not physical truth
 * for a garment, and it models no joint limit, spring, sheet, link or self contact.
 */
export function simulateReference(model: PhysicsModel, inputs: PrescribedInputs, options: ReferenceOptions): ReferenceRun {
  const n = model.inverseMass.length
  const m = model.segments.length
  const { dt } = options
  const steps = Math.round(options.duration / dt)
  const lengths = model.segments.map((_segment, s) => segmentLength(model, s))
  const rate = Float64Array.from(model.damping, d => -Math.log(Math.max(1 - Math.min(Math.max(d, 0), 1), 1e-300)))
  const w = model.inverseMass
  const [gx, gy, gz] = model.gravity

  // Where the skeleton carries each particle's rest position, and how fast.
  const base = new Float64Array(n * 3)
  const baseVelocity = new Float64Array(n * 3)
  const x = new Float64Array(n * 3)
  const v = new Float64Array(n * 3)
  evaluateBase(inputs.base, 0, base, baseVelocity)
  x.set(base)
  for (let i = 0; i < n; i++) {
    for (let axis = 0; axis < 3; axis++)
      v[i * 3 + axis] = w[i] === 0 ? baseVelocity[i * 3 + axis] : 0
  }

  const pairs = model.samples.flatMap((sample, s) => sample.colliders.map(collider => ({ s, particle: sample.particle, collider, reach: sample.radius + model.colliders[collider].radius })))
  const inContact = pairs.map(() => false)
  const intervals: [number, number][][] = pairs.map(() => [])
  const answered: boolean[][] = pairs.map(() => [])
  const pairPushed = pairs.map(() => false)
  const centre = model.colliders.map(() => new Float64Array(3))
  const centreVelocity = model.colliders.map(() => new Float64Array(3))
  const centreBefore = model.colliders.map(() => new Float64Array(3))
  const xBefore = new Float64Array(n * 3)

  const placeColliders = (t: number): void => {
    inputs.colliders.forEach((line, c) => evaluate(line, t, centre[c], centreVelocity[c]))
  }

  // Constraint rows: one per bone, plus one per touching contact during a velocity projection.
  interface Row { a: number, b: number, d: [number, number, number] }
  const boneRows = (positions: Float64Array): Row[] => model.segments.map(({ from, to }) => ({
    a: from,
    b: to,
    d: [positions[to * 3] - positions[from * 3], positions[to * 3 + 1] - positions[from * 3 + 1], positions[to * 3 + 2] - positions[from * 3 + 2]],
  }))
  // A row's gradient is +d on `b` and -d on `a`; a = -1 for a contact row on one particle.
  const solveRows = (rows: Row[], rhs: number[]): number[] => {
    const size = rows.length
    const K = Array.from({ length: size }, () => new Float64Array(size))
    for (let r = 0; r < size; r++) {
      for (let q = 0; q < size; q++) {
        let sum = 0
        const R = rows[r]
        const Q = rows[q]
        const dot = R.d[0] * Q.d[0] + R.d[1] * Q.d[1] + R.d[2] * Q.d[2]
        if (R.b === Q.b)
          sum += w[R.b] * dot
        if (R.a >= 0 && R.a === Q.a)
          sum += w[R.a] * dot
        if (Q.a >= 0 && R.b === Q.a)
          sum -= w[R.b] * dot
        if (R.a >= 0 && R.a === Q.b)
          sum -= w[R.a] * dot
        K[r][q] = sum
      }
    }
    return solveDense(K, rhs)
  }
  const applyRows = (rows: Row[], lambda: number[], target: Float64Array): void => {
    rows.forEach((row, r) => {
      for (let axis = 0; axis < 3; axis++) {
        target[row.b * 3 + axis] += w[row.b] * row.d[axis] * lambda[r]
        if (row.a >= 0)
          target[row.a * 3 + axis] -= w[row.a] * row.d[axis] * lambda[r]
      }
    })
  }
  const rowVelocity = (row: Row, velocity: Float64Array): number => {
    let sum = 0
    for (let axis = 0; axis < 3; axis++)
      sum += row.d[axis] * (velocity[row.b * 3 + axis] - (row.a >= 0 ? velocity[row.a * 3 + axis] : 0))
    return sum
  }

  // Accelerations with the bones' multipliers: d . (acc_b - acc_a) + |v_b - v_a|^2 = 0 per bone.
  const accelerate = (positions: Float64Array, velocity: Float64Array, out: Float64Array): void => {
    for (let i = 0; i < n; i++) {
      if (w[i] === 0) {
        out[i * 3] = 0
        out[i * 3 + 1] = 0
        out[i * 3 + 2] = 0
        continue
      }
      out[i * 3] = gx - rate[i] * (velocity[i * 3] - baseVelocity[i * 3])
      out[i * 3 + 1] = gy - rate[i] * (velocity[i * 3 + 1] - baseVelocity[i * 3 + 1])
      out[i * 3 + 2] = gz - rate[i] * (velocity[i * 3 + 2] - baseVelocity[i * 3 + 2])
    }
    const rows = boneRows(positions)
    const rhs = rows.map((row) => {
      let relative = 0
      for (let axis = 0; axis < 3; axis++) {
        const dv = velocity[row.b * 3 + axis] - velocity[row.a * 3 + axis]
        relative += dv * dv
      }
      return -relative - rowVelocity(row, out)
    })
    applyRows(rows, solveRows(rows, rhs), out)
  }

  const touching = (): { row: Row, pair: number }[] => pairs.flatMap((pair, k) => {
    const p = pair.particle * 3
    const c = centre[pair.collider]
    const d: [number, number, number] = [x[p] - c[0], x[p + 1] - c[1], x[p + 2] - c[2]]
    const distance = Math.hypot(...d)
    if (distance > pair.reach * (1 + TOUCH_TOLERANCE) || distance === 0)
      return []
    return [{ row: { a: -1, b: pair.particle, d: [d[0] / distance, d[1] / distance, d[2] / distance] }, pair: k }]
  })

  const projectPositions = (): void => {
    for (let iteration = 0; iteration < PROJECTION_ITERATIONS; iteration++) {
      let error = 0
      const rows = boneRows(x)
      const C = rows.map((row, s) => {
        const value = 0.5 * (row.d[0] ** 2 + row.d[1] ** 2 + row.d[2] ** 2 - lengths[s] ** 2)
        error = Math.max(error, Math.abs(value) / (lengths[s] * lengths[s]))
        return -value
      })
      let pushed = false
      if (error > PROJECTION_TOLERANCE)
        applyRows(rows, solveRows(rows, C), x)
      for (const [k, pair] of pairs.entries()) {
        const p = pair.particle * 3
        if (w[pair.particle] === 0)
          continue
        const c = centre[pair.collider]
        const dx = x[p] - c[0]
        const dy = x[p + 1] - c[1]
        const dz = x[p + 2] - c[2]
        const distance = Math.hypot(dx, dy, dz)
        if (distance < pair.reach * (1 - TOUCH_TOLERANCE) && distance > 0) {
          const scale = pair.reach / distance
          x[p] = c[0] + dx * scale
          x[p + 1] = c[1] + dy * scale
          x[p + 2] = c[2] + dz * scale
          pushed = true
          pairPushed[k] = true
        }
      }
      if (!pushed && error <= PROJECTION_TOLERANCE)
        return
    }
  }

  const projectVelocities = (): void => {
    const bones = boneRows(x)
    let contacts = touching().filter(({ row, pair }) => rowVelocity(row, v) - dotCollider(row, centreVelocity[pairs[pair].collider]) < 0)
    for (let attempt = 0; attempt <= pairs.length; attempt++) {
      const rows = [...bones, ...contacts.map(contact => contact.row)]
      const rhs = rows.map((row, r) => {
        const target = r < m ? 0 : dotCollider(row, centreVelocity[pairs[contacts[r - m].pair].collider])
        // A bone row's target holds the anchored end's velocity fixed: it is part of `rowVelocity` already.
        return target - rowVelocity(row, v)
      })
      const lambda = solveRows(rows, rhs)
      // A contact may only push. Drop one that pulls and solve again.
      const pulling = contacts.filter((_contact, k) => lambda[m + k] < 0)
      if (pulling.length === 0) {
        applyRows(rows, lambda, v)
        contacts.forEach((contact, k) => {
          if (lambda[m + k] > 0)
            pairPushed[contact.pair] = true
        })
        return
      }
      contacts = contacts.filter((_contact, k) => lambda[m + k] >= 0)
    }
  }

  const times: number[] = []
  const positions: Float64Array[] = []
  const record = (step: number): void => {
    times.push(step * dt)
    positions.push(Float64Array.from(x))
  }

  const k1x = new Float64Array(n * 3)
  const k1v = new Float64Array(n * 3)
  const k2x = new Float64Array(n * 3)
  const k2v = new Float64Array(n * 3)
  const k3x = new Float64Array(n * 3)
  const k3v = new Float64Array(n * 3)
  const k4x = new Float64Array(n * 3)
  const k4v = new Float64Array(n * 3)
  const tx = new Float64Array(n * 3)
  const tv = new Float64Array(n * 3)

  placeColliders(0)
  projectPositions()
  projectVelocities()
  record(0)
  let worstConstraintError = 0

  for (let step = 0; step < steps; step++) {
    const t = step * dt
    // The skeleton's and colliders' velocities on the piece this step lies on; a knot's jump enters here as an impulse.
    evaluateBase(inputs.base, t, base, baseVelocity)
    placeColliders(t)
    for (let i = 0; i < n; i++) {
      if (w[i] === 0) {
        for (let axis = 0; axis < 3; axis++)
          v[i * 3 + axis] = baseVelocity[i * 3 + axis]
      }
    }
    projectVelocities()
    xBefore.set(x)
    centre.forEach((c, k) => centreBefore[k].set(c))

    // RK4 on (x, v). The anchors move with the skeleton at constant velocity within the step.
    k1x.set(v)
    accelerate(x, v, k1v)
    for (let i = 0; i < x.length; i++) {
      tx[i] = x[i] + 0.5 * dt * k1x[i]
      tv[i] = v[i] + 0.5 * dt * k1v[i]
    }
    k2x.set(tv)
    accelerate(tx, tv, k2v)
    for (let i = 0; i < x.length; i++) {
      tx[i] = x[i] + 0.5 * dt * k2x[i]
      tv[i] = v[i] + 0.5 * dt * k2v[i]
    }
    k3x.set(tv)
    accelerate(tx, tv, k3v)
    for (let i = 0; i < x.length; i++) {
      tx[i] = x[i] + dt * k3x[i]
      tv[i] = v[i] + dt * k3v[i]
    }
    k4x.set(tv)
    accelerate(tx, tv, k4v)
    for (let i = 0; i < x.length; i++) {
      x[i] += dt / 6 * (k1x[i] + 2 * k2x[i] + 2 * k3x[i] + k4x[i])
      v[i] += dt / 6 * (k1v[i] + 2 * k2v[i] + 2 * k3v[i] + k4v[i])
    }

    const end = t + dt
    evaluateBase(inputs.base, end, base)
    for (let i = 0; i < n; i++) {
      if (w[i] === 0) {
        for (let axis = 0; axis < 3; axis++)
          x[i * 3 + axis] = base[i * 3 + axis]
      }
    }
    placeColliders(end)

    // Exhaustive eligible contact: the closest approach of each pair along the step's straight path, before any push.
    pairs.forEach((pair, k) => {
      const p = pair.particle * 3
      const a = centreBefore[pair.collider]
      const b = centre[pair.collider]
      const r0: [number, number, number] = [xBefore[p] - a[0], xBefore[p + 1] - a[1], xBefore[p + 2] - a[2]]
      const r1: [number, number, number] = [x[p] - b[0], x[p + 1] - b[1], x[p + 2] - b[2]]
      const hit = closestApproach(r0, r1) <= pair.reach * (1 + TOUCH_TOLERANCE)
      if (hit && !inContact[k]) {
        intervals[k].push([t, end])
        answered[k].push(false)
      }
      else if (hit) {
        intervals[k][intervals[k].length - 1][1] = end
      }
      inContact[k] = hit
    })

    pairPushed.fill(false)
    projectPositions()
    projectVelocities()
    pairPushed.forEach((was, k) => {
      if (was && inContact[k])
        answered[k][answered[k].length - 1] = true
    })
    const rows = boneRows(x)
    rows.forEach((row, s) => {
      worstConstraintError = Math.max(worstConstraintError, Math.abs(Math.hypot(...row.d) - lengths[s]) / lengths[s])
    })
    if ((step + 1) % options.recordEvery === 0)
      record(step + 1)
  }

  return {
    times,
    positions,
    contacts: pairs.map((pair, k) => ({ sample: pair.s, collider: pair.collider, intervals: intervals[k], unanswered: intervals[k].filter((_interval, i) => !answered[k][i]) })),
    worstConstraintError,
  }
}

function dotCollider(row: { d: readonly number[] }, velocity: Float64Array): number {
  return row.d[0] * velocity[0] + row.d[1] * velocity[1] + row.d[2] * velocity[2]
}

/** The smallest |r0 + u (r1 - r0)| over u in [0, 1]. */
export function closestApproach(r0: readonly number[], r1: readonly number[]): number {
  const dx = r1[0] - r0[0]
  const dy = r1[1] - r0[1]
  const dz = r1[2] - r0[2]
  const dd = dx * dx + dy * dy + dz * dz
  const u = dd > 0 ? Math.min(Math.max(-(r0[0] * dx + r0[1] * dy + r0[2] * dz) / dd, 0), 1) : 0
  return Math.hypot(r0[0] + dx * u, r0[1] + dy * u, r0[2] + dz * u)
}

/** Gaussian elimination with partial pivoting. A singular system answers zeros for its free unknowns. */
function solveDense(K: Float64Array[], rhs: number[]): number[] {
  const size = rhs.length
  const A = K.map((row, r) => [...row, rhs[r]])
  for (let col = 0; col < size; col++) {
    let pivot = col
    for (let r = col + 1; r < size; r++) {
      if (Math.abs(A[r][col]) > Math.abs(A[pivot][col]))
        pivot = r
    }
    const swap = A[col]
    A[col] = A[pivot]
    A[pivot] = swap
    if (Math.abs(A[col][col]) < 1e-300)
      continue
    for (let r = col + 1; r < size; r++) {
      const f = A[r][col] / A[col][col]
      for (let k = col; k <= size; k++)
        A[r][k] -= f * A[col][k]
    }
  }
  const out = Array.from<number>({ length: size }).fill(0)
  for (let r = size - 1; r >= 0; r--) {
    if (Math.abs(A[r][r]) < 1e-300)
      continue
    let sum = A[r][size]
    for (let k = r + 1; k < size; k++)
      sum -= A[r][k] * out[k]
    out[r] = sum / A[r][r]
  }
  return out
}
