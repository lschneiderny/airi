import type { Foot, LibraryBone } from '../src/format'
import type { Vec3 } from '../src/math'
import type { AuthoredClip, KeyPose } from './clip'

import { mirrorClip, own } from './clip'
import { STANCE, TOE_OUT, WHOLE_BODY, withPose } from './stance'

/** The hips height of the quiet stance, knees soft. */
const STANCE_HIPS = 1.134

const UPPER: LibraryBone[] = ['spine', 'chest', 'upperChest', 'neck', 'head']
const ARM_BONES = (side: Foot): LibraryBone[] => [`${side}Shoulder`, `${side}UpperArm`, `${side}LowerArm`, `${side}Hand`]

/** The stance's values for `bones`: what a layered gesture starts from and settles back into. */
function stanceOf(bones: readonly LibraryBone[]): KeyPose {
  const pose: KeyPose = {}
  for (const bone of bones)
    pose[bone] = STANCE[bone]
  return pose
}

/** The stance with offsets added to the named bones, degrees. */
function offset(base: KeyPose, deltas: KeyPose): KeyPose {
  const pose: KeyPose = { ...base }
  for (const [bone, [x, y, z]] of Object.entries(deltas) as [LibraryBone, Vec3][]) {
    const [bx, by, bz] = base[bone] ?? STANCE[bone] ?? [0, 0, 0]
    pose[bone] = [bx + x, by + y, bz + z]
  }
  return pose
}

/** A hanging arm in its own terms, as offsets from the stance: `swing` forward, `out` away from the side, `bend` at the elbow. */
function hang(side: Foot, swing: number, out: number, bend: number, wrist = 0): KeyPose {
  return {
    [`${side}UpperArm`]: own(side, -swing, 0, out),
    [`${side}LowerArm`]: own(side, 0, -bend, 0),
    [`${side}Hand`]: own(side, 0, -wrist, 0),
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// Rests

/** One breath, seconds. A rest loop holds two. */
const BREATH = 3.2
const REST_LOOP = BREATH * 2

/**
 * A key of a rest that carries her weight on `side`: the hips shift over that foot and its hip rises, the free knee
 * softens, the ribs counter the pelvis and the head settles level. `breath` is 0 at the bottom of an exhale.
 */
function contrapposto(side: Foot, breath: number, drift: number, look: number): KeyPose {
  const rise = breath * 1.2
  const free: Foot = side === 'left' ? 'right' : 'left'
  // Positive roll about +Z lifts her left hip; the loaded hip rises.
  const lift = side === 'left' ? 3.2 : -3.2
  return withPose(STANCE, {
    hips: [0.5, (side === 'left' ? 2 : -2) + drift * 0.5, lift],
    spine: [1.5, 0, -lift * 0.45],
    chest: [1.5 - rise * 0.5, side === 'left' ? -1.5 : 1.5, -lift * 0.35],
    upperChest: [-rise * 0.6, 0, -lift * 0.1],
    neck: [-1 + rise * 0.3, look * 0.4, lift * 0.1],
    head: [2 + rise * 0.2, look * 0.6, lift * 0.15 + drift * 0.3],
    [`${side}UpperLeg`]: own(side, -1, 0, 1),
    [`${free}UpperLeg`]: own(free, -6, 0, 3),
    [`${side}LowerLeg`]: own(side, 2),
    [`${free}LowerLeg`]: own(free, 12),
    [`${side}Foot`]: own(side, 0, TOE_OUT),
    [`${free}Foot`]: own(free, 0, TOE_OUT + 4),
    [`${side}Toes`]: own(side, 0, TOE_OUT),
    [`${free}Toes`]: own(free, 0, TOE_OUT + 4),
    leftShoulder: own('left', 0, 0, -4 + rise * 1.4 + (side === 'left' ? -1.5 : 1)),
    rightShoulder: own('right', 0, 0, -4 + rise * 1.4 + (side === 'right' ? -1.5 : 1)),
    // The arm on the loaded side hangs a little behind, the free arm a little forward with a softer elbow.
    [`${side}UpperArm`]: own(side, 1, 4, -74 - rise * 0.6),
    [`${free}UpperArm`]: own(free, -6, 4, -72 - rise * 0.6),
    [`${free}LowerArm`]: own(free, 0, -20, 0),
  })
}

/**
 * A rest that carries her weight on one foot. The hips sit over the loaded foot; both feet stay planted where the
 * quiet stance puts them, so changing from one rest to another moves her weight, never her feet.
 */
function weightRest(side: Foot): AuthoredClip {
  const toward = side === 'left' ? 1 : -1
  const breaths = [0, 0.7, 1, 0.3, 0, 0.7, 1, 0.3]
  const drifts = [0, 0.5, 1, 0.6, 0, -0.4, -0.8, -0.5]
  const looks = [0, -1, -2, -1, 0.5, 1.5, 2, 1]
  const step = REST_LOOP / 8
  return {
    id: `rest-weight-${side}`,
    kind: 'rest',
    duration: REST_LOOP,
    loop: true,
    groups: ['hips', 'legs', 'torso', 'head', 'leftArm', 'rightArm'],
    bones: WHOLE_BODY,
    keys: breaths.map((breath, index) => ({
      at: index * step,
      pose: contrapposto(side, breath, drifts[index]!, looks[index]!),
      root: [toward * (0.034 + drifts[index]! * 0.003), STANCE_HIPS - 0.006 - breath * 0.002, 0.004] as Vec3,
    })),
    plant: { root: [0, STANCE_HIPS, 0], pose: STANCE },
    contacts: [
      { foot: 'left', start: 0, end: REST_LOOP, pivots: [{ kind: 'flat', start: 0, end: REST_LOOP }] },
      { foot: 'right', start: 0, end: REST_LOOP, pivots: [{ kind: 'flat', start: 0, end: REST_LOOP }] },
    ],
    exits: [0, REST_LOOP / 2],
  }
}

/** The rests besides `idle-breathe`: her weight on either foot. */
export function restClips(): AuthoredClip[] {
  return [weightRest('left'), weightRest('right')]
}

// ---------------------------------------------------------------------------------------------------------------------
// Nod

/**
 * An agreeing nod: a small lift before the first dip, a deeper first dip carried by the neck and the head with the
 * upper chest following, a smaller second dip, and a settle. The eyes stay with the person, so only the trunk and head
 * move.
 */
function nodClip(): AuthoredClip {
  const bones: LibraryBone[] = ['upperChest', 'neck', 'head']
  const rest = stanceOf(bones)
  const dip = (head: number, neck: number, chest: number) => offset(rest, { upperChest: [chest, 0, 0], neck: [neck, 0, 0], head: [head, 0, 0.6 * head / 14] })
  return {
    id: 'nod',
    kind: 'gesture',
    duration: 1.2,
    loop: false,
    groups: ['torso', 'head'],
    bones,
    keys: [
      { at: 0, pose: rest },
      { at: 0.14, pose: dip(-3, -1, -0.5) },
      { at: 0.34, pose: dip(15, 6, 2) },
      { at: 0.52, pose: dip(1, 0.5, 0.5) },
      { at: 0.68, pose: dip(8, 3, 1) },
      { at: 0.84, pose: dip(1.5, 0.5, 0) },
      { at: 1.2, pose: rest },
    ],
    contacts: [],
    phases: { prepare: [0, 0.16], stroke: [0.16, 0.74], hold: [0.74, 0.86], recover: [0.86, 1.2] },
    accents: [0.34, 0.68],
    exits: [0, 0.86, 1.2],
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// Bow

/**
 * A polite whole-body bow. The chest rises a little first; the hips fold and draw back over the heels so her weight
 * stays above her feet; the arms hang forward with the torso and the head drops last. She holds, rises chest first with
 * the head following, and settles through a small overshoot into the stance. Both feet stay planted throughout.
 */
function bowClip(): AuthoredClip {
  const end = 2.6
  const bowed = (depth: number, head: number, arms: number): KeyPose => offset(STANCE, {
    hips: [18 * depth, 0, 0],
    spine: [7 * depth, 0, 0],
    chest: [6 * depth, 0, 0],
    upperChest: [3 * depth, 0, 0],
    neck: [3 * depth, 0, 0],
    head: [head, 0, 0],
    // The thighs stay near vertical while the pelvis tips, so the knees do not drive forward.
    leftUpperLeg: own('left', -16 * depth, 0, 0),
    rightUpperLeg: own('right', -16 * depth, 0, 0),
    leftLowerLeg: own('left', 3 * depth),
    rightLowerLeg: own('right', 3 * depth),
    ...hang('left', 30 * arms, 6 * arms, 14 * arms),
    ...hang('right', 30 * arms, 6 * arms, 14 * arms),
    leftShoulder: own('left', 0, -6 * arms, 3 * arms),
    rightShoulder: own('right', 0, -6 * arms, 3 * arms),
  })
  const root = (depth: number, rise = 0): Vec3 => [0, STANCE_HIPS - 0.014 * depth + rise, -0.07 * depth]
  return {
    id: 'bow',
    kind: 'gesture',
    duration: end,
    loop: false,
    groups: ['hips', 'legs', 'torso', 'head', 'leftArm', 'rightArm'],
    bones: WHOLE_BODY,
    keys: [
      { at: 0, pose: STANCE, root: root(0) },
      { at: 0.22, pose: offset(STANCE, { chest: [-2, 0, 0], upperChest: [-1, 0, 0], head: [-1, 0, 0] }), root: root(0, 0.002) },
      { at: 0.62, pose: bowed(0.7, 3, 0.6), root: root(0.7) },
      { at: 0.92, pose: bowed(1, 9, 1), root: root(1) },
      { at: 1.25, pose: bowed(1.02, 10, 1.02), root: root(1.02) },
      { at: 1.5, pose: bowed(0.98, 9, 1), root: root(0.98) },
      // The chest leads the rise; the head and arms follow late.
      { at: 1.9, pose: bowed(0.4, 7, 0.6), root: root(0.4) },
      { at: 2.2, pose: offset(bowed(0, 1.5, 0.15), { chest: [-1.5, 0, 0] }), root: root(0, 0.002) },
      { at: end, pose: STANCE, root: root(0) },
    ],
    contacts: [
      { foot: 'left', start: 0, end, pivots: [{ kind: 'flat', start: 0, end }] },
      { foot: 'right', start: 0, end, pivots: [{ kind: 'flat', start: 0, end }] },
    ],
    phases: { prepare: [0, 0.24], stroke: [0.24, 0.94], hold: [0.94, 1.5], recover: [1.5, end] },
    accents: [0.92],
    exits: [0, 1.5, end],
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// Touch reactions

/**
 * A touch on her `side`: the shoulders hunch and the ribs pull away within a tenth of a second, the head turns to see
 * what touched her, the near arm draws in, then she holds a beat, eases back down and settles. Her feet and hips stay.
 */
function flinchClip(side: Foot): AuthoredClip {
  const away = side === 'right' ? 1 : -1
  const bones: LibraryBone[] = [...UPPER, ...ARM_BONES('left'), ...ARM_BONES('right')]
  const rest = stanceOf(bones)
  const recoil = (k: number, look: number): KeyPose => offset(rest, {
    // Positive roll about +Z tilts the trunk toward her right; she leans away from the touch.
    spine: [-1 * k, away * -2 * k, away * -3 * k],
    chest: [-2.5 * k, away * -3 * k, away * -4 * k],
    upperChest: [-1 * k, 0, away * -1.5 * k],
    neck: [0, -away * 8 * look, away * 2 * k],
    head: [-2 * k + 3 * look, -away * 16 * look, away * 4 * k],
    [`${side}Shoulder`]: own(side, 0, -3 * k, 10 * k),
    [`${side === 'left' ? 'right' : 'left'}Shoulder`]: own(side === 'left' ? 'right' : 'left', 0, 0, 5 * k),
    ...hang(side, 8 * k, -4 * k, 34 * k, 10 * k),
  })
  const end = 1.7
  const clip: AuthoredClip = {
    id: `react-touch-${side}`,
    kind: 'gesture',
    duration: end,
    loop: false,
    groups: ['torso', 'head', 'leftArm', 'rightArm'],
    bones,
    keys: [
      { at: 0, pose: rest },
      { at: 0.12, pose: recoil(1, 0.3) },
      { at: 0.3, pose: recoil(0.85, 1) },
      { at: 0.62, pose: recoil(0.65, 1.05) },
      { at: 1.05, pose: recoil(0.2, 0.55) },
      { at: 1.35, pose: recoil(-0.06, 0.15) },
      { at: end, pose: rest },
    ],
    contacts: [],
    phases: { prepare: [0, 0.04], stroke: [0.04, 0.32], hold: [0.32, 0.64], recover: [0.64, end] },
    accents: [0.12],
    exits: [0, 0.64, end],
  }
  return clip
}

/**
 * A pat on the head: she ducks into it with the shoulders rising, the head tilting and the hands lifting a little in
 * front, sways once while it lasts, and rises back with the head last.
 */
function headPatClip(): AuthoredClip {
  const bones: LibraryBone[] = [...UPPER, ...ARM_BONES('left'), ...ARM_BONES('right')]
  const rest = stanceOf(bones)
  const duck = (k: number, tilt: number, hands: number): KeyPose => offset(rest, {
    spine: [2 * k, 0, 0],
    chest: [2 * k, 0, tilt * 0.3],
    upperChest: [1 * k, 0, 0],
    neck: [5 * k, 0, tilt * 0.4],
    head: [9 * k, tilt * 0.5, tilt],
    leftShoulder: own('left', 0, -2 * k, 8 * k),
    rightShoulder: own('right', 0, -2 * k, 8 * k),
    ...hang('left', 22 * hands, -6 * hands, 48 * hands, 8 * hands),
    ...hang('right', 22 * hands, -6 * hands, 48 * hands, 8 * hands),
  })
  const end = 2.4
  return {
    id: 'react-head-pat',
    kind: 'gesture',
    duration: end,
    loop: false,
    groups: ['torso', 'head', 'leftArm', 'rightArm'],
    bones,
    keys: [
      { at: 0, pose: rest },
      { at: 0.18, pose: duck(1, 3, 0.5) },
      { at: 0.45, pose: duck(1.1, 7, 1) },
      { at: 0.9, pose: duck(1, -2, 1) },
      { at: 1.3, pose: duck(1.05, 5, 0.95) },
      { at: 1.75, pose: duck(0.4, 2, 0.4) },
      { at: 2.05, pose: duck(-0.08, 0, 0) },
      { at: end, pose: rest },
    ],
    contacts: [],
    phases: { prepare: [0, 0.06], stroke: [0.06, 0.46], hold: [0.46, 1.32], recover: [1.32, end] },
    accents: [0.18],
    exits: [0, 1.32, end],
  }
}

/** The nod, the bow and the touch reactions. */
export function actingClips(): AuthoredClip[] {
  const right = flinchClip('right')
  const left = mirrorClip(right, 'react-touch-left')
  return [nodClip(), bowClip(), right, left, headPatClip()]
}
