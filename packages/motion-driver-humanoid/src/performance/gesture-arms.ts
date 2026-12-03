import type { ArmKey } from './arm-key'
import type { BodySide } from './channels'
import type { BodyArmForm, BodyGestureHand } from './contracts'
import type { ArmPose, BodyReach } from './reach'
import type { PerformanceContext } from './stack'

import { minJerk } from '../dynamics'
import { armResponse } from './arms'
import { ARM_START, BODY_CHANNELS, BODY_TICK, SIDES } from './channels'
import { ARM_FORMS, gestureTempo, writeArmFormHand } from './gesture-forms'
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
 * mood tension `tension` (clamped to [0, 1], as the follower's) and activation `used` (1, an override layer's active
 * follower; 0, the relaxed follower under additive layers); damping is the follower's own clamp to [0.3, 1].
 */
export function followerInverse(j: number, tension: number, used = 1): readonly [lead: number, curvature: number] {
  const [f, zeta] = armResponse(j, used, tension)
  const omega = 2 * Math.PI * f
  return [2 * Math.max(0.3, Math.min(1, zeta)) / omega, 1 / omega ** 2]
}

/**
 * Seconds over which a prepared arm's wrist-placing joints move from their cascade links to the fed target. The elbow's
 * link still lags a preparation's end by 1.3 to 1.9 degrees and by 0.24 to 0.35 degrees 50 ms later (30 to 90 degrees
 * over 0.35 to 0.5 s at tension 0); a 0.1 s ease takes up that remainder without a step.
 */
const FED_RAMP = 0.1

/**
 * Where an arm is in its performance. A speech unit's arm prepares to its ready key (or only leans toward it, then
 * waits in `lean`), waits at it in `ready` while it sinks toward its hang, strokes, holds, recovers to its ready key and
 * retracts home; a held arm form's arm holds its key in `form` from the moment it sets out.
 */
export type ArmPhase = 'rest' | 'preparation' | 'lean' | 'ready' | 'stroke' | 'hold' | 'recovery' | 'retraction' | 'form'

/**
 * A retraction's way: back to the ready key first (`via-ready`: from a stroke, hold or recovery, whose paths were cleared
 * only through it), home (cleared against the body every tick, the weight ramping out once there), or out at once
 * because a clip claimed the arm (`claimed`).
 */
type RetractionLeg = 'via-ready' | 'home' | 'claimed'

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

/**
 * One arm's performance: its phases, its targets, its weight request and its motion segment. Each phase starts through
 * a verb here, which sets everything that phase depends on; the performance that holds the arm decides when, and reads
 * the phase back through the queries. Time-driven ends that need no decision (an arrival, the sink, the hit, a
 * retraction's end) are the arm's own.
 */
export class ArmTrack {
  /** The layer's override targets, written every tick (`advance`). */
  readonly channels = new Float64Array(BODY_CHANNELS.length)
  /** The layer's additive output, which the speech unit writes (each stroke's torso pulse and head beat). */
  readonly additive = new Float64Array(BODY_CHANNELS.length)
  readonly mask = new Float64Array(BODY_CHANNELS.length)
  /** Where the arm rested before the performance (`takeHome`); read only. */
  readonly home = pose()
  /** The ready key a speech unit placed (`place`); read only. */
  readonly ready = pose()
  /**
   * Where a stroke's post-stroke hold drifts to, 1.5 % A past the stroke key. The stroke solve writes it in place before
   * `stroke`, which holds it at the hit.
   */
  readonly drift = pose()
  /** The target the followers receive: the planned motion, fed forward during a stroke. */
  private readonly pose = pose()
  /** The planned motion and its previous tick; a new segment continues the plan's velocity, never the inverse's. */
  private readonly plannedNow = pose()
  private readonly plannedPrevious = pose()
  private readonly segment: Segment = { from: pose(), velocity: pose(), acceleration: pose(), carried: false, to: pose(), start: 0, durations: pose().fill(1), order: pose() }
  private current: ArmPhase = 'rest'
  /** When the current phase ends (`phaseEnd`). */
  private ends = Infinity
  private leg: RetractionLeg = 'home'
  /** A ready hand has begun to sink toward its hang (`arrive`); read only in `ready`. */
  private sunk = false
  /** A held form's arm has gone on from the form's key to its settled key (`settleTo`); read only in `form`. */
  private settledForm = false
  private leans = false
  private unstroked = false
  private requested = 0
  private exit: number = ARM_TIMING.exit
  /** When the weight request drops: as a retraction ends. */
  private dropAt = Infinity
  private preparation = 0.5
  private holdSeconds = 0
  /** Whether the recovery after this arm's stroke is corrected: drawn with the stroke, a second hand's taken from the first. */
  private recoveryCorrected = false
  private readyKeyValue: ArmKey | null = null
  private fedShare = 0
  /** When the preparation ended (the ready key reached, or a stroke cut it), seconds. */
  private preparedAt = Infinity
  private warm = false
  /** A corrected transition's second submovement: its target, when it starts (Infinity while none waits) and its end. */
  private readonly correctTo = pose()
  private correctAt = Infinity
  private correctEnd = Infinity
  /** Whether the current segment goes to a via pose (`through`), which `aim` leaves in place, not a corrected primary. */
  private toVia = false
  private readonly leanTo = pose()
  private readonly primaryTo = pose()
  private readonly onsetPose = pose()
  private readonly releaseFrom = pose()
  private readonly releaseVelocity = pose()
  private readonly releaseAcceleration = pose()

  /** `tension`: the arm followers' tension this tick (`PerformanceContext.tension`), which every segment's feedforward inverts. */
  constructor(readonly side: BodySide, private readonly tension: () => number) {
    // Clavicles stay out: breath and the shoulder keep moving under a gesture.
    for (let j = 2; j < 26; j++)
      this.mask[ARM_START[side] + j] = 1
  }

  get phase(): ArmPhase {
    return this.current
  }

  get active(): boolean {
    return this.current !== 'rest'
  }

  /**
   * When the current phase ends, seconds: a preparation's or recovery's arrival (a ready hand keeps it while it waits
   * and sinks, so it aims the body's phrase hold), a stroke's hit, a hold's end, a retraction's end. Infinity in `form`.
   */
  get phaseEnd(): number {
    return this.ends
  }

  /** The arm's last preparation time, seconds: a preparation's whole way, a held form's reach; a retraction scales it. */
  get prepSeconds(): number {
    return this.preparation
  }

  /** The planned motion this tick; read only. */
  get planned(): ArmPose {
    return this.plannedNow
  }

  /** The key `ready` was solved from: the phrase's place, its float and its set hand turn. */
  get readyKey(): ArmKey | null {
    return this.readyKeyValue
  }

  /** Whether the arm has risen from rest and not stroked since: a two-hand phrase's beat takes it along. */
  get silent(): boolean {
    return this.unstroked
  }

  /** Whether the arm's preparation goes only to its lean, where it waits in `lean`, or waits there (`lean`). */
  get leaning(): boolean {
    return this.leans
  }

  /** A hand at its ready key sinking toward its hang (`arrive`): a stroke leaves from where it is. */
  get sinking(): boolean {
    return this.current === 'ready' && this.sunk
  }

  /**
   * An arm on its way home whose home is cleared against the body every tick (`homeTo`): a ready hand sinking, or a
   * retraction's home leg, which comes to rest there before its weight ramps out.
   */
  get homing(): boolean {
    return this.sinking || (this.current === 'retraction' && this.leg === 'home')
  }

  /** A held form's arm that has gone on from the form's key to its settled key (`settleTo`). */
  get settled(): boolean {
    return this.current === 'form' && this.settledForm
  }

  /** The weight the layer requests: 1 from the performance's start until its retraction drops it. */
  get weight(): number {
    return this.requested
  }

  /** The layer weight's exit ramp, seconds: `ARM_TIMING.exit`, or `ARM_TIMING.cancel` when a clip claimed the arm. */
  get exitSeconds(): number {
    return this.exit
  }

  /**
   * The share of the wrist-placing joints fed past their cascade links (`LayerOutput.fed`): 0 through the preparation,
   * which keeps the links' proximal-to-distal order as before, then rising over `FED_RAMP` once the arm is prepared,
   * while the links' lag on the preparation's end has settled to a fraction of a degree; back to 0 at the retraction.
   * An emotion arm form keeps the links.
   */
  get fed(): number {
    return this.fedShare
  }

  /**
   * Whether every channel of the current motion had arrived by the previous tick, so the target is the key itself: a
   * segment's last ticks carry its feedforward's lead, and a motion started from them would keep it.
   */
  arrived(now: number): boolean {
    return this.correctAt === Infinity && now - BODY_TICK >= this.segment.start + Math.max(...this.segment.durations) - 1e-9
  }

  /** Takes the arm's pose of the previous tick (`previous`, the body's channels) as its home. */
  takeHome(previous: ArrayLike<number>): void {
    const start = ARM_START[this.side]
    for (let j = 0; j < 26; j++)
      this.home[j] = previous[start + j]
  }

  /** Sets the ready key a speech unit prepares to, recovers to and strokes from, and the key it was solved from. */
  place(ready: ArmPose, key: ArmKey): void {
    this.ready.set(ready)
    this.readyKeyValue = key
  }

  /** Starts a speech unit's preparation from rest to the ready key, over `seconds` or as long as its followers need. */
  prepare(now: number, seconds: number, corrected: boolean): void {
    this.begin(now)
    this.preparation = this.transit(this.ready, now, seconds, corrected)
    this.current = 'preparation'
    this.ends = now + this.preparation
  }

  /**
   * Starts a preparation from rest that goes only `share` of the way to the ready key, over `seconds`, the time the
   * whole preparation takes; the arm waits there in `lean` until it rises. `prepSeconds` is the whole way's.
   */
  lean(now: number, share: number, seconds: number): void {
    this.begin(now)
    for (let j = 0; j < 26; j++)
      this.leanTo[j] = this.home[j] + share * (this.ready[j] - this.home[j])
    this.ends = now + this.move(this.leanTo, now, seconds)
    this.preparation = seconds
    this.current = 'preparation'
    this.leans = true
  }

  /**
   * Takes a leaning arm the rest of the way to its ready key at its whole preparation's pace, in the share of that
   * preparation's time the lean (`share`) left. Its `prepSeconds` stay the whole way's, which its retraction scales.
   */
  rise(now: number, share: number, corrected: boolean): void {
    this.leans = false
    this.ends = now + this.transit(this.ready, now, (1 - share) * this.preparation, corrected)
    this.current = 'preparation'
  }

  /**
   * Takes a hand that goes on into a new phrase from where it is to its ready key: where its new place solved
   * (`placed`), a corrected preparation whenever the followers take it, otherwise a plain recovery to the ready key it
   * kept.
   */
  goOn(now: number, seconds: number, placed: boolean): void {
    this.sunk = false
    this.preparation = this.transit(this.ready, now, seconds, placed)
    this.current = placed ? 'preparation' : 'recovery'
    this.ends = now + this.preparation
  }

  /**
   * Starts a stroke to `key` over `seconds`, or as long as its followers need; at its hit the arm holds on to `drift`
   * over `holdSeconds` (`hit`), and its recovery is corrected by `recoveryCorrected`.
   */
  stroke(key: ArmPose, now: number, seconds: number, holdSeconds: number, recoveryCorrected: boolean): void {
    this.unstroked = false
    this.sunk = false
    // 4a: the hit lands at the stroke's duration. Feedforward removes the followers' lag and the fed joints take no
    // cascade link, so the wrist lands as the profile ends. A stroke the followers cannot take that fast lasts longer
    // (`move`).
    this.ends = now + this.move(key, now, seconds)
    this.current = 'stroke'
    this.holdSeconds = holdSeconds
    this.recoveryCorrected = recoveryCorrected
  }

  /**
   * The hit (4a): once a stroke's planned profile has ended, the post-stroke hold drifts on from there. Returns whether
   * the arm hit on this tick.
   */
  hit(now: number): boolean {
    if (this.current !== 'stroke' || now < this.ends)
      return false
    this.current = 'hold'
    this.ends = now + this.move(this.drift, now, this.holdSeconds)
    return true
  }

  /** Starts a held arm's recovery to its ready key, over `seconds`, corrected as its stroke drew. */
  recover(now: number, seconds: number): void {
    this.current = 'recovery'
    this.ends = now + this.transit(this.ready, now, seconds, this.recoveryCorrected)
  }

  /**
   * A preparation or recovery whose time is up arrives at its ready key, or at its lean. A ready hand sinks toward its
   * hang over `sinkSeconds`, its hand within `handSeconds`, once every channel has arrived: the long sink would carry a
   * forearm, wrist or finger turn still on its way on for a second. Its phase end stays at the arrival.
   */
  arrive(now: number, sinkSeconds: number, handSeconds: number): void {
    if ((this.current === 'recovery' || this.current === 'preparation') && now >= this.ends)
      this.current = this.leans ? 'lean' : 'ready'
    if (this.current === 'ready' && !this.sunk && this.arrived(now)) {
      this.move(this.home, now, sinkSeconds)
      this.handWithin(handSeconds)
      this.sunk = true
    }
  }

  /**
   * Returns a speech unit's arm to where it was before the unit, 1.3 x its preparation. Only the paths through the
   * ready key were cleared: an arm in a stroke or hold first goes back to the ready key along its stroke, over
   * `recoverySeconds`, an arm in its recovery finishes it, and either goes home from there once it is back
   * (`backAtReady`, then `retract` again). A sinking hand that has waited out its wait (`waitedOut`) goes on home in the
   * time its sink, the current segment, had left. Each leg draws `correct` once it starts a transition, so a speech
   * unit's way home may carry a corrective submovement (`transit`).
   *
   * The arm comes to rest at home before its weight ramps out (`homing`, `GestureArms.finish`). The ramp hands the arm
   * to the hang, whose target the corrector holds out of the body on rigs whose arms rest against it; ramping while the
   * arm still travelled carried it into that margin moving, and the corrector stopped it in one tick (a velocity step).
   */
  retract(now: number, recoverySeconds: number, waitedOut: boolean, correct: () => boolean): void {
    this.leans = false
    if (this.current === 'stroke' || this.current === 'hold' || this.current === 'recovery') {
      // A recovery is already the way back to the ready key: it goes on. Restarted as a new segment of full recovery
      // time, the plan's velocity carried the arm past the key, off the path the key was cleared on.
      if (this.current !== 'recovery')
        this.ends = now + this.transit(this.ready, now, recoverySeconds, correct())
      this.current = 'retraction'
      this.leg = 'via-ready'
      this.dropAt = Infinity
      this.exit = ARM_TIMING.exit
      return
    }
    const falling = this.sinking && waitedOut
    const seconds = Math.max(ARM_TIMING.exit + BODY_TICK, falling ? this.segment.start + this.segment.durations[2] - now : ARM_TIMING.retractionScale * this.preparation)
    this.homeward(now, this.transit(this.home, now, seconds, correct()))
  }

  /** Whether a retraction's way back to the ready key has ended: the arm goes on home from there (`retract`). */
  backAtReady(now: number): boolean {
    return this.current === 'retraction' && this.leg === 'via-ready' && now >= this.ends
  }

  /** A clip claims the arm: its part ends at once, the weight gone within `ARM_TIMING.cancel`. */
  cancel(now: number): void {
    this.exit = ARM_TIMING.cancel
    this.requested = 0
    this.dropAt = now
    this.ends = now + ARM_TIMING.cancel
    this.current = 'retraction'
    this.leg = 'claimed'
    this.leans = false
    this.correctAt = Infinity
  }

  /**
   * Starts a held form's reach from rest to `key` over `seconds`, through `via` when one is given (`through`); the arm
   * holds the form from here.
   */
  reachForm(key: ArmPose, via: ArmPose | null, now: number, seconds: number): void {
    this.begin(now)
    this.preparation = via ? this.through(via, key, now, seconds, false) : this.move(key, now, seconds)
    this.current = 'form'
    this.ends = Infinity
  }

  /**
   * Moves a held form's arm on to the next form's `key` over `seconds`, from wherever its plan is (`release`). The new
   * form starts unsettled, so a settle of its own waits for the arm to arrive at its key.
   */
  followOn(key: ArmPose, now: number, seconds: number): void {
    this.settledForm = false
    this.release(key, now, seconds)
  }

  /** Holds the form's own `key`: the arm goes back to it from a settled key, or keeps aiming it. */
  holdKey(key: ArmPose): void {
    this.settledForm = false
    this.aim(key)
  }

  /** Goes on to a settled `key` in a new segment, so no step starts, and from then on keeps aiming the settled key it is given. */
  settleTo(key: ArmPose, now: number): void {
    if (this.settledForm)
      this.aim(key)
    else
      this.move(key, now, 0)
    this.settledForm = true
  }

  /**
   * Brings a held form's arm home, over `seconds` or 1.3 x its reach, from wherever its plan is (`release`), so a form
   * let go while it still reaches goes on without a step; through `via` when one is given, so the hair tuck goes back
   * the way it came. Its way draws no correction, and the arm comes to rest at home before its weight ramps out
   * (`homing`).
   */
  retractForm(now: number, via: ArmPose | null, seconds: number | null = null): void {
    seconds = Math.max(ARM_TIMING.exit + BODY_TICK, seconds ?? ARM_TIMING.retractionScale * this.preparation)
    this.homeward(now, via ? this.through(via, this.home, now, seconds, true) : this.release(this.home, now, seconds))
  }

  /** Moves the way home's end to `home`, home cleared against the body as it is posed now; only while `homing`. */
  homeTo(home: ArmPose): void {
    this.aim(home)
  }

  /** A retraction's weight drops at its drop time, and the arm rests at the retraction's end. */
  endRetraction(now: number): void {
    if (this.current === 'retraction' && now >= this.dropAt)
      this.requested = 0
    if (this.current === 'retraction' && now >= this.ends) {
      this.current = 'rest'
      this.exit = ARM_TIMING.exit
    }
  }

  /** The tick's motion: the fed share for the phase, the plan and its feedforward while the arm performs, and the write. */
  advance(now: number): void {
    const prepared = this.current === 'stroke' || this.current === 'hold' || this.current === 'recovery' || this.current === 'ready'
    if (!prepared)
      this.preparedAt = Infinity
    else if (this.preparedAt === Infinity)
      this.preparedAt = now
    this.fedShare = prepared ? minJerk(Math.min(1, (now - this.preparedAt) / FED_RAMP)) : 0
    if (this.active || this.requested > 0)
      this.follow(now)
    this.write()
  }

  reset(): void {
    this.current = 'rest'
    this.requested = 0
    this.exit = ARM_TIMING.exit
    this.dropAt = this.ends = Infinity
    this.preparedAt = Infinity
    this.fedShare = 0
    this.leg = 'home'
    this.sunk = false
    this.settledForm = false
    this.correctAt = Infinity
    this.recoveryCorrected = false
    this.warm = false
    this.readyKeyValue = null
    this.unstroked = false
    this.leans = false
  }

  /** Starts the performance from home: the target there, the weight requested, the motion not yet warm. */
  private begin(now: number): void {
    this.pose.set(this.home)
    this.plannedNow.set(this.home)
    this.plannedPrevious.set(this.home)
    this.warm = false
    this.sunk = false
    this.settledForm = false
    this.segment.start = now
    this.requested = 1
    this.exit = ARM_TIMING.exit
    this.dropAt = Infinity
    this.unstroked = true
    this.leans = false
    // A hand joining at a phrase change may have written its last tick already; its target starts from home this tick.
    this.write()
  }

  /** The way home's last stretch, started by a motion of `duration` seconds: the weight drops as it ends. */
  private homeward(now: number, duration: number): void {
    this.leans = false
    this.leg = 'home'
    this.exit = ARM_TIMING.exit
    this.current = 'retraction'
    this.ends = now + duration
    this.dropAt = this.ends
  }

  /**
   * Starts a motion to `to` from the current target, continuing the plan's velocity (quintic decay of `v0`), and
   * returns its duration: `duration`, or longer when the followers could not take its fed-forward channels in that
   * time. The target stays continuous: the inverse term is zero at both ends of every segment.
   */
  private move(to: ArmPose, now: number, duration: number): number {
    const tension = this.tension()
    const s = this.segment
    for (let j = 0; j < 26; j++)
      s.velocity[j] = this.warm ? (this.plannedNow[j] - this.plannedPrevious[j]) / BODY_TICK : 0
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
  private release(to: ArmPose, now: number, duration: number): number {
    const tension = this.tension()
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
  private handWithin(seconds: number): void {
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
  private transit(to: ArmPose, now: number, duration: number, corrected: boolean): number {
    const tension = this.tension()
    if (corrected) {
      const total = Math.max(BODY_TICK, duration, this.fedForwardFloor(to, tension))
      const reach = CORRECTION.landing * minJerk(CORRECTION.onset / CORRECTION.primary)
      for (let j = 0; j < 26; j++) {
        this.primaryTo[j] = this.pose[j] + CORRECTION.landing * (to[j] - this.pose[j])
        this.onsetPose[j] = this.pose[j] + reach * (to[j] - this.pose[j])
      }
      if (this.fedForwardFloor(this.primaryTo, tension) <= CORRECTION.primary * total
        && this.fedForwardFloor(to, tension, this.onsetPose) <= (1 - CORRECTION.onset) * total) {
        this.move(this.primaryTo, now, CORRECTION.primary * total)
        this.correctTo.set(to)
        this.correctAt = now + CORRECTION.onset * total
        this.correctEnd = now + total
        return total
      }
    }
    return this.move(to, now, duration)
  }

  /**
   * Starts a reach to `to` through `via` (`THROUGH`) in `duration` seconds and returns its duration; `move` when either
   * segment would ask a follower for more than its input slope in its share of that time. `release` starts the first
   * segment from where the plan is, with its velocity and acceleration, as a let-go arm form's way home does.
   */
  private through(via: ArmPose, to: ArmPose, now: number, duration: number, release: boolean): number {
    const tension = this.tension()
    const total = Math.max(BODY_TICK, duration)
    const reach = minJerk(THROUGH.onset / THROUGH.primary)
    for (let j = 0; j < 26; j++)
      this.onsetPose[j] = this.pose[j] + reach * (via[j] - this.pose[j])
    if (this.fedForwardFloor(via, tension) > THROUGH.primary * total || this.fedForwardFloor(to, tension, this.onsetPose) > (1 - THROUGH.onset) * total)
      return release ? this.release(to, now, duration) : this.move(to, now, duration)
    if (release)
      this.release(via, now, THROUGH.primary * total)
    else
      this.move(via, now, THROUGH.primary * total)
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
  private aim(to: ArmPose): void {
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

  /** Advances the plan to `now` and its fed-forward target (`pose`). */
  private follow(now: number): void {
    const tension = this.tension()
    // A reach through a via goes on from the plan's velocity and acceleration with its followers' target unbroken
    // (`release`); a corrective submovement, as measured, continues the velocity alone.
    if (now >= this.correctAt && this.toVia)
      this.release(this.correctTo, now, this.correctEnd - now)
    else if (now >= this.correctAt)
      this.move(this.correctTo, now, this.correctEnd - now)
    this.plannedPrevious.set(this.plannedNow)
    const s = this.segment
    for (let j = 0; j < 26; j++) {
      const y = this.profile(j, now)
      this.plannedNow[j] = y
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
  private profile(j: number, time: number): number {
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

  private write(): void {
    const start = ARM_START[this.side]
    for (let j = 0; j < 26; j++)
      this.channels[start + j] = this.pose[j]
  }
}

/**
 * The form an arm holds or brings home: the form, its key, its settled key (`BodyReach.settledKey`), null where it has
 * none and undefined until asked, and the way home's time the request gave (`armForm.home`), null for 1.3 x the reach.
 */
interface FormHold {
  form: BodyArmForm | null
  readonly key: ArmPose
  settledKey: ArmPose | null | undefined
  home: number | null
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
 * the arm home. A speech unit moves the tracks it holds through their phases itself and lowers them with its own
 * retraction; the way home's clearance against the body, the weight's exit and each tick's motion are this module's
 * for both (`finish`).
 */
export class GestureArms {
  readonly tracks: Readonly<Record<BodySide, ArmTrack>> = { left: new ArmTrack('left', () => this.tension), right: new ArmTrack('right', () => this.tension) }
  /** The gesture layers' fork of the rig's reach, taken on their first tick: both performances solve their keys on it. */
  keys: BodyReach | null = null
  /** The form the arms hold, and its hand or both. */
  private held: { side: BodyGestureHand, form: BodyArmForm } | null = null
  private readonly forms: Readonly<Record<BodySide, FormHold>> = {
    left: { form: null, key: pose(), settledKey: undefined, home: null },
    right: { form: null, key: pose(), settledKey: undefined, home: null },
  }

  /** The arm followers' tension this tick (`PerformanceContext.tension`), which every segment's feedforward inverts. */
  private tension = 0
  /** Where the hair tuck's reach passes between the rest arm and its key (`BodyReach.tuckVia`). */
  private readonly via = pose()
  private readonly scratch = pose()

  reset(): void {
    this.keys = null
    this.held = null
    for (const side of SIDES) {
      this.tracks[side].reset()
      this.forms[side].form = null
      this.forms[side].home = null
    }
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
    track.cancel(now)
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
   * home, and never starts on its own. A request's `seconds` and `home` time the reach and the way home; without them
   * the reach takes the gesture tempo's time for its travel and the way home 1.3 times that.
   */
  holdForm(context: PerformanceContext, now: number): void {
    const request = context.plan.armForm
    const held = this.held
    const sidesOf = (hand: BodyGestureHand): readonly BodySide[] => hand === 'both' ? SIDES : [hand]
    if (held && request && held.side === 'both' && request.side !== 'both' && request.form === held.form) {
      const other = request.side === 'left' ? 'right' : 'left'
      if (this.tracks[other].phase === 'form')
        this.retractForm(other, now)
      this.held = { side: request.side, form: request.form }
    }
    else if (held && request && held.side !== 'both' && request.side === held.side && ARM_FORMS[request.form].after === held.form && this.followOn(held.side, request.form, context, now)) {
      this.held = { side: request.side, form: request.form }
    }
    else if (held && (!request || request.side !== held.side || request.form !== held.form)) {
      for (const side of sidesOf(held.side)) {
        if (this.tracks[side].phase === 'form')
          this.retractForm(side, now)
      }
      this.held = null
    }
    // The way home is the one the request names when it ends, so a held request may change it.
    else if (held && request) {
      for (const side of sidesOf(held.side))
        this.forms[side].home = request.home ?? null
    }
    if (!request || this.held || !this.keys || ARM_FORMS[request.form].after)
      return
    const sides = sidesOf(request.side)
    if (!sides.every(side => this.free(side, context)))
      return
    for (const side of sides) {
      const track = this.tracks[side]
      const { key } = this.forms[side]
      track.takeHome(context.previous.channels)
      key.set(track.home)
      writeArmFormHand(request.form, side, key)
      if (!this.keys.armForm(side, request.form, key))
        return
    }
    const travel = Math.max(...sides.map(side => this.travel(side, this.tracks[side].home, this.forms[side].key)))
    for (const side of sides) {
      const hold = this.forms[side]
      hold.form = request.form
      hold.settledKey = undefined
      hold.home = request.home ?? null
      const seconds = request.seconds ?? (ARM_FORMS[request.form].pace ?? 1) * (0.25 + 0.35 * travel) / gestureTempo(context.input.energy.level)
      // The hair tuck's hand comes up in front of the chest on its way to the temple (`BodyReach.tuckVia`).
      this.tracks[side].reachForm(hold.key, this.tuckVia(side, request.form) ? this.via : null, now, seconds)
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
   *
   * An arm that holds a form, or brings it home, carries the motion an act plays on that form (`plan.armOffsets`) on
   * top of its target. The form is forgotten once the arm rests.
   */
  finish(track: ArmTrack, context: PerformanceContext, now: number): void {
    track.endRetraction(now)
    const hold = this.forms[track.side]
    if (!track.active)
      hold.form = null
    if (track.homing && this.keys) {
      this.scratch.set(track.home)
      this.keys.clearOfBody(track.side, this.scratch, context.previous.channels)
      track.homeTo(this.scratch)
    }
    const settle = context.plan.armForm?.settle
    if (track.phase === 'form' && this.keys) {
      const { key } = this.forms[track.side]
      const settled = settle ? this.settledKey(track.side) : null
      if (!settle || !settled) {
        track.holdKey(key)
      }
      else {
        for (let j = 0; j < 26; j++)
          this.scratch[j] = key[j] + settle * (settled[j] - key[j])
        if ((track.settled || track.arrived(now)) && this.keys.keepsHeadroom(track.side, key, this.scratch))
          track.settleTo(this.scratch, now)
      }
    }
    track.advance(now)
    const offsets = context.plan.armOffsets
    if (offsets && hold.form === offsets.form) {
      const start = ARM_START[track.side]
      for (let j = 2; j < 26; j++)
        track.channels[start + j] += offsets.channels[start + j]
    }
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
    if (track.phase !== 'form' || !this.keys)
      return false
    const hold = this.forms[side]
    const key = hold.key.slice()
    writeArmFormHand(form, side, key)
    if (!this.keys.armForm(side, form, key))
      return false
    const travel = this.travel(side, hold.key, key)
    hold.key.set(key)
    hold.settledKey = undefined
    track.followOn(hold.key, now, (0.25 + 0.35 * travel) / gestureTempo(context.input.energy.level))
    hold.form = form
    return true
  }

  /**
   * Brings a held form's arm home (`ArmTrack.retractForm`): the hair tuck's way home goes back the way it came, and a
   * form with a way off its key (`off`) leaves through it.
   */
  private retractForm(side: BodySide, now: number): void {
    const { form, key, home } = this.forms[side]
    const off = form ? ARM_FORMS[form].off : undefined
    if (off) {
      this.via.set(key)
      this.via[5] += off.elbow
    }
    this.tracks[side].retractForm(now, off || (form && this.tuckVia(side, form)) ? this.via : null, home)
  }

  /** The settled key of the form `side` holds, solved from its own held key once per hold (`BodyReach.settledKey`). */
  private settledKey(side: BodySide): ArmPose | null {
    const hold = this.forms[side]
    if (hold.settledKey === undefined) {
      const settled = pose()
      hold.settledKey = this.keys && hold.form && this.keys.settledKey(side, hold.form, hold.key, settled) ? settled : null
    }
    return hold.settledKey
  }

  /** Writes the hair tuck's via between `side`'s home and its form key when `form` is a tuck and its way through clears. */
  private tuckVia(side: BodySide, form: BodyArmForm): boolean {
    return ARM_FORMS[form].seed === 'tragion' && this.keys !== null && this.keys.tuckVia(side, this.tracks[side].home, this.forms[side].key, this.via)
  }
}
