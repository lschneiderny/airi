import type { BodyGroup, Contact, Foot, LibraryBone, Track } from '../src/format'
import type { Vec3 } from '../src/math'

/**
 * A key pose in degrees, YXZ as `fromEulerDegrees` reads them. Every bone is local to its parent except the feet and
 * toes, which are keyed against the ground, the way an animator keys a planted foot. A bone a key leaves out is
 * interpolated between the keys that name it.
 */
export type KeyPose = Partial<Record<LibraryBone, Vec3>>

export interface Key {
  /** Seconds from the start of the clip; continuation keys may lie outside it. */
  at: number
  pose: KeyPose
  /** The hips position in leg lengths, ground at y = 0, facing +Z. Planted feet follow it by IK. */
  root?: Vec3
}

/** An authored clip: what the bake turns into a track. */
export interface AuthoredClip {
  id: string
  kind: Track['kind']
  duration: number
  loop: boolean
  groups: BodyGroup[]
  bones: LibraryBone[]
  keys: Key[]
  /** Contacts in seconds. A planted pivot stays where it landed while the keyed root moves over it. */
  contacts: Contact[]
  /**
   * Where planted feet stand, as a pose and hips position: a rest that shifts her weight keeps her feet where this pose
   * puts them instead of where its own first key would. Without it a foot plants where it first touches down.
   */
  plant?: { root: Vec3, pose: KeyPose }
  exits: number[]
  phases?: Track['phases']
  accents?: number[]
  handTargets?: Track['handTargets']
}

export interface AuthoredTravel {
  clip: AuthoredClip
  role: 'start' | 'stride' | 'stop' | 'step'
  foot: Foot
  /** The widest heading change, degrees, and the seconds over which the foot that does not step carries it. */
  turn: { max: number, start: number, end: number }
}

const MIRROR_BONE: Partial<Record<LibraryBone, LibraryBone>> = {}
for (const bone of ['UpperLeg', 'LowerLeg', 'Foot', 'Toes', 'Shoulder', 'UpperArm', 'LowerArm', 'Hand'] as const) {
  MIRROR_BONE[`left${bone}`] = `right${bone}`
  MIRROR_BONE[`right${bone}`] = `left${bone}`
}

export function mirrorBone(bone: LibraryBone): LibraryBone {
  return MIRROR_BONE[bone] ?? bone
}

/** The same pose on the other side: left and right swap, and yaw and roll change sign. */
export function mirrorPose(pose: KeyPose): KeyPose {
  const out: KeyPose = {}
  for (const [bone, [x, y, z]] of Object.entries(pose) as [LibraryBone, Vec3][])
    out[mirrorBone(bone)] = [x, -y, -z]
  return out
}

export function mirrorFoot(foot: Foot): Foot {
  return foot === 'left' ? 'right' : 'left'
}

export function mirrorRoot([x, y, z]: Vec3): Vec3 {
  return [-x, y, z]
}

/** The clip on the other side, under a new id. */
export function mirrorClip(clip: AuthoredClip, id: string): AuthoredClip {
  return {
    ...clip,
    id,
    groups: clip.groups.map(group => group === 'leftArm' ? 'rightArm' : group === 'rightArm' ? 'leftArm' : group),
    bones: clip.bones.map(mirrorBone),
    keys: clip.keys.map(key => ({ at: key.at, pose: mirrorPose(key.pose), ...(key.root ? { root: mirrorRoot(key.root) } : {}) })),
    contacts: clip.contacts.map(contact => ({ ...contact, foot: mirrorFoot(contact.foot) })),
    handTargets: clip.handTargets?.map(target => ({ ...target, hand: mirrorFoot(target.hand), direction: [-target.direction[0], target.direction[1], target.direction[2]] })),
  }
}

/** A side's arm or leg, keyed in its own terms: `side('right', ...)` mirrors yaw and roll so both sides read alike. */
export function own(side: Foot, x: number, y = 0, z = 0): Vec3 {
  return side === 'left' ? [x, y, z] : [x, -y, -z]
}
