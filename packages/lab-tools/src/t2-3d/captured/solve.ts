import type { CapturedChannel } from '@proj-airi/motion-driver-humanoid/captured'
import type { MotionTraceBone } from '@proj-airi/motion-driver-humanoid/motion-trace'
import type { DecodedMotionTrace } from '@proj-airi/qa-tools/t2-3d/read-trace'

import { CAPTURED_CHANNELS } from '@proj-airi/motion-driver-humanoid/captured'
import { DEFAULT_ARM_REST_POSE } from '@proj-airi/motion-driver-humanoid/performance'
import { Euler, Quaternion, Vector3 } from 'three'

const channel = (name: CapturedChannel) => CAPTURED_CHANNELS.indexOf(name)
const SIDES = ['left', 'right'] as const
type Side = typeof SIDES[number]
const UP = new Vector3(0, 1, 0)
const DEG = Math.PI / 180
/**
 * Below the first elbow bend the forearm does not say how the upper arm is twisted; from the second it does. A walking
 * elbow bends up to 15 degrees, and a twist read from so short a lever moved the arm's roll between the upper arm and
 * the forearm by 8 degrees in 28 ms within a stride.
 */
const TWIST_BEND = [15 * DEG, 35 * DEG] as const

/** One arm's nine joint angles in the performer's convention, radians (`BodySkeleton.arm`). */
export interface ArmAngles {
  flex: number
  abduct: number
  twist: number
  elbow: number
  pron: number
  wflex: number
  wdev: number
}

/**
 * The share of a straight arm's roll its upper arm takes; the forearm's pronation takes the rest. A straight elbow
 * leaves the split undetermined, and a person rolls a hanging hand with the shoulder and the forearm together.
 */
const STRAIGHT_TWIST_SHARE = 0.35

/**
 * The arm angles that put a straight-down, palm-to-thigh arm where the capture's arm is: the inverse of the performer's
 * forward kinematics (`BodySkeleton.arm`, upper arm `Rx(-flex) Rz(side abduct) Ry(-side twist)`, elbow `Rx(-elbow)`,
 * hand `Ry(-side pron) Rz(-side wflex) Rx(wdev)`). `upper` and `forearm` are the segments' unit directions and `hand`
 * the hand's rotation from that reference hand, all in the chest's frame (+X left, +Y up, +Z forward).
 *
 * A bent elbow shows the upper arm's twist in the forearm's direction. A straight one does not, so there the twist is
 * a fixed share of the hand's roll (`STRAIGHT_TWIST_SHARE`), and the two readings blend as the elbow bends
 * (`TWIST_BEND`).
 */
export function solveArmAngles(side: Side, upper: Vector3, forearm: Vector3, hand: Quaternion): ArmAngles {
  const sigma = side === 'left' ? 1 : -1
  const abduct = sigma * Math.asin(Math.max(-1, Math.min(1, upper.x)))
  const flex = Math.atan2(upper.z, -upper.y)
  const swing = new Quaternion().setFromEuler(new Euler(-flex, 0, 0)).multiply(new Quaternion().setFromEuler(new Euler(0, 0, sigma * abduct)))
  const local = forearm.clone().applyQuaternion(swing.clone().invert())
  const elbow = Math.acos(Math.max(-1, Math.min(1, -local.y)))
  const bend = new Quaternion().setFromEuler(new Euler(-elbow, 0, 0))
  const wristAt = (twist: number) => new Euler().setFromQuaternion(swing.clone().multiply(new Quaternion().setFromEuler(new Euler(0, -sigma * twist, 0))).multiply(bend).invert().multiply(hand), 'YZX')
  const straight = STRAIGHT_TWIST_SHARE * -sigma * wristAt(0).y
  const read = sigma * Math.atan2(-local.x, local.z)
  const trust = Math.max(0, Math.min(1, (elbow - TWIST_BEND[0]) / (TWIST_BEND[1] - TWIST_BEND[0])))
  const twist = straight + trust * trust * (3 - 2 * trust) * Math.atan2(Math.sin(read - straight), Math.cos(read - straight))
  const wrist = wristAt(twist)
  return { flex, abduct, twist, elbow, pron: -sigma * wrist.y, wflex: -sigma * wrist.z, wdev: wrist.x }
}

/** Where the capture skeleton's zero pose differs from a person standing at ease, measured on a neutral standing take. */
export interface NeutralStance {
  /** Mean forward pitch of each trunk bone in the world, radians. */
  readonly pitch: Readonly<Partial<Record<MotionTraceBone, number>>>
  /** Mean clavicle elevation and protraction from the zero pose, radians. */
  readonly clavicle: Readonly<Record<Side, { readonly elev: number, readonly prot: number }>>
}

const TRUNK_BONES = ['hips', 'spine', 'chest', 'upperChest', 'neck', 'head'] as const

/** One frame's world pose of a canonical trace: rest-normalised rotations and joint positions, +X left, +Y up, +Z forward. */
export function tracePose(input: DecodedMotionTrace, frame: number): { rotations: Quaternion[], positions: Vector3[] } {
  const { rig } = input.trace
  const rotations: Quaternion[] = []
  const positions: Vector3[] = []
  rig.bones.forEach((_, b) => {
    const o = (frame * rig.bones.length + b) * 4
    const local = new Quaternion(input.rot[o], input.rot[o + 1], input.rot[o + 2], input.rot[o + 3])
    const parent = rig.parents[b]
    if (parent < 0) {
      rotations.push(new Quaternion().setFromAxisAngle(UP, input.root[frame * 4 + 3]).multiply(local).normalize())
      positions.push(new Vector3(input.root[frame * 4], input.root[frame * 4 + 1], input.root[frame * 4 + 2]))
    }
    else {
      rotations.push(rotations[parent].clone().multiply(local).normalize())
      positions.push(new Vector3(...rig.restOffsets[b]).applyQuaternion(rotations[parent]).add(positions[parent]))
    }
  })
  return { rotations, positions }
}

/**
 * Solves a canonical capture trace (`convertBvh`) into the captured library's angle channels, one frame at a time.
 * The capture skeleton must rest in a T-pose with the palms down, as the CMU, 100STYLE and Geno skeletons do.
 */
export class CapturedSolver {
  private readonly bones: Map<string, number>
  private readonly neutral: Map<string, Quaternion>
  private readonly clavicleRest: Record<Side, { elev: number, prot: number }>

  constructor(private readonly input: DecodedMotionTrace, private readonly stance: NeutralStance | null) {
    const { rig } = input.trace
    this.bones = new Map(rig.bones.map((bone, b) => [bone, b]))
    this.neutral = new Map(Object.entries(stance?.pitch ?? {}).map(([bone, pitch]) => [bone, new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), pitch).invert()]))
    const rest = (side: Side) => this.clavicleAngles(side, new Vector3(...rig.restOffsets[this.bone(`${side}UpperArm`)]).normalize())
    this.clavicleRest = { left: rest('left'), right: rest('right') }
  }

  private bone(name: MotionTraceBone): number {
    const index = this.bones.get(name)
    if (index === undefined)
      throw new Error(`the capture has no ${name}`)
    return index
  }

  private clavicleAngles(side: Side, direction: Vector3): { elev: number, prot: number } {
    const sigma = side === 'left' ? 1 : -1
    return { elev: Math.asin(Math.max(-1, Math.min(1, direction.y))), prot: Math.atan2(direction.z, sigma * direction.x) }
  }

  /**
   * Writes one frame's angle channels at `at` in `out` and returns the frame's world pose. `heading` is the facing the
   * hips' yaw is measured from, radians. The pelvis channels are left alone: they depend on the whole clip.
   */
  solve(frame: number, heading: number, out: Float32Array, at: number): { rotations: Quaternion[], positions: Vector3[] } {
    const pose = tracePose(this.input, frame)
    const { rotations, positions } = pose
    // Each trunk bone as a person at ease carries it: the neutral stance's pitch comes off the capture's zero pose.
    const world = (name: MotionTraceBone) => {
      const q = rotations[this.bone(name)].clone()
      const neutral = this.neutral.get(name)
      return neutral ? q.multiply(neutral) : q
    }
    const euler = new Euler()
    const write = (part: 'hips' | 'lower' | 'lowerHips' | 'mid' | 'upper' | 'neck' | 'head', rotation: Quaternion) => {
      euler.setFromQuaternion(rotation, 'YXZ')
      out[at + channel(`${part}Yaw`)] = euler.y
      out[at + channel(`${part}Pitch`)] = euler.x
      out[at + channel(`${part}Roll`)] = euler.z
    }
    const root = new Quaternion().setFromAxisAngle(UP, heading)
    const hips = world('hips')
    const spine = world('spine')
    const chest = world('chest')
    const top = this.bones.has('upperChest') ? world('upperChest') : chest
    write('hips', root.clone().invert().multiply(hips))
    write('lower', root.clone().invert().multiply(spine))
    write('lowerHips', hips.clone().invert().multiply(spine))
    if (this.bones.has('upperChest')) {
      write('mid', spine.clone().invert().multiply(chest))
      write('upper', chest.clone().invert().multiply(top))
    }
    else {
      // Two trunk segments in the capture: the upper one's turn is shared between the mid and upper controls.
      const half = new Quaternion().slerp(spine.clone().invert().multiply(chest), 0.5)
      write('mid', half)
      write('upper', half)
    }
    const neck = world('neck')
    write('neck', top.clone().invert().multiply(neck))
    write('head', neck.clone().invert().multiply(world('head')))
    const toChest = top.clone().invert()
    for (const side of SIDES) {
      const sigma = side === 'left' ? 1 : -1
      const shoulder = positions[this.bone(`${side}UpperArm`)]
      const elbow = positions[this.bone(`${side}LowerArm`)]
      const wrist = positions[this.bone(`${side}Hand`)]
      const clavicle = this.clavicleAngles(side, shoulder.clone().sub(positions[this.bone(`${side}Shoulder`)]).normalize().applyQuaternion(toChest))
      const neutral = this.stance?.clavicle[side] ?? this.clavicleRest[side]
      out[at + channel(`${side}ClavElev`)] = clavicle.elev - neutral.elev + (this.stance ? DEFAULT_ARM_REST_POSE.clavElev : 0)
      out[at + channel(`${side}ClavProt`)] = clavicle.prot - neutral.prot + (this.stance ? DEFAULT_ARM_REST_POSE.clavProt : 0)
      // The reference hand hangs straight down with its palm to the thigh; the T-pose hand is that hand rolled out level.
      const hand = toChest.clone().multiply(rotations[this.bone(`${side}Hand`)]).multiply(new Quaternion().setFromEuler(new Euler(0, 0, sigma * Math.PI / 2)))
      const angles = solveArmAngles(side, elbow.clone().sub(shoulder).normalize().applyQuaternion(toChest), wrist.clone().sub(elbow).normalize().applyQuaternion(toChest), hand)
      out[at + channel(`${side}Flex`)] = angles.flex
      out[at + channel(`${side}Abduct`)] = angles.abduct
      out[at + channel(`${side}Twist`)] = angles.twist
      out[at + channel(`${side}Elbow`)] = angles.elbow
      out[at + channel(`${side}Pron`)] = angles.pron
      out[at + channel(`${side}Wflex`)] = angles.wflex
      out[at + channel(`${side}Wdev`)] = angles.wdev
    }
    return pose
  }
}

/** Measures the neutral stance on a take of a person standing at ease, facing one way. */
export function measureNeutralStance(input: DecodedMotionTrace): NeutralStance {
  const solver = new CapturedSolver(input, null)
  const { frames, rig } = input.trace
  const out = new Float32Array(CAPTURED_CHANNELS.length)
  const pitch: Partial<Record<MotionTraceBone, number>> = {}
  const clavicle = { left: { elev: 0, prot: 0 }, right: { elev: 0, prot: 0 } }
  const euler = new Euler()
  for (let f = 0; f < frames; f++) {
    const heading = input.root[f * 4 + 3]
    const { rotations } = solver.solve(f, heading, out, 0)
    const unturn = new Quaternion().setFromAxisAngle(UP, -heading)
    for (const bone of TRUNK_BONES) {
      const b = rig.bones.indexOf(bone)
      if (b >= 0)
        pitch[bone] = (pitch[bone] ?? 0) + euler.setFromQuaternion(unturn.clone().multiply(rotations[b]), 'YXZ').x / frames
    }
    for (const side of SIDES) {
      clavicle[side].elev += out[channel(`${side}ClavElev`)] / frames
      clavicle[side].prot += out[channel(`${side}ClavProt`)] / frames
    }
  }
  // Without a stance the solver reports the clavicle from the skeleton's zero pose, so the means are absolute again here.
  const rest = (side: Side) => {
    const direction = new Vector3(...rig.restOffsets[rig.bones.indexOf(`${side}UpperArm`)]).normalize()
    const sigma = side === 'left' ? 1 : -1
    return { elev: Math.asin(direction.y), prot: Math.atan2(direction.z, sigma * direction.x) }
  }
  for (const side of SIDES) {
    const zero = rest(side)
    clavicle[side].elev += zero.elev
    clavicle[side].prot += zero.prot
  }
  return { pitch, clavicle }
}
