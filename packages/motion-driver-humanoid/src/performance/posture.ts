import type { BodyPerformanceInput, BodyRigTraits } from './contracts'

import { advanceSecondOrder, createLagChain, secondOrderCoefficients } from '../dynamics'
import { createActivityGate, createDriftNoise, deriveSeed, gaussian } from '../noise'
import { createRandomStream } from '../random'
import { BODY_TICK, channelIndex, DEG, NECK_HEAD_SPLIT, ONE_BONE_TRUNK_SHARE } from './channels'

const axes = ['yaw', 'pitch', 'roll'] as const
const heldTerms = ['pet', 'held'] as const
/** Idle wander size before the gate and drift (yaw, pitch, roll), degrees, and its share while attending. */
const WANDER_DEG = [6, 3.6, 2.1] as const
const WANDER_CALM = 0.3
/** Speech- and cue-timed head accents keep the fast follower so a nod lands on its beat. */
const accentTerms = ['emphasis', 'impulse', 'gesture', 'cue'] as const
/**
 * Share of pep's sway roll the spine chain takes, so she leans from the waist. Live2D draws the sway's body roll at 10
 * degrees per unit and its head roll at 30, and Natural's lean and trailing tilt are of a size, so the body has a third.
 */
const SWAY_TRUNK_SHARE = 1 / 3
/** How the trunk's share of the sway roll spreads over the lower, mid and upper trunk: most at the waist. */
const SWAY_TRUNK_SPLIT = [0.5, 0.3, 0.2] as const

/**
 * The stand as fitted to capture of standing people: a copy of the `fit` of
 * `packages/lab-tools/fixtures/motion3d/stand-v2.json`, which `pnpm lab:motion3d stand fit` writes and a lab test holds
 * equal to this. The fixture names each value's source and spread. Offsets are in half ankle spacings: at 1 the pelvis
 * is over the ankle. Full support, which a layer plans as 1, is the median stay (`FULL_SUPPORT`).
 *
 * - `leg`: how long the weight is on one leg between two shifts, seconds: a log-normal's median and deviation for the
 *   leg she favours (`home`) and for the other (`off`), and the shortest and longest leg that is drawn. People stand
 *   longer on one foot than on the other; which foot is drawn once (`BodyPosture.home`).
 * - `crossingSeconds`: how long a shift takes between the two points at which the lab reads the pelvis as parked
 *   (`PARKED`).
 * - `offset`: how far the pelvis parks to a side: the median of long stays, and how one person's stays differ from
 *   each other, as percentiles of a stay's offset over that person's median, from which a stay's depth is drawn
 *   (`drawDepth`).
 * - `answer`: the trunk's answer to the weight, degrees for each half ankle spacing the pelvis is toward the left foot: the hips and the
 *   lower trunk against the world, the mid and upper links each against the link below, `chestYaw` the yaw of those
 *   two together, and how much higher the left clavicle is raised than the right.
 * - `leanSlowDegrees`: the lower trunk's fore-aft pitch slower than 0.1 Hz, root mean square in a 30 s window.
 * - `foreSlow`: the pelvis's fore-aft drift slower than 0.1 Hz, leg lengths root mean square in a 30 s window.
 */
export const STAND_FIT = {
  leg: { home: { median: 16.69, sigma: 0.4404 }, off: { median: 6.119, sigma: 0.6 }, shortest: 2.14, longest: 39.9 },
  crossingSeconds: 0.5667,
  offset: { median: 0.8091, own: { p5: 0.5954, p25: 0.9208, p50: 1, p75: 1.106, p95: 1.523 } },
  answer: { hipsYaw: -2.519, hipsRoll: 9.043, lowerRoll: 3.787, midRoll: -6.744, upperRoll: -3.278, chestYaw: 0.1322, clavicleLift: -0.2178 },
  leanSlowDegrees: 0.9401,
  foreSlow: 0.01447,
} as const

/**
 * The pelvis offset of full support, half ankle spacings: the median of the fitted stays. A layer that plans support 1
 * stands her as she most often stands, and the scheduler's own stays lie to either side of it.
 */
const FULL_SUPPORT = STAND_FIT.offset.median
/**
 * The pelvis offset of full support before the stand was fitted, half ankle spacings. What the rest and the
 * contrapposto act add to the stand was sized against it and keeps that size (`rest.ts`, `acts.ts`): only the stand's
 * own numbers are fitted.
 */
export const UNFITTED_FULL_SUPPORT = 0.38
/** Beyond this many half ankle spacings to a side the lab reads the pelvis as parked (`STAND_RULES.parked`). */
const PARKED = 0.3
/** The weight transfer's shape: how it overshoots and how it starts the other way. Its rate is fitted (`TRANSFER_HZ`). */
const TRANSFER_SHAPE = { zeta: 0.7, r: -0.45 } as const

/**
 * The transfer's rate, Hz, at which a shift from the median stay on one foot to the median stay on the other takes
 * `STAND_FIT.crossingSeconds` between the two parked points: the time the transfer's own follower takes at 1 Hz, which
 * scales with the rate, over the fitted time.
 */
const TRANSFER_HZ = (() => {
  const coefficients = secondOrderCoefficients({ f: 1, ...TRANSFER_SHAPE }, BODY_TICK)
  const from = -FULL_SUPPORT
  const state = { y: from, v: 0, x: from }
  let left = 0
  for (let tick = 1; tick * BODY_TICK < 10; tick++) {
    advanceSecondOrder(state, -from, coefficients)
    if (state.y <= -PARKED)
      left = tick
    else if (state.y >= PARKED)
      return (tick - left) * BODY_TICK / STAND_FIT.crossingSeconds
  }
  throw new Error('the weight transfer never crosses')
})()

/**
 * The share of a drift's size that the lab reads slower than 0.1 Hz, root mean square in a 30 s window
 * (`createDriftNoise`). It is a property of the noise and of how the lab reads a band, measured over eight seeds of ten
 * minutes, and a lab test holds it. The lean's size is the fitted reading over it.
 */
export const DRIFT_SLOW_SHARE = 0.541
const LEAN_DEGREES = STAND_FIT.leanSlowDegrees / DRIFT_SLOW_SHARE
/** The pelvis's fore-aft drift for each unit of its noise, leg lengths: the fitted reading over the same share. */
const FORE = STAND_FIT.foreSlow / DRIFT_SLOW_SHARE

const DEPTH_KNOTS = [[0.05, STAND_FIT.offset.own.p5], [0.25, STAND_FIT.offset.own.p25], [0.5, STAND_FIT.offset.own.p50], [0.75, STAND_FIT.offset.own.p75], [0.95, STAND_FIT.offset.own.p95]] as const

/**
 * A stay's depth from a uniform draw, as a share of full support: the quantile at the draw of one person's stays over
 * that person's median, between the 5th and the 95th percentile, and no deeper than over the ankle.
 */
export function drawDepth(draw: number): number {
  const u = Math.max(DEPTH_KNOTS[0][0], Math.min(DEPTH_KNOTS[DEPTH_KNOTS.length - 1][0], draw))
  let k = 1
  while (u > DEPTH_KNOTS[k][0])
    k++
  const [u0, q0] = DEPTH_KNOTS[k - 1]
  const [u1, q1] = DEPTH_KNOTS[k]
  return Math.min(1 / FULL_SUPPORT, q0 + (q1 - q0) * (u - u0) / (u1 - u0))
}

/**
 * The free leg of a one-leg stance (contrapposto): as the weight leaves a foot its heel rises, the foot turning toe-down
 * about its ball, so the free knee bends forward instead of standing braced beside the stance knee. Degrees at a fully
 * unloaded foot, and the support beyond which it starts, eased in by a squared smoothstep, so the heel rises once the
 * foot is nearly unloaded and leaves the ground and returns to it without a residual step: a plain smoothstep left the
 * foot about 5e-5 rad of pitch on its last tick, which the foot stage's flat pivot read as ankle travel. Low arousal
 * deepens it and high arousal stands her squarer (`HEEL_AROUSAL`). While a turn steps the heel eases down
 * (`TURN_HEEL`), since the turn's steps lift the feet themselves. The heel follows all this in time of its own
 * (`HEEL_FOLLOW`): a quick weight transfer took it down 6 deg in 0.2 s, and the foot stage's ball pivot handed over to
 * the flat one with half a degree still on it, a step at the contact point. The size is the layer's: a light heel that
 * the default camera reads.
 */
const FREE_HEEL = { degrees: 6, from: 0.35 } as const
const HEEL_AROUSAL = 0.3
/** How the free heel eases down for a turn and back up after it: a critically damped follower of its share. */
const TURN_HEEL = secondOrderCoefficients({ f: 1.5, zeta: 1, r: 0 }, BODY_TICK)
/**
 * The free heel's own follower: critically damped, so it rises and sets down over about half a second. A heel under
 * `HEEL_ONSET` radians (0.1 deg) is not lifted, and the tail lands on 0 once under `HEEL_FLAT`: a pitch too small to
 * see still keeps the foot on its ball pivot, where any twist of the planted ankle moves the measured contact by the
 * foot's length (a half shift hovering at the onset did so for seconds).
 */
const HEEL_FOLLOW = secondOrderCoefficients({ f: 2, zeta: 1, r: 0 }, BODY_TICK)
const HEEL_ONSET = 0.1 * DEG
const HEEL_FLAT = 1e-6
/** A turn's weight transfer: settled in about half a second, against the scheduler's two and a half. */
const QUICK = secondOrderCoefficients({ f: 1.6, zeta: 1, r: 0 }, BODY_TICK)
const leftFootPitch = channelIndex('leftFootPitch')
const rightFootPitch = channelIndex('rightFootPitch')

/** How far the weight has left the foot on the other side of `support`, 0 to 1 (`FREE_HEEL`). */
export function unloaded(support: number): number {
  const u = Math.max(0, Math.min(1, (support - FREE_HEEL.from) / (1 - FREE_HEEL.from)))
  const eased = u * u * (3 - 2 * u)
  return eased * eased
}

/** Weight starts at the ground. Head attitude travels in the opposite direction. */
export class BodyPosture {
  support = 0
  /** The support transfer as it reaches the shoulders: the weight lag chain's torso-upper link. */
  shoulderSupport = 0
  /** The trunk's yaw taken up from Natural's slow head yaw: intent, which the head does not cancel. */
  trunkIntentYaw = 0
  /** The trunk's roll taken up from pep's sway this tick: intent, which the head does not cancel. */
  trunkSwayRoll = 0
  target = 0
  dwell = 0
  /** The foot she favours, as a sign of the support: drawn once, so she stands longer on it all session. */
  readonly home: 1 | -1
  /** Counts the changes of the support target, the scheduler's and a layer's alike; the arms re-settle at each (`BodyArms`). */
  shifts = 0
  private readonly random
  private readonly transfer = { y: 0, v: 0, x: 0 }
  private transferCoefficients = secondOrderCoefficients({ f: TRANSFER_HZ, ...TRANSFER_SHAPE }, BODY_TICK)
  private readonly weight
  // Natural's attitude is a posture intent: a head on a relaxed neck settles into it in about 1.1 s with a 7 %
  // follow-through, so shifts a second apart overlap. The neck (settles in 0.66 s) leads the head.
  private readonly attitudeNeck = Array.from({ length: 3 }, () => ({ y: 0, v: 0, x: 0 }))
  private readonly attitudeHead = Array.from({ length: 3 }, () => ({ y: 0, v: 0, x: 0 }))
  private readonly neckCoefficients = secondOrderCoefficients({ f: 1.2, zeta: 0.8, r: 0 }, BODY_TICK)
  private readonly headCoefficients = secondOrderCoefficients({ f: 0.9, zeta: 0.65, r: 0 }, BODY_TICK)
  private readonly accent = Array.from({ length: 3 }, () => ({ y: 0, v: 0, x: 0 }))
  // Idle head wander: a seeded drift with quiet and moving stretches, its velocity smoothed at 0.25 Hz so it reads as a
  // slow wander rather than a flicker; it eases to 0.3 while the gaze holds a sustained target or shifts.
  private readonly wander
  private readonly wanderGate
  private readonly wanderSmooth = Array.from({ length: 3 }, () => ({ y: 0, v: 0, x: 0 }))
  private readonly wanderCoefficients = secondOrderCoefficients({ f: 0.25, zeta: 1, r: 0 }, BODY_TICK)
  private wanderAttention = 1
  /**
   * Set by the performer each tick: the planned support is a turn's (centred while it steps, then toward the foot that
   * stepped last for its square-up), which her weight takes in `QUICK`'s time.
   */
  quick = false
  /** Set by the performer each tick: the turn planner is turning her (`TURN_HEEL`). */
  turning = false
  private readonly heelShare = { y: 1, v: 0, x: 1 }
  private readonly heels = { left: { y: 0, v: 0, x: 0 }, right: { y: 0, v: 0, x: 0 } }
  /** Set by the performer each tick: a gaze shift is under way. */
  gazeShifting = false
  /** Set by the performer each tick from the merged plan: the cue layer plays the head cue, so the accent drops it. */
  suppressHeadCue = false
  /** Set by the performer each tick from the merged plan: a gesture unit plays the speech head beat, so the accent drops Natural's emphasis term. */
  suppressHeadEmphasis = false
  /** Set by the performer each tick from the emotion modulation (4c): weight-shift rate and sway size, 1 at baseline. */
  tempo = 1
  amplitude = 1
  private readonly accentCoefficients = secondOrderCoefficients({ f: 5, zeta: 1, r: 0 }, BODY_TICK)
  private readonly slow = createLagChain([0.25, 0.15], BODY_TICK)
  /**
   * The share of the trunk's head intent a held or travelling gaze withholds (0 or 0.4), taken up through the slow
   * chain's own links, so a change of gaze kind recruits or releases the trunk from rest instead of stepping it.
   */
  private readonly withheld = createLagChain([0.25, 0.15], BODY_TICK)
  private readonly gate
  private readonly drift
  /** The lower trunk's slow fore-aft lean (`STAND_FIT.leanSlowDegrees`). */
  private readonly lean
  private erect = 0
  private readonly lateralGain: number
  /**
   * How far below the hips bone the leg joints sit, leg lengths. The fitted offset is of the leg joints' midpoint, as
   * the lab reads it, and the hips' roll swings that midpoint toward the stance foot by this times the roll's sine.
   */
  private readonly hipHang: number
  /**
   * How far to a side of the hips bone each leg joint sits, leg lengths. The hips' roll would lift the standing leg's
   * joint by this times the roll's sine, and the foot planner checks each leg's reach without the hips' rotation
   * (`foot-contact`), so the pelvis comes down by that much: she rolls her hips about the leg she stands on.
   */
  private readonly hipHalfWidth: number
  private readonly rotationScale: number

  constructor(private readonly traits: BodyRigTraits, seed: number) {
    // Stream 0 schedules support; 1 gates the torso; 2..7 are permanent sway streams; 8 is the lean; 9 draws her home foot.
    this.random = createRandomStream(deriveSeed(seed, 0))
    this.home = createRandomStream(deriveSeed(seed, 9))() < 0.5 ? -1 : 1
    this.gate = createActivityGate({ seed: deriveSeed(seed, 1) })
    this.drift = [2, 3, 4, 5, 6, 7].map(index => createDriftNoise({ seed: deriveSeed(seed, index) }))
    this.lean = createDriftNoise({ seed: deriveSeed(seed, 8) })
    this.wander = [96, 97, 98].map(index => createDriftNoise({ seed: deriveSeed(seed, index) }))
    this.wanderGate = createActivityGate({ seed: deriveSeed(seed, 99), floor: 0 })
    this.weight = createLagChain(traits.spineChain.length === 1 ? [0.04, 0.11, 0.07, 0.05] : [0.04, 0.11, 0.08, 0.08, 0.07, 0.05], BODY_TICK)
    // She starts square and takes her first leg after the shortest fitted one.
    this.dwell = STAND_FIT.leg.shortest
    this.lateralGain = FULL_SUPPORT * Math.abs(traits.feet.left.ankle.x - traits.feet.right.ankle.x) / (2 * traits.legLength)
    this.hipHang = traits.legs ? (traits.hips.y - (traits.legs.left.hip.y + traits.legs.right.hip.y) / 2) / traits.legLength : 0
    this.hipHalfWidth = traits.legs ? Math.abs(traits.legs.left.hip.x - traits.legs.right.hip.x) / (2 * traits.legLength) : 0
    this.rotationScale = traits.legIk ? 1 : 0.6
  }

  /** Advances one free heel's follower toward `target` radians and returns its toe-down pitch (`HEEL_FOLLOW`). */
  private followHeel(state: { y: number, v: number, x: number }, target: number): number {
    const goal = target < HEEL_ONSET ? 0 : target
    advanceSecondOrder(state, goal, HEEL_FOLLOW)
    if (goal === 0 && state.y < HEEL_FLAT)
      state.y = state.v = 0
    return Math.max(0, state.y)
  }

  /** The time to the next shift: a fitted leg on the foot the weight is going to, and the shift that ends it. */
  private drawDwell(): number {
    const { shortest, longest } = STAND_FIT.leg
    const { median, sigma } = Math.sign(this.target) === this.home ? STAND_FIT.leg.home : STAND_FIT.leg.off
    return Math.max(shortest, Math.min(longest, median * Math.exp(sigma * gaussian(this.random)))) + STAND_FIT.crossingSeconds
  }

  step(input: BodyPerformanceInput, out: Float64Array): void {
    if (input.posture.support === null) {
      this.dwell -= BODY_TICK * input.posture.shiftRate * (1 + 0.6 * Math.max(0, input.mood.arousal)) * this.tempo
      if (this.dwell <= 0) {
        // Each shift goes to the other foot, as nearly every one of the relaxed stand's does; from square, to her home foot.
        const depth = drawDepth(this.random())
        this.target = (this.target === 0 ? this.home : -Math.sign(this.target)) * depth
        this.shifts++
        this.dwell = this.drawDwell()
        this.transferCoefficients = secondOrderCoefficients({ f: TRANSFER_HZ * (1 + 0.25 * input.mood.arousal) * Math.exp(0.2 * gaussian(this.random)), ...TRANSFER_SHAPE }, BODY_TICK)
      }
    }
    else if (input.posture.support !== this.target) {
      this.target = input.posture.support
      this.shifts++
    }
    advanceSecondOrder(this.transfer, this.target, this.quick ? QUICK : this.transferCoefficients)
    const s = this.transfer.y
    this.support = Math.max(-1, Math.min(1, s))
    const gate = this.gate.step(BODY_TICK) * input.posture.amplitude * this.amplitude
    const lateral = this.drift[0].step(BODY_TICK) * gate * 0.004
    // The drift fore and aft takes the stand's amplitude and not the torso's gate, as the lean does.
    const forward = this.drift[1].step(BODY_TICK) * input.posture.amplitude * this.amplitude * FORE
    // The pelvis cannot sway sideways over planted feet without loading one leg more: lateral sway is a small support
    // shift, so it travels the weight chain like a transfer and the free hip drops with it (architecture 3d).
    const sway = this.traits.legIk && this.lateralGain > 0 ? -lateral / this.lateralGain : 0
    const chain = this.weight.step(s + sway)
    const single = this.traits.spineChain.length === 1
    // How she stands on her legs belongs to standing. A walk or a turn carries the pelvis and the hips on the gait's
    // channels, so the trunk's answer to her weight, the arms', the lean and the trunk's answer to the drift fore and
    // aft go out as the gait's weight comes in, and come back as it eases out after the gait has gone idle.
    const standing = 1 - (input.gait?.weight ?? 0)
    this.shoulderSupport = chain[single ? 1 : 3] * standing
    const gain = this.rotationScale
    // The fitted answers are on the left foot, and positive support is the right one. The free hip drops, the lower
    // trunk follows the hips part of the way, and the links above it bend back, so the shoulders tilt against the hips.
    const { answer } = STAND_FIT
    // The gait takes the hips' own channels over by its weight, so only the links above them fade here.
    const hips = FULL_SUPPORT * DEG * gain
    const turn = hips * standing
    const hipsRoll = answer.hipsRoll * hips * chain[0]
    out[3] -= answer.hipsYaw * hips * chain[0]
    out[5] -= hipsRoll
    // The fitted lower trunk is against the world. A spine under the hips inherits their roll, so there the channel
    // takes what is left of it. A clip leaves the hips `1 - owned.lowerBody` of their roll and the trunk
    // `1 - owned.upperBody` of this channel, so the roll to cancel is the hips' over the trunk's share, and no more than
    // the whole roll; a spine of one bone takes `ONE_BONE_TRUNK_SHARE` of the channel.
    const trunkShare = 1 - input.owned.upperBody
    const hipsShare = trunkShare > 0 ? Math.min(1, (1 - input.owned.lowerBody) / trunkShare) : 0
    const inherited = this.traits.spineParent === 'hips' ? hipsRoll * hipsShare / (single ? ONE_BONE_TRUNK_SHARE : 1) : 0
    out[8] -= (answer.lowerRoll * hips * chain[1] - inherited) * standing
    out[11] -= answer.midRoll * turn * chain[single ? 1 : 2]
    out[14] -= answer.upperRoll * turn * chain[single ? 1 : 3]
    out[9] -= answer.chestYaw * turn * chain[single ? 1 : 2]
    if (this.traits.legIk) {
      // The pelvis channel moves the hips bone, so it stops short by what the roll swings the leg joints on.
      out[0] += -(this.lateralGain * s - this.hipHang * Math.sin(hipsRoll)) + lateral
      out[1] -= 0.0065 * Math.abs(s) + this.hipHalfWidth * Math.abs(Math.sin(hipsRoll))
      out[2] += forward
      // The heel follows the weight as it reaches the pelvis (the chain's first link); positive support is the right foot.
      advanceSecondOrder(this.heelShare, this.turning ? 0 : 1, TURN_HEEL)
      const heel = FREE_HEEL.degrees * DEG * Math.max(0, 1 - HEEL_AROUSAL * input.mood.arousal) * Math.max(0, this.heelShare.y)
      out[leftFootPitch] -= this.followHeel(this.heels.left, heel * unloaded(chain[0]))
      out[rightFootPitch] -= this.followHeel(this.heels.right, heel * unloaded(-chain[0]))
    }
    // The pelvis channel is the gait's by its weight already (the performer's blend); the trunk's answer is not.
    out[7] -= 0.25 * Math.atan2(forward * this.traits.legLength, this.traits.hips.y - this.traits.feet.left.ankle.y) * standing
    // The lean takes the stand's amplitude and not the torso's gate: the gate moves at every tick, which is nothing on
    // half a degree of sway and a step in speed on a lean of this size.
    out[7] += this.lean.step(BODY_TICK) * input.posture.amplitude * this.amplitude * LEAN_DEGREES * DEG * standing
    out[6] += this.drift[2].step(BODY_TICK) * gate * 0.5 * DEG
    out[8] += this.drift[3].step(BODY_TICK) * gate * 0.5 * DEG
    out[12] += this.drift[4].step(BODY_TICK) * gate * 0.4 * DEG
    out[14] += this.drift[5].step(BODY_TICK) * gate * 0.4 * DEG
    const erect = 0.6 * input.mood.arousal + 0.3 * input.mood.valence
    this.erect = erect + (this.erect - erect) * Math.exp(-BODY_TICK / 4)
    out[7] -= 2 * DEG * this.erect
    out[10] -= 1.5 * DEG * this.erect
    const slow = this.slow.step(input.head.slow.yaw)
    const trunkUpper = 0.25 * slow[0]
    const trunkMid = 0.12 * slow[1]
    const headGain = input.gaze.kind === 'free' ? 1 : 0.6
    const withheld = this.withheld.step(1 - headGain)
    out[12] += trunkUpper * (1 - withheld[0])
    out[9] += trunkMid * (1 - withheld[1])
    this.trunkIntentYaw = trunkUpper * (1 - withheld[0]) + trunkMid * (1 - withheld[1])
    // Pep's sway is already shaped by Natural, so it is added without a follower. A zero sway (also the -0 the intent
    // maps at pep 0) adds nothing, not even a zero, so every channel stays bit-identical without pep.
    const pepSway = input.head.terms.sway
    this.trunkSwayRoll = 0
    if (pepSway.roll !== 0) {
      this.trunkSwayRoll = SWAY_TRUNK_SHARE * pepSway.roll
      out[8] += SWAY_TRUNK_SPLIT[0] * this.trunkSwayRoll
      out[11] += SWAY_TRUNK_SPLIT[1] * this.trunkSwayRoll
      out[14] += SWAY_TRUNK_SPLIT[2] * this.trunkSwayRoll
    }
    const calm = input.gaze.kind === 'sustained' || this.gazeShifting ? WANDER_CALM : 1
    this.wanderAttention = calm + (this.wanderAttention - calm) * Math.exp(-BODY_TICK / 0.8)
    const wanderGate = this.wanderGate.step(BODY_TICK) * input.posture.amplitude * this.wanderAttention
    for (let axis = 0; axis < 3; axis++) {
      advanceSecondOrder(this.wanderSmooth[axis], WANDER_DEG[axis] * DEG * wanderGate * this.wander[axis].step(BODY_TICK), this.wanderCoefficients)
      let target = input.head.attitude[axes[axis]]
      for (const term of heldTerms)
        target += input.head.terms[term][axes[axis]]
      let accent = 0
      for (const term of accentTerms) {
        if ((term !== 'cue' || !this.suppressHeadCue) && (term !== 'emphasis' || !this.suppressHeadEmphasis))
          accent += input.head.terms[term][axes[axis]]
      }
      const attitude = (target - (axis === 0 ? trunkUpper + trunkMid : 0)) * headGain + this.wanderSmooth[axis].y
      advanceSecondOrder(this.attitudeNeck[axis], attitude, this.neckCoefficients)
      advanceSecondOrder(this.attitudeHead[axis], attitude, this.headCoefficients)
      advanceSecondOrder(this.accent[axis], accent * headGain, this.accentCoefficients)
      out[15 + axis] += NECK_HEAD_SPLIT.neck * (this.attitudeNeck[axis].y + this.accent[axis].y)
      out[18 + axis] += NECK_HEAD_SPLIT.head * (this.attitudeHead[axis].y + this.accent[axis].y)
      // The head takes the roll the trunk did not, so its world tilt is the sway's roll.
      const swayHead = axis === 2 ? pepSway.roll - this.trunkSwayRoll : pepSway[axes[axis]]
      if (swayHead !== 0) {
        out[15 + axis] += NECK_HEAD_SPLIT.neck * swayHead
        out[18 + axis] += NECK_HEAD_SPLIT.head * swayHead
      }
    }
  }
}
