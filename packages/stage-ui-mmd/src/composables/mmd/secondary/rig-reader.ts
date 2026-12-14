import type { PmxObject } from '@moeru/three-mmd'
import type { SecondaryRig } from '@proj-airi/motion-driver-humanoid/secondary-solver'

import { COLLIDER_BOX, COLLIDER_CAPSULE, COLLIDER_SPHERE } from '@proj-airi/motion-driver-humanoid/secondary-solver'
import { Euler, Matrix4, Quaternion, Vector3 } from 'three'

/** PMX physics mode 0: the body follows its bone. Modes 1 and 2 are simulated and read alike. */
const FOLLOW_BONE = 0
const SHAPE_SPHERE = 0
const SHAPE_BOX = 1
/** A body centre or a bone end this close to the bone's head gives the bone no direction. */
const ON_HEAD = 1e-3
/** A sideways joint that lets its bodies part by more than this is no link. */
const FREE_LINK_SLACK = 5
/** Link samples sit at least this far apart, and a link has at most `MAX_LINK_SAMPLES` of them. */
const MIN_LINK_SAMPLE_SPACING = 0.6
const MAX_LINK_SAMPLES = 4

type Vec3 = readonly [number, number, number]

/** The parts of a loaded PMX the reader reads. `mmd.pmx` satisfies it; values are post-parse, as the loader gives them. */
export interface MMDSecondaryRigSource {
  readonly bones: readonly Pick<PmxObject.Bone, 'position' | 'parentBoneIndex' | 'tailPosition'>[]
  readonly rigidBodies: readonly Pick<PmxObject.RigidBody, 'boneIndex' | 'physicsMode' | 'shapeType' | 'shapeSize' | 'shapePosition' | 'shapeRotation' | 'mass' | 'linearDamping' | 'collisionGroup' | 'collisionMask'>[]
  readonly joints: readonly Pick<PmxObject.Joint, 'rigidbodyIndexA' | 'rigidbodyIndexB' | 'rotation' | 'positionMin' | 'positionMax' | 'rotationMin' | 'rotationMax' | 'springPosition' | 'springRotation'>[]
}

/** Joints the reader leaves out, by why. */
export type MMDIgnoredJointKind
  /** A second joint that would hang a bone that is already hung. */
  = | 'second-hang'
  /** A joint between a bone and one of its ancestors that is not its hang joint. */
    | 'ancestor'
  /** A joint from a simulated body whose parent bone is simulated to a bone-following body. */
    | 'simulated-parent-to-follow'
  /** A joint whose child end is a bone's further body. */
    | 'further-child'
  /** A sideways joint with a further body at either end. */
    | 'sideways-further'
  /** A joint between two bodies of one bone. */
    | 'same-bone'
  /** A sideways joint that lets its bodies part by more than 5 units, or has a free position axis. */
    | 'loose-sideways'

const MMD_IGNORED_JOINT_KINDS: readonly MMDIgnoredJointKind[] = ['second-hang', 'ancestor', 'simulated-parent-to-follow', 'further-child', 'sideways-further', 'same-bone', 'loose-sideways']

/** What the reader made of one author's physics rig. */
export interface MMDSecondaryRigReport {
  /** Bones the solver swings: one segment each. */
  simulatedBones: number
  ignoredJoints: Record<MMDIgnoredJointKind, number>
  /** Simulated bodies without a valid bone index, dropped with their joints. */
  droppedBodies: number
  /**
   * Bones with a simulated body that keep their drawn rotation: under a bone the reader cannot simulate, or with no
   * direction to swing.
   */
  drawnBones: number
}

/** The tables of the solver, and what the service needs to fill its frame inputs and write bones back. */
export interface MMDSecondaryRigTables {
  rig: SecondaryRig
  /** The springs of the author's hang joints, per segment; Infinity for none. `applyHang` reads them. */
  authorCompliance: Float64Array
  /** Per segment, the bone it swings, parents first. */
  segmentBone: Int32Array
  /**
   * Per particle, the bone that carries it when hair and cloth are at rest: the nearest ancestor the skeleton places,
   * or -1 for the model's root.
   */
  particleAnchor: Int32Array
  /** Per particle, where it is at rest, in model space. */
  restPosition: Float64Array
  /** Per collider, the bone-following body it is. */
  colliderBody: Int32Array
  /** Bones with a simulated body that the service holds at their drawn rotation. */
  drawnBones: Int32Array
  report: MMDSecondaryRigReport
}

/** The widest turn a joint allows on any axis, or PI when an axis is free (its lower limit above its upper). */
function widestLimit(min: Vec3, max: Vec3): number {
  let widest = 0
  for (let axis = 0; axis < 3; axis++) {
    if (min[axis] > max[axis])
      return Infinity
    widest = Math.max(widest, Math.abs(min[axis]), Math.abs(max[axis]))
  }
  return widest
}

/**
 * How far a sideways joint lets the distance between two particles fall short of its rest value and pass it. Bullet's
 * joint limits the position of B's frame against A's along each axis of the joint's frame, and the limits need not be
 * symmetric: many skirts let neighbouring panels part but not close in, so each row holds its width. The distance from
 * `a` to `b` after B moves by any offset inside that box ranges from the box's nearest point to its farthest corner.
 */
function linkRange(joint: MMDSecondaryRigSource['joints'][number], a: Vector3, b: Vector3): { shorten: number, lengthen: number } {
  const [x, y, z] = joint.rotation
  const along = b.clone().sub(a).applyQuaternion(new Quaternion().setFromEuler(new Euler(x, y, z, 'YXZ')).invert())
  const rest = along.length()
  const nearest = new Vector3()
  let farthest = 0
  for (let axis = 0; axis < 3; axis++)
    nearest.setComponent(axis, along.getComponent(axis) + Math.min(Math.max(-along.getComponent(axis), joint.positionMin[axis]), joint.positionMax[axis]))
  for (let corner = 0; corner < 8; corner++) {
    const offset = new Vector3()
    for (let axis = 0; axis < 3; axis++)
      offset.setComponent(axis, along.getComponent(axis) + ((corner >> axis) & 1 ? joint.positionMax[axis] : joint.positionMin[axis]))
    farthest = Math.max(farthest, offset.length())
  }
  return { shorten: rest - nearest.length(), lengthen: farthest - rest }
}

/** How many bend angles `bendRange` tries across its range. */
const BEND_STEPS = 16
/** A row whose middle rests closer than this to the line between its neighbours is drawn straight. */
const STRAIGHT_HEIGHT = 1e-6

/**
 * The signed height of `b` over the line from `a` to `c`, measured in the plane across `axis`, along
 * `normalize((c - a) x axis)`: the quantity a bend keeps. Null when the line runs along the axis.
 */
function bendHeight(a: Vector3, b: Vector3, c: Vector3, axis: Vector3): number | null {
  const normal = c.clone().sub(a).cross(axis)
  const length = normal.length()
  if (length < 1e-6)
    return null
  return b.clone().sub(a.clone().add(c).multiplyScalar(0.5)).dot(normal) / length
}

/**
 * The lowest and highest signed height of `b` over the line from `a` to `c` (`bendHeight`) when the corner at `b`,
 * seen along `axis`, opens or closes by up to `turn`, no further than straight, and its two sides keep their lengths.
 * A row drawn straight may bend to either side.
 */
function bendRange(a: Vector3, b: Vector3, c: Vector3, axis: Vector3, turn: number): { low: number, high: number } | null {
  const flat = (v: Vector3) => {
    const offset = v.clone().sub(b)
    return offset.addScaledVector(axis, -offset.dot(axis))
  }
  const toA = flat(a)
  const toC = flat(c)
  const rest = bendHeight(a, b, c, axis)
  if (rest === null || toA.length() < 1e-6 || toC.length() < 1e-6)
    return null
  // In the plane across the axis: b at the origin, a along x, c at the corner's angle.
  const angle = toA.angleTo(toC)
  const height = (corner: number): number => {
    const cx = toC.length() * Math.cos(corner)
    const cy = toC.length() * Math.sin(corner)
    const ax = toA.length()
    const chord = Math.hypot(cx - ax, cy)
    return chord < 1e-9 ? 0 : (ax * cy) / chord
  }
  // The plane's sense: the one that gives the rest height its sign.
  const sense = rest * height(angle) >= 0 ? 1 : -1
  let low = Infinity
  let high = -Infinity
  // The range stops at the straight corner, so the row never bends through to the other side.
  for (let k = 0; k <= BEND_STEPS; k++) {
    const corner = Math.min(Math.max(angle - turn + 2 * turn * k / BEND_STEPS, 1e-3), Math.PI)
    const value = sense * height(corner)
    low = Math.min(low, value)
    high = Math.max(high, value)
  }
  // A row drawn straight has no side of its own, so it may bend to either.
  if (Math.abs(rest) < STRAIGHT_HEIGHT) {
    const limit = Math.max(-low, high)
    return { low: -limit, high: limit }
  }
  return { low, high }
}

/** The model-space transform of a body at rest, as Bullet's adapter places it: its position and its YXZ rotation. */
export function mmdBodyRestMatrix(body: Pick<PmxObject.RigidBody, 'shapePosition' | 'shapeRotation'>): Matrix4 {
  const [x, y, z] = body.shapeRotation
  return new Matrix4().compose(new Vector3(...body.shapePosition), new Quaternion().setFromEuler(new Euler(x, y, z, 'YXZ')), new Vector3(1, 1, 1))
}

/** A body's radius for collision: a box's smallest half extent. */
/** How near the segment from a to b comes to the origin. */
function nearestToOrigin(a: Vector3, b: Vector3): number {
  const along = b.clone().sub(a)
  const t = along.lengthSq() < 1e-18 ? 0 : Math.min(Math.max(-a.dot(along) / along.lengthSq(), 0), 1)
  return a.clone().addScaledVector(along, t).length()
}

function bodyRadius(body: MMDSecondaryRigSource['rigidBodies'][number]): number {
  return body.shapeType === SHAPE_BOX ? Math.min(...body.shapeSize) : body.shapeSize[0]
}

/** A box is a plate when its middle half extent is at least this many times its smallest. */
const PLATE_RATIO = 2
/** A plate is sampled only from this share of its bone's length on, so a push turns the bone by at most twice as much. */
const PLATE_FROM = 0.5
/** A box whose grid would hold more points is sampled at its centre, so a malformed box cannot stall the load. */
const MAX_PLATE_SAMPLES = 64

/**
 * Where a plate on a single chain is sampled, in model space, or null for a body that is no such plate. A box's
 * collision samples have its smallest half extent as their radius, so on a plate they cover a rod along the bone and
 * leave the rest of the face the author gave the body open: an arm that presses on that rod passes through the plate's
 * mesh. A box whose middle half extent is at least twice its smallest, on a chain with no sideways link from its first
 * bone down to this one, is therefore sampled across the face its two larger axes span, inset by the radius from the
 * edges and at most `MIN_LINK_SAMPLE_SPACING` apart. A tied bone is left alone: a single chain can swing away from the
 * arm, while covering a sheet's cloth between its chains trapped the arm in it, and plates on sleeve tips below linked
 * rows kept a sleeve swinging after a jump of the skeleton.
 */
function platePoints(body: MMDSecondaryRigSource['rigidBodies'][number], linked: boolean): Vector3[] | null {
  if (body.shapeType !== SHAPE_BOX || linked)
    return null
  const axes = [0, 1, 2].sort((a, b) => body.shapeSize[a] - body.shapeSize[b])
  const radius = body.shapeSize[axes[0]]
  if (radius <= 0 || body.shapeSize[axes[1]] < PLATE_RATIO * radius)
    return null
  const countOf = (half: number) => Math.ceil(2 * (half - radius) / MIN_LINK_SAMPLE_SPACING) + 1
  if (countOf(body.shapeSize[axes[1]]) * countOf(body.shapeSize[axes[2]]) > MAX_PLATE_SAMPLES)
    return null
  const spread = (half: number) => {
    const reach = half - radius
    const count = countOf(half)
    return Array.from({ length: count }, (_, k) => -reach + 2 * reach * k / (count - 1))
  }
  const matrix = mmdBodyRestMatrix(body)
  return spread(body.shapeSize[axes[1]]).flatMap(across => spread(body.shapeSize[axes[2]]).map((along) => {
    const local = new Vector3()
    local.setComponent(axes[1], across)
    local.setComponent(axes[2], along)
    return local.applyMatrix4(matrix)
  }))
}

/**
 * How deep a sphere of `radius` at `point` sits inside a collider at `matrix`, as the solver measures it: positive
 * inside.
 */
export function mmdSampleDepth(body: MMDSecondaryRigSource['rigidBodies'][number], matrix: Matrix4, point: Vector3, radius: number): number {
  const local = point.clone().applyMatrix4(matrix.clone().invert())
  if (body.shapeType === SHAPE_BOX) {
    let outside = 0
    let room = Infinity
    for (let axis = 0; axis < 3; axis++) {
      const past = Math.abs(local.getComponent(axis)) - body.shapeSize[axis]
      if (past > 0)
        outside += past * past
      else
        room = Math.min(room, -past)
    }
    return outside > 0 ? radius - Math.sqrt(outside) : room + radius
  }
  const half = body.shapeType === SHAPE_SPHERE ? 0 : body.shapeSize[1] / 2
  const along = Math.min(Math.max(local.y, -half), half)
  return body.shapeSize[0] + radius - Math.hypot(local.x, local.y - along, local.z)
}

/**
 * Reads an author's physics rig into the secondary solver's tables once, when the model loads. The rules are the
 * "Reading the author's physics rig" section of the secondary solver spec (issue 209); the ADR
 * `docs/ai/adr/2026-12-11-secondary-solver.md` records what the solver does not model. Groups and masks are read as
 * they are, so the arm separation must run first.
 */
export function readMMDSecondaryRig(source: MMDSecondaryRigSource): MMDSecondaryRigTables {
  const { bones, rigidBodies: bodies, joints } = source
  const validBone = (bone: number) => bone >= 0 && bone < bones.length
  const parentOf = (bone: number) => validBone(bones[bone].parentBoneIndex) ? bones[bone].parentBoneIndex : -1
  const isAncestor = (ancestor: number, bone: number) => {
    for (let parent = parentOf(bone); parent >= 0; parent = parentOf(parent)) {
      if (parent === ancestor)
        return true
    }
    return false
  }
  const report: MMDSecondaryRigReport = {
    simulatedBones: 0,
    ignoredJoints: Object.fromEntries(MMD_IGNORED_JOINT_KINDS.map(kind => [kind, 0])) as Record<MMDIgnoredJointKind, number>,
    droppedBodies: 0,
    drawnBones: 0,
  }

  // Bodies: the first simulated body of a bone represents it; further bodies add their mass.
  const firstBody = new Map<number, number>()
  const boneMass = new Map<number, number>()
  const simulatedBody = (body: number) => bodies[body].physicsMode !== FOLLOW_BONE && validBone(bodies[body].boneIndex)
  bodies.forEach((body, index) => {
    if (body.physicsMode === FOLLOW_BONE)
      return
    if (!validBone(body.boneIndex)) {
      report.droppedBodies++
      return
    }
    if (!firstBody.has(body.boneIndex))
      firstBody.set(body.boneIndex, index)
    boneMass.set(body.boneIndex, (boneMass.get(body.boneIndex) ?? 0) + Math.max(body.mass, 0))
  })
  const isFirst = (body: number) => simulatedBody(body) && firstBody.get(bodies[body].boneIndex) === body

  // A bone is simulated when it has a simulated body and the skeleton places its parent, or its parent is simulated.
  // A simulated body under a bone that physics moves but the reader does not simulate keeps its drawn rotation.
  const moved = new Map<number, boolean>()
  const isMoved = (bone: number): boolean => {
    if (bone < 0)
      return false
    let value = moved.get(bone)
    if (value === undefined) {
      value = firstBody.has(bone) || isMoved(parentOf(bone))
      moved.set(bone, value)
    }
    return value
  }
  const simulated = new Set<number>()
  const drawn: number[] = []
  // Bone indices may name a parent after its child, so settle parents first by depth.
  const depth = (bone: number) => {
    let count = 0
    for (let parent = parentOf(bone); parent >= 0; parent = parentOf(parent))
      count++
    return count
  }
  const candidates = [...firstBody.keys()].sort((a, b) => depth(a) - depth(b) || a - b)
  for (const bone of candidates) {
    const parent = parentOf(bone)
    if (simulated.has(parent) || !isMoved(parent))
      simulated.add(bone)
    else
      drawn.push(bone)
  }
  const children = new Map<number, number[]>()
  for (const bone of candidates) {
    if (!simulated.has(bone))
      continue
    const parent = parentOf(bone)
    if (simulated.has(parent))
      children.set(parent, [...children.get(parent) ?? [], bone])
  }
  for (const list of children.values())
    list.sort((a, b) => a - b)
  /** The nearest ancestor the skeleton places. */
  const anchorOf = (bone: number) => {
    let parent = parentOf(bone)
    while (parent >= 0 && simulated.has(parent))
      parent = parentOf(parent)
    return parent
  }

  // Where each simulated bone points, in model space.
  const head = (bone: number) => new Vector3(...bones[bone].position)
  /** Bones whose end the reader made up from the file's tail or the body's axis, because the body sits on the head. */
  const madeUpEnd = new Set<number>()
  const pointsAt = (bone: number): Vector3 => {
    const first = children.get(bone)?.[0]
    if (first !== undefined)
      return head(first)
    const from = head(bone)
    const body = bodies[firstBody.get(bone)!]
    const centre = new Vector3(...body.shapePosition)
    if (centre.distanceTo(from) > ON_HEAD)
      return from.clone().addScaledVector(centre.sub(from), 2)
    madeUpEnd.add(bone)
    const tail = bones[bone].tailPosition
    // A tail offset is in the file's handedness; the loader flips only positions, so z flips here.
    const end = typeof tail === 'number'
      ? validBone(tail) ? head(tail) : null
      : from.clone().add(new Vector3(tail[0], tail[1], -tail[2]))
    if (end && end.distanceTo(from) > ON_HEAD)
      return end
    const lever = body.shapeType === SHAPE_SPHERE
      ? body.shapeSize[0]
      : body.shapeType === SHAPE_BOX ? body.shapeSize[1] : body.shapeSize[1] / 2 + body.shapeSize[0]
    const axis = new Vector3(0, 1, 0).applyQuaternion(new Quaternion().setFromEuler(new Euler(body.shapeRotation[0], body.shapeRotation[1], body.shapeRotation[2], 'YXZ')))
    return from.addScaledVector(axis, lever)
  }

  // Particles: every simulated bone's head, and the end of a bone without a simulated child. A bone's mass and damping
  // sit at its end, shared evenly between its children's heads.
  const positions: Vector3[] = []
  const mass: number[] = []
  const damping: number[] = []
  const anchors: number[] = []
  const headOf = new Map<number, number>()
  const endOf = new Map<number, number>()
  const order = candidates.filter(bone => simulated.has(bone))
  const placed = new Set<number>()
  const particle = (at: Vector3, anchor: number) => {
    positions.push(at)
    mass.push(0)
    damping.push(0)
    anchors.push(anchor)
    return positions.length - 1
  }
  const boneMassOf = (bone: number) => {
    const total = boneMass.get(bone) ?? 0
    return total > 0 ? total : 1
  }
  for (const bone of order) {
    const parent = parentOf(bone)
    const anchor = anchorOf(bone)
    const siblings = simulated.has(parent) ? children.get(parent)! : null
    // The first child's head is the parent's end, unless the parent has no length; then the parent's head serves.
    let index: number
    if (siblings && siblings[0] === bone)
      index = endOf.get(parent)!
    else
      index = particle(head(bone), anchor)
    if (!siblings)
      placed.add(index)
    headOf.set(bone, index)
    // A head the skeleton places stays placed, even when a zero-length parent hands it on.
    if (siblings && !placed.has(index)) {
      mass[index] += boneMassOf(parent) / siblings.length
      damping[index] = bodies[firstBody.get(parent)!].linearDamping
    }
    const kids = children.get(bone)
    const end = pointsAt(bone)
    if (end.distanceTo(head(bone)) <= ON_HEAD) {
      // No direction: the bone keeps its drawn rotation, and what hangs below it hangs from its head.
      endOf.set(bone, index)
      report.drawnBones++
    }
    else if (kids) {
      endOf.set(bone, particle(end, anchor))
    }
    else {
      const tail = particle(end, anchor)
      mass[tail] = boneMassOf(bone)
      damping[tail] = bodies[firstBody.get(bone)!].linearDamping
      endOf.set(bone, tail)
    }
  }
  // A bone without direction is a segment that keeps its drawn rotation, so it counts as drawn, not as simulated.
  report.simulatedBones = order.length - report.drawnBones
  report.drawnBones += drawn.length

  const segmentOf = new Map(order.map((bone, segment) => [bone, segment]))
  const count = order.length
  const segments = {
    count,
    from: Int32Array.from(order, bone => headOf.get(bone)!),
    to: Int32Array.from(order, bone => endOf.get(bone)!),
    parent: Int32Array.from(order, bone => segmentOf.get(parentOf(bone)) ?? -1),
    restLength: new Float64Array(count),
    limit: new Float64Array(count).fill(Math.PI),
    restoreCompliance: new Float64Array(count).fill(Infinity),
    endOnly: Uint8Array.from(order, bone => madeUpEnd.has(bone) ? 1 : 0),
  }
  for (let s = 0; s < count; s++)
    segments.restLength[s] = positions[segments.from[s]].distanceTo(positions[segments.to[s]])
  const authorCompliance = new Float64Array(count).fill(Infinity)

  // Joints.
  const links: { a: number, b: number, rest: number, shorten: number, lengthen: number, compliance: number }[] = []
  const link = (a: number, b: number, shorten: number, lengthen: number, compliance: number) => {
    if (a !== b)
      links.push({ a, b, rest: positions[a].distanceTo(positions[b]), shorten, lengthen, compliance })
  }
  const hung = new Set<number>()
  const sideLinks: { a: number, b: number, bodyA: number, bodyB: number }[] = []
  /** Per particle, the sideways links at it whose joints limit how far their bodies turn, with that limit. */
  const bendable = new Map<number, { other: number, turn: number }[]>()
  /** Whether `other` may hang the simulated bone of first body `child`. */
  const hangs = (child: number, other: number) => {
    const bone = bodies[child].boneIndex
    if (!simulated.has(bone) || !isFirst(child))
      return false
    const parent = parentOf(bone)
    return bodies[other].boneIndex === parent || (!firstBody.has(parent) && !simulatedBody(other))
  }
  for (const joint of joints) {
    const a = joint.rigidbodyIndexA
    const b = joint.rigidbodyIndexB
    if (!bodies[a] || !bodies[b] || !validBone(bodies[a].boneIndex) || !validBone(bodies[b].boneIndex))
      continue
    const boneA = bodies[a].boneIndex
    const boneB = bodies[b].boneIndex
    if (!simulatedBody(a) && !simulatedBody(b))
      continue
    if (boneA === boneB) {
      report.ignoredJoints['same-bone']++
      continue
    }
    // The hang joint: B on A first, as authors build chains, then A on B.
    const child = hangs(b, a) ? b : hangs(a, b) ? a : -1
    if (child >= 0) {
      const bone = bodies[child].boneIndex
      if (hung.has(bone)) {
        report.ignoredJoints['second-hang']++
        continue
      }
      hung.add(bone)
      const segment = segmentOf.get(bone)!
      const limit = widestLimit(joint.rotationMin, joint.rotationMax)
      segments.limit[segment] = Math.min(limit, Math.PI)
      const spring = Math.max(...joint.springRotation)
      if (spring > 0)
        authorCompliance[segment] = segments.restLength[segment] ** 2 / spring
      continue
    }
    const sideways = !isAncestor(boneA, boneB) && !isAncestor(boneB, boneA)
    const further = (body: number) => simulatedBody(body) && !isFirst(body)
    if (further(a) || further(b)) {
      // The child end is the simulated end against a bone-following body, or the end on the descendant bone.
      const childEnd = !simulatedBody(a) ? b : !simulatedBody(b) ? a : isAncestor(boneA, boneB) ? b : isAncestor(boneB, boneA) ? a : -1
      report.ignoredJoints[childEnd < 0 ? 'sideways-further' : further(childEnd) ? 'further-child' : 'ancestor']++
      continue
    }
    if (!simulatedBody(a) || !simulatedBody(b)) {
      // Not a hang joint, so the simulated bone's parent is simulated (or the reader holds the bone drawn).
      report.ignoredJoints['simulated-parent-to-follow']++
      continue
    }
    if (!sideways) {
      report.ignoredJoints.ancestor++
      continue
    }
    if (!simulated.has(boneA) || !simulated.has(boneB))
      continue
    const slack = widestLimit(joint.positionMin, joint.positionMax)
    if (slack > FREE_LINK_SLACK) {
      report.ignoredJoints['loose-sideways']++
      continue
    }
    const spring = Math.max(...joint.springPosition)
    const endA = endOf.get(boneA)!
    const endB = endOf.get(boneB)!
    const { shorten, lengthen } = linkRange(joint, positions[endA], positions[endB])
    link(endA, endB, shorten, lengthen, spring > 0 ? 1 / spring : Infinity)
    // The joint also limits how far its bodies turn against each other: the diagonals of the quad the bones span.
    const turn = widestLimit(joint.rotationMin, joint.rotationMax)
    if (turn < Math.PI / 2) {
      const reach = Math.max(segments.restLength[segmentOf.get(boneA)!], segments.restLength[segmentOf.get(boneB)!])
      const play = slack + reach * Math.sin(turn)
      link(headOf.get(boneA)!, endB, play, play, Infinity)
      link(headOf.get(boneB)!, endA, play, play, Infinity)
    }
    if (endA !== endB) {
      sideLinks.push({ a: endA, b: endB, bodyA: a, bodyB: b })
      if (turn < Math.PI / 2) {
        bendable.set(endA, [...bendable.get(endA) ?? [], { other: endB, turn }])
        bendable.set(endB, [...bendable.get(endB) ?? [], { other: endA, turn }])
      }
    }
  }
  // Where a row of sideways joints that limit turning passes through a particle, the row bends there only as far as the
  // two limits together allow, each joint turning its neighbour by its own, on its own side (`bendRange`). A particle
  // with more such neighbours is a hub.
  const endingAt = new Map<number, number>()
  for (let s = count - 1; s >= 0; s--)
    endingAt.set(segments.to[s], s)
  const bends: { a: number, b: number, c: number, segment: number, low: number, high: number }[] = []
  for (const [middle, sides] of bendable) {
    const segment = endingAt.get(middle)
    if (segment === undefined || sides.length !== 2)
      continue
    const [left, right] = sides
    const axis = positions[middle].clone().sub(positions[segments.from[segment]]).normalize()
    const range = bendRange(positions[left.other], positions[middle], positions[right.other], axis, left.turn + right.turn)
    if (range)
      bends.push({ a: left.other, b: middle, c: right.other, segment, ...range })
  }
  // Bends are for rows that repeat down a sheet: a row bent at one depth only, such as a braid's strands tied at one
  // bone, hangs through its drawn corner under its own weight, and its bend then fights the hang at rest.
  const bent = new Set(bends.map(bend => bend.b))
  const sheetBends = bends.filter(({ b, segment }) => bent.has(segments.from[segment]) || segments.from.some((from, s) => from === b && bent.has(segments.to[s])))

  // Colliders: bone-following bodies with a volume and a non-zero mask.
  const colliderBody: number[] = []
  bodies.forEach((body, index) => {
    if (body.physicsMode !== FOLLOW_BONE || !validBone(body.boneIndex) || body.collisionMask === 0)
      return
    const [x, y, z] = body.shapeSize
    const flat = body.shapeType === SHAPE_SPHERE ? x <= 0 : body.shapeType === SHAPE_BOX ? x <= 0 || y <= 0 || z <= 0 : x <= 0
    if (!flat)
      colliderBody.push(index)
  })
  const colliderMatrix = colliderBody.map(body => mmdBodyRestMatrix(bodies[body]))
  const touches = (a: number, b: number) =>
    ((1 << bodies[a].collisionGroup) & bodies[b].collisionMask) !== 0 && ((1 << bodies[b].collisionGroup) & bodies[a].collisionMask) !== 0
  const touchable = (body: number) => colliderBody.flatMap((collider, index) => touches(body, collider) ? [index] : [])

  // Joint groups: the connected sets of simulated bodies under the author's joints, as the layer crossing measure reads them.
  const groupRoot = bodies.map((_, index) => index)
  const groupOf = (body: number): number => {
    while (groupRoot[body] !== body) {
      groupRoot[body] = groupRoot[groupRoot[body]]
      body = groupRoot[body]
    }
    return body
  }
  for (const joint of joints) {
    const a = joint.rigidbodyIndexA
    const b = joint.rigidbodyIndexB
    if (bodies[a] && bodies[b] && simulatedBody(a) && simulatedBody(b))
      groupRoot[groupOf(a)] = groupOf(b)
  }

  // Samples: each bone's end and middle, and evenly spaced points along each sideways link. They meet colliders and,
  // across joint groups, each other. A body whose centre lies off its bone's line by more than its radius also gets a
  // sample at its centre, which the bone carries rigidly and which meets colliders only.
  const samples: { a: number, b: number, t: number, radius: number, candidates: number[], bodies: number[], carrier: number, at: Vector3 | null, anchor: number }[] = []
  const linked = new Set(sideLinks.flatMap(({ a, b }) => [a, b]))
  /** Whether a bone or a simulated bone above it has a sideways link at its head or its end. */
  const tied = (bone: number): boolean => simulated.has(bone) && (linked.has(headOf.get(bone)!) || linked.has(endOf.get(bone)!) || tied(parentOf(bone)))
  order.forEach((bone, segment) => {
    if (segments.restLength[segment] <= 0)
      return
    const body = firstBody.get(bone)!
    const anchor = anchorOf(bone)
    const candidates = touchable(body)
    const radius = bodyRadius(bodies[body])
    const head = segments.from[segment]
    const end = segments.to[segment]
    samples.push({ a: end, b: end, t: 0, radius, candidates, bodies: [body], carrier: -1, at: null, anchor })
    samples.push({ a: head, b: end, t: 0.5, radius, candidates, bodies: [body], carrier: -1, at: null, anchor })
    const line = positions[end].clone().sub(positions[head])
    const carry = (at: Vector3, off: number) => {
      const along = at.clone().sub(positions[head]).dot(line) / line.lengthSq()
      if (at.distanceTo(positions[head].clone().lerp(positions[end], along)) > off)
        samples.push({ a: head, b: end, t: Math.min(Math.max(along, 0), 1), radius, candidates, bodies: [body], carrier: segment, at, anchor })
    }
    const plate = platePoints(bodies[body], tied(bone))
    // A push at a share `t` along the bone moves its end by the depth over `t`, so a plate point near the head throws
    // the bone when a collider pins the plate against another; only the half nearest the end is sampled. The plate's
    // edge columns sit one radius in from its edges, so on the narrowest plate they lie exactly one radius off the line.
    if (plate)
      plate.filter(at => at.clone().sub(positions[head]).dot(line) / line.lengthSq() >= PLATE_FROM).forEach(at => carry(at, radius * (1 - 1e-6)))
    else
      carry(new Vector3(...bodies[body].shapePosition), radius)
  })
  for (const { a, b, bodyA, bodyB } of sideLinks) {
    // A link sample meets a collider only when both of the link's bodies may touch it.
    const candidates = touchable(bodyA).filter(collider => touches(bodyB, colliderBody[collider]))
    const radius = Math.min(bodyRadius(bodies[bodyA]), bodyRadius(bodies[bodyB]))
    const rest = positions[a].distanceTo(positions[b])
    const between = Math.min(Math.max(Math.ceil(rest / Math.max(2 * radius, MIN_LINK_SAMPLE_SPACING)) - 1, 0), MAX_LINK_SAMPLES)
    for (let k = 1; k <= between; k++)
      samples.push({ a, b, t: k / (between + 1), radius, candidates, bodies: [bodyA, bodyB], carrier: -1, at: null, anchor: anchors[a] === anchors[b] ? anchors[a] : -1 })
  }
  // A sample the author drew inside a collider it may touch may stay as deep as it rests.
  const restOf = (sample: typeof samples[number]) => sample.at ?? positions[sample.a].clone().lerp(positions[sample.b], sample.t)
  const allowance = samples.flatMap(sample => sample.candidates.map((collider) => {
    const at = restOf(sample)
    const depth = mmdSampleDepth(bodies[colliderBody[collider]], colliderMatrix[collider], at, sample.radius)
    return Math.max(depth, 0)
  }))
  // A row of bends that closes on itself goes round the body, as a skirt does. Each round collider is classed once
  // against it, in the drawn pose: inside (a thigh), outside (an arm), or neither when it straddles the row.
  const middleOf = new Map(sheetBends.map((bend, k) => [bend.b, k]))
  const ringOf = new Int32Array(sheetBends.length).fill(-1)
  const rings: { centre: Vector3, axis: Vector3, inner: number, outer: number }[] = []
  sheetBends.forEach((start, k) => {
    if (ringOf[k] >= 0)
      return
    const row = [k]
    let previous = start.b
    let at = middleOf.get(start.c)
    while (at !== undefined && at !== k && row.length <= sheetBends.length) {
      row.push(at)
      const bend = sheetBends[at]
      const next = bend.a === previous ? bend.c : bend.a
      previous = bend.b
      at = middleOf.get(next)
    }
    if (at !== k || row.length < 3)
      return
    const centre = row.reduce((sum, b) => sum.add(positions[sheetBends[b].b]), new Vector3()).divideScalar(row.length)
    const axis = row.reduce((sum, b) => sum.add(positions[segments.to[sheetBends[b].segment]].clone().sub(positions[segments.from[sheetBends[b].segment]])), new Vector3()).normalize()
    const radial = (point: Vector3) => {
      const offset = point.clone().sub(centre)
      return offset.addScaledVector(axis, -offset.dot(axis))
    }
    // Seen down the axis the row is a polygon: nothing farther than its farthest corner is inside it, and, when it
    // winds round its centre, nothing nearer than its nearest edge is outside. A concave row may not: then nothing is
    // inside.
    const corners = row.map(b => radial(positions[sheetBends[b].b]))
    const outer = Math.max(...corners.map(corner => corner.length()))
    const winding = corners.reduce((sum, corner, i) => {
      const next = corners[(i + 1) % corners.length]
      return sum + Math.atan2(corner.clone().cross(next).dot(axis), corner.dot(next))
    }, 0)
    const inner = Math.abs(winding) > Math.PI
      ? Math.min(...corners.map((corner, i) => nearestToOrigin(corner, corners[(i + 1) % corners.length])))
      : 0
    row.forEach(b => ringOf[b] = rings.length)
    rings.push({ centre, axis, inner, outer })
  })
  // The side of each sheet bend's normal, (c - a) x d as the solver takes it, that faces away from its ring's axis.
  const outward = sheetBends.map((bend, k) => {
    const ring = rings[ringOf[k]]
    if (!ring)
      return 0
    const along = positions[segments.to[bend.segment]].clone().sub(positions[segments.from[bend.segment]])
    const normal = positions[bend.c].clone().sub(positions[bend.a]).cross(along)
    const offset = positions[bend.b].clone().sub(ring.centre)
    return Math.sign(normal.dot(offset.addScaledVector(ring.axis, -offset.dot(ring.axis))))
  })
  // 1 when a collider stays outside a ring, -1 inside it, 0 neither: its axis seen down the ring's axis, the collider's
  // radius clear of the ring's polygon.
  const classOf = (ring: typeof rings[number], collider: number) => {
    const body = bodies[colliderBody[collider]]
    if (body.shapeType === SHAPE_BOX)
      return 0
    const matrix = colliderMatrix[collider]
    const centre = new Vector3().setFromMatrixPosition(matrix)
    const half = body.shapeType === SHAPE_SPHERE ? 0 : body.shapeSize[1] / 2
    const up = new Vector3().setFromMatrixColumn(matrix, 1)
    const a = centre.clone().addScaledVector(up, -half)
    const b = centre.clone().addScaledVector(up, half)
    // The axis seen down the ring's axis: its nearest and farthest distance from the ring's centre line.
    const flat = (point: Vector3) => {
      const offset = point.clone().sub(ring.centre)
      return offset.addScaledVector(ring.axis, -offset.dot(ring.axis))
    }
    const near = nearestToOrigin(flat(a), flat(b))
    const far = Math.max(flat(a).length(), flat(b).length())
    const reach = body.shapeSize[0]
    return near - reach > ring.outer ? 1 : far + reach < ring.inner ? -1 : 0
  }
  // Each sample's bend, as the solver picks it.
  const neighbourOf = new Map<number, number>()
  sheetBends.forEach((bend, k) => {
    if (!neighbourOf.has(bend.a))
      neighbourOf.set(bend.a, k)
    if (!neighbourOf.has(bend.c))
      neighbourOf.set(bend.c, k)
  })
  const bendOf = (sample: typeof samples[number]) => middleOf.get(sample.b) ?? middleOf.get(sample.a) ?? neighbourOf.get(sample.b) ?? neighbourOf.get(sample.a) ?? -1
  const ringSide = samples.flatMap((sample) => {
    const bend = bendOf(sample)
    const ring = bend >= 0 ? rings[ringOf[bend]] : undefined
    return sample.candidates.map((collider) => {
      if (!ring || outward[bend] === 0 || bodies[colliderBody[collider]].boneIndex === sample.anchor)
        return 0
      // Away from a collider outside the ring is toward its inside, against the outward normal.
      return -classOf(ring, collider) * outward[bend]
    })
  })
  const candidateStart = new Int32Array(samples.length)
  for (let s = 1; s < samples.length; s++)
    candidateStart[s] = candidateStart[s - 1] + samples[s - 1].candidates.length

  const rig: SecondaryRig = {
    particleCount: positions.length,
    inverseMass: Float64Array.from(mass, value => value > 0 ? 1 / value : 0),
    damping: Float64Array.from(damping),
    segments,
    links: {
      count: links.length,
      a: Int32Array.from(links, l => l.a),
      b: Int32Array.from(links, l => l.b),
      rest: Float64Array.from(links, l => l.rest),
      shorten: Float64Array.from(links, l => l.shorten),
      lengthen: Float64Array.from(links, l => l.lengthen),
      compliance: Float64Array.from(links, l => l.compliance),
    },
    bends: {
      count: sheetBends.length,
      a: Int32Array.from(sheetBends, bend => bend.a),
      b: Int32Array.from(sheetBends, bend => bend.b),
      c: Int32Array.from(sheetBends, bend => bend.c),
      segment: Int32Array.from(sheetBends, bend => bend.segment),
      low: Float64Array.from(sheetBends, bend => bend.low),
      high: Float64Array.from(sheetBends, bend => bend.high),
    },
    samples: {
      count: samples.length,
      a: Int32Array.from(samples, s => s.a),
      b: Int32Array.from(samples, s => s.b),
      t: Float64Array.from(samples, s => s.t),
      radius: Float64Array.from(samples, s => s.radius),
      carrier: Int32Array.from(samples, s => s.carrier),
      candidateStart,
      candidateCount: Int32Array.from(samples, s => s.candidates.length),
      candidates: Int32Array.from(samples.flatMap(s => s.candidates)),
      allowance: Float64Array.from(allowance),
      hangsFrom: Uint8Array.from(samples.flatMap(s => s.candidates.map(collider => bodies[colliderBody[collider]].boneIndex === s.anchor ? 1 : 0))),
      ringSide: Int8Array.from(ringSide),
      group: Int32Array.from(samples, s => groupOf(s.bodies[0])),
      collisionGroups: Int32Array.from(samples, s => s.bodies.reduce((bits, body) => bits | 1 << bodies[body].collisionGroup, 0)),
      collisionMask: Int32Array.from(samples, s => s.bodies.reduce((mask, body) => mask & bodies[body].collisionMask, -1)),
      rest: Float64Array.from(samples.flatMap(s => restOf(s).toArray())),
    },
    colliders: {
      count: colliderBody.length,
      kind: Uint8Array.from(colliderBody, body => bodies[body].shapeType === SHAPE_SPHERE ? COLLIDER_SPHERE : bodies[body].shapeType === SHAPE_BOX ? COLLIDER_BOX : COLLIDER_CAPSULE),
      radius: Float64Array.from(colliderBody, body => bodies[body].shapeType === SHAPE_BOX ? 0 : bodies[body].shapeSize[0]),
      halfExtents: Float64Array.from(colliderBody.flatMap(body => bodies[body].shapeSize)),
      boundRadius: Float64Array.from(colliderBody, (body) => {
        const [x, y, z] = bodies[body].shapeSize
        return bodies[body].shapeType === SHAPE_SPHERE ? x : bodies[body].shapeType === SHAPE_BOX ? Math.hypot(x, y, z) : x + y / 2
      }),
    },
  }
  return {
    rig,
    authorCompliance,
    segmentBone: Int32Array.from(order),
    particleAnchor: Int32Array.from(anchors),
    restPosition: Float64Array.from(positions.flatMap(position => position.toArray())),
    colliderBody: Int32Array.from(colliderBody),
    drawnBones: Int32Array.from(drawn),
    report,
  }
}
