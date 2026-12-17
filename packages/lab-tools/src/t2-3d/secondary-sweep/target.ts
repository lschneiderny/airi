import type { SweepSubstep } from './sweep-tracer'

import { CHECK_STEPS, droppedTouch } from './census'
import { sampledMinimum, SWEEP_TOLERANCE, sweptMinimum, SweptPair, sweptPairDistance } from './swept'

/** One thing a crossing's trace follows: a sample against one candidate collider entry, or a pair of samples. */
export type TargetItem
  = | { readonly kind: 'collider', readonly sample: number, readonly entry: number, readonly collider: number }
    | { readonly kind: 'pair', readonly sample: number, readonly other: number, readonly keep: number }

/**
 * One item in one substep. Clearances: `start` where the previous substep left it, `integrated` where the solver tested
 * it (collisions for a body, after the pushes before it; contacts for a pair), or for an item the solver did not test
 * where that pass began, and `final` after the last length pass. `swept` is the smallest clearance on the straight
 * relative path from `start` to `integrated`; for a dropped body whose path there stays clear, it is the first touch on
 * its path after collisions instead, when there is one. It is exact below 0 unless a search was `exhausted`, when an
 * unseen dip is no deeper than `floor`; above 0 it only says the path stayed clear. `closest` reads the path to
 * `integrated` at even steps, to show how near a clear path came. `tested` says whether the update's broad phase kept
 * the item.
 */
export interface ItemReading {
  readonly tested: boolean
  readonly mobile: boolean
  readonly start: number
  readonly integrated: number
  readonly final: number
  readonly swept: number
  readonly closest: number
  readonly exhausted: boolean
  readonly floor: number
}

export interface TargetReading {
  readonly update: number
  readonly substep: number
  readonly items: readonly ItemReading[]
}

const pair = new SweptPair()

/** Reads every item of a crossing at one substep. */
export function readTarget(substep: SweepSubstep, items: readonly TargetItem[]): TargetReading {
  const { places, active, mobile, tested: testedAt, read, pairTested } = substep
  const { pairs, count } = substep.view.contacts
  const at = (array: Float64Array, s: number) => array.subarray(s * 3, s * 3 + 3)
  const listed = new Map<number, number>()
  const samples = substep.view.rig.samples.count
  for (let k = 0; k < count; k++)
    listed.set(pairs[k * 2] * samples + pairs[k * 2 + 1], k)
  return {
    update: substep.update,
    substep: substep.index,
    items: items.map((item): ItemReading => {
      if (item.kind === 'pair') {
        const { sample: i, other: j, keep } = item
        const k = listed.get(i * samples + j)
        const testedI = k === undefined ? at(places.collided, i) : pairTested.subarray(k * 6, k * 6 + 3)
        const testedJ = k === undefined ? at(places.collided, j) : pairTested.subarray(k * 6 + 3, k * 6 + 6)
        const apart = (one: ArrayLike<number>, other: ArrayLike<number>) => Math.hypot(one[0] - other[0], one[1] - other[1], one[2] - other[2]) - keep
        const swept = sweptPairDistance(at(places.start, i), testedI, at(places.start, j), testedJ).distance - keep
        return { tested: k !== undefined, mobile: mobile[i] === 1 || mobile[j] === 1, start: apart(at(places.start, i), at(places.start, j)), integrated: apart(testedI, testedJ), final: apart(at(places.final, i), at(places.final, j)), swept, closest: swept, exhausted: false, floor: swept }
      }
      const tested = active[item.entry] === 1
      const atTest = tested && read[item.entry] === 1
      pair.load(substep, item.sample, item.entry, places.start, atTest ? testedAt : places.integrated, true, atTest ? item.entry * 3 : item.sample * 3)
      const start = pair.clearance(0)
      const integrated = pair.clearance(1)
      const found = sweptMinimum(pair.clearanceAt, pair.lipschitz(), start, integrated)
      const closest = sampledMinimum(pair.clearanceAt, CHECK_STEPS)
      let { minimum: swept, exhausted, floor } = found
      if (!tested) {
        // A dropped item may touch after collisions too, as the census counts it.
        const touched = droppedTouch(pair, substep, item.sample, item.entry, { from: start, to: integrated, ...found }, (from, to) => {
          const late = sweptMinimum(pair.clearanceAt, pair.lipschitz(), from, to)
          exhausted ||= late.exhausted
          floor = Math.min(floor, late.floor)
          return late
        })
        swept = Math.min(swept, touched?.minimum ?? swept)
      }
      pair.load(substep, item.sample, item.entry, places.final, places.final, false)
      return { tested, mobile: mobile[item.sample] === 1, start, integrated, final: pair.clearance(1), swept, closest, exhausted, floor }
    }),
  }
}

/**
 * How the solver met a crossing in a window of substeps, the first that holds.
 *
 * - `no-data`: the window holds no substep or the crossing no item.
 * - `missed-candidate`: a mobile item the broad phase dropped touched, at an instant or on its path.
 * - `missed-impact`: a tested mobile item, clear where the previous substep left it and where the solver tested it, met
 *   on the relative path between: the solver missed the time of contact.
 * - `inconclusive`: no miss was found, but a search that ran out leaves room for an unseen dip.
 * - `caught`: a tested mobile item was in contact where the solver tested it, which is the solver's condition to push.
 * - `separated`: a tested mobile item in contact where the previous substep left it was clear where the solver tested
 *   it: the contact ended before the test.
 * - `entered-after-test`: a tested mobile item clear where the solver tested it ended inside after the length pass.
 * - `immobile`: every item that touched belongs to samples a push cannot move.
 * - `clear`: no item touched on the paths the samples and bodies actually took, so nothing was there to miss.
 */
export type SweepVerdict = 'no-data' | 'missed-candidate' | 'missed-impact' | 'inconclusive' | 'caught' | 'separated' | 'entered-after-test' | 'immobile' | 'clear'

export interface SweepSummary {
  readonly verdict: SweepVerdict
  readonly reason: string
  readonly substeps: number
  /** Substeps with a tested mobile item in contact where the solver tested it. */
  readonly caughtSubsteps: number
  /** The smallest clearance any item reached on its swept path, and at its tested instants. */
  readonly minimumSwept: number | null
  readonly minimumTested: number | null
  /** The smallest clearance after the last length pass. */
  readonly minimumFinal: number | null
  /** The deepest an unseen dip could be on a search that ran out, or null when every search finished. */
  readonly unresolvedFloor: number | null
}

export function judgeSweep(readings: readonly TargetReading[], items: readonly TargetItem[]): SweepSummary {
  const all = readings.flatMap(reading => reading.items)
  const least = (values: number[]) => values.length ? Math.min(...values) : null
  const inside = (value: number) => value < -SWEEP_TOLERANCE
  const facts = {
    substeps: readings.length,
    caughtSubsteps: readings.filter(reading => reading.items.some(item => item.tested && item.mobile && inside(item.integrated))).length,
    minimumSwept: least(all.map(item => item.swept)),
    minimumTested: least(all.map(item => item.integrated)),
    minimumFinal: least(all.map(item => item.final)),
    unresolvedFloor: least(all.filter(item => item.exhausted).map(item => item.floor)),
  }
  const touched = (item: ItemReading) => inside(item.start) || inside(item.integrated) || inside(item.final) || inside(item.swept)
  const clearEnds = (item: ItemReading) => !inside(item.start) && !inside(item.integrated)
  if (!items.length || !readings.length)
    return { verdict: 'no-data', reason: items.length ? 'the window holds no substep' : 'the crossing has no item to follow', ...facts }
  if (all.some(item => item.mobile && !item.tested && touched(item)))
    return { verdict: 'missed-candidate', reason: 'an item the broad phase dropped touched in the window', ...facts }
  if (all.some(item => item.mobile && item.tested && clearEnds(item) && inside(item.swept)))
    return { verdict: 'missed-impact', reason: 'a tested item clear at both instants met on the path between them', ...facts }
  if (all.some(item => item.mobile && clearEnds(item) && item.exhausted && inside(item.floor)))
    return { verdict: 'inconclusive', reason: 'a search ran out with room left for an unseen dip', ...facts }
  if (facts.caughtSubsteps > 0)
    return { verdict: 'caught', reason: 'a tested item was in contact where the solver tested it, its condition to push', ...facts }
  if (all.some(item => item.mobile && item.tested && inside(item.start) && !inside(item.integrated)))
    return { verdict: 'separated', reason: 'a tested item in contact at the substep start was clear where the solver tested it', ...facts }
  if (all.some(item => item.mobile && item.tested && inside(item.final)))
    return { verdict: 'entered-after-test', reason: 'a tested item clear where the solver tested it was inside after the length pass', ...facts }
  const touching = all.filter(touched)
  if (touching.length && touching.every(item => !item.mobile))
    return { verdict: 'immobile', reason: 'only samples a push cannot move touched', ...facts }
  if (touching.length)
    throw new Error('a touching item fits no sweep verdict')
  return { verdict: 'clear', reason: 'no item touched on the paths the samples and bodies took', ...facts }
}
