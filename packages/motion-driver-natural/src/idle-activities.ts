import type { IdleHabits } from '@proj-airi/stage-shared/character-state'
import type { PerformanceMode } from '@proj-airi/stage-shared/performance-state'

import type { BeatClockState } from './beat-clock'
import type { GazePoint, GlanceSource, NaturalGazeLayer } from './gaze'
import type { IdleErrandKind, IdleErrandRecord } from './idle-errands'
import type { IdleOrder, IdleRefusalReason, IdleReport, IdleView } from './idle-schedule'
import type { Vec3 } from './posture'
import type { RandomStream } from './random'

import { beatAt } from './beat-clock'
import { clamp01, dormantIdleView, finite, IDLE_WAKE_SECONDS, sameIdleDrive } from './idle-schedule'
import { drawPostureHold, IDLE_SCRIPTED_KINDS, isIdleScriptedKind, resolveIdleScript } from './idle-scripts'
import { minJerk } from './processes'
import { createRandomStream } from './random'

/**
 * Acts a whole body performs (architecture 4e acts 1, 2, 3, 5, 6, 7, 8 and 11, then the scripted kinds of
 * `idle-scripts.ts`, then the idle variance plan's contrapposto). A host that performs a body plays them, and they are
 * drawn only when its drive sets `body`, except look-up and fly-follow, which a head-only host performs in a head and
 * face form of its own.
 */
export const IDLE_BODY_KINDS = ['sigh', 'shoulder-roll', 'shift-stance', 'clasp-hands', 'hair-touch', 'heel-rock', 'arm-swing', 'hand-inspect', ...IDLE_SCRIPTED_KINDS, 'contrapposto'] as const
export type IdleBodyKind = typeof IDLE_BODY_KINDS[number]

export function isIdleBodyKind(kind: IdleBehaviourKind): kind is IdleBodyKind {
  return (IDLE_BODY_KINDS as readonly IdleBehaviourKind[]).includes(kind)
}

/** Something she does on her own while nobody asks anything of her. `sleep` lasts until a `wake` or `rouse` input ends it. */
export type IdleActivityKind = 'stretch' | 'yawn' | 'look-around' | 'check-in' | 'peer' | 'zone-out' | 'nod-off' | 'sway' | 'sleep' | IdleBodyKind

/** Body language the host requests around a reach-out: the moment before she may speak, and letting the thought go. */
export type IdleCueKind = 'about-to-speak' | 'let-go'

export type IdleBehaviourKind = IdleActivityKind | IdleCueKind

/**
 * Held postures (idle variance plan 3.4): long acts that hold one arm and hip configuration for 20 to 120 s. Beside what
 * ends any act, settling in, walking and the user leaving end one too, and a posture is never started then: a posture
 * would outlast the settle, come back after a walk, and hold off sleep.
 */
const postures: ReadonlySet<IdleBehaviourKind> = new Set<IdleBodyKind>(['clasp-hold', 'contrapposto', 'hands-on-hips', 'hands-behind'])

/** The voice cues' glances rank with a chat read in the gaze layer, above her own idle acts. */
const voiceCues: ReadonlySet<IdleBehaviourKind> = new Set<IdleCueKind>(['about-to-speak', 'let-go'])
/** The glances this layer starts; releasing a behaviour ends only one of these, never a glance another layer started. */
const ownGlances: ReadonlySet<GlanceSource> = new Set<GlanceSource>(['idle-act', 'voice-cue', 'sleep-wake'])

/** Activities the idle schedule draws; `sleep` is entered by the away rule, never drawn. */
export type DrawnIdleActivityKind = Exclude<IdleActivityKind, 'sleep'>

/**
 * What shapes her idle behaviour, set by the host from the slower character state and the desktop.
 * A neutral drive (all zero) is a rested daytime character who talked a moment ago.
 */
export interface NaturalIdleDrive {
  /** Slow mood energy relative to her resting disposition, -1 (drained) to 1 (buzzing). */
  energy: number
  /** Slow mood valence relative to resting, -1 (upset) to 1 (bright). */
  valence: number
  /** Slow mood tension relative to resting, -1 to 1; positive is on edge. */
  tension: number
  /** 0 during the day, 1 deep in the night. */
  sleepiness: number
  /** 0 right after an exchange, 1 after a long time without one. */
  solitude: number
  /** Multiplies how often activities start; 1 is the default pace, 0 leaves only sleep and cues. */
  rate: number
  /**
   * The host performs a whole body (MMD): the whole-body kinds can be drawn and she settles in after a long idle.
   * Absent on a host that shows a head and face only (Live2D), which draws look-up and fly-follow but no other
   * whole-body kind, waits 30 s and 75 s on average instead of 45 s and 70 s, and plays the four focus acts in a head
   * and face form.
   */
  body?: boolean
  /**
   * Whole-body kinds this host's body cannot perform, such as a clasp whose anchor the rig's arms cannot reach. They
   * weigh 0, so she never draws an act that would show nothing. Absent, every whole-body kind keeps its weight.
   */
  unreachable?: readonly IdleBodyKind[]
  /**
   * The errands this host can realise now: `pastime` where she has props of her own (Live2D), `idle-clip` where the
   * user allowed clips for idle and `wander` in roam mode (MMD). Absent, none is drawn and the draw is as before.
   */
  errands?: readonly IdleErrandKind[]
  /** The card's idle habits, which scale each kind's weight by its family and its signature; absent, none do. */
  habits?: IdleHabits
}

/**
 * The latest behaviour the layer started, kept after it ends, for a host that performs its own form of it. `start`,
 * `end` and `releasedAt` are active seconds; glance `at` is seconds after `start`. A behaviour that ran its course is
 * released at its end with `releaseSeconds` 0; one released earlier (an interruption, a wake) fades over
 * `releaseSeconds`.
 */
export interface IdleBehaviourRecord {
  readonly seq: number
  readonly kind: IdleBehaviourKind
  /** The character mind's intent that started it: the idle order, or the cue around a line; null for a cue sent without one. */
  readonly intentId: string | null
  readonly start: number
  /** `Infinity` for a behaviour that lasts until it is released. */
  readonly end: number
  readonly releasedAt: number | null
  readonly releaseSeconds: number
  readonly side: -1 | 1
  /** Sway period, seconds. */
  readonly period: number
  /** Smile (check-in) or sulk (let-go) strength, 0..1. */
  readonly tone: number
  /** Repeats a body act fits into its time: shoulder-roll sides, heel rocks, arm swings. */
  readonly count: number
  /** The clasp's place: 0 in front, 1 behind the back. */
  readonly variant: 0 | 1
  /** Look-around head keys, or nod-off droops as `t` (start) and `x` (sink seconds). */
  readonly keys: readonly { readonly t: number, readonly x: number, readonly y: number }[]
  readonly glances: readonly { readonly at: number, readonly x: number, readonly y: number, readonly hold: number }[]
  /** A scripted kind's phase lengths, seconds, in order (`idle-scripts.ts`); they add up to `end - start`. Empty for the rest. */
  readonly phases: readonly number[]
}

/** The per-step facts the controller already knows; this layer reads no other state. */
export interface IdleStepInput {
  /** `idle` and `watching` let activities start; any other mode ends them. */
  mode: PerformanceMode
  /** The user has left the desktop. */
  away: boolean
  /** The mind has settled her in (resting, or sitting on a clip). */
  settled: boolean
  /** Her gait is moving her. */
  traveling: boolean
  /** Another layer owns the head or the eyes (a pet, a chat glance, a gesture, a held emotion), so nothing new starts. */
  blocked: boolean
  /** Something happened that she must answer at once (a poke, an emotion, a cue gesture, a cursor she noticed). */
  interrupt: boolean
  /** A touch or a desktop wake: the only interruptions that wake her from sleep before the user is back. */
  rouse: boolean
  /** Ends a sleep through the gentle wake, even while the user is still away; ignored while she is awake. */
  wake: boolean
  /** Eased screen inwardness, -1..1; the lean toward the screen follows its sign. */
  placement: number
  /** Where the screen content is, in normalized eye space. */
  screenPoint: GazePoint
  /** The controller's beat clock. A sway that starts while it is locked plays on its beat. */
  beatClock: BeatClockState
}

/** The latest sway that bound to the beat clock at its start, kept after it ends. Times are active seconds. */
export interface IdleGrooveLock {
  /** The sway's `seq`. */
  readonly seq: number
  readonly at: number
  readonly beatSeconds: number
  /** Beats per side-to-side cycle; the head bob lands on the beat every `beatsPerCycle / 2` beats. */
  readonly beatsPerCycle: number
}

/** What the layer adds to one grid step. Offsets are in the controller's normalized units; scales multiply. */
export interface IdleOutput {
  head: Vec3
  body: Vec3
  /** 0 leaves the lids alone, 1 closes them. Applied through the blink factor, so it can close eyes fully. */
  lidClose: number
  /** Multiplies eye openness; 1 leaves it. */
  eyeOpen: number
  eyeOpenHint: number
  browY: number
  mouthForm: number
  eyeSmile: number
  /** Added to the silent mouth opening; the controller drops it while speech owns the mouth. */
  mouthOpen: number
  amplitudeScale: number
  shiftRateScale: number
  continuousScale: number
  blinkIntervalScale: number
  breathPeriodScale: number
  /**
   * No new blink starts while true: a focus act holds her eyes open through its defining beat, and a blink that falls
   * due waits until the beat ends.
   */
  blinkHold: boolean
  /**
   * The part of `head` that the running focus act turns with its own look. While the act's glance holds her eyes, they
   * keep their aim in the head instead of counter-rotating for this part, so the head adds to the look rather than
   * taking it back from the eyes. Zero for every other act, and for an act that is fading out.
   */
  carriedHead: Vec3
}

interface Glance {
  /** Active seconds at which the glance starts. */
  at: number
  point: GazePoint
  hold: number
  /** Only while the act's earlier glance still holds her eyes: a focus act's look back, dropped if another look took them. */
  back?: true
}

interface Clip {
  seq: number
  kind: IdleBehaviourKind
  start: number
  /** Planned end; `Infinity` for a behaviour that lasts until it is released. */
  end: number
  releasedAt: number | null
  releaseSeconds: number
  side: -1 | 1
  /** Started by a requested order: a sleep that does not wait for the user to leave and ends on its own. */
  requested: boolean
  /** A body performer supplies its own choreography for scripted looks. */
  headOnly: boolean
  /** The head-only form of a focus act, drawn from the order's seed; null for every other clip and on a body host. */
  form: HeadForm | null
  /** Period of the sway or of a sleep's slow nod, in seconds; a sleep without a nod has 0. */
  period: number
  /** Strength of the smile (check-in) or the sulk (let-go), 0..1. */
  tone: number
  /** Head keyframes of a look-around, or the droop lengths of a nod-off as `t`. */
  keys: { t: number, x: number, y: number }[]
  glances: Glance[]
  count: number
  variant: 0 | 1
  phases: number[]
  /** A sway bound to the beat clock at its start; null for every other clip and for a sway that started unbound. */
  groove: Groove | null
}

/** The phase of a sway that plays on the beat, advanced at each step instead of computed from its age. */
interface Groove {
  /** Beats per side-to-side cycle, kept for the whole clip so a drifting tempo never doubles her speed. */
  readonly beatsPerCycle: number
  /** Radians at `at`, unwrapped. */
  phase: number
  /** Radians per second at the latest locked step; kept while the clock is unlocked. */
  rate: number
  at: number
}

/**
 * How a head-only host (Live2D) performs one of the four focus acts this time: check-in, peer, look-up and fly-follow.
 * Drawn from the order's seed after the act's shared shape, so the same order replays the same performance and a body
 * host's draws stay as they were. `reach` scales the head and body offsets, `face` the brows, mouth and lids: both are
 * 1 at idle and lower while the user works (`watching` at the start), with the same beats at the same times.
 */
type HeadForm = { reach: number, face: number } & (
  | {
    kind: 'check-in'
    /** Seconds after the start the dip begins, how long it lasts, and its depth. */
    nodAt: number
    nodSeconds: number
    nodDepth: number
    /** Depth of a smaller second dip right after the first; 0 for one. */
    second: number
    /** How far she tilts her head while she holds the look. */
    tilt: number
    /** She closes her eyes as she smiles at the bottom of the dip; only a mood that smiles does. */
    closedSmile: boolean
    /** Brow lift; a tense mood lifts them less. */
    brow: number
  }
  | {
    kind: 'peer'
    /** Seconds after the start the closer look begins and how long it lasts; it ends before she leaves the screen. */
    closerAt: number
    closerSeconds: number
    /** How much closer she leans. */
    closer: number
    /** Brow during the closer look: raised in curiosity, or knitted when she is on edge. */
    brow: number
  }
  | {
    kind: 'look-up'
    /** Seconds the head waits after the eyes go up. */
    lead: number
    /** Seconds the chin takes to lift, it holds, the eyes lead the head back, and the head takes to settle. */
    rise: number
    hold: number
    returnLag: number
    settle: number
    lift: number
    /** The tilt that develops while she holds the look, and the seconds it takes. */
    tilt: number
    tiltSeconds: number
    /** Lips parted in wonder; more in a bright, lively mood. */
    mouth: number
    brow: number
  }
  | {
    kind: 'fly-follow'
    /** Seconds the eyes rest on the fly where they found it before they pursue it. */
    catch: number
    /** Seconds the head trails the eyes along the path. */
    lag: number
    /** The share of the path's turn the head takes. */
    follow: number
    /** Seconds the pursuit lasts, from the end of the catch; the head then settles back over the remaining time. */
    pursuit: number
    /** The path: a sweep across the screen from `from` with two drifting waves on top, so no two flights match. */
    path: FlyPath
    /** A small smile once the fly is gone; only a bright mood smiles. */
    smile: number
    brow: number
  }
)

interface FlyPath {
  from: number
  sweep: number
  height: number
  /** Up-and-down waves: amplitudes, cycles over the flight, phases. */
  waves: readonly { amplitude: number, cycles: number, phase: number }[]
  /** Uneven speed along the sweep: the share of speed that wobbles and the wobble's cycles. */
  surge: number
  surgeCycles: number
}

/** Head reach and face strength of a focus act while the user works, against 1 at idle. */
const watchingForm = { reach: 0.6, face: 0.8 } as const

/** Where the fly is `u` of the way through its flight, 0..1, in eye space. */
function flyPoint(path: FlyPath, u: number): GazePoint {
  const v = Math.min(1, Math.max(0, u))
  const along = v + path.surge * Math.sin(2 * Math.PI * path.surgeCycles * v) / (2 * Math.PI * path.surgeCycles)
  let y = path.height
  for (const wave of path.waves)
    y += wave.amplitude * Math.sin(2 * Math.PI * wave.cycles * v + wave.phase)
  return { x: path.from + path.sweep * along, y }
}

/** The beats per side-to-side cycle a bound sway may take; it takes the one whose cycle is nearest its drawn period. */
const grooveBeatsPerCycle = [2, 4, 8] as const
/**
 * Seconds over which a bound sway's phase follows a correction of the beat clock, so the head never steps. The bob
 * still moves with the beat between corrections, at the clock's rate.
 */
const grooveLagSeconds = 0.25
/**
 * The phase offset at a counted beat: `sin(2 * phase)`, the head bob, is at its low point there, so she nods down on
 * the beat (CM5b D5).
 */
const grooveBeatPhase = 3 * Math.PI / 4

/** The sway phase the beat clock asks for at `beats` beats, with `beatsPerCycle` beats per cycle. */
function grooveTarget(beats: number, beatsPerCycle: number) {
  return 2 * Math.PI * beats / beatsPerCycle + grooveBeatPhase
}

/** `radians` wrapped to the nearest turn, -π..π. */
function nearestTurn(radians: number) {
  return radians - 2 * Math.PI * Math.round(radians / (2 * Math.PI))
}

/** Seconds a look-around head move takes; holds are longer, so each move completes. */
const lookMoveSeconds = 0.7
/**
 * The hand inspect's look (architecture 4e act 5): from `from` seconds after the start, once the hand is on its way up,
 * until `before` seconds before the end, as the hand starts home (`acts.ts` lets the arm go 1 s before the end).
 */
const HAND_INSPECT_LOOK = { from: 0.5, before: 1.1 } as const
/**
 * Seconds over which a behaviour without an envelope of its own calms the posture and gives it back. The posture
 * amplitude scales her current offset directly, so a calm that switched on at once would snap the head.
 */
const calmEaseSeconds = 0.6
/** Seconds the head snaps up after a nod-off droop, and the seconds it takes to settle afterwards. */
const nodJerkSeconds = 0.28
const nodSettleSeconds = 1.3
/** Seconds the lids and head take to sink into sleep. */
const sleepSettleSeconds = 6
/**
 * The slow nod of a sleeping head-and-face character: seconds her head sinks further, floats back, and lies still
 * before the next nod. A body host nods in its own doze instead.
 */
const sleepNod = { sink: 5, rise: 3.5, pause: 5.5 }
/** Seconds a wake by touch takes; an ordinary wake takes `IDLE_WAKE_SECONDS`. */
const startledWakeSeconds = 0.35
/** Seconds an interrupted activity takes to hand the body back. */
const interruptSeconds = 0.4
/** Longest wait, in seconds, for the model's decision before the about-to-speak hold lets go on its own. */
const aboutToSpeakMaxSeconds = 10
/** A decision that arrives after the hold ended still shows as letting go within this many seconds of its start. */
const letGoWindowSeconds = 30
/** Posture shifts slow down under an activity but never stop: a hold drawn at a lower rate would outlast it. */
const maxShiftCalm = 0.6
/** Seconds a requested sleep lasts before she wakes on her own: the settle and one slow nod, into the next. */
const playedSleepSeconds = 24
/** Seconds a check-in's smaller second dip takes. */
const checkInSecondNodSeconds = 0.55
/** Seconds after a fly's pursuit in which the head settles home; the eyes go back first, `flyReturnLag` earlier. */
const flySettleSeconds = 0.9
const flyReturnLag = 0.2
/** Seconds a focus act keeps holding blinks after its eyes start back, so a blink never hides the saccade home. */
const backSaccadeSeconds = 0.12

/**
 * Draws how a head-only host performs a focus act this time, or null for any other act. Every value is drawn whatever
 * the mood and mode, in one order, so a seed gives the same timing in both modes and only `reach` and `face` differ.
 * The mood then shapes what was drawn: a bright mood smiles more and adds a second dip to a check-in, a lively one
 * moves a little further and quicker, and tension holds the brows down.
 *
 * Look-up and fly-follow replace the script's glances with their own beats, which a viewer must be able to tell from
 * her ordinary gaze at desktop size: the eyes find the target first and hold it while the head travels after them,
 * and at the end the eyes go back to `looking`, where she looked before the act, a moment before the head settles.
 * Look-up keeps the script's rise, hold and settle and adds the eye lead before them. Fly-follow lets the eyes rest
 * on the fly where they find it, then pursue one drawn path, and sets its duration and phases from the pursuit.
 */
function drawHeadForm(clip: Clip, at: number, drive: NaturalIdleDrive, input: IdleStepInput, random: RandomStream, looking: GazePoint): HeadForm | null {
  const between = (min: number, max: number) => min + (max - min) * random()
  const scale = input.mode === 'watching' ? watchingForm : { reach: 1, face: 1 }
  const bright = clamp01(finite(drive.valence))
  const lively = clamp01(finite(drive.energy))
  const tense = clamp01(finite(drive.tension))
  const duration = clip.end - clip.start
  switch (clip.kind) {
    case 'check-in': {
      const nodAt = between(0.22, 0.45)
      const nodSeconds = between(0.75, 1.05) * (1 - 0.15 * lively)
      const nodDepth = between(0.18, 0.28) * (1 + 0.2 * lively - 0.2 * tense)
      const secondDraw = random()
      const secondDepth = between(0.35, 0.55)
      const tilt = between(0.24, 0.36)
      const closedDraw = random()
      const brow = 0.22 * between(0.8, 1.2) * (1 - 0.5 * tense)
      // A second, smaller dip needs room before the look fades.
      const room = duration - 0.8 - (nodAt + 0.85 * nodSeconds + checkInSecondNodSeconds)
      const second = room >= 0 && secondDraw < 0.35 * (1 + bright) * (1 - tense) ? secondDepth * nodDepth : 0
      return { ...scale, kind: 'check-in', nodAt, nodSeconds, nodDepth, second, tilt, closedSmile: clip.tone > 0 && closedDraw < 0.45 + 0.5 * clip.tone, brow }
    }
    case 'peer': {
      const closerAt = duration * between(0.28, 0.42)
      const closerSeconds = Math.min(between(1.6, 2.6), duration - closerAt - 1.2)
      const closer = between(0.8, 1.2)
      const brow = tense > 0.3 ? -0.25 * between(0.8, 1.2) : 0.38 * between(0.8, 1.15)
      return { ...scale, kind: 'peer', closerAt, closerSeconds, closer, brow }
    }
    case 'look-up': {
      const [rise, hold, settle] = clip.phases
      const lead = between(0.3, 0.55) * (1 - 0.25 * lively)
      const eye = { x: -clip.side * between(0.08, 0.2), y: between(0.5, 0.65) }
      const lift = between(0.34, 0.46) * (1 + 0.15 * lively)
      const tilt = between(0.16, 0.3)
      const tiltSeconds = between(0.5, 0.9)
      const returnLag = between(0.15, 0.3)
      const mouth = 0.13 * between(0.7, 1.2) * (0.6 + 0.6 * Math.max(bright, lively))
      const brow = 0.32 * between(0.85, 1.15) * (1 - 0.4 * tense)
      const back = lead + rise + hold
      clip.phases = [lead + rise, hold, returnLag + settle]
      clip.end = at + back + returnLag + settle
      clip.glances = [{ at, point: eye, hold: back }, { at: at + back, point: { ...looking }, hold: returnLag + settle, back: true }]
      return { ...scale, kind: 'look-up', lead, rise, hold, returnLag, settle, lift, tilt, tiltSeconds, mouth, brow }
    }
    case 'fly-follow': {
      const side = clip.side
      const path: FlyPath = {
        from: side * between(0.5, 0.7),
        sweep: -side * between(1, 1.35),
        height: between(0.12, 0.3),
        waves: [
          { amplitude: between(0.1, 0.18), cycles: between(1.1, 1.9), phase: between(0, 2 * Math.PI) },
          { amplitude: between(0.04, 0.08), cycles: between(2.6, 4.2), phase: between(0, 2 * Math.PI) },
        ],
        surge: between(0.25, 0.5),
        surgeCycles: between(1.5, 2.5),
      }
      const pursuit = between(2.8, 4.2)
      const catchSeconds = between(0.25, 0.45) * (1 - 0.25 * lively)
      const lag = between(0.35, 0.55)
      const follow = between(0.45, 0.6)
      const smile = bright * between(0.3, 0.6)
      const brow = 0.28 * between(0.85, 1.15) * (1 - 0.4 * tense)
      const gone = catchSeconds + pursuit
      const end = gone + flySettleSeconds
      clip.phases = clip.phases.map(seconds => seconds * end / duration)
      clip.end = at + end
      // One glance finds the fly; the eyes then pursue it along the path (`pursueGlance` in `step`) until it is gone.
      clip.glances = [{ at, point: flyPoint(path, 0), hold: gone }, { at: at + gone, point: { ...looking }, hold: flySettleSeconds, back: true }]
      return { ...scale, kind: 'fly-follow', catch: catchSeconds, lag, follow, pursuit, path, smile, brow }
    }
    default:
      return null
  }
}

/** Whether a held posture must end now, or may not start: she settled in, walks, or the user left. */
function postureEnds(input: IdleStepInput) {
  return input.settled || input.traveling || input.away
}

/**
 * Why an act order may not start now, or null when it may. A requested act needs only her performing with a free
 * head; an unasked one also needs nothing running and, except sleep, the user present. Checked in that order.
 */
function actRefusal(order: Extract<IdleOrder, { kind: 'act' }>, current: Clip | undefined, performing: boolean, input: IdleStepInput, unposed: boolean): IdleRefusalReason | null {
  if (!performing)
    return 'mode'
  if (input.blocked)
    return 'blocked'
  if (!order.requested && current !== undefined)
    return 'busy'
  if (!order.requested && order.act !== 'sleep' && input.away)
    return 'away'
  return unposed ? 'unposed' : null
}

/** Rise over `attack`, hold, fall over `release`; 0 outside. Zero slope at every joint. */
function trapezoid(age: number, attack: number, hold: number, release: number) {
  if (age <= 0 || age >= attack + hold + release)
    return 0
  if (age < attack)
    return minJerk(age / attack)
  return age < attack + hold ? 1 : 1 - minJerk((age - attack - hold) / release)
}

function raisedCosine(u: number) {
  return u <= 0 || u >= 1 ? 0 : 0.5 - 0.5 * Math.cos(2 * Math.PI * u)
}

function neutral(): IdleOutput {
  return { head: [0, 0, 0], body: [0, 0, 0], lidClose: 0, eyeOpen: 1, eyeOpenHint: 0, browY: 0, mouthForm: 0, eyeSmile: 0, mouthOpen: 0, amplitudeScale: 1, shiftRateScale: 1, continuousScale: 1, blinkIntervalScale: 1, breathPeriodScale: 1, blinkHold: false, carriedHead: [0, 0, 0] }
}

/** A behaviour started, or the one that ran ended; `behaviour` names it in both cases. */
export interface IdleBehaviourReport {
  phase: 'start' | 'end'
  behaviour: IdleBehaviourKind
  /**
   * The intent that started the behaviour (`IdleBehaviourRecord.intentId`), on its start and its end, so a host seeds
   * what it marks the behaviour with from the mind's order; null when the reader was not given one.
   */
  intentId: string | null
  /** Only on the start of a sway that bound to the beat clock: the clock's beat length and the sway's beats per cycle. */
  groove?: { beatSeconds: number, beatsPerCycle: number }
}

/**
 * Turns successive reads of the layer's `seq` and `behaviour` into start and end reports, each behaviour reported
 * once. A reader that samples once per frame uses it to follow behaviours without an observer.
 */
export class IdleBehaviourReports {
  private behaviour: IdleBehaviourKind | null = null
  private intentId: string | null = null
  private seq = 0

  /**
   * The reports since the previous read, an end before the start that follows it. A start carries `groove` when the
   * state's `grooveLock` belongs to the behaviour that started.
   */
  read(state: { seq: number, behaviour: IdleBehaviourKind | null, intentId?: string | null, grooveLock?: IdleGrooveLock | null }): IdleBehaviourReport[] {
    const reports: IdleBehaviourReport[] = []
    const restarted = state.seq !== this.seq
    if (this.behaviour !== null && (restarted || state.behaviour === null))
      reports.push({ phase: 'end', behaviour: this.behaviour, intentId: this.intentId })
    if (state.behaviour !== null && (restarted || this.behaviour === null)) {
      const lock = state.grooveLock
      const intentId = state.intentId ?? null
      reports.push(lock && lock.seq === state.seq
        ? { phase: 'start', behaviour: state.behaviour, intentId, groove: { beatSeconds: lock.beatSeconds, beatsPerCycle: lock.beatsPerCycle } }
        : { phase: 'start', behaviour: state.behaviour, intentId })
      this.intentId = intentId
    }
    this.behaviour = state.behaviour
    this.seq = state.seq
    return reports
  }
}

/** The output while nothing contributes; shared, so a quiet layer allocates nothing per step. Never written. */
const idleRest: IdleOutput = Object.freeze(neutral())

/** How far the slow mood and the hour move the user's Natural energy setting; 0 for a neutral drive. */
export function idleEnergyOffset(drive: NaturalIdleDrive | null): number {
  return drive === null ? 0 : 0.3 * finite(drive.energy) - 0.15 * clamp01(drive.sleepiness)
}

/**
 * Self-directed idle behaviour: named activities of a few seconds each, sleep, and the body language around a
 * reach-out. The character mind decides what starts when (its idle policy runs `idle-schedule.ts`); this layer plays
 * its orders and reports what it saw.
 *
 * - The layer is inert until the host sets a drive. Without one it starts nothing, refuses every order, and adds
 *   nothing, so every seeded run from before it existed replays unchanged.
 * - An order starts at the next step if she is free for it, else the layer reports it `refused`. Each act's shape
 *   (side, durations, keys, glances, count, variant) is drawn from `createRandomStream(order.seed)`, so every stage
 *   that receives the order draws the same shape. A cue's shape comes from this layer's own stream.
 * - An activity yields at once to anything she must answer: speech, thinking, listening, a poke, a pet, an emotion,
 *   a cue gesture, a cursor she noticed. It fades out over 0.4 s and releases the gaze.
 * - She wakes from sleep when the `wake` input asks, or with a start on `rouse`; a requested sleep wakes after 24 s.
 * - `view` and `takeReports` tell the mind what she can see and what started and ended, in order.
 *
 * Time is seconds of active motion. Call `step` once per grid step, then read `output`.
 */
export class NaturalIdleActivities {
  /** The contribution of the latest `step`; treat it as read-only. */
  output: IdleOutput = idleRest
  /** Increments each time a behaviour starts, so a host that samples per frame never misses a short one. */
  seq = 0
  /** The latest behaviour started, kept after it ends; null before the first. */
  record: IdleBehaviourRecord | null = null
  /** The latest sway that bound to the beat clock, kept after it ends; null before the first. */
  grooveLock: IdleGrooveLock | null = null
  /** What she could see at the latest step; a new object only when a field changed. Null before the first step. */
  view: IdleView | null = null

  private drive: NaturalIdleDrive | null = null
  private readonly clips: Clip[] = []
  private pendingCue: { kind: IdleCueKind, intentId: string | null } | null = null
  private readonly orders: IdleOrder[] = []
  private readonly reports: IdleReport[] = []
  /** Start time of the latest about-to-speak hold, which a let-go may answer. */
  private heldAt: number | null = null
  /** Start time of the about-to-speak hold that a let-go already answered. */
  private answeredHold: number | null = null
  private eyesUntil = 0
  /** The latest errand started, kept after it ends; null before the first. */
  errand: IdleErrandRecord | null = null
  private errandSeq = 0
  private readonly errandAnswers: { seq: number, outcome: 'done' | 'refused' }[] = []

  /** `random` draws the shapes of cues only; an ordered act draws from its own seed. */
  constructor(private readonly random: RandomStream) {}

  /** Whether any behaviour, running or fading out, contributes to `output`. */
  get contributing(): boolean {
    return this.clips.length > 0
  }

  /** The behaviour she is in now, or `null` between behaviours and while one fades out. */
  get behaviour(): IdleBehaviourKind | null {
    return this.active?.kind ?? null
  }

  /** `null` switches the layer off; a running behaviour then fades out at the next step. A drive of equal values keeps the current one. */
  setDrive(drive: NaturalIdleDrive | null) {
    if (!sameIdleDrive(drive, this.drive))
      this.drive = drive === null ? null : { ...drive }
  }

  /** How far the drive moves the Natural energy; 0 without a drive. */
  get energyOffset() {
    return idleEnergyOffset(this.drive)
  }

  /** Requests a reach-out cue; it starts at the next step and is dropped when the layer is off or she is busy. */
  cue(kind: IdleCueKind, intentId: string | null) {
    this.pendingCue = { kind, intentId }
  }

  /**
   * Queues what the mind decided, applied at the next step after any cue of that step. An act starts if she is free:
   * performing, not blocked, nothing running, and, for an act other than sleep, the user not away. A requested act
   * needs only performing and a free head, starts in place of the running one, and a requested `sleep` does not need
   * the user away and wakes after 24 s. A held posture also needs her standing, still, with the user present, on a
   * body that can show it. An errand starts if the drive lists it and she is free for it. Anything else is reported
   * `refused`.
   */
  order(order: IdleOrder) {
    this.orders.push(order)
  }

  /** Reports `refused` for an order the host cannot hand to the layer, such as one that arrives while it is suspended. */
  refuse(order: IdleOrder, reason: IdleRefusalReason) {
    this.reports.push({ kind: 'refused', intentId: order.id, reason })
  }

  /** Moves the reports since the previous call into `into`, in the order they happened. */
  drainReports(into: IdleReport[]) {
    if (this.reports.length === 0)
      return
    into.push(...this.reports)
    this.reports.length = 0
  }

  /**
   * The realiser's answer to errand `seq`, applied at the next step: `refused` when it could not take it, `done` when
   * it took it (an unasked clip or a wander the director accepted) or finished it early (a pastime the user put away).
   * An answer to an errand that already ended is ignored.
   */
  answerErrand(seq: number, outcome: 'done' | 'refused') {
    this.errandAnswers.push({ seq, outcome })
  }

  /** Whether this layer holds the gaze at `at`, so autonomous attention shifts must wait. */
  eyesOwned(at: number) {
    return at < this.eyesUntil
  }

  /** Advances to the step that starts at `at` and samples the output at its end, `at + dt`. */
  step(at: number, dt: number, input: IdleStepInput, gaze: NaturalGazeLayer) {
    const drive = this.drive
    const performing = input.mode === 'idle' || input.mode === 'watching'
    let current = this.active

    if (current) {
      // Waiting to speak outlives the thinking mode of her own turn; everything else ends when a mode claims her.
      const claimed = current.kind === 'about-to-speak' ? input.mode === 'talking' || input.mode === 'listening' : !performing
      const interrupted = current.kind === 'sleep' ? input.rouse : input.interrupt
      const unposed = postures.has(current.kind) && postureEnds(input)
      if (drive === null || claimed || interrupted || unposed)
        this.release(current, at, current.kind === 'sleep' && interrupted ? startledWakeSeconds : interruptSeconds, gaze)
      else if (current.kind === 'sleep' && (input.wake || (current.requested && at >= current.end)))
        this.wake(current, at, gaze, input.wake)
      else if (current.kind === 'about-to-speak' && at - current.start >= aboutToSpeakMaxSeconds)
        this.release(current, at, 0.6, gaze)
      else if (at >= current.end)
        this.finish(current, at)
      current = this.active
    }
    for (let i = this.clips.length - 1; i >= 0; i--) {
      const clip = this.clips[i]
      if (clip.releasedAt !== null && at >= clip.releasedAt + clip.releaseSeconds)
        this.clips.splice(i, 1)
    }

    this.updateErrand(at, drive, input, current)
    if (drive === null) {
      this.pendingCue = null
      for (const order of this.orders.splice(0))
        this.refuse(order, 'off')
      this.updateView(null, input, undefined)
      this.advanceGrooves(at + dt, input.beatClock)
      this.sample(at + dt)
      return
    }

    const cue = this.pendingCue
    this.pendingCue = null
    if (cue?.kind === 'about-to-speak' && performing && !input.blocked && current?.kind !== 'sleep') {
      if (current)
        this.release(current, at, interruptSeconds, gaze)
      current = this.start('about-to-speak', at, drive, input, this.random, cue.intentId, gaze.fixationPoint)
      this.heldAt = at
    }
    else if (cue?.kind === 'let-go' && performing && !input.blocked) {
      // A slow model can decide after the hold ran out; she still lets the thought go if nothing else started since.
      const held = this.heldAt
      const recent = !current && held !== null && at - held <= letGoWindowSeconds && this.answeredHold !== held
      if (current?.kind === 'about-to-speak' || recent) {
        if (current)
          this.release(current, at, 0.5, gaze)
        current = this.start('let-go', at, drive, input, this.random, cue.intentId, gaze.fixationPoint)
        // One hold earns one let-go.
        this.answeredHold = held
      }
    }

    for (const order of this.orders.splice(0)) {
      if (order.kind === 'errand') {
        if (!this.errandFree(order.errand, drive, input, current)) {
          this.refuse(order, 'unavailable')
          continue
        }
        // Natural ends a pastime at its hold. A wander's hold is the stay its realiser keeps, and the realiser ends it.
        const end = order.errand === 'pastime' && order.holdSeconds !== null ? at + order.holdSeconds : Number.POSITIVE_INFINITY
        this.errand = { seq: ++this.errandSeq, kind: order.errand, start: at, end, holdSeconds: order.holdSeconds, pick: order.pick, endedAt: null, outcome: null }
        this.reports.push({ kind: 'errand-started', intentId: order.id, seq: this.errand.seq, errand: order.errand })
        continue
      }
      // Even when asked for, a posture is refused where it would end at once, or where the body cannot show it: it would
      // hold the idle slot for minutes with nothing to see.
      const unreachable: readonly IdleBehaviourKind[] = drive.unreachable ?? []
      const unposed = postures.has(order.act) && (postureEnds(input) || drive.body !== true || unreachable.includes(order.act))
      const refusal = actRefusal(order, current, performing, input, unposed)
      if (refusal !== null) {
        this.refuse(order, refusal)
        continue
      }
      if (current)
        this.release(current, at, interruptSeconds, gaze)
      current = this.start(order.act, at, drive, input, createRandomStream(order.seed), order.id, gaze.fixationPoint)
      if (order.requested) {
        current.requested = true
        if (order.act === 'sleep')
          current.end = at + playedSleepSeconds
      }
    }

    for (const clip of this.clips) {
      if (clip.releasedAt !== null)
        continue
      while (clip.glances.length > 0 && at >= clip.glances[0].at) {
        const glance = clip.glances.shift()!
        if (glance.back && gaze.claim?.source !== 'idle-act')
          continue
        // A refused glance is dropped; the act goes on without it.
        const until = gaze.glance({ source: voiceCues.has(clip.kind) ? 'voice-cue' : 'idle-act', point: glance.point, hold: glance.hold }, at)
        if (until !== null)
          this.eyesUntil = Math.max(this.eyesUntil, until)
      }
      const form = clip.form
      if (form?.kind === 'fly-follow' && at - clip.start < form.catch + form.pursuit)
        gaze.pursueGlance('idle-act', flyPoint(form.path, (at - clip.start - form.catch) / form.pursuit))
    }
    this.updateView(drive, input, current)
    this.advanceGrooves(at + dt, input.beatClock)
    this.sample(at + dt)
  }

  /**
   * The phase of the latest behaviour while it is a sway bound to the beat and still contributes, in radians at the
   * latest step's end; null otherwise. A host that plays its own form of the sway plays it at this phase.
   */
  get groovePhase(): number | null {
    const seq = this.record?.seq
    const clip = this.clips.find(candidate => candidate.seq === seq)
    return clip?.groove?.phase ?? null
  }

  /**
   * Advances each bound sway to `time`: at the clock's rate, plus a pull toward the phase the clock asks for over
   * `grooveLagSeconds`, by the nearest turn. While the clock is unlocked the sway keeps its last rate.
   */
  private advanceGrooves(time: number, clock: BeatClockState) {
    const position = beatAt(clock, time)
    for (const clip of this.clips) {
      const groove = clip.groove
      if (groove === null)
        continue
      const seconds = time - groove.at
      if (position !== null)
        groove.rate = 2 * Math.PI / (groove.beatsPerCycle * position.beatSeconds)
      groove.phase += groove.rate * seconds
      if (position !== null)
        groove.phase += nearestTurn(grooveTarget(position.beats, groove.beatsPerCycle) - groove.phase) * Math.min(1, seconds / grooveLagSeconds)
      groove.at = time
    }
  }

  /** Whether an errand may start now: the drive lists it, none runs, and she is free for it, as the schedule's hazard requires. */
  private errandFree(kind: IdleErrandKind, drive: NaturalIdleDrive, input: IdleStepInput, current: Clip | undefined) {
    const open = this.errand !== null && this.errand.endedAt === null
    const performing = input.mode === 'idle' || input.mode === 'watching'
    if (open || !performing || input.away || !(drive.errands ?? []).includes(kind))
      return false
    if (kind === 'idle-clip')
      return current === undefined && !input.blocked
    return kind !== 'pastime' || current?.kind !== 'sleep'
  }

  /** Replaces `view` when a field changed; a view without a drive is the dormant view. */
  private updateView(drive: NaturalIdleDrive | null, input: IdleStepInput, current: Clip | undefined) {
    const errand = this.errand !== null && this.errand.endedAt === null ? this.errand : null
    const view = this.view
    if (drive === null) {
      if (view === null || view.drive !== null || view.current !== null || view.errand !== null)
        this.view = dormantIdleView(true)
      return
    }
    if (view !== null && view.drive === drive && view.mode === input.mode && view.away === input.away && view.blocked === input.blocked
      && view.current?.seq === current?.seq && view.errand?.seq === errand?.seq) {
      return
    }
    this.view = {
      drive,
      active: true,
      mode: input.mode,
      away: input.away,
      blocked: input.blocked,
      current: current ? { seq: current.seq, kind: current.kind } : null,
      errand: errand && { seq: errand.seq, kind: errand.kind },
    }
  }

  /** Applies the realisers' answers and ends an errand she is no longer free for. */
  private updateErrand(at: number, drive: NaturalIdleDrive | null, input: IdleStepInput, current: Clip | undefined) {
    const errand = this.errand
    const answers = this.errandAnswers.splice(0)
    if (errand === null || errand.endedAt !== null)
      return
    const answer = answers.find(candidate => candidate.seq === errand.seq)
    const performing = input.mode === 'idle' || input.mode === 'watching'
    // A pastime is put away to talk, while the user is away and before she sleeps, as `decideIdleProp`'s `free` had it.
    const unfree = drive === null || !(drive.errands ?? []).includes(errand.kind)
      || (errand.kind === 'pastime' && (!performing || input.away || current?.kind === 'sleep'))
    const outcome = answer?.outcome ?? (unfree ? 'interrupted' : at >= errand.end ? 'done' : null)
    if (outcome === null)
      return
    this.errand = { ...errand, endedAt: at, outcome }
    this.reports.push({ kind: 'errand-ended', seq: errand.seq, errand: errand.kind, outcome })
  }

  private get active(): Clip | undefined {
    return this.clips.find(clip => clip.releasedAt === null)
  }

  /** Marks the record of `clip` released, if it is still the latest behaviour. */
  private released(clip: Clip) {
    if (this.record?.seq === clip.seq)
      this.record = { ...this.record, releasedAt: clip.releasedAt, releaseSeconds: clip.releaseSeconds }
  }

  private release(clip: Clip, at: number, seconds: number, gaze: NaturalGazeLayer) {
    clip.releasedAt = at
    clip.releaseSeconds = seconds
    this.released(clip)
    clip.glances.length = 0
    // The gaze returns to her own fixations at once, unless whatever claimed her already holds it with a glance.
    if (at < this.eyesUntil) {
      gaze.endHold(at, ownGlances)
      this.eyesUntil = at
    }
    this.reports.push({ kind: 'ended', seq: clip.seq, act: clip.kind, how: 'released' })
  }

  private finish(clip: Clip, at: number) {
    // The shape has already returned to zero, so the clip retires without a fade.
    clip.releasedAt = at
    clip.releaseSeconds = 0
    this.released(clip)
    this.reports.push({ kind: 'ended', seq: clip.seq, act: clip.kind, how: 'finished' })
  }

  private wake(clip: Clip, at: number, gaze: NaturalGazeLayer, asked: boolean) {
    clip.releasedAt = at
    clip.releaseSeconds = IDLE_WAKE_SECONDS
    this.released(clip)
    // The eyes are already on the user when the lids open.
    const until = gaze.glance({ source: 'sleep-wake', point: { x: 0, y: 0 }, hold: IDLE_WAKE_SECONDS + 0.6 }, at)
    if (until !== null)
      this.eyesUntil = Math.max(this.eyesUntil, until)
    this.reports.push({ kind: 'ended', seq: clip.seq, act: clip.kind, how: asked ? 'woken-on-request' : 'woken' })
  }

  /** Starts `kind`, drawing its shape from `random`; `intentId` names the order or the cue intent that started it. */
  private start(kind: IdleBehaviourKind, at: number, drive: NaturalIdleDrive, input: IdleStepInput, random: RandomStream, intentId: string | null, looking: GazePoint): Clip {
    const between = (min: number, max: number) => min + (max - min) * random()
    const drawnSide: -1 | 1 = random() < 0.5 ? -1 : 1
    const inwardSide: -1 | 1 = Math.abs(input.placement) > 0.1 ? (input.placement > 0 ? 1 : -1) : drawnSide
    const clip: Clip = { seq: this.seq + 1, kind, start: at, end: at, releasedAt: null, releaseSeconds: 0, side: drawnSide, requested: false, headOnly: !drive.body, form: null, period: 2, tone: 0, keys: [], glances: [], count: 1, variant: 0, phases: [], groove: null }
    if (isIdleScriptedKind(kind)) {
      // Natural resolves the whole timing record once; the host plays the same phases from the same start.
      const script = resolveIdleScript(kind, drawnSide, random)
      clip.variant = script.variant
      clip.phases = [...script.phases]
      clip.end = at + clip.phases.reduce((sum, seconds) => sum + seconds, 0)
      for (const glance of script.glances)
        clip.glances.push({ at: at + glance.at, point: glance.point, hold: glance.hold })
    }
    switch (kind) {
      case 'stretch':
        clip.end = at + 5.2
        break
      case 'yawn':
        clip.end = at + 5.4
        break
      case 'look-around': {
        const count = 2 + Math.floor(random() * 3)
        let side = drawnSide
        let t = 0
        clip.keys.push({ t: 0, x: 0, y: 0 })
        for (let i = 0; i < count; i++) {
          const point = { x: side * between(0.35, 0.7), y: between(-0.12, 0.22) }
          const hold = between(1.2, 2.6)
          clip.glances.push({ at: at + t, point, hold })
          // The eyes lead; the head follows 80 ms later and covers half of the turn.
          clip.keys.push({ t: t + 0.08, x: 0.55 * point.x, y: 0.4 * point.y })
          t += hold + 0.1
          if (random() < 0.7)
            side = side === 1 ? -1 : 1
        }
        clip.keys.push({ t, x: 0, y: 0 })
        clip.end = at + t + lookMoveSeconds + 0.1
        break
      }
      case 'check-in': {
        const duration = between(2.4, 4.2)
        clip.end = at + duration
        // An upset mood looks without smiling.
        clip.tone = finite(drive.valence) < -0.3 ? 0 : clamp01(0.5 + finite(drive.valence))
        clip.glances.push({ at, point: { x: 0, y: 0 }, hold: duration - 0.5 })
        break
      }
      case 'peer': {
        const duration = between(5, 9)
        clip.end = at + duration
        clip.side = inwardSide
        // Small saccades across the content, like reading along.
        for (let t = 0; t < duration - 1.2;) {
          const hold = Math.min(between(1.2, 2.4), duration - 1 - t)
          clip.glances.push({ at: at + t, point: { x: input.screenPoint.x + between(-0.08, 0.08), y: input.screenPoint.y + between(-0.04, 0.04) }, hold })
          t += hold + 0.05
        }
        break
      }
      case 'zone-out': {
        const duration = between(8, 18)
        clip.end = at + duration
        clip.glances.push({ at, point: { x: drawnSide * between(0.2, 0.4), y: between(-0.3, -0.15) }, hold: duration - 0.8 })
        break
      }
      case 'nod-off': {
        const cycles = 2 + Math.floor(random() * 2)
        let t = 0
        for (let i = 0; i < cycles; i++) {
          // Each droop is shorter than the last: she fights it less each time.
          const droop = between(2.5, 4) * 0.8 ** i
          clip.keys.push({ t, x: droop, y: 0 })
          t += droop + nodJerkSeconds + nodSettleSeconds
        }
        clip.end = at + t
        // Half of the time she checks whether anyone saw.
        if (random() < 0.5)
          clip.glances.push({ at: at + t - nodSettleSeconds + 0.2, point: { x: 0, y: 0 }, hold: 0.9 })
        break
      }
      case 'sway': {
        clip.end = at + between(8, 16)
        clip.period = between(1.7, 2.3)
        clip.tone = clamp01(0.5 + finite(drive.valence))
        // Binds only at the start (CM5b D3), so a sway that starts unbound plays exactly as before the beat clock.
        const position = beatAt(input.beatClock, at)
        if (position !== null) {
          const cycle = (beats: number) => Math.abs(beats * position.beatSeconds - clip.period)
          // The smaller count wins a tie.
          const beatsPerCycle = grooveBeatsPerCycle.reduce((best, beats) => cycle(beats) < cycle(best) ? beats : best)
          clip.groove = { beatsPerCycle, phase: grooveTarget(position.beats, beatsPerCycle), rate: 2 * Math.PI / (beatsPerCycle * position.beatSeconds), at }
          this.grooveLock = { seq: clip.seq, at, beatSeconds: position.beatSeconds, beatsPerCycle }
        }
        break
      }
      case 'sleep':
        clip.end = Number.POSITIVE_INFINITY
        clip.period = drive.body ? 0 : sleepNod.sink + sleepNod.rise + sleepNod.pause
        break
      case 'about-to-speak':
        clip.end = Number.POSITIVE_INFINITY
        clip.glances.push({ at, point: { x: 0, y: 0 }, hold: aboutToSpeakMaxSeconds })
        break
      case 'let-go':
        clip.end = at + 2.6
        clip.tone = clamp01(-finite(drive.valence))
        clip.glances.push({ at: at + 0.1, point: { x: drawnSide * 0.42, y: -0.2 }, hold: 1.5 })
        break
      // The whole-body kinds take their duration ranges and repeats from architecture 4e; the host plays their form.
      case 'sigh':
        clip.end = at + between(2.8, 4)
        break
      case 'shoulder-roll':
        clip.end = at + between(3, 4.5)
        // Half of the time the neck stretch repeats on the other side.
        clip.count = random() < 0.5 ? 2 : 1
        break
      case 'shift-stance':
        // 4e's 1.2 to 1.8 s and a second: the body's weight transfer, fitted to capture of standing people, takes a
        // second longer to unload the foot that re-plants (`STAND_FIT` in `@proj-airi/motion-driver-humanoid`).
        clip.end = at + between(2.2, 2.8)
        break
      case 'contrapposto':
        // S5b: her weight goes over in 1.5 s, is held as a posture, and the hip comes back in 1.5 s (`contrapposto` in
        // the act layer).
        clip.end = at + 1.5 + drawPostureHold(random) + 1.5
        break
      case 'clasp-hands':
        clip.end = at + between(4, 9)
        clip.variant = random() < 0.5 ? 0 : 1
        break
      case 'hair-touch':
        clip.end = at + between(2.2, 3)
        break
      case 'heel-rock':
        clip.end = at + between(1.5, 2.5)
        clip.count = random() < 0.5 ? 2 : 3
        // Variant 1 bounces on the heels: twice the raises, quicker and smaller (the idle variance plan's family D). It
        // lasts long enough for each to take 0.3 s, the shortest raise the body plays.
        clip.variant = random() < 0.5 ? 0 : 1
        if (clip.variant === 1)
          clip.end = Math.max(clip.end, at + 0.6 * clip.count)
        break
      case 'arm-swing':
        clip.end = at + between(2, 4)
        clip.count = random() < 0.5 ? 2 : 3
        break
      case 'hand-inspect': {
        // 4e act 5 draws 2.5 to 4 s; the hand needs 0.7 s to rise and 1 s to come home, so the look lasts at least 1.5 s.
        // Variant 0 checks the nails with the fingers curled toward the palm, variant 1 with the hand flat, its back up.
        const duration = between(3.2, 4.4)
        clip.end = at + duration
        clip.variant = random() < 0.5 ? 0 : 1
        // The eyes go down to the hand once it is on its way and leave it as it goes home. The point is only where the
        // hand roughly is: a host that plays the act aims the claim at the hand itself (`BodyPerformanceInput.gaze`).
        clip.glances.push({ at: at + HAND_INSPECT_LOOK.from, point: { x: -drawnSide * 0.15, y: -0.5 }, hold: duration - HAND_INSPECT_LOOK.from - HAND_INSPECT_LOOK.before })
        break
      }
    }
    if (clip.headOnly)
      clip.form = drawHeadForm(clip, at, drive, input, random, looking)
    this.record = {
      seq: clip.seq,
      kind,
      intentId,
      start: at,
      end: clip.end,
      releasedAt: null,
      releaseSeconds: 0,
      side: clip.side,
      period: clip.period,
      tone: clip.tone,
      count: clip.count,
      variant: clip.variant,
      keys: clip.keys.map(key => ({ ...key })),
      glances: clip.glances.map(glance => ({ at: glance.at - at, x: glance.point.x, y: glance.point.y, hold: glance.hold })),
      phases: [...clip.phases],
    }
    this.clips.push(clip)
    this.reports.push({ kind: 'started', intentId, seq: clip.seq, act: kind })
    this.seq++
    return clip
  }

  private sample(time: number) {
    if (this.clips.length === 0) {
      this.output = idleRest
      return
    }
    const out = neutral()
    let calmAmplitude = 0
    let calmShift = 0
    let calmContinuous = 0
    for (const clip of this.clips) {
      const gain = clip.releasedAt === null ? 1 : clip.releaseSeconds <= 0 ? 0 : 1 - minJerk((time - clip.releasedAt) / clip.releaseSeconds)
      if (gain <= 0)
        continue
      const age = time - clip.start
      const s = clip.side
      const head = (x: number, y: number, z: number) => {
        out.head[0] += gain * x
        out.head[1] += gain * y
        out.head[2] += gain * z
      }
      const body = (x: number, y: number, z: number) => {
        out.body[0] += gain * x
        out.body[1] += gain * y
        out.body[2] += gain * z
      }
      const calm = (amplitude: number, shift: number, continuous: number) => {
        calmAmplitude = Math.max(calmAmplitude, gain * amplitude)
        calmShift = Math.max(calmShift, gain * shift)
        calmContinuous = Math.max(calmContinuous, gain * continuous)
      }
      // A focus act's head turns with its look while it plays, and holds her blinks through its defining beat and the
      // saccade back. A released act fades with its head compensated as usual.
      const carry = (beat: boolean, x: number, y: number, z: number) => {
        if (clip.releasedAt !== null)
          return
        out.carriedHead[0] += x
        out.carriedHead[1] += y
        out.carriedHead[2] += z
        if (beat)
          out.blinkHold = true
      }
      switch (clip.kind) {
        case 'stretch': {
          // Arch back and up, squeeze the eyes, then settle a little lower than before.
          const e = trapezoid(age, 1.3, 1.6, 1.1)
          // The breath she held goes out as she drops back, a little below where she started.
          const settle = raisedCosine((age - 3.5) / 1.7)
          head(s * 0.1 * e, 0.45 * e - 0.14 * settle, s * 0.3 * e)
          body(s * 0.12 * e, 0.6 * e - 0.2 * settle, s * 0.3 * e)
          out.lidClose = Math.max(out.lidClose, gain * 0.95 * trapezoid(age - 0.5, 0.6, 1.7, 0.7))
          out.browY += gain * (0.3 * e - 0.1 * settle)
          out.mouthForm -= gain * 0.25 * e
          out.mouthOpen += gain * 0.12 * settle
          calm(0.7 * e, 0.5 * e, 0.7 * e)
          break
        }
        case 'yawn': {
          const e = trapezoid(age, 1.4, 1.1, 1.1)
          // Heavy lids for a moment after the mouth has closed.
          const after = trapezoid(age - 3.4, 0.4, 0.8, 0.8)
          head(0, 0.3 * e - 0.05 * after, s * 0.12 * e)
          body(0, 0.35 * e, s * 0.1 * e)
          out.mouthOpen += gain * e
          out.mouthForm -= gain * 0.3 * e
          out.lidClose = Math.max(out.lidClose, gain * 0.9 * trapezoid(age - 0.7, 0.7, 1.1, 0.7))
          out.eyeOpen *= 1 - gain * 0.25 * after
          out.browY += gain * 0.4 * e
          calm(0.6 * e, 0.5 * e, 0.6 * e)
          break
        }
        case 'look-up': {
          const form = clip.form
          if (form?.kind !== 'look-up')
            break
          // The eyes and brows go up at the start; the chin follows `lead` later and the tilt develops during the hold.
          // The eyes then go back to where she looked before, and the head settles `returnLag` after them.
          const back = form.lead + form.rise + form.hold
          const e = trapezoid(age - form.lead, form.rise, form.hold + form.returnLag, form.settle)
          const tilt = trapezoid(age - form.lead - form.rise, form.tiltSeconds, form.hold + form.returnLag - form.tiltSeconds, form.settle)
          const eyes = trapezoid(age, 0.25, back - 0.25, form.returnLag + 0.3)
          // Her gaze is in viewer coordinates, opposite the script's anatomical side.
          const [x, y, z] = [form.reach * -s * 0.16 * e, form.reach * form.lift * e, form.reach * s * form.tilt * tilt]
          head(x, y, z)
          out.browY += gain * form.face * form.brow * eyes
          out.mouthOpen += gain * form.face * form.mouth * e
          calm(0.65 * e, 0.5 * e, 0.5 * e)
          carry(age < back + backSaccadeSeconds, x, y, z)
          break
        }
        case 'fly-follow': {
          const form = clip.form
          if (form?.kind !== 'fly-follow')
            break
          // The eyes find the fly and rest on it for the catch, then pursue it. The head turns after the catch and trails
          // the eyes by `lag` along the same path. Once the fly is gone the eyes go back and the head settles after them.
          const gone = form.catch + form.pursuit
          const ease = trapezoid(age - form.catch, 0.5, gone + flyReturnLag - form.catch - 0.5, flySettleSeconds - flyReturnLag)
          const point = flyPoint(form.path, (age - form.catch - form.lag) / form.pursuit)
          const x = form.reach * form.follow * point.x * ease
          const y = form.reach * form.follow * point.y * ease
          head(x, y, -0.5 * x)
          body(0.3 * x, 0, 0)
          out.browY += gain * form.face * form.brow * trapezoid(age, 0.25, gone - 0.25, 0.5)
          out.mouthOpen += gain * form.face * 0.08 * ease
          const after = form.smile * trapezoid(age - gone + 0.2, 0.3, 0.3, 0.5)
          out.mouthForm += gain * form.face * after
          out.eyeSmile += gain * form.face * after
          calm(0.5 * ease, 0.5 * ease, 0.3 * ease)
          carry(age < gone + backSaccadeSeconds, x, y, -0.5 * x)
          break
        }
        case 'look-around': {
          const ease = trapezoid(age, calmEaseSeconds, clip.end - clip.start - 2 * calmEaseSeconds, calmEaseSeconds)
          let x = 0
          let y = 0
          for (let i = 1; i < clip.keys.length; i++) {
            const key = clip.keys[i]
            if (age < key.t)
              break
            const from = clip.keys[i - 1]
            const u = minJerk((age - key.t) / lookMoveSeconds)
            x = from.x + (key.x - from.x) * u
            y = from.y + (key.y - from.y) * u
          }
          head(x, y, 0)
          body(0.3 * x, 0, 0)
          calm(0.5 * ease, 0.5 * ease, 0.3 * ease)
          break
        }
        case 'check-in': {
          const e = trapezoid(age, 0.5, clip.end - clip.start - 1.3, 0.8)
          const form = clip.form
          if (form?.kind === 'check-in') {
            // Meet the viewer's eyes, dip in greeting and come back up, then hold the tilt as the smile settles.
            const dip = raisedCosine((age - form.nodAt) / form.nodSeconds)
            const again = raisedCosine((age - form.nodAt - 0.85 * form.nodSeconds) / checkInSecondNodSeconds)
            head(0, form.reach * (0.06 * e - form.nodDepth * dip - form.second * again), form.reach * s * form.tilt * e)
            body(0, 0, form.reach * s * 0.15 * e)
            if (form.closedSmile) {
              // The eyes close briefly at the bottom of the dip.
              out.lidClose = Math.max(out.lidClose, gain * form.face * trapezoid(age - form.nodAt - 0.5 * form.nodSeconds + 0.2, 0.14, 0.18, 0.22))
            }
            out.eyeSmile += gain * form.face * 0.6 * clip.tone * e
            out.mouthForm += gain * form.face * clip.tone * (0.45 * e + 0.6 * dip)
            out.browY += gain * form.face * form.brow * e
          }
          else {
            head(0, 0.06 * e, s * 0.2 * e)
            body(0, 0, s * 0.15 * e)
            out.eyeSmile += gain * 0.6 * clip.tone * e
            out.mouthForm += gain * 0.45 * clip.tone * e
            out.browY += gain * 0.22 * e
          }
          // A calmer posture brings the head back toward the camera while she looks.
          calm(0.5 * e, 0.5 * e, 0.3 * e)
          break
        }
        case 'peer': {
          const e = trapezoid(age, 0.9, clip.end - clip.start - 2, 1.1)
          const form = clip.form
          if (form?.kind === 'peer') {
            // Partway through the scan she leans in for a closer look, then eases back before she leaves the screen.
            const closer = form.closer * trapezoid(age - form.closerAt, 0.45, form.closerSeconds - 0.9, 0.45)
            head(form.reach * s * (0.3 * e + 0.12 * closer), form.reach * (-0.14 * e - 0.13 * closer), form.reach * s * (0.1 * e + 0.22 * closer))
            body(form.reach * s * 0.35 * e, form.reach * -0.4 * e, form.reach * s * 0.2 * e)
            out.eyeOpen *= 1 - gain * form.face * (0.15 * e + 0.1 * closer)
            out.browY += gain * form.face * (form.brow * closer - 0.15 * e)
          }
          else {
            head(s * 0.3 * e, -0.14 * e, s * 0.1 * e)
            body(s * 0.35 * e, -0.4 * e, s * 0.2 * e)
            out.eyeOpen *= 1 - gain * 0.15 * e
            out.browY -= gain * 0.15 * e
          }
          calm(0.4 * e, 0.5 * e, 0.3 * e)
          break
        }
        case 'zone-out': {
          const e = trapezoid(age, 1.5, clip.end - clip.start - 2.1, 0.6)
          // The head lifts a little as she comes back.
          head(s * 0.08 * e, -0.14 * e + 0.08 * raisedCosine((age - (clip.end - clip.start - 0.9)) / 0.9), s * 0.14 * e)
          body(0, -0.15 * e, s * 0.1 * e)
          out.eyeOpen *= 1 - gain * 0.3 * e
          out.mouthOpen += gain * 0.07 * e
          out.blinkIntervalScale *= 1 + gain * 0.8 * e
          out.breathPeriodScale *= 1 + gain * 0.15 * e
          calm(0.5 * e, 0.6 * e, 0.5 * e)
          break
        }
        case 'nod-off': {
          let pitch = 0
          let lid = 0
          let hint = 0
          for (const cycle of clip.keys) {
            const local = age - cycle.t
            const droop = cycle.x
            if (local < 0 || local >= droop + nodJerkSeconds + nodSettleSeconds)
              continue
            if (local < droop) {
              const u = local / droop
              pitch = -0.5 * u ** 1.5
              lid = 0.85 * minJerk(u)
            }
            else if (local < droop + nodJerkSeconds) {
              const v = minJerk((local - droop) / nodJerkSeconds)
              pitch = -0.5 + 0.6 * v
              lid = 0.85 * (1 - v)
              hint = 0.12 * v
            }
            else {
              const w = minJerk((local - droop - nodJerkSeconds) / nodSettleSeconds)
              pitch = 0.1 * (1 - w)
              hint = 0.12 * (1 - w)
            }
          }
          const ease = trapezoid(age, calmEaseSeconds, clip.end - clip.start - 2 * calmEaseSeconds, calmEaseSeconds)
          head(0, pitch, s * 0.25 * -pitch)
          out.lidClose = Math.max(out.lidClose, gain * lid)
          out.eyeOpenHint += gain * hint
          calm(0.5 * ease, 0.5 * ease, 0.4 * ease)
          break
        }
        case 'sway': {
          const e = trapezoid(age, 1.5, clip.end - clip.start - 3, 1.5)
          // A sway bound to the beat plays at its advanced phase; an unbound one computes it from its age, as before.
          const phase = clip.groove?.phase ?? 2 * Math.PI * age / clip.period
          // The head trails the body and bobs once per beat, twice per sway.
          head(0.08 * e * Math.sin(phase - Math.PI / 2), 0.05 * e * Math.sin(2 * phase), 0.2 * e * Math.sin(phase))
          body(0.3 * e * Math.sin(phase - 0.6), 0, 0.3 * e * Math.sin(phase - 0.6))
          out.mouthForm += gain * 0.2 * clip.tone * e
          out.eyeSmile += gain * 0.2 * clip.tone * e
          calm(0.3 * e, 0.5 * e, 0.2 * e)
          break
        }
        case 'sleep': {
          const e = minJerk(age / sleepSettleSeconds)
          const nodding = clip.period > 0
          // Deep, slow breathing shows on the dropped head; it is all a head-and-face character has to breathe with.
          const breath = e * Math.sin(2 * Math.PI * age / 6.5)
          // Once settled her head keeps sinking and floating back, each nod to a different depth, and never jerks awake.
          let nod = 0
          if (nodding && age > sleepSettleSeconds) {
            const index = Math.floor((age - sleepSettleSeconds) / clip.period)
            const local = age - sleepSettleSeconds - index * clip.period
            const depth = 0.55 + 0.45 * ((index * 0.618) % 1)
            nod = depth * (local < sleepNod.sink ? minJerk(local / sleepNod.sink) : 1 - minJerk((local - sleepNod.sink) / sleepNod.rise))
          }
          head(s * 0.06 * e, -0.42 * e - (nodding ? 0.05 : 0.03) * breath - 0.2 * nod, s * (0.24 * e + 0.07 * nod))
          body(0, -0.3 * e - (nodding ? 0.09 : 0.05) * breath - 0.08 * nod, s * 0.15 * e)
          out.mouthOpen += gain * 0.05 * e
          out.lidClose = Math.max(out.lidClose, gain * e)
          out.breathPeriodScale *= 1 + gain * 0.4 * e
          calm(0.65 * e, 0.6 * e, 0.7 * e)
          break
        }
        case 'about-to-speak': {
          // A small breath in and a lifted look, held while she decides.
          const e = minJerk(age / 0.5)
          head(0, 0.12 * e, 0)
          body(0, 0.28 * e, 0)
          out.browY += gain * 0.3 * e
          out.eyeOpenHint += gain * 0.12 * e
          // Lips parted on the breath in.
          out.mouthOpen += gain * 0.16 * e
          calm(0.4 * e, 0.5 * e, 0.3 * e)
          break
        }
        case 'let-go': {
          // The breath goes out and the look drops aside; a low mood shows it more.
          const e = trapezoid(age, 0.45, 1.2, 0.95)
          head(s * 0.22 * e, -0.16 * e, s * 0.08 * e)
          body(0, -0.25 * e, 0)
          out.mouthForm -= gain * 0.25 * (1 + clip.tone) * e
          out.browY -= gain * 0.15 * e
          out.eyeOpen *= 1 - gain * 0.15 * e
          calm(0.3 * e, 0.4 * e, 0.2 * e)
          break
        }
      }
    }
    out.amplitudeScale = 1 - calmAmplitude
    out.shiftRateScale = 1 - Math.min(maxShiftCalm, calmShift)
    out.continuousScale = 1 - calmContinuous
    this.output = out
  }
}
