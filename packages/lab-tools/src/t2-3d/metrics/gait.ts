import type { MotionTraceBone } from '@proj-airi/motion-driver-humanoid/motion-trace'
import type { MetricResult, PreparedTrace, Span, Vec3 } from '@proj-airi/qa-tools/t2-3d/metrics/types'

import { add, DEG, heading, HZ, laggedCorrelation, mean, median, rotate, sub, unwrap } from '@proj-airi/qa-tools/t2-3d/metrics/math'

import { butterworth } from './filter'
import { jointOnset } from './gaze'
import { episodeResult, result, skipped } from './result'
import { episode, peaks, runs } from './segments'

/** S5: p_b=p_parent+N_parent*restOffset_b (world model units, not joint-local bind axes). */
export function jointPositions(p: PreparedTrace): Readonly<Partial<Record<MotionTraceBone, readonly Vec3[]>>> {
  const positions: Partial<Record<MotionTraceBone, Vec3[]>> = {}
  const rig = p.input.trace.rig
  for (const [i, bone] of rig.bones.entries()) {
    const parent = rig.parents[i]
    const parentBone = rig.bones[parent]
    positions[bone] = p.rootPosition.map((root, t) => {
      if (parent < 0)
        return root
      const q = p.orientations[parentBone]?.[t]
      const position = positions[parentBone]?.[t]
      return q && position ? add(position, rotate(q, rig.restOffsets[i])) : root
    })
  }
  return positions
}

/** Part of the gate formula since gate version 7 (and the walk windows since version 8): changing a value needs a new gate version and a refit of the bands. */
export const GAIT_STEPS = {
  /** Horizontal root speed, L/s, above which she is walking and the path follows her travel; walk windows lie there too (gate version 8). */
  walkingGroundSpeed: 0.2,
  /** Low-pass cutoff of the root's ground velocity that sets the path, Hz, as the yaw is low-passed. */
  pathHz: 0.5,
  /** Low-pass cutoff of each foot's reach, Hz. */
  reachHz: 6,
  /** Frames each way over which a peak's foot must travel to count as a step. */
  plantedFrames: 30,
  /** Ground travel, leg lengths, within plantedFrames each way under which a peak is a planted foot, not a step. */
  plantedTravel: 0.05,
} as const

/**
 * Frames each way over which `gait.armSwingLagMs` searches the forearm's lag behind the upper arm (gate version 8): half
 * a second, under half the shortest human stride, so the positive lobe it takes is the nearest one. A walking span
 * shorter than four times it is not read, so the overlap at the search edge is at least three quarters of the span. Part
 * of the gate formula: a change needs a new gate version and a refit of the bands.
 */
export const ARM_SWING_LAG_FRAMES = 30

export interface GaitFootSteps {
  /** Fore-aft displacement of the foot from the root along the path, leg lengths, low-passed; indexed as walking is. */
  readonly reach: readonly number[]
  /** Heel strikes: in-walking peaks of the reach whose foot moved. */
  readonly heel: readonly number[]
  /** Toe-offs: in-walking troughs of the reach whose foot moved. */
  readonly toe: readonly number[]
  /** In-walking peaks of a foot that stayed put: not steps; walk-form lists them as short or planted steps not judged. */
  readonly planted: { readonly heel: readonly number[], readonly toe: readonly number[] }
}

export interface GaitSteps {
  readonly walking: readonly boolean[]
  readonly walkingSpans: readonly Span[]
  /** The direction of travel at each frame, radians of yaw: the path the reaches run along. */
  readonly path: readonly number[]
  /** Null for a foot whose bone the rig lacks. */
  readonly feet: Readonly<Record<'left' | 'right', GaitFootSteps | null>>
}

/**
 * The gate's and walk-form's step reading. Walking is horizontal root speed above walkingGroundSpeed: the bob of each stride is not
 * travel. Each foot's reach is its fore-aft displacement from the root in leg lengths, low-passed at reachHz. Fore-aft
 * runs along the path, the last direction the root travelled at walkingGroundSpeed: her facing turns away from the path
 * while she arrives or sets off, and along it a trailing foot's displacement peaks a step early, before the foot rolls
 * off. The root is the hips, so its world ground velocity is low-passed at pathHz as the yaw is, which leaves out the
 * sway of each stride; in world axes, so her turning facing does not bend the path. Heel strikes and toe-offs are the
 * reach's peaks and troughs inside walking; a peak comes before contact. A foot that stays put is not stepping: where
 * the path turns at a start, a planted foot's reach peaks too, so a peak whose foot travelled under plantedTravel within
 * plantedFrames each way goes to planted.
 *
 * Part of the gate formula since gate version 7: a change here needs a new gate version and a refit of the bands.
 */
export function gaitSteps(p: PreparedTrace, positions: Readonly<Partial<Record<MotionTraceBone, readonly Vec3[]>>>): GaitSteps {
  const legLength = p.input.trace.rig.legLength
  const walking = p.rootVelocity.map(v => Math.hypot(v[0], v[2]) > GAIT_STEPS.walkingGroundSpeed)
  const walkingSpans = runs(walking)
  const ground = (axis: 0 | 2) => butterworth(p.rootPosition.slice(1).map((r, i) => (r[axis] - p.rootPosition[i][axis]) * HZ / legLength), GAIT_STEPS.pathHz)
  const east = ground(0)
  const north = ground(2)
  let travelled = p.yaw[0]
  const path = p.yaw.map((_, i) => {
    const k = Math.min(i, east.length - 1)
    if (k >= 0 && Math.hypot(east[k], north[k]) > GAIT_STEPS.walkingGroundSpeed)
      travelled = Math.atan2(east[k], north[k])
    return travelled
  })
  const foot = (side: 'left' | 'right'): GaitFootSteps | null => {
    const series = positions[`${side}Foot`]
    if (!series)
      return null
    const reach = butterworth(series.slice(0, walking.length).map((v, i) => heading(sub(v, p.rootPosition[i]), path[i])[2] / legLength), GAIT_STEPS.reachHz)
    const moved = (i: number) => {
      const from = Math.max(0, i - GAIT_STEPS.plantedFrames)
      const to = Math.min(series.length - 1, i + GAIT_STEPS.plantedFrames)
      let most = 0
      for (let k = from; k <= to; k++)
        most = Math.max(most, Math.hypot(series[k][0] - series[from][0], series[k][2] - series[from][2]))
      return most / legLength >= GAIT_STEPS.plantedTravel
    }
    const heelPeaks = peaks(reach, Number.NEGATIVE_INFINITY).filter(i => walking[i])
    const toePeaks = peaks(reach.map(v => -v), Number.NEGATIVE_INFINITY).filter(i => walking[i])
    return {
      reach,
      heel: heelPeaks.filter(moved),
      toe: toePeaks.filter(moved),
      planted: { heel: heelPeaks.filter(i => !moved(i)), toe: toePeaks.filter(i => !moved(i)) },
    }
  }
  return { walking, walkingSpans, path, feet: { left: foot('left'), right: foot('right') } }
}

/** S5 specified P95/P5 use linear interpolation of sorted samples, no fitted percentile choice. */
function percentile(x: readonly number[], fraction: number): number {
  const a = [...x].sort((a, b) => a - b)
  const index = fraction * (a.length - 1)
  const low = Math.floor(index)
  return a[low] + (index - low) * (a[Math.ceil(index)] - a[low])
}

/**
 * S5 / 10.4: heel strikes and toe-offs from gaitSteps (along the path, horizontal walking speed, planted feet left out).
 * twist amplitude=.5*(P95-P5), degrees; chestCounter=Pearson(hips,chest), correlation.
 * armSwingLag=median lag of the largest signed r within +/-500 ms (gate version 8; |r| within +/-250 ms before), ms;
 * foot pitch=asin((Nfoot*Z).y), degrees.
 */
export function gaitMetrics(p: PreparedTrace): MetricResult[] {
  const positions = jointPositions(p)
  const { walking, walkingSpans, feet } = gaitSteps(p, positions)
  const steps = (['left', 'right'] as const).map(side => ({ side, heel: feet[side]?.heel ?? [], toe: feet[side]?.toe ?? [] }))
  const intervals = steps.map(s => walkingSpans.flatMap((span) => {
    const heel = s.heel.filter(i => i >= span.start && i < span.end)
    return heel.slice(1).map((v, i) => (v - heel[i]) / HZ)
  }))
  const strides = intervals.flat()
  const count = Math.max(...intervals.map(s => s.length))
  const ids = ['pelvisTwistDeg', 'chestCounter', 'armSwingLagMs', 'heelStrikePitchDeg', 'toeOffPitchDeg'] as const
  const unit = (k: typeof ids[number]) => k.endsWith('Deg') ? 'deg' : k.endsWith('Ms') ? 'ms' : 'correlation'
  const metrics: MetricResult[] = []
  if (!positions.leftFoot && !positions.rightFoot) {
    metrics.push(...ids.map(k => skipped(`gait.${k}`, unit(k), 'trace', 'foot-bones-absent')))
  }
  else if (count < 10) {
    metrics.push(...ids.map(k => skipped(`gait.${k}`, unit(k), 'trace', 'insufficient-strides')))
  }
  else {
    const fs = 1 / mean(strides)
    const yawT = butterworth(p.yaw.slice(0, walking.length), 0.4 * fs)
    const twist = (bone: 'hips' | 'chest') => {
      const q = p.orientations[bone]
      if (!q)
        return null
      const angles = unwrap(q.slice(0, walking.length).map((v) => {
        const f = rotate(v, [0, 0, 1])
        return Math.atan2(f[0], f[2])
      }))
      return angles.map((a, i) => a - yawT[i]).filter((_, i) => walking[i])
    }
    const hips = twist('hips')
    const chest = twist('chest')
    metrics.push(hips
      ? result('gait.pelvisTwistDeg', 'deg', 'trace', (percentile(hips, 0.95) - percentile(hips, 0.05)) * DEG / 2)
      : skipped('gait.pelvisTwistDeg', 'deg', 'trace', 'bone-absent hips'))
    metrics.push(hips && chest
      ? result('gait.chestCounter', 'correlation', 'trace', laggedCorrelation(hips, chest, 0)?.zero ?? null)
      : skipped('gait.chestCounter', 'correlation', 'trace', 'bones-absent'))
    const armLags = (['left', 'right'] as const).flatMap((side) => {
      const upper = p.o6[`${side}UpperArm`]
      const lower = p.o6[`${side}LowerArm`]
      return walkingSpans.flatMap((span) => {
        const c = upper && lower && span.end - span.start >= 4 * ARM_SWING_LAG_FRAMES ? laggedCorrelation(upper.slice(span.start, span.end).map(v => v[0]), lower.slice(span.start, span.end).map(v => v[0]), ARM_SWING_LAG_FRAMES, 'positive') : null
        return c ? [c.lag * 1000 / HZ] : []
      })
    })
    metrics.push(!p.o6.leftUpperArm && !p.o6.rightUpperArm
      ? skipped('gait.armSwingLagMs', 'ms', 'trace', 'arm-bones-absent')
      : result('gait.armSwingLagMs', 'ms', 'trace', armLags.length ? median(armLags) : null))
    for (const [key, kind] of [['heelStrikePitchDeg', 'heel'], ['toeOffPitchDeg', 'toe']] as const) {
      const values = steps.flatMap((s) => {
        const q = p.orientations[`${s.side}Foot`]
        return q ? s[kind].map(i => Math.asin(Math.max(-1, Math.min(1, rotate(q[i], [0, 0, 1])[1]))) * DEG) : []
      })
      metrics.push(result(`gait.${key}`, 'deg', 'trace', values.length ? median(values) : null))
    }
  }
  // S5 / 10.3: heading onset minus own relative-head onset, ms, pooled over >=3 turns (>=8 for character statistic).
  const head = p.worldVelocity.head
  if (!head) {
    metrics.push(skipped('gait.headLeadMs', 'ms', 'episode', 'bone-absent head'))
    return metrics
  }
  const turnSpeed = p.yawRate.map(Math.abs)
  const turnValues = peaks(turnSpeed, 0.5).flatMap((peak) => {
    const e = episode(turnSpeed, peak)
    const sign = Math.sign(p.yawRate[peak])
    const speed = head.map((v, i) => Math.max(0, sign * (heading(v, p.yaw[i])[1] - p.yawRate[i])))
    const onset = jointOnset(speed, peak, 0)
    return onset === null ? [] : [{ ...e, value: (e.start - onset) * 1000 / HZ }]
  })
  metrics.push(turnValues.length < 3
    ? { ...skipped('gait.headLeadMs', 'ms', 'episode', 'insufficient-turns'), samples: turnValues }
    : episodeResult(p, 'gait.headLeadMs', 'ms', turnValues))
  return metrics
}
