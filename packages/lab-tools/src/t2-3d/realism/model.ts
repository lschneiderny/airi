import type { FeatureGroup, FeatureWindow } from './features'
import type { Matrix } from './linear'

import { FEATURES } from './features'
import { covariance, frechet, inverse, meanVector } from './linear'

/**
 * Version 2 cuts the 100STYLE takes of the idle and walk classes to the dataset's frame cuts (`CUT_RULE`); version 1
 * read each Geno retarget whole, T-poses and walks on and off included.
 */
export const REALISM_MODEL_VERSION = 2

/** How the realism fit cuts a 100STYLE take, as each model file records it with every take's share. */
export const CUT_RULE = 'A 100STYLE take is read inside the dataset\'s Frame_Cuts.csv range for its kind (ID_START to ID_STOP for a stand, FW_START to FW_STOP for a walk), START inclusive and STOP exclusive, as the gate reads its 100style clips. Inside every idle range the pelvis moves under 0.1 leg lengths a second in at least 99 % of frames; outside it the actor holds a T-pose or walks on and off.'

export interface CutTake {
  readonly clip: string
  /** The source take's frames, and the kept range of them: START inclusive, STOP exclusive. */
  readonly sourceFrames: number
  readonly start: number
  readonly stop: number
  /** (stop - start) / sourceFrames. */
  readonly kept: number
}

/** Ridge added to the standardised covariance before inverting it for window distances; features correlate strongly. */
const SHRINK = 0.1
/**
 * A held-out take shorter than this many windows (8 windows of 4 s at a 2 s hop, about 18 s) is too short to fit its own Gaussian, so it gives no baseline
 * distance. A class with fewer than two such takes keeps only its window baseline: the 100STYLE stands, cut to the
 * standing part, last 7 to 24 s.
 */
const MIN_TAKE_WINDOWS = 8

export interface GroupModel {
  /** Indices into `FEATURES`. */
  readonly features: readonly number[]
  readonly covariance: Matrix
  readonly precision: Matrix
  /** Held-out human takes against the fit: each take's Fréchet distance, ascending; empty without two takes of 8 windows. A run is one take. */
  readonly baselineFrechet: readonly number[]
  /** Held-out human windows' distance to the fit: P50 and P95. */
  readonly baselineWindow: { readonly p50: number, readonly p95: number }
}

export interface ClassModel {
  readonly fitWindows: number
  readonly heldoutWindows: number
  readonly fitClips: readonly string[]
  readonly heldoutClips: readonly string[]
  /** Raw feature means and standard deviations of the fitting windows; every distance is read in these units. */
  readonly mean: readonly number[]
  readonly sd: readonly number[]
  /** P5 and P95 of each feature over the fitting windows, raw units. */
  readonly p5: readonly number[]
  readonly p95: readonly number[]
  readonly groups: Readonly<Record<FeatureGroup, GroupModel>>
}

export interface RealismModel {
  readonly kind: 'realism-model'
  readonly version: typeof REALISM_MODEL_VERSION
  readonly features: readonly string[]
  readonly windowSeconds: number
  readonly hopSeconds: number
  readonly source: { readonly gitSha: string | null, readonly manifestSha256: string, readonly cuts: { readonly rule: string, readonly takes: readonly CutTake[] } }
  readonly classes: Readonly<Record<string, ClassModel>>
}

function quantile(values: readonly number[], p: number) {
  const sorted = [...values].sort((a, b) => a - b)
  const at = p * (sorted.length - 1)
  const low = Math.floor(at)
  return sorted[low] + (sorted[Math.min(low + 1, sorted.length - 1)] - sorted[low]) * (at - low)
}

function standardise(rows: readonly (readonly number[])[], mean: readonly number[], sd: readonly number[], features: readonly number[]): number[][] {
  return rows.map(row => features.map(i => (row[i] - mean[i]) / sd[i]))
}

function mahalanobis(z: readonly number[], mu: readonly number[], precision: Matrix): number {
  const d = z.map((value, i) => value - mu[i])
  return Math.sqrt(Math.max(0, d.reduce((sum, di, i) => sum + di * precision[i].reduce((s, p, j) => s + p * d[j], 0), 0)))
}

const shrunk = (m: Matrix) => m.map((row, i) => row.map((value, j) => value * (1 - SHRINK) + (i === j ? SHRINK : 0)))

/**
 * Fits one class from human windows. The fitting windows set the feature units and the Gaussian of each group; the
 * held-out windows, from clips the fit never saw, measure how far unseen human motion already sits, which is the scale
 * every distance of a character run is read against.
 */
export function fitClass(fit: readonly FeatureWindow[], heldout: readonly (readonly FeatureWindow[])[], clips: { fit: string[], heldout: string[] }): ClassModel {
  const long = heldout.filter(take => take.length >= MIN_TAKE_WINDOWS)
  const takes = long.length >= 2 ? long : []
  if (fit.length < 2 * FEATURES.length || heldout.flat().length < 2)
    throw new Error(`Too few windows to fit: ${fit.length} fitting (need ${2 * FEATURES.length}), ${heldout.flat().length} held-out (need 2)`)
  const rows = fit.map(w => w.values)
  const all = FEATURES.map((_, i) => i)
  const mean = meanVector(rows)
  // A constant feature would divide by 0; its spread is read as 1 unit of its own scale.
  const sd = all.map(i => Math.sqrt(covariance(rows.map(r => [r[i]]))[0][0]) || 1)
  const fitGroup = (group: FeatureGroup): GroupModel => {
    const features = all.filter(i => FEATURES[i].group === group)
    const z = standardise(rows, mean, sd, features)
    const mu = meanVector(z)
    const cov = covariance(z)
    const precision = inverse(shrunk(cov))
    const frechets = takes.map((take) => {
      const z = standardise(take.map(w => w.values), mean, sd, features)
      return frechet(mu, cov, meanVector(z), covariance(z))
    })
    const distances = standardise(heldout.flat().map(w => w.values), mean, sd, features).map(row => mahalanobis(row, mu, precision))
    return {
      features,
      covariance: cov,
      precision,
      baselineFrechet: [...frechets].sort((a, b) => a - b),
      baselineWindow: { p50: quantile(distances, 0.5), p95: quantile(distances, 0.95) },
    }
  }
  const groups = { amount: fitGroup('amount'), manner: fitGroup('manner') }
  return {
    fitWindows: fit.length,
    heldoutWindows: heldout.flat().length,
    fitClips: clips.fit,
    heldoutClips: clips.heldout,
    mean,
    sd,
    p5: all.map(i => quantile(rows.map(r => r[i]), 0.05)),
    p95: all.map(i => quantile(rows.map(r => r[i]), 0.95)),
    groups,
  }
}

export interface FeatureReading {
  readonly id: string
  readonly group: FeatureGroup
  /** The run's mean, raw units. */
  readonly value: number
  /** The run's mean in fitting standard deviations from the human mean. */
  readonly z: number
  /** Share of the run's windows outside the human P5 to P95. */
  readonly outside: number
}

export interface GroupReading {
  readonly frechet: number
  /** Share of held-out human takes that sit closer to the fit than the run: 1 means farther than every one of them. Null without a take baseline. */
  readonly beyond: number | null
  /** The Fréchet distance over the median held-out human take's. Null without a take baseline. */
  readonly ratio: number | null
  readonly baseline: { readonly p50: number | null, readonly max: number | null, readonly takes: number }
  /** Windows farthest from the human fit, most distant first, with the features that push each one out. */
  readonly farthest: readonly { readonly start: number, readonly distance: number, readonly drivers: readonly string[] }[]
  /** Share of windows farther than the held-out human P95 window. */
  readonly outlying: number
}

export interface RealismReading {
  readonly windows: number
  readonly features: readonly FeatureReading[]
  readonly groups: Readonly<Record<FeatureGroup, GroupReading>>
}

/** Windows listed per group as the farthest. */
const FARTHEST = 5
/** Features named as drivers of a far window. */
const DRIVERS = 3

/** Reads windows of one or more runs of a class against its fitted model. Report only: nothing here passes or fails. */
export function readRealism(model: ClassModel, windows: readonly FeatureWindow[]): RealismReading {
  if (windows.length < 2)
    throw new Error(`Need at least 2 windows (${2 * 2} s of scored motion); got ${windows.length}`)
  const rows = windows.map(w => w.values)
  const features = FEATURES.map((feature, i) => {
    const value = rows.reduce((sum, row) => sum + row[i], 0) / rows.length
    return {
      id: feature.id,
      group: feature.group,
      value,
      z: (value - model.mean[i]) / model.sd[i],
      outside: rows.filter(row => row[i] < model.p5[i] || row[i] > model.p95[i]).length / rows.length,
    }
  })
  const readGroup = (group: FeatureGroup): GroupReading => {
    const g = model.groups[group]
    const z = standardise(rows, model.mean, model.sd, g.features)
    // Standardised by the fit, the fitting windows' mean is the origin.
    const mu = g.features.map(() => 0)
    const value = frechet(mu, g.covariance, meanVector(z), covariance(z))
    const distances = z.map((row, w) => ({
      start: windows[w].start,
      distance: mahalanobis(row, mu, g.precision),
      drivers: g.features.map((f, k) => ({ id: FEATURES[f].id, z: row[k] }))
        .sort((a, b) => Math.abs(b.z) - Math.abs(a.z))
        .slice(0, DRIVERS)
        .map(d => `${d.id} ${d.z >= 0 ? '+' : ''}${d.z.toFixed(1)}`),
    }))
    const takes = g.baselineFrechet
    const p50 = takes.length ? quantile(takes, 0.5) : null
    return {
      frechet: value,
      beyond: takes.length ? takes.filter(take => take < value).length / takes.length : null,
      ratio: p50 === null ? null : value / p50,
      baseline: { p50, max: takes.length ? takes[takes.length - 1] : null, takes: takes.length },
      farthest: [...distances].sort((a, b) => b.distance - a.distance).slice(0, FARTHEST),
      outlying: distances.filter(d => d.distance > g.baselineWindow.p95).length / distances.length,
    }
  }
  return { windows: windows.length, features, groups: { amount: readGroup('amount'), manner: readGroup('manner') } }
}
