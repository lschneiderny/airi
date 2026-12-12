import type { SecondOrderState } from '../dynamics'
import type { ArmKey } from './arm-key'
import type { BodySide } from './channels'
import type { BodyGestureHand, BodyGesturePhase, BodyGestureReport, BodyPerformanceInput, BodyRigTraits } from './contracts'
import type { ArmTrack } from './gesture-arms'
import type { ReadyOffset, SpeechGestureForm } from './gesture-forms'
import type { GesturePhrase } from './phrases'
import type { ArmPose } from './reach'
import type { LayerOutput, PerformanceContext, PerformanceLayer } from './stack'

import { advanceSecondOrder, minJerk, secondOrderCoefficients } from '../dynamics'
import { deriveSeed } from '../noise'
import { createRandomStream } from '../random'
import { ARM_START, BODY_CHANNELS, BODY_TICK, CHANNEL_GROUPS, DEG, freeShare, SIDES } from './channels'
import { ARM_TIMING, CORRECTION, GestureArms } from './gesture-arms'
import { addOffsets, BEAT_PATHS, GESTURE_FORMS, gestureGain, gestureTempo, NO_OFFSET, writeFormHand, writeHandShare } from './gesture-forms'
import { writeHandShape } from './hand-shapes'
import { drawPhrase, GESTURE_PLACES, gestureDrive, nextHands, retractShare } from './phrases'
import { TALK_HEAD_AXES, TalkHead } from './talk-head'
import { TALK_TRUNK_SPLIT, TalkTrunk } from './talk-trunk'

type Mutable<T> = { -readonly [K in keyof T]: T[K] }

/** Architecture 4a and plan 3.1 timing, in seconds unless named otherwise. */
const TIMING = {
  /** Minimum gap between two stroke starts (4a minor-beat gap). */
  strokeGap: 0.45,
  unitStrokes: 6,
  unitSeconds: 9,
  /**
   * `voice.slow` under 0.05 this long ends a thought, and the hands lower. From drive `holdDrive` up the speaker holds
   * them through `quiet + quietHold x drive` of it instead, and hands at rest in a phrase that has stroked go on to the
   * next phrase's place in the pause.
   */
  quiet: 0.4,
  holdDrive: 0.6,
  quietHold: 0.6,
  afterSpeech: 0.3,
  /** Refractory after a unit that speaking ended: base + span x (1 - drive). */
  refractoryBase: 2.5,
  refractorySpan: 3,
  /** Refractory after a unit lowered while speech goes on (a pause, a cap, a phrase's end): a livelier speaker comes back sooner. */
  pauseBase: 0.4,
  pauseSpan: 1.2,
  /** The same non-beat form does not repeat within this window. */
  formRepeat: 8,
  /** A chop follows two accepted emphases inside this window. */
  chopWindow: 3,
  /** Return from the post-stroke hold to the ready key, before tempo. */
  recovery: 0.3,
  enter: 0.25,
  /** Non-dominant hand of a two-hand stroke (4a). */
  lagRange: [0.04, 0.07],
} as const

/**
 * The default emphasis form's shares (plan 3.1, lead's ruling that energy scales size and selects among forms): palm-up
 * 0.25 as before; press, 4a's "large emphasis", 0.10 + 0.25 E with E the utterance's energy as Natural reports it
 * (0.21 at 0.45, 0.31 at 0.85); beat the rest. The onset's voice level no longer selects a form: Natural's onsets fire
 * at 0.31 to 0.46, so the old press condition (level 0.7) never held.
 */
const FORM_SHARE = { palmUp: 0.25, press: 0.1, pressEnergy: 0.25 } as const

/** Plan 3.1 stroke admission: the gate's S2 voice-peak rule (`Q/gate/definition.ts`), read at the onset tick. */
const VOICE = { peak: 0.3, prominence: 0.15, quiet: 0.05 } as const

/**
 * Amplitudes (unit A `amplitude-sources.md`). Minor beats are plan D3's 0.6; the post-stroke drift is 4a's 1.5 % A,
 * unscaled; the torso terms are plan 3.1's 1.2 and 0.8 degrees x gain, scaled 2.6 so a stroke's trunk turn clears the
 * goal-2 speak runs' largest same-run placebo p95 (2.37 degrees) by 1.25 at the lowest speak energy. A two-hand
 * stroke's second hand takes its form's shape `nonDominantHand` of the way back toward the relaxed hand, so the two
 * hands do not mirror each other exactly: the non-dominant hand is the less articulated one.
 */
const AMPLITUDE = {
  minor: 0.6,
  walking: 0.6,
  nonDominant: 0.85,
  nonDominantSwivel: 6 * DEG,
  nonDominantHand: 0.3,
  drift: 0.015,
  torsoYaw: 1.2 * 2.6 * DEG,
  torsoPitch: 0.8 * 2.6 * DEG,
  torsoMidShare: 0.5,
  torsoMidLag: 0.07,
  torsoDecay: 0.5,
  /**
   * The gesturing shoulder rises into each stroke with the torso pulse, 1.5 degrees x gain; a stroke that drives down
   * (press, chop: 0.1 A or more) presses it down by half that instead.
   */
  shoulderLift: 1.5 * DEG,
  shoulderPress: -0.75 * DEG,
} as const

/**
 * A calm speaker gestures seldom: below drive 0.4 a unit opens only on an emphasis or a loud onset, and a stroke needs
 * a voice level up to `floor` above the S2 peak rule (at drive 0) unless it carries an emphasis: 0.55 at drive 0.2, so
 * Natural's ordinary onsets (0.31 to 0.46) pass by.
 */
const CALM = { drive: 0.4, floor: 0.5 } as const

/**
 * A hand rises only to say something. A unit opens on an utterance's speaking edge or on an onset that strokes; an
 * onset that finds the lead hand still rising strokes as soon as the preparation lets it, when that is within `defer`
 * seconds of the onset, so the rise leads into its stroke; and the unit lowers its hands only after that stroke.
 * Before, an onset that opened a unit passed while the hands rose, and a pause or the end of speech lowered them again
 * with no stroke at all.
 *
 * A hand that would rise before its stress is known only leans (`LEAN`) and rises on the next stroking onset, which it
 * strokes: the hands of a unit opened by a weak onset, and a hand that a new phrase brings in from rest, the other hand
 * taking over the thought or both joining. Until that onset the hand that has the thought keeps it, so a phrase that
 * ended on the thought's last stress no longer raises the other hand to its ready key to wait there unstroked, and
 * speech that restarts on a weak onset prepares the hands in time without raising them for nothing.
 *
 * A raised hand with nothing more to stress lets go: once every hand of a unit has waited at its ready key for
 * `settle` seconds of speech with no stroke leaving, the unit lowers them while speech goes on, and the next stroking
 * onset raises them again; one hand of two that waits so while the other strokes alone lets go by itself. Before, a
 * hand that had taken the last stroke of a thought waited there, elbow bent, until speaking ended (2.6 s on the speak
 * scenario's second utterance), and then 1 s + 0.4 s x drive, up to 1.45 s still to the eye. The wait outlasts the
 * speak scenario's widest peak gap (1.5 s) less a beat, its shortest hold and its recovery (0.46 s at drive 0.85), so
 * the hands stay up between close strokes; at 1 s a lively hand let go just before such a stroke.
 */
const RISE = { defer: 0.6, settle: 1.1 } as const

/**
 * A hand at its ready key does not hold still there. From the moment it arrives it sinks toward its hang by minimum
 * jerk over `seconds`, its fingers relaxing to the hang's hand over the wait (`RISE.settle`). A hand with nothing more
 * to stress lets go about two fifths of the way down and goes on home in the time the sink had left, carrying its
 * speed, so a thought's last accent runs into one fall; that way home is a retraction like any other, corrected as
 * often. A pause or the end of speech lowers a hand that has not waited out its wait at a retraction's pace, so the
 * next unit is not kept waiting. A stroke still leaves from wherever the sinking hand is (`strokeTrack`).
 *
 * Before, the hand stood at its ready key, elbow bent, for up to 1.1 s after the last stroke and then dropped in a
 * retraction's time: it read as waiting to speak again, most plainly in profile. A sink over 4 s was an eighth of the
 * way down at the let-go and still read as a wait; fingers that relaxed over the whole sink barely moved.
 */
const SINK = { seconds: 2.4 } as const

/**
 * A leaning hand moves `share` of the way from its rest to its ready key, over the time its whole preparation takes:
 * the elbow bends and the hand comes a little forward, a shift of the arm's hang rather than a raised forearm. It waits
 * there as a ready hand waits (`RISE.settle`), and its rise from there takes the rest of the way.
 */
const LEAN = { share: 0.3 } as const

/**
 * A phrase's theme stroke sets its hand: the ready key turns `share` of the way to the theme's forearm and wrist and
 * the hand takes `hand` of the theme's shape, so the beats that follow keep the palm the theme showed. A set phrase's
 * beat keeps that turn and flexes the wrist `beatFlex` further, and lands with the theme's full hand.
 */
const SET = { share: 0.6, hand: 0.5, beatFlex: 10 * DEG } as const

/**
 * Each recovery returns to a ready key moved within the phrase's place: the elbow floats up or down by half to all of
 * `up` A (alternating on each arm), and the hand by as much of `forward` A back when it rises and forward when it
 * falls, so a lowered hand stays out in front of the body; it moves out by up to `out` A and the elbow swings by up to
 * `swivel`. Successive beats leave from different heights and depths instead of one parked pose.
 */
const FLOAT = { out: 0.04, up: 0.05, forward: 0.04, swivel: 10 * DEG } as const

/**
 * The hand at a ready key outside a set phrase: `share` of the way from the rest hand to the open one. The rest hand's
 * cascade, curled most at the middle joints, reads as a claw held palm down in front of the body; this shallower curl
 * hovers, and a beat's hand settles into it through the fingertips (`handOrder`).
 */
const READY_HAND = { shape: 'open', share: 0.5 } as const

/** During the post-stroke hold the hand eases this share of the way back toward the ready hand before the recovery opens it fully. */
const HOLD_SOFTEN = 0.35

/**
 * The body's part in a phrase, held from its preparation to its retraction and eased by minimum jerk: the trunk turns
 * toward a one-handed phrase's hand (degrees x gain, upper and mid), leans forward with drive above 0.3, the head and
 * neck tilt toward the hand, the gesturing shoulder rises by the place's lift (degrees x gain) and the free shoulder
 * settles. A two-hand phrase squares the trunk.
 */
const BODY = {
  upperYaw: 2 * DEG,
  midYaw: 1 * DEG,
  lean: 2.4 * DEG,
  leanFrom: 0.3,
  midLeanShare: 0.5,
  headRoll: 2 * DEG,
  neckRoll: 0.8 * DEG,
  freeShoulder: -1.5 * DEG,
  placeLift: { centre: 1 * DEG, low: 0.3 * DEG, side: 2.2 * DEG, high: 2.8 * DEG, inner: 1.5 * DEG },
} as const

/**
 * How the talking head follows what scales it, her drive's gain and the share of it that fits the eyes' room:
 * critically damped, with a lag of the layers' enter time. Her energy steps when an utterance ends, and a look can
 * take the eyes to their limit in two frames; followed, neither puts a step in the head's speed.
 */
const TALK_HEAD_FOLLOW = secondOrderCoefficients({ f: 1 / (Math.PI * TIMING.enter), zeta: 1, r: 0 }, BODY_TICK)

/**
 * Between thoughts the weight moves to the other foot: as a unit lowers its hands while standing, with probability
 * `share`, the gesture body layer asks for support `magnitude` + `driveMagnitude` x drive on the other side for
 * `seconds`, unless an emotion or act holds the support.
 */
const SHIFT = { share: 0.6, magnitude: 0.5, driveMagnitude: 0.4, seconds: 1.5 } as const

/**
 * The speech head beat (probe option (b), E/g3/speech-head-probe.md): a pitch-down nod of neck and head together, 3
 * degrees peak to peak for a major stroke (Graf, Cosatto, Strom and Huang 2002, Visual prosody, figure 4a: about 3 to 5
 * degrees per accent nod; the low end), split as the posture and the cue nod split the head, the neck 30 ms first. It
 * rises by minimum jerk over the stroke to its apex on the stroke's landing and returns over 0.25 s, so the whole nod
 * spans two to four phones. A gaze that is not free takes 0.6, as every head accent does (`posture.ts`).
 */
const HEAD_BEAT = { degrees: 3 * DEG, neckShare: 0.35, neckLead: 0.03, back: 0.25, heldGaze: 0.6 } as const

const NECK_PITCH = 16
const HEAD_PITCH = 19
/** The first channel (the yaw) of the hips and of the lower, mid and upper trunk, which the talking trunk adds to. */
const HIPS_YAW = 3
const TRUNK_YAWS = [6, 9, 12] as const

/** One stroke's trunk and head participation: the torso pulse peaks at 4a's stroke time, the head beat at the landing. */
interface StrokeAccent {
  readonly start: number
  readonly hit: number
  readonly yaw: number
  readonly pitch: number
  /** The end of the stroke's fed-forward profile, where the wrist lands. */
  readonly landing: number
  /** Neck and head pitch together, radians. */
  readonly nod: number
  /** The gesturing shoulder's elevation, radians, on the torso pulse's course. */
  readonly lift: number
}

/**
 * The stroke being watched on the arm's actual output: its wrist speed peak and last sample, so the report marks the
 * apex the motion shows (plan 2.1: timing comes from kinematics). `after` is 0.75 of the stroke's planned time: a
 * minimum-jerk stroke's speed first falls to half its peak at 0.77, so its landing cannot come earlier, while a stroke
 * that starts with the arm still moving (a recovery's second submovement under way) dips before it.
 */
interface StrokeWatch {
  readonly form: SpeechGestureForm
  readonly hand: BodyGestureHand
  peak: number
  speed: number
  wrist: readonly [number, number, number] | null
  readonly until: number
  readonly after: number
}

/** A two-hand stroke's second hand, still to come: when it starts, and the lead's form, size, hold and recovery correction. */
interface PendingStroke {
  readonly at: number
  readonly form: SpeechGestureForm
  readonly size: number
  readonly hold: number
  readonly corrected: boolean
}

/** The speech unit's own record of one arm, beside the arm's phases (`ArmTrack`). */
interface SpeechArm {
  /** Seconds of speech the arm has waited at its ready key with no stroke leaving; too long, and it lets go (`RISE`). */
  waited: number
  /** The direction of the next elbow float, up (1) or down (-1); it alternates. */
  floatSign: number
  /** The `BEAT_PATHS` entry the arm's last beat took; -1 before its first, which takes the form's own path. */
  beatPath: number
  watch: StrokeWatch | null
  pending: PendingStroke | null
}

/** A started stroke: the form performed, its post-stroke hold, seconds, and whether its recovery is corrected. */
interface Struck {
  readonly form: SpeechGestureForm
  readonly hold: number
  readonly corrected: boolean
}

const pose = (): ArmPose => new Float64Array(26)
const relaxedHand = pose()
writeHandShape('relaxed', relaxedHand)

/** The body channels a phrase holds (`BODY`): mid yaw and pitch, upper yaw and pitch, neck and head roll, both clavicles' elevation. */
const BODY_CHANNEL_INDEX = [9, 10, 12, 13, 17, 20, ARM_START.left, ARM_START.right] as const
const HEAD_ROLLS = new Set([4, 5])

/**
 * The trunk, head and shoulders' hold for the current phrase. Each change eases by minimum jerk from where the pose is,
 * carrying its velocity (the arm segments' h(u)), so a phrase that cuts the last one's ease short goes on smoothly.
 */
class PhrasePose {
  readonly value = new Float64Array(BODY_CHANNEL_INDEX.length)
  private readonly previous = new Float64Array(BODY_CHANNEL_INDEX.length)
  private readonly from = new Float64Array(BODY_CHANNEL_INDEX.length)
  private readonly velocity = new Float64Array(BODY_CHANNEL_INDEX.length)
  private readonly to = new Float64Array(BODY_CHANNEL_INDEX.length)
  private start = 0
  private duration = 1

  aim(to: ArrayLike<number>, now: number, seconds: number): void {
    for (let k = 0; k < this.value.length; k++) {
      this.from[k] = this.value[k]
      this.velocity[k] = (this.value[k] - this.previous[k]) / BODY_TICK
      this.to[k] = to[k]
    }
    this.start = now
    this.duration = Math.max(BODY_TICK, seconds)
  }

  advance(now: number): void {
    const u = Math.max(0, Math.min(1, (now - this.start) / this.duration))
    const decay = this.duration * (u - 6 * u ** 3 + 8 * u ** 4 - 3 * u ** 5)
    for (let k = 0; k < this.value.length; k++) {
      this.previous[k] = this.value[k]
      this.value[k] = this.from[k] + (this.to[k] - this.from[k]) * minJerk(u) + this.velocity[k] * decay
    }
  }

  /** Writes the hold into `additive`; `head` scales the head and neck roll (a clip owning the head takes it). */
  write(additive: Float64Array, head: number): void {
    for (let k = 0; k < this.value.length; k++)
      additive[BODY_CHANNEL_INDEX[k]] = this.value[k] * (HEAD_ROLLS.has(k) ? head : 1)
  }

  reset(): void {
    for (const values of [this.value, this.previous, this.from, this.velocity, this.to])
      values.fill(0)
    this.start = 0
    this.duration = 1
  }
}

/** Torso participation of one stroke: the stroke's own warped rise to its hit, then a minimum-jerk return. */
function pulseShape(pulse: StrokeAccent, now: number): number {
  if (now <= pulse.start)
    return 0
  if (now < pulse.hit)
    return minJerk(((now - pulse.start) / (pulse.hit - pulse.start)) ** 0.8)
  return 1 - minJerk((now - pulse.hit) / AMPLITUDE.torsoDecay)
}

/** The head beat's course: minimum jerk from the stroke's start to its apex, then back over `HEAD_BEAT.back`. */
function beatShape(start: number, apex: number, now: number): number {
  if (now <= start)
    return 0
  if (now < apex)
    return minJerk((now - start) / (apex - start))
  return 1 - minJerk((now - apex) / HEAD_BEAT.back)
}

/**
 * Plans co-speech gesture units (architecture 4a with plan 3.1's changes, D3) on the arms that `GestureArms` gives it,
 * which also hold the arm forms the merged plan requests. Shared by the two per-side layers, and advanced once per
 * performer tick.
 */
class GesturePerformer {
  /** The two arms and which performance holds each; the held arm forms are theirs. */
  readonly arms = new GestureArms()
  /** Each arm's live strokes' torso pulse and head beat (`participate`). */
  private readonly accents: Record<BodySide, StrokeAccent[]> = { left: [], right: [] }
  private readonly speechArms: Record<BodySide, SpeechArm> = {
    left: { waited: 0, floatSign: 1, beatPath: -1, watch: null, pending: null },
    right: { waited: 0, floatSign: 1, beatPath: -1, watch: null, pending: null },
  }

  readonly report: Mutable<BodyGestureReport> = { unitSeq: 0, strokeSeq: 0, form: null, hand: null, phase: 'rest', plannedHit: null }
  /** The body's hold for the current phrase, and the additive output of the gesture body layer. */
  readonly body = new PhrasePose()
  readonly bodyAdditive = new Float64Array(BODY_CHANNELS.length)
  /** The head's own motion while she talks (`TalkHead`), and how far it has eased in, 0 to 1. */
  private readonly talkHead: TalkHead
  private talkHeadShare = 0
  /** How far the talking head has eased to its share under a gaze that is not free, 0 to 1. */
  private talkHeadHeld = 0
  /** The turn and the nod the talking head added on the last tick, radians. */
  private readonly talkHeadTurn = [0, 0]
  /** Her drive's gain as the talking head follows it (`TALK_HEAD_FOLLOW`); null until she talks. */
  private talkHeadDrive: SecondOrderState | null = null
  /** The share of the turn and of the nod that fits the eyes' room, 0 to 1, as the talking head follows it. */
  private readonly talkHeadFits: readonly [SecondOrderState, SecondOrderState] = [{ y: 1, v: 0, x: 1 }, { y: 1, v: 0, x: 1 }]
  /** The chest's and the hips' own motion while she talks standing (`TalkTrunk`), and how far it has eased in, 0 to 1. */
  private readonly talkTrunk: TalkTrunk
  private talkTrunkShare = 0
  /** A weight shift the body layer asks of the posture between thoughts (`SHIFT`). */
  shift: { readonly support: number, readonly until: number } | null = null
  private random
  /** The corrective submovements' own stream (`CORRECTION`), so the gesture stream's choices keep their order. */
  private corrections
  /** The phrases' own stream: places, themes, hands, floats and weight shifts, so the gesture stream keeps its order. */
  private phrases
  private dominant: BodySide = 'right'
  private tick = -1
  /** `leaning`: the unit's hands have only leaned (`LEAN`); a unit that ends so takes no refractory. */
  private unit = { active: false, sides: [] as BodySide[], twoHand: false, drive: 0.5, start: 0, strokes: 0, retracting: false, bySpeech: false, leaning: false }
  /** The current phrase, kept past its unit so the next one differs from it; its strokes; whether its theme has set the hand. */
  private phrase: GesturePhrase | null = null
  private phraseStrokes = 0
  private phraseSet = false
  private readonly bodyTarget = new Float64Array(BODY_CHANNEL_INDEX.length)
  private lastOnset = 0
  private lastEmphasis = 0
  private wasSpeaking = false
  private speechEnded = -Infinity
  private quiet = 0
  private lastStroke = -Infinity
  private refractoryEnd = -Infinity
  /** An onset that strokes once the lead hand's preparation lets it (`RISE`): when it came, its form and whether it was major. */
  private deferred: { readonly at: number, readonly form: SpeechGestureForm, readonly major: boolean } | null = null
  /**
   * The next phrase, drawn at the current one's end, when it brings in a hand from rest: that hand leans, and the
   * phrase begins on the next stroking onset (`RISE`).
   */
  private handover: { readonly phrase: GesturePhrase, readonly joining: readonly BodySide[] } | null = null
  private readonly majors: number[] = []
  private readonly formTimes = new Map<SpeechGestureForm, number>()
  private readonly scratch = pose()
  private readonly strokeTo = pose()

  constructor(private readonly seed: number) {
    this.random = createRandomStream(deriveSeed(seed, 140))
    this.corrections = createRandomStream(deriveSeed(seed, 141))
    this.phrases = createRandomStream(deriveSeed(seed, 142))
    this.talkHead = new TalkHead(seed)
    this.talkTrunk = new TalkTrunk(seed)
    this.reset()
  }

  /** A unit is under way: its strokes carry the head beat, so Natural's emphasis nod leaves the head (one posture). */
  get performing(): boolean {
    return this.unit.active
  }

  reset(): void {
    this.random = createRandomStream(deriveSeed(this.seed, 140))
    this.corrections = createRandomStream(deriveSeed(this.seed, 141))
    this.phrases = createRandomStream(deriveSeed(this.seed, 142))
    this.talkHead.reset()
    this.talkTrunk.reset()
    this.talkHeadShare = this.talkHeadHeld = this.talkTrunkShare = 0
    this.talkHeadTurn[0] = this.talkHeadTurn[1] = 0
    this.talkHeadDrive = null
    for (const fits of this.talkHeadFits) {
      fits.y = fits.x = 1
      fits.v = 0
    }
    this.dominant = this.random() < 0.85 ? 'right' : 'left'
    this.tick = -1
    this.unit = { active: false, sides: [], twoHand: false, drive: 0.5, start: 0, strokes: 0, retracting: false, bySpeech: false, leaning: false }
    this.phrase = null
    this.phraseStrokes = 0
    this.phraseSet = false
    this.body.reset()
    this.bodyAdditive.fill(0)
    this.shift = null
    this.lastOnset = this.lastEmphasis = 0
    this.wasSpeaking = false
    this.speechEnded = -Infinity
    this.quiet = 0
    this.lastStroke = this.refractoryEnd = -Infinity
    this.deferred = null
    this.handover = null
    this.majors.length = 0
    this.formTimes.clear()
    Object.assign(this.report, { unitSeq: 0, strokeSeq: 0, form: null, hand: null, phase: 'rest', plannedHit: null })
    this.arms.reset()
    for (const side of SIDES) {
      this.accents[side].length = 0
      Object.assign(this.speechArms[side], { waited: 0, floatSign: 1, beatPath: -1, watch: null, pending: null })
    }
  }

  update(context: PerformanceContext): void {
    if (context.tick === this.tick)
      return
    this.tick = context.tick
    this.arms.prepare(context)
    const { input } = context
    const now = context.time
    const voice = input.voice
    const onset = voice.onsetSeq !== this.lastOnset
    const major = onset && voice.emphasis !== null && voice.emphasis.seq !== this.lastEmphasis
    this.lastOnset = voice.onsetSeq
    if (voice.emphasis)
      this.lastEmphasis = voice.emphasis.seq
    const speakingEdge = voice.speaking && !this.wasSpeaking
    if (!voice.speaking && this.wasSpeaking)
      this.speechEnded = now
    this.wasSpeaking = voice.speaking
    this.quiet = voice.slow < VOICE.quiet ? this.quiet + BODY_TICK : 0

    for (const side of SIDES) {
      if (this.arms.yieldOwned(side, context, now)) {
        this.speechArms[side].pending = null
        this.yieldUnit(side, context, now)
      }
    }
    this.arms.holdForm(context, now)

    // A pause leaves the wait alone: the quiet rule decides whether hands hold through it.
    for (const side of SIDES) {
      const phase = this.arms.tracks[side].phase
      const arm = this.speechArms[side]
      arm.waited = phase !== 'ready' && phase !== 'lean' ? 0 : arm.waited + (this.quiet === 0 ? BODY_TICK : 0)
    }
    const unit = this.unit
    if (this.deferred && (!unit.active || unit.retracting || now - this.deferred.at > RISE.defer))
      this.deferred = null
    if (unit.active && !unit.retracting) {
      // A phrase is endless exactly while she walks. A walk that starts mid-phrase keeps the phrase going endless, and
      // an arrival ends the walk's phrase at its next hold; either way the body eases to the new gait's phrase hold.
      const walking = input.gait !== null && input.gait.mode !== 'idle'
      if (this.phrase && walking === Number.isFinite(this.phrase.length)) {
        this.phrase = { ...this.phrase, length: walking ? Infinity : this.phraseStrokes }
        // Hands that only lean have not taken the body's hold; it comes as they rise (`riseFor`).
        if (!unit.leaning)
          this.aimBody(context, now, Math.max(ARM_TIMING.exit, ...unit.sides.map(side => this.arms.tracks[side].prepSeconds)))
      }
      const ended = !voice.speaking && now - this.speechEnded >= TIMING.afterSpeech
      const capped = (unit.strokes >= TIMING.unitStrokes && now - this.lastStroke >= 0.6) || now - unit.start >= TIMING.unitSeconds
      const holding = unit.drive >= TIMING.holdDrive
      // A hand rising into a stroke it owes strokes first (`RISE`); only a performer that may not gesture drops it.
      const owed = this.deferred !== null && this.performable(input)
      const waited = unit.sides.filter(side => this.speechArms[side].waited >= RISE.settle)
      if (!owed && (ended || this.quiet >= TIMING.quiet + (holding ? TIMING.quietHold * unit.drive : 0) || capped || waited.length === unit.sides.length || !this.performable(input)))
        this.retract(context, now, ended || !voice.speaking)
      // One hand of two waits while the other strokes alone: it lets go, and the unit goes on with the hand that speaks.
      else if (waited.length)
        this.letGo(context, now, waited)
      // Walking keeps its one endless beat phrase.
      else if (holding && this.quiet >= TIMING.quiet && this.phrase && Number.isFinite(this.phrase.length) && this.phraseStrokes > 0 && !this.handover && unit.sides.every(side => this.arms.tracks[side].phase === 'ready'))
        this.nextPhrase(context, now)
    }
    // A unit opened on this tick's onset owes that onset its stroke (`startUnit`).
    if (!unit.active && (speakingEdge || (voice.speaking && onset)) && now >= this.refractoryEnd && this.performable(input))
      this.startUnit(context, now, onset, major, speakingEdge)
    else if (unit.active && !unit.retracting && onset)
      this.stroke(context, now, major)
    else if (this.deferred && unit.active && !unit.retracting)
      this.strokeDeferred(context, now)

    for (const side of SIDES)
      this.step(this.arms.tracks[side], context, now)
    if (unit.active && unit.sides.every(side => !this.arms.tracks[side].active || this.arms.tracks[side].phase === 'form')) {
      unit.active = false
      // Hands that only leaned have not gestured: the next stroking onset may raise them at once.
      if (unit.leaning)
        this.refractoryEnd = now
      else
        this.refractoryEnd = now + (unit.bySpeech ? TIMING.refractoryBase + TIMING.refractorySpan * (1 - unit.drive) : TIMING.pauseBase + TIMING.pauseSpan * (1 - unit.drive))
    }
    this.body.advance(now)
    this.body.write(this.bodyAdditive, freeShare(input.owned.head))
    this.moveHead(context)
    if (this.shift && now >= this.shift.until)
      this.shift = null
    this.report.phase = this.phase()
  }

  /**
   * Adds the talking head's motion to the body layer's neck and head while she speaks and may gesture, scaled by her
   * drive as a stroke's size is and by a clip's share of the head, and the talking trunk's to the hips and the trunk
   * while she does so standing. Silent, it writes nothing, so the layer's output stays bit-identical to having no such
   * motion.
   */
  private moveHead(context: PerformanceContext): void {
    const { input, plan, traits } = context
    // A head an act holds, a nod or a shake the cue layer plays and a look a layer aims are theirs: it eases out.
    const talking = input.voice.speaking && this.performable(input) && !plan.holdHead && !plan.suppressHeadCue && plan.gaze === null
    this.talkHeadShare = Math.max(0, Math.min(1, this.talkHeadShare + (talking ? BODY_TICK / TIMING.enter : -BODY_TICK / ARM_TIMING.exit)))
    // The trunk gives way where the head does, and to a walk and a seat, whose hips are the gait's and the seat's.
    const standing = input.directive.stance === 'stand' && (input.gait === null || input.gait.mode === 'idle')
    this.talkTrunkShare = Math.max(0, Math.min(this.talkHeadShare, this.talkTrunkShare + (talking && standing ? BODY_TICK / TIMING.enter : -BODY_TICK / ARM_TIMING.exit)))
    // Under a gaze that is not free it eases to the head beat's share.
    this.talkHeadHeld = Math.max(0, Math.min(1, this.talkHeadHeld + (input.gaze.kind === 'free' ? -1 : 1) * BODY_TICK / TIMING.enter))
    const additive = this.bodyAdditive
    additive[NECK_PITCH - 1] = additive[NECK_PITCH] = additive[HEAD_PITCH - 1] = additive[HEAD_PITCH] = 0
    // The phrase's hold has written the mid and the upper trunk's yaw and pitch; the rest of the trunk and the hips are this motion's alone.
    additive.fill(0, HIPS_YAW, TRUNK_YAWS[1])
    additive[TRUNK_YAWS[1] + 2] = additive[TRUNK_YAWS[2] + 2] = 0
    // Her drive's gain is followed while she talks and kept as it eases out: her energy steps as an utterance ends.
    const driven = gestureGain(gestureDrive(input.energy.level, input.mood))
    if (talking) {
      this.talkHeadDrive ??= { y: driven, v: 0, x: driven }
      advanceSecondOrder(this.talkHeadDrive, driven, TALK_HEAD_FOLLOW)
    }
    const drive = this.talkHeadDrive?.y ?? driven
    // The room the eyes have left with the motion taken off (the last tick's aim and what the motion added to it),
    // over the largest turn the motion can make, the head's and the trunk's that carries it: the share of the motion
    // that fits, whatever it does next. The hips carry the head where the spine hangs from them.
    const { eyes } = context.previous
    const hipsCarry = traits.spineParent === 'hips'
    const fits = this.talkHeadFits
    for (let axis = 0; axis < 2; axis++) {
      const aim = axis === 0 ? eyes.aimYaw : eyes.aimPitch
      const room = Math.max(0, (axis === 0 ? traits.eyeYawLimit : traits.eyePitchLimit) - Math.abs(aim + this.talkHeadTurn[axis]))
      const trunkReach = this.talkTrunkShare > 0 ? this.talkTrunk.reach[axis] + (hipsCarry ? this.talkTrunk.hipsReach[axis] : 0) : 0
      const reach = drive * (this.talkHead.reach[axis] + trunkReach)
      advanceSecondOrder(fits[axis], traits.eyes && reach > room ? room / reach : 1, TALK_HEAD_FOLLOW)
      this.talkHeadTurn[axis] = 0
    }
    if (this.talkHeadShare === 0) {
      this.talkHeadDrive = null
      return
    }
    this.talkHead.advance(BODY_TICK)
    this.talkTrunk.advance(BODY_TICK, this.talkHead.level)
    const gain = minJerk(this.talkHeadShare) * drive * freeShare(input.owned.head) * (1 - (1 - HEAD_BEAT.heldGaze) * minJerk(this.talkHeadHeld))
    const trunkGain = minJerk(this.talkTrunkShare) * drive
    const [hipsFree, trunkFree] = [freeShare(input.owned[CHANNEL_GROUPS[HIPS_YAW]]), freeShare(input.owned[CHANNEL_GROUPS[TRUNK_YAWS[0]]])]
    for (let axis = 0; axis < 3; axis++) {
      // The turn and the nod are scaled to the room the eyes have left to turn against them.
      const fit = axis < 2 ? Math.max(0, Math.min(1, fits[axis].y)) : 1
      const value = gain * this.talkHead.value[axis] * fit
      // The phrase's hold has written the two rolls; the yaws and pitches are this motion's alone.
      additive[NECK_PITCH - 1 + axis] += HEAD_BEAT.neckShare * value
      additive[HEAD_PITCH - 1 + axis] += (1 - HEAD_BEAT.neckShare) * value
      // The chest carries the head, so its turn and nod take the eyes' room as the head's do, and so do the hips' where
      // the spine hangs from them.
      const carried = trunkGain * trunkFree * this.talkTrunk.chest[axis] * fit
      const hips = trunkGain * hipsFree * this.talkTrunk.hips[axis] * (hipsCarry ? fit : 1)
      TRUNK_YAWS.forEach((yaw, part) => additive[yaw + axis] += TALK_TRUNK_SPLIT[TALK_HEAD_AXES[axis]][part] * carried)
      additive[HIPS_YAW + axis] += hips
      if (axis < 2)
        this.talkHeadTurn[axis] = value + carried + (hipsCarry ? hips : 0)
    }
  }

  /** Not while listening, sleepy, resting or asleep (4a), and only standing or sitting. */
  private performable(input: BodyPerformanceInput): boolean {
    const sleepy = input.held.emotion === 'sleepy' && input.held.level * input.held.strength > 0.5
    return input.energy.mode !== 'listening' && !sleepy && input.directive.rest === 'none' && input.directive.stance !== 'sleep'
  }

  /** The unit's part of a clip taking one of its arms (`GestureArms.yieldOwned`): it goes on with the other, or lowers. */
  private yieldUnit(side: BodySide, context: PerformanceContext, now: number): void {
    // A two-handed unit goes on with the hand it still has: its lead and its phase follow that arm from here.
    const unit = this.unit
    if (unit.active && unit.sides.length > 1 && unit.sides.includes(side)) {
      unit.sides = unit.sides.filter(other => other !== side)
      unit.twoHand = false
      // That hand takes the thought on: its wait at the ready key starts again (`RISE`).
      for (const other of unit.sides)
        this.speechArms[other].waited = 0
    }
    // A clip taking the unit's last hand ends the unit: a hand leaning in to take the thought over goes home, and the
    // body lets its phrase hold go.
    else if (unit.active && !unit.retracting && unit.sides.includes(side)) {
      this.retract(context, now, false)
    }
  }

  private startUnit(context: PerformanceContext, now: number, onset: boolean, major: boolean, edge: boolean): void {
    const { input } = context
    const drive = gestureDrive(input.energy.level, input.mood)
    // A calm speaker lets most of an utterance pass: the unit waits for an emphasis or a loud onset.
    const stirred = onset && (major || input.voice.level >= this.peakFloor(drive))
    if (drive < CALM.drive && !stirred)
      return
    // Past the speaking edge the hands rise only for an onset they will stroke, and a weaker one leans them (`RISE`).
    const lean = !edge && !this.strikes(input, major, drive)
    const walking = input.gait !== null && input.gait.mode !== 'idle'
    const free = SIDES.filter(side => this.arms.free(side, context))
    if (!free.length || !this.arms.keys)
      return
    const twoHand = !walking && free.length === 2 && this.random() < 0.15 + 0.25 * drive
    const other: BodySide = this.dominant === 'left' ? 'right' : 'left'
    const preferred = this.random() < 0.7 ? this.dominant : other
    const first = free.includes(preferred) ? preferred : free[0]
    // A hand whose ready key does not clear from where it hangs leaves a one-hand phrase to the other free hand.
    const choices: BodySide[][] = twoHand ? [[...SIDES]] : [[first], ...free.filter(side => side !== first).map(side => [side])]
    // Walking keeps 4a's single beat phrase at the centre; standing, each unit opens a phrase of its own.
    const phrase = walking ? { sides: choices[0], place: 'centre' as const, theme: 'beat' as const, length: Infinity } : drawPhrase(this.phrases, drive, choices[0], this.phrase)
    let started: BodySide[] = []
    for (const sides of choices) {
      started = sides.filter((side) => {
        this.arms.tracks[side].takeHome(context.previous.channels)
        return this.placeAt(this.arms.tracks[side], drive, phrase, sides.length === 2, null)
      })
      if (started.length)
        break
    }
    if (!started.length)
      return
    for (const side of started) {
      const track = this.arms.tracks[side]
      const seconds = (0.25 + 0.35 * this.arms.travel(side, track.home, track.ready)) / gestureTempo(drive)
      if (lean)
        track.lean(now, LEAN.share, seconds)
      else
        track.prepare(now, seconds, this.correct())
    }
    this.unit = { active: true, sides: started, twoHand: started.length === 2, drive, start: now, strokes: 0, retracting: false, bySpeech: false, leaning: lean }
    this.handover = null
    this.phrase = { ...phrase, sides: started }
    this.phraseStrokes = 0
    this.phraseSet = false
    // 4a's quiet rule reads the utterance, not the silence before it: Natural's slow envelope rises after the edge.
    this.quiet = 0
    this.report.unitSeq++
    this.report.form = null
    this.report.plannedHit = null
    this.report.hand = started.length === 2 ? 'both' : started[0]
    // Leaning hands leave the body where it is; it takes the phrase's hold as they rise (`riseFor`).
    if (!lean)
      this.aimBody(context, now, Math.max(...started.map(side => this.arms.tracks[side].prepSeconds)))
    if (onset)
      this.stroke(context, now, major)
  }

  /**
   * Raises the hands that leaned for a stress (`RISE`) on a stroking onset: the phrase that waited for one begins, its
   * joining hand rising, and the hands of a unit that a weak onset opened rise to their ready keys. On the unit's last
   * stroke the waiting phrase does not begin: its joining hand would rise with nothing to stroke, so it goes home.
   */
  private riseFor(context: PerformanceContext, now: number): void {
    const unit = this.unit
    const handover = this.handover
    if (handover && unit.strokes + 1 >= TIMING.unitStrokes) {
      for (const side of handover.joining) {
        if (this.arms.tracks[side].leaning)
          this.retractTrack(this.arms.tracks[side], now)
      }
    }
    else if (handover) {
      this.beginPhrase(context, now, handover.phrase, handover.joining.filter(side => this.arms.tracks[side].leaning))
    }
    this.handover = null
    if (!unit.leaning)
      return
    unit.leaning = false
    for (const side of unit.sides) {
      if (this.arms.tracks[side].leaning)
        this.arms.tracks[side].rise(now, LEAN.share, this.correct())
    }
    this.aimBody(context, now, Math.max(...unit.sides.map(side => this.arms.tracks[side].phaseEnd - now)))
  }

  /**
   * At the end of a phrase in continuous speech: a calm speaker may lower the hands (`retractShare`); otherwise the
   * next phrase takes its hands (`nextHands`) to a new place with a new theme. A hand that goes on prepares again from
   * where it is and a hand that leaves retracts; the unit goes on without a new marker. A phrase that brings in a hand
   * from rest waits for the next stroking onset while that hand leans (`RISE`).
   */
  private nextPhrase(context: PerformanceContext, now: number): void {
    const unit = this.unit
    const current = this.phrase
    // A unit that has played its last stroke lowers its hands: a new phrase would raise a hand with nothing to stroke (`RISE`).
    if (!current || unit.strokes >= TIMING.unitStrokes || this.phrases() < retractShare(unit.drive)) {
      this.retract(context, now, false)
      return
    }
    const free = SIDES.filter(side => unit.sides.includes(side) || this.arms.free(side, context))
    const drawn = nextHands(this.phrases, unit.drive, unit.sides, free, this.dominant)
    const phrase = drawPhrase(this.phrases, unit.drive, drawn, current)
    // A joining hand first needs a clear ready key on this rig, with no set hand until the new phrase's own theme
    // stroke; where none solves, the hands that gestured go on.
    const joining = drawn.filter(side => !unit.sides.includes(side)).filter((side) => {
      const track = this.arms.tracks[side]
      track.takeHome(context.previous.channels)
      return this.placeAt(track, unit.drive, phrase, drawn.length === 2, null, null)
    })
    if (!joining.length) {
      this.beginPhrase(context, now, phrase, joining)
      return
    }
    for (const side of joining) {
      const track = this.arms.tracks[side]
      track.lean(now, LEAN.share, (0.25 + 0.35 * this.arms.travel(side, track.home, track.ready)) / gestureTempo(unit.drive))
    }
    this.handover = { phrase, joining }
  }

  /**
   * Starts `phrase` in the unit: a hand that goes on prepares again from where it is to the new place, a joining hand
   * rises from its lean, and a hand the phrase leaves out retracts. `joining` holds only leaning hands outside the unit.
   */
  private beginPhrase(context: PerformanceContext, now: number, phrase: GesturePhrase, joining: readonly BodySide[]): void {
    const unit = this.unit
    const drawn = phrase.sides
    const twoHand = drawn.length === 2
    const tempo = gestureTempo(unit.drive)
    // The new phrase's ready keys take no set hand until its own theme stroke.
    this.phraseSet = false
    const going = drawn.filter(side => unit.sides.includes(side))
    const sides = going.length || joining.length ? [...going, ...joining] : [...unit.sides]
    for (const side of SIDES) {
      const track = this.arms.tracks[side]
      if (!sides.includes(side)) {
        if (unit.sides.includes(side) && track.active && track.phase !== 'retraction' && track.phase !== 'form')
          this.retractTrack(track, now)
        continue
      }
      if (unit.sides.includes(side)) {
        this.speechArms[side].pending = null
        const from = track.planned.slice()
        const placed = this.placeAt(track, unit.drive, phrase, twoHand, from)
        const seconds = placed ? (0.25 + 0.35 * this.arms.travel(side, from, track.ready)) / tempo : TIMING.recovery / tempo
        // A hand carried on into a new phrase homes in on its new place: a corrected transition whenever the followers
        // take it, so the stream's draw is kept for the hands that open a unit.
        track.goOn(now, seconds, placed)
      }
      else {
        // A joining hand leaned in when the phrase was drawn (`nextPhrase`), and rises from its lean.
        track.rise(now, LEAN.share, this.correct())
      }
    }
    unit.sides = sides
    unit.twoHand = sides.length === 2
    this.phrase = { ...phrase, sides }
    this.phraseStrokes = 0
    this.report.hand = sides.length === 2 ? 'both' : sides[0]
    this.aimBody(context, now, Math.max(...sides.map(side => this.arms.tracks[side].phaseEnd - now)))
  }

  /** A side's ready offset in `phrase`: its place, and the second hand of a two-hand phrase swung out a little further (4a). */
  private placeOffset(phrase: GesturePhrase, side: BodySide, twoHand: boolean): ReadyOffset {
    const place = GESTURE_PLACES[phrase.place]
    return twoHand && side !== this.dominant ? addOffsets(place, { ...NO_OFFSET, swivel: AMPLITUDE.nonDominantSwivel }) : place
  }

  /**
   * Places the ready key at the phrase's place, or at the centre where that place has no clear key on this rig, with
   * the hand `theme` has set (`SET`): the current phrase's unless given. A hand already up goes there from `via`, where
   * it is, along a path that clears a settled key's headroom: its followers lag its plan, so on its way it leaves the
   * angle path it was cleared on. A path cleared to the margin let the arm reach into the margin, and the corrector
   * stopped it at 30 deg/s (Ellen, `speak` seed 1: a new phrase's preparation from a hold that a stroke from a sinking
   * hand had lowered). Where neither place clears so, the hand keeps its ready key.
   */
  private placeAt(track: ArmTrack, drive: number, phrase: GesturePhrase, twoHand: boolean, via: ArmPose | null, theme = this.setTheme()): boolean {
    return this.placeReady(track, drive, this.placeOffset(phrase, track.side, twoHand), via, theme, true)
      || (phrase.place !== 'centre' && this.placeReady(track, drive, this.placeOffset({ ...phrase, place: 'centre' }, track.side, twoHand), via, theme, true))
  }

  /**
   * Places the ready key at `offset` from the arm's home (`BodyReach.place`), the phrase's set hand turn applied (`SET`),
   * and with `via` also clears the path from there, with a settled key's headroom when `wayHeadroom`. False, with the
   * ready key unchanged, when no key clears.
   */
  private placeReady(track: ArmTrack, drive: number, offset: ReadyOffset, via: ArmPose | null, theme = this.setTheme(), wayHeadroom = false): boolean {
    const keys = this.arms.keys
    if (!keys)
      return false
    const base = keys.readyKey(drive, offset)
    const spec = theme ? GESTURE_FORMS[theme] : null
    const key: ArmKey = spec ? { ...base, pron: base.pron + SET.share * (spec.pron - base.pron), wflex: SET.share * spec.wflex, wdev: SET.share * spec.wdev } : base
    const candidate = this.scratch
    candidate.set(track.home)
    if (spec)
      writeHandShare(spec.shape, SET.hand * spec.shapeShare, candidate)
    else
      writeHandShare(READY_HAND.shape, READY_HAND.share, candidate)
    if (!keys.place(track.side, key, candidate, track.home, via ? { from: via, headroom: wayHeadroom } : undefined))
      return false
    track.place(candidate, key)
    return true
  }

  /** The theme that has set the current phrase's hand, or null before its theme stroke and in a beat phrase. */
  private setTheme(): SpeechGestureForm | null {
    return this.phraseSet && this.phrase && this.phrase.theme !== 'beat' ? this.phrase.theme : null
  }

  /** A calm speaker's stroke threshold (`CALM`): the S2 peak rule raised toward `VOICE.peak + CALM.floor` as drive falls to 0. */
  private peakFloor(drive: number): number {
    return VOICE.peak + CALM.floor * Math.max(0, CALM.drive - drive) / CALM.drive
  }

  /**
   * Aims the body's phrase hold (`BODY`) over `seconds`: the current phrase's while a unit gestures standing, rest
   * otherwise.
   */
  private aimBody(context: PerformanceContext, now: number, seconds: number): void {
    const target = this.bodyTarget.fill(0)
    const unit = this.unit
    const walking = context.input.gait !== null && context.input.gait.mode !== 'idle'
    if (unit.active && !unit.retracting && !walking && this.phrase) {
      const gain = gestureGain(unit.drive)
      const toward = unit.twoHand ? 0 : unit.sides[0] === 'left' ? 1 : -1
      const lean = BODY.lean * (unit.drive - BODY.leanFrom)
      const lively = 0.5 + 0.5 * unit.drive
      target[0] = toward * BODY.midYaw * gain
      target[1] = BODY.midLeanShare * lean
      target[2] = toward * BODY.upperYaw * gain
      target[3] = lean
      target[4] = toward * BODY.neckRoll * lively
      target[5] = toward * BODY.headRoll * lively
      const lift = BODY.placeLift[this.phrase.place] * gain
      SIDES.forEach((side, k) => {
        target[6 + k] = unit.sides.includes(side) ? lift : BODY.freeShoulder * gain
      })
    }
    this.body.aim(target, now, seconds)
  }

  /** Whether an onset strokes: the gate's S2 voice-peak rule, and for a calm speaker a louder voice unless it carries an emphasis (`CALM`). */
  private strikes(input: BodyPerformanceInput, major: boolean, drive: number): boolean {
    const { level, slow } = input.voice
    return level >= VOICE.peak && level - slow >= VOICE.prominence && (major || level >= this.peakFloor(drive))
  }

  private stroke(context: PerformanceContext, now: number, major: boolean): void {
    const { input } = context
    const unit = this.unit
    if (!this.strikes(input, major, unit.drive))
      return
    if (now - this.lastStroke < TIMING.strokeGap || unit.strokes >= TIMING.unitStrokes)
      return
    this.riseFor(context, now)
    const form = this.chooseForm(input, now, major, unit.twoHand)
    const lead = this.arms.tracks[unit.twoHand ? this.dominant : unit.sides[0]]
    if (this.strokeReady(lead, now, GESTURE_FORMS[form].strokeSeconds / gestureTempo(unit.drive)) && this.prepared()) {
      this.deferred = null
      this.perform(context, now, form, major)
    }
    // A hand is still rising: the stroke leaves as soon as the preparations let it (`RISE`).
    else if (unit.sides.some(side => this.arms.tracks[side].phase === 'preparation')) {
      this.deferred = { at: now, form, major: major || (this.deferred?.major ?? false) }
    }
  }

  /** Plays an onset's stroke that waited for the hands' preparations (`RISE`), once they let it leave. */
  private strokeDeferred(context: PerformanceContext, now: number): void {
    const deferred = this.deferred
    const unit = this.unit
    if (!deferred || unit.strokes >= TIMING.unitStrokes)
      return
    const lead = this.arms.tracks[unit.twoHand ? this.dominant : unit.sides[0]]
    if (!this.strokeReady(lead, now, GESTURE_FORMS[deferred.form].strokeSeconds / gestureTempo(unit.drive)) || !this.prepared())
      return
    this.deferred = null
    this.perform(context, now, deferred.form, deferred.major)
  }

  /** Starts the stroke of `form` on the unit's lead hand, and on the second hand when the form takes both. */
  private perform(context: PerformanceContext, now: number, form: SpeechGestureForm, major: boolean): void {
    const { input } = context
    const unit = this.unit
    const drive = unit.drive
    const tempo = gestureTempo(drive)
    // A two-hand stroke is led by the dominant hand, unless that hand has only just risen beside the other: then the hand
    // that was up leads, and the risen one, still carrying its rise, lands its 30 to 90 ms later.
    const other: BodySide = this.dominant === 'left' ? 'right' : 'left'
    const lead = !unit.twoHand ? unit.sides[0] : this.arms.tracks[this.dominant].silent && !this.arms.tracks[other].silent ? other : this.dominant
    const leadTrack = this.arms.tracks[lead]
    const seconds = GESTURE_FORMS[form].strokeSeconds / tempo
    const walking = input.gait !== null && input.gait.mode !== 'idle'
    const amplitude = (major ? 1 : AMPLITUDE.minor) * (walking ? AMPLITUDE.walking : 1)
    const size = gestureGain(drive) * GESTURE_FORMS[form].scale * amplitude
    const lagging = this.arms.tracks[lead === 'left' ? 'right' : 'left']
    // A hand that joined at a phrase change may still be on its way from rest: it joins the strokes once prepared, so
    // a two-hand stroke keeps its second hand's lag. A hand that has not stroked since it rose also takes a beat (`RISE`).
    const takes = GESTURE_FORMS[form].hands !== 'one' || (form === 'beat' && lagging.silent)
    const both = unit.twoHand && takes && this.strokeReady(lagging, now, seconds)
    const struck = this.strokeTrack(leadTrack, context, now, form, size)
    if (!struck)
      return
    const performed = struck.form
    // The report names the hands that stroke from the stroke's start: a two-hand unit's one-hand stroke strokes with one.
    this.report.hand = both ? 'both' : lead
    if (both) {
      if (lagging.active && lagging.phase !== 'retraction' && lagging.phase !== 'form') {
        const lag = TIMING.lagRange[0] + (TIMING.lagRange[1] - TIMING.lagRange[0]) * this.random()
        // The second hand plays the same stroke (4a), hold included: with a hold of its own it would recover at another
        // time, and the next two-hand stroke would find one hand resting and the other still on its way back.
        this.speechArms[lagging.side].pending = { at: now + lag, form: performed, size: size * AMPLITUDE.nonDominant, hold: struck.hold, corrected: struck.corrected }
      }
    }
    const sign = lead === 'left' ? 1 : -1
    const forward = GESTURE_FORMS[performed].stroke[2] > 0
    const down = GESTURE_FORMS[performed].stroke[1] <= -0.1
    const gain = gestureGain(drive) * amplitude
    const nod = HEAD_BEAT.degrees * amplitude * (input.gaze.kind === 'free' ? 1 : HEAD_BEAT.heldGaze)
    this.accents[leadTrack.side].push({ start: now, hit: now + GESTURE_FORMS[performed].strokeSeconds / tempo, yaw: sign * AMPLITUDE.torsoYaw * gain, pitch: forward ? AMPLITUDE.torsoPitch * gain : 0, landing: leadTrack.phaseEnd, nod, lift: (down ? AMPLITUDE.shoulderPress : AMPLITUDE.shoulderLift) * gain })
    unit.strokes++
    this.phraseStrokes++
    if (performed === this.phrase?.theme)
      this.phraseSet = true
    this.lastStroke = now
    if (major)
      this.majors.push(now)
    this.formTimes.set(performed, now)
    this.speechArms[lead].watch = { form: performed, hand: both ? 'both' : lead, peak: 0, speed: 0, wrist: null, until: now + seconds + 0.3, after: now + 0.75 * (leadTrack.phaseEnd - now) }
  }

  /**
   * Whether a two-hand stroke that takes along a hand that has not stroked since it rose (`perform`) can leave: only once
   * every hand of the unit has prepared. Cutting a rise that had just begun, the hands' apexes fell together instead of
   * 30 to 90 ms apart.
   */
  private prepared(): boolean {
    const unit = this.unit
    return !unit.twoHand || !unit.sides.some(side => this.arms.tracks[side].silent) || unit.sides.every(side => this.arms.tracks[side].phase !== 'preparation')
  }

  /** A stroke leaves from the ready key, a hold or a recovery; from a preparation only if it would end first. */
  private strokeReady(track: ArmTrack, now: number, seconds: number): boolean {
    if (track.phase === 'ready' || track.phase === 'hold' || track.phase === 'recovery' || track.phase === 'stroke')
      return true
    return track.phase === 'preparation' && !track.leaning && track.phaseEnd - now <= seconds
  }

  /**
   * Solves and starts one arm's stroke; returns the form performed (a beat when the chosen form has no clear key), its
   * hold and its recovery's correction, or null. The post-stroke hold and whether the recovery after it is corrected are
   * drawn, or `hold` and `corrected` given when the stroke is a two-hand stroke's second hand. The solve writes the
   * hold's drift key into the arm's `drift` in place.
   */
  private strokeTrack(track: ArmTrack, context: PerformanceContext, now: number, form: SpeechGestureForm, size: number, hold?: number, corrected?: boolean): Struck | null {
    const keys = this.arms.keys
    if (!keys)
      return null
    const tempo = gestureTempo(this.unit.drive)
    const second = this.unit.twoHand && track.side !== this.dominant
    const theme = this.setTheme()
    const key = track.readyKey ?? keys.readyKey(this.unit.drive)
    // A sinking hand (`SINK`) strokes from where it is: the stroke's key comes down as far as the wrist has, so the beat
    // keeps most of its size. Moved in and back with the wrist as well, the key asked a palm-up stroke's elbow for 4 % more turn.
    const arm = this.speechArms[track.side]
    const origin = track.sinking ? track.planned.slice() : track.ready
    // Where no form's lowered key clears the body, the stroke rises to its ready key's.
    const sunk = keys.wrist(track.side, origin)[1] - keys.wrist(track.side, track.ready)[1]
    const bases: ArmKey[] = sunk === 0 ? [key] : [{ ...key, hand: [key.hand[0], key.hand[1] + sunk, key.hand[2]] }, key]
    const forms = form === 'beat' ? ['beat'] as const : [form, 'beat'] as const
    for (const [base, candidate] of bases.flatMap(base => forms.map(candidate => [base, candidate] as const))) {
      const ready = candidate === 'frame' ? { ...base, hand: [base.hand[0] + 0.1, base.hand[1], base.hand[2]] as const } : base
      const yaw = candidate === 'point' ? this.pointYaw(context.input, track.side) : 0
      // A beat takes the path after its hand's last beat's (`BEAT_PATHS`).
      const beatPath = (arm.beatPath + 1) % BEAT_PATHS.length
      const path = candidate === 'beat' ? BEAT_PATHS[beatPath] : GESTURE_FORMS[candidate].stroke
      // Post-stroke hold: the hand drifts 1.5 % A further along the stroke, so the stroke's end is where the arm ends up.
      // That end is the pose cleared against the proxies; the key lies on the cleared path from the ready key, short of it.
      const drift = AMPLITUDE.drift / Math.hypot(...path)
      // A set phrase's beat keeps the theme's palm and lands with its full hand (`SET`).
      const setBeat = theme !== null && candidate === 'beat'
      track.drift.set(track.ready)
      writeFormHand(setBeat ? theme : candidate, track.drift)
      // A share of the way as a static mix of the two shapes, not a moment on the closing path (`blendHand`).
      if (second) {
        for (let j = 9; j < 26; j++)
          track.drift[j] += AMPLITUDE.nonDominantHand * (relaxedHand[j] - track.drift[j])
      }
      const strokeKey = keys.strokeKey(ready, candidate, size + drift, yaw, path)
      // The path is cleared from where the arm is: a stroke may cut a recovery short, and a recovery now goes to a
      // floated ready key, so the hold it left and the ready key may both lie off the stroke's straight way.
      const aimed = setBeat ? { ...strokeKey, pron: ready.pron, wflex: ready.wflex + SET.beatFlex, wdev: ready.wdev } : strokeKey
      if (!keys.place(track.side, aimed, track.drift, track.planned))
        continue
      if (candidate === 'beat')
        arm.beatPath = beatPath
      const strokeTo = this.strokeTo
      strokeTo.set(track.drift)
      for (let j = 2; j <= 5; j++)
        strokeTo[j] = origin[j] + (track.drift[j] - origin[j]) * size / (size + drift)
      // Through the hold the fingers ease part of the way back toward the ready hand; the recovery opens them fully.
      for (let j = 9; j < 26; j++)
        track.drift[j] += HOLD_SOFTEN * (track.ready[j] - track.drift[j])
      const seconds = GESTURE_FORMS[candidate].strokeSeconds / tempo
      const [low, high] = GESTURE_FORMS[candidate].hold
      // A second hand draws as well, so the stream's later choices (forms, hands, lags) do not depend on its hold.
      const drawn = (low + (high - low) * this.random()) / tempo
      const struck = { form: candidate, hold: hold ?? drawn, corrected: corrected ?? this.correct() }
      track.stroke(strokeTo, now, seconds, struck.hold, struck.corrected)
      return struck
    }
    return null
  }

  private chooseForm(input: BodyPerformanceInput, now: number, major: boolean, twoHand: boolean): SpeechGestureForm {
    if (input.gait !== null && input.gait.mode !== 'idle')
      return 'beat'
    const fresh = (form: SpeechGestureForm) => now - (this.formTimes.get(form) ?? -Infinity) >= TIMING.formRepeat
    while (this.majors.length && now - this.majors[0] > TIMING.chopWindow)
      this.majors.shift()
    const r = this.random()
    const pick = this.random()
    const candidates: SpeechGestureForm[] = []
    // A themed phrase opens with its theme and then beats in the hand the theme set; chops and points still break in.
    const theme = this.phrase?.theme ?? 'beat'
    const themed = theme !== 'beat'
    if (themed && !this.phraseSet && (theme !== 'frame' || twoHand))
      candidates.push(theme)
    if (!themed && this.phraseStrokes === 0 && r < 0.5)
      candidates.push('palm-up')
    if (major && this.majors.length >= 1)
      candidates.push('chop')
    if (input.gaze.kind === 'sustained')
      candidates.push('point')
    if (!themed && twoHand && this.unit.drive > 0.6 && r < 0.5)
      candidates.push('frame')
    const press = FORM_SHARE.press + FORM_SHARE.pressEnergy * this.unit.drive
    candidates.push(themed ? 'beat' : pick < FORM_SHARE.palmUp ? 'palm-up' : pick < FORM_SHARE.palmUp + press ? 'press' : 'beat')
    return candidates.find(form => form === 'beat' || fresh(form)) ?? 'beat'
  }

  /** One draw per transition from the corrections' own stream: whether it carries a corrective submovement. */
  private correct(): boolean {
    return this.corrections() < CORRECTION.share
  }

  /** Point yaws toward the gaze goal, at most 30 degrees, measured from straight ahead of the body. */
  private pointYaw(input: BodyPerformanceInput, side: BodySide): number {
    const yaw = Math.max(-30 * DEG, Math.min(30 * DEG, input.gaze.yaw - input.facingYaw))
    return side === 'left' ? yaw : -yaw
  }

  /**
   * Watches the lead arm's stroke on its actual output, the previous frame, and reports the stroke at the first wrist
   * speed minimum after the stroke's own speed peak that is at most half of it: the gesture report's apex rule. A
   * stroke that shows no apex in time is not reported.
   */
  private observe(track: ArmTrack, context: PerformanceContext, now: number): void {
    const arm = this.speechArms[track.side]
    const watch = arm.watch
    if (!watch || !this.arms.keys)
      return
    const start = ARM_START[track.side]
    for (let j = 0; j < 26; j++)
      this.scratch[j] = context.previous.channels[start + j]
    const wrist = this.arms.keys.wrist(track.side, this.scratch)
    const speed = watch.wrist ? Math.hypot(wrist[0] - watch.wrist[0], wrist[1] - watch.wrist[1], wrist[2] - watch.wrist[2]) : 0
    watch.wrist = wrist
    if (watch.peak > 0 && speed > watch.speed && watch.speed <= 0.5 * watch.peak && now >= watch.after) {
      this.report.strokeSeq++
      this.report.form = watch.form
      this.report.hand = watch.hand
      // The previous frame carried the slowest sample; it was produced one tick before this one.
      this.report.plannedHit = now - 2 * BODY_TICK
      arm.watch = null
      return
    }
    watch.peak = Math.max(watch.peak, speed)
    watch.speed = speed
    if (now > watch.until)
      arm.watch = null
  }

  /** Lowers `sides`, hands of the unit that waited at their ready keys (`RISE`), and goes on with the others. */
  private letGo(context: PerformanceContext, now: number, sides: readonly BodySide[]): void {
    const unit = this.unit
    for (const side of sides)
      this.retractTrack(this.arms.tracks[side], now)
    unit.sides = unit.sides.filter(side => !sides.includes(side))
    unit.twoHand = unit.sides.length === 2
    if (this.phrase)
      this.phrase = { ...this.phrase, sides: unit.sides }
    this.report.hand = unit.twoHand ? 'both' : unit.sides[0]
    this.aimBody(context, now, Math.max(ARM_TIMING.exit, ...sides.map(side => ARM_TIMING.retractionScale * this.arms.tracks[side].prepSeconds)))
  }

  /**
   * Lowers the unit's hands. `bySpeech`: speaking ended (or the unit could not go on), so the long refractory follows;
   * otherwise speech goes on and the next unit may start sooner (`TIMING.pauseBase`). Standing, the weight may move to
   * the other foot as the hands come down (`SHIFT`).
   */
  private retract(context: PerformanceContext, now: number, bySpeech: boolean): void {
    const unit = this.unit
    unit.retracting = true
    unit.bySpeech = bySpeech
    for (const side of unit.sides) {
      const track = this.arms.tracks[side]
      if (track.active && track.phase !== 'retraction' && track.phase !== 'form' && track.phase !== 'stroke')
        this.retractTrack(track, now)
    }
    // A hand that leaned into the phrase that waited for a stress goes home too.
    for (const side of this.handover?.joining ?? []) {
      const track = this.arms.tracks[side]
      if (track.active && track.phase !== 'retraction' && track.phase !== 'form')
        this.retractTrack(track, now)
    }
    this.handover = null
    const seconds = Math.max(...unit.sides.map(side => ARM_TIMING.retractionScale * this.arms.tracks[side].prepSeconds), ARM_TIMING.exit)
    this.aimBody(context, now, seconds)
    const standing = context.input.directive.stance === 'stand' && (context.input.gait === null || context.input.gait.mode === 'idle')
    const shift = this.phrases()
    const away = context.previous.support === 0 ? (this.phrases() < 0.5 ? 1 : -1) : -Math.sign(context.previous.support)
    if (standing && shift < SHIFT.share)
      this.shift = { support: away * (SHIFT.magnitude + SHIFT.driveMagnitude * unit.drive), until: now + SHIFT.seconds }
  }

  /**
   * Lowers one arm of the unit (`ArmTrack.retract`): a second hand's stroke still to come is dropped, and a hand that has
   * sunk through its whole wait goes on home in the time its sink had left (`SINK`).
   */
  private retractTrack(track: ArmTrack, now: number): void {
    const arm = this.speechArms[track.side]
    arm.pending = null
    track.retract(now, TIMING.recovery / gestureTempo(this.unit.drive), arm.waited >= RISE.settle, () => this.correct())
  }

  private step(track: ArmTrack, context: PerformanceContext, now: number): void {
    const arm = this.speechArms[track.side]
    if (arm.pending && now >= arm.pending.at) {
      const { form, size, hold, corrected } = arm.pending
      arm.pending = null
      this.strokeTrack(track, context, now, form, size, hold, corrected)
    }
    // A unit that retracted during the stroke lets it land first, so the way back starts from rest on its path.
    if (track.hit(now) && this.unit.retracting && this.unit.sides.includes(track.side))
      this.retractTrack(track, now)
    this.observe(track, context, now)
    const unit = this.unit
    const lead = unit.twoHand ? this.dominant : unit.sides[0]
    // A phrase ends at its lead's hold end. A second hand still in its stroke would leave its feedforward behind if cut
    // there (a step in its followers' target), so the phrase then plays one stroke more and ends at the next hold.
    const settled = unit.sides.every(side => this.arms.tracks[side].phase === 'hold' || this.arms.tracks[side].phase === 'ready')
    if (track.phase === 'hold' && now >= track.phaseEnd && unit.active && !unit.retracting && track.side === lead && settled && this.phrase && this.phraseStrokes >= this.phrase.length) {
      this.nextPhrase(context, now)
    }
    if (track.phase === 'hold' && now >= track.phaseEnd) {
      // The elbow floats within the phrase's place: each recovery returns to a ready key of its own (`FLOAT`).
      if (this.phrase && unit.active && !unit.retracting) {
        const out = FLOAT.out * (2 * this.phrases() - 1)
        const lift = arm.floatSign * (0.5 + 0.5 * this.phrases())
        const float = { out, up: FLOAT.up * lift, forward: -FLOAT.forward * lift, swivel: FLOAT.swivel * (2 * this.phrases() - 1) }
        arm.floatSign = -arm.floatSign
        this.placeReady(track, unit.drive, addOffsets(this.placeOffset(this.phrase, track.side, unit.twoHand), float), track.planned.slice())
      }
      track.recover(now, TIMING.recovery / gestureTempo(unit.drive))
    }
    // A ready hand sinks toward its hang until a stroke catches it or it lets go (`SINK`).
    track.arrive(now, SINK.seconds, RISE.settle)
    if (track.backAtReady(now))
      this.retractTrack(track, now)
    this.arms.finish(track, context, now)
    this.participate(track, now, freeShare(context.input.owned.head))
  }

  /** Adds every live stroke's torso pulse and head beat; `head` scales the beat (a clip owning the head takes it). */
  private participate(track: ArmTrack, now: number, head: number): void {
    const accents = this.accents[track.side]
    track.additive.fill(0)
    for (let i = accents.length - 1; i >= 0; i--) {
      const accent = accents[i]
      if (now > Math.max(accent.hit + AMPLITUDE.torsoDecay + AMPLITUDE.torsoMidLag, accent.landing + HEAD_BEAT.back)) {
        accents.splice(i, 1)
        continue
      }
      const upper = pulseShape(accent, now)
      const mid = AMPLITUDE.torsoMidShare * pulseShape(accent, now - AMPLITUDE.torsoMidLag)
      track.additive[12] += upper * accent.yaw
      track.additive[13] += upper * accent.pitch
      track.additive[9] += mid * accent.yaw
      track.additive[10] += mid * accent.pitch
      const neckApex = Math.max(accent.start + BODY_TICK, accent.landing - HEAD_BEAT.neckLead)
      track.additive[NECK_PITCH] += head * HEAD_BEAT.neckShare * accent.nod * beatShape(accent.start, neckApex, now)
      track.additive[ARM_START[track.side]] += upper * accent.lift
      track.additive[HEAD_PITCH] += head * (1 - HEAD_BEAT.neckShare) * accent.nod * beatShape(accent.start, accent.landing, now)
    }
  }

  private phase(): BodyGesturePhase {
    if (!this.unit.active)
      return 'rest'
    const lead = this.arms.tracks[this.unit.twoHand ? this.dominant : this.unit.sides[0]]
    switch (lead.phase) {
      case 'preparation':
      case 'lean':
        return 'preparation'
      case 'stroke':
        return 'stroke'
      case 'retraction':
        return 'retraction'
      case 'rest':
        return 'rest'
      default:
        return 'hold'
    }
  }
}

export interface GestureLayerOptions {
  readonly traits: BodyRigTraits
  readonly seed: number
}

/**
 * The co-speech gesture layers (architecture 4a, plan 3.1): one override layer per arm, sharing one planner, so each
 * arm has its own weight ramp and activation, and one additive body layer for the phrase's trunk, head and shoulder
 * hold. Register all three, in this order. With no speech and no requested arm form the arm layers stay at weight 0
 * and the body layer adds zero, so the performer's output is bit-identical to having no layers.
 *
 * - Speech is gestured in phrases (`phrases.ts`): each unit opens a phrase with its own place, theme, hands and length;
 *   at a phrase's end the hands lower or go on into the next phrase from a new place. A pause in speech, the end of
 *   speech, or the unit caps lower the hands. A unit starts on an utterance's speaking edge, or later on an onset; a
 *   calm speaker's only on an emphasis or a loud onset.
 *   Every onset passing the gate's S2 voice-peak rule strokes, at least 0.45 s apart; accepted emphases are major.
 * - The report's `strokeSeq` and `plannedHit` change when the lead arm's wrist reaches its apex on the arm's actual
 *   output (the first speed minimum after the stroke's peak, at most half of it). `plannedHit` is that apex, a tick or
 *   two in the past, so the marker's time is the motion's, never a claim (plan 2.1).
 * - `plan.armForm` (hand to chest, thinking hand) is held on the requested arm. Whichever performance holds an arm
 *   keeps it: a speech unit then uses the other hand, and a requested form waits for a unit to retract.
 * - A clip claiming a performing arm takes it within 90 ms; no unit starts on an arm with any ownership.
 * - Standing, the body layer may ask the posture for a weight shift as a unit lowers its hands (`SHIFT`), unless an
 *   earlier layer holds the support.
 */
export function createGestureLayers(options: GestureLayerOptions): readonly [PerformanceLayer, PerformanceLayer, PerformanceLayer] {
  const performer = new GesturePerformer(options.seed)
  const layer = (side: BodySide): PerformanceLayer => {
    const track = performer.arms.tracks[side]
    const output: Mutable<LayerOutput> = { channels: track.channels, additive: track.additive, weight: 0, fed: 0, sequence: 0, gesture: performer.report }
    return {
      id: `gesture-${side}`,
      order: 'gesture',
      mode: 'override',
      mask: track.mask,
      enterSeconds: TIMING.enter,
      get exitSeconds() {
        return track.exitSeconds
      },
      plan: () => performer.performing ? { suppressHeadEmphasis: true } : {},
      step: (context) => {
        performer.update(context)
        output.weight = track.weight
        output.fed = track.fed
        return output
      },
      reset: () => performer.reset(),
    }
  }
  const none = new Float64Array(BODY_CHANNELS.length)
  const body: PerformanceLayer = {
    id: 'gesture-body',
    order: 'gesture',
    mode: 'additive',
    mask: none,
    plan: context => performer.shift && context.plan.support === null ? { support: performer.shift.support } : {},
    step: (context) => {
      performer.update(context)
      return { channels: none, additive: performer.bodyAdditive, weight: 1, sequence: 0 }
    },
    reset: () => performer.reset(),
  }
  return [layer('left'), layer('right'), body]
}
