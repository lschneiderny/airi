import type { SecondarySolver } from '@proj-airi/motion-driver-humanoid/secondary-solver'

/** Fields and helpers of `SecondarySolver` that the lab reads although the solver keeps them private. */
export interface SolverInternals {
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

/**
 * Every solver method a lab tool wraps by name, `step` first. Each is a method of the shipped `SecondarySolver` that the
 * solver calls through `this`, so a wrapper set on one instance shadows it there and nowhere else.
 */
export const SOLVER_METHODS = ['step', 'findCandidates', 'findContacts', 'keepContactSides', 'substep', 'interpolateColliders', 'solveSegments', 'solveLinks', 'solveBends', 'solveTethers', 'solveCollisions', 'solveContacts'] as const
export type SolverMethod = typeof SOLVER_METHODS[number]

/** The fields of `SolverInternals` by the type the assertion requires of them; `gravity` is checked as an array. */
const FLOAT_FIELDS = ['position', 'nowA', 'nowB', 'nowAxes', 'wasA', 'wasB', 'wasAxes', 'carried', 'contactDistance'] as const satisfies readonly (keyof SolverInternals)[]
const INT_FIELDS = ['activeStart', 'activeCount', 'active', 'contactPairs'] as const satisfies readonly (keyof SolverInternals)[]
const NUMBER_FIELDS = ['at', 'contactCount'] as const satisfies readonly (keyof SolverInternals)[]

// NOTICE:
// Reads private solver state and wraps private methods by name: the shipped solver has no diagnostics hook.
// Root cause: the solver exposes no per-substep view, stage timings or work counts.
// Source: motion-driver-humanoid secondary-solver/solver.ts; `assertSolverInternals` fails on a rename.
// Removal condition: the solver gains a zero-cost public diagnostics view.
export function solverInternals(solver: SecondarySolver): SolverInternals {
  return solver as unknown as SolverInternals
}

/**
 * Throws unless every method in `SOLVER_METHODS`, `placeCarried` and every field of `SolverInternals` exists on the
 * solver, so a rename fails here and not silently. `consumer` names what to update in the message.
 */
export function assertSolverInternals(solver: SecondarySolver, consumer: string): void {
  const proto = Object.getPrototypeOf(solver) as Record<string, unknown>
  const missing: string[] = [...SOLVER_METHODS, 'placeCarried'].filter(name => typeof proto[name] !== 'function')
  missing.push(...FLOAT_FIELDS.filter(field => !(Reflect.get(solver, field) instanceof Float64Array)))
  missing.push(...INT_FIELDS.filter(field => !(Reflect.get(solver, field) instanceof Int32Array)))
  missing.push(...NUMBER_FIELDS.filter(field => typeof Reflect.get(solver, field) !== 'number'))
  if (!Array.isArray(Reflect.get(solver, 'gravity')))
    missing.push('gravity')
  if (missing.length)
    throw new Error(`the secondary solver no longer has ${missing.join(', ')}; update ${consumer}`)
}
