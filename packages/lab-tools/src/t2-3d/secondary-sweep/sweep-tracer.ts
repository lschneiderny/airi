import type { SecondarySolver } from '@proj-airi/motion-driver-humanoid/secondary-solver'

import { SolverView, TRACED_METHODS } from '../secondary-gap/solver-view'

/**
 * Every sample's place at the stages of one substep that a sweep reads, three numbers per sample, in the solver frame:
 * `start` where the previous substep left it (after its last length pass), `integrated` where integration and the joint,
 * link, bend and tether passes put it as collisions begin, `collided` after collisions, `final` after the last length
 * pass.
 */
export interface SubstepPlaces {
  readonly start: Float64Array
  readonly integrated: Float64Array
  readonly collided: Float64Array
  readonly final: Float64Array
}

/** One substep as the sweep tracer hands it to its listeners, valid only during the call. */
export interface SweepSubstep {
  /** The solver update it belongs to, counted from 0: frame `update` of the run. */
  readonly update: number
  /** Its place in the update, from 0. */
  readonly index: number
  readonly at: number
  readonly view: SolverView
  readonly places: SubstepPlaces
  /** Per candidate entry, 1 when the update's broad phase kept it. */
  readonly active: Uint8Array
  /** Per sample, 1 when a push can move it; `solveCollisions` skips the rest. */
  readonly mobile: Uint8Array
}

export type SweepListener = (substep: SweepSubstep) => void

/**
 * Reads one solver instance at every substep for continuous contact checks: each sample's place at the substep's stages,
 * the colliders where they stood at the previous substep and stand now, the update's broad phase and its contact pairs.
 * It wraps the instance's private methods, reads between them and changes nothing they compute. A substep is handed on
 * only when the previous one is known, so the first after a reset is skipped.
 */
export class SweepTracer {
  readonly view: SolverView
  /** Updates the solver ran. */
  updates = 0
  /** Substeps handed to the listeners. */
  substeps = 0
  private readonly listeners: SweepListener[] = []
  private places: SubstepPlaces
  private readonly active: Uint8Array
  private readonly mobile: Uint8Array
  private index = 0
  private known = false

  constructor(solver: SecondarySolver) {
    this.view = new SolverView(solver)
    const { samples } = this.view.rig
    const places = () => new Float64Array(samples.count * 3)
    this.places = { start: places(), integrated: places(), collided: places(), final: places() }
    this.active = new Uint8Array(samples.candidates.length)
    this.mobile = Uint8Array.from({ length: samples.count }, (_, s) => this.view.mobile(s) ? 1 : 0)
    const proto = Object.getPrototypeOf(solver) as Record<string, (...args: unknown[]) => unknown>
    const wrap = (method: typeof TRACED_METHODS[number] | 'reset', before: (args: unknown[]) => void, after: (args: unknown[]) => void) => {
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
    wrap('reset', () => {}, () => {
      this.known = false
    })
    wrap('step', () => {
      this.index = 0
    }, () => {
      this.updates++
    })
    wrap('substep', () => {}, () => {
      this.index++
    })
    wrap('solveCollisions', () => {
      if (this.index === 0)
        this.markActive()
      this.view.samplesInto(this.places.integrated)
    }, () => this.view.samplesInto(this.places.collided))
    wrap('solveSegments', () => {}, (args) => {
      if (args[0] !== 'lengths')
        return
      this.view.samplesInto(this.places.final)
      if (this.known) {
        const substep: SweepSubstep = { update: this.updates, index: this.index, at: this.view.at, view: this.view, places: this.places, active: this.active, mobile: this.mobile }
        for (const listener of this.listeners)
          listener(substep)
        this.substeps++
      }
      // This substep's end is the next one's start.
      const { start, final } = this.places
      this.places = { ...this.places, start: final, final: start }
      this.known = true
    })
  }

  listen(listener: SweepListener): void {
    this.listeners.push(listener)
  }

  /** Removes every wrapper from the instance. */
  detach(): void {
    for (const method of [...TRACED_METHODS, 'reset'])
      Reflect.deleteProperty(this.view.solver, method)
  }

  private markActive(): void {
    this.active.fill(0)
    const { samples } = this.view.rig
    for (let s = 0; s < samples.count; s++) {
      const end = samples.candidateStart[s] + samples.candidateCount[s]
      for (let k = samples.candidateStart[s]; k < end; k++) {
        if (this.view.active(s, k))
          this.active[k] = 1
      }
    }
  }
}
