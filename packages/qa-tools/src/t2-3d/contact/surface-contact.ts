import type { Side } from '../clearance/analysis'
import type { ClearancePose } from '../clearance/measure'
import type { Vec3 } from './surface-geometry'
import type { SurfaceKind, SurfacePart, SurfaceParts } from './surface-parts'

import { quantile, skinVertices } from '../clearance/geometry'
import { triangleCrossing } from './surface-geometry'

/**
 * The pairs of parts the surface measure tests, each named by what it checks:
 * - `arm-clothing`: the upper arm, forearm and hand surface against garments and loose cloth;
 * - `arm-body`: the forearm and hand against the torso, hips and legs;
 * - `garment-body`: garments and loose cloth against the torso, hips and legs;
 * - `hair-head`: hair against the head and neck, the shoulders and the torso;
 * - `garment-layers`: each garment or loose cloth against each other one.
 */
export const SURFACE_CHECKS = ['arm-clothing', 'arm-body', 'garment-body', 'hair-head', 'garment-layers'] as const
export type SurfaceCheck = typeof SURFACE_CHECKS[number]

const ARM: readonly SurfaceKind[] = ['upperArm', 'forearm', 'hand']
const CLOTHING: readonly SurfaceKind[] = ['garment', 'cloth']
const BODY: readonly SurfaceKind[] = ['torso', 'hips', 'leg']
/** The kinds a check tests, first part then second, so a check is absent when either list matches no part. */
export const CHECK_KINDS: Record<SurfaceCheck, readonly [readonly SurfaceKind[], readonly SurfaceKind[]]> = {
  'arm-clothing': [ARM, CLOTHING],
  'arm-body': [['forearm', 'hand'], BODY],
  'garment-body': [CLOTHING, BODY],
  'hair-head': [['hair'], ['head', 'shoulder', 'torso']],
  'garment-layers': [CLOTHING, CLOTHING],
}
/** Arm parts, whose side a clip may own. */
const ARM_SIDE_KINDS: ReadonlySet<SurfaceKind> = new Set(['shoulder', 'upperArm', 'forearm', 'hand'])
/** The kinds an arm can wear. */
const CLOTHING_KINDS: ReadonlySet<SurfaceKind> = new Set(CLOTHING)

/** Which check tests two parts, and whether `b` comes first in it; null when none does. */
export function surfaceCheck(a: SurfacePart, b: SurfacePart): { check: SurfaceCheck, swap: boolean } | null {
  if (a.name === b.name)
    return null
  for (const check of SURFACE_CHECKS) {
    const [first, second] = CHECK_KINDS[check]
    if (first.includes(a.kind) && second.includes(b.kind))
      // Either layer can own the lower triangle index. Keep one time series for the unordered pair.
      return { check, swap: check === 'garment-layers' && a.name > b.name }
    if (first.includes(b.kind) && second.includes(a.kind))
      return { check, swap: true }
  }
  return null
}

/**
 * Why a crossing happened, judged at the first frame of an interval from evidence the judge records:
 * - `pose`: both surfaces follow bones, so the posed skeleton crosses them; no physics takes part.
 * - `authored-overlap`: the two triangles already cross at rest, and here cross deeper than at rest.
 * - `no-collider`: the rigid part has no collision body for the cloth to meet.
 * - `no-sample`: the simulated triangle's bones carry no collision sample.
 * - `disabled-pair`: none of the samples that carry the cloth may touch the part's bodies (or, for two cloths, each other).
 * - `collider-gap`: the crossing point lies outside every eligible collider: the mesh is wider than the body.
 * - `between-samples`: the crossing lies inside an eligible collider while no eligible sample touches it.
 * - `between-updates`: an eligible sample is clear of the collider at both frames but inside its path between them.
 * - `uncertain`: the evidence names no cause, such as a contact that is active while the surfaces still cross; the
 *   interval is kept for textured review.
 */
export const SURFACE_CAUSES = ['pose', 'authored-overlap', 'no-collider', 'no-sample', 'disabled-pair', 'collider-gap', 'between-samples', 'between-updates', 'uncertain'] as const
export type SurfaceCauseKind = typeof SURFACE_CAUSES[number]

export interface SurfaceCause {
  readonly cause: SurfaceCauseKind
  /** What the evidence showed, for `uncertain` the reason no cause was named. */
  readonly reason: string
  /** The measured evidence, lengths in model units. */
  readonly evidence: Record<string, number>
}

/** What the cause judge reads at the first frame of an interval. */
export interface SurfaceCauseInput {
  readonly a: SurfacePart
  readonly b: SurfacePart
  /** The deepest crossing's triangles, as indices into the parts' tested triangles, and its crossing point. */
  readonly triangleA: number
  readonly triangleB: number
  readonly point: Vec3
  readonly pose: ClearancePose
  /** The frame before, or null on the first scored frame. */
  readonly previous: ClearancePose | null
}

export interface SurfaceCauseJudge {
  judge: (input: SurfaceCauseInput) => SurfaceCause
}

export interface SurfaceInterval {
  /** Scored seconds of the first and last frame, inclusive. */
  readonly from: number
  readonly to: number
  readonly seconds: number
  /** The deepest crossing in the interval, model units. */
  readonly peakDepth: number
  /** Frames in which a clip owned the arm of this case's side. */
  readonly clipFrames: number
  /** The deepest crossing on the interval's first frame: its triangles (source triangle indices), point and cause. */
  readonly onset: { readonly triangles: readonly [number, number], readonly point: Vec3, readonly cause: SurfaceCause }
}

export interface SurfaceTriangle {
  /** The index in the model's triangle list. */
  readonly triangle: number
  readonly material: string
  readonly frames: number
}

/** One check and pair of parts. `crossing`: triangles that do not cross at rest. `deeper-than-rest`: triangles that do and here cross deeper. */
export interface SurfaceCase {
  readonly check: SurfaceCheck
  readonly kind: 'crossing' | 'deeper-than-rest'
  readonly a: { readonly part: string, readonly side: Side | null }
  readonly b: { readonly part: string, readonly side: Side | null }
  readonly frames: number
  readonly share: number
  readonly clipFrames: number
  readonly first: number
  /** The deepest crossing, model units (beyond the rest depth for `deeper-than-rest`), and when. */
  readonly deepest: { readonly depth: number, readonly at: number }
  readonly longest: SurfaceInterval
  readonly intervals: readonly SurfaceInterval[]
  /** Intervals per cause, judged at their first frame. */
  readonly causes: Partial<Record<SurfaceCauseKind, number>>
  /** The largest share of each part's tested triangles crossed in one frame. */
  readonly affected: { readonly a: number, readonly b: number }
  /** The most crossed triangles of each part, at most `TRIANGLE_LIST`, and how many crossed in all. */
  readonly triangles: { readonly a: readonly SurfaceTriangle[], readonly b: readonly SurfaceTriangle[], readonly totalA: number, readonly totalB: number }
}

/** One case's crossing in the last sampled frame: its check, kind and parts by name, and its depth as `SurfaceCase.deepest` reads it. */
export interface SurfaceFrameHit {
  readonly check: SurfaceCheck
  readonly kind: SurfaceCase['kind']
  readonly a: string
  readonly b: string
  readonly depth: number
}

export interface SurfaceCheckResult {
  /** `absent`: the model has no part of a kind the check needs, so there is nothing to test. */
  readonly status: 'measured' | 'absent'
  /** Tested triangles of the parts on each side of the check. */
  readonly triangles: readonly [number, number]
  /** Pairs of parts it tests. */
  readonly pairs: number
  /** Scored frames with a crossing of a `crossing` case, and their share. */
  readonly crossedFrames: number
  readonly share: number
  /** Scored frames with a crossing of a `deeper-than-rest` case. */
  readonly deeperFrames: number
  /** Scored frames in which triangles that cross at rest crossed no deeper than at rest, and so were spared. */
  readonly sparedFrames: number
}

export interface SurfaceContactResult {
  readonly frames: number
  /** The edge of the grid cells the broad phase sorts triangles into, model units. */
  readonly cellSize: number
  readonly parts: readonly SurfacePart[]
  readonly untested: SurfaceParts['untested']
  /** Tested triangles each arm wears, which never count as crossed by that arm. */
  readonly worn: Record<Side, number>
  /** The settled rest frames measured, and the pairs of triangles that crossed in them. */
  readonly rest: { readonly frames: number, readonly pairs: number }
  readonly checks: Record<SurfaceCheck, SurfaceCheckResult>
  /** Ordered by check, kind, then longest interval. */
  readonly cases: readonly SurfaceCase[]
}

/** The triangles listed per part of a case. */
const TRIANGLE_LIST = 40

interface FrameHit { depth: number, triA: number, triB: number, point: Vec3, a: Set<number>, b: Set<number> }

interface CaseState {
  readonly check: SurfaceCheck
  readonly kind: SurfaceCase['kind']
  readonly a: number
  readonly b: number
  readonly frames: number[]
  readonly depths: number[]
  readonly onsets: Map<number, { triangles: [number, number], point: Vec3, cause: SurfaceCause }>
  readonly triangleFrames: [Map<number, number>, Map<number, number>]
  readonly affected: [number, number]
}

const CLIP_NONE = (): Record<Side, boolean> => ({ left: false, right: false })

/**
 * Measures where two surfaces of the deformed mesh cross, for the parts and checks above. A crossing is an edge of one
 * triangle passing through another; triangles that share a corner or a corner's bind position never count, and an arm
 * never crosses what it wears. Pairs that cross in the settled rest pose (`rest`), and pairs with a triangle that
 * crossed the other part there, are authored overlap: they count only when they cross deeper than at rest.
 * It reads poses only.
 */
export class SurfaceContactMeasure {
  private readonly world: Float64Array
  private readonly checkOf: Int8Array
  private readonly swapOf: Uint8Array
  /** Per part, its tested triangles; empty for a part no check tests. */
  private readonly partTriangles: readonly Uint32Array[]
  /** The pairs of parts a check tests, each once. */
  private readonly partPairs: readonly (readonly [number, number])[]
  readonly cellSize: number
  private readonly box: Float64Array
  private readonly partBox: Float64Array
  private readonly grid: CellGrid
  private readonly restPairs = new Map<number, number>()
  private readonly restTriangle = new Map<number, number>()
  private restFrames = 0
  private readonly cases = new Map<string, CaseState>()
  private readonly lastFrame = new Map<string, number>()
  private readonly frameSets: Record<SurfaceCheck, { crossed: Set<number>, deeper: Set<number>, spared: Set<number> }>
  private previous: ClearancePose | null = null
  private sampled = 0
  private hitsNow: SurfaceFrameHit[] = []
  private readonly point = new Float64Array(3)

  constructor(private readonly parts: SurfaceParts, private readonly judge: SurfaceCauseJudge) {
    const count = parts.parts.length
    this.checkOf = new Int8Array(count * count).fill(-1)
    this.swapOf = new Uint8Array(count * count)
    for (let a = 0; a < count; a++) {
      for (let b = 0; b < count; b++) {
        const found = surfaceCheck(parts.parts[a], parts.parts[b])
        if (found) {
          this.checkOf[a * count + b] = SURFACE_CHECKS.indexOf(found.check)
          this.swapOf[a * count + b] = found.swap ? 1 : 0
        }
      }
    }
    const inCheck = new Uint8Array(count)
    for (let a = 0; a < count; a++) {
      for (let b = 0; b < count; b++) {
        if (this.checkOf[a * count + b] >= 0)
          inCheck[a] = 1
      }
    }
    this.partTriangles = parts.parts.map((_, part) => inCheck[part] ? Uint32Array.from(Array.from(parts.partOf.keys()).filter(t => parts.partOf[t] === part)) : new Uint32Array(0))
    const pairs: [number, number][] = []
    for (let a = 0; a < count; a++) {
      for (let b = a + 1; b < count; b++) {
        if (this.checkOf[a * count + b] >= 0)
          pairs.push([a, b])
      }
    }
    this.partPairs = pairs
    const tested = this.partTriangles.flatMap(list => Array.from(list))
    if (count > 256)
      throw new Error(`the surface measure keys at most 256 parts, not ${count}`)
    this.partBox = new Float64Array(count * 6)
    this.grid = new CellGrid(tested.length * 4)
    this.world = new Float64Array(parts.bind.length)
    this.box = new Float64Array(parts.partOf.length * 6)
    const extents = tested.map((t) => {
      const v = parts.bind
      let extent = 0
      for (let axis = 0; axis < 3; axis++) {
        const values = [0, 1, 2].map(corner => v[parts.triangles[t * 3 + corner] * 3 + axis])
        extent = Math.max(extent, Math.max(...values) - Math.min(...values))
      }
      return extent
    })
    // Most triangles span one or two cells, so a cell holds few of them.
    this.cellSize = Math.max(quantile(extents, 0.9), 1e-3)
    this.frameSets = Object.fromEntries(SURFACE_CHECKS.map(check => [check, { crossed: new Set<number>(), deeper: new Set<number>(), spared: new Set<number>() }])) as SurfaceContactMeasure['frameSets']
  }

  /** Records the pairs that cross in a settled rest pose; call for every rest frame before the first `sample`. */
  rest(pose: ClearancePose): void {
    if (this.sampled > 0)
      throw new Error('the rest frames come before the scored ones')
    this.restFrames++
    const count = this.parts.parts.length
    this.crossings(pose, (i, j, depth) => {
      const key = i * this.parts.partOf.length + j
      this.restPairs.set(key, Math.max(depth, this.restPairs.get(key) ?? 0))
      const keyI = i * count + this.parts.partOf[j]
      const keyJ = j * count + this.parts.partOf[i]
      this.restTriangle.set(keyI, Math.max(depth, this.restTriangle.get(keyI) ?? 0))
      this.restTriangle.set(keyJ, Math.max(depth, this.restTriangle.get(keyJ) ?? 0))
    })
  }

  /** Measures scored frame `frame`; frames come in order, one each, from 0. */
  sample(frame: number, pose: ClearancePose): void {
    if (frame !== this.sampled)
      throw new Error(`the surface measure expected scored frame ${this.sampled}, got ${frame}`)
    const count = this.parts.parts.length
    const n = this.parts.partOf.length
    const hits = new Map<string, FrameHit>()
    this.crossings(pose, (i, j, depth, point) => {
      let pa = this.parts.partOf[i]
      let pb = this.parts.partOf[j]
      let ta = i
      let tb = j
      if (this.swapOf[pa * count + pb]) {
        [pa, pb, ta, tb] = [pb, pa, tb, ta]
      }
      const check = SURFACE_CHECKS[this.checkOf[pa * count + pb]]
      const restPair = this.restPairs.get(Math.min(i, j) * n + Math.max(i, j))
      const restA = this.restTriangle.get(ta * count + pb)
      const restB = this.restTriangle.get(tb * count + pa)
      // Authored overlap: the pair crossed at rest, or either triangle crossed the other part at rest, so that surfaces
      // resting against each other may slide. Such a crossing counts only deeper than the deepest of those rest depths.
      const restDepth = restPair ?? (restA !== undefined || restB !== undefined ? Math.max(restA ?? 0, restB ?? 0) : undefined)
      let kind: SurfaceCase['kind'] = 'crossing'
      let reach = depth
      if (restDepth !== undefined) {
        if (depth <= restDepth) {
          this.frameSets[check].spared.add(frame)
          return
        }
        kind = 'deeper-than-rest'
        reach = depth - restDepth
      }
      const key = `${check}|${pa}|${pb}|${kind}`
      let hit = hits.get(key)
      if (!hit) {
        hit = { depth: -1, triA: ta, triB: tb, point: [0, 0, 0], a: new Set(), b: new Set() }
        hits.set(key, hit)
        if (!this.cases.has(key))
          this.cases.set(key, { check, kind, a: pa, b: pb, frames: [], depths: [], onsets: new Map(), triangleFrames: [new Map(), new Map()], affected: [0, 0] })
      }
      hit.a.add(ta)
      hit.b.add(tb)
      // The deepest crossing, the lowest triangles on a tie, so the onset does not depend on the order pairs are found in.
      if (reach > hit.depth || (reach === hit.depth && (ta < hit.triA || (ta === hit.triA && tb < hit.triB)))) {
        hit.depth = reach
        hit.triA = ta
        hit.triB = tb
        hit.point = [point[0], point[1], point[2]]
      }
      this.frameSets[check][kind === 'crossing' ? 'crossed' : 'deeper'].add(frame)
    })
    for (const [key, hit] of hits) {
      const state = this.cases.get(key)!
      const a = this.parts.parts[state.a]
      const b = this.parts.parts[state.b]
      state.frames.push(frame)
      state.depths.push(hit.depth)
      hit.a.forEach(t => state.triangleFrames[0].set(t, (state.triangleFrames[0].get(t) ?? 0) + 1))
      hit.b.forEach(t => state.triangleFrames[1].set(t, (state.triangleFrames[1].get(t) ?? 0) + 1))
      state.affected[0] = Math.max(state.affected[0], hit.a.size / a.triangles)
      state.affected[1] = Math.max(state.affected[1], hit.b.size / b.triangles)
      if (this.lastFrame.get(key) !== frame - 1) {
        const cause: SurfaceCause = state.kind === 'deeper-than-rest'
          ? { cause: 'authored-overlap', reason: 'the triangles cross at rest and cross deeper here', evidence: { beyondRest: hit.depth } }
          : this.judge.judge({ a, b, triangleA: hit.triA, triangleB: hit.triB, point: hit.point, pose, previous: this.previous })
        state.onsets.set(frame, { triangles: [this.parts.original[hit.triA], this.parts.original[hit.triB]], point: hit.point, cause })
      }
      this.lastFrame.set(key, frame)
    }
    this.hitsNow = [...hits].map(([key, hit]) => {
      const state = this.cases.get(key)!
      return { check: state.check, kind: state.kind, a: this.parts.parts[state.a].name, b: this.parts.parts[state.b].name, depth: hit.depth }
    })
    this.previous = { skin: Float64Array.from(pose.skin), joints: Float64Array.from(pose.joints) }
    this.sampled++
  }

  /** The cases that crossed in the last sampled frame, so a replay can compare contact frame by frame. */
  frameHits(): readonly SurfaceFrameHit[] {
    return this.hitsNow
  }

  /** Whether clothing triangle `t` is worn by the arm whose part triangle `arm` belongs to; skin is never worn. */
  private wornBy(arm: number, t: number): boolean {
    const part = this.parts.parts[this.parts.partOf[arm]]
    return part.side !== null && ARM_SIDE_KINDS.has(part.kind) && CLOTHING_KINDS.has(this.parts.parts[this.parts.partOf[t]].kind) && (this.parts.worn[t] & (part.side === 'left' ? 1 : 2)) !== 0
  }

  /** Every crossing pair of tested triangles in a pose, each once with `i < j`, that a check tests. */
  private crossings(pose: ClearancePose, found: (i: number, j: number, depth: number, point: Float64Array) => void): void {
    const { parts, world: v, box, cellSize: h, grid, partBox } = this
    const { welded, triangles } = parts
    skinVertices(parts.bind, parts.skinIndex, parts.skinWeight, pose.skin, v)
    grid.clear()
    for (let part = 0; part < this.partTriangles.length; part++) {
      partBox.fill(Infinity, part * 6, part * 6 + 3)
      partBox.fill(-Infinity, part * 6 + 3, part * 6 + 6)
    }
    for (let part = 0; part < this.partTriangles.length; part++) {
      for (const t of this.partTriangles[part]) {
        const a = triangles[t * 3] * 3
        const b = triangles[t * 3 + 1] * 3
        const c = triangles[t * 3 + 2] * 3
        let finite = true
        for (let axis = 0; axis < 3; axis++) {
          const lo = Math.min(v[a + axis], v[b + axis], v[c + axis])
          const hi = Math.max(v[a + axis], v[b + axis], v[c + axis])
          box[t * 6 + axis] = lo
          box[t * 6 + 3 + axis] = hi
          finite &&= Number.isFinite(lo) && Number.isFinite(hi)
          partBox[part * 6 + axis] = Math.min(partBox[part * 6 + axis], lo)
          partBox[part * 6 + 3 + axis] = Math.max(partBox[part * 6 + 3 + axis], hi)
        }
        if (!finite) {
          box[t * 6] = Number.NaN
          continue
        }
        const x1 = cell(box[t * 6 + 3], h)
        const y1 = cell(box[t * 6 + 4], h)
        const z1 = cell(box[t * 6 + 5], h)
        for (let x = cell(box[t * 6], h); x <= x1; x++) {
          for (let y = cell(box[t * 6 + 1], h); y <= y1; y++) {
            for (let z = cell(box[t * 6 + 2], h); z <= z1; z++)
              grid.insert(x, y, z, part, t)
          }
        }
      }
    }
    for (const [first, second] of this.partPairs) {
      // Walk the smaller part's triangles through the larger part's cells.
      const [p, q] = this.partTriangles[first].length <= this.partTriangles[second].length ? [first, second] : [second, first]
      if (!boxesOverlap(partBox, p, partBox, q))
        continue
      for (const i of this.partTriangles[p]) {
        if (Number.isNaN(box[i * 6]) || !boxesOverlap(box, i, partBox, q))
          continue
        const x1 = cell(box[i * 6 + 3], h)
        const y1 = cell(box[i * 6 + 4], h)
        const z1 = cell(box[i * 6 + 5], h)
        for (let x = cell(box[i * 6], h); x <= x1; x++) {
          for (let y = cell(box[i * 6 + 1], h); y <= y1; y++) {
            for (let z = cell(box[i * 6 + 2], h); z <= z1; z++) {
              for (let entry = grid.first(x, y, z, q); entry >= 0; entry = grid.next[entry]) {
                const j = grid.triangle[entry]
                if (!boxesOverlap(box, i, box, j))
                  continue
                // Tested once: in the cell holding the low corner of the boxes' overlap.
                if (cell(Math.max(box[i * 6], box[j * 6]), h) !== x || cell(Math.max(box[i * 6 + 1], box[j * 6 + 1]), h) !== y || cell(Math.max(box[i * 6 + 2], box[j * 6 + 2]), h) !== z)
                  continue
                if (this.wornBy(i, j) || this.wornBy(j, i))
                  continue
                let adjacent = false
                for (let m = 0; m < 3 && !adjacent; m++) {
                  for (let n = 0; n < 3 && !adjacent; n++)
                    adjacent = welded[triangles[i * 3 + m]] === welded[triangles[j * 3 + n]]
                }
                if (adjacent)
                  continue
                // The lower triangle first, so the crossing point does not depend on which part was walked.
                const [lower, upper] = i < j ? [i, j] : [j, i]
                const depth = triangleCrossing(v, triangles[lower * 3] * 3, triangles[lower * 3 + 1] * 3, triangles[lower * 3 + 2] * 3, triangles[upper * 3] * 3, triangles[upper * 3 + 1] * 3, triangles[upper * 3 + 2] * 3, this.point)
                if (depth >= 0)
                  found(lower, upper, depth, this.point)
              }
            }
          }
        }
      }
    }
  }

  /** The result; `clip(frame)`: the sides whose arm a clip owned in a scored frame, as the run recorded it. */
  finish(clip: (frame: number) => Record<Side, boolean> = CLIP_NONE): SurfaceContactResult {
    const { parts } = this
    const frames = this.sampled
    const cases = [...this.cases.values()].map(state => this.caseOf(state, frames, clip))
    cases.sort((x, y) => SURFACE_CHECKS.indexOf(x.check) - SURFACE_CHECKS.indexOf(y.check) || (x.kind === y.kind ? 0 : x.kind === 'crossing' ? -1 : 1) || y.longest.seconds - x.longest.seconds || y.frames - x.frames || x.a.part.localeCompare(y.a.part) || x.b.part.localeCompare(y.b.part))
    const count = parts.parts.length
    const checks = Object.fromEntries(SURFACE_CHECKS.map((check, index) => {
      const [first, second] = CHECK_KINDS[check]
      const sum = (kinds: readonly SurfaceKind[]) => parts.parts.filter(part => kinds.includes(part.kind)).reduce((total, part) => total + part.triangles, 0)
      const pairs = this.partPairs.filter(([a, b]) => this.checkOf[a * count + b] === index).length
      const sets = this.frameSets[check]
      const result: SurfaceCheckResult = {
        status: pairs > 0 ? 'measured' : 'absent',
        triangles: [sum(first), sum(second)],
        pairs,
        crossedFrames: sets.crossed.size,
        share: sets.crossed.size / Math.max(1, frames),
        deeperFrames: sets.deeper.size,
        sparedFrames: sets.spared.size,
      }
      return [check, result]
    })) as Record<SurfaceCheck, SurfaceCheckResult>
    return {
      frames,
      cellSize: this.cellSize,
      parts: parts.parts,
      untested: parts.untested,
      worn: { left: parts.worn.filter(bits => bits & 1).length, right: parts.worn.filter(bits => bits & 2).length },
      rest: { frames: this.restFrames, pairs: this.restPairs.size },
      checks,
      cases,
    }
  }

  private caseOf(state: CaseState, total: number, clip: (frame: number) => Record<Side, boolean>): SurfaceCase {
    const { parts } = this
    const a = parts.parts[state.a]
    const b = parts.parts[state.b]
    const owned = state.frames.map(frame => [a, b].some(part => part.side !== null && ARM_SIDE_KINDS.has(part.kind) && clip(frame)[part.side]))
    const intervals: SurfaceInterval[] = []
    let start = 0
    for (let i = 0; i < state.frames.length; i++) {
      if (i + 1 < state.frames.length && state.frames[i + 1] === state.frames[i] + 1)
        continue
      const first = state.frames[start]
      intervals.push({
        from: first / 60,
        to: state.frames[i] / 60,
        seconds: (i + 1 - start) / 60,
        peakDepth: Math.max(...state.depths.slice(start, i + 1)),
        clipFrames: owned.slice(start, i + 1).filter(Boolean).length,
        onset: state.onsets.get(first)!,
      })
      start = i + 1
    }
    const deepestIndex = state.depths.reduce((best, depth, i) => depth > state.depths[best] ? i : best, 0)
    const causes: Partial<Record<SurfaceCauseKind, number>> = {}
    intervals.forEach(interval => causes[interval.onset.cause.cause] = (causes[interval.onset.cause.cause] ?? 0) + 1)
    const listed = (frames: Map<number, number>) => [...frames].sort((x, y) => y[1] - x[1] || parts.original[x[0]] - parts.original[y[0]]).slice(0, TRIANGLE_LIST).map(([t, count]) => ({
      triangle: parts.original[t],
      material: parts.materialNames[parts.materials[t]] ?? `material-${parts.materials[t]}`,
      frames: count,
    }))
    return {
      check: state.check,
      kind: state.kind,
      a: { part: a.name, side: a.side },
      b: { part: b.name, side: b.side },
      frames: state.frames.length,
      share: state.frames.length / Math.max(1, total),
      clipFrames: owned.filter(Boolean).length,
      first: state.frames[0] / 60,
      deepest: { depth: state.depths[deepestIndex], at: state.frames[deepestIndex] / 60 },
      longest: intervals.reduce((best, interval) => interval.seconds > best.seconds ? interval : best),
      intervals,
      causes,
      affected: { a: state.affected[0], b: state.affected[1] },
      triangles: { a: listed(state.triangleFrames[0]), b: listed(state.triangleFrames[1]), totalA: state.triangleFrames[0].size, totalB: state.triangleFrames[1].size },
    }
  }
}

/** The grid cell holding coordinate `value`, clamped to 4095 cells either side of the origin so a key stays exact. */
function cell(value: number, size: number): number {
  return Math.max(-4095, Math.min(4095, Math.floor(value / size)))
}

/** Whether box `i` of `a` and box `j` of `b` (six numbers each, low corner first) overlap. */
function boxesOverlap(a: Float64Array, i: number, b: Float64Array, j: number): boolean {
  return a[i * 6] <= b[j * 6 + 3] && b[j * 6] <= a[i * 6 + 3]
    && a[i * 6 + 1] <= b[j * 6 + 4] && b[j * 6 + 1] <= a[i * 6 + 4]
    && a[i * 6 + 2] <= b[j * 6 + 5] && b[j * 6 + 2] <= a[i * 6 + 5]
}

/**
 * The triangles of each part in each grid cell, rebuilt every frame without allocating: an open-addressed table from a
 * cell and part to the first of a linked list of entries.
 */
class CellGrid {
  private keys: Float64Array
  private heads: Int32Array
  private mask: number
  triangle: Int32Array
  next: Int32Array
  private entries = 0
  private used = 0

  constructor(capacity: number) {
    const size = 2 ** Math.ceil(Math.log2(Math.max(capacity * 2, 1024)))
    this.keys = new Float64Array(size)
    this.heads = new Int32Array(size)
    this.mask = size - 1
    this.triangle = new Int32Array(capacity)
    this.next = new Int32Array(capacity)
  }

  clear(): void {
    this.keys.fill(-1)
    this.entries = 0
    this.used = 0
  }

  private slot(x: number, y: number, z: number, part: number, create: boolean): number {
    const key = (((x + 4096) * 8192 + (y + 4096)) * 8192 + (z + 4096)) * 256 + part
    let slot = (Math.imul(x, 73856093) ^ Math.imul(y, 19349663) ^ Math.imul(z, 83492791) ^ Math.imul(part, 2654435761)) & this.mask
    while (this.keys[slot] !== -1 && this.keys[slot] !== key)
      slot = (slot + 1) & this.mask
    if (this.keys[slot] === -1) {
      if (!create)
        return -1
      this.keys[slot] = key
      this.heads[slot] = -1
      this.used++
    }
    return slot
  }

  insert(x: number, y: number, z: number, part: number, triangle: number): void {
    if (this.entries === this.triangle.length) {
      this.triangle = grow(this.triangle)
      this.next = grow(this.next)
    }
    if (this.used * 2 >= this.keys.length)
      this.rehash()
    const slot = this.slot(x, y, z, part, true)
    this.triangle[this.entries] = triangle
    this.next[this.entries] = this.heads[slot]
    this.heads[slot] = this.entries++
  }

  first(x: number, y: number, z: number, part: number): number {
    const slot = this.slot(x, y, z, part, false)
    return slot < 0 ? -1 : this.heads[slot]
  }

  /** Doubles the table, keeping every cell's list. */
  private rehash(): void {
    const { keys, heads } = this
    this.keys = new Float64Array(keys.length * 2).fill(-1)
    this.heads = new Int32Array(keys.length * 2)
    this.mask = this.keys.length - 1
    this.used = 0
    for (let old = 0; old < keys.length; old++) {
      if (keys[old] === -1)
        continue
      let key = keys[old]
      const part = key % 256
      key = (key - part) / 256
      const z = key % 8192 - 4096
      key = (key - z - 4096) / 8192
      const y = key % 8192 - 4096
      const x = (key - y - 4096) / 8192 - 4096
      this.heads[this.slot(x, y, z, part, true)] = heads[old]
    }
  }
}

function grow(values: Int32Array): Int32Array {
  const bigger = new Int32Array(values.length * 2)
  bigger.set(values)
  return bigger
}
