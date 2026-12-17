import type { SecondaryRig } from '@proj-airi/motion-driver-humanoid/secondary-solver'

import type { SweepSubstep } from './sweep-tracer'

import { sampledMinimum, SWEEP_TOLERANCE, sweptMinimum, SweptPair, sweptPairDistance } from './swept'

/** Even steps per substep of the plain sampled sweep that checks the selective one. */
export const CHECK_STEPS = 64
/** Events of each kind a census keeps in full; the counts go on. */
const KEPT_EVENTS = 200

/**
 * What happened to one sample and one of its candidate colliders, or to one contact pair, in one substep.
 *
 * - `missed-impact`: the pair was tested, clear where the previous substep left the sample and clear where collisions
 *   test it, but their relative path between those instants dipped into contact: the solver missed the time of contact.
 * - `missed-candidate`: the update's broad phase dropped the pair while it touched or its path did.
 * - `missed-after-collisions`: clear after collisions and after the last length pass, with contact on the way between.
 */
export type SweepEventKind = 'missed-impact' | 'missed-candidate' | 'missed-after-collisions' | 'missed-pair-impact'

export interface SweepEvent {
  readonly kind: SweepEventKind
  readonly update: number
  readonly substep: number
  readonly sample: number
  /** The candidate entry, or for a contact pair the other sample. */
  readonly other: number
  readonly collider: number | null
  readonly startClearance: number
  readonly endClearance: number
  readonly minimum: number
  readonly share: number
  /** The clearance a contact needs: a sample's radius less its allowance, or the distance a pair keeps. */
  readonly reach: number
}

/**
 * Per kind of event, the deepest dip in model units and as a share of the reach, and how many dipped past half the
 * reach. A dip of the whole reach puts a sample's centre on the body's surface, or two samples' centres together.
 * `noReach` counts events on entries whose rest allowance is at least the sample's radius; they have no share.
 */
export interface EventDepth {
  count: number
  pastHalf: number
  noReach: number
  deepest: number
  deepestShare: number
}

/** Counts per sample–collider entry and per substep, over the substeps a census saw. */
export interface ColliderCounts {
  /** Entry-substeps of mobile samples the broad phase kept, and those it dropped. */
  tested: number
  untested: number
  /** Tested entries inside where collisions test them: the solver saw the contact and pushed. */
  caught: number
  /** Tested entries clear at both instants, and of those the ones whose bound already ruled out a dip. */
  bothClear: number
  ruledOut: number
  /** Those the selective sweep searched, and those whose path dipped: missed impacts. */
  swept: number
  missedImpact: number
  /** Entries the broad phase dropped that touched, or whose path did. */
  missedCandidate: number
  /** Entries already inside where the previous substep left them. */
  startedInside: number
  /** Entries left inside after the last length pass: already inside after collisions, or put inside after them. */
  insideAfterCollisions: number
  putInsideAfterCollisions: number
  /** Clear after collisions and after the length pass, with a dip between. */
  missedAfterCollisions: number
  /**
   * Selective sweeps that ran out of evaluations, which happens on a sample sliding along a surface at a clearance near
   * 0, and the lowest such a sweep could still have dipped unseen.
   */
  exhausted: number
  exhaustedFloor: number
}

export interface PairCounts {
  /** Pair-substeps of the update's contact list, and those inside the distance they keep where contacts test them. */
  tested: number
  caught: number
  bothClear: number
  missedImpact: number
  /** Pairs closer than they keep after the last length pass. */
  overlappingAfter: number
}

export interface SweepCounts {
  substeps: number
  collider: ColliderCounts
  pair: PairCounts
  /** Per substep, how many sweeps the selective search ran: what a selective runtime sweep would add. */
  sweepsPerSubstep: number[]
  /** Per substep, the search's wall time in milliseconds; read as an upper bound, since the trace adds its own work. */
  sweepMsPerSubstep: number[]
  /** Under the plain sampled check, run on every tested both-clear entry when the census checks: dips it found, and dips the selective search missed. */
  checked: number
  checkedDips: number
  selectiveMissed: number
}

function emptyCounts(): SweepCounts {
  return {
    substeps: 0,
    collider: { tested: 0, untested: 0, caught: 0, bothClear: 0, ruledOut: 0, swept: 0, missedImpact: 0, missedCandidate: 0, startedInside: 0, insideAfterCollisions: 0, putInsideAfterCollisions: 0, missedAfterCollisions: 0, exhausted: 0, exhaustedFloor: 0 },
    pair: { tested: 0, caught: 0, bothClear: 0, missedImpact: 0, overlappingAfter: 0 },
    sweepsPerSubstep: [],
    sweepMsPerSubstep: [],
    checked: 0,
    checkedDips: 0,
    selectiveMissed: 0,
  }
}

/**
 * Checks every sample of a run against every candidate collider, and every contact pair, through every substep: whether
 * each pair met in the solver's discrete test, or touched only between the instants the solver tests. Within a substep
 * the sample and the collider each move straight from where they were to where they are, which is the solver's own
 * assumption between its inputs. Counts go to the bucket `bucketOf` names, such as warm-up or scored.
 */
export class SweepCensus {
  readonly buckets = new Map<string, SweepCounts>()
  readonly events: SweepEvent[] = []
  readonly eventCounts: Record<SweepEventKind, number> = { 'missed-impact': 0, 'missed-candidate': 0, 'missed-after-collisions': 0, 'missed-pair-impact': 0 }
  /** Per bucket and kind, the depth of its events. */
  readonly depths = new Map<string, Partial<Record<SweepEventKind, EventDepth>>>()
  private bucket = ''
  private readonly pair = new SweptPair()

  constructor(
    private readonly rig: SecondaryRig,
    private readonly bucketOf: (update: number) => string,
    /** Whether to run the plain sampled check beside the selective search on this update. */
    private readonly check: (update: number) => boolean = () => false,
    /** Hears every event, kept or not. */
    private readonly onEvent: (event: SweepEvent) => void = () => {},
  ) {}

  readonly onSubstep = (substep: SweepSubstep): void => {
    const name = this.bucketOf(substep.update)
    this.bucket = name
    let counts = this.buckets.get(name)
    if (!counts)
      this.buckets.set(name, counts = emptyCounts())
    counts.substeps++
    const began = performance.now()
    const sweeps = this.colliders(substep, counts, this.check(substep.update))
    counts.sweepsPerSubstep.push(sweeps)
    counts.sweepMsPerSubstep.push(performance.now() - began)
    this.pairs(substep, counts)
  }

  private record(event: SweepEvent): void {
    this.onEvent(event)
    let depths = this.depths.get(this.bucket)
    if (!depths)
      this.depths.set(this.bucket, depths = {})
    const depth = depths[event.kind] ??= { count: 0, pastHalf: 0, noReach: 0, deepest: 0, deepestShare: 0 }
    depth.count++
    depth.deepest = Math.min(depth.deepest, event.minimum)
    if (event.reach > 0) {
      depth.deepestShare = Math.min(depth.deepestShare, event.minimum / event.reach)
      if (event.minimum < -event.reach / 2)
        depth.pastHalf++
    }
    else {
      depth.noReach++
    }
    this.eventCounts[event.kind]++
    if (this.eventCounts[event.kind] <= KEPT_EVENTS)
      this.events.push(event)
  }

  private colliders(substep: SweepSubstep, counts: SweepCounts, check: boolean): number {
    const { samples } = this.rig
    const { places, active, mobile } = substep
    const c = counts.collider
    let sweeps = 0
    for (let s = 0; s < samples.count; s++) {
      if (!mobile[s])
        continue
      const end = samples.candidateStart[s] + samples.candidateCount[s]
      for (let entry = samples.candidateStart[s]; entry < end; entry++) {
        const tested = active[entry] === 1
        if (tested)
          c.tested++
        else
          c.untested++
        // Through the substep, to where collisions test it: the collider moves from its last place.
        this.pair.load(substep, s, entry, places.start, places.integrated, true)
        const before = this.pair.clearance(0)
        const after = this.pair.clearance(1)
        const event = (kind: SweepEventKind, minimum: number, share: number) => this.record({ kind, update: substep.update, substep: substep.index, sample: s, other: entry, collider: samples.candidates[entry], startClearance: before, endClearance: after, minimum, share, reach: this.pair.reach })
        if (after < -SWEEP_TOLERANCE) {
          if (tested)
            c.caught++
          else
            event('missed-candidate', after, 1)
        }
        else if (before < -SWEEP_TOLERANCE) {
          c.startedInside++
        }
        else {
          if (tested)
            c.bothClear++
          const lipschitz = this.pair.lipschitz()
          if (before + after > lipschitz) {
            if (tested)
              c.ruledOut++
          }
          else {
            sweeps++
            if (tested)
              c.swept++
            const found = sweptMinimum(this.pair.clearanceAt, lipschitz, before, after)
            if (found.exhausted) {
              c.exhausted++
              c.exhaustedFloor = Math.min(c.exhaustedFloor, found.floor)
            }
            if (found.minimum < -SWEEP_TOLERANCE) {
              if (tested)
                c.missedImpact++
              else
                c.missedCandidate++
              event(tested ? 'missed-impact' : 'missed-candidate', found.minimum, found.share)
            }
          }
          if (check && tested) {
            counts.checked++
            const sampled = sampledMinimum(this.pair.clearanceAt, CHECK_STEPS)
            if (sampled < -SWEEP_TOLERANCE) {
              counts.checkedDips++
              const found = sweptMinimum(this.pair.clearanceAt, lipschitz, before, after)
              if (found.minimum >= -SWEEP_TOLERANCE)
                counts.selectiveMissed++
            }
          }
        }
        if (!tested)
          continue
        // After collisions the collider stands still; contacts and the length pass move the sample.
        this.pair.load(substep, s, entry, places.collided, places.final, false)
        const collided = this.pair.clearance(0)
        const final = this.pair.clearance(1)
        if (final < -SWEEP_TOLERANCE) {
          if (collided < -SWEEP_TOLERANCE)
            c.insideAfterCollisions++
          else
            c.putInsideAfterCollisions++
        }
        else if (collided >= -SWEEP_TOLERANCE) {
          const lipschitz = this.pair.lipschitz()
          if (collided + final <= lipschitz) {
            sweeps++
            const found = sweptMinimum(this.pair.clearanceAt, lipschitz, collided, final)
            if (found.exhausted) {
              c.exhausted++
              c.exhaustedFloor = Math.min(c.exhaustedFloor, found.floor)
            }
            if (found.minimum < -SWEEP_TOLERANCE) {
              c.missedAfterCollisions++
              this.record({ kind: 'missed-after-collisions', update: substep.update, substep: substep.index, sample: s, other: entry, collider: samples.candidates[entry], startClearance: collided, endClearance: final, minimum: found.minimum, share: found.share, reach: this.pair.reach })
            }
          }
        }
      }
    }
    return sweeps
  }

  private pairs(substep: SweepSubstep, counts: SweepCounts): void {
    const { pairs, keep, count } = substep.view.contacts
    const { places } = substep
    const p = counts.pair
    const at = (array: Float64Array, s: number) => array.subarray(s * 3, s * 3 + 3)
    for (let k = 0; k < count; k++) {
      const i = pairs[k * 2]
      const j = pairs[k * 2 + 1]
      p.tested++
      const distance = keep[k]
      // Contacts run after collisions, on the places collisions left.
      const swept = sweptPairDistance(at(places.start, i), at(places.collided, i), at(places.start, j), at(places.collided, j))
      const before = sweptPairDistance(at(places.start, i), at(places.start, i), at(places.start, j), at(places.start, j)).distance - distance
      const after = sweptPairDistance(at(places.collided, i), at(places.collided, i), at(places.collided, j), at(places.collided, j)).distance - distance
      if (after < -SWEEP_TOLERANCE) {
        p.caught++
      }
      else if (before >= -SWEEP_TOLERANCE) {
        p.bothClear++
        if (swept.distance - distance < -SWEEP_TOLERANCE) {
          p.missedImpact++
          this.record({ kind: 'missed-pair-impact', update: substep.update, substep: substep.index, sample: i, other: j, collider: null, startClearance: before, endClearance: after, minimum: swept.distance - distance, share: swept.share, reach: distance })
        }
      }
      const final = sweptPairDistance(at(places.final, i), at(places.final, i), at(places.final, j), at(places.final, j)).distance - distance
      if (final < -SWEEP_TOLERANCE)
        p.overlappingAfter++
    }
  }
}
