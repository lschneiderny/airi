import type { SecondarySolver } from '@proj-airi/motion-driver-humanoid/secondary-solver'

import { SolverView, TRACED_METHODS } from './solver-view'

/** Where in a substep a clearance is read. */
export const SUBSTEP_STAGES = ['integrated', 'collided', 'contacted', 'final'] as const
export type SubstepStage = typeof SUBSTEP_STAGES[number]

/** One sample's candidate entry the trace follows. */
export interface TracedEntry {
  readonly sample: number
  readonly entry: number
}

/**
 * One substep of an armed update: per traced entry, its clearance at each stage, whether the update's broad phase kept
 * the pair, and whether a push could move the sample. The solver tests a pair only when both hold.
 */
export interface TracedSubstep {
  readonly at: number
  /** Per traced entry, the clearance before collisions, after them, after contacts and after the last length pass. */
  readonly clearance: Record<SubstepStage, number[]>
  readonly active: boolean[]
  readonly mobile: boolean[]
}

/** One update of the solver. */
export interface TracedUpdate {
  readonly seconds: number
  readonly substeps: TracedSubstep[]
}

/**
 * Follows the clearance of chosen sample–collider entries through each substep of the updates it is armed for. It wraps
 * the methods of one solver instance only, reads its state between stages and changes nothing it computes.
 */
export class SolverGapTracer {
  readonly view: SolverView
  /** Updates the solver ran, armed or not. */
  updates = 0
  /** Set before an update to record it; the recorded update is then `last`. */
  armed = false
  last: TracedUpdate | null = null
  private current: TracedSubstep | null = null

  constructor(solver: SecondarySolver, private readonly entries: readonly TracedEntry[]) {
    this.view = new SolverView(solver)
    const proto = Object.getPrototypeOf(solver) as Record<string, (...args: unknown[]) => unknown>
    const read = (stage: SubstepStage) => {
      if (this.current)
        this.current.clearance[stage] = this.entries.map(({ sample, entry }) => this.view.clearance(sample, entry))
    }
    const wrap = (method: typeof TRACED_METHODS[number], before: (args: unknown[]) => void, after: (args: unknown[]) => void) => {
      const original = proto[method]
      Object.defineProperty(solver, method, {
        configurable: true,
        writable: true,
        value(this: SecondarySolver, ...args: unknown[]) {
          before(args)
          const result = original.apply(this, args)
          after(args)
          return result
        },
      })
    }
    wrap('step', (args) => {
      this.last = this.armed ? { seconds: Number(args[0]), substeps: [] } : null
    }, () => {
      this.updates++
    })
    wrap('substep', () => {}, () => {
      if (this.current)
        this.last?.substeps.push(this.current)
      this.current = null
    })
    wrap('solveCollisions', () => {
      if (!this.last)
        return
      // The substep's colliders and moves are in place; collisions come next.
      this.current = {
        at: this.view.at,
        clearance: { integrated: [], collided: [], contacted: [], final: [] },
        active: this.entries.map(({ sample, entry }) => this.view.active(sample, entry)),
        mobile: this.entries.map(({ sample }) => this.view.mobile(sample)),
      }
      read('integrated')
    }, () => read('collided'))
    wrap('solveContacts', () => {}, () => read('contacted'))
    wrap('solveSegments', () => {}, (args) => {
      if (args[0] === 'lengths')
        read('final')
    })
  }

  /** Removes every wrapper from the instance. */
  detach(): void {
    for (const method of TRACED_METHODS)
      Reflect.deleteProperty(this.view.solver, method)
  }
}
