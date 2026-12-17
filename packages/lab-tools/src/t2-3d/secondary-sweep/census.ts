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
 *   tested it, after the pushes of the entries tested before it, but their relative path between those instants dipped
 *   into contact: the solver missed the time of contact.
 * - `missed-candidate`: the update's broad phase dropped the pair while it touched, at any instant of the substep or on
 *   either path between them. Counted once per pair and substep.
 * - `missed-after-collisions`: clear after collisions and after the last length pass, with contact on the way between.
 * - `missed-pair-impact`: a contact pair apart by at least the distance it keeps at both ends of its path to the contact
 *   pass's read, and closer between. A distance event: the trace does not follow the pass's response to a pair.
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
  /**
   * Tested entries inside where `solveCollisions` tested them, which is the solver's own condition to push, and of those
   * the ones whose sample did not move in the pass, which would be a test without a response.
   */
  caught: number
  caughtUnmoved: number
  /** Tested entries the pass never read: the solver skipped a test the broad phase kept. */
  unread: number
  /** Tested entries clear at both ends of their path to the test, and of those the ones whose path dipped: missed impacts. */
  bothClear: number
  missedImpact: number
  /** Paths with clear ends, of any entry and either part of the substep, that the bound ruled out, and that the selective search searched. */
  ruledOut: number
  swept: number
  /** Entries the broad phase dropped that touched, or whose path did. */
  missedCandidate: number
  /** Tested entries already inside where the previous substep left them and clear where they were tested. */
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

/**
 * Contact pairs by distance alone, not by the solver's response: `solveContacts` skips a near-coincident pair and pushes
 * a pair that crossed a sheet beyond the distance it keeps, so `caught` and `missedImpact` are geometric events.
 */
export interface PairCounts {
  /** Pair-substeps of the update's contact list, and those closer than the distance they keep where the contact pass read them. */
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
  /**
   * Under the plain sampled check, run on every entry clear at both ends of its path to the test, tested or dropped,
   * when the census checks: dips it found, and dips the selective search missed.
   */
  checked: number
  checkedDips: number
  selectiveMissed: number
}

function emptyCounts(): SweepCounts {
  return {
    substeps: 0,
    collider: { tested: 0, untested: 0, caught: 0, bothClear: 0, ruledOut: 0, swept: 0, missedImpact: 0, missedCandidate: 0, caughtUnmoved: 0, unread: 0, startedInside: 0, insideAfterCollisions: 0, putInsideAfterCollisions: 0, missedAfterCollisions: 0, exhausted: 0, exhaustedFloor: 0 },
    pair: { tested: 0, caught: 0, bothClear: 0, missedImpact: 0, overlappingAfter: 0 },
    sweepsPerSubstep: [],
    sweepMsPerSubstep: [],
    checked: 0,
    checkedDips: 0,
    selectiveMissed: 0,
  }
}

/** A swept path's ends and its smallest clearance. */
export interface PathMinimum {
  readonly from: number
  readonly to: number
  readonly minimum: number
  readonly share: number
}

/**
 * Where a dropped entry touched first in a substep: on its path to where collisions began, `early`, or on its path
 * after collisions, from where they left it to the end of the substep with the body standing still. `search` sweeps the
 * path `pair` has loaded when both ends are clear. Null when it touched nowhere. It reloads `pair`.
 */
export function droppedTouch(pair: SweptPair, substep: SweepSubstep, sample: number, entry: number, early: PathMinimum, search: (start: number, end: number) => { minimum: number, share: number }): PathMinimum | null {
  const inside = (value: number) => value < -SWEEP_TOLERANCE
  if (inside(early.minimum))
    return early
  pair.load(substep, sample, entry, substep.places.collided, substep.places.final, false)
  const from = pair.clearance(0)
  const to = pair.clearance(1)
  const late = inside(from) || inside(to) ? { minimum: Math.min(from, to), share: from <= to ? 0 : 1 } : search(from, to)
  return inside(late.minimum) ? { from, to, ...late } : null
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
  private sweeps = 0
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

  /** Searches the loaded path for a dip, counting the search and its floor when it runs out. */
  private search(c: ColliderCounts, start: number, end: number): { minimum: number, share: number } {
    const lipschitz = this.pair.lipschitz()
    if (start + end > lipschitz) {
      c.ruledOut++
      return { minimum: Math.min(start, end), share: start <= end ? 0 : 1 }
    }
    c.swept++
    this.sweeps++
    const found = sweptMinimum(this.pair.clearanceAt, lipschitz, start, end)
    if (found.exhausted) {
      c.exhausted++
      c.exhaustedFloor = Math.min(c.exhaustedFloor, found.floor)
    }
    return found
  }

  private colliders(substep: SweepSubstep, counts: SweepCounts, check: boolean): number {
    const { samples } = this.rig
    const { places, active, mobile, tested: testedAt, read } = substep
    const c = counts.collider
    this.sweeps = 0
    for (let s = 0; s < samples.count; s++) {
      if (!mobile[s])
        continue
      const end = samples.candidateStart[s] + samples.candidateCount[s]
      for (let entry = samples.candidateStart[s]; entry < end; entry++) {
        const tested = active[entry] === 1
        const event = (kind: SweepEventKind, startClearance: number, endClearance: number, minimum: number, share: number) => this.record({ kind, update: substep.update, substep: substep.index, sample: s, other: entry, collider: samples.candidates[entry], startClearance, endClearance, minimum, share, reach: this.pair.reach })
        if (tested && !read[entry]) {
          c.unread++
          continue
        }
        if (tested)
          c.tested++
        else
          c.untested++
        // To where collisions tested it, or for a dropped entry where they began; the collider moves from its last place.
        this.pair.load(substep, s, entry, places.start, tested ? testedAt : places.integrated, true, tested ? entry * 3 : s * 3)
        const before = this.pair.clearance(0)
        const after = this.pair.clearance(1)
        let path = { minimum: Math.min(before, after), share: before <= after ? 0 : 1 }
        if (before >= -SWEEP_TOLERANCE && after >= -SWEEP_TOLERANCE) {
          path = this.search(c, before, after)
          if (check) {
            counts.checked++
            if (sampledMinimum(this.pair.clearanceAt, CHECK_STEPS) < -SWEEP_TOLERANCE) {
              counts.checkedDips++
              if (path.minimum >= -SWEEP_TOLERANCE)
                counts.selectiveMissed++
            }
          }
        }
        if (!tested) {
          // A dropped entry touches if it does anywhere: on the way to collisions, or after them on the way to the end.
          const touched = droppedTouch(this.pair, substep, s, entry, { ...path, from: before, to: after }, (start, end) => this.search(c, start, end))
          if (touched) {
            c.missedCandidate++
            event('missed-candidate', touched.from, touched.to, touched.minimum, touched.share)
          }
          continue
        }
        if (after < -SWEEP_TOLERANCE) {
          c.caught++
          const s3 = s * 3
          if (places.integrated[s3] === places.collided[s3] && places.integrated[s3 + 1] === places.collided[s3 + 1] && places.integrated[s3 + 2] === places.collided[s3 + 2])
            c.caughtUnmoved++
        }
        else if (before < -SWEEP_TOLERANCE) {
          c.startedInside++
        }
        else {
          c.bothClear++
          if (path.minimum < -SWEEP_TOLERANCE) {
            c.missedImpact++
            event('missed-impact', before, after, path.minimum, path.share)
          }
        }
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
          const found = this.search(c, collided, final)
          if (found.minimum < -SWEEP_TOLERANCE) {
            c.missedAfterCollisions++
            event('missed-after-collisions', collided, final, found.minimum, found.share)
          }
        }
      }
    }
    return this.sweeps
  }

  private pairs(substep: SweepSubstep, counts: SweepCounts): void {
    const { pairs, keep, count } = substep.view.contacts
    const { places, pairTested } = substep
    const p = counts.pair
    const at = (array: Float64Array, s: number) => array.subarray(s * 3, s * 3 + 3)
    const apart = (one: ArrayLike<number>, other: ArrayLike<number>) => Math.hypot(one[0] - other[0], one[1] - other[1], one[2] - other[2])
    for (let k = 0; k < count; k++) {
      const i = pairs[k * 2]
      const j = pairs[k * 2 + 1]
      p.tested++
      const distance = keep[k]
      // From where the previous substep left them to where the contact pass tested the pair.
      const testedI = pairTested.subarray(k * 6, k * 6 + 3)
      const testedJ = pairTested.subarray(k * 6 + 3, k * 6 + 6)
      const before = apart(at(places.start, i), at(places.start, j)) - distance
      const after = apart(testedI, testedJ) - distance
      if (after < -SWEEP_TOLERANCE) {
        p.caught++
      }
      else if (before >= -SWEEP_TOLERANCE) {
        p.bothClear++
        const swept = sweptPairDistance(at(places.start, i), testedI, at(places.start, j), testedJ)
        if (swept.distance - distance < -SWEEP_TOLERANCE) {
          p.missedImpact++
          this.record({ kind: 'missed-pair-impact', update: substep.update, substep: substep.index, sample: i, other: j, collider: null, startClearance: before, endClearance: after, minimum: swept.distance - distance, share: swept.share, reach: distance })
        }
      }
      if (apart(at(places.final, i), at(places.final, j)) - distance < -SWEEP_TOLERANCE)
        p.overlappingAfter++
    }
  }
}
