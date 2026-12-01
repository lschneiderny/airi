import type { FeatureId } from './features'
import type { FingerTrack } from './read'

import { FEATURE_IDS, findMoves, handFeatures, handSignals, MOVE, quantile } from './features'
import { HAND_JOINTS, HAND_SIDES } from './read'

export const FINGER_MODEL_VERSION = 1

/** How many rest shapes the fit clusters, and how many synergies it keeps. */
export const REST_SHAPES = 5
export const SYNERGIES = 3
/** A rest frame: the fingers still (`MOVE.still`) and the wrist slower than this, arm lengths per second. */
const REST_WRIST = 0.05
/** Every this many frames feeds the clusters and the synergies; neighbouring frames repeat each other. */
const SUBSAMPLE = 6

export interface FingerTake {
  /** The take's file name. */
  readonly id: string
  readonly style: string
  readonly sha256: string
  readonly track: FingerTrack
}

export interface StyleTiming {
  readonly movesPerMinute: number
  /** Natural log of the time between moves, seconds: mean and standard deviation. */
  readonly holdLogMean: number
  readonly holdLogSd: number
  readonly moveSeconds: number
  readonly moveSize: number
  readonly moveSizeP90: number
}

export interface FingerModel {
  readonly kind: 'finger-model'
  readonly version: number
  readonly joints: readonly string[]
  readonly source: { readonly gitSha: string, readonly takes: readonly { readonly id: string, readonly style: string, readonly sha256: string }[] }
  /** Per style, each feature over its takes' hands: 10th, 50th and 90th percentile. */
  readonly styles: Readonly<Record<string, { readonly hands: number, readonly bands: Readonly<Record<FeatureId, readonly [number, number, number]>> }>>
  /** Rest shapes (`HAND_JOINTS`, degrees), their share of all rest frames, and their share within each style. */
  readonly rest: { readonly shapes: readonly (readonly number[])[], readonly weights: readonly number[], readonly styleWeights: Readonly<Record<string, readonly number[]>> }
  /** Principal components of the hand's joints over every frame: mean, unit components, their standard deviations and share of variance. */
  readonly synergies: { readonly mean: readonly number[], readonly components: readonly (readonly number[])[], readonly sd: readonly number[], readonly explained: readonly number[] }
  readonly timing: Readonly<Record<string, StyleTiming>>
}

/** Mulberry32: a seeded stream, so the fit is reproducible. */
function stream(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6D2B79F5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const distance2 = (a: readonly number[], b: readonly number[]) => a.reduce((sum, v, i) => sum + (v - b[i]) ** 2, 0)

/** k-means with k-means++ seeding from a fixed seed; returns the centres and each point's cluster. */
export function kMeans(points: readonly (readonly number[])[], k: number, seed = 1, iterations = 60): { centres: number[][], labels: Int32Array } {
  const random = stream(seed)
  const centres: number[][] = [[...points[Math.floor(random() * points.length)]]]
  while (centres.length < k) {
    const weights = points.map(p => Math.min(...centres.map(c => distance2(p, c))))
    let pick = random() * weights.reduce((a, b) => a + b, 0)
    let index = 0
    while (index < points.length - 1 && pick > weights[index]) {
      pick -= weights[index]
      index++
    }
    centres.push([...points[index]])
  }
  const labels = new Int32Array(points.length)
  for (let iteration = 0; iteration < iterations; iteration++) {
    let changed = false
    points.forEach((p, i) => {
      let best = 0
      for (let c = 1; c < k; c++) {
        if (distance2(p, centres[c]) < distance2(p, centres[best]))
          best = c
      }
      if (labels[i] !== best || iteration === 0) {
        changed ||= labels[i] !== best
        labels[i] = best
      }
    })
    for (let c = 0; c < k; c++) {
      const members = points.filter((_, i) => labels[i] === c)
      if (members.length)
        centres[c] = centres[c].map((_, j) => members.reduce((sum, m) => sum + m[j], 0) / members.length)
    }
    if (!changed && iteration > 0)
      break
  }
  return { centres, labels }
}

/** Eigen-decomposition of a symmetric matrix by cyclic Jacobi rotations; eigenpairs sorted by falling eigenvalue. */
export function symmetricEigen(matrix: readonly (readonly number[])[]): { values: number[], vectors: number[][] } {
  const n = matrix.length
  const a = matrix.map(row => [...row])
  const v: number[][] = Array.from({ length: n }, (_, i) => Array.from({ length: n }, (_, j) => (i === j ? 1 : 0)))
  for (let sweep = 0; sweep < 100; sweep++) {
    let off = 0
    for (let p = 0; p < n; p++) {
      for (let q = p + 1; q < n; q++)
        off += a[p][q] ** 2
    }
    if (off < 1e-18)
      break
    for (let p = 0; p < n; p++) {
      for (let q = p + 1; q < n; q++) {
        if (Math.abs(a[p][q]) < 1e-30)
          continue
        const theta = (a[q][q] - a[p][p]) / (2 * a[p][q])
        const t = Math.sign(theta || 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1))
        const c = 1 / Math.sqrt(t * t + 1)
        const s = t * c
        for (let k = 0; k < n; k++) {
          const akp = a[k][p]
          const akq = a[k][q]
          a[k][p] = c * akp - s * akq
          a[k][q] = s * akp + c * akq
        }
        for (let k = 0; k < n; k++) {
          const apk = a[p][k]
          const aqk = a[q][k]
          a[p][k] = c * apk - s * aqk
          a[q][k] = s * apk + c * aqk
        }
        for (let k = 0; k < n; k++) {
          const vkp = v[k][p]
          const vkq = v[k][q]
          v[k][p] = c * vkp - s * vkq
          v[k][q] = s * vkp + c * vkq
        }
      }
    }
  }
  const order = Array.from({ length: n }, (_, i) => i).sort((x, y) => a[y][y] - a[x][x])
  return { values: order.map(i => a[i][i]), vectors: order.map(i => v.map(row => row[i])) }
}

const round = (x: number, digits = 3) => Number.isFinite(x) ? Number(x.toFixed(digits)) : x

/** One hand's frames, `HAND_JOINTS` long, every `SUBSAMPLE`th, with a finite spread; `rest` keeps only rest frames. */
function framesOf(take: FingerTake, rest: boolean): number[][] {
  const out: number[][] = []
  const width = HAND_JOINTS.length
  for (const side of HAND_SIDES) {
    const hand = take.track.hands[side]
    const { speed, wrist } = handSignals(hand, take.track.frames, take.track.hz)
    for (let f = 0; f < take.track.frames; f += SUBSAMPLE) {
      if (rest && (speed[f] >= MOVE.still || wrist[f] >= REST_WRIST))
        continue
      const row = Array.from(hand.joints.subarray(f * width, (f + 1) * width))
      if (row.every(Number.isFinite))
        out.push(row)
    }
  }
  return out
}

/**
 * Fits the finger model from capture takes: each style's feature bands, the rest shapes, the synergies and each style's
 * move timing. Deterministic for the same takes.
 */
export function fitFingers(takes: readonly FingerTake[], gitSha: string): FingerModel {
  const styles = [...new Set(takes.map(t => t.style))].sort()
  const perStyle: FingerModel['styles'][string][] = []
  const timing: Record<string, StyleTiming> = {}
  for (const style of styles) {
    const hands = takes.filter(t => t.style === style).flatMap(t => HAND_SIDES.map(side => ({ hand: t.track.hands[side], frames: t.track.frames, hz: t.track.hz })))
    const features = hands.map(h => handFeatures(h.hand, h.frames, h.hz))
    const bands = Object.fromEntries(FEATURE_IDS.map(id => [id, [0.1, 0.5, 0.9].map(q => round(quantile(features.map(f => f[id]), q))) as [number, number, number]])) as Record<FeatureId, [number, number, number]>
    perStyle.push({ hands: hands.length, bands })
    const holds: number[] = []
    const seconds: number[] = []
    const sizes: number[] = []
    let moveCount = 0
    let minutes = 0
    for (const h of hands) {
      const { flex, speed } = handSignals(h.hand, h.frames, h.hz)
      const moves = findMoves(speed, flex, h.hz)
      moveCount += moves.length
      minutes += h.frames / h.hz / 60
      holds.push(...moves.slice(1).map((m, i) => (m.start - moves[i].end) / h.hz))
      seconds.push(...moves.map(m => (m.end - m.start) / h.hz))
      sizes.push(...moves.map(m => m.size))
    }
    const logs = holds.filter(h => h > 0).map(Math.log)
    const mean = logs.reduce((a, b) => a + b, 0) / Math.max(1, logs.length)
    timing[style] = {
      movesPerMinute: round(moveCount / minutes),
      holdLogMean: round(mean),
      holdLogSd: round(Math.sqrt(logs.reduce((a, b) => a + (b - mean) ** 2, 0) / Math.max(1, logs.length - 1))),
      moveSeconds: round(quantile(seconds, 0.5)),
      moveSize: round(quantile(sizes, 0.5)),
      moveSizeP90: round(quantile(sizes, 0.9)),
    }
  }

  const restRows = takes.map(take => ({ style: take.style, rows: framesOf(take, true) }))
  const points = restRows.flatMap(r => r.rows)
  const { centres, labels } = kMeans(points, REST_SHAPES)
  const order = centres.map((_, i) => i).sort((a, b) => centres[a].slice(0, 8).reduce((s, v) => s + v, 0) - centres[b].slice(0, 8).reduce((s, v) => s + v, 0))
  const rank = new Int32Array(REST_SHAPES)
  order.forEach((c, i) => {
    rank[c] = i
  })
  const counts = (from: number, to: number) => {
    const n = Array.from<number>({ length: REST_SHAPES }).fill(0)
    for (let i = from; i < to; i++)
      n[rank[labels[i]]]++
    const total = Math.max(1, to - from)
    return n.map(x => round(x / total))
  }
  const styleWeights: Record<string, number[]> = {}
  let offset = 0
  const ranges: Record<string, [number, number][]> = {}
  for (const r of restRows) {
    (ranges[r.style] ??= []).push([offset, offset + r.rows.length])
    offset += r.rows.length
  }
  for (const style of styles) {
    const n = Array.from<number>({ length: REST_SHAPES }).fill(0)
    let total = 0
    for (const [from, to] of ranges[style] ?? []) {
      for (let i = from; i < to; i++) {
        n[rank[labels[i]]]++
        total++
      }
    }
    styleWeights[style] = n.map(x => round(x / Math.max(1, total)))
  }

  const all = takes.flatMap(take => framesOf(take, false))
  const width = HAND_JOINTS.length
  const mean = Array.from({ length: width }, (_, j) => all.reduce((s, row) => s + row[j], 0) / all.length)
  const covariance = Array.from({ length: width }, (_, i) => Array.from({ length: width }, (_, j) =>
    all.reduce((s, row) => s + (row[i] - mean[i]) * (row[j] - mean[j]), 0) / (all.length - 1)))
  const { values, vectors } = symmetricEigen(covariance)
  const total = values.reduce((a, b) => a + Math.max(0, b), 0)
  // A component's sign is arbitrary; each is turned so that it closes the hand (its flexions sum positive).
  const components = vectors.slice(0, SYNERGIES).map(v => (v.slice(0, 8).reduce((a, b) => a + b, 0) < 0 ? v.map(x => -x) : v))

  return {
    kind: 'finger-model',
    version: FINGER_MODEL_VERSION,
    joints: HAND_JOINTS,
    source: { gitSha, takes: takes.map(t => ({ id: t.id, style: t.style, sha256: t.sha256 })) },
    styles: Object.fromEntries(styles.map((style, i) => [style, perStyle[i]])),
    rest: { shapes: order.map(c => centres[c].map(x => round(x, 2))), weights: counts(0, points.length), styleWeights },
    synergies: {
      mean: mean.map(x => round(x, 2)),
      components: components.map(v => v.map(x => round(x, 4))),
      sd: values.slice(0, SYNERGIES).map(x => round(Math.sqrt(Math.max(0, x)), 2)),
      explained: values.slice(0, SYNERGIES).map(x => round(Math.max(0, x) / total)),
    },
    timing,
  }
}
