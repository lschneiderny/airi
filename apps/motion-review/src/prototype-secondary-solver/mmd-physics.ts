// PROTOTYPE, throwaway. Builds the particle solver's tables from a PMX model's own physics rig and runs it in place
// of Ammo, behind the same `PhysicsService` the model already takes.
//
// What it reads from the file and how:
// - a bone with a simulated body is one segment: it swings about its head and points at its first simulated child,
//   or at twice its body's centre when it has none;
// - the joint to its parent gives the cone it may swing in and, when the author set one, the spring back;
// - a joint between bodies of two chains is a distance link with the joint's own slack and spring;
// - a locked joint is a limit of zero, which the solver holds softly, as Bullet does;
// - bone-following bodies are the colliders, filtered by the author's groups and masks.
// Not modelled: twist, friction, and simulated bodies touching each other.

import type { MMD, PhysicsFactory, PhysicsService } from '@moeru/three-mmd'
import type { Bone } from 'three'

import type { SecondaryRig, SecondarySolverOptions } from './solver'

import { Euler, Matrix4, Object3D, Quaternion, Vector3 } from 'three'

import { COLLIDER_BOX, COLLIDER_CAPSULE, COLLIDER_SPHERE, SecondarySolver } from './solver'

const FOLLOW_BONE = 0
const SHAPE_SPHERE = 0
const SHAPE_BOX = 1

/** A sideways joint that lets its bodies part by more than this is no link at all. */
const FREE_LINK_SLACK = 5

type Vec3 = readonly [number, number, number]

function freeAxis(min: number, max: number): boolean {
  return min > max
}

/** The widest turn a joint allows on any axis, or PI when an axis is free. */
function coneLimit(rotationMin: Vec3, rotationMax: Vec3): number {
  let widest = 0
  for (let axis = 0; axis < 3; axis++) {
    if (freeAxis(rotationMin[axis], rotationMax[axis]))
      return Math.PI
    widest = Math.max(widest, Math.abs(rotationMin[axis]), Math.abs(rotationMax[axis]))
  }
  return Math.min(widest, Math.PI)
}

/** How far a joint lets its bodies part, or Infinity when an axis is free. */
function linkSlack(positionMin: Vec3, positionMax: Vec3): number {
  let widest = 0
  for (let axis = 0; axis < 3; axis++) {
    if (freeAxis(positionMin[axis], positionMax[axis]))
      return Infinity
    widest = Math.max(widest, Math.abs(positionMin[axis]), Math.abs(positionMax[axis]))
  }
  return widest
}

export interface PrototypeSecondaryStats {
  particles: number
  segments: number
  links: number
  samples: number
  colliders: number
  lastSubsteps: number
  deepestContact: number
  /** The largest share by which a bone's length differs from rest, after the last step. */
  worstStretch: number
  worstStretchBone: string
  meanMs: { read: number, solve: number, write: number }
}

export interface PrototypeSecondaryPhysics extends PhysicsService {
  stats: () => PrototypeSecondaryStats
}

export interface PrototypeSecondaryOptions extends SecondarySolverOptions {
  /**
   * How far gravity may bend a joint at rest, in degrees. Every bone then gets a spring toward its rest direction,
   * just stiff enough to carry what hangs below it at that bend, so a garment keeps the shape it was drawn in.
   * 0 or absent leaves only the author's own springs, and hair and cloth hang as far as the joint limits allow.
   */
  restSagDegrees?: number
}

export function createPrototypeSecondaryPhysics(mmd: MMD, options: PrototypeSecondaryOptions = {}): PrototypeSecondaryPhysics {
  const mesh = mmd.mesh
  const bones = mesh.skeleton.bones
  const boneInverses = mesh.skeleton.boneInverses
  const bodies = mmd.pmx.rigidBodies
  const joints = mmd.pmx.joints
  const boneIndexOf = new Map<Object3D, number>(bones.map((bone, index) => [bone, index]))
  const boneIndexByName = new Map(bones.map((bone, index) => [bone.name, index]))

  const bodyBone = bodies.map(body => body.boneIndex >= 0 && body.boneIndex < bones.length ? body.boneIndex : boneIndexByName.get(body.name) ?? -1)
  const parentBone = (bone: number): number => {
    const parent = bones[bone].parent
    return parent ? boneIndexOf.get(parent) ?? -1 : -1
  }
  const dynamic = (body: number): boolean => bodies[body].physicsMode !== FOLLOW_BONE && bodyBone[body] >= 0

  // A model-space transform seen from a bone, as the Ammo adapter of three-mmd computes it.
  const scratch = new Matrix4()
  const shapeMatrix = (position: Vec3, rotation: Vec3): Matrix4 =>
    new Matrix4().compose(new Vector3(...position), new Quaternion().setFromEuler(new Euler(rotation[0], rotation[1], rotation[2], 'YXZ')), new Vector3(1, 1, 1))
  const inBone = (bone: number, model: Matrix4): Matrix4 =>
    new Matrix4().copy(boneInverses[bone]).multiply(mesh.bindMatrix).multiply(model)
  const modelPointInBone = (bone: number, point: Vector3): Vector3 =>
    point.clone().applyMatrix4(scratch.copy(boneInverses[bone]).multiply(mesh.bindMatrix))
  /** A bone's head at rest, in model space. */
  const restHead = (bone: number): Vector3 =>
    new Vector3().setFromMatrixPosition(scratch.copy(mesh.bindMatrix).invert().multiply(new Matrix4().copy(boneInverses[bone]).invert()))

  // One simulated body per bone; further bodies on the bone, and locked ones, add their mass.
  const bodyOfBone = new Map<number, number>()
  const massOfBone = new Map<number, number>()
  for (let body = 0; body < bodies.length; body++) {
    if (!dynamic(body))
      continue
    const bone = bodyBone[body]
    if (!bodyOfBone.has(bone))
      bodyOfBone.set(bone, body)
    massOfBone.set(bone, (massOfBone.get(bone) ?? 0) + bodies[body].mass)
  }
  const depth = (bone: number): number => {
    let count = 0
    for (let parent = parentBone(bone); parent >= 0; parent = parentBone(parent))
      count++
    return count
  }
  // Parents first, so one sweep of the solver carries a swing down a chain.
  const simulated = [...bodyOfBone.keys()].sort((a, b) => depth(a) - depth(b) || a - b)
  const segmentOfBone = new Map(simulated.map((bone, segment) => [bone, segment]))

  // The joint that hangs each simulated bone on its parent, and the joints that tie it sideways.
  const hangJoint = new Map<number, (typeof joints)[number]>()
  const sideJoints: { a: number, b: number, joint: (typeof joints)[number] }[] = []
  for (const joint of joints) {
    const a = joint.rigidbodyIndexA
    const b = joint.rigidbodyIndexB
    if (!bodies[a] || !bodies[b] || bodyBone[a] < 0 || bodyBone[b] < 0)
      continue
    if (bodyBone[a] === bodyBone[b])
      continue
    let hung = false
    for (const [child, parent] of [[b, a], [a, b]] as const) {
      const bone = bodyBone[child]
      if (bodyOfBone.get(bone) !== child || hangJoint.has(bone))
        continue
      const onParentBone = parentBone(bone) === bodyBone[parent]
      const rootOnSkeleton = !dynamic(parent) && !bodyOfBone.has(parentBone(bone))
      if (onParentBone || rootOnSkeleton) {
        hangJoint.set(bone, joint)
        hung = true
        break
      }
    }
    if (!hung && bodyOfBone.get(bodyBone[a]) === a && bodyOfBone.get(bodyBone[b]) === b && bodyBone[a] !== bodyBone[b])
      sideJoints.push({ a: bodyBone[a], b: bodyBone[b], joint })
  }

  // Particles: the head of every simulated bone, and a tail for each bone without a simulated child.
  const children = new Map<number, number[]>()
  for (const bone of simulated) {
    const parent = parentBone(bone)
    if (bodyOfBone.has(parent))
      children.set(parent, [...children.get(parent) ?? [], bone])
  }
  const restPositions: Vector3[] = []
  const particleMass: number[] = []
  const particleDamping: number[] = []
  /** The bone that carries a particle when hair and cloth are at rest: the nearest ancestor the skeleton places. */
  const particleAnchor: number[] = []
  const headOf = new Map<number, number>()
  const tailOf = new Map<number, number>()
  const anchorOf = (bone: number): number => {
    let parent = parentBone(bone)
    while (parent >= 0 && bodyOfBone.has(parent))
      parent = parentBone(parent)
    return parent
  }
  const bodyMass = (bone: number): number => {
    const mass = massOfBone.get(bone) ?? 1
    return mass > 0 ? mass : 1
  }
  for (const bone of simulated) {
    const parent = parentBone(bone)
    const free = bodyOfBone.has(parent)
    headOf.set(bone, restPositions.length)
    restPositions.push(restHead(bone))
    // A head hangs on the parent's body, so it carries the parent's mass and damping; a root head is the skeleton's.
    particleMass.push(free ? bodyMass(parent) : 0)
    particleDamping.push(free ? bodies[bodyOfBone.get(parent)!].linearDamping : 0)
    particleAnchor.push(anchorOf(bone))
  }
  for (const bone of simulated) {
    if (children.has(bone))
      continue
    const body = bodies[bodyOfBone.get(bone)!]
    const head = restHead(bone)
    const centre = new Vector3(...body.shapePosition)
    let tail = head.clone().addScaledVector(centre.clone().sub(head), 2)
    if (tail.distanceTo(head) < 1e-3) {
      const child = bones[bone].children.find((node): node is Bone => boneIndexOf.has(node))
      tail = child ? restHead(boneIndexOf.get(child)!) : head.clone()
    }
    tailOf.set(bone, restPositions.length)
    restPositions.push(tail)
    particleMass.push(bodyMass(bone))
    particleDamping.push(body.linearDamping)
    particleAnchor.push(anchorOf(bone))
  }
  const particleCount = restPositions.length
  const pointsAt = (bone: number): number => {
    const first = children.get(bone)?.[0]
    return first === undefined ? tailOf.get(bone)! : headOf.get(first)!
  }

  // Colliders: every bone-following body with a volume that some mask lets through.
  const colliderBodies: number[] = []
  for (let body = 0; body < bodies.length; body++) {
    const { physicsMode, collisionMask, shapeType, shapeSize } = bodies[body]
    if (physicsMode !== FOLLOW_BONE || bodyBone[body] < 0 || collisionMask === 0)
      continue
    const flat = shapeType === SHAPE_SPHERE ? shapeSize[0] === 0 : shapeType === SHAPE_BOX ? shapeSize.includes(0) : shapeSize[0] === 0 || shapeSize[1] === 0
    if (!flat)
      colliderBodies.push(body)
  }
  const colliderOffsets = colliderBodies.map(body => inBone(bodyBone[body], shapeMatrix(bodies[body].shapePosition, bodies[body].shapeRotation)))
  const touches = (a: number, b: number): boolean =>
    ((1 << bodies[a].collisionGroup) & bodies[b].collisionMask) !== 0 && ((1 << bodies[b].collisionGroup) & bodies[a].collisionMask) !== 0
  const candidatesOfBody = new Map<number, number[]>()
  const candidatesOf = (body: number): number[] => {
    let list = candidatesOfBody.get(body)
    if (!list) {
      list = colliderBodies.flatMap((collider, index) => touches(body, collider) ? [index] : [])
      candidatesOfBody.set(body, list)
    }
    return list
  }
  const bodyRadius = (body: number): number => {
    const { shapeType, shapeSize } = bodies[body]
    return shapeType === SHAPE_BOX ? Math.min(...shapeSize) : shapeSize[0]
  }

  // Segments.
  const segmentCount = simulated.length
  const segments = {
    count: segmentCount,
    from: new Int32Array(segmentCount),
    to: new Int32Array(segmentCount),
    parent: new Int32Array(segmentCount),
    restLength: new Float64Array(segmentCount),
    limit: new Float64Array(segmentCount),
    restoreCompliance: new Float64Array(segmentCount),
  }
  simulated.forEach((bone, segment) => {
    const from = headOf.get(bone)!
    const to = pointsAt(bone)
    const length = restPositions[from].distanceTo(restPositions[to])
    const joint = hangJoint.get(bone)
    const spring = joint ? Math.max(...joint.springRotation) : 0
    segments.from[segment] = from
    segments.to[segment] = to
    segments.parent[segment] = segmentOfBone.get(parentBone(bone)) ?? -1
    segments.restLength[segment] = length
    segments.limit[segment] = joint ? coneLimit(joint.rotationMin, joint.rotationMax) : Math.PI
    // A torque spring of stiffness k at the joint is a spring of stiffness k / length^2 at the bone's end.
    segments.restoreCompliance[segment] = spring > 0 && length > 0 ? length * length / spring : Infinity
  })

  // The rest-sag rule: a spring at each bone's end that holds the weight below it at `restSagDegrees` of bend.
  if (options.restSagDegrees) {
    const sag = options.restSagDegrees * Math.PI / 180
    const gravity = Math.hypot(...(options.gravity ?? [0, -98, 0]))
    const hanging = new Float64Array(segmentCount)
    for (let segment = segmentCount - 1; segment >= 0; segment--) {
      hanging[segment] += particleMass[segments.to[segment]]
      if (segments.parent[segment] >= 0)
        hanging[segments.parent[segment]] += hanging[segment]
    }
    for (let segment = 0; segment < segmentCount; segment++) {
      const compliance = segments.restLength[segment] * sag / (hanging[segment] * gravity)
      segments.restoreCompliance[segment] = Math.min(segments.restoreCompliance[segment], compliance)
    }
  }

  // Links: forks hold their shape; sideways joints keep the author's slack and spring.
  const links: { a: number, b: number, rest: number, slack: number, compliance: number }[] = []
  const link = (a: number, b: number, slack: number, compliance: number): void => {
    if (a !== b)
      links.push({ a, b, rest: restPositions[a].distanceTo(restPositions[b]), slack, compliance })
  }
  for (const [bone, kids] of children) {
    for (const kid of kids.slice(1)) {
      link(headOf.get(bone)!, headOf.get(kid)!, 0, 0)
      link(headOf.get(kids[0])!, headOf.get(kid)!, 0, 0)
    }
  }
  const sideLinks: { a: number, b: number, body: number, radius: number }[] = []
  for (const { a, b, joint } of sideJoints) {
    const slack = linkSlack(joint.positionMin, joint.positionMax)
    if (slack > FREE_LINK_SLACK)
      continue
    const spring = Math.max(...joint.springPosition)
    const from = pointsAt(a)
    const to = pointsAt(b)
    link(from, to, slack, spring > 0 ? 1 / spring : slack > 0 ? Infinity : 0)
    // The joint also limits how far its two bodies may turn against each other. On particles that is the two
    // diagonals of the quad the bones span: they may change by what that turn moves a bone's end, and no more.
    const turn = coneLimit(joint.rotationMin, joint.rotationMax)
    if (turn < Math.PI / 2) {
      const reach = Math.max(segments.restLength[segmentOfBone.get(a)!], segments.restLength[segmentOfBone.get(b)!])
      const play = slack + reach * Math.sin(turn)
      link(headOf.get(a)!, to, play, Infinity)
      link(headOf.get(b)!, from, play, Infinity)
    }
    sideLinks.push({ a: from, b: to, body: bodyOfBone.get(a)!, radius: Math.min(bodyRadius(bodyOfBone.get(a)!), bodyRadius(bodyOfBone.get(b)!)) })
  }

  // Collision samples: each bone's end and middle, and points along each sideways link close enough that no
  // collider slips between two of them.
  const samples: { a: number, b: number, t: number, radius: number, candidates: number[] }[] = []
  simulated.forEach((bone, segment) => {
    const body = bodyOfBone.get(bone)!
    const candidates = candidatesOf(body)
    if (candidates.length === 0 || segments.restLength[segment] === 0)
      return
    const radius = bodyRadius(body)
    samples.push({ a: segments.to[segment], b: segments.to[segment], t: 0, radius, candidates })
    samples.push({ a: segments.from[segment], b: segments.to[segment], t: 0.5, radius, candidates })
  })
  for (const { a, b, body, radius } of sideLinks) {
    const candidates = candidatesOf(body)
    if (candidates.length === 0)
      continue
    const rest = restPositions[a].distanceTo(restPositions[b])
    const between = Math.min(Math.max(Math.ceil(rest / Math.max(radius * 2, 0.6)) - 1, 0), 4)
    for (let k = 1; k <= between; k++)
      samples.push({ a, b, t: k / (between + 1), radius, candidates })
  }

  // How deep each sample starts inside each of its candidates, measured on the rest pose in model space.
  const restDepth = (sample: (typeof samples)[number], collider: number): number => {
    const body = bodies[colliderBodies[collider]]
    const at = restPositions[sample.a].clone().lerp(restPositions[sample.b], sample.t)
    const shape = shapeMatrix(body.shapePosition, body.shapeRotation)
    if (body.shapeType === SHAPE_BOX) {
      const local = at.applyMatrix4(shape.invert())
      return Math.min(...[0, 1, 2].map(axis => body.shapeSize[axis] + sample.radius - Math.abs(local.getComponent(axis))))
    }
    const half = body.shapeType === SHAPE_SPHERE ? 0 : body.shapeSize[1] / 2
    const top = new Vector3(0, half, 0).applyMatrix4(shape)
    const along = new Vector3(0, -half, 0).applyMatrix4(shape).sub(top)
    const u = along.lengthSq() > 0 ? Math.min(Math.max(at.clone().sub(top).dot(along) / along.lengthSq(), 0), 1) : 0
    return body.shapeSize[0] + sample.radius - at.distanceTo(top.addScaledVector(along, u))
  }
  const REST_CLEARANCE = 0.01

  const rig: SecondaryRig = {
    particleCount,
    inverseMass: Float64Array.from(particleMass, mass => mass > 0 ? 1 / mass : 0),
    damping: Float64Array.from(particleDamping),
    segments,
    links: {
      count: links.length,
      a: Int32Array.from(links, l => l.a),
      b: Int32Array.from(links, l => l.b),
      rest: Float64Array.from(links, l => l.rest),
      slack: Float64Array.from(links, l => l.slack),
      compliance: Float64Array.from(links, l => l.compliance),
    },
    samples: {
      count: samples.length,
      a: Int32Array.from(samples, s => s.a),
      b: Int32Array.from(samples, s => s.b),
      t: Float64Array.from(samples, s => s.t),
      radius: Float64Array.from(samples, s => s.radius),
      candidateStart: Int32Array.from(samples.reduce<number[]>((starts, _sample, i) => [...starts, i === 0 ? 0 : starts[i - 1] + samples[i - 1].candidates.length], [])),
      candidateCount: Int32Array.from(samples, s => s.candidates.length),
      candidates: Int32Array.from(samples.flatMap(s => s.candidates)),
      // Only for a collider on the bone the sample's chain hangs from: what starts inside that one can never leave
      // it. Any other collider moves against the chain and must push it out, rest pose or not.
      allowance: Float64Array.from(samples.flatMap(s => s.candidates.map((collider) => {
        if (bodyBone[colliderBodies[collider]] !== particleAnchor[s.a])
          return 0
        const depth = restDepth(s, collider)
        return depth > 0 ? depth + REST_CLEARANCE : 0
      }))),
    },
    colliders: {
      count: colliderBodies.length,
      kind: Uint8Array.from(colliderBodies, body => bodies[body].shapeType === SHAPE_SPHERE ? COLLIDER_SPHERE : bodies[body].shapeType === SHAPE_BOX ? COLLIDER_BOX : COLLIDER_CAPSULE),
      radius: Float64Array.from(colliderBodies, body => bodies[body].shapeType === SHAPE_BOX ? 0 : bodies[body].shapeSize[0]),
      halfExtents: Float64Array.from(colliderBodies.flatMap(body => [...bodies[body].shapeSize])),
      boundRadius: Float64Array.from(colliderBodies, (body) => {
        const { shapeType, shapeSize } = bodies[body]
        return shapeType === SHAPE_SPHERE ? shapeSize[0] : shapeType === SHAPE_BOX ? Math.hypot(...shapeSize) : shapeSize[0] + shapeSize[1] / 2
      }),
    },
  }
  const solver = new SecondarySolver(rig, options)

  // Each particle at rest, seen from the bone that carries it.
  const anchors = [...new Set(particleAnchor)]
  const anchorSlot = new Map(anchors.map((bone, slot) => [bone, slot]))
  const restInAnchor = restPositions.map((position, particle) =>
    particleAnchor[particle] >= 0 ? modelPointInBone(particleAnchor[particle], position) : position.clone())
  const anchorMatrices = anchors.map(() => new Matrix4())
  const anchorQuaternions = anchors.map(() => new Quaternion())
  const segmentAnchorSlot = simulated.map(bone => anchorSlot.get(anchorOf(bone))!)

  const toSimulation = new Matrix4()
  const rootPosition = new Vector3()
  const rootQuaternion = new Quaternion()
  const rootScale = new Vector3()
  const point = new Vector3()
  const pointB = new Vector3()
  const matrix = new Matrix4()
  const unit = new Vector3(1, 1, 1)
  const boneQuaternion = new Quaternion()
  const parentQuaternion = new Quaternion()
  const swing = new Quaternion()
  let lastSubsteps = 0
  const costs = { read: 0, solve: 0, write: 0, updates: 0 }

  /** Reads the skeleton into the solver's frame inputs. */
  function readSkeleton(): void {
    mesh.updateMatrixWorld(true)
    // As the Ammo adapter does: simulate in the world's orientation and the model's own units.
    mesh.matrixWorld.decompose(rootPosition, rootQuaternion, rootScale)
    toSimulation.compose(rootPosition, rootQuaternion, unit).multiply(matrix.copy(mesh.matrixWorld).invert())
    anchors.forEach((bone, slot) => {
      anchorMatrices[slot].copy(toSimulation).multiply(bone >= 0 ? bones[bone].matrixWorld : mesh.matrixWorld)
      anchorMatrices[slot].decompose(point, anchorQuaternions[slot], pointB)
    })
    for (let particle = 0; particle < particleCount; particle++) {
      point.copy(restInAnchor[particle]).applyMatrix4(anchorMatrices[anchorSlot.get(particleAnchor[particle])!])
      point.toArray(solver.basePosition, particle * 3)
    }
    for (let segment = 0; segment < segmentCount; segment++) {
      const from = segments.from[segment] * 3
      const to = segments.to[segment] * 3
      point.set(solver.basePosition[to] - solver.basePosition[from], solver.basePosition[to + 1] - solver.basePosition[from + 1], solver.basePosition[to + 2] - solver.basePosition[from + 2])
      if (point.lengthSq() > 0)
        point.normalize()
      point.toArray(solver.baseDirection, segment * 3)
    }
    colliderBodies.forEach((body, collider) => {
      matrix.copy(toSimulation).multiply(bones[bodyBone[body]].matrixWorld).multiply(colliderOffsets[collider])
      if (rig.colliders.kind[collider] === COLLIDER_CAPSULE) {
        const half = bodies[body].shapeSize[1] / 2
        point.set(0, half, 0).applyMatrix4(matrix).toArray(solver.colliderA, collider * 3)
        point.set(0, -half, 0).applyMatrix4(matrix).toArray(solver.colliderB, collider * 3)
      }
      else {
        matrix.decompose(point, boneQuaternion, pointB)
        point.toArray(solver.colliderA, collider * 3)
        point.toArray(solver.colliderB, collider * 3)
        boneQuaternion.toArray(solver.colliderQuaternion, collider * 4)
      }
    })
  }

  /** Turns every simulated bone to its segment's swing. Rest rotations are identity in a PMX skeleton. */
  function writeSkeleton(): void {
    simulated.forEach((bone, segment) => {
      const anchor = anchorQuaternions[segmentAnchorSlot[segment]]
      const parent = segments.parent[segment]
      parentQuaternion.copy(anchor)
      if (parent >= 0)
        parentQuaternion.premultiply(swing.fromArray(solver.swing, parent * 4))
      boneQuaternion.copy(anchor).premultiply(swing.fromArray(solver.swing, segment * 4))
      bones[bone].quaternion.copy(parentQuaternion.invert().multiply(boneQuaternion)).normalize()
    })
    mesh.updateMatrixWorld(true)
  }

  let worstStretchBone = ''
  function worstStretch(): number {
    let worst = 0
    for (let segment = 0; segment < segmentCount; segment++) {
      const rest = segments.restLength[segment]
      if (rest < 1e-5)
        continue
      const from = segments.from[segment] * 3
      const to = segments.to[segment] * 3
      const length = Math.hypot(solver.position[to] - solver.position[from], solver.position[to + 1] - solver.position[from + 1], solver.position[to + 2] - solver.position[from + 2])
      if (Math.abs(length - rest) / rest > worst) {
        worst = Math.abs(length - rest) / rest
        worstStretchBone = `${bones[simulated[segment]].name} rest ${rest.toFixed(3)} now ${length.toFixed(3)} limit ${(segments.limit[segment] * 180 / Math.PI).toFixed(0)} w ${rig.inverseMass[segments.from[segment]].toFixed(3)}/${rig.inverseMass[segments.to[segment]].toFixed(3)}`
      }
    }
    return worst
  }

  return {
    affectsIK: true,
    createHelper: <T>() => new Object3D() as unknown as T,
    reset: () => solver.reset(),
    setGravity: gravity => solver.setGravity(gravity.x, gravity.y, gravity.z),
    update: (delta) => {
      const start = performance.now()
      readSkeleton()
      const read = performance.now()
      lastSubsteps = solver.step(delta)
      const solved = performance.now()
      writeSkeleton()
      costs.read += read - start
      costs.solve += solved - read
      costs.write += performance.now() - solved
      costs.updates++
    },
    stats: () => ({
      particles: particleCount,
      segments: segmentCount,
      links: links.length,
      samples: samples.length,
      colliders: colliderBodies.length,
      lastSubsteps,
      deepestContact: solver.deepestContact,
      worstStretch: worstStretch(),
      worstStretchBone,
      meanMs: { read: costs.read / costs.updates, solve: costs.solve / costs.updates, write: costs.write / costs.updates },
    }),
  }
}

export const prototypeSecondaryPhysics = (options: PrototypeSecondaryOptions = {}): PhysicsFactory => mmd => createPrototypeSecondaryPhysics(mmd, options)
