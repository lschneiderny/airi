import type { BodySide } from './channels'
import type { BodyCapabilities, BodyCollider, BodyPerformanceInput, BodyRigTraits } from './contracts'

import { solveArmKey } from './arm-key'
import { ARM_START, BODY_CHANNELS, BODY_TICK, DEG, JOINT_LIMITS, SIDES } from './channels'
import { BodyColliders, proxyColliders } from './colliders'

export { BodyColliders, colliderDistance, proxyColliders } from './colliders'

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

/** Bisection steps of a collider's fit to the rest hang (`fitBody`): the scale is found to 1 / 4096. */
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

/**
 * A rig's colliders fitted to one rest pose (`fitBody`), and what the fit found. It holds no posed state, so every
 * corrector on that rig and rest starts from it instead of fitting again.
 */
export interface FittedBody {
  /** The colliders the queries test, each scaled to its fit; a collider fitted to nothing is left out. */
  readonly colliders: readonly BodyCollider[]
  /**
   * Each rig collider's scale (`traits.colliders`, or the proxies), keyed by the collider object as the traits gave it;
   * 0 for one left out. A host finds the scale of each of its own copies by the collider it made the copy with, so the
   * order of `traits.colliders` cannot hand one collider's fit to another.
   */
  readonly fit: ReadonlyMap<BodyCollider, number>
  /**
   * The back swing each arm has room for, radians: the largest probed swing at which the arm, swung back from its rest
   * pose, clears every body with the gait's skin to spare, as every shorter swing does. A tail or a wing behind the hips
   * leaves less than a bare hip.
   */
  readonly backSwing: Readonly<Record<BodySide, number>>
  /** The guard pose the corrector blends a colliding arm toward, over every body channel. */
  readonly guard: readonly number[]
  /** The arm capabilities the proxies decide; the performer adds the clasp, the hair tuck and the hand inspect, which need the gesture keys. */
  readonly capabilities: Omit<BodyCapabilities, 'clasp' | 'hairTouch' | 'handInspect' | 'selfTouch' | 'hands' | 'wristGlance'>
}

/**
 * Shrinks collider `index` about its centre, by bisection, to the largest scale at which both rest arms clear it with a
 * settled key's headroom (`KEY_HEADROOM`), and returns the scale (1 when they already do). The rest hang is the key
 * every arm settles on, and an arm hanging at the margin itself is inside it at the trunk's first sway, so no path
 * from it would clear. Each collider is fitted alone: clearing each one clears them all.
 */
function fitToRest(query: BodyColliders, index: number, rest: Float32Array): number {
  const enters = () => SIDES.some(side => query.measure(side, rest, KEY_HEADROOM, index).depth > 0)
  if (!enters())
    return 1
  const base = query.list[index]
  let low = 0
  let high = 1
  for (let step = 0; step < FIT_STEPS; step++) {
    const middle = (low + high) / 2
    query.replace(index, scaledCollider(base, middle))
    if (enters())
      high = middle
    else
      low = middle
  }
  query.replace(index, scaledCollider(base, low))
  return low
}

/** Whether the arm reaches beside the head from `channels` and clears every collider there; writes the key's arm channels. */
function headProbe(query: BodyColliders, traits: BodyRigTraits, side: BodySide, channels: Float32Array): boolean {
  const arm = traits.arms[side]
  const upperLength = Math.hypot(arm.upperArm.x, arm.upperArm.y, arm.upperArm.z)
  const forearmLength = Math.hypot(arm.forearm.x, arm.forearm.y, arm.forearm.z)
  const length = upperLength + forearmLength
  let radius = 0
  for (const collider of query.list) {
    if (collider.bone !== 'head')
      continue
    const extent = collider.shape === 'box' ? Math.hypot(collider.halfSize.x, collider.halfSize.y, collider.halfSize.z) : collider.radius + (collider.shape === 'capsule' ? collider.length / 2 : 0)
    radius = Math.max(radius, extent + Math.hypot(collider.centre.x, collider.centre.y, collider.centre.z))
  }
  if (radius === 0)
    return false
  const sigma = side === 'left' ? 1 : -1
  const shoulder = query.skeleton.arm(side, channels).shoulder
  // A conservative head-side anchor includes the gate's extended forearm radius and margin.
  const solution = solveArmKey({
    hand: [(sigma * (traits.head.x - shoulder.x) + radius + 0.15 * forearmLength) / length, (traits.head.y - shoulder.y) / length, (traits.head.z - shoulder.z) / length],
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
  return query.measure(side, channels).depth <= 0
}

/**
 * The body the arm guard clears each tick: `planned`, the body the arms plan on (`fitBody`), with the rig's rigid
 * clothing (`BodyRigTraits.clothing`) fitted to the rest hang as its colliders are. The back swing and the capabilities
 * stay `planned`'s: a garment's rest shape is coarser than the cloth, so the hands meet in front of a coat and swing
 * back past a skirt, and the guard keeps those paths only as far out of it as it pushes each tick. Without clothing it is
 * `planned`.
 */
export function guardBody(traits: BodyRigTraits, rest: Float32Array, planned: FittedBody): FittedBody {
  if (!traits.clothing?.length)
    return planned
  const colliders = [...(traits.colliders.length ? traits.colliders : proxyColliders(traits)), ...traits.clothing]
  return { ...fitBody({ ...traits, colliders }, rest), backSwing: planned.backSwing, capabilities: planned.capabilities }
}

/**
 * Fits the rig's colliders (`traits.colliders`, or the proxies) to its rest pose (`rest`, the performer's
 * `restChannels`), and probes what the fitted body leaves the arms.
 *
 * A collider the arm rests inside (a hair-collision body wider than the shoulders, a chest body round the shoulder
 * joint) is shrunk about its own centre until the rest hang clears it: the rig's own hang is where its arm rests against
 * the body, so no collider may hold the arm away from it, and an arm that cannot reach its rest freezes or stands out.
 * The host scales its own copies of the bodies by the same scale. A collider whose scale reaches 0 is left out: it would
 * still repel an arm sample within the arm's own radius of its centre.
 *
 * The rest hang is the rig's (`BodyArmTraits.restAbduct`). A rig with a body model's hard volumes among its colliders
 * rests where that model's rest solve cleared them, so among them the fit finds only what the seed's own rest pose
 * leans on: the seed draws the hang up to 2 degrees inside the solved one, and a settled key keeps `KEY_HEADROOM`.
 */
export function fitBody(traits: BodyRigTraits, rest: Float32Array): FittedBody {
  const given = traits.colliders.length ? traits.colliders : proxyColliders(traits)
  const query = new BodyColliders(traits, given)
  query.prepare(rest)
  const scales = given.map((_, i) => fitToRest(query, i, rest))
  for (let i = scales.length - 1; i >= 0; i--) {
    if (scales[i] === 0)
      query.remove(i)
  }
  const fit = new Map(given.map((collider, i) => [collider, scales[i]]))
  const gestures = { left: false, right: false }
  const headClearance = { left: false, right: false }
  const guard = rest.slice()
  const fittedGuard = new Float64Array(BODY_CHANNELS.length)
  fittedGuard.set(rest)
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
      if (query.measure(side, probe, SKIN).depth > 0)
        break
      room = swing
    }
    return room
  }
  const room = { left: backSwing('left'), right: backSwing('right') }
  for (const side of SIDES) {
    const start = ARM_START[side]
    // The standard guard can hit a collider even when this arm has a clear rest pose.
    if (query.measure(side, guard).depth > 0)
      guard.set(rest.subarray(start + 2, start + 6), start + 2)
    gestures[side] = query.measure(side, guard).depth <= 0
    if (gestures[side]) {
      for (let j = 2; j <= 5; j++)
        fittedGuard[start + j] = guard[start + j]
    }
    headClearance[side] = gestures[side] && headProbe(query, traits, side, guard)
  }
  return { colliders: query.list.slice(), fit, backSwing: room, guard: Array.from(fittedGuard), capabilities: { gestures, headClearance } }
}

/**
 * The corrector: it pushes each arm out of a fitted body's colliders (`correct`), and owns the persistent correction
 * and the guard. Which colliders a pose enters is the query's (`BodyColliders`). The final sampled capsule test is
 * authoritative.
 */
export class BodyCollision {
  /** The arm capabilities the fitted body decides (`FittedBody.capabilities`). */
  readonly capabilities: FittedBody['capabilities']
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
  /** The fitted body's colliders, posed and measured. */
  private readonly query: BodyColliders
  /** The back swing each arm has room for (`FittedBody.backSwing`). */
  readonly backSwing: Readonly<Record<BodySide, number>>
  /**
   * The gait skin scale of the latest `prepare`, 0 without a gait. The skin grows with it, so it closes in on an arm that
   * already rests near a proxy over the gait's blend instead of pushing it out on the first walking tick.
   */
  private gaitSkinWeight = 0
  /** Each side's skin thickness in model units: `SKIN` of the shorter arm segment, so it is never thicker than a sample's own. */
  private readonly skin: Record<BodySide, number>
  private readonly previous = new Float64Array(BODY_CHANNELS.length)
  private readonly guard = new Float64Array(BODY_CHANNELS.length)
  private readonly original = new Float64Array(BODY_CHANNELS.length)
  /** The depth each contact may keep in this projection (`project`), by contact id; NaN until the contact is first seen. */
  private readonly keep: Float64Array

  /**
   * `rest` is the rig's rest pose (the performer's `restChannels`), read and never written: an arm that no pose clears
   * holds to it until a tick clears, and the colliders start posed for it. `body` is the rig's colliders fitted to it:
   * by default fitted here (`fitBody`); a body another corrector on the same traits and rest was fitted to is taken as
   * it is. The fit clears the rest hang with a settled key's headroom, so the rest needs no correction here.
   */
  constructor(private readonly traits: BodyRigTraits, rest: Float32Array, readonly body: FittedBody = fitBody(traits, rest)) {
    const skin = (side: BodySide) => {
      const { upperArm, forearm } = traits.arms[side]
      return SKIN * Math.min(Math.hypot(upperArm.x, upperArm.y, upperArm.z), Math.hypot(forearm.x, forearm.y, forearm.z))
    }
    this.skin = { left: skin('left'), right: skin('right') }
    this.query = new BodyColliders(traits, body.colliders)
    this.keep = new Float64Array(this.query.slots)
    this.backSwing = body.backSwing
    this.guard.set(body.guard)
    this.capabilities = body.capabilities
    this.valid.set(rest)
    this.prepare(rest)
  }

  /**
   * Poses the colliders for `channels` (`BodyColliders.prepare`). With a gait, the skin a walking arm is slowed in grows
   * with the gait's weight.
   */
  prepare(channels: ArrayLike<number>, gait: BodyPerformanceInput['gait'] = null): void {
    this.gaitSkinWeight = gait ? gait.weight * (gait.walkForm ? 1 : SIDESTEP_SKIN / SKIN) : 0
    this.query.prepare(channels, gait)
  }

  /** `BodyColliders.measure` against the fitted colliders as last prepared. */
  measure(side: BodySide, channels: ArrayLike<number>, extra = 0, only = -1, record = false) {
    return this.query.measure(side, channels, extra, only, record)
  }

  /** `BodyColliders.distance` against the fitted colliders as last prepared. */
  distance(x: number, y: number, z: number): number {
    return this.query.distance(x, y, z)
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
   * the arm ends that far outside the margin. With `limit` false the arm's channels are not held to `JOINT_LIMITS`: a pose
   * another writer drew outside them moves by the projection alone instead of stepping onto the limit.
   *
   * Every contact asks for its own smallest clearing rotation, and the step is their mean weighted by each rotation's
   * fourth power: the most demanding contact governs, and a contact's share grows from nothing as it enters the skin and
   * meets the governing one's as their rotations meet. Pushing the deepest sample alone stepped the push's speed when
   * the deepest moved to another segment or proxy, since the same depth asks a rotation inversely proportional to its
   * lever: a walking arm's push went from 4 to 34 degrees per second in one tick as its forearm left a tail and its
   * upper arm stayed in it (Ellen, walk, seed 1).
   */
  project(side: BodySide, channels: Float32Array, skinWeight = 0, headroom = 0, limit = true): boolean {
    const start = ARM_START[side]
    const skin = this.skin[side] * skinWeight
    const contacts = this.query.contacts
    const chest = this.query.skeleton.frames[(['spine0', 'spine1', 'spine2', 'spine3'] as const)[this.traits.spineChain.length - 1]]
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
        // NOTICE:
        // In the skin the elbow takes 0.3 of the turn's flexion part, continuous through zero; the signed whole turn
        // stepped a walking forearm's push 33 deg/s in a tick (Ellen walk-mood-arc, 2026-12-04). The margin keeps the
        // sign for still bodies until a measured change drops it there.
        if (contacts.forearm[k])
          elbow += weight * 0.3 * clearing * (skin > 0 ? gx / norm : Math.sign(gx))
      }
      if (weights === 0)
        break
      const turn = Math.hypot(flex, abduct) / weights
      capped ||= turn > 6 * DEG
      const share = Math.min(1, 6 * DEG / turn) / weights
      channels[start + 2] += share * flex
      channels[start + 3] += share * abduct
      channels[start + 5] += share * elbow
      if (!limit)
        continue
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
