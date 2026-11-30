import type { ArmKey } from './arm-key'
import type { BodySide } from './channels'
import type { BodyArmForm, BodyGestureHand } from './contracts'
import type { SpeechGestureForm } from './gesture-forms'
import type { ArmPose, BodyReach } from './reach'
import type { PerformanceContext } from './stack'

import { minJerk } from '../dynamics'
import { armResponse } from './arms'
import { ARM_START, BODY_CHANNELS, BODY_TICK, SIDES } from './channels'
import { KEY_HEADROOM } from './collision'
import { ARM_FORMS, gestureTempo, isArmForm, writeArmFormHand } from './gesture-forms'
import { handOrder, ORDER_PEAK_SLOPE, orderedCurve, orderedShare, orderedSlope } from './hand-shapes'

/** Arm timing both performances share, in seconds. */
export const ARM_TIMING = {
  /** A retraction takes this times its preparation. */
  retractionScale: 1.3,
  /** Exit ramp of the layer weight; it starts as a retraction ends. */
  exit: 0.35,
  /**
   * Exit ramp when a clip claims the arm. The app's upper-layer fade is a 0.25 s smoothstep, which passes ownership 0.5
   * 0.125 s after the claim; the gesture's weight is gone 90 ms after the first owned tick, before that.
   */
  cancel: 0.09,
} as const

/**
 * A follower takes its target's slope up to 20 rad/s (`advanceSecondOrder`; architecture 3a: "a larger jump is a cut
 * and goes through inertialisation, not through the filter"), and leaves a faster target unfollowed.
 */
const FOLLOWER_INPUT_SLOPE = 20
/** Samples of a stroke's progress at which its target slope is checked against the follower input slope. */
const SLOPE_SAMPLES = 64
/** Minimum jerk's peak slope over its mean, `max s'(u)`. */
const MIN_JERK_PEAK_SLOPE = 1.875
/**
 * A speech unit's transitions (its preparation, every recovery, both legs of its retraction) carry an overlapping
 * corrective submovement with probability `share`. In the plain transition's time T, a minimum-jerk primary aims
 * `landing` of the way over `primary` T; at `onset` T, while it still moves, a second minimum-jerk submovement continues
 * the plan's velocity to the key and ends at T, as the plain transition does. Sources (E/g3/x2/sources.md,
 * expectation.md): submovements in 40 % of young adults' movements (Fradet, Lee and Dounskaia 2008), as two or more speed
 * peaks in 41 % of the stationary human talk reference's arm episodes; an undershooting primary (the minimisation model,
 * Roberts, Burkitt and Elliott 2024); overlapping, near-symmetric submovements (Novak, Miller and Houk 2002). Landing,
 * primary and onset reproduce the reference's first speed-peak pairs: the second 0.85 of the first, the trough between
 * them 0.37, 0.17 s apart.
 */
export const CORRECTION = { share: 0.4, landing: 0.72, primary: 0.8, onset: 0.65 } as const
/**
 * A reach through a via pose (the hair tuck's, `BodyReach.tuckVia`), in the reach's time T: a minimum-jerk segment
 * to the via over `primary` T, and at `onset` T, while it still moves, a second one to the key, ending at T, that
 * carries the plan's velocity and acceleration (`release`). The hand does not stop at the via.
 */
const THROUGH = { primary: 0.75, onset: 0.4 } as const

/**
 * The coefficients of an arm follower's inverse, `x = y + lead y' + curvature y''` (3a, r = 0), on channel `j` at
 * mood tension `tension` and activation `used` (1, an override layer's active follower; 0, the relaxed follower
 * under additive layers); damping is the follower's own clamp to [0.3, 1].
 */
export function followerInverse(j: number, tension: number, used = 1): readonly [lead: number, curvature: number] {
  const [f, zeta] = armResponse(j, used, tension)
  const omega = 2 * Math.PI * f
  return [2 * Math.max(0.3, Math.min(1, zeta)) / omega, 1 / omega ** 2]
}

type TrackState = 'rest' | 'preparation' | 'lean' | 'ready' | 'stroke' | 'hold' | 'recovery' | 'retraction' | 'form'

interface Segment {
  readonly from: ArmPose
  readonly velocity: ArmPose
  /** A let-go arm form's start carries the plan's acceleration too (`ArmTrack.release`); zero on every other segment. */
  readonly acceleration: ArmPose
  /**
   * The followers receive the inverse of the carried velocity and acceleration as well as of the minimum-jerk part, so
   * their target goes on without a step where the segment cut a moving one. Only a let-go arm form's start sets it.
   */
  carried: boolean
  readonly to: ArmPose
  start: number
  /**
   * Each channel's duration: the segment's, or longer where a channel's change would ask its follower for more than
   * its input slope, so a large turn of the forearm, wrist or fingers arrives after the hit (4a: the hand shape last).
   */
  readonly durations: ArmPose
  /**
   * Each hand channel's closing order (`handOrder`, channels 9 to 25): a finger closes from its knuckle and opens from
   * its tip, so a closing hand's fingertips arrive last and an opening one's leave first. The arm channels keep
   * minimum jerk in time.
   */
  readonly order: ArmPose
}

const pose = (): ArmPose => new Float64Array(26)

/** Slope and curvature (per unit progress) of a segment's carried-velocity term, h(u) = u - 6u^3 + 8u^4 - 3u^5. */
const decaySlope = (u: number) => 1 - 18 * u ** 2 + 32 * u ** 3 - 15 * u ** 4
const decayCurve = (u: number) => -36 * u + 96 * u ** 2 - 60 * u ** 3
/** Slope and curvature of a let-go form's carried-acceleration term, g(u) (`ArmTrack.profile`). */
const carrySlope = (u: number) => u - 4.5 * u ** 2 + 6 * u ** 3 - 2.5 * u ** 4
const carryCurve = (u: number) => 1 - 9 * u + 18 * u ** 2 - 10 * u ** 3

/** One arm's performance: its targets, its weight request and its motion segment. */
export class ArmTrack {
  readonly channels = new Float64Array(BODY_CHANNELS.length)
  readonly additive = new Float64Array(BODY_CHANNELS.length)
  readonly mask = new Float64Array(BODY_CHANNELS.length)
  /** The target the followers receive: the planned motion, fed forward during a stroke. */
  readonly pose = pose()
  /** The planned motion and its previous tick; a new segment continues the plan's velocity, never the inverse's. */
  readonly planned = pose()
  readonly plannedPrevious = pose()
  readonly home = pose()
  readonly ready = pose()
  /** The key `ready` was solved from: the phrase's place, its float and its set hand turn. */
  readyKey: ArmKey | null = null
  /** The direction of the next elbow float, up (1) or down (-1); it alternates. */
  floatSign = 1
  /** The `BEAT_PATHS` entry the arm's last beat took; -1 before its first, which takes the form's own path. */
  beatPath = -1
  /** Seconds of speech the arm has waited at its ready key with no stroke leaving; too long, and it lets go (`RISE`). */
  waited = 0
  /** Whether the arm has risen from rest and not stroked since: a two-hand phrase's beat takes it along (`perform`). */
  silent = false
  /** Whether the arm's preparation goes only to its lean (`LEAN`), where it waits in state `lean`. */
  leaning = false
  readonly key = pose()
  /** Where the hair tuck's reach passes between the rest arm and its key (`BodyReach.tuckVia`). */
  readonly tuckVia = pose()
  readonly segment: Segment = { from: pose(), velocity: pose(), acceleration: pose(), carried: false, to: pose(), start: 0, durations: pose().fill(1), order: pose() }
  state: TrackState = 'rest'
  weight = 0
  exitSeconds: number = ARM_TIMING.exit
  /** When the weight request drops: as a retraction ends. */
  dropAt = Infinity
  phaseEnd = Infinity
  holdEnd = Infinity
  /** The current stroke's post-stroke hold length, seconds, and its drift key, 1.5 % A past the stroke key. */
  holdSeconds = 0
  readonly drift = pose()
  /**
   * The stroke being watched on the arm's actual output: its wrist speed peak and last sample, so the report marks the
   * apex the motion shows (plan 2.1: timing comes from kinematics). `after` is 0.75 of the stroke's planned time: a
   * minimum-jerk stroke's speed first falls to half its peak at 0.77, so its landing cannot come earlier, while a stroke
   * that starts with the arm still moving (a recovery's second submovement under way) dips before it.
   */
  watch: { form: SpeechGestureForm, hand: BodyGestureHand, peak: number, speed: number, wrist: readonly [number, number, number] | null, until: number, after: number } | null = null
  form: SpeechGestureForm | BodyArmForm | null = null
  prepSeconds = 0.5
  pending: { at: number, form: SpeechGestureForm, size: number, hold: number, corrected: boolean } | null = null
  warm = false

  constructor(readonly side: BodySide) {
    // Clavicles stay out: breath and the shoulder keep moving under a gesture.
    for (let j = 2; j < 26; j++)
      this.mask[ARM_START[side] + j] = 1
  }

  get active(): boolean {
    return this.state !== 'rest'
  }

  /**
   * Whether every channel of the current motion had arrived by the previous tick, so the target is the key itself: a
   * segment's last ticks carry its feedforward's lead, and a motion started from them would keep it.
   */
  arrived(now: number): boolean {
    return this.correctAt === Infinity && now - BODY_TICK >= this.segment.start + Math.max(...this.segment.durations) - 1e-9
  }

  /**
   * The share of the wrist-placing joints fed past their cascade links (`LayerOutput.fed`): 0 through the preparation,
   * which keeps the links' proximal-to-distal order as before, then rising over `FED_RAMP` once the arm is prepared,
   * while the links' lag on the preparation's end has settled to a fraction of a degree; back to 0 at the retraction.
   * An emotion arm form keeps the links.
   */
  fed = 0
  /** When the preparation ended (the ready key reached, or a stroke cut it), seconds. */
  preparedAt = Infinity
  /** A retraction still on its way back to the ready key, from where it goes home on the preparation's cleared path. */
  viaReady = false
  /**
   * An arm on its way home: a ready arm sinking toward it (`SINK`), or a retracting one, which comes to rest there before
   * its weight ramps out (`retractTrack`). Home is cleared against the body every tick on the way. An arm holding a form
   * sets it once it has gone on from the form's key to the settled key its request asks for (`step`).
   */
  settle = false
  /** The settled key of the form this arm holds (`BodyReach.settledKey`): null where it has none, undefined until asked. */
  settledKey: ArmPose | null | undefined = undefined
  /** A corrected transition's second submovement: its target, when it starts (Infinity while none waits) and its end. */
  readonly correctTo = pose()
  correctAt = Infinity
  correctEnd = Infinity
  /** Whether the current segment goes to a via pose (`through`), which `aim` leaves in place, not a corrected primary. */
  private toVia = false
  /** Whether the recovery after this arm's stroke is corrected: drawn with the stroke, a second hand's taken from the first. */
  recoveryCorrected = false
  private readonly primaryTo = pose()
  private readonly onsetPose = pose()
  private readonly releaseFrom = pose()
  private readonly releaseVelocity = pose()
  private readonly releaseAcceleration = pose()

  /**
   * Starts a motion to `to` from the current target, continuing the plan's velocity (quintic decay of `v0`), and
   * returns its duration: `duration`, or longer when the followers could not take its fed-forward channels in that
   * time. The target stays continuous: the inverse term is zero at both ends of every segment.
   */
  move(to: ArmPose, now: number, duration: number, tension: number): number {
    const s = this.segment
    for (let j = 0; j < 26; j++)
      s.velocity[j] = this.warm ? (this.planned[j] - this.plannedPrevious[j]) / BODY_TICK : 0
    const fed = Math.max(BODY_TICK, duration, this.fedForwardFloor(to, tension, this.pose, s.velocity))
    this.correctAt = Infinity
    this.toVia = false
    s.from.set(this.pose)
    s.to.set(to)
    s.start = now
    s.carried = false
    this.schedule(fed)
    return fed
  }

  /**
   * Starts a let-go arm form's way to `to` (architecture 4e: "its exit can start from any tick") from where the plan is
   * at `now`, with the plan's velocity and acceleration there, and returns its duration, `move`'s. The followers
   * receive the inverse of the whole new profile, carried terms included, so the target the old segment's inverse held
   * goes on without a step. `move` from a reach under way restarted the followers' target without the reach's lead and
   * curvature terms, and the arm sprang off the face (a yawn let go 1.1 s in: 1.35 deg per tick within a tick).
   */
  release(to: ArmPose, now: number, duration: number, tension: number): number {
    let carried = false
    for (let j = 0; j < 26; j++) {
      this.planAt(j, now)
      carried ||= this.releaseVelocity[j] !== 0 || this.releaseAcceleration[j] !== 0
    }
    const s = this.segment
    const fed = Math.max(BODY_TICK, duration, this.fedForwardFloor(to, tension, this.releaseFrom))
    this.correctAt = Infinity
    this.toVia = false
    s.from.set(this.releaseFrom)
    s.velocity.set(this.releaseVelocity)
    s.acceleration.set(this.releaseAcceleration)
    s.to.set(to)
    s.start = now
    s.carried = carried
    this.schedule(fed)
    return fed
  }

  /**
   * Sets the current segment's channel durations and hand order for a segment of `fed` seconds: a channel whose change
   * would ask its follower for more than its input slope takes longer, a leading or trailing hand joint by its order's
   * steeper peak too.
   */
  private schedule(fed: number): void {
    const s = this.segment
    handOrder(s.from, s.to, s.order)
    for (let j = 0; j < 26; j++) {
      const peak = MIN_JERK_PEAK_SLOPE * (j >= 9 ? ORDER_PEAK_SLOPE : 1)
      s.durations[j] = j >= 2 && j <= 5 ? fed : Math.max(fed, peak * Math.abs(s.to[j] - s.from[j]) / FOLLOWER_INPUT_SLOPE)
    }
  }

  /**
   * Brings the current segment's hand channels in within `seconds` of its start, or as soon as their followers take
   * them (`schedule`); the arm keeps its own time.
   */
  handWithin(seconds: number): void {
    const s = this.segment
    for (let j = 9; j < 26; j++)
      s.durations[j] = Math.max(Math.min(s.durations[j], seconds), MIN_JERK_PEAK_SLOPE * ORDER_PEAK_SLOPE * Math.abs(s.to[j] - s.from[j]) / FOLLOWER_INPUT_SLOPE)
  }

  /** Writes the plan of channel `j` at `time` on the current segment, and its velocity and acceleration, into the release scratch. */
  private planAt(j: number, time: number): void {
    const s = this.segment
    const duration = s.durations[j]
    const u = Math.max(0, Math.min(1, (time - s.start) / duration))
    this.releaseFrom[j] = this.profile(j, time)
    if (u >= 1) {
      this.releaseVelocity[j] = this.releaseAcceleration[j] = 0
      return
    }
    const delta = s.to[j] - s.from[j]
    const v0 = s.velocity[j]
    const a0 = s.carried ? s.acceleration[j] : 0
    // Minimum jerk of the hand order's warp w(u) (`orderedShare`): slope s'(w) w', curvature s''(w) w'^2 + s'(w) w''.
    const hand = j >= 9
    const w = hand ? orderedShare(s.order[j], u) : u
    const slope = hand ? orderedSlope(s.order[j], u) : 1
    const curve = hand ? orderedCurve(s.order[j], u) : 0
    const shapeSlope = 30 * w ** 2 * (1 - w) ** 2
    this.releaseVelocity[j] = delta * shapeSlope * slope / duration + v0 * decaySlope(u) + a0 * duration * carrySlope(u)
    this.releaseAcceleration[j] = delta * (60 * w * (1 - w) * (1 - 2 * w) * slope ** 2 + shapeSlope * curve) / duration ** 2 + v0 * decayCurve(u) / duration + a0 * carryCurve(u)
  }

  /**
   * Starts a speech unit's transition to `to` and returns its duration, `move`'s. With `corrected` it is a corrected
   * transition (`CORRECTION`) when both submovements stay within the follower input slope in their share of that time;
   * otherwise it is plain.
   */
  transit(to: ArmPose, now: number, duration: number, tension: number, corrected: boolean): number {
    if (corrected) {
      const total = Math.max(BODY_TICK, duration, this.fedForwardFloor(to, tension))
      const reach = CORRECTION.landing * minJerk(CORRECTION.onset / CORRECTION.primary)
      for (let j = 0; j < 26; j++) {
        this.primaryTo[j] = this.pose[j] + CORRECTION.landing * (to[j] - this.pose[j])
        this.onsetPose[j] = this.pose[j] + reach * (to[j] - this.pose[j])
      }
      if (this.fedForwardFloor(this.primaryTo, tension) <= CORRECTION.primary * total
        && this.fedForwardFloor(to, tension, this.onsetPose) <= (1 - CORRECTION.onset) * total) {
        this.move(this.primaryTo, now, CORRECTION.primary * total, tension)
        this.correctTo.set(to)
        this.correctAt = now + CORRECTION.onset * total
        this.correctEnd = now + total
        return total
      }
    }
    return this.move(to, now, duration, tension)
  }

  /**
   * Starts a reach to `to` through `via` (`THROUGH`) in `duration` seconds and returns its duration; `move` when either
   * segment would ask a follower for more than its input slope in its share of that time. `release` starts the first
   * segment from where the plan is, with its velocity and acceleration, as a let-go arm form's way home does.
   */
  through(via: ArmPose, to: ArmPose, now: number, duration: number, tension: number, release: boolean): number {
    const total = Math.max(BODY_TICK, duration)
    const reach = minJerk(THROUGH.onset / THROUGH.primary)
    for (let j = 0; j < 26; j++)
      this.onsetPose[j] = this.pose[j] + reach * (via[j] - this.pose[j])
    if (this.fedForwardFloor(via, tension) > THROUGH.primary * total || this.fedForwardFloor(to, tension, this.onsetPose) > (1 - THROUGH.onset) * total)
      return release ? this.release(to, now, duration, tension) : this.move(to, now, duration, tension)
    if (release)
      this.release(via, now, THROUGH.primary * total, tension)
    else
      this.move(via, now, THROUGH.primary * total, tension)
    this.toVia = true
    this.correctTo.set(to)
    this.correctAt = now + THROUGH.onset * total
    this.correctEnd = now + total
    return total
  }

  /**
   * Moves the current transition's end to `to`; a corrected transition's primary keeps aiming its share of the way, and
   * a segment to a via pose keeps its via.
   */
  aim(to: ArmPose): void {
    if (this.correctAt === Infinity) {
      this.segment.to.set(to)
      return
    }
    this.correctTo.set(to)
    if (this.toVia)
      return
    for (let j = 0; j < 26; j++)
      this.segment.to[j] = this.segment.from[j] + CORRECTION.landing * (to[j] - this.segment.from[j])
  }

  advance(now: number, tension: number): void {
    // A reach through a via goes on from the plan's velocity and acceleration with its followers' target unbroken
    // (`release`); a corrective submovement, as measured, continues the velocity alone.
    if (now >= this.correctAt && this.toVia)
      this.release(this.correctTo, now, this.correctEnd - now, tension)
    else if (now >= this.correctAt)
      this.move(this.correctTo, now, this.correctEnd - now, tension)
    this.plannedPrevious.set(this.planned)
    const s = this.segment
    for (let j = 0; j < 26; j++) {
      const y = this.profile(j, now)
      this.planned[j] = y
      this.pose[j] = y
      const duration = s.durations[j]
      const u = Math.max(0, Math.min(1, (now - s.start) / duration))
      if (j < 2 || j > 5 || u >= 1)
        continue
      // Flex, abduct, twist and elbow place the wrist: the followers receive the inverse of every segment's planned
      // minimum-jerk part, analytic, so the arm moves along the path the keys were cleared on and lands as planned,
      // without its followers' lag or overshoot. Distal channels follow softly.
      const [lead, curvature] = followerInverse(j, tension)
      const rate = 30 * u ** 2 * (1 - u) ** 2 / duration
      const acceleration = 60 * u * (1 - u) * (1 - 2 * u) / duration ** 2
      this.pose[j] += (s.to[j] - s.from[j]) * (lead * rate + curvature * acceleration)
      if (s.carried) {
        const v0 = s.velocity[j]
        const a0 = s.acceleration[j]
        this.pose[j] += lead * (v0 * decaySlope(u) + a0 * duration * carrySlope(u)) + curvature * (v0 * decayCurve(u) / duration + a0 * carryCurve(u))
      }
    }
    this.warm = true
  }

  /**
   * The shortest segment from the current target to `to` whose fed-forward channels (flex, abduct, twist, elbow) stay
   * within the follower input slope: their target's slope is `D (s' / T + lead s'' / T^2 + curvature s''' / T^3)` for
   * minimum jerk `s`, plus `v0 h'(u)` for a carried plan velocity `velocity` (its decay is not inverted). A corrected
   * transition's second submovement carries the primary's velocity, which its admission check does not see: a hand
   * leaving a high place mid-unit turned its elbow 90 degrees in under 0.5 s and the carried velocity took its target
   * to 20.6 rad/s. The other channels take their own durations (`move`).
   */
  private fedForwardFloor(to: ArmPose, tension: number, from: ArmPose = this.pose, velocity: ArmPose | null = null): number {
    const inverses = [2, 3, 4, 5].map(j => followerInverse(j, tension))
    const slope = (duration: number) => {
      let worst = 0
      for (let k = 0; k <= SLOPE_SAMPLES; k++) {
        const u = k / SLOPE_SAMPLES
        const rate = 30 * u ** 2 * (1 - u) ** 2 / duration
        const acceleration = 60 * u * (1 - u) * (1 - 2 * u) / duration ** 2
        const jerk = 60 * (1 - 6 * u + 6 * u ** 2) / duration ** 3
        for (let j = 2; j <= 5; j++) {
          const [lead, curvature] = inverses[j - 2]
          worst = Math.max(worst, Math.abs((to[j] - from[j]) * (rate + lead * acceleration + curvature * jerk) + (velocity ? velocity[j] * decaySlope(u) : 0)))
        }
      }
      return worst
    }
    let low = 2 * BODY_TICK
    let high = 1
    if (slope(low) <= FOLLOWER_INPUT_SLOPE)
      return low
    for (let step = 0; step < 24; step++) {
      const middle = (low + high) / 2
      if (slope(middle) > FOLLOWER_INPUT_SLOPE)
        low = middle
      else
        high = middle
    }
    return high
  }

  /** The planned position of channel `j` at `time` on the current segment. */
  profile(j: number, time: number): number {
    const s = this.segment
    const duration = s.durations[j]
    const u = Math.max(0, Math.min(1, (time - s.start) / duration))
    const shape = minJerk(j >= 9 ? orderedShare(s.order[j], u) : u)
    // h(u) = u - 6u^3 + 8u^4 - 3u^5: unit initial slope, zero value, slope and curvature at u = 1.
    const decay = duration * (u - 6 * u ** 3 + 8 * u ** 4 - 3 * u ** 5)
    const planned = s.from[j] + (s.to[j] - s.from[j]) * shape + s.velocity[j] * decay
    // g(u) = u^2/2 - 3u^3/2 + 3u^4/2 - u^5/2: unit initial curvature, zero value and slope at 0, all three zero at 1.
    return s.carried ? planned + s.acceleration[j] * duration ** 2 * (u ** 2 / 2 - 1.5 * u ** 3 + 1.5 * u ** 4 - u ** 5 / 2) : planned
  }

  write(): void {
    const start = ARM_START[this.side]
    for (let j = 0; j < 26; j++)
      this.channels[start + j] = this.pose[j]
  }

  reset(): void {
    this.state = 'rest'
    this.weight = 0
    this.exitSeconds = ARM_TIMING.exit
    this.dropAt = this.phaseEnd = this.holdEnd = Infinity
    this.form = null
    this.pending = null
    this.preparedAt = Infinity
    this.fed = 0
    this.viaReady = false
    this.settle = false
    this.correctAt = Infinity
    this.recoveryCorrected = false
    this.warm = false
    this.readyKey = null
    this.floatSign = 1
    this.beatPath = -1
    this.waited = 0
    this.silent = false
    this.leaning = false
  }
}

/**
 * The two arms the gesture layers perform, and which performance holds each: a speech unit, a held arm form
 * (architecture 4a, 4e), or neither. Whichever performance holds an arm keeps it: a speech unit takes only a free arm
 * (`free`), and a requested form waits until a unit's arm has come home. A clip claiming either arm takes it within
 * 90 ms (`yieldOwned`).
 *
 * A held form is whole here. A layer only requests it through the merged plan (`plan.armForm`); this module solves its
 * keys on the gesture layers' fork of the reach, takes the arm there (the hair tuck through its via), settles it by the
 * request's share, goes on to a form that follows it (`after`), lets one hand of a two-hand form go first, and brings
 * the arm home. A speech unit drives the tracks it holds itself and lowers them with its own retraction; the way home's
 * last stretch, the weight's exit and each tick's motion are this module's for both (`finish`).
 */
export class GestureArms {
  readonly tracks: Readonly<Record<BodySide, ArmTrack>> = { left: new ArmTrack('left'), right: new ArmTrack('right') }
  /** The gesture layers' fork of the rig's reach, taken on their first tick: both performances solve their keys on it. */
  keys: BodyReach | null = null
  /** The form the arms hold, and its hand or both. */
  private held: { side: BodyGestureHand, form: BodyArmForm } | null = null
  /** The arm followers' tension this tick (`PerformanceContext.tension`), which every segment's feedforward inverts. */
  private tension = 0
  private readonly scratch = pose()

  reset(): void {
    this.keys = null
    this.held = null
    for (const side of SIDES)
      this.tracks[side].reset()
  }

  /** Takes the tick's reach fork and follower tension; first on every tick. */
  prepare(context: PerformanceContext): void {
    this.keys ??= context.reach.fork()
    this.tension = context.tension
  }

  /** Whether a performance may take `side`'s arm: the rig gestures with it, no clip owns it, and none holds it. */
  free(side: BodySide, context: PerformanceContext): boolean {
    const { input } = context
    return context.capabilities.gestures[side]
      && input.owned[`${side}Arm`] === 0
      && input.owned[`${side}Fingers`] === 0
      && !this.tracks[side].active
  }

  /**
   * A clip claiming a performing arm ends that arm's part at once, its weight gone before the claim reaches 0.5. Returns
   * whether it did, so the speech unit that held the arm goes on without it.
   */
  yieldOwned(side: BodySide, context: PerformanceContext, now: number): boolean {
    const { input } = context
    const track = this.tracks[side]
    const owned = Math.max(input.owned[`${side}Arm`], input.owned[`${side}Fingers`])
    if (!track.active || owned === 0 || track.weight === 0)
      return false
    track.exitSeconds = ARM_TIMING.cancel
    track.weight = 0
    track.dropAt = now
    track.phaseEnd = now + ARM_TIMING.cancel
    track.state = 'retraction'
    track.pending = null
    track.leaning = false
    track.correctAt = Infinity
    track.viaReady = false
    track.settle = false
    // A clip taking one hand of a held two-hand form leaves the other holding it.
    if (this.held?.side === 'both')
      this.held = { side: side === 'left' ? 'right' : 'left', form: this.held.form }
    else if (this.held?.side === side)
      this.held = null
    return true
  }

  /**
   * Holds the requested arm form. A two-hand form (`both`) starts only when both arms are free and both keys solve,
   * and both arms travel for the longer of their two preparations, so the hands meet together. A request for one side
   * of a held two-hand form lets the other hand go and keeps that one where it is (4e act 6: one hand releases first).
   * A form that follows another (`after`: the hair tuck's sweep) is reached from that form's held key without going
   * home, and never starts on its own.
   */
  holdForm(context: PerformanceContext, now: number): void {
    const request = context.plan.armForm
    const held = this.held
    const sidesOf = (hand: BodyGestureHand): readonly BodySide[] => hand === 'both' ? SIDES : [hand]
    if (held && request && held.side === 'both' && request.side !== 'both' && request.form === held.form) {
      const other = this.tracks[request.side === 'left' ? 'right' : 'left']
      if (other.state === 'form')
        this.retractForm(other, now)
      this.held = { side: request.side, form: request.form }
    }
    else if (held && request && held.side !== 'both' && request.side === held.side && ARM_FORMS[request.form].after === held.form && this.followOn(held.side, request.form, context, now)) {
      this.held = { side: request.side, form: request.form }
    }
    else if (held && (!request || request.side !== held.side || request.form !== held.form)) {
      for (const side of sidesOf(held.side)) {
        const track = this.tracks[side]
        if (track.state === 'form')
          this.retractForm(track, now)
      }
      this.held = null
    }
    if (!request || this.held || !this.keys || ARM_FORMS[request.form].after)
      return
    const sides = sidesOf(request.side)
    if (!sides.every(side => this.free(side, context)))
      return
    for (const side of sides) {
      const track = this.tracks[side]
      this.captureHome(track, context)
      track.key.set(track.home)
      writeArmFormHand(request.form, side, track.key)
      if (!this.keys.armForm(side, request.form, track.key))
        return
    }
    const travel = Math.max(...sides.map(side => this.travel(side, this.tracks[side].home, this.tracks[side].key)))
    for (const side of sides) {
      const track = this.tracks[side]
      this.begin(track, now)
      const seconds = (0.25 + 0.35 * travel) / gestureTempo(context.input.energy.level)
      // The hair tuck's hand comes up in front of the chest on its way to the temple (`BodyReach.tuckVia`).
      track.prepSeconds = this.tuckVia(track, request.form)
        ? track.through(track.tuckVia, track.key, now, seconds, this.tension, false)
        : track.move(track.key, now, seconds, this.tension)
      track.state = 'form'
      track.form = request.form
      track.phaseEnd = Infinity
    }
    this.held = { side: request.side, form: request.form }
  }

  /**
   * The rest of `track`'s tick, after the performance that holds it has moved it on: the weight's exit and the rest at
   * a retraction's end, home cleared against the body on the way there, a held form's settle, the motion and its write.
   *
   * Home is where the arm rested before the performance, cleared against the trunk as it was then; the trunk has moved
   * since, so the arm comes home clear of the body as it is now, with a settled key's headroom (`clearOfBody`).
   *
   * Once the arm reaches the form's key, a new segment takes it on toward the form's settled key by the request's
   * settle (`armForm.settle`), so no step starts. It takes each such key only where the way from its own key keeps
   * `KEY_HEADROOM`. Without a settle, or a settled key, the form holds its key.
   */
  finish(track: ArmTrack, context: PerformanceContext, now: number): void {
    if (track.state === 'retraction' && now >= track.dropAt)
      track.weight = 0
    if (track.state === 'retraction' && now >= track.phaseEnd) {
      track.state = 'rest'
      track.form = null
      track.exitSeconds = ARM_TIMING.exit
    }
    if ((track.state === 'retraction' || track.state === 'ready') && track.settle && this.keys) {
      this.scratch.set(track.home)
      this.keys.clearOfBody(track.side, this.scratch, context.previous.channels)
      track.aim(this.scratch)
    }
    const settle = context.plan.armForm?.settle
    if (track.state === 'form' && this.keys) {
      const settled = settle ? this.settledKey(track) : null
      if (!settle || !settled) {
        track.settle = false
        track.aim(track.key)
      }
      else {
        for (let j = 0; j < 26; j++)
          this.scratch[j] = track.key[j] + settle * (settled[j] - track.key[j])
        if ((track.settle || track.arrived(now)) && this.keys.pathDepth(track.side, track.key, this.scratch, KEY_HEADROOM) === 0) {
          if (track.settle)
            track.aim(this.scratch)
          else
            track.move(this.scratch, now, 0, this.tension)
          track.settle = true
        }
      }
    }
    if (track.active || track.weight > 0)
      track.advance(now, this.tension)
    track.write()
  }

  /** Starts `track`'s performance from its home: the target there, the weight requested, the motion not yet warm. */
  begin(track: ArmTrack, now: number): void {
    track.pose.set(track.home)
    track.planned.set(track.home)
    track.plannedPrevious.set(track.home)
    track.warm = false
    track.settle = false
    track.settledKey = undefined
    track.segment.start = now
    track.weight = 1
    track.exitSeconds = ARM_TIMING.exit
    track.dropAt = Infinity
    track.silent = true
    track.leaning = false
    // A hand joining at a phrase change may have written its last tick already; its target starts from home this tick.
    track.write()
  }

  /** Takes the arm's pose of the previous tick as its home. */
  captureHome(track: ArmTrack, context: PerformanceContext): void {
    const start = ARM_START[track.side]
    for (let j = 0; j < 26; j++)
      track.home[j] = context.previous.channels[start + j]
  }

  /** How far the wrist moves between two of `side`'s poses, arm lengths. */
  travel(side: BodySide, from: ArmPose, to: ArmPose): number {
    const keys = this.keys
    if (!keys)
      return 0
    const [ax, ay, az] = keys.wrist(side, from)
    const [bx, by, bz] = keys.wrist(side, to)
    return Math.hypot(bx - ax, by - ay, bz - az)
  }

  /** Moves a held form's arm on to `form`'s key from wherever its plan is; false when the arm is not holding or the key does not solve. */
  private followOn(side: BodySide, form: BodyArmForm, context: PerformanceContext, now: number): boolean {
    const track = this.tracks[side]
    if (track.state !== 'form' || !this.keys)
      return false
    const key = track.key.slice()
    writeArmFormHand(form, side, key)
    if (!this.keys.armForm(side, form, key))
      return false
    const travel = this.travel(side, track.key, key)
    track.key.set(key)
    track.settledKey = undefined
    track.release(track.key, now, (0.25 + 0.35 * travel) / gestureTempo(context.input.energy.level), this.tension)
    track.form = form
    return true
  }

  /**
   * Brings a held form's arm home, 1.3 x its preparation, from wherever its plan is (`release`), so a form let go
   * while it still reaches goes on without a step; the hair tuck's way home goes back the way it came. Its way draws
   * nothing from the speech unit's corrections, and the arm comes to rest at home before its weight ramps out
   * (`settle`).
   */
  private retractForm(track: ArmTrack, now: number): void {
    track.leaning = false
    track.viaReady = false
    track.pending = null
    track.exitSeconds = ARM_TIMING.exit
    track.settle = true
    const seconds = Math.max(ARM_TIMING.exit + BODY_TICK, ARM_TIMING.retractionScale * track.prepSeconds)
    const duration = track.form && isArmForm(track.form) && this.tuckVia(track, track.form)
      ? track.through(track.tuckVia, track.home, now, seconds, this.tension, true)
      : track.release(track.home, now, seconds, this.tension)
    track.state = 'retraction'
    track.phaseEnd = now + duration
    track.dropAt = track.phaseEnd
  }

  /** The settled key of the form `track` holds, solved from its own held key once per hold (`BodyReach.settledKey`). */
  private settledKey(track: ArmTrack): ArmPose | null {
    if (track.settledKey === undefined) {
      const settled = pose()
      track.settledKey = this.keys && track.form && isArmForm(track.form) && this.keys.settledKey(track.side, track.form, track.key, settled) ? settled : null
    }
    return track.settledKey
  }

  /** Writes the hair tuck's via between `track`'s home and key when `form` is a tuck and its way through clears. */
  private tuckVia(track: ArmTrack, form: BodyArmForm): boolean {
    return ARM_FORMS[form].seed === 'tragion' && this.keys !== null && this.keys.tuckVia(track.side, track.home, track.key, track.tuckVia)
  }
}
