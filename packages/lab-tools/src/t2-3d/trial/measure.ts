import type { LibraryPose, RigSolveReport } from '@proj-airi/motion-driver-humanoid/library'
import type { Foot, Quat, Vec3 } from '@proj-airi/motion-library'

import type { TrialBody } from './bodies'

import { rotate } from '@proj-airi/motion-library'

const FEET = ['left', 'right'] as const
/** A planted pivot this close to its anchor, across and up, counts as grounded. In leg lengths. */
const GROUNDED_TOLERANCE = 0.01

export interface ContactMeasure {
  /** Planted pivot segments seen: one per foot landing and pivot (heel, flat, ball). */
  segments: number
  /** The largest horizontal distance of a planted pivot from the solver's world anchor, in leg lengths. */
  maxDrift: number
  /** The 95th percentile of the per-frame anchor distance, in leg lengths. */
  p95Drift: number
  /** The largest height of a planted pivot above or below its anchor, in leg lengths. */
  maxHeight: number
  /** When the largest slide happened, scene seconds, which foot and pivot. */
  worst: { time: number, foot: Foot, pivot: string } | null
}

/**
 * Measures where the final bones put each planted pivot, after the format's own frame: MMD grants and physics, VRM
 * constraints and springs, against the world anchor the shared solver held. The pivot is the rig's heel or ball point carried by the final ankle's rotation from rest.
 */
export function createContactMeasure(body: TrialBody) {
  const travel = body.rig.travel
  if (!travel.available)
    throw new Error(`the trial walks, and this rig cannot (${travel.reason})`)
  const { pivots } = travel
  const open: Record<Foot, string | null> = { left: null, right: null }
  const drifts: number[] = []
  let segments = 0
  let maxDrift = 0
  let maxHeight = 0
  let worst: ContactMeasure['worst'] = null
  let maxReach = 0
  let maxDrop = 0
  let maxCorrection = 0
  let worstCorrection: { time: number, foot: Foot, travel: string } | null = null
  // Root continuity on the solved hips: speed, and the largest change of velocity between two frames.
  let previousHips: Vec3 | null = null
  let previousVelocity: Vec3 | null = null
  let maxRootSpeed = 0
  let maxRootJerk = 0
  let worstRoot: { time: number, travel: string } | null = null
  // While waving: how many frames she was also travelling and how many had a planted foot.
  let waveFrames = 0
  let waveTravelling = 0
  let waveGrounded = 0
  let waveMaxDrift = 0

  function pivotPoint(foot: Foot, pivot: 'heel' | 'ball'): Vec3 {
    const { position, turn } = body.ankle(foot)
    const offset = rotate(turn as Quat, pivots[foot][pivot])
    return [position[0] + offset[0], position[1] + offset[1], position[2] + offset[2]]
  }

  function observe(time: number, dt: number, pose: LibraryPose, hips: Vec3, report: RigSolveReport, travel: string, waving: boolean): void {
    const legLength = body.rig.legLength
    if (previousHips) {
      const velocity: Vec3 = [(hips[0] - previousHips[0]) / dt / legLength, (hips[1] - previousHips[1]) / dt / legLength, (hips[2] - previousHips[2]) / dt / legLength]
      maxRootSpeed = Math.max(maxRootSpeed, Math.hypot(...velocity))
      if (previousVelocity) {
        const jerk = Math.hypot(velocity[0] - previousVelocity[0], velocity[1] - previousVelocity[1], velocity[2] - previousVelocity[2])
        if (jerk > maxRootJerk) {
          maxRootJerk = jerk
          worstRoot = { time, travel }
        }
      }
      previousVelocity = velocity
    }
    previousHips = hips
    let frameDrift = 0
    let grounded = false
    for (const foot of FEET) {
      maxReach = Math.max(maxReach, report.reach[foot])
      if (report.correction[foot] > maxCorrection) {
        maxCorrection = report.correction[foot]
        worstCorrection = { time, foot, travel }
      }
      const anchor = report.anchors[foot]
      if (!pose.contacts[foot] || !anchor) {
        open[foot] = null
        continue
      }
      const key = `${pose.contacts[foot]!.id}:${anchor.pivot}`
      if (open[foot] !== key) {
        open[foot] = key
        segments += 1
      }
      const point = pivotPoint(foot, anchor.pivot === 'ball' ? 'ball' : 'heel')
      const drift = Math.hypot(point[0] - anchor.point[0], point[2] - anchor.point[2]) / legLength
      const height = Math.abs(point[1] - anchor.point[1]) / legLength
      if (drift < GROUNDED_TOLERANCE && height < GROUNDED_TOLERANCE)
        grounded = true
      drifts.push(drift)
      frameDrift = Math.max(frameDrift, drift)
      if (drift > maxDrift) {
        maxDrift = drift
        worst = { time, foot, pivot: anchor.pivot }
      }
      maxHeight = Math.max(maxHeight, height)
    }
    maxDrop = Math.max(maxDrop, report.hipsDrop)
    if (waving) {
      waveFrames += 1
      if (travel.startsWith('walk-'))
        waveTravelling += 1
      if (grounded)
        waveGrounded += 1
      waveMaxDrift = Math.max(waveMaxDrift, frameDrift)
    }
  }

  function result() {
    const sorted = [...drifts].sort((a, b) => a - b)
    const contact: ContactMeasure = {
      segments,
      maxDrift,
      p95Drift: sorted.length ? sorted[Math.floor(0.95 * (sorted.length - 1))]! : 0,
      maxHeight,
      worst,
    }
    return {
      contact,
      /** The largest share of a leg length a planted leg fell short of its anchor after the rig solve. */
      maxReachError: maxReach,
      /** The most the leg solve moved an anchored ankle from the retargeted track, in leg lengths: how far the rig's own proportions and the switches would have slid the foot. */
      maxAnchorCorrection: maxCorrection,
      worstCorrection,
      /** Root continuity on the solved hips, in leg lengths per second: the top speed and the largest velocity change between two frames. */
      root: { maxSpeed: maxRootSpeed, maxVelocityStep: maxRootJerk, worst: worstRoot },
      /** The most the hips were lowered so the legs reach, in leg lengths. */
      maxHipsDrop: maxDrop,
      wave: { frames: waveFrames, travelling: waveTravelling, grounded: waveGrounded, maxDrift: waveMaxDrift },
    }
  }

  return { observe, result }
}
