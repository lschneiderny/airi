import type { Foot, LibraryBone, Quat, Vec3 } from '@proj-airi/motion-library'

import type { LibraryPose } from './performer'

import { add, IDENTITY, length3, LIBRARY_BONES, multiply, REFERENCE_BONES, REST_HIPS_HEIGHT, rotate, sub } from '@proj-airi/motion-library'

import { conjugateQ, dot3, fromTo, scale3, unit3 } from './math'

const FEET = ['left', 'right'] as const

/** The bones a rig must have for the library to walk it. */
export const REQUIRED_BONES: readonly LibraryBone[] = ['hips', 'spine', 'leftUpperLeg', 'leftLowerLeg', 'leftFoot', 'rightUpperLeg', 'rightLowerLeg', 'rightFoot']

/**
 * A rig's rest pose as a renderer reads it: joint positions in model units, in library axes (Y up, facing +Z, +X her
 * left), with the ground at y = 0 and every bone's rest world rotation at the identity. MMD bones and the normalized
 * VRM humanoid both rest that way; their rest shapes (A or T pose) and proportions differ.
 */
export interface LibraryRigRest {
  joints: Partial<Record<LibraryBone, Vec3>>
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
  /** Hip joint to ankle, straight, in model units: one library leg length on this rig. */
  readonly legLength: number
  readonly legs: Readonly<Record<Foot, { upper: number, lower: number }>>
  /** The heel and ball under each ankle, relative to the ankle at rest, in model units. */
  readonly pivots: Readonly<Record<Foot, { heel: Vec3, ball: Vec3 }>>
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
  const missing = REQUIRED_BONES.filter(bone => !rest.joints[bone])
  if (missing.length > 0)
    throw new LibraryRigError(missing)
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
  const joint = (bone: LibraryBone) => rest.joints[bone]!
  const legs = Object.fromEntries(FEET.map(side => [side, {
    upper: length3(sub(joint(`${side}LowerLeg`), joint(`${side}UpperLeg`))),
    lower: length3(sub(joint(`${side}Foot`), joint(`${side}LowerLeg`))),
  }])) as Record<Foot, { upper: number, lower: number }>
  const legLength = (legs.left.upper + legs.left.lower + legs.right.upper + legs.right.lower) / 2
  const pivots = Object.fromEntries(FEET.map((side) => {
    const ankle = joint(`${side}Foot`)
    const toes = rest.joints[`${side}Toes`]
    // The heel sits on the ground behind the ankle, the ball on the ground under the toe joint, as on the reference body.
    const heel: Vec3 = [0, -ankle[1], -0.05 * legLength]
    const ball: Vec3 = toes ? [toes[0] - ankle[0], -ankle[1], toes[2] - ankle[2]] : [0, -ankle[1], 0.13 * legLength]
    return [side, { heel, ball }]
  })) as Record<Foot, { heel: Vec3, ball: Vec3 }>
  return { bones, parent, rest: rest.joints, restTurn, legLength, legs, pivots }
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
  /** The anchored ground point of each planted foot, in model units, and which pivot holds it. */
  anchors: Record<Foot, { point: Vec3, pivot: 'heel' | 'flat' | 'ball' } | null>
  /** How far the leg solve moved each anchored ankle from where the retargeted track put it, in leg lengths. */
  correction: Record<Foot, number>
  /** How far the hips were lowered so the legs reach, in leg lengths. */
  hipsDrop: number
}

/** Seconds over which a released foot hands from its anchored ankle back to the track's swing. */
const RELEASE_SECONDS = 0.15
/** A leg never straightens past this share of its length, so the knee keeps a direction to bend in. */
const MAX_EXTENSION = 0.995

/**
 * Turns a library pose into a rig pose: library rotations become the rig's world rotations through each limb's rest
 * turn, root travel scales by the rig's leg length, and each planted heel or ball is held where it landed by solving
 * the leg. Keep one solver per rig; it remembers anchors between frames.
 */
export function createRigSolver(rig: LibraryRig) {
  const anchors: Record<Foot, { point: Vec3, pivot: 'heel' | 'flat' | 'ball', contact: number } | null> = { left: null, right: null }
  const release: Record<Foot, { offset: Vec3, left: number } | null> = { left: null, right: null }
  let hipsDrop = 0

  function worldPivot(ankle: Vec3, foot: Quat, side: Foot, pivot: 'heel' | 'ball'): Vec3 {
    return add(ankle, rotate(foot, rig.pivots[side][pivot]))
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
    const world: Partial<Record<LibraryBone, Quat>> = {}
    for (const bone of rig.bones) {
      const turn = rig.restTurn[bone]
      world[bone] = turn ? multiply(libraryWorld[bone]!, conjugateQ(turn)) : libraryWorld[bone]!
    }
    const restHips = rig.rest.hips!
    const hips: Vec3 = [pose.root[0] * s + restHips[0], restHips[1] + (pose.root[1] - REST_HIPS_HEIGHT) * s, pose.root[2] * s + restHips[2]]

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
    const reach: Record<Foot, number> = { left: 0, right: 0 }
    const correction: Record<Foot, number> = { left: 0, right: 0 }
    for (const side of FEET) {
      const contact = pose.contacts[side]
      const footRotation = world[`${side}Foot`]!
      const { ankle } = legJoints(side, hips)
      if (contact) {
        const held = anchors[side]
        const point = contact.pivot === 'flat' ? 'heel' : contact.pivot
        if (!held || held.contact !== contact.id) {
          const at = worldPivot(ankle, footRotation, side, point)
          anchors[side] = { point: [at[0], 0, at[2]], pivot: contact.pivot, contact: contact.id }
        }
        else if (held.pivot !== contact.pivot) {
          // The foot rolls onto another point: anchor it where it stands on the solved foot.
          const fromHeld = held.pivot === 'flat' ? 'heel' : held.pivot
          const solvedAnkle = sub(held.point, rotate(footRotation, rig.pivots[side][fromHeld]))
          const rolled = worldPivot(solvedAnkle, footRotation, side, point)
          anchors[side] = { point: [rolled[0], 0, rolled[2]], pivot: contact.pivot, contact: contact.id }
        }
        const anchor = anchors[side]!
        const point2 = anchor.pivot === 'flat' ? 'heel' : anchor.pivot
        targets[side] = sub(anchor.point, rotate(footRotation, rig.pivots[side][point2]))
        correction[side] = length3(sub(targets[side]!, ankle)) / s
        release[side] = null
      }
      else {
        const held = anchors[side]
        if (held) {
          const point = held.pivot === 'flat' ? 'heel' : held.pivot
          const solved = sub(held.point, rotate(footRotation, rig.pivots[side][point]))
          release[side] = { offset: sub(solved, ankle), left: RELEASE_SECONDS }
          anchors[side] = null
        }
        const easing = release[side]
        if (easing) {
          easing.left = Math.max(0, easing.left - dt)
          const weight = easing.left / RELEASE_SECONDS
          targets[side] = add(ankle, scale3(easing.offset, weight * weight * (3 - 2 * weight)))
          if (easing.left === 0)
            release[side] = null
        }
      }
    }

    // Lower the hips just enough that every planted leg reaches, and let them rise again smoothly.
    let needed = 0
    for (const side of FEET) {
      const target = targets[side]
      if (!target || !pose.contacts[side])
        continue
      const { hip } = legJoints(side, hips)
      const limit = (rig.legs[side].upper + rig.legs[side].lower) * MAX_EXTENSION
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

    for (const side of FEET) {
      const target = targets[side]
      if (!target)
        continue
      const upper = `${side}UpperLeg` as const
      const lower = `${side}LowerLeg` as const
      const { hip, knee } = legJoints(side, solvedHips)
      const { upper: a, lower: b } = rig.legs[side]
      const toTarget = sub(target, hip)
      const wanted = length3(toTarget)
      const distance = Math.min(Math.max(wanted, Math.abs(a - b) + 1e-6), (a + b) * MAX_EXTENSION)
      reach[side] = Math.max(0, wanted - (a + b) * MAX_EXTENSION) / s
      const along = unit3(toTarget)
      // Bend in the plane the track's knee already bends in.
      let bend = sub(sub(knee, hip), scale3(along, dot3(sub(knee, hip), along)))
      if (length3(bend) < 1e-6 * s)
        bend = rotate(world[upper]!, [0, 0, 1])
      bend = unit3(sub(bend, scale3(along, dot3(bend, along))))
      const cos = Math.min(1, Math.max(-1, (a * a + distance * distance - b * b) / (2 * a * distance)))
      const newKnee = add(hip, add(scale3(along, a * cos), scale3(bend, a * Math.sqrt(1 - cos * cos))))
      const newAnkle = add(hip, scale3(along, distance))
      world[upper] = multiply(fromTo(unit3(sub(knee, hip)), unit3(sub(newKnee, hip))), world[upper]!)
      world[lower] = multiply(fromTo(unit3(rotate(world[lower]!, sub(rig.rest[`${side}Foot`]!, rig.rest[lower]!))), unit3(sub(newAnkle, newKnee))), world[lower]!)
    }

    return {
      pose: { hips: solvedHips, rotations: world },
      report: {
        reach,
        anchors: { left: anchors.left && { point: anchors.left.point, pivot: anchors.left.pivot }, right: anchors.right && { point: anchors.right.point, pivot: anchors.right.pivot } },
        correction,
        hipsDrop: hipsDrop / s,
      },
    }
  }

  return { solve }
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
