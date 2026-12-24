import { SecondarySolver } from '@proj-airi/motion-driver-humanoid/secondary-solver'
import { describe, expect, it } from 'vitest'

import { buildRig, RIGS } from './secondary-stress/rigs'
import { assertSolverInternals, SOLVER_METHODS } from './solver-internals'

const { rig } = buildRig(RIGS.find(spec => spec.id === 'ponytail')!)

describe('assertSolverInternals', () => {
  it('passes on a shipped solver', () => {
    expect(() => assertSolverInternals(new SecondarySolver(rig), 'the test')).not.toThrow()
  })

  it('names a hidden field and the consumer', () => {
    const solver = new SecondarySolver(rig)
    Object.defineProperty(solver, 'nowA', { value: undefined })
    expect(() => assertSolverInternals(solver, 'the test')).toThrow('the secondary solver no longer has nowA; update the test')
  })

  it('names a method the class no longer has', () => {
    class Renamed extends SecondarySolver {}
    Object.defineProperty(Renamed.prototype, 'findCandidates', { value: undefined })
    Object.defineProperty(Renamed.prototype, 'placeCarried', { value: undefined })
    expect(() => assertSolverInternals(new Renamed(rig), 'the gap trace')).toThrow('the secondary solver no longer has findCandidates, placeCarried; update the gap trace')
  })

  it('lists only methods of the shipped solver', () => {
    for (const method of SOLVER_METHODS)
      expect(typeof Reflect.get(SecondarySolver.prototype, method)).toBe('function')
  })
})
