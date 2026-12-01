import type { Vec3 } from '../types'
import type { BodySide } from './channels'
import type { BodyCapabilities, BodyCollider, BodyLegJoints, BodyPerformanceInput, BodyRigTraits } from './contracts'
import type { BodyTransform } from './skeleton'

import { solveArmKey } from './arm-key'
import { ARM_START, BODY_CHANNELS, BODY_TICK, DEG, JOINT_LIMITS, SIDES } from './channels'
import { colliderDistance, proxyColliders } from './colliders'
import { BodySkeleton, composeTransform, identityTransform, setRotation } from './skeleton'

export { colliderDistance, proxyColliders } from './colliders'

/** The guard weight's critically damped response, rad/s: the reaction layer's inertialisation rate (architecture 3g). */
const GUARD_OMEGA = 14
/**
 * The soft skin outside the margin of every proxy while the gait carries the body, as a share of the segment length at
 * a gait weight of 1. An arm entering it is pushed back by a smooth function of its depth there, so a thigh that swings
 * into the arm, or a trunk the walk twists into it, slows it over several ticks instead of stopping it dead at the
 * margin, and the arm never passes the margin. At the margin's own 0.03 a walking arm crossed the skin in two ticks and
 * its speed stepped by 30 to 55 degrees per second; at 0.1 the crossing takes about a tenth of a second.
 */
const SKIN = 0.1
const SIDESTEP_SKIN = 0.03

/**
 * The poses that probe an arm's room behind the hip, radians: back swings in 1 degree steps up to 36 degrees beyond the
 * 10 degrees the walking arm already trails its shoulder by, at the walk's narrowest hang. 36 degrees clears the widest
 * style's back swing (1.8 times the walk's 15.5) with room to ease into it.
 */
const BACK_SWING_PROBE = { swing: 36 * DEG, steps: 36, trail: 10 * DEG, abduct: 14 * DEG } as const

/** The smallest room an arm's back swing eases into, radians: below it the ease would bend the swing within a tick. */
const BACK_SWING_MIN_ROOM = 4 * DEG

/**
 * An arm's back swing (negative, radians) eased into the `room` the rig has behind the hip: unchanged down to half the
 * room, then bent over the other half and never past it. The bend keeps the swing's speed continuous, so a fast style
 * that reaches a tail or a skirt slows into it instead of stepping off it.
 */
export function easeBackSwing(swung: number, room: number): number {
  const knee = Math.max(room, BACK_SWING_MIN_ROOM) / 2
  return swung >= -knee ? swung : -knee - knee * Math.tanh((-swung - knee) / knee)
}

/**
 * Room a key the arm settles on (the ready key it returns to between strokes, and the rest hang) leaves around itself
 * beyond the corrector's margin, as a share of each segment's length: 3.5 degrees of elbow at the middle of the
 * forearm, the measured settle past a fed-forward preparation's key (1.9 degrees, Chisa) plus the elbow's moving-hold
 * noise (1.2 degrees, `ARM_NOISE_DEGREES`). Such a key clears it, so the arm does not touch the margin while it
 * arrives and holds; paths and brief stroke keys clear the margin itself.
 */
export const KEY_HEADROOM = 0.05

/** The persistent correction's decay time, seconds: corrections fade, and a held arm follows its request, at this rate. */
const CORRECTION_SECONDS = 0.3
/** A held arm's share of the way to its requested pose per tick (`correct`). */
const HOLD_FOLLOW = 1 - Math.exp(-BODY_TICK / CORRECTION_SECONDS)

/** Bisection steps of a proxy's fit to the rest hang (`BodyCollision.fit`): the scale is found to 1 / 4096. */
const FIT_STEPS = 12

/** `collider` with its size (radius and length, or half extents) scaled by `scale` about its own centre. */
function scaledCollider(collider: BodyCollider, scale: number): BodyCollider {
  switch (collider.shape) {
    case 'sphere':
      return { ...collider, radius: scale * collider.radius }
    case 'capsule':
      return { ...collider, radius: scale * collider.radius, length: scale * collider.length }
    case 'box':
      return { ...collider, halfSize: { x: scale * collider.halfSize.x, y: scale * collider.halfSize.y, z: scale * collider.halfSize.z } }
  }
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
 * A rig's colliders fitted to one rest pose (`BodyCollision`'s `fitted`), and what the fit found. It holds no posed
 * state, so every collision query on that rig and rest can share it instead of fitting again.
 */
export interface FittedBody {
  /** The colliders the queries test, each scaled to its fit; a collider fitted to nothing is left out. */
  readonly colliders: readonly BodyCollider[]
  /** One scale per rig collider (`traits.colliders`, or the proxies), in its order; 0 for one left out. */
  readonly fit: readonly number[]
  readonly backSwing: Readonly<Record<BodySide, number>>
  /** The guard pose the corrector blends a colliding arm toward, over every body channel. */
  readonly guard: readonly number[]
  readonly capabilities: Omit<BodyCapabilities, 'clasp' | 'hairTouch' | 'handInspect' | 'selfTouch' | 'hands' | 'wristGlance'>
}

/** Owns scratch FK and persistent correction. The final sampled capsule test is authoritative. */
export class BodyCollision {
  /** The arm capabilities the proxies decide; the performer adds the clasp, the hair tuck and the hand inspect, which need the gesture keys. */
  readonly capabilities: Omit<BodyCapabilities, 'clasp' | 'hairTouch' | 'handInspect' | 'selfTouch' | 'hands' | 'wristGlance'>
  readonly correction = { left: 0, right: 0 }
  readonly penetration = { left: 0, right: 0 }
  readonly headPenetration = { left: 0, right: 0 }
  /** Arm ticks held because no pose cleared the proxies (`correct`): count, and the latest side, depth and tick. */
  readonly collisions: { count: number, last: { side: BodySide, depth: number, tick: number } | null } = { count: 0, last: null }
  /**
   * Arm ticks on which a fallback ran: the 6 degree cap bounded a projection step, or the projection left more than
   * the depth budget and the guard weight was searched. Counters only; they never change a channel.
   */
  readonly corrector = { capHits: 0, guardScans: 0 }
  /**
   * Each side's continuous guard weight and its rate: a critically damped follower of the smallest weight that clears
   * the arm, never below the smallest weight that keeps it inside the depth budget.
   */
  private readonly guardWeight = { left: { weight: 0, rate: 0 }, right: { weight: 0, rate: 0 } }
  private readonly blendBase = new Float64Array(4)
  /** Each side's last arm, hand and finger channels that cleared every proxy. */
  private readonly valid = new Float64Array(BODY_CHANNELS.length)
  private readonly skeleton: BodySkeleton
  /** The rig's proxies, each fitted to the rest hang (`fit`). */
  private readonly colliders: BodyCollider[]
  /**
   * Each proxy's scale about its own centre, 1 where the rest hang already clears it. A proxy the arm rests inside
   * (a hair-collision body wider than the shoulders, a chest body round the shoulder joint) is shrunk until the rest
   * hang clears it: the rig's own hang is where its arm rests against the body, so no proxy may hold the arm away from
   * it, and an arm that cannot reach its rest freezes or stands out. The host scales its own copies of the bodies by it.
   * A proxy whose scale reaches 0 is left out of every query, here and in the host's copies.
   *
   * The rest hang is the rig's (`BodyArmTraits.restAbduct`). A rig with a body model's hard volumes among its proxies
   * rests where that model's rest solve cleared them, so among them the fit finds only what the seed's own rest pose
   * leans on: the seed draws the hang up to 2 degrees inside the solved one, and a settled key keeps `KEY_HEADROOM`.
   */
  readonly fit: number[]
  private readonly posed: ReturnType<typeof identityTransform>[]
  /**
   * The back swing each arm has room for, radians: the largest probed swing at which the arm, swung back from its rest
   * pose, clears every body with the gait's skin to spare, as every shorter swing does. A tail or a wing behind the hips leaves less than a bare hip.
   */
  readonly backSwing: Readonly<Record<BodySide, number>>
  /** Each leg's thigh and shin motion in the hips frame (about the hips bone), set by `prepare` while the gait carries the feet. */
  private readonly legPose = {
    left: { thigh: identityTransform(), shin: identityTransform() },
    right: { thigh: identityTransform(), shin: identityTransform() },
  }

  private readonly legScratch = identityTransform()
  /**
   * The gait skin scale of the latest `prepare`, 0 without a gait. The skin grows with it, so it closes in on an arm that
   * already rests near a proxy over the gait's blend instead of pushing it out on the first walking tick.
   */
  private gaitSkinWeight = 0
  /** Each side's skin thickness in model units: `SKIN` of the shorter arm segment, so it is never thicker than a sample's own. */
  private readonly skin: Record<BodySide, number>
  private readonly local = identityTransform()
  private readonly angles = new Float64Array(3)
  private readonly previous = new Float64Array(BODY_CHANNELS.length)
  private readonly guard = new Float64Array(BODY_CHANNELS.length)
  private readonly original = new Float64Array(BODY_CHANNELS.length)
  private readonly point = { x: 0, y: 0, z: 0 }
  private readonly normal = { x: 0, y: 0, z: 0 }
  /** `over` is the deepest sample's depth beyond the depth budget, half the margin: 0.015 of its segment length. */
  private readonly deepest = { depth: 0, head: 0, over: -Infinity, x: 0, y: 0, z: 0, nx: 0, ny: 0, nz: 0, forearm: false }
  /**
   * Every sample inside a proxy at the latest recording `measure`, as the deepest is kept: its id (sample by proxy), depth,
   * place from the shoulder, outward normal and segment.
   */
  private readonly contacts: { count: number, readonly id: Int32Array, readonly depth: Float64Array, readonly at: Float64Array, readonly normal: Float64Array, readonly forearm: Uint8Array }
  /** The depth each contact may keep in this projection (`project`), by contact id; NaN until the contact is first seen. */
  private readonly keep: Float64Array

  /**
   * `rest` is the rig's rest pose (the performer's `restChannels`), which every proxy is fitted to (`fit`). With `fitted`
   * false every proxy stays as given: a caller that asks where an arm clears a set of volumes, as the body model's rest
   * solve does, must measure them whole.
   */
  /** The fitted colliders and what the fit found, which another `BodyCollision` on the same rest can start from. */
  readonly body: FittedBody

  /**
   * `fitted` true fits every collider to `rest` (`fitToRest`) and probes the rig's room; false keeps the colliders at
   * full size; a `FittedBody` from another instance on the same traits and rest takes its fit and probes as they are.
   */
  constructor(private readonly traits: BodyRigTraits, rest: Float32Array, fitted: boolean | FittedBody = true) {
    this.skeleton = new BodySkeleton(traits)
    const skin = (side: BodySide) => {
      const { upperArm, forearm } = traits.arms[side]
      return SKIN * Math.min(Math.hypot(upperArm.x, upperArm.y, upperArm.z), Math.hypot(forearm.x, forearm.y, forearm.z))
    }
    this.skin = { left: skin('left'), right: skin('right') }
    const shared = typeof fitted === 'object' ? fitted : null
    this.colliders = shared ? shared.colliders.slice() : (traits.colliders.length ? traits.colliders : proxyColliders(traits)).slice()
    this.posed = this.colliders.map(() => identityTransform())
    const slots = 10 * (shared ? shared.fit.length : this.colliders.length)
    this.contacts = { count: 0, id: new Int32Array(slots), depth: new Float64Array(slots), at: new Float64Array(3 * slots), normal: new Float64Array(3 * slots), forearm: new Uint8Array(slots) }
    this.keep = new Float64Array(slots)
    this.prepare(rest)
    if (shared) {
      this.fit = shared.fit.slice()
      this.backSwing = shared.backSwing
      this.guard.set(shared.guard)
      this.capabilities = shared.capabilities
      this.body = shared
    }
    else {
      this.fit = this.colliders.map((_, i) => fitted ? this.fitToRest(i, rest) : 1)
      // A proxy fitted to nothing would still repel an arm sample within the arm's own radius of its centre: leave it
      // out of every query. `fit` keeps one entry per rig proxy, so the host's copies stay aligned with it.
      for (let i = this.colliders.length - 1; i >= 0; i--) {
        if (this.fit[i] === 0) {
          this.colliders.splice(i, 1)
          this.posed.splice(i, 1)
        }
      }
      const gestures = { left: false, right: false }
      const headClearance = { left: false, right: false }
      const guard = rest.slice()
      this.guard.set(rest)
      for (const side of SIDES) {
        const start = ARM_START[side]
        guard[start + 2] = 10 * DEG
        guard[start + 3] = 45 * DEG
        guard[start + 4] = 0
        guard[start + 5] = 20 * DEG
      }
      const backSwing = (side: BodySide) => {
        const start = ARM_START[side]
        const probe = rest.slice()
        probe[start + 3] = Math.max(probe[start + 3], BACK_SWING_PROBE.abduct)
        // Outward from the trail, so a body the arm would swing through ends the room even where it clears beyond.
        let room = 0
        for (let step = 1; step <= BACK_SWING_PROBE.steps; step++) {
          const swing = step / BACK_SWING_PROBE.steps * BACK_SWING_PROBE.swing
          probe[start + 2] = rest[start + 2] - BACK_SWING_PROBE.trail - swing
          if (this.measure(side, probe, SKIN).depth > 0)
            break
          room = swing
        }
        return room
      }
      this.backSwing = { left: backSwing('left'), right: backSwing('right') }
      for (const side of SIDES) {
        const start = ARM_START[side]
        // The standard guard can hit a proxy even when this arm has a clear rest pose.
        if (this.measure(side, guard).depth > 0)
          guard.set(rest.subarray(start + 2, start + 6), start + 2)
        gestures[side] = this.measure(side, guard).depth <= 0
        if (gestures[side]) {
          for (let j = 2; j <= 5; j++)
            this.guard[start + j] = guard[start + j]
        }
        headClearance[side] = gestures[side] && this.headProbe(side, guard)
      }
      this.capabilities = { gestures, headClearance }
      this.body = { colliders: this.colliders.slice(), fit: this.fit.slice(), backSwing: this.backSwing, guard: Array.from(this.guard), capabilities: this.capabilities }
    }
    this.valid.set(rest)
    this.correct(rest, 0)
    this.previous.fill(0)
    this.collisions.count = 0
    this.collisions.last = null
    this.corrector.capHits = 0
    this.corrector.guardScans = 0
    for (const side of SIDES) {
      this.guardWeight[side].weight = 0
      this.guardWeight[side].rate = 0
    }
  }

  /**
   * Shrinks proxy `index` about its centre, by bisection, to the largest scale at which both rest arms clear it with a
   * settled key's headroom (`KEY_HEADROOM`), and returns the scale (1 when they already do). The rest hang is the key
   * every arm settles on, and an arm hanging at the margin itself is inside it at the trunk's first sway, so no path
   * from it would clear. Each proxy is fitted alone: clearing each one clears them all.
   */
  private fitToRest(index: number, rest: Float32Array): number {
    const enters = () => SIDES.some(side => this.measure(side, rest, KEY_HEADROOM, index).depth > 0)
    if (!enters())
      return 1
    const base = this.colliders[index]
    let low = 0
    let high = 1
    for (let step = 0; step < FIT_STEPS; step++) {
      const middle = (low + high) / 2
      this.colliders[index] = scaledCollider(base, middle)
      if (enters())
        high = middle
      else
        low = middle
    }
    this.colliders[index] = scaledCollider(base, low)
    return low
  }

  private headProbe(side: BodySide, channels: Float32Array): boolean {
    const arm = this.traits.arms[side]
    const upperLength = Math.hypot(arm.upperArm.x, arm.upperArm.y, arm.upperArm.z)
    const forearmLength = Math.hypot(arm.forearm.x, arm.forearm.y, arm.forearm.z)
    const length = upperLength + forearmLength
    let radius = 0
    for (let i = 0; i < this.colliders.length; i++) {
      const collider = this.colliders[i]
      if (collider.bone !== 'head')
        continue
      const extent = collider.shape === 'box' ? Math.hypot(collider.halfSize.x, collider.halfSize.y, collider.halfSize.z) : collider.radius + (collider.shape === 'capsule' ? collider.length / 2 : 0)
      radius = Math.max(radius, extent + Math.hypot(collider.centre.x, collider.centre.y, collider.centre.z))
    }
    if (radius === 0)
      return false
    const sigma = side === 'left' ? 1 : -1
    const shoulder = this.skeleton.arm(side, channels).shoulder
    // A conservative head-side anchor includes the gate's extended forearm radius and margin.
    const solution = solveArmKey({
      hand: [(sigma * (this.traits.head.x - shoulder.x) + radius + 0.15 * forearmLength) / length, (this.traits.head.y - shoulder.y) / length, (this.traits.head.z - shoulder.z) / length],
      swivel: 0,
      pron: 0,
      wflex: 0,
      wdev: 0,
    }, { side, upperLength, forearmLength })
    if (!solution)
      return false
    const start = ARM_START[side]
    channels[start + 2] = solution.flex
    channels[start + 3] = solution.abduct
    channels[start + 4] = solution.twist
    channels[start + 5] = solution.elbow
    for (let j = 2; j <= 5; j++) {
      if (channels[start + j] < JOINT_LIMITS[start + j][0] || channels[start + j] > JOINT_LIMITS[start + j][1])
        return false
    }
    return this.measure(side, channels).depth <= 0
  }

  /**
   * Poses the proxies for `channels`. While `gait` carries the feet (weight above 0, with ankle targets), each leg body
   * also turns with its thigh or shin as the leg IK places it, by the gait's weight; otherwise leg bodies stay with the
   * hips, as at bind.
   */
  prepare(channels: ArrayLike<number>, gait: BodyPerformanceInput['gait'] = null): void {
    this.skeleton.update(channels)
    const legs = this.traits.legs
    const ankles = gait && gait.weight > 0 ? gait.ankles : null
    this.gaitSkinWeight = gait ? gait.weight * (gait.walkForm ? 1 : SIDESTEP_SKIN / SKIN) : 0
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

  /**
   * Clears each arm. An arm that no pose clears is held: it follows its requested pose from its last held one at the
   * persistent correction's rate while every other channel moves on, and it is clear again on the first tick a pose is.
   */
  correct(channels: Float32Array, tick: number, gait: BodyPerformanceInput['gait'] = null): void {
    this.prepare(channels, gait)
    this.original.set(channels)
    for (const side of SIDES) {
      const start = ARM_START[side]
      for (let j = 2; j <= 5; j++) {
        const index = start + j
        channels[index] += this.previous[index] * Math.exp(-BODY_TICK / CORRECTION_SECONDS)
        channels[index] = Math.max(JOINT_LIMITS[index][0], Math.min(JOINT_LIMITS[index][1], channels[index]))
      }
      if (this.gaitSkinWeight > 0 && this.project(side, channels, this.gaitSkinWeight))
        this.corrector.capHits++
      if (this.project(side, channels))
        this.corrector.capHits++
      for (let j = 2; j <= 5; j++)
        this.previous[start + j] = channels[start + j] - this.original[start + j]
      this.guardBlend(side, channels)
      let final = this.measure(side, channels)
      if (final.over > 0) {
        this.collisions.count++
        this.collisions.last = { side, depth: final.depth, tick }
        // A hold is a last resort that lets go: the held arm follows the pose it is asked for at the persistent
        // correction's rate, so an arm that no pose clears moves on through the proxy instead of freezing.
        for (let j = 0; j < 26; j++) {
          this.valid[start + j] += (this.original[start + j] - this.valid[start + j]) * HOLD_FOLLOW
          channels[start + j] = this.valid[start + j]
        }
        final = this.measure(side, channels)
      }
      else {
        for (let j = 0; j < 26; j++)
          this.valid[start + j] = channels[start + j]
      }
      this.penetration[side] = final.depth
      this.headPenetration[side] = final.head
      let correction = 0
      for (let j = 2; j <= 5; j++)
        correction += (channels[start + j] - this.original[start + j]) ** 2
      this.correction[side] = Math.sqrt(correction)
    }
  }

  /**
   * Architecture 6.2's projection: up to three rotations of the upper arm (and 0.3 of each on the elbow, for a forearm
   * contact) that move one arm out of the proxies as last prepared. It keeps no state across ticks. True when the 6
   * degree cap bounded a step.
   *
   * With a `skinWeight` above 0, the arm is measured with that share of the skin added to its radius. With `x` a
   * contact's depth into the skin of thickness `s`, it is pushed back by `x^2 / 4s` until `x = 2s` and by `x - s` beyond:
   * the push and its slope are 0 at the skin's edge and the arm keeps at most the skin's depth, so it ends clear of the
   * margin. A body that moves into the arm slows it while it crosses the skin instead of stopping it in one tick.
   * `headroom`, a share of each segment's length as `measure`'s `extra`, is added to the arm's radius under any skin, so
   * the arm ends that far outside the margin.
   *
   * Every contact asks for its own smallest clearing rotation, and the step is their mean weighted by each rotation's
   * fourth power: the most demanding contact governs, and a contact's share grows from nothing as it enters the skin and
   * meets the governing one's as their rotations meet. Pushing the deepest sample alone stepped the push's speed when
   * the deepest moved to another segment or proxy, since the same depth asks a rotation inversely proportional to its
   * lever: a walking arm's push went from 4 to 34 degrees per second in one tick as its forearm left a tail and its
   * upper arm stayed in it (Ellen, walk, seed 1).
   */
  project(side: BodySide, channels: Float32Array, skinWeight = 0, headroom = 0): boolean {
    const start = ARM_START[side]
    const skin = this.skin[side] * skinWeight
    const contacts = this.contacts
    const chest = this.skeleton.frames[(['spine0', 'spine1', 'spine2', 'spine3'] as const)[this.traits.spineChain.length - 1]]
    const sigma = side === 'left' ? 1 : -1
    let capped = false
    this.keep.fill(Number.NaN)
    for (let attempt = 0; attempt < 3; attempt++) {
      this.measure(side, channels, headroom + SKIN * skinWeight, -1, true)
      let weights = 0
      let flex = 0
      let abduct = 0
      let elbow = 0
      for (let k = 0; k < contacts.count; k++) {
        const id = contacts.id[k]
        const depth = contacts.depth[k]
        // Each contact keeps what its depth into the skin allowed when this projection first met it.
        if (Number.isNaN(this.keep[id]))
          this.keep[id] = skin > 0 ? (depth < 2 * skin ? depth - depth * depth / (4 * skin) : skin) : 0
        if (depth <= this.keep[id])
          continue
        const x = contacts.at[3 * k]
        const y = contacts.at[3 * k + 1]
        const z = contacts.at[3 * k + 2]
        const nx = contacts.normal[3 * k]
        const ny = contacts.normal[3 * k + 1]
        const nz = contacts.normal[3 * k + 2]
        const crossX = y * nz - z * ny
        const crossY = z * nx - x * nz
        const crossZ = x * ny - y * nx
        const gx = -(chest[0] * crossX + chest[3] * crossY + chest[6] * crossZ)
        const gz = sigma * (chest[2] * crossX + chest[5] * crossY + chest[8] * crossZ)
        const norm = Math.hypot(gx, gz)
        if (norm < 1e-9)
          continue
        // A turn moves the contact along its normal by the turn times `norm` (d x n on the chest X and Z axes), so this is
        // the smallest clearing turn. The 1e-6 lever skin lands it just outside the margin: a grazing contact clears
        // without the guard scan's step.
        const clearing = (depth - this.keep[id] + 1e-6 * Math.hypot(x, y, z)) / norm
        const weight = clearing ** 4
        weights += weight
        flex += weight * clearing * gx / norm
        abduct += weight * clearing * gz / norm
        if (contacts.forearm[k])
          elbow += weight * 0.3 * clearing * Math.sign(gx)
      }
      if (weights === 0)
        break
      const turn = Math.hypot(flex, abduct) / weights
      capped ||= turn > 6 * DEG
      const share = Math.min(1, 6 * DEG / turn) / weights
      channels[start + 2] += share * flex
      channels[start + 3] += share * abduct
      channels[start + 5] += share * elbow
      for (let j = 2; j <= 5; j++)
        channels[start + j] = Math.max(JOINT_LIMITS[start + j][0], Math.min(JOINT_LIMITS[start + j][1], channels[start + j]))
    }
    return capped
  }

  /**
   * Moves an arm the projection could not clear toward the guard pose by a continuous weight (plan 3.1).
   *
   * - The smallest clearing weight w* (16 samples, then 10 bisection steps; clearance need not be monotone among
   *   several obstacles, so the scan comes first) is followed by a critically damped response at 14 rad/s, the
   *   reaction layer's inertialisation rate (3g).
   * - While the weight lags w*, proxy depth up to half the corrector margin is allowed. The weight never falls below the
   *   smallest weight that keeps that budget, so the arm rides the budget's edge instead of freezing.
   * - The blend is not part of the persistent correction: the projected pose stays the base, and the weight alone
   *   carries the guard across ticks.
   */
  private guardBlend(side: BodySide, channels: Float32Array): void {
    const start = ARM_START[side]
    const guard = this.guardWeight[side]
    const projected = this.measure(side, channels)
    if (projected.over <= 0 && guard.weight === 0 && guard.rate === 0)
      return
    for (let k = 0; k < 4; k++)
      this.blendBase[k] = channels[start + 2 + k]
    let target = 0
    let floor = 0
    if (projected.depth > 0) {
      const beyondBudget = projected.over > 0
      this.corrector.guardScans++
      target = this.smallestGuardWeight(side, channels, 'depth')
      floor = beyondBudget ? this.smallestGuardWeight(side, channels, 'over') : 0
    }
    const previous = guard.weight
    const decay = Math.exp(-GUARD_OMEGA * BODY_TICK)
    const error = guard.weight - target
    const impulse = guard.rate + GUARD_OMEGA * error
    guard.weight = target + decay * (error + impulse * BODY_TICK)
    guard.rate = decay * (guard.rate - GUARD_OMEGA * impulse * BODY_TICK)
    if (guard.weight < floor) {
      guard.rate = (floor - previous) / BODY_TICK
      guard.weight = floor
    }
    if (target === 0 && Math.abs(guard.weight) < 1e-7 && Math.abs(guard.rate) < 1e-5)
      guard.weight = guard.rate = 0
    this.blendGuard(side, channels, Math.max(0, Math.min(1, guard.weight)))
  }

  private blendGuard(side: BodySide, channels: Float32Array, weight: number): void {
    const start = ARM_START[side]
    for (let k = 0; k < 4; k++)
      channels[start + 2 + k] = this.blendBase[k] + (this.guard[start + 2 + k] - this.blendBase[k]) * weight
  }

  /** Smallest guard weight in (0, 1] at which the arm clears (`depth`) or stays inside the budget (`over`); 1 if none. */
  private smallestGuardWeight(side: BodySide, channels: Float32Array, key: 'depth' | 'over'): number {
    let low = 0
    let high = -1
    for (let k = 1; k <= 16; k++) {
      this.blendGuard(side, channels, k / 16)
      if (this.measure(side, channels)[key] <= 0) {
        high = k / 16
        low = (k - 1) / 16
        break
      }
    }
    if (high < 0)
      return 1
    for (let step = 0; step < 10; step++) {
      const middle = (low + high) / 2
      this.blendGuard(side, channels, middle)
      if (this.measure(side, channels)[key] <= 0)
        high = middle
      else
        low = middle
    }
    return high
  }
}
