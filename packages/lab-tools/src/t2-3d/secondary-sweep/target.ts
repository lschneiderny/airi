import type { SweepSubstep } from './sweep-tracer'

import { CHECK_STEPS } from './census'
import { sampledMinimum, SWEEP_TOLERANCE, sweptMinimum, SweptPair, sweptPairDistance } from './swept'

/** One thing a crossing's trace follows: a sample against one candidate collider entry, or a pair of samples. */
export type TargetItem
  = | { readonly kind: 'collider', readonly sample: number, readonly entry: number, readonly collider: number }
    | { readonly kind: 'pair', readonly sample: number, readonly other: number, readonly keep: number }

/**
 * One item in one substep. Clearances: `start` where the previous substep left it, `integrated` where collisions (for a
 * pair, contacts) test it, `final` after the last length pass. `swept` is the smallest clearance on the straight
 * relative path from `start` to `integrated`, exact below 0; `closest` the same path read at even steps, to show how
 * near a clear path came. `tested` says whether the update's broad phase kept the item.
 */
export interface ItemReading {
  readonly tested: boolean
  readonly mobile: boolean
  readonly start: number
  readonly integrated: number
  readonly final: number
  readonly swept: number
  readonly closest: number
}

export interface TargetReading {
  readonly update: number
  readonly substep: number
  readonly items: readonly ItemReading[]
}

const pair = new SweptPair()

/** Reads every item of a crossing at one substep. */
export function readTarget(substep: SweepSubstep, items: readonly TargetItem[]): TargetReading {
  const { places, active, mobile } = substep
  const { pairs, count } = substep.view.contacts
  const at = (array: Float64Array, s: number) => array.subarray(s * 3, s * 3 + 3)
  const listed = new Set<number>()
  const samples = substep.view.rig.samples.count
  for (let k = 0; k < count; k++)
    listed.add(pairs[k * 2] * samples + pairs[k * 2 + 1])
  return {
    update: substep.update,
    substep: substep.index,
    items: items.map((item): ItemReading => {
      if (item.kind === 'pair') {
        const { sample: i, other: j, keep } = item
        const apart = (array: Float64Array) => Math.hypot(array[i * 3] - array[j * 3], array[i * 3 + 1] - array[j * 3 + 1], array[i * 3 + 2] - array[j * 3 + 2]) - keep
        const swept = sweptPairDistance(at(places.start, i), at(places.collided, i), at(places.start, j), at(places.collided, j)).distance - keep
        return { tested: listed.has(i * samples + j), mobile: mobile[i] === 1 || mobile[j] === 1, start: apart(places.start), integrated: apart(places.collided), final: apart(places.final), swept, closest: swept }
      }
      pair.load(substep, item.sample, item.entry, places.start, places.integrated, true)
      const start = pair.clearance(0)
      const integrated = pair.clearance(1)
      const swept = sweptMinimum(pair.clearanceAt, pair.lipschitz(), start, integrated).minimum
      const closest = sampledMinimum(pair.clearanceAt, CHECK_STEPS)
      pair.load(substep, item.sample, item.entry, places.final, places.final, false)
      return { tested: active[item.entry] === 1, mobile: mobile[item.sample] === 1, start, integrated, final: pair.clearance(1), swept, closest }
    }),
  }
}

/**
 * How the solver met a crossing in a window of substeps.
 *
 * - `missed-candidate`: an item the broad phase dropped touched, or its path did.
 * - `missed-impact`: a tested item, clear where the previous substep left it and where the solver tests it, met on the
 *   relative path between: the solver missed the time of contact.
 * - `caught`: a tested item was in contact where the solver tests it, so the solver pushed; no impact was missed.
 * - `clear`: no item touched on the paths the samples and bodies actually took, so nothing was there to miss.
 * - `immobile`: every item that touched belongs to samples a push cannot move.
 */
export type SweepVerdict = 'missed-candidate' | 'missed-impact' | 'caught' | 'clear' | 'immobile'

export interface SweepSummary {
  readonly verdict: SweepVerdict
  readonly reason: string
  readonly substeps: number
  /** Substeps with a tested item in contact where the solver tests it. */
  readonly caughtSubsteps: number
  /** The smallest clearance any item reached on its swept path, and at its tested instants. */
  readonly minimumSwept: number | null
  readonly minimumTested: number | null
  /** The smallest clearance after the last length pass. */
  readonly minimumFinal: number | null
}

export function judgeSweep(readings: readonly TargetReading[], items: readonly TargetItem[]): SweepSummary {
  const all = readings.flatMap(reading => reading.items)
  const least = (values: number[]) => values.length ? Math.min(...values) : null
  const facts = {
    substeps: readings.length,
    caughtSubsteps: readings.filter(reading => reading.items.some(item => item.tested && item.mobile && item.integrated < -SWEEP_TOLERANCE)).length,
    minimumSwept: least(all.map(item => item.swept)),
    minimumTested: least(all.map(item => item.integrated)),
    minimumFinal: least(all.map(item => item.final)),
  }
  const touched = (item: ItemReading) => item.integrated < -SWEEP_TOLERANCE || item.swept < -SWEEP_TOLERANCE
  if (!items.length)
    return { verdict: 'clear', reason: 'the crossing has no item to follow', ...facts }
  if (all.some(item => item.mobile && !item.tested && touched(item)))
    return { verdict: 'missed-candidate', reason: 'an item the broad phase dropped touched in the window', ...facts }
  if (all.some(item => item.mobile && item.tested && item.start >= -SWEEP_TOLERANCE && item.integrated >= -SWEEP_TOLERANCE && item.swept < -SWEEP_TOLERANCE))
    return { verdict: 'missed-impact', reason: 'a tested item clear at both instants met on the path between them', ...facts }
  if (facts.caughtSubsteps > 0)
    return { verdict: 'caught', reason: 'a tested item was in contact where the solver tests it, so the solver pushed', ...facts }
  if (all.some(touched))
    return { verdict: 'immobile', reason: 'only samples a push cannot move touched', ...facts }
  return { verdict: 'clear', reason: 'no item touched on the paths the samples and bodies took', ...facts }
}
