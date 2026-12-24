import type { Foot, LibraryBone, Quat, Vec3 } from '@proj-airi/motion-library'

import type { LibraryBodyVolume } from './arm-clearance'
import type { LibraryPose } from './performer'

import { add, IDENTITY, length3, LIBRARY_BONES, multiply, REFERENCE_BONES, REST_HIPS_HEIGHT, rotate, slerp, sub } from '@proj-airi/motion-library'

import { createArmClearance } from './arm-clearance'
import { conjugateQ, cross3, dot3, fromTo, scale3, unit3, wrapAngle, yawOf, yawQuat } from './math'

const FEET = ['left', 'right'] as const

/** The bones a rig must have for the library to pose it at all. */
export const REQUIRED_BONES: readonly LibraryBone[] = ['hips']

/** The bones a rig must have for the library to walk it. */
export const LEG_BONES: readonly LibraryBone[] = ['leftUpperLeg', 'leftLowerLeg', 'leftFoot', 'rightUpperLeg', 'rightLowerLeg', 'rightFoot']

/** The trunk chain, hips first. A missing bone's turn is shared between its present neighbours on this chain. */
const TRUNK: readonly LibraryBone[] = ['hips', 'spine', 'chest', 'upperChest', 'neck', 'head']

/** A leg segment shorter than this share of the hips height cannot carry a step. */
const MIN_SEGMENT = 0.1
/** Legs whose lengths differ by more than this share of their mean cannot share one gait. */
const MAX_LEG_DIFFERENCE = 0.2
/** An ankle higher than this share of a leg length above the rig's origin does not stand on the floor there. */
const MAX_ANKLE_HEIGHT = 0.3

/**
 * A rig's rest pose as a renderer reads it: joint positions in model units, in library axes (Y up, facing +Z, +X her
 * left), with the ground at y = 0 and every bone's rest world rotation at the identity. MMD bones and the normalized
 * VRM humanoid both rest that way; their rest shapes (A or T pose) and proportions differ.
 */
export interface LibraryRigRest {
  joints: Partial<Record<LibraryBone, Vec3>>
  /**
   * Her body's hard volumes on these joints, when the renderer measured them from the skinned mesh: the solver then
   * opens an arm only as far as it must to clear them (`createArmClearance`). Absent, the arms are posed as calibrated.
   */
  body?: readonly LibraryBodyVolume[]
}

/** Why a rig cannot walk. It still stands, breathes and gestures. */
export type LibraryTravelBlock
  = | { reason: 'missing-leg-bones', bones: LibraryBone[] }
    /** A thigh or shin is too short, or a knee is not between its hip and ankle. */
    | { reason: 'collapsed-leg', side: Foot }
    /** The legs differ in length too much for one gait. */
    | { reason: 'uneven-legs' }
    /** An ankle rests below the origin or far above it, so the origin is not her floor. */
    | { reason: 'feet-off-floor', side: Foot }

export interface LibraryLegs {
  readonly legs: Readonly<Record<Foot, { upper: number, lower: number }>>
  /** The heel and ball under each ankle, relative to the ankle at rest, in model units. */
  readonly pivots: Readonly<Record<Foot, { heel: Vec3, ball: Vec3 }>>
}

/** Whether the library may walk this rig: its legs and contact points, or why not. */
export type LibraryTravel = ({ available: true } & LibraryLegs) | ({ available: false } & LibraryTravelBlock)

/**
 * Whether a host lets her walk, as settings and diagnostics show it. Besides the library's own blocks, an MMD rig whose
 * legs its renderer cannot solve (no leg IK) reports `leg-ik-missing`.
 */
export type TravelStatus = { available: true } | ({ available: false } & (LibraryTravelBlock | { reason: 'leg-ik-missing' }))

/** The library's travel calibration without its measurements, for a status. */
export function travelStatus(travel: LibraryTravel): TravelStatus {
  if (travel.available)
    return { available: true }
  const { available: _available, ...block } = travel
  return { available: false, ...block }
}

export class LibraryRigError extends Error {
  constructor(readonly missing: LibraryBone[]) {
    super(`the rig lacks ${missing.join(', ')}`)
    this.name = 'LibraryRigError'
  }
}

/** The library chain each limb bone points along: its rest direction comes from the next present bone. */
const AIM: Partial<Record<LibraryBone, readonly LibraryBone[]>> = {
  leftShoulder: ['leftUpperArm'],
  leftUpperArm: ['leftLowerArm', 'leftHand'],
  leftLowerArm: ['leftHand'],
  rightShoulder: ['rightUpperArm'],
  rightUpperArm: ['rightLowerArm', 'rightHand'],
  rightLowerArm: ['rightHand'],
  leftUpperLeg: ['leftLowerLeg'],
  leftLowerLeg: ['leftFoot'],
  rightUpperLeg: ['rightLowerLeg'],
  rightLowerLeg: ['rightFoot'],
}

export interface LibraryRig {
  /** Present bones, parents first. */
  readonly bones: readonly LibraryBone[]
  /** Each present bone's nearest present library ancestor. */
  readonly parent: Readonly<Partial<Record<LibraryBone, LibraryBone>>>
  readonly rest: Readonly<Partial<Record<LibraryBone, Vec3>>>
  /** The rotation that turns the library's T-pose direction of a limb bone onto the rig's rest direction. */
  readonly restTurn: Readonly<Partial<Record<LibraryBone, Quat>>>
  /** Library bones the rig lacks; the performer shares a missing trunk bone's turn with its neighbours. */
  readonly missing: readonly LibraryBone[]
  /**
   * Hip joint to ankle, straight, in model units: one library leg length on this rig. A rig that cannot walk scales by
   * its hips height instead, as the reference body's hips stand {@link REST_HIPS_HEIGHT} leg lengths high.
   */
  readonly legLength: number
  readonly travel: LibraryTravel
  /**
   * How far the resting arms hang out from the body, radians from straight down: `hang` is the calibrated carriage,
   * `clear` the least that keeps the hands outside the hips. Null when the rig lacks the bones to measure it; its arms
   * then hang as the library's do.
   */
  readonly arms: { hang: number, clear: number } | null
  /** Her body's hard volumes, which the arms keep clear of; null when the renderer gave none. */
  readonly body: readonly LibraryBodyVolume[] | null
}

/** How far the library's rest stance hangs the arms out, radians; `idle-breathe` frame 0 on the reference body. */
export const LIBRARY_ARM_HANG = 13.65 * Math.PI / 180
/** The calibrated hang never goes below or above these, radians. */
const ARM_HANG_RANGE = [7 * Math.PI / 180, 18 * Math.PI / 180] as const
/** The calibrated hang sits this far outside the least clearance, radians. */
const ARM_HANG_SLACK = 1.5 * Math.PI / 180
/** The thigh's half-width beside the hip joint and the hand's own half-width, in leg lengths. */
const THIGH_HALF_WIDTH = 0.1
const HAND_HALF_WIDTH = 0.04

/**
 * The arm hang that keeps a hanging hand just outside the hips: the hip joint's offset plus the thigh, against the
 * shoulder joint's offset and the arm's length. A rig with wide shoulders and narrow hips hangs its arms close in.
 */
function calibrateArms(rest: LibraryRigRest, legLength: number): LibraryRig['arms'] {
  const j = rest.joints
  const hips = j.hips
  if (!hips)
    return null
  let clear = 0
  for (const side of FEET) {
    const shoulder = j[`${side}UpperArm`]
    const hand = j[`${side}Hand`]
    const hip = j[`${side}UpperLeg`]
    if (!shoulder || !hand || !hip)
      return null
    const arm = length3(sub(hand, shoulder))
    const gap = Math.abs(hip[0] - hips[0]) + (THIGH_HALF_WIDTH + HAND_HALF_WIDTH) * legLength - Math.abs(shoulder[0] - hips[0])
    clear = Math.max(clear, Math.asin(Math.max(0, Math.min(1, gap / arm))))
  }
  const hang = Math.max(ARM_HANG_RANGE[0], Math.min(ARM_HANG_RANGE[1], clear + ARM_HANG_SLACK))
  return { hang, clear: Math.min(clear, hang) }
}

function libraryChildOffset(bone: LibraryBone, chain: readonly LibraryBone[]): Vec3 {
  // The library's T-pose offset from `bone` to the first bone of `chain`, summed along the reference hierarchy.
  let offset: Vec3 = [0, 0, 0]
  let current: LibraryBone | undefined = chain[0]
  while (current && current !== bone) {
    offset = add(offset, REFERENCE_BONES[current].offset)
    current = REFERENCE_BONES[current].parent
  }
  return offset
}

/** Reads what the library needs from a rig's rest pose; throws {@link LibraryRigError} when a required bone is missing. */
export function buildLibraryRig(rest: LibraryRigRest): LibraryRig {
  const required = REQUIRED_BONES.filter(bone => !rest.joints[bone])
  if (required.length > 0)
    throw new LibraryRigError(required)
  const bones = LIBRARY_BONES.filter(bone => rest.joints[bone])
  const parent: Partial<Record<LibraryBone, LibraryBone>> = {}
  for (const bone of bones) {
    let ancestor = REFERENCE_BONES[bone].parent
    while (ancestor && !rest.joints[ancestor])
      ancestor = REFERENCE_BONES[ancestor].parent
    if (ancestor)
      parent[bone] = ancestor
  }
  const restTurn: Partial<Record<LibraryBone, Quat>> = {}
  for (const bone of bones) {
    const chain = AIM[bone]?.filter(next => rest.joints[next])
    if (!chain?.length)
      continue
    const library = unit3(libraryChildOffset(bone, chain))
    const rig = unit3(sub(rest.joints[chain[0]!]!, rest.joints[bone]!))
    restTurn[bone] = fromTo(library, rig)
  }
  // A hand rests along its forearm.
  for (const side of FEET) {
    const turn = restTurn[`${side}LowerArm`]
    if (turn && rest.joints[`${side}Hand`])
      restTurn[`${side}Hand`] = turn
  }
  const missing = LIBRARY_BONES.filter(bone => !rest.joints[bone])
  const travel = calibrateLegs(rest)
  const hipsHeight = rest.joints.hips![1]
  const legLength = travel.available
    ? (travel.legs.left.upper + travel.legs.left.lower + travel.legs.right.upper + travel.legs.right.lower) / 2
    : hipsHeight / REST_HIPS_HEIGHT
  return { bones, parent, rest: rest.joints, restTurn, missing, legLength, travel, arms: calibrateArms(rest, legLength), body: rest.body?.length ? rest.body : null }
}

/** Measures the legs and their floor contact, or says why the library cannot walk them. */
function calibrateLegs(rest: LibraryRigRest): LibraryTravel {
  const absent = LEG_BONES.filter(bone => !rest.joints[bone])
  if (absent.length > 0)
    return { available: false, reason: 'missing-leg-bones', bones: absent }
  const joint = (bone: LibraryBone) => rest.joints[bone]!
  const hipsHeight = Math.max(joint('hips')[1], 1e-9)
  const legs = {} as Record<Foot, { upper: number, lower: number }>
  for (const side of FEET) {
    const hip = joint(`${side}UpperLeg`)
    const knee = joint(`${side}LowerLeg`)
    const ankle = joint(`${side}Foot`)
    const upper = length3(sub(knee, hip))
    const lower = length3(sub(ankle, knee))
    if (upper < MIN_SEGMENT * hipsHeight || lower < MIN_SEGMENT * hipsHeight || !(hip[1] > knee[1]) || !(knee[1] > ankle[1]))
      return { available: false, reason: 'collapsed-leg', side }
    legs[side] = { upper, lower }
  }
  const left = legs.left.upper + legs.left.lower
  const right = legs.right.upper + legs.right.lower
  if (Math.abs(left - right) > MAX_LEG_DIFFERENCE * (left + right) / 2)
    return { available: false, reason: 'uneven-legs' }
  const legLength = (left + right) / 2
  for (const side of FEET) {
    const height = joint(`${side}Foot`)[1]
    if (height <= 0 || height > MAX_ANKLE_HEIGHT * legLength)
      return { available: false, reason: 'feet-off-floor', side }
  }
  const pivots = Object.fromEntries(FEET.map((side) => {
    const ankle = joint(`${side}Foot`)
    const toes = rest.joints[`${side}Toes`]
    // The heel sits on the ground behind the ankle, the ball on the ground under the toe joint, as on the reference body.
    const heel: Vec3 = [0, -ankle[1], -0.05 * legLength]
    const ball: Vec3 = toes ? [toes[0] - ankle[0], -ankle[1], toes[2] - ankle[2]] : [0, -ankle[1], 0.13 * legLength]
    return [side, { heel, ball }]
  })) as Record<Foot, { heel: Vec3, ball: Vec3 }>
  return { available: true, legs, pivots }
}

/**
 * A rig without some trunk bones bends only at the ones it has. Each present trunk bone takes its share of the turns of
 * the missing bones above it, so the bend spreads along the chain instead of folding at one joint. The bone above the
 * gap keeps its world rotation, so the head and arms still point where the library put them. The hips never take a
 * share, because they carry the legs.
 */
function spreadMissingTrunk(rig: LibraryRig, libraryWorld: Partial<Record<LibraryBone, Quat>>, world: Partial<Record<LibraryBone, Quat>>): void {
  let below: LibraryBone | null = null
  let skipped = 0
  for (const bone of TRUNK) {
    if (!rig.rest[bone]) {
      skipped += below ? 1 : 0
      continue
    }
    if (below && skipped > 0 && below !== 'hips') {
      const libraryParent = REFERENCE_BONES[bone].parent!
      const gap = multiply(conjugateQ(libraryWorld[below]!), libraryWorld[libraryParent]!)
      world[below] = multiply(world[below]!, slerp(IDENTITY, gap, skipped / (skipped + 1)))
    }
    below = bone
    skipped = 0
  }
}

/**
 * A safe standing pose on the reference body: upright at the origin, facing +Z, arms lowered from the T-pose to hang by
 * the sides, no planted contact. A host shows it when no library motion can play, so the model stays visible and calm.
 */
export function restingLibraryPose(): LibraryPose {
  const drop = 65 * Math.PI / 180
  // +X is her left: the left arm turns down about -Z, the right about +Z.
  const down = (sign: number): Quat => [0, 0, sign * Math.sin(drop / 2), Math.cos(drop / 2)]
  return {
    root: [0, REST_HIPS_HEIGHT, 0],
    facing: IDENTITY,
    rotations: { leftUpperArm: down(-1), rightUpperArm: down(1) },
    contacts: { left: null, right: null },
  }
}

/** What a renderer writes: the hips position and every present bone's world rotation, in model units and library axes. */
export interface RigPose {
  hips: Vec3
  /** World rotations relative to the bone's rest, which is the identity on both formats. */
  rotations: Partial<Record<LibraryBone, Quat>>
}

export interface RigSolveReport {
  /** How far each leg fell short of its anchored ankle, in leg lengths; 0 when it reached. */
  reach: Record<Foot, number>
  /** The anchored point of each planted foot, in model units, and which pivot holds it: a heel on the ground, a ball at its toe joint's rest height (`heldPivots`). */
  anchors: Record<Foot, { point: Vec3, pivot: 'heel' | 'flat' | 'ball' } | null>
  /** How far the leg solve moved each anchored ankle from where the retargeted track put it, in leg lengths. */
  correction: Record<Foot, number>
  /** How far the hips were lowered so the legs reach, in leg lengths. */
  hipsDrop: number
  /**
   * How far each arm opened to clear her body (radians), and the overlap the widest opening left (leg lengths);
   * zeros on a rig without a body.
   */
  armClearance: Record<Foot, { opening: number, residual: number }>
}

/** A foot's heel and ball where it stands, in model units; `plant` reads their x and z. */
export interface FootPoints {
  heel: Vec3
  ball: Vec3
  /** The foot stands on its ball, heel raised: the solve holds that ball until the track's own pitch sets the heel down. */
  onBall?: boolean
  /** Planted mid-step, far from where the track stands it: it keeps the track's own pitch, not one fitted to the track's ankle. */
  midStep?: boolean
}

/** How high off the ground, in leg lengths, a heel the track sets down may stand for a foot held on its ball to settle onto it. */
const SETTLED_HEEL = 0.002

/** Seconds over which a released foot hands from its anchored ankle back to the track's swing. */
const RELEASE_SECONDS = 0.15
/** A leg never straightens past this share of its length, so the knee keeps a direction to bend in. */
const MAX_EXTENSION = 0.995
/** The most a heel or ball roll is re-pitched to fit the rig's own foot, radians. */
const MAX_REPITCH = (25 * Math.PI) / 180

/**
 * Where a two-bone leg puts its knee and ankle to reach `target` from `hip`, bending in the plane its `knee` already
 * bends in (`fallbackBend` when the leg is straight). The ankle stops short of a target past `MAX_EXTENSION` of the leg;
 * `short` is by how much, in the inputs' units.
 */
export function placeLeg(hip: Vec3, knee: Vec3, target: Vec3, lengths: { readonly upper: number, readonly lower: number }, fallbackBend: Vec3): { knee: Vec3, ankle: Vec3, short: number } {
  const { upper: a, lower: b } = lengths
  const toTarget = sub(target, hip)
  const wanted = length3(toTarget)
  const distance = Math.min(Math.max(wanted, Math.abs(a - b) + 1e-6), (a + b) * MAX_EXTENSION)
  const along = unit3(toTarget)
  let bend = sub(sub(knee, hip), scale3(along, dot3(sub(knee, hip), along)))
  if (length3(bend) < 1e-6 * (a + b))
    bend = fallbackBend
  bend = unit3(sub(bend, scale3(along, dot3(bend, along))))
  const cos = Math.min(1, Math.max(-1, (a * a + distance * distance - b * b) / (2 * a * distance)))
  return {
    knee: add(hip, add(scale3(along, a * cos), scale3(bend, a * Math.sqrt(1 - cos * cos)))),
    ankle: add(hip, scale3(along, distance)),
    short: Math.max(0, wanted - (a + b) * MAX_EXTENSION),
  }
}

/** Where a toe bone points at rest, in library axes. */
const TOES_FORWARD: Vec3 = [0, 0, 1]

/**
 * `rotation` turned just enough about a horizontal axis that `offset`, a direction in the bone's rest frame, does not
 * point below the horizontal; unchanged when it already does not. Its heading stays.
 */
function notBelow(rotation: Quat, offset: Vec3): Quat {
  const along = rotate(rotation, offset)
  if (along[1] >= 0)
    return rotation
  const level: Vec3 = [along[0], 0, along[2]]
  if (length3(level) < 1e-9)
    return rotation
  return multiply(fromTo(unit3(along), unit3(level)), rotation)
}

/** A rotation of `radians` about unit `axis`. */
function axisAngle(axis: Vec3, radians: number): Quat {
  const half = radians / 2
  const sin = Math.sin(half)
  return [axis[0] * sin, axis[1] * sin, axis[2] * sin, Math.cos(half)]
}

/** A planted pivot as the solver holds it: relative to the ankle at rest, in model units, and its height above the ground. */
export interface HeldPivot {
  offset: Vec3
  height: number
}

/**
 * Where the solver holds each foot's planted heel and ball. The heel is its ground point. A ball rolls on the toe joint,
 * as a foot hinges there: held at the ground point under the joint, the joint and the toes would sink as the heel rose.
 * A rig without toes, or with its toe joint on the ground, holds the ball's ground point. A host that measures planted
 * feet (`createContactMeter`) reads these points. Zero offsets on a rig the library cannot walk.
 */
export function heldPivots(rig: LibraryRig): Record<Foot, Record<'heel' | 'ball', HeldPivot>> {
  const travel = rig.travel
  return Object.fromEntries(FEET.map((side) => {
    if (!travel.available)
      return [side, { heel: { offset: [0, 0, 0], height: 0 }, ball: { offset: [0, 0, 0], height: 0 } }]
    const rise = Math.max(0, rig.rest[`${side}Toes`]?.[1] ?? 0)
    const { heel, ball } = travel.pivots[side]
    return [side, { heel: { offset: heel, height: 0 }, ball: { offset: add(ball, [0, rise, 0]), height: rise } }]
  })) as Record<Foot, Record<'heel' | 'ball', HeldPivot>>
}

/**
 * Turns a library pose into a rig pose: library rotations become the rig's world rotations through each limb's rest
 * turn, root travel scales by the rig's leg length, and each planted heel or ball is held where it landed by solving
 * the leg. Keep one solver per rig; it remembers anchors between frames.
 */
export function createRigSolver(rig: LibraryRig) {
  /**
   * Each planted foot's anchor; `turn` is how far a foot planted where it already stood (`plant`) is turned off the
   * track's heading, and `settling` marks a foot planted on its ball that the track stands on another point.
   */
  const anchors: Record<Foot, { point: Vec3, pivot: 'heel' | 'flat' | 'ball', contact: number, yaw: number, turn: number, settling: boolean, midStep: boolean } | null> = { left: null, right: null }
  /** A lifting foot's ankle offset and turn from the track's, eased out from where the solve last held it. */
  const release: Record<Foot, { offset: Vec3, turn: Quat, left: number } | null> = { left: null, right: null }
  /** Each planted foot's solved rotation on the last frame, which its release eases from. */
  const planted: Record<Foot, Quat | null> = { left: null, right: null }
  /** Where the next solve anchors each named planted foot instead of where the track puts it (`plant`). */
  let seeds: Partial<Record<Foot, FootPoints>> = {}
  let hipsDrop = 0
  const held = heldPivots(rig)
  const clearance = rig.body ? createArmClearance(rig.body, rig.legLength) : null
  const NO_OPENING = { left: { opening: 0, residual: 0 }, right: { opening: 0, residual: 0 } }

  /** Opens the arms of the solved pose clear of her body, when the rig has one; see `createArmClearance`. */
  function clearArms(hipsAt: Vec3, world: Partial<Record<LibraryBone, Quat>>, libraryWorld: Partial<Record<LibraryBone, Quat>>, dt: number): RigSolveReport['armClearance'] {
    if (!clearance)
      return NO_OPENING
    const joints: Partial<Record<LibraryBone, Vec3>> = {}
    for (const bone of rig.bones) {
      const parent = rig.parent[bone]
      joints[bone] = parent ? add(joints[parent]!, rotate(world[parent]!, sub(rig.rest[bone]!, rig.rest[parent]!))) : hipsAt
    }
    const cleared = clearance.clear(joints, world, unit3(rotate(libraryWorld.upperChest!, [0, 0, 1])), dt)
    const s = rig.legLength
    return { left: { opening: cleared.left.opening, residual: cleared.left.residual / s }, right: { opening: cleared.right.opening, residual: cleared.right.residual / s } }
  }

  function worldPivot(ankle: Vec3, foot: Quat, side: Foot, pivot: 'heel' | 'ball'): Vec3 {
    return add(ankle, rotate(foot, held[side][pivot].offset))
  }

  /** Turns the foot and its toes about the vertical by `radians`. */
  function turnFoot(world: Partial<Record<LibraryBone, Quat>>, side: Foot, radians: number): void {
    if (Math.abs(radians) < 1e-9)
      return
    const turn = yawQuat(radians)
    world[`${side}Foot`] = multiply(turn, world[`${side}Foot`]!)
    if (world[`${side}Toes`])
      world[`${side}Toes`] = multiply(turn, world[`${side}Toes`]!)
  }

  /**
   * Re-pitches a foot rolling on its heel or ball so the ankle sits as near the retargeted track's ankle as the rig's own
   * foot allows: a rig whose foot is longer or whose ankle sits higher than the reference rolls less to reach the same
   * ankle. The other end of the foot stays above the ground.
   */
  function repitch(legs: LibraryLegs, foot: Quat, side: Foot, anchor: Vec3, point: 'heel' | 'ball', ankle: Vec3): Quat {
    const offset = held[side][point].offset
    const other = legs.pivots[side][point === 'heel' ? 'ball' : 'heel']
    const axis = unit3(rotate(foot, [1, 0, 0]))
    const flat = (v: Vec3): Vec3 => sub(v, scale3(axis, dot3(axis, v)))
    const from = flat(scale3(rotate(foot, offset), -1))
    const to = flat(sub(ankle, anchor))
    let angle = Math.atan2(dot3(axis, cross3(from, to)), dot3(from, to))
    angle = Math.max(-MAX_REPITCH, Math.min(MAX_REPITCH, angle))
    const turned = (radians: number) => multiply(axisAngle(axis, radians), foot)
    const clear = (q: Quat) => {
      const ankleAt = sub(anchor, rotate(q, offset))
      return add(ankleAt, rotate(q, other))[1] >= -1e-6
    }
    if (clear(turned(angle)))
      return turned(angle)
    // Halve toward a clear pitch until the other end just clears the ground: the track's, or, where the track's own
    // pitch puts the other end under the ground, the nearest whole degree that clears it.
    let low = 0
    for (let step = 1; step <= 90 && !clear(turned(low)); step++) {
      const nearer = [angle - (step * Math.PI) / 180, angle + (step * Math.PI) / 180].find(radians => clear(turned(radians)))
      if (nearer !== undefined)
        low = nearer
    }
    let high = angle
    for (let i = 0; i < 12; i++) {
      const mid = (low + high) / 2
      if (clear(turned(mid)))
        low = mid
      else
        high = mid
    }
    return turned(low)
  }

  /**
   * Moves the resting share of each arm from the library's hang to the rig's calibrated one, plus the style's change,
   * never closer in than the hands' clearance of the hips. The arm turns about the chest's forward axis at the shoulder,
   * so its bend and swing keep their shape.
   */
  function carryArms(libraryWorld: Partial<Record<LibraryBone, Quat>>, pose: LibraryPose): void {
    const arms = rig.arms
    if (!arms || !pose.armRest)
      return
    const wanted = Math.max(arms.clear, arms.hang + ((pose.armCarry ?? 0) * Math.PI) / 180)
    const forward = rotate(libraryWorld.upperChest!, [0, 0, 1])
    for (const side of FEET) {
      const weight = pose.armRest[side]
      if (!(weight > 0))
        continue
      const turn = axisAngle(unit3(forward), (side === 'left' ? 1 : -1) * (wanted - LIBRARY_ARM_HANG) * weight)
      for (const bone of [`${side}UpperArm`, `${side}LowerArm`, `${side}Hand`] as const)
        libraryWorld[bone] = multiply(turn, libraryWorld[bone]!)
    }
  }

  function solve(pose: LibraryPose, dt: number): { pose: RigPose, report: RigSolveReport } {
    const s = rig.legLength
    // World rotations on the library skeleton, then on the rig.
    const libraryWorld: Partial<Record<LibraryBone, Quat>> = {}
    for (const bone of LIBRARY_BONES) {
      const parent = REFERENCE_BONES[bone].parent
      const local = pose.rotations[bone] ?? IDENTITY
      libraryWorld[bone] = parent ? multiply(libraryWorld[parent]!, local) : multiply(pose.facing, local)
    }
    carryArms(libraryWorld, pose)
    const world: Partial<Record<LibraryBone, Quat>> = {}
    for (const bone of rig.bones) {
      const turn = rig.restTurn[bone]
      world[bone] = turn ? multiply(libraryWorld[bone]!, conjugateQ(turn)) : libraryWorld[bone]!
    }
    spreadMissingTrunk(rig, libraryWorld, world)
    const restHips = rig.rest.hips!
    const hips: Vec3 = [pose.root[0] * s + restHips[0], restHips[1] + (pose.root[1] - REST_HIPS_HEIGHT) * s, pose.root[2] * s + restHips[2]]
    const reach: Record<Foot, number> = { left: 0, right: 0 }
    const correction: Record<Foot, number> = { left: 0, right: 0 }
    const travel = rig.travel
    // A rig the library cannot walk stands on its own legs: no anchors, no leg solve, the track's leg turns as they come.
    if (!travel.available)
      return { pose: { hips, rotations: world }, report: { reach, anchors: { left: null, right: null }, correction, hipsDrop: 0, armClearance: clearArms(hips, world, libraryWorld, dt) } }

    const position = (from: Vec3, bone: LibraryBone, child: LibraryBone, rotations: Partial<Record<LibraryBone, Quat>>): Vec3 =>
      add(from, rotate(rotations[bone]!, sub(rig.rest[child]!, rig.rest[bone]!)))
    const legJoints = (side: Foot, hipsAt: Vec3) => {
      const upper = `${side}UpperLeg` as const
      const lower = `${side}LowerLeg` as const
      const foot = `${side}Foot` as const
      const hip = position(hipsAt, 'hips', upper, world)
      const knee = position(hip, upper, lower, world)
      const ankle = position(knee, lower, foot, world)
      return { hip, knee, ankle }
    }

    // Where each leg's ankle must go: on its anchor while planted, easing back to the track after release.
    const targets: Partial<Record<Foot, Vec3>> = {}
    for (const side of FEET) {
      const contact = pose.contacts[side]
      const { ankle } = legJoints(side, hips)
      const trackYaw = yawOf(world[`${side}Foot`]!)
      if (contact) {
        const holding = anchors[side]
        if (!holding || holding.contact !== contact.id) {
          const seed = seeds[side]
          // A foot planted where it stands on its ball keeps that ball until the track's pitch sets its heel down:
          // anchored by a heel the track has not yet lowered, the ball would swing up and slide as the track rocks.
          const settling = !!seed?.onBall && contact.pivot !== 'ball'
          const pivot = settling ? 'ball' : contact.pivot
          const point = pivot === 'flat' ? 'heel' : pivot
          const at = seed?.[point] ?? worldPivot(ankle, world[`${side}Foot`]!, side, point)
          // A foot planted where it already stands keeps the heading it stands at, read from its heel toward its ball,
          // not the track's: held at the track's heading, the rest of the foot would swing round to where it never stood.
          let turn = 0
          if (seed) {
            const foot = world[`${side}Foot`]!
            const along = sub(rotate(foot, travel.pivots[side].ball), rotate(foot, travel.pivots[side].heel))
            turn = wrapAngle(Math.atan2(seed.ball[0] - seed.heel[0], seed.ball[2] - seed.heel[2]) - Math.atan2(along[0], along[2]))
            turnFoot(world, side, turn)
          }
          anchors[side] = { point: [at[0], held[side][point].height, at[2]], pivot, contact: contact.id, yaw: wrapAngle(trackYaw + turn), turn, settling, midStep: !!seed?.midStep }
        }
        else {
          // A planted foot keeps the heading it landed with, unless it pivots on its ball as the track turns it; a foot
          // planted where it stood stays turned off the track as it was until it lifts.
          if (contact.pivot === 'ball')
            holding.yaw = wrapAngle(trackYaw + holding.turn)
          turnFoot(world, side, wrapAngle(holding.yaw - trackYaw))
          // A foot held on its ball settles once the track's own foot, held there, sets the heel down this frame: on the
          // ground, not under it nor raised off it. It rolls onto the track's point where it stands in the same frame.
          if (holding.settling) {
            const heel = holding.point[1] + rotate(world[`${side}Foot`]!, sub(travel.pivots[side].heel, held[side].ball.offset))[1]
            if (heel >= -1e-6 && heel <= SETTLED_HEEL * s)
              holding.settling = false
          }
          if (holding.pivot !== contact.pivot && !holding.settling) {
            // The foot rolls onto another point: anchor it where it stands on the solved foot.
            const fromHeld = holding.pivot === 'flat' ? 'heel' : holding.pivot
            const point = contact.pivot === 'flat' ? 'heel' : contact.pivot
            const solvedAnkle = sub(holding.point, rotate(world[`${side}Foot`]!, held[side][fromHeld].offset))
            const rolled = worldPivot(solvedAnkle, world[`${side}Foot`]!, side, point)
            anchors[side] = { ...holding, point: [rolled[0], held[side][point].height, rolled[2]], pivot: contact.pivot }
          }
        }
        const anchor = anchors[side]!
        const point2 = anchor.pivot === 'flat' ? 'heel' : anchor.pivot
        // Fitted to the ankle of a track that stands the foot elsewhere, a roll would start with a jump of the whole fit.
        const fitted = anchor.midStep ? sub(anchor.point, rotate(world[`${side}Foot`]!, held[side][point2].offset)) : ankle
        if (anchor.pivot !== 'flat')
          world[`${side}Foot`] = repitch(travel, world[`${side}Foot`]!, side, anchor.point, point2, fitted)
        else
          world[`${side}Foot`] = notBelow(world[`${side}Foot`]!, sub(travel.pivots[side].ball, travel.pivots[side].heel))
        // A planted foot's toes bend at the ball as the heel rises instead of dipping under the ground.
        if (world[`${side}Toes`])
          world[`${side}Toes`] = notBelow(world[`${side}Toes`]!, TOES_FORWARD)
        targets[side] = sub(anchor.point, rotate(world[`${side}Foot`]!, held[side][point2].offset))
        correction[side] = length3(sub(targets[side]!, ankle)) / s
        release[side] = null
        planted[side] = world[`${side}Foot`]!
      }
      else {
        const holding = anchors[side]
        const last = planted[side]
        if (holding && last) {
          // The foot lifts from where the solve last held it, ankle and turn, and eases onto the track's swing.
          const point = holding.pivot === 'flat' ? 'heel' : holding.pivot
          const solved = sub(holding.point, rotate(last, held[side][point].offset))
          release[side] = { offset: sub(solved, ankle), turn: multiply(last, conjugateQ(world[`${side}Foot`]!)), left: RELEASE_SECONDS }
        }
        anchors[side] = null
        planted[side] = null
        const easing = release[side]
        if (easing) {
          easing.left = Math.max(0, easing.left - dt)
          const weight = easing.left / RELEASE_SECONDS
          const eased = weight * weight * (3 - 2 * weight)
          targets[side] = add(ankle, scale3(easing.offset, eased))
          const turn = slerp(IDENTITY, easing.turn, eased)
          world[`${side}Foot`] = multiply(turn, world[`${side}Foot`]!)
          if (world[`${side}Toes`])
            world[`${side}Toes`] = multiply(yawQuat(yawOf(turn)), world[`${side}Toes`]!)
          if (easing.left === 0)
            release[side] = null
        }
      }
    }

    seeds = {}
    // Lower the hips just enough that every planted leg reaches, and let them rise again smoothly.
    let needed = 0
    for (const side of FEET) {
      const target = targets[side]
      if (!target || !pose.contacts[side])
        continue
      const { hip } = legJoints(side, hips)
      const limit = (travel.legs[side].upper + travel.legs[side].lower) * MAX_EXTENSION
      const delta = sub(target, hip)
      const horizontal = Math.hypot(delta[0], delta[2])
      if (horizontal < limit) {
        const vertical = Math.sqrt(limit * limit - horizontal * horizontal)
        needed = Math.max(needed, (hip[1] - target[1]) - vertical)
      }
    }
    const rate = Math.min(1, dt / 0.08)
    hipsDrop = needed > hipsDrop ? needed : hipsDrop + (needed - hipsDrop) * rate
    const solvedHips: Vec3 = [hips[0], hips[1] - hipsDrop, hips[2]]

    // A lifted foot never dips under the ground, which the tracks' late-swing heel and toe-off ball and the lowered hips
    // would carry it under: its toes stay level or higher, and its ankle rises just enough to clear heel, ball and toes.
    for (const side of FEET) {
      if (pose.contacts[side])
        continue
      const ankle = targets[side] ?? legJoints(side, solvedHips).ankle
      const foot = world[`${side}Foot`]!
      const toes = world[`${side}Toes`]
      if (toes)
        world[`${side}Toes`] = notBelow(toes, TOES_FORWARD)
      const ball = held[side].ball
      const lowest = Math.min(
        add(ankle, rotate(foot, travel.pivots[side].heel))[1],
        add(ankle, rotate(foot, travel.pivots[side].ball))[1],
        add(ankle, rotate(foot, ball.offset))[1] - ball.height,
      )
      if (lowest < 0)
        targets[side] = [ankle[0], ankle[1] - lowest, ankle[2]]
    }

    for (const side of FEET) {
      const target = targets[side]
      if (!target)
        continue
      const upper = `${side}UpperLeg` as const
      const lower = `${side}LowerLeg` as const
      const { hip, knee } = legJoints(side, solvedHips)
      const facing = rotate(world[upper]!, [0, 0, 1])
      // Stretched to a foot far off the track's place, the track's knee can fall on either side of the leg.
      const leg = placeLeg(hip, anchors[side]?.midStep ? add(hip, facing) : knee, target, travel.legs[side], facing)
      reach[side] = leg.short / s
      const { knee: newKnee, ankle: newAnkle } = leg
      world[upper] = multiply(fromTo(unit3(sub(knee, hip)), unit3(sub(newKnee, hip))), world[upper]!)
      world[lower] = multiply(fromTo(unit3(rotate(world[lower]!, sub(rig.rest[`${side}Foot`]!, rig.rest[lower]!))), unit3(sub(newAnkle, newKnee))), world[lower]!)
    }

    const armClearance = clearArms(solvedHips, world, libraryWorld, dt)
    return {
      pose: { hips: solvedHips, rotations: world },
      report: {
        armClearance,
        reach,
        anchors: { left: anchors.left && { point: anchors.left.point, pivot: anchors.left.pivot }, right: anchors.right && { point: anchors.right.point, pivot: anchors.right.pivot } },
        correction,
        hipsDrop: hipsDrop / s,
      },
    }
  }

  /**
   * Anchors each named foot where it already stands, as when the body takes over feet another writer planted: the next
   * solve holds it by `points.heel`, or by `points.ball` if it stands on its ball, in model units. A foot the next solve
   * finds in the air keeps no point.
   */
  function plant(points: Partial<Record<Foot, FootPoints>>): void {
    seeds = { ...points }
    for (const side of FEET) {
      if (points[side])
        anchors[side] = null
    }
  }

  return { solve, plant }
}

/** A rig pose's world rotations as local rotations under each present bone's present parent. */
export function localRotations(rig: LibraryRig, pose: RigPose): Partial<Record<LibraryBone, Quat>> {
  const local: Partial<Record<LibraryBone, Quat>> = {}
  for (const bone of rig.bones) {
    const parent = rig.parent[bone]
    local[bone] = parent ? multiply(conjugateQ(pose.rotations[parent]!), pose.rotations[bone]!) : pose.rotations[bone]!
  }
  return local
}
