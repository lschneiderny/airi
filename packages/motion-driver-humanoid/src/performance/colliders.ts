import type { Vec3 } from '../types'
import type { BodySide } from './channels'
import type { BodyCollider, BodyLegJoints, BodyPerformanceInput, BodyRigTraits } from './contracts'
import type { BodyTransform } from './skeleton'

import { SIDES } from './channels'
import { BodySkeleton, composeTransform, identityTransform, setRotation } from './skeleton'

/** Writes the outward unit normal along with the signed distance. Capsule length excludes caps. */
export function colliderDistance(collider: BodyCollider, point: Readonly<Vec3>, normal: Vec3): number {
  let x = point.x
  let y = point.y
  let z = point.z
  let radius = 0
  switch (collider.shape) {
    case 'sphere':
      radius = collider.radius
      break
    case 'capsule':
      radius = collider.radius
      y -= Math.max(-collider.length / 2, Math.min(collider.length / 2, y))
      break
    case 'box': {
      const qx = Math.abs(x) - collider.halfSize.x
      const qy = Math.abs(y) - collider.halfSize.y
      const qz = Math.abs(z) - collider.halfSize.z
      const inside = Math.max(qx, qy, qz)
      if (inside <= 0) {
        normal.x = inside === qx ? Math.sign(x) || 1 : 0
        normal.y = inside === qy && inside !== qx ? Math.sign(y) || 1 : 0
        normal.z = inside === qz && inside !== qx && inside !== qy ? Math.sign(z) || 1 : 0
        return inside
      }
      x = Math.max(0, qx) * Math.sign(x)
      y = Math.max(0, qy) * Math.sign(y)
      z = Math.max(0, qz) * Math.sign(z)
      break
    }
  }
  const length = Math.hypot(x, y, z)
  normal.x = length > 0 ? x / length : 1
  normal.y = length > 0 ? y / length : 0
  normal.z = length > 0 ? z / length : 0
  return length - radius
}

export function proxyColliders(traits: BodyRigTraits): readonly BodyCollider[] {
  const dx = traits.neck.x - traits.hips.x
  const dy = traits.neck.y - traits.hips.y
  const dz = traits.neck.z - traits.hips.z
  const width = Math.hypot(traits.arms.left.shoulder.x - traits.arms.right.shoulder.x, traits.arms.left.shoulder.y - traits.arms.right.shoulder.y, traits.arms.left.shoulder.z - traits.arms.right.shoulder.z)
  return [
    { bone: 'hips', shape: 'capsule', radius: 0.21 * width, length: Math.hypot(dx, dy, dz), centre: { x: dx / 2, y: dy / 2, z: dz / 2 }, rotation: { yaw: 0, pitch: Math.atan2(dz, dy), roll: -Math.atan2(dx, Math.hypot(dy, dz)) } },
    { bone: 'head', shape: 'sphere', radius: 0.75 * Math.hypot(traits.head.x - traits.neck.x, traits.head.y - traits.neck.y, traits.head.z - traits.neck.z), centre: { x: 0, y: 0, z: 0 }, rotation: { yaw: 0, pitch: 0, roll: 0 } },
  ]
}

/** Writes the rotation by `angle` about the unit axis (x, y, z) into a transform's row-major 3x3, as `setRotation` does. */
function setAxisAngle(out: BodyTransform, x: number, y: number, z: number, angle: number): void {
  const c = Math.cos(angle)
  const s = Math.sin(angle)
  const t = 1 - c
  out[0] = c + x * x * t
  out[1] = x * y * t - z * s
  out[2] = x * z * t + y * s
  out[3] = y * x * t + z * s
  out[4] = c + y * y * t
  out[5] = y * z * t - x * s
  out[6] = z * x * t - y * s
  out[7] = z * y * t + x * s
  out[8] = c + z * z * t
}

/** Makes `out` the rotation `out`'s 3x3 holds about the point `p`: x -> R (x - p) + p. */
function pivotAbout(out: BodyTransform, p: Readonly<Vec3>): void {
  out[9] = p.x - (out[0] * p.x + out[1] * p.y + out[2] * p.z)
  out[10] = p.y - (out[3] * p.x + out[4] * p.y + out[5] * p.z)
  out[11] = p.z - (out[6] * p.x + out[7] * p.y + out[8] * p.z)
}

/**
 * The collision query: which of a rig's colliders an arm pose enters, and how deep. It poses the colliders with the
 * trunk and, while the gait carries the feet, with the legs (`prepare`), and measures an arm's sampled capsules against
 * them (`measure`). It holds no correction: the corrector (`BodyCollision`) pushes an arm out of what it reports, the
 * fit (`fitBody`) shrinks what the rest hang enters, and the body model's rest solve asks where an arm clears the
 * volumes as given.
 */
export class BodyColliders {
  readonly skeleton: BodySkeleton
  /**
   * Every sample inside a collider at the latest recording `measure`, as the deepest is kept: its id (sample by
   * collider), depth, place from the shoulder, outward normal and segment.
   */
  readonly contacts: { count: number, readonly id: Int32Array, readonly depth: Float64Array, readonly at: Float64Array, readonly normal: Float64Array, readonly forearm: Uint8Array }
  /** The number of contact ids, ten samples a collider as constructed; ids stay below it as colliders are removed. */
  readonly slots: number
  private readonly colliders: BodyCollider[]
  private readonly posed: BodyTransform[]
  /** Each leg's thigh and shin motion in the hips frame (about the hips bone), set by `prepare` while the gait carries the feet. */
  private readonly legPose = {
    left: { thigh: identityTransform(), shin: identityTransform() },
    right: { thigh: identityTransform(), shin: identityTransform() },
  }

  private readonly legScratch = identityTransform()
  private readonly local = identityTransform()
  private readonly angles = new Float64Array(3)
  private readonly point = { x: 0, y: 0, z: 0 }
  private readonly normal = { x: 0, y: 0, z: 0 }
  /** `over` is the deepest sample's depth beyond the depth budget, half the margin: 0.015 of its segment length. */
  private readonly deepest = { depth: 0, head: 0, over: -Infinity, x: 0, y: 0, z: 0, nx: 0, ny: 0, nz: 0, forearm: false }

  /** `traits` gives the skeleton the colliders ride on; `colliders` are the ones measured, which need not be `traits.colliders`. */
  constructor(private readonly traits: Omit<BodyRigTraits, 'colliders'>, colliders: readonly BodyCollider[]) {
    this.skeleton = new BodySkeleton(traits)
    this.colliders = colliders.slice()
    this.posed = this.colliders.map(() => identityTransform())
    this.slots = 10 * this.colliders.length
    this.contacts = { count: 0, id: new Int32Array(this.slots), depth: new Float64Array(this.slots), at: new Float64Array(3 * this.slots), normal: new Float64Array(3 * this.slots), forearm: new Uint8Array(this.slots) }
  }

  /** The colliders measured, in their order. */
  get list(): readonly BodyCollider[] {
    return this.colliders
  }

  /** Puts `collider` in place of the one at `index`, posed where that one was. */
  replace(index: number, collider: BodyCollider): void {
    this.colliders[index] = collider
  }

  /** Leaves the collider at `index` out of every later query. */
  remove(index: number): void {
    this.colliders.splice(index, 1)
    this.posed.splice(index, 1)
  }

  /**
   * Poses the colliders for `channels`. While `gait` carries the feet (weight above 0, with ankle targets), each leg
   * body also turns with its thigh or shin as the leg IK places it, by the gait's weight; otherwise leg bodies stay with
   * the hips, as at bind.
   */
  prepare(channels: ArrayLike<number>, gait: BodyPerformanceInput['gait'] = null): void {
    this.skeleton.update(channels)
    const legs = this.traits.legs
    const ankles = gait && gait.weight > 0 ? gait.ankles : null
    if (legs && ankles && gait) {
      for (const side of SIDES)
        this.poseLeg(side, legs[side], ankles[side], gait.weight)
    }
    for (let i = 0; i < this.colliders.length; i++) {
      const collider = this.colliders[i]
      this.angles[0] = collider.rotation.yaw
      this.angles[1] = collider.rotation.pitch
      this.angles[2] = collider.rotation.roll
      setRotation(this.local, this.angles)
      this.local[9] = collider.centre.x
      this.local[10] = collider.centre.y
      this.local[11] = collider.centre.z
      if (legs && ankles && collider.leg) {
        composeTransform(this.legScratch, this.legPose[collider.leg.side][collider.leg.segment], this.local)
        composeTransform(this.posed[i], this.skeleton.frames[collider.bone], this.legScratch)
      }
      else {
        composeTransform(this.posed[i], this.skeleton.frames[collider.bone], this.local)
      }
    }
  }

  /**
   * Solves one leg as the MMD foot stage seeds its IK (`stage-ui-mmd` `feet.ts`): the knee bends about the lateral axis
   * until hip to ankle spans the target's distance, then the smallest rotation about the hip points the leg at the
   * target. Both are scaled by `weight`. The result is in the hips frame, about the hips bone.
   */
  private poseLeg(side: BodySide, joints: BodyLegJoints, ankle: Readonly<Vec3>, weight: number): void {
    const hips = this.skeleton.frames.hips
    const origin = this.traits.hips
    const hip = { x: joints.hip.x - origin.x, y: joints.hip.y - origin.y, z: joints.hip.z - origin.z }
    const knee = { x: joints.knee.x - origin.x, y: joints.knee.y - origin.y, z: joints.knee.z - origin.z }
    const ux = joints.knee.x - joints.hip.x
    const uy = joints.knee.y - joints.hip.y
    const uz = joints.knee.z - joints.hip.z
    const vx = joints.ankle.x - joints.knee.x
    const vy = joints.ankle.y - joints.knee.y
    const vz = joints.ankle.z - joints.knee.z
    // The target in the hips frame, from the hip joint: the transpose of the hips rotation undoes it.
    const dx = ankle.x - hips[9]
    const dy = ankle.y - hips[10]
    const dz = ankle.z - hips[11]
    const tx = hips[0] * dx + hips[3] * dy + hips[6] * dz - hip.x
    const ty = hips[1] * dx + hips[4] * dy + hips[7] * dz - hip.y
    const tz = hips[2] * dx + hips[5] * dy + hips[8] * dz - hip.z
    // |u + Rx(b) v|^2 = |t|^2 with u . Rx(b) v = ux vx + a cos b - s sin b: the bend b that spans the target, less the
    // rest bend, never past straight. A positive turn about +X swings the shin back, as a knee bends.
    const a = uy * vy + uz * vz
    const s = uy * vz - uz * vy
    const span = ((tx * tx + ty * ty + tz * tz) - (ux * ux + uy * uy + uz * uz) - (vx * vx + vy * vy + vz * vz)) / 2 - ux * vx
    const rest = Math.atan2(s, a)
    const bend = Math.max(0, Math.acos(Math.max(-1, Math.min(1, span / Math.hypot(a, s)))) - rest)
    const cos = Math.cos(bend)
    const sin = Math.sin(bend)
    const fx = ux + vx
    const fy = uy + cos * vy - sin * vz
    const fz = uz + sin * vy + cos * vz
    const ax = fy * tz - fz * ty
    const ay = fz * tx - fx * tz
    const az = fx * ty - fy * tx
    const axis = Math.hypot(ax, ay, az)
    const pose = this.legPose[side]
    if (axis > 1e-12)
      setAxisAngle(pose.thigh, ax / axis, ay / axis, az / axis, weight * Math.atan2(axis, fx * tx + fy * ty + fz * tz))
    else
      setAxisAngle(pose.thigh, 1, 0, 0, 0)
    pivotAbout(pose.thigh, hip)
    setAxisAngle(this.legScratch, 1, 0, 0, weight * bend)
    pivotAbout(this.legScratch, knee)
    composeTransform(pose.shin, pose.thigh, this.legScratch)
  }

  /**
   * Margin-inclusive depth against torso AND head; borrowed result. Call prepare after trunk changes. `extra` grows
   * each capsule's radius by that share of its segment length, for poses that need room beyond the margin; `only`
   * measures against that one proxy. `record` also keeps every sample inside a proxy in `contacts`.
   */
  measure(side: BodySide, channels: ArrayLike<number>, extra = 0, only = -1, record = false) {
    const pose = this.skeleton.arm(side, channels)
    const d = this.deepest
    const contacts = this.contacts
    d.depth = d.head = 0
    d.over = -Infinity
    contacts.count = 0
    for (let segment = 0; segment < 2; segment++) {
      const from = segment === 0 ? pose.shoulder : pose.elbow
      const to = segment === 0 ? pose.elbow : pose.wrist
      const dx = to.x - from.x
      const dy = to.y - from.y
      const dz = to.z - from.z
      const span = Math.hypot(dx, dy, dz)
      const radius = 0.15 * span
      const reach = radius + extra * span
      for (let sample = 0; sample < 5; sample++) {
        const fraction = segment === 0 ? 0.5 + sample / 8 : 1.65 * sample / 4
        const x = from.x + dx * fraction
        const y = from.y + dy * fraction
        const z = from.z + dz * fraction
        const end = only < 0 ? this.colliders.length : only + 1
        for (let i = Math.max(0, only); i < end; i++) {
          const frame = this.posed[i]
          const px = x - frame[9]
          const py = y - frame[10]
          const pz = z - frame[11]
          this.point.x = frame[0] * px + frame[3] * py + frame[6] * pz
          this.point.y = frame[1] * px + frame[4] * py + frame[7] * pz
          this.point.z = frame[2] * px + frame[5] * py + frame[8] * pz
          const depth = reach - colliderDistance(this.colliders[i], this.point, this.normal)
          if (this.colliders[i].bone === 'head' || this.colliders[i].bone === 'neck')
            d.head = Math.max(d.head, depth)
          // The margin is 0.03 of the segment and the radius 0.15 of it, so half the margin is a tenth of the radius.
          d.over = Math.max(d.over, depth - radius / 10)
          if (record && depth > 0) {
            const k = contacts.count++
            contacts.id[k] = (segment * 5 + sample) * this.colliders.length + i
            contacts.depth[k] = depth
            contacts.at[3 * k] = x - pose.shoulder.x
            contacts.at[3 * k + 1] = y - pose.shoulder.y
            contacts.at[3 * k + 2] = z - pose.shoulder.z
            contacts.normal[3 * k] = frame[0] * this.normal.x + frame[1] * this.normal.y + frame[2] * this.normal.z
            contacts.normal[3 * k + 1] = frame[3] * this.normal.x + frame[4] * this.normal.y + frame[5] * this.normal.z
            contacts.normal[3 * k + 2] = frame[6] * this.normal.x + frame[7] * this.normal.y + frame[8] * this.normal.z
            contacts.forearm[k] = segment
          }
          if (depth <= d.depth)
            continue
          d.depth = depth
          d.x = x - pose.shoulder.x
          d.y = y - pose.shoulder.y
          d.z = z - pose.shoulder.z
          d.nx = frame[0] * this.normal.x + frame[1] * this.normal.y + frame[2] * this.normal.z
          d.ny = frame[3] * this.normal.x + frame[4] * this.normal.y + frame[5] * this.normal.z
          d.nz = frame[6] * this.normal.x + frame[7] * this.normal.y + frame[8] * this.normal.z
          d.forearm = segment === 1
        }
      }
    }
    return d
  }

  /** Signed distance, model units, from a point to the nearest collider as last prepared; Infinity with none. */
  distance(x: number, y: number, z: number): number {
    let nearest = Infinity
    for (let i = 0; i < this.colliders.length; i++) {
      const frame = this.posed[i]
      const px = x - frame[9]
      const py = y - frame[10]
      const pz = z - frame[11]
      this.point.x = frame[0] * px + frame[3] * py + frame[6] * pz
      this.point.y = frame[1] * px + frame[4] * py + frame[7] * pz
      this.point.z = frame[2] * px + frame[5] * py + frame[8] * pz
      nearest = Math.min(nearest, colliderDistance(this.colliders[i], this.point, this.normal))
    }
    return nearest
  }
}
