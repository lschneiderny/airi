import type { MotionTraceBone } from '@proj-airi/motion-driver-humanoid/motion-trace'
import type { DecodedMotionTrace } from '@proj-airi/qa-tools/t2-3d/read-trace'

import { MOTION_TRACE_CHANNELS } from '@proj-airi/motion-driver-humanoid/motion-trace'
import { Quaternion, Vector3 } from 'three'

export type HandSide = 'left' | 'right'
export const HAND_SIDES: readonly HandSide[] = ['left', 'right']
export const FINGERS = ['Index', 'Middle', 'Ring', 'Little'] as const

/**
 * One hand's joints per frame, degrees: the knuckle (`mcp`) and middle-joint (`pip`) flexion of the index, middle, ring
 * and little fingers, then the spread. A trace has no fingertip bone, so the last joint is not read.
 */
export const HAND_JOINTS = ['mcp0', 'mcp1', 'mcp2', 'mcp3', 'pip0', 'pip1', 'pip2', 'pip3', 'spread'] as const
/** The flexion joints, the first eight of `HAND_JOINTS`. */
export const FLEX_JOINTS = 8

export interface HandTrack {
  /** Frame-major, `HAND_JOINTS.length` values per frame; the spread is NaN where the fingers fold off the palm plane. */
  readonly joints: Float32Array
  /** The wrist in the chest's frame, arm lengths, three values per frame. */
  readonly wrist: Float32Array
}

export interface FingerTrack {
  readonly hz: number
  readonly frames: number
  readonly hands: Readonly<Record<HandSide, HandTrack>>
}

export class FingerRefusal extends Error {
  override readonly name = 'finger-bones'
}

/** The angle from `parent` to `child` about `axis`, after both lose their part along it, radians, right-handed. */
export function hingeAngle(parent: Vector3, child: Vector3, axis: Vector3): number {
  const a = parent.clone().addScaledVector(axis, -parent.dot(axis))
  const b = child.clone().addScaledVector(axis, -child.dot(axis))
  return Math.atan2(a.clone().cross(b).dot(axis), a.dot(b))
}

/** Below this share of a proximal phalanx's length left in the palm plane, the spread is not read. */
const SPREAD_FLOOR = 0.3

/**
 * Reads one hand's flexion and spread from its joint positions, in degrees, into `out` (`HAND_JOINTS`). Axis-free: the
 * palm is the hand joint and the four knuckles, so a capture skeleton and a rig with any bind or local axes read alike.
 * The knuckle axis runs from the little finger's knuckle to the index's; the back of the hand is the side `sigma (axis x
 * forward)` points to (sigma 1 for the left hand). Flexion turns a phalanx toward the palm about the knuckle axis and is
 * positive; 0 is a phalanx straight along the one before it. The spread is the angle between the index and little
 * proximal phalanges in the palm plane.
 */
export function readHand(hand: Vector3, knuckles: readonly Vector3[], middles: readonly Vector3[], distals: readonly Vector3[], sigma: number, out: Float32Array | Float64Array, at = 0): void {
  const axis = knuckles[0].clone().sub(knuckles[3]).normalize()
  const forward = knuckles[1].clone().sub(hand).normalize()
  const back = axis.clone().cross(forward).multiplyScalar(sigma).normalize()
  const proximal: Vector3[] = []
  for (let f = 0; f < 4; f++) {
    const palm = knuckles[f].clone().sub(hand)
    const first = middles[f].clone().sub(knuckles[f])
    const second = distals[f].clone().sub(middles[f])
    proximal.push(first)
    out[at + f] = -sigma * hingeAngle(palm, first, axis) / (Math.PI / 180)
    out[at + 4 + f] = -sigma * hingeAngle(first, second, axis) / (Math.PI / 180)
  }
  const flat = proximal.map(p => p.clone().addScaledVector(back, -p.dot(back)))
  out[at + 8] = flat[0].length() < SPREAD_FLOOR * proximal[0].length() || flat[3].length() < SPREAD_FLOOR * proximal[3].length()
    ? Number.NaN
    : flat[0].angleTo(flat[3]) / (Math.PI / 180)
}

/** Share of a frame interval a frame's time may miss the even grid by (as the realism reading's). */
const GRID_TOLERANCE = 0.1

const fingerBones = (side: HandSide) => FINGERS.flatMap(finger => [`${side}${finger}Proximal`, `${side}${finger}Intermediate`, `${side}${finger}Distal`] as MotionTraceBone[])

/**
 * Reads a trace's scored frames as a `FingerTrack`, from the trace's own forward kinematics. A trace without every
 * finger's three phalanges on both hands is refused (the thumb is not read: the glove does not record it), and so is
 * one without scored frames or with frames off its even grid.
 */
export function fingersFromTrace(input: DecodedMotionTrace): FingerTrack {
  const { trace, rot } = input
  const { bones, parents, restOffsets } = trace.rig
  const column = (bone: MotionTraceBone) => bones.indexOf(bone)
  const required: MotionTraceBone[] = ['chest', 'leftUpperArm', 'rightUpperArm', 'leftLowerArm', 'rightLowerArm', 'leftHand', 'rightHand', ...HAND_SIDES.flatMap(fingerBones)]
  const missing = required.filter(bone => column(bone) < 0)
  if (missing.length)
    throw new FingerRefusal(`Trace lacks ${missing.join(', ')}`)
  const chestColumn = column('upperChest') >= 0 ? column('upperChest') : column('chest')
  const stride = MOTION_TRACE_CHANNELS.length
  const first = Array.from({ length: trace.frames }, (_, i) => input.channels[i * stride]).findIndex(t => t >= trace.scoredFrom)
  const start = Math.max(0, first)
  const frames = first < 0 ? 0 : trace.frames - start
  if (frames < 2)
    throw new FingerRefusal('Trace has no scored frames')
  // Every rate and duration counts frames at `trace.hz`; a rendered trace records a frame per render, so it is refused.
  const time = (f: number) => input.channels[(start + f) * stride]
  for (let f = 1; f < frames; f++) {
    if (Math.abs((time(f) - time(0)) * trace.hz - f) > GRID_TOLERANCE)
      throw new FingerRefusal(`Frame ${f} is off the trace's even ${trace.hz} Hz grid`)
  }
  const world = bones.map(() => new Quaternion())
  const position = bones.map(() => new Vector3())
  const offsets = restOffsets.map(o => new Vector3(...o))
  const local = new Quaternion()
  const inverse = new Quaternion()
  const length = (side: HandSide) => offsets[column(`${side}LowerArm`)].length() + offsets[column(`${side}Hand`)].length()
  const sides = HAND_SIDES.map((side) => {
    const digits = FINGERS.map(finger => ['Proximal', 'Intermediate', 'Distal'].map(joint => column(`${side}${finger}${joint}` as MotionTraceBone)))
    return {
      side,
      sigma: side === 'left' ? 1 : -1,
      hand: column(`${side}Hand`),
      digits,
      arm: length(side),
      track: { joints: new Float32Array(frames * HAND_JOINTS.length), wrist: new Float32Array(frames * 3) },
    }
  })
  for (let f = 0; f < frames; f++) {
    const frameIndex = start + f
    for (let c = 0; c < bones.length; c++) {
      const at = (frameIndex * bones.length + c) * 4
      local.set(rot[at], rot[at + 1], rot[at + 2], rot[at + 3])
      if (parents[c] < 0) {
        world[c].copy(local)
        position[c].set(0, 0, 0)
      }
      else {
        world[c].copy(world[parents[c]]).multiply(local)
        position[c].copy(offsets[c]).applyQuaternion(world[parents[c]]).add(position[parents[c]])
      }
    }
    inverse.copy(world[chestColumn]).invert()
    for (const s of sides) {
      readHand(position[s.hand], s.digits.map(d => position[d[0]]), s.digits.map(d => position[d[1]]), s.digits.map(d => position[d[2]]), s.sigma, s.track.joints, f * HAND_JOINTS.length)
      const wrist = position[s.hand].clone().sub(position[chestColumn]).applyQuaternion(inverse).divideScalar(s.arm)
      s.track.wrist.set(wrist.toArray(), f * 3)
    }
  }
  return { hz: trace.hz, frames, hands: { left: sides[0].track, right: sides[1].track } }
}
