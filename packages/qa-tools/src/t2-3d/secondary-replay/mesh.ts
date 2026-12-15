import type { SkinnedMesh } from 'three'

import type { SurfaceAnalysis } from '../contact/surface-mmd'
import type { MovementPart, MovementSource } from '../movement/measure'
import type { ReplayPlan } from './plan'

import { ClearancePoseReader } from '../clearance/mmd'
import { SolverCauseJudge } from '../contact/surface-cause'
import { SurfaceContactMeasure } from '../contact/surface-contact'
import { UntracedCauseJudge } from '../contact/surface-mmd'
import { MOVEMENT_PARTS, MovementMeasure } from '../movement/measure'
import { LEAD_SECONDS, SAMPLES_PER_SECOND } from './plan'

/** One case's crossing as the mesh reading keys it: check, kind and both parts. */
export type ContactKey = string

/** The depth floors, model units, at which rate agreement also counts crossing-case differences. */
export const CONTACT_FLOORS = [0, 0.02, 0.05, 0.1] as const

/** What the deformed mesh shows on one replay update. */
export interface MeshUpdate {
  readonly update: number
  /** Elapsed time since the replay's first update, seconds. */
  readonly wall: number
  /** The frame interval into this update, seconds. */
  readonly interval: number
  /** Per part, the largest anchor-relative vertex speed into this update, bind heights per second; null without vertices. */
  readonly travel: Readonly<Record<MovementPart, number | null>>
  /** Per part, the largest single-bone swing into this update, degrees. */
  readonly swing: Readonly<Record<MovementPart, number>>
  /** Per part, the chain tips' mean and largest distance from their drawn place against their anchors, bind heights. */
  readonly lag: Readonly<Record<MovementPart, { readonly mean: number, readonly max: number } | null>>
  readonly skirtWidth: number | null
  /** The deepest `crossing` case's depth, model units, and how many `crossing` and `deeper-than-rest` cases crossed. */
  readonly crossingDepth: number
  readonly crossings: number
  readonly deeper: number
  /** Finite skinning matrices on every bone. */
  readonly finite: boolean
}

/** What one replay's mesh showed at one common sample. */
export interface MeshSample {
  /** Seconds after the recovery clock started (negative before it). */
  readonly seconds: number
  readonly update: number | null
  readonly reading: MeshUpdate | null
  /** Every case crossing at the sample, by key, with its depth (beyond rest for `deeper-than-rest`). */
  readonly contacts: ReadonlyMap<ContactKey, number> | null
  /** Anchor-relative positions of every measured vertex, model units. */
  readonly positions: Float32Array | null
}

/** The common samples of a plan: every `1 / SAMPLES_PER_SECOND` s from `LEAD_SECONDS` before its lead to its last update, counted from the lead before the recovery clock and from the recovery clock after. */
export function meshSampleTimes(plan: Pick<ReplayPlan, 'updates' | 'zeroUpdate' | 'leadWall'>): { seconds: number, wall: number }[] {
  const zeroWall = plan.updates[plan.zeroUpdate].wall
  const end = plan.updates[plan.updates.length - 1].wall
  const times: { seconds: number, wall: number }[] = []
  for (let i = -LEAD_SECONDS * SAMPLES_PER_SECOND; ; i++) {
    const seconds = i / SAMPLES_PER_SECOND
    const wall = (i < 0 ? plan.leadWall : zeroWall) + seconds
    if (wall > end + 1e-9)
      break
    times.push({ seconds, wall })
  }
  return times
}

/**
 * Reads the deformed mesh of a replay on every update from `LEAD_SECONDS` before its lead, as the native run's report
 * reads the run: the arm, hair, garment and layer crossings of the surface measure, and the vertex travel, swings, tip
 * lag and skirt width of the movement measure. It keeps every update's reading and, at the common samples, the
 * crossing cases and every measured vertex's anchor-relative position for the comparison with the 60 Hz replay. It
 * reads only; pass `observe` to `replayRecording`.
 */
export class ReplayMeshProbe {
  readonly updates: MeshUpdate[] = []
  readonly samples: MeshSample[]
  private readonly surface: SurfaceContactMeasure
  private readonly movement: MovementMeasure
  private readonly first: number
  private readonly sampleAt = new Map<number, number>()
  private reader: ClearancePoseReader | null = null
  private frame = -1
  /** Milliseconds spent in each measure, for the report's cost line. */
  readonly cost = { surfaceMs: 0, movementMs: 0 }

  constructor(analysis: SurfaceAnalysis, source: MovementSource, private readonly plan: ReplayPlan) {
    this.surface = new SurfaceContactMeasure(analysis.parts, analysis.solverRig ? new SolverCauseJudge(analysis.parts, analysis.solverRig) : new UntracedCauseJudge())
    analysis.rest.forEach(pose => this.surface.rest(pose))
    const times = meshSampleTimes(plan)
    const walls = plan.updates.map(update => update.wall)
    // The update before the first sample primes the movement measure, so the first sample has a step into it.
    const firstSample = walls.findIndex(wall => wall > times[0].wall - 1e-9)
    this.first = Math.max(0, firstSample - 1)
    this.samples = times.map(({ seconds, wall }) => {
      const k = walls.findIndex(time => Math.abs(time - wall) < 1e-9)
      if (k >= 0)
        this.sampleAt.set(k, this.sampleAt.size)
      return { seconds, update: k >= 0 ? k : null, reading: null, contacts: null, positions: null }
    })
    this.movement = new MovementMeasure(source, plan.updates.length - this.first, 1 / plan.rate)
  }

  readonly observe = (k: number, mesh: SkinnedMesh, interval: number): void => {
    if (k < this.first)
      return
    if (this.reader?.mesh !== mesh)
      this.reader = new ClearancePoseReader(mesh)
    const pose = this.reader.read()
    const finite = pose.skin.every(Number.isFinite)
    if (k === this.first && k + 1 < this.plan.updates.length && this.sampleAt.get(k) === undefined) {
      this.movement.prime(pose.skin)
      return
    }
    this.frame++
    const started = performance.now()
    this.surface.sample(this.frame, pose)
    const surfaced = performance.now()
    this.movement.sample(this.frame, pose.skin, interval)
    this.cost.surfaceMs += surfaced - started
    this.cost.movementMs += performance.now() - surfaced
    const motion = this.movement.frameReading(this.frame)
    const hits = this.surface.frameHits()
    const crossing = hits.filter(hit => hit.kind === 'crossing')
    const reading: MeshUpdate = {
      update: k,
      wall: this.plan.updates[k].wall,
      interval,
      ...motion,
      crossingDepth: crossing.reduce((deepest, hit) => Math.max(deepest, hit.depth), 0),
      crossings: crossing.length,
      deeper: hits.length - crossing.length,
      finite,
    }
    this.updates.push(reading)
    const slot = this.sampleAt.get(k)
    if (slot !== undefined) {
      const sample = this.samples[slot]
      this.samples[slot] = {
        ...sample,
        reading,
        contacts: new Map(hits.map(hit => [`${hit.check}|${hit.a}|${hit.b}|${hit.kind}`, hit.depth])),
        positions: this.movement.anchorPositions(),
      }
    }
  }
}

/** The largest and mean of a set of distances. */
interface Spread { readonly largest: number, readonly mean: number }

/** How one rate's mesh differs from the 60 Hz replay's at one common sample. Distances in bind heights. */
export interface MeshSampleDifference {
  readonly seconds: number
  /**
   * `gap`: the sample falls between one side's updates, as in a stall's or a pause's gap, and is left out on purpose.
   * `missing`: both sides updated at the sample and one has no reading: a broken observation.
   */
  readonly status: 'compared' | 'gap' | 'missing'
  /** Null unless compared. */
  readonly positions: Readonly<Record<MovementPart, Spread | null>> | null
  readonly lag: Readonly<Record<MovementPart, { readonly mean: number, readonly max: number } | null>> | null
  /** Skirt width, as a share of its bind width. */
  readonly skirtWidth: number | null
  /** Crossing cases at this rate and not at 60 Hz, and the reverse. */
  readonly contactOnlyHere: readonly ContactKey[] | null
  readonly contactOnlyThere: readonly ContactKey[] | null
  /** The deepest crossing case either side has and the other lacks, model units; 0 when they agree. */
  readonly contactOnlyDepth: number | null
  /** The largest difference in depth of a case crossing on both sides, bind heights. */
  readonly contactDepth: number | null
}

export function meshDifferences(own: ReplayMeshProbe, reference: ReplayMeshProbe, source: Pick<MovementSource, 'vertices' | 'height'>): MeshSampleDifference[] {
  const { part } = source.vertices
  const height = source.height
  return own.samples.map((sample, i) => {
    const other = reference.samples[i]
    if (!other || Math.abs(other.seconds - sample.seconds) > 1e-9)
      throw new Error(`the 60 Hz replay has no common sample at ${sample.seconds} s`)
    const empty = { seconds: sample.seconds, positions: null, lag: null, skirtWidth: null, contactOnlyHere: null, contactOnlyThere: null, contactOnlyDepth: null, contactDepth: null }
    if (sample.update === null || other.update === null)
      return { ...empty, status: 'gap' as const }
    if (!sample.reading || !other.reading || !sample.positions || !other.positions || !sample.contacts || !other.contacts)
      return { ...empty, status: 'missing' as const }
    const sums = MOVEMENT_PARTS.map(() => ({ largest: 0, sum: 0, count: 0 }))
    const a = sample.positions
    const b = other.positions
    for (let v = 0; v < part.length; v++) {
      const d = Math.hypot(a[v * 3] - b[v * 3], a[v * 3 + 1] - b[v * 3 + 1], a[v * 3 + 2] - b[v * 3 + 2]) / height
      const s = sums[part[v]]
      s.largest = Math.max(s.largest, d)
      s.sum += d
      s.count++
    }
    const positions = Object.fromEntries(MOVEMENT_PARTS.map((name, p) => [name, sums[p].count ? { largest: sums[p].largest, mean: sums[p].sum / sums[p].count } : null])) as Record<MovementPart, Spread | null>
    const lag = Object.fromEntries(MOVEMENT_PARTS.map((name) => {
      const x = sample.reading!.lag[name]
      const y = other.reading!.lag[name]
      return [name, x && y ? { mean: Math.abs(x.mean - y.mean), max: Math.abs(x.max - y.max) } : null]
    })) as Record<MovementPart, { mean: number, max: number } | null>
    const here = sample.contacts
    const there = other.contacts
    let depth = 0
    for (const [key, value] of here) {
      const theirs = there.get(key)
      if (theirs !== undefined)
        depth = Math.max(depth, Math.abs(value - theirs) / height)
    }
    const { skirtWidth } = sample.reading
    return {
      seconds: sample.seconds,
      status: 'compared' as const,
      positions,
      lag,
      skirtWidth: skirtWidth !== null && other.reading.skirtWidth !== null ? Math.abs(skirtWidth - other.reading.skirtWidth) : null,
      contactOnlyHere: [...here.keys()].filter(key => !there.has(key)).sort(),
      contactOnlyThere: [...there.keys()].filter(key => !here.has(key)).sort(),
      contactOnlyDepth: Math.max(0, ...[...here].filter(([key]) => !there.has(key)).map(([, d]) => d), ...[...there].filter(([key]) => !here.has(key)).map(([, d]) => d)),
      contactDepth: depth,
    }
  })
}

/** The largest value of a per-update mesh reading from the recovery clock on, with its update and time after the clock. */
export interface MeshPeak { readonly value: number, readonly update: number, readonly seconds: number }

/** The native peaks of one replay's mesh: the readings a common sample could miss, such as a one-frame pop. */
export interface MeshPeaks {
  readonly travel: Readonly<Record<MovementPart, MeshPeak | null>>
  /**
   * Per part, the largest anchor-relative vertex move within one update, bind heights: the speed times the update's
   * interval. Over an instantaneous step a finer rate reads a higher speed for a like move, so both are kept.
   */
  readonly step: Readonly<Record<MovementPart, MeshPeak | null>>
  readonly swing: Readonly<Record<MovementPart, MeshPeak | null>>
  readonly crossingDepth: MeshPeak | null
  /** Updates read from the recovery clock on, and those with a `crossing` case. */
  readonly updates: number
  readonly crossedUpdates: number
  /** Updates with a non-finite skinning matrix. */
  readonly nonFinite: number
}

export function meshPeaks(probe: ReplayMeshProbe, plan: ReplayPlan): MeshPeaks {
  const zeroWall = plan.updates[plan.zeroUpdate].wall
  const from = probe.updates.filter(entry => entry.update >= plan.zeroUpdate)
  const peak = (value: (entry: MeshUpdate) => number | null): MeshPeak | null => {
    let best: MeshPeak | null = null
    for (const entry of from) {
      const v = value(entry)
      if (v !== null && (best === null || v > best.value))
        best = { value: v, update: entry.update, seconds: entry.wall - zeroWall }
    }
    return best
  }
  const byPart = (read: (entry: MeshUpdate, part: MovementPart) => number | null) => Object.fromEntries(MOVEMENT_PARTS.map(name => [name, peak(entry => read(entry, name))])) as Record<MovementPart, MeshPeak | null>
  return {
    travel: byPart((entry, part) => entry.travel[part]),
    step: byPart((entry, part) => entry.travel[part] === null ? null : entry.travel[part]! * entry.interval),
    swing: byPart((entry, part) => entry.swing[part]),
    crossingDepth: peak(entry => entry.crossings ? entry.crossingDepth : null),
    updates: from.length,
    crossedUpdates: from.filter(entry => entry.crossings > 0).length,
    nonFinite: from.filter(entry => !entry.finite).length,
  }
}

/** The largest of each difference over the samples, with when it happened, and how many samples could not be compared. */
export interface MeshAgreement {
  readonly samples: number
  /** Samples left out because one side had no update there, and samples whose reading was missing: a broken comparison. */
  readonly gaps: number
  readonly missing: number
  readonly positions: Readonly<Record<MovementPart, { readonly largest: number, readonly mean: number, readonly at: number } | null>>
  readonly lag: Readonly<Record<MovementPart, { readonly largest: number, readonly at: number } | null>>
  readonly skirtWidth: { readonly largest: number, readonly at: number } | null
  /** Samples whose crossing cases differ from the 60 Hz replay's, and the largest depth difference of a shared case. */
  readonly contactMismatch: number
  readonly contactMismatchAt: readonly number[]
  /**
   * Per depth floor in `CONTACT_FLOORS`, model units: the samples whose unmatched crossing cases reach deeper than the
   * floor. Floor 0 is `contactMismatch`; the others show how much of it shallow crossings make.
   */
  readonly contactMismatchByFloor: readonly { readonly floor: number, readonly samples: number }[]
  readonly contactDepth: { readonly largest: number, readonly at: number } | null
}

export function meshAgreement(differences: readonly MeshSampleDifference[]): MeshAgreement {
  const compared = differences.filter(entry => entry.status === 'compared')
  const largest = (value: (entry: MeshSampleDifference) => number | null | undefined) => {
    let best: { largest: number, at: number } | null = null
    for (const entry of compared) {
      const v = value(entry)
      if (v !== null && v !== undefined && (best === null || v > best.largest))
        best = { largest: v, at: entry.seconds }
    }
    return best
  }
  const mismatched = compared.filter(entry => (entry.contactOnlyHere?.length ?? 0) + (entry.contactOnlyThere?.length ?? 0) > 0)
  return {
    samples: differences.length,
    gaps: differences.filter(entry => entry.status === 'gap').length,
    missing: differences.filter(entry => entry.status === 'missing').length,
    positions: Object.fromEntries(MOVEMENT_PARTS.map((name) => {
      const best = largest(entry => entry.positions?.[name]?.largest)
      const means = compared.flatMap(entry => entry.positions?.[name] ? [entry.positions[name]!.mean] : [])
      return [name, best ? { ...best, mean: means.reduce((sum, v) => sum + v, 0) / means.length } : null]
    })) as MeshAgreement['positions'],
    lag: Object.fromEntries(MOVEMENT_PARTS.map(name => [name, largest(entry => entry.lag?.[name]?.max)])) as MeshAgreement['lag'],
    skirtWidth: largest(entry => entry.skirtWidth),
    contactMismatch: mismatched.length,
    contactMismatchAt: mismatched.slice(0, 20).map(entry => entry.seconds),
    contactMismatchByFloor: CONTACT_FLOORS.map(floor => ({ floor, samples: mismatched.filter(entry => (entry.contactOnlyDepth ?? 0) > floor).length })),
    contactDepth: largest(entry => entry.contactDepth),
  }
}
