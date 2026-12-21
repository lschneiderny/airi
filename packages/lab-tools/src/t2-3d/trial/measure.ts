import type { LibraryPose, RigPose, RigSolveReport } from '@proj-airi/motion-driver-humanoid/library'
import type { Foot, Quat, Vec3 } from '@proj-airi/motion-library'

import type { TrialBody } from './bodies'

import { heldPivots } from '@proj-airi/motion-driver-humanoid/library'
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
 * constraints and springs, against the world anchor the shared solver held. The pivot is the rig's heel or ball point as the solver holds it (`heldPivots`) carried by the final ankle's rotation from rest.
 */
export function createContactMeasure(body: TrialBody) {
  const travel = body.rig.travel
  if (!travel.available)
    throw new Error(`the trial walks, and this rig cannot (${travel.reason})`)
  const pivots = heldPivots(body.rig)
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

  // The head's silhouette at rest from the bind mesh above the neck, hair included: an ellipse front on and in profile,
  // carried with the head joint.
  const head = headSilhouette(body)
  let actingFrames = 0
  let frontMargin = Infinity
  let profileMargin = Infinity
  let worstActing: { time: number, view: 'front' | 'profile' } | null = null
  // While waving: how far the forearm and hand stay outside her face as the person waved to sees it.
  let waveViewFrames = 0
  let viewerMargin = Infinity
  let worstViewer: number | null = null
  const hangSum = { left: 0, right: 0 }
  let restFrames = 0
  // The latest frame's planted feet: the pivot holding each and whether the final pivot sits on its anchor.
  let support: Record<Foot, { pivot: 'heel' | 'flat' | 'ball', grounded: boolean } | null> = { left: null, right: null }

  function pivotPoint(foot: Foot, pivot: 'heel' | 'ball'): Vec3 {
    const { position, turn } = body.ankle(foot)
    const offset = rotate(turn as Quat, pivots[foot][pivot].offset)
    return [position[0] + offset[0], position[1] + offset[1], position[2] + offset[2]]
  }

  /**
   * `viewer` is the point a wave aims at, in leg lengths, while a wave plays: the person she waves to, whose view of her
   * face the waving hand must leave clear.
   */
  function observe(time: number, dt: number, pose: LibraryPose, solved: RigPose, report: RigSolveReport, travel: string, waving: boolean, viewer: Vec3 | null = null): void {
    const legLength = body.rig.legLength
    const hips = solved.hips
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
    support = { left: null, right: null }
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
      const onAnchor = drift < GROUNDED_TOLERANCE && height < GROUNDED_TOLERANCE
      if (onAnchor)
        grounded = true
      support[foot] = { pivot: anchor.pivot, grounded: onAnchor }
      drifts.push(drift)
      frameDrift = Math.max(frameDrift, drift)
      if (drift > maxDrift) {
        maxDrift = drift
        worst = { time, foot, pivot: anchor.pivot }
      }
      maxHeight = Math.max(maxHeight, height)
    }
    maxDrop = Math.max(maxDrop, report.hipsDrop)
    observeArms(time, pose, solved, travel, waving)
    if (waving && viewer)
      observeViewer(time, pose, solved, viewer)
    if (waving) {
      waveFrames += 1
      if (travel.startsWith('walk-'))
        waveTravelling += 1
      if (grounded)
        waveGrounded += 1
      waveMaxDrift = Math.max(waveMaxDrift, frameDrift)
    }
  }

  /** Positions in her own frame: facing +Z, +X her left. */
  function local(point: Vec3, yaw: number): Vec3 {
    const c = Math.cos(-yaw)
    const s = Math.sin(-yaw)
    return [c * point[0] + s * point[2], point[1], -s * point[0] + c * point[2]]
  }

  function observeArms(time: number, pose: LibraryPose, solved: RigPose, travel: string, acting: boolean): void {
    const yaw = 2 * Math.atan2(pose.facing[1], pose.facing[3])
    if (acting && head) {
      // Front on and in profile of the head as it faces, so a glance toward the side camera is not read as her profile.
      const forward = rotate(solved.rotations.head ?? [0, 0, 0, 1], [0, 0, 1])
      const headYaw = Math.atan2(forward[0], forward[2])
      const joint = body.joint('head')
      if (!joint)
        return
      const offset = rotate(solved.rotations.head ?? [0, 0, 0, 1], head.offset)
      const centre = local([joint[0] + offset[0], joint[1] + offset[1], joint[2] + offset[2]], headYaw)
      for (const side of FEET) {
        if ((pose.armRest?.[side] ?? 1) > 0.5)
          continue
        const elbow = body.joint(`${side}LowerArm`)
        const hand = body.joint(`${side}Hand`)
        if (!elbow || !hand)
          continue
        // The fingers reach about a third of a forearm past the wrist.
        const tip: Vec3 = [hand[0] + (hand[0] - elbow[0]) * 0.35, hand[1] + (hand[1] - elbow[1]) * 0.35, hand[2] + (hand[2] - elbow[2]) * 0.35]
        const a = local(elbow, headYaw)
        const b = local(tip, headYaw)
        actingFrames += 1
        const front = ellipseMargin([a[0], a[1]], [b[0], b[1]], [centre[0], centre[1]], [head.radius[0], head.radius[1]]) / body.rig.legLength
        const profile = ellipseMargin([a[2], a[1]], [b[2], b[1]], [centre[2], centre[1]], [head.radius[2], head.radius[1]]) / body.rig.legLength
        if (front < frontMargin) {
          frontMargin = front
          if (front <= profileMargin)
            worstActing = { time, view: 'front' }
        }
        if (profile < profileMargin) {
          profileMargin = profile
          if (profile <= frontMargin)
            worstActing = { time, view: 'profile' }
        }
      }
      return
    }
    if (acting || travel.startsWith('walk-') || travel.startsWith('step-') || travel.startsWith('turn-'))
      return
    restFrames += 1
    for (const side of FEET) {
      const shoulder = body.joint(`${side}UpperArm`)
      const hand = body.joint(`${side}Hand`)
      if (!shoulder || !hand)
        continue
      const d = local([hand[0] - shoulder[0], hand[1] - shoulder[1], hand[2] - shoulder[2]], yaw)
      hangSum[side] += Math.atan2(Math.abs(d[0]), -d[1]) * 180 / Math.PI
    }
  }

  /**
   * Her face as the person she waves to sees it: a disc across the front of the head's silhouette, facing them. A point
   * of the forearm or hand between their eyes and the face, inside the disc's outline as they see it, covers her face.
   */
  function observeViewer(time: number, pose: LibraryPose, solved: RigPose, viewer: Vec3): void {
    const joint = body.joint('head')
    if (!head || !joint)
      return
    const legLength = body.rig.legLength
    const turn = solved.rotations.head ?? [0, 0, 0, 1]
    const offset = rotate(turn as Quat, head.offset)
    const forward = rotate(turn as Quat, [0, 0, 1])
    // The face lies over the front half of the head.
    const at = (axis: 0 | 1 | 2) => joint[axis] + offset[axis] + forward[axis] * head.radius[2] * 0.5
    const face: Vec3 = [at(0), at(1), at(2)]
    const radius = Math.min(head.radius[0], head.radius[1]) * 0.8
    const eye: Vec3 = [viewer[0] * legLength, viewer[1] * legLength, viewer[2] * legLength]
    const line: Vec3 = [face[0] - eye[0], face[1] - eye[1], face[2] - eye[2]]
    const length = Math.hypot(...line)
    const unit: Vec3 = [line[0] / length, line[1] / length, line[2] / length]
    for (const side of FEET) {
      if ((pose.armRest?.[side] ?? 1) > 0.5)
        continue
      const elbow = body.joint(`${side}LowerArm`)
      const hand = body.joint(`${side}Hand`)
      if (!elbow || !hand)
        continue
      waveViewFrames += 1
      const tip: Vec3 = [hand[0] + (hand[0] - elbow[0]) * 0.35, hand[1] + (hand[1] - elbow[1]) * 0.35, hand[2] + (hand[2] - elbow[2]) * 0.35]
      for (let i = 0; i <= 24; i++) {
        const t = i / 24
        const point: Vec3 = [elbow[0] + (tip[0] - elbow[0]) * t, elbow[1] + (tip[1] - elbow[1]) * t, elbow[2] + (tip[2] - elbow[2]) * t]
        const rel: Vec3 = [point[0] - eye[0], point[1] - eye[1], point[2] - eye[2]]
        const along = rel[0] * unit[0] + rel[1] * unit[1] + rel[2] * unit[2]
        // Only what lies between the viewer and her face can cover it; scale the outline to the point's distance.
        if (along <= 0 || along >= length)
          continue
        const across = Math.hypot(rel[0] - along * unit[0], rel[1] - along * unit[1], rel[2] - along * unit[2])
        const margin = (across - radius * along / length) / legLength
        if (margin < viewerMargin) {
          viewerMargin = margin
          worstViewer = time
        }
      }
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
      /** While an act owns an arm: how far the forearm and fingers stay outside the head's silhouette, leg lengths. */
      acting: { frames: actingFrames, frontMargin: actingFrames ? frontMargin : 0, profileMargin: actingFrames ? profileMargin : 0, worst: worstActing },
      /**
       * While waving: how far the forearm and fingers stay outside her face as the person waved to sees it, leg lengths
       * at her face's distance. Infinite when nothing of the arm came between them; 0 frames without a wave.
       */
      viewer: { frames: waveViewFrames, faceMargin: waveViewFrames ? viewerMargin : 0, worst: worstViewer },
      /** At rest: the arms' mean hang out from straight down, degrees. */
      restArms: { frames: restFrames, meanDeg: { left: restFrames ? hangSum.left / restFrames : 0, right: restFrames ? hangSum.right / restFrames : 0 } },
    }
  }

  return { observe, result, support: () => support }
}

/**
 * The head's silhouette in the bind pose: the mesh above the neck joint, its 2nd to 98th percentile extent on each axis
 * as an ellipsoid, and the centre's offset from the head joint. Null without a neck or head bone.
 */
function headSilhouette(body: TrialBody): { offset: Vec3, radius: Vec3 } | null {
  const neck = body.rig.rest.neck ?? body.rig.rest.upperChest
  const joint = body.rig.rest.head
  if (!neck || !joint)
    return null
  const xs: number[] = []
  const ys: number[] = []
  const zs: number[] = []
  const reach = 0.25 * body.rig.legLength
  for (let i = 0; i < body.bind.length; i += 3) {
    const x = body.bind[i]!
    const y = body.bind[i + 1]!
    const z = body.bind[i + 2]!
    if (y > neck[1] && Math.abs(x - joint[0]) < reach && Math.abs(z - joint[2]) < reach) {
      xs.push(x)
      ys.push(y)
      zs.push(z)
    }
  }
  if (xs.length < 10)
    return null
  const span = (values: number[]) => {
    const sorted = values.sort((a, b) => a - b)
    return [sorted[Math.floor(0.02 * (sorted.length - 1))]!, sorted[Math.floor(0.98 * (sorted.length - 1))]!] as const
  }
  const [x0, x1] = span(xs)
  const [y0, y1] = span(ys)
  const [z0, z1] = span(zs)
  return {
    offset: [(x0 + x1) / 2 - joint[0], (y0 + y1) / 2 - joint[1], (z0 + z1) / 2 - joint[2]],
    radius: [(x1 - x0) / 2, (y1 - y0) / 2, (z1 - z0) / 2],
  }
}

/** How far segment `a`-`b` stays outside the ellipse, in its units: negative when it enters. */
function ellipseMargin(a: [number, number], b: [number, number], centre: [number, number], radius: [number, number]): number {
  let nearest = Infinity
  for (let i = 0; i <= 24; i++) {
    const t = i / 24
    const x = (a[0] + (b[0] - a[0]) * t - centre[0]) / radius[0]
    const y = (a[1] + (b[1] - a[1]) * t - centre[1]) / radius[1]
    nearest = Math.min(nearest, Math.hypot(x, y))
  }
  return (nearest - 1) * Math.min(radius[0], radius[1])
}
