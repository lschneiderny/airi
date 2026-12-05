import type { BodyPerformanceInput, BodyRigTraits } from './contracts'

import { advanceSecondOrder, createLagChain, secondOrderCoefficients } from '../dynamics'
import { BODY_TICK, channelIndex, DEG, NECK_HEAD_SPLIT } from './channels'

const axes = ['yaw', 'pitch', 'roll'] as const
const heldTerms = ['pet', 'held'] as const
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
 * The trunk's counter-roll per unit of support at the lower, mid and upper controls, degrees, against the hips' 4.5: the
 * shoulder line tilts against the hips (contrapposto), the shoulder over the stance leg lower. The first sizes (2.4, 0.9
 * and 0.5, 3.8 in all) left the shoulders tilted about 3.5 degrees against 5 at the hips, which the stand-life audit
 * read as barely countering them; with the clavicles' share (`arms.ts`) the shoulders now tilt a little further than
 * the hips the other way (about 7 degrees against 5 on the Chisa test rig). The hips keep their 4.5: a larger roll lifts
 * the stance hip out of a narrow-stanced rig's reach.
 */
export const TRUNK_COUNTER_ROLL = [3.2, 1.6, 1.0] as const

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
/** A turn's weight transfer: settled in about half a second, against a planned support's second and a half. */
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
  /** The support a layer planned, which her weight follows; 0, an even stand, without one. */
  target = 0
  /**
   * How much of the stand a planned support has, 0 to 1, whatever side it plans: the captured stand keeps the rest of
   * its own weight side. It moves with the transfer, so a centred plan takes the pelvis as a full one does.
   */
  planned = 0
  private readonly transfer = { y: 0, v: 0, x: 0 }
  private readonly plan = { y: 0, v: 0, x: 0 }
  private readonly transferCoefficients = secondOrderCoefficients({ f: 0.55, zeta: 0.7, r: -0.45 }, BODY_TICK)
  private readonly weight
  // Natural's attitude is a posture intent: a head on a relaxed neck settles into it in about 1.1 s with a 7 %
  // follow-through, so shifts a second apart overlap. The neck (settles in 0.66 s) leads the head.
  private readonly attitudeNeck = Array.from({ length: 3 }, () => ({ y: 0, v: 0, x: 0 }))
  private readonly attitudeHead = Array.from({ length: 3 }, () => ({ y: 0, v: 0, x: 0 }))
  private readonly neckCoefficients = secondOrderCoefficients({ f: 1.2, zeta: 0.8, r: 0 }, BODY_TICK)
  private readonly headCoefficients = secondOrderCoefficients({ f: 0.9, zeta: 0.65, r: 0 }, BODY_TICK)
  private readonly accent = Array.from({ length: 3 }, () => ({ y: 0, v: 0, x: 0 }))
  /**
   * Set by the performer each tick: the planned support is a turn's (centred while it steps, then toward the foot that
   * stepped last for its square-up), which her weight takes in `QUICK`'s time.
   */
  quick = false
  /** Set by the performer each tick: the turn planner is turning her (`TURN_HEEL`). */
  turning = false
  private readonly heelShare = { y: 1, v: 0, x: 1 }
  private readonly heels = { left: { y: 0, v: 0, x: 0 }, right: { y: 0, v: 0, x: 0 } }
  /** Set by the performer each tick from the merged plan: the cue layer plays the head cue, so the accent drops it. */
  suppressHeadCue = false
  /** Set by the performer each tick from the merged plan: a gesture unit plays the speech head beat, so the accent drops Natural's emphasis term. */
  suppressHeadEmphasis = false
  private readonly accentCoefficients = secondOrderCoefficients({ f: 5, zeta: 1, r: 0 }, BODY_TICK)
  private readonly slow = createLagChain([0.25, 0.15], BODY_TICK)
  /**
   * The share of the trunk's head intent a held or travelling gaze withholds (0 or 0.4), taken up through the slow
   * chain's own links, so a change of gaze kind recruits or releases the trunk from rest instead of stepping it.
   */
  private readonly withheld = createLagChain([0.25, 0.15], BODY_TICK)
  private erect = 0
  private readonly lateralGain: number
  private readonly rotationScale: number

  constructor(private readonly traits: BodyRigTraits) {
    this.weight = createLagChain(traits.spineChain.length === 1 ? [0.04, 0.11, 0.07, 0.05] : [0.04, 0.11, 0.08, 0.08, 0.07, 0.05], BODY_TICK)
    this.lateralGain = 0.38 * Math.abs(traits.feet.left.ankle.x - traits.feet.right.ankle.x) / (2 * traits.legLength)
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

  step(input: BodyPerformanceInput, out: Float64Array): void {
    // Her own weight shifts are the captured base's; a layer's planned support is the only one posture carries.
    this.target = input.posture.support ?? 0
    advanceSecondOrder(this.transfer, this.target, this.quick ? QUICK : this.transferCoefficients)
    advanceSecondOrder(this.plan, input.posture.support === null ? 0 : 1, this.quick ? QUICK : this.transferCoefficients)
    this.planned = Math.max(0, Math.min(1, this.plan.y))
    const s = this.transfer.y
    this.support = Math.max(-1, Math.min(1, s))
    const chain = this.weight.step(s)
    const single = this.traits.spineChain.length === 1
    this.shoulderSupport = chain[single ? 1 : 3]
    const gain = this.rotationScale
    out[3] += 3 * DEG * chain[0] * gain
    out[5] -= 4.5 * DEG * chain[0] * gain
    out[8] += TRUNK_COUNTER_ROLL[0] * DEG * chain[1] * gain
    out[11] += TRUNK_COUNTER_ROLL[1] * DEG * chain[single ? 1 : 2] * gain
    out[14] += TRUNK_COUNTER_ROLL[2] * DEG * chain[single ? 1 : 3] * gain
    out[9] -= 2 * DEG * chain[single ? 1 : 2] * gain
    if (this.traits.legIk) {
      out[0] += -this.lateralGain * s
      out[1] -= 0.0065 * Math.abs(s)
      // The heel follows the weight as it reaches the pelvis (the chain's first link); positive support is the right foot.
      advanceSecondOrder(this.heelShare, this.turning ? 0 : 1, TURN_HEEL)
      const heel = FREE_HEEL.degrees * DEG * Math.max(0, 1 - HEEL_AROUSAL * input.mood.arousal) * Math.max(0, this.heelShare.y)
      out[leftFootPitch] -= this.followHeel(this.heels.left, heel * unloaded(chain[0]))
      out[rightFootPitch] -= this.followHeel(this.heels.right, heel * unloaded(-chain[0]))
    }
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
    for (let axis = 0; axis < 3; axis++) {
      let target = input.head.attitude[axes[axis]]
      for (const term of heldTerms)
        target += input.head.terms[term][axes[axis]]
      let accent = 0
      for (const term of accentTerms) {
        if ((term !== 'cue' || !this.suppressHeadCue) && (term !== 'emphasis' || !this.suppressHeadEmphasis))
          accent += input.head.terms[term][axes[axis]]
      }
      const attitude = (target - (axis === 0 ? trunkUpper + trunkMid : 0)) * headGain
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
