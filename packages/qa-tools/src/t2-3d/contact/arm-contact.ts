import type { ClearanceAnalysis, Side } from '../clearance/analysis'
import type { ClearancePose, Motion3dClearance } from '../clearance/measure'

import { CLEARANCE_CLASSES, PIERCED_CLASSES, SIDES } from '../clearance/analysis'
import { ClearanceMeasure } from '../clearance/measure'

/** The tested arm segments, in the clearance measure's order: mid upper arm to elbow, elbow to wrist, wrist to the hand's end. */
export const ARM_SEGMENTS = ['upperArm', 'forearm', 'hand'] as const
export type ArmSegment = typeof ARM_SEGMENTS[number]

/** A soft garment of the body model, as the contact report needs it: the simulated bones that carry it. */
export interface ContactGarment {
  readonly bones: readonly number[]
}

/** One crossing interval: the first and last scored frame of an uninterrupted run of crossed frames, in seconds. */
export interface ContactInterval {
  readonly from: number
  readonly to: number
  readonly seconds: number
  /** The deepest crossing in the interval, as the share of the arm beyond it (the clearance measure's depth). */
  readonly peakDepth: number
}

/** One side, segment and piece: a garment of the body model (`garment-<index>`) or, off every garment, a clearance class. */
export interface ArmContactCase {
  readonly side: Side
  readonly segment: ArmSegment
  readonly piece: string
  /** Scored frames with a crossing, and their share of the measured frames. */
  readonly frames: number
  readonly share: number
  /** The first crossed scored frame, in seconds. */
  readonly first: number
  readonly deepest: { readonly depth: number, readonly at: number }
  readonly longest: ContactInterval
  readonly intervals: readonly ContactInterval[]
  /** Every crossed triangle, by its index in the model's triangle list, most crossed first, with its own intervals. */
  readonly triangles: readonly ArmContactTriangle[]
}

export interface ArmContactTriangle {
  readonly triangle: number
  readonly material: string
  readonly frames: number
  readonly intervals: readonly ContactInterval[]
}

export interface ArmContactResult {
  /** Scored frames measured. */
  readonly frames: number
  /** Scored frames in which any case crosses, and their share. */
  readonly crossedFrames: number
  readonly share: number
  /** Cases ordered by their longest interval, longest first. */
  readonly cases: readonly ArmContactCase[]
  /** The longest interval of any case, with its case, for a replay; null without a crossing. */
  readonly longest: (ContactInterval & { readonly side: Side, readonly segment: ArmSegment, readonly piece: string }) | null
  /** Every crossed triangle, by its index in the model's triangle list, ascending. */
  readonly crossedTriangles: readonly number[]
  /** The clearance measure's own summary of the same frames, at every frame instead of every second one. */
  readonly clearance: Motion3dClearance
}

/** The uninterrupted runs of ascending scored frames, each with its deepest crossing. */
function intervalsOf(crossed: readonly number[], depthAt: (frame: number) => number): ContactInterval[] {
  const intervals: ContactInterval[] = []
  let start = 0
  for (let i = 0; i < crossed.length; i++) {
    if (i + 1 < crossed.length && crossed[i + 1] === crossed[i] + 1)
      continue
    const run = crossed.slice(start, i + 1)
    intervals.push({ from: run[0] / 60, to: crossed[i] / 60, seconds: run.length / 60, peakDepth: Math.max(...run.map(depthAt)) })
    start = i + 1
  }
  return intervals
}

/**
 * Assigns each tested triangle to the garment that carries it: the garment whose simulated bones are the dominant bones
 * of at least two of its corners, as the clearance analysis calls a triangle cloth. -1 for a triangle no garment carries,
 * and for a head or hair triangle, which the measure never counts as crossed.
 */
export function garmentOfTriangles(analysis: ClearanceAnalysis, garments: readonly ContactGarment[]): Int32Array {
  const owner = new Map<number, number>()
  garments.forEach((garment, index) => garment.bones.forEach(bone => owner.set(bone, index)))
  const dominant = (vertex: number) => {
    let best = 0
    for (let k = 1; k < 4; k++) {
      if (analysis.skinWeight[vertex * 4 + k] > analysis.skinWeight[vertex * 4 + best])
        best = k
    }
    return analysis.skinIndex[vertex * 4 + best]
  }
  const result = new Int32Array(analysis.classes.length).fill(-1)
  for (let t = 0; t < analysis.classes.length; t++) {
    if (!PIERCED_CLASSES.has(analysis.classes[t]))
      continue
    const counts = new Map<number, number>()
    for (let corner = 0; corner < 3; corner++) {
      const garment = owner.get(dominant(analysis.triangles[t * 3 + corner]))
      if (garment !== undefined)
        counts.set(garment, (counts.get(garment) ?? 0) + 1)
    }
    for (const [garment, count] of counts) {
      if (count >= 2)
        result[t] = garment
    }
  }
  return result
}

interface Hit { readonly side: Side, readonly segment: number, readonly tested: number, readonly cls: number, readonly triangle: number, readonly material: number, readonly depth: number }

/**
 * Measures where the arms' centrelines cross her body and clothing below the neck in every scored frame, by side,
 * segment and piece, with the clearance measure's own crossing test on the same tested triangles. It reads poses only.
 */
export class ArmContactMeasure {
  private readonly clearance: ClearanceMeasure
  private readonly tested = new Map<number, number>()
  private readonly hits: Hit[][] = []

  constructor(private readonly analysis: ClearanceAnalysis) {
    this.clearance = new ClearanceMeasure(analysis, 1)
    analysis.original.forEach((triangle, t) => this.tested.set(triangle, t))
  }

  /** Measures scored frame `frame`; frames must come in order, one each, from 0. */
  sample(frame: number, pose: ClearancePose): void {
    if (frame !== this.hits.length)
      throw new Error(`the contact measure expected scored frame ${this.hits.length}, got ${frame}`)
    const hits = this.clearance.sample(frame, pose).filter(hit => PIERCED_CLASSES.has(hit.cls)).map(hit => ({
      side: hit.side,
      segment: hit.segment,
      tested: this.tested.get(hit.triangle) ?? -1,
      cls: hit.cls,
      triangle: hit.triangle,
      material: hit.material,
      depth: hit.beyond,
    }))
    this.hits.push(hits)
  }

  /** `garments`: each tested triangle's garment index, or -1 (`garmentOfTriangles`). */
  finish(garments: Int32Array): ArmContactResult {
    const frames = this.hits.length
    const pieceOf = (hit: Hit) => {
      const garment = hit.tested < 0 ? -1 : garments[hit.tested]
      return garment >= 0 ? `garment-${garment}` : CLEARANCE_CLASSES[hit.cls]
    }
    const groups = new Map<string, { side: Side, segment: number, piece: string, byFrame: Map<number, Hit[]> }>()
    this.hits.forEach((hits, frame) => {
      for (const hit of hits) {
        const piece = pieceOf(hit)
        const key = `${hit.side}|${hit.segment}|${piece}`
        const group = groups.get(key) ?? { side: hit.side, segment: hit.segment, piece, byFrame: new Map<number, Hit[]>() }
        groups.set(key, group)
        group.byFrame.set(frame, [...group.byFrame.get(frame) ?? [], hit])
      }
    })
    const cases = [...groups.values()].map(group => this.caseOf(group.side, group.segment, group.piece, group.byFrame, frames))
    cases.sort((a, b) => b.longest.seconds - a.longest.seconds || b.frames - a.frames || SIDES.indexOf(a.side) - SIDES.indexOf(b.side) || ARM_SEGMENTS.indexOf(a.segment) - ARM_SEGMENTS.indexOf(b.segment) || a.piece.localeCompare(b.piece))
    const crossedFrames = this.hits.filter(hits => hits.length > 0).length
    const worst = cases[0]
    return {
      frames,
      crossedFrames,
      share: crossedFrames / Math.max(1, frames),
      cases,
      longest: worst ? { side: worst.side, segment: worst.segment, piece: worst.piece, ...worst.longest } : null,
      crossedTriangles: [...new Set(this.hits.flat().map(hit => hit.triangle))].sort((a, b) => a - b),
      clearance: this.clearance.finish(),
    }
  }

  private caseOf(side: Side, segment: number, piece: string, byFrame: Map<number, Hit[]>, frames: number): ArmContactCase {
    const crossed = [...byFrame.keys()].sort((a, b) => a - b)
    const hitsAt = (frame: number) => byFrame.get(frame) ?? []
    const depthAt = (frame: number) => Math.max(...hitsAt(frame).map(hit => hit.depth))
    const intervals = intervalsOf(crossed, depthAt)
    let deepest = { depth: -1, at: 0 }
    const triangles = new Map<number, { material: number, frames: number[] }>()
    for (const frame of crossed) {
      const depth = depthAt(frame)
      if (depth > deepest.depth)
        deepest = { depth, at: frame / 60 }
      for (const hit of hitsAt(frame)) {
        const entry = triangles.get(hit.triangle) ?? { material: hit.material, frames: [] }
        triangles.set(hit.triangle, entry)
        if (entry.frames.at(-1) !== frame)
          entry.frames.push(frame)
      }
    }
    const longest = intervals.reduce((best, interval) => interval.seconds > best.seconds ? interval : best)
    return {
      side,
      segment: ARM_SEGMENTS[segment],
      piece,
      frames: crossed.length,
      share: crossed.length / Math.max(1, frames),
      first: crossed[0] / 60,
      deepest,
      longest,
      intervals,
      triangles: [...triangles].sort((a, b) => b[1].frames.length - a[1].frames.length || a[0] - b[0]).map(([triangle, entry]) => ({
        triangle,
        material: this.analysis.materialNames[entry.material] ?? `material-${entry.material}`,
        frames: entry.frames.length,
        intervals: intervalsOf(entry.frames, frame => Math.max(...hitsAt(frame).filter(hit => hit.triangle === triangle).map(hit => hit.depth))),
      })),
    }
  }
}
