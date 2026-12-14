import type { PhysicsModel, PrescribedInputs } from './model'

import { SecondarySolver } from '@proj-airi/motion-driver-humanoid/secondary-solver'

import { evaluate, evaluateBase, solverRig } from './model'

export interface SolverRun {
  /** Update times, seconds; the first is the reset. */
  times: number[]
  /** Per update, every particle's position after it. */
  positions: Float64Array[]
  /** Per update, every collider centre the solver was given. */
  colliders: Float64Array[]
  /** Substeps each update ran; 0 for the reset. */
  substeps: number[]
}

/**
 * Drives the public `SecondarySolver` through the prescribed inputs at `hz` updates per second, writing the frame
 * inputs as the scene does: base positions and collider poses for each update's time, then `step` with the elapsed
 * seconds. The first update resets.
 */
export function runSolver(model: PhysicsModel, inputs: PrescribedInputs, hz: number, duration: number): SolverRun {
  const solver = new SecondarySolver(solverRig(model), { gravity: model.gravity })
  const centre = new Float64Array(3)
  const updates = Math.round(duration * hz)
  const run: SolverRun = { times: [], positions: [], colliders: [], substeps: [] }
  for (let update = 0; update <= updates; update++) {
    const t = update / hz
    evaluateBase(inputs.base, t, solver.basePosition)
    model.samples.forEach((sample, k) => {
      for (let axis = 0; axis < 3; axis++)
        solver.sampleBase[k * 3 + axis] = solver.basePosition[sample.particle * 3 + axis]
    })
    const given = new Float64Array(model.colliders.length * 3)
    inputs.colliders.forEach((line, c) => {
      evaluate(line, t, centre)
      for (let axis = 0; axis < 3; axis++) {
        solver.colliderA[c * 3 + axis] = centre[axis]
        solver.colliderB[c * 3 + axis] = centre[axis]
        given[c * 3 + axis] = centre[axis]
      }
    })
    let substeps = 0
    if (update === 0)
      solver.reset()
    else
      substeps = solver.step(1 / hz)
    run.times.push(t)
    run.positions.push(Float64Array.from(solver.position))
    run.colliders.push(given)
    run.substeps.push(substeps)
  }
  return run
}

/** A state within this share of the summed radii past contact counts as touching. */
const TOUCH_TOLERANCE = 1e-6

export interface SweepEvent {
  /** The state interval, seconds, between two recorded states. */
  from: number
  to: number
  /** When the straight path between the two states enters and leaves the summed radii, seconds. */
  enter: number
  exit: number
  /** The closest the centres come between the states, and how far that is inside the summed radii. */
  closest: number
  depth: number
}

export interface SweepReading {
  /** Recorded states in which the sample overlaps or touches the collider: the contacts a discrete test can see. */
  overlappingStates: number
  /** Intervals whose two end states are both clear but whose straight path between them passes inside the collider. */
  betweenStepMisses: SweepEvent[]
}

/**
 * Finds contact a discrete test cannot see: for each pair of consecutive states, the sample's and the collider's
 * centres move in straight lines between them, and the pair is a between-step miss when both end states are clear and
 * the relative path passes within `reach`, the summed radii. It reads known geometry only and judges nothing.
 */
export function detectBetweenStepMisses(times: readonly number[], sample: readonly Float64Array[], collider: readonly Float64Array[], reach: number): SweepReading {
  // A solver that has just pushed a sample out leaves it on the surface: that state touches, it is not clear.
  const touches = (r: readonly number[]): boolean => Math.hypot(r[0], r[1], r[2]) <= reach * (1 + TOUCH_TOLERANCE)
  let overlappingStates = 0
  const betweenStepMisses: SweepEvent[] = []
  const relative = (k: number): [number, number, number] => [sample[k][0] - collider[k][0], sample[k][1] - collider[k][1], sample[k][2] - collider[k][2]]
  for (let k = 0; k < times.length; k++) {
    if (touches(relative(k)))
      overlappingStates++
  }
  for (let k = 0; k + 1 < times.length; k++) {
    const r0 = relative(k)
    const r1 = relative(k + 1)
    if (touches(r0) || touches(r1))
      continue
    const d = [r1[0] - r0[0], r1[1] - r0[1], r1[2] - r0[2]]
    const a = d[0] * d[0] + d[1] * d[1] + d[2] * d[2]
    if (a === 0)
      continue
    const b = 2 * (r0[0] * d[0] + r0[1] * d[1] + r0[2] * d[2])
    const c = r0[0] * r0[0] + r0[1] * r0[1] + r0[2] * r0[2] - reach * reach
    const discriminant = b * b - 4 * a * c
    if (discriminant <= 0)
      continue
    const root = Math.sqrt(discriminant)
    const u0 = (-b - root) / (2 * a)
    const u1 = (-b + root) / (2 * a)
    // Both ends clear: the path dips inside only when both roots fall within the interval.
    if (u0 <= 0 || u1 >= 1)
      continue
    const u = -b / (2 * a)
    const closest = Math.hypot(r0[0] + d[0] * u, r0[1] + d[1] * u, r0[2] + d[2] * u)
    const span = times[k + 1] - times[k]
    betweenStepMisses.push({ from: times[k], to: times[k + 1], enter: times[k] + u0 * span, exit: times[k] + u1 * span, closest, depth: reach - closest })
  }
  return { overlappingStates, betweenStepMisses }
}

/** One particle's positions out of a run's per-update states. */
export function particleTrack(positions: readonly Float64Array[], particle: number): Float64Array[] {
  return positions.map(state => state.subarray(particle * 3, particle * 3 + 3))
}
