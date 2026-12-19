import type { ExpressionPerformanceSettings, MoodDose, PerformanceEmotion } from '@proj-airi/stage-shared/expression-performance'
import type { PerformanceState } from '@proj-airi/stage-shared/performance-state'

import type { FaceBaseline } from './baseline'
import type { BeatClockState } from './beat-clock'
import type { NaturalBreathOutput } from './breath'
import type { CueGestureKind } from './cue-gestures'
import type { CursorOrder, CursorReport } from './cursor-notice'
import type { NaturalFaceOutput } from './face'
import type { NaturalBodyIntent, NaturalMotionEvent, NaturalMotionFrame, NaturalMotionObserver, NaturalMotionOptions, NaturalMotionVoice, NaturalRigTraits, NaturalTouchRegion } from './frame-types'
import type { GazePoint } from './gaze'
import type { IdleBehaviourKind, IdleBehaviourReport, IdleCueKind, IdleGrooveLock, NaturalIdleDrive } from './idle-activities'
import type { IdleErrandRecord } from './idle-errands'
import type { IdleOrder, IdleReport, IdleView } from './idle-schedule'
import type { NaturalEpisode } from './mood'
import type { PendingAction } from './pending-actions'
import type { Vec3 } from './posture'
import type { RandomStream } from './random'
import type { NaturalReviewGains, NaturalReviewState } from './review'

import { errorMessageFrom } from '@moeru/std'
import { defaultExpressionPerformanceSettings, PERFORMANCE_EMOTIONS } from '@proj-airi/stage-shared/expression-performance'

import { FaceBaselineFilter } from './baseline'
import { advanceBeatClock, initialBeatClock } from './beat-clock'
import { NaturalBlinkScheduler } from './blink'
import { NaturalBodyLayer } from './body'
import { NaturalBreathLayer } from './breath'
import { NaturalCueGestures } from './cue-gestures'
import { mapCursor, NaturalCursorAttention, releaseAt } from './cursor-attention'
import { naturalEmotions } from './emotions'
import { NaturalPerformanceEnergy } from './energy'
import { NaturalFaceLayer } from './face'
import { withHints } from './face-hints'
import { attentionShare, NaturalAttentionShifts, NaturalGazeLayer } from './gaze'
import { NaturalGestures } from './gestures'
import { NaturalHoldLayer } from './hold'
import { HungBodySmoothing } from './hung-body-smoothing'
import { IdleBehaviourReports, NaturalIdleActivities } from './idle-activities'
import { NaturalImpulses } from './impulses'
import { clamp, lerp, lerpRecord } from './interpolation'
import { NaturalMood } from './mood'
import { modulateByMood, moodMouthForm } from './mood-modulation'
import { startPending } from './pending-actions'
import { NaturalPlacement } from './placement'
import { NaturalPostureLayers, postureHomes } from './posture'
import { createRandomStream, deriveSeed } from './random'
import { neutralReviewGains } from './review'
import { NaturalSmileClosure } from './smile-closure'
import { NaturalSpeechEmphasis, SpeechOnsetShifts } from './speech-emphasis'
import { NaturalSwayLayer } from './sway'
import { NaturalPetLayer } from './touch'

export type { NaturalAttentionEvent, NaturalBodyIntent, NaturalGestureEvent, NaturalGlanceEvent, NaturalHoldEvent, NaturalIdleEvent, NaturalImpulseEvent, NaturalMotionEvent, NaturalMotionFrame, NaturalMotionObserver, NaturalMotionOptions, NaturalMotionPose, NaturalMotionVoice, NaturalPlacementEvent, NaturalTouchEvent } from './frame-types'

/**
 * Chat geometry and typing timing only, never text. Target is an eye-anchored offset in head widths, Y up. A sent
 * message or an opened chat reaches Natural as a read the character mind decided (`chatRead`), not through this input.
 */
export interface NaturalChatInput {
  target: GazePoint | null
  typing: boolean
}

/** A chat read the character mind decided: a sent message of `words` words, or a chat that unfolded (0 words). */
export interface NaturalChatRead {
  cue: 'sent' | 'unfold'
  words: number
}

/** A frame-local expression offset in normalized head units. It never enters a seeded process or persists to another frame. */
export interface NaturalExpressionTilt {
  headX: number
  headY: number
  headZ: number
  weight: number
}

/**
 * Where a look tool points: a normalized eye point, the cursor or the chat target of the frame that applies it, the
 * camera, away, or `null` for a missing target. A cursor or chat target that is gone then counts as missing.
 */
export type NaturalLookTarget = GazePoint | 'cursor' | 'chat' | 'camera' | 'away' | null

/**
 * What the host knows at one `advance`. Natural first steps its grid to that call's time on the inputs it holds, then
 * applies these, so each takes effect from the next grid step. A field left out keeps the value Natural holds.
 */
export interface NaturalFrameInput {
  /**
   * Whether Natural drives the model; true until a host says otherwise. While it does not, Natural is suspended, drops
   * the discrete orders it receives (an idle or cursor order still gets its answer), keeps a mood level until it drives
   * again, plays no pet, held emotion, or idle drive, and reports a behaviour in progress as ended.
   */
  driving?: boolean
  /** Voice activity and the mouth level; the mouth suppression applies at once. */
  voice?: NaturalMotionVoice
  /** The drive of self-directed idle behaviour, or `null` for none. See `NaturalIdleActivities.setDrive`. */
  idleDrive?: NaturalIdleDrive | null
  /** The character's pep, in [0, 1]; the grid eases the applied pep toward it over 1 s, and 0 leaves frames unchanged. */
  pep?: number
  /**
   * The performance state and the user's energy (0..1, 0.5 neutral). Presets cross-fade and no process restarts; the
   * idle drive moves the energy. It starts no reaction: desktop reactions arrive through `react`.
   */
  performance?: { state: PerformanceState, energy: number }
  /** The petting hand relative to the head center (x -1 left to 1 right, y -1 top to 1 bottom), or `null` for no pet. */
  pet?: { x: number, y: number } | null
  /** The emotion held on the face, or `null`. A repeated target keeps its side and onset. */
  heldEmotion?: { readonly emotion: PerformanceEmotion, readonly strength: number } | null
  /** Whether the body walks. Only a renderer that owns a gait sets it; it ranks travel among glances (`gaze.ts`). */
  traveling?: boolean
  /**
   * Whether the walk turns her attention back before each step that needs it, as library travel does. Ordinary glances
   * then hold briefly during the walk instead of being refused (`NaturalGazeLayer.setTravel`). Kept until changed.
   */
  travelGuarded?: boolean
  /** The cursor's eye-anchored offset in head widths, Y up, or `null` when there is none. */
  cursor?: GazePoint | null
  /** With `cursor`: attention is switched off or looks away from it, which also ends a pursuit at once. */
  cursorDismissed?: boolean
  /** Screen inwardness (-1..1), positive toward screen +x; `null` disables placement without an easing tail. */
  placement?: number | null
  /** Chat geometry and typing, or `null` to disable chat and cancel pending reads; a `null` target means hidden chat. */
  chat?: NaturalChatInput | null
  /** This frame's expression tilt, composed only into its head and eye compensation; never kept. */
  expressionTilt?: NaturalExpressionTilt
}

/** Value equality of two chat inputs, so a host may rebuild an unchanged input every frame. */
function sameChat(a: NaturalChatInput | null, b: NaturalChatInput | null) {
  if (a === null || b === null)
    return a === b
  return a.typing === b.typing
    && (a.target === null || b.target === null ? a.target === b.target : a.target.x === b.target.x && a.target.y === b.target.y)
}

/** Expression tilt ownership lands without changing motion; a positive weight belongs to the later motion review. */
export const EXPRESSION_TILT_WEIGHT = 0

// Layer stream indices for `deriveSeed`. Appending layers keeps existing sequences stable.
// Index 4 belonged to the v1 fixation rule and now seeds the gaze layer that replaces it.
const streamIndex = { drift: 0, continuous: 1, gain: 2, shift: 3, gaze: 4, attention: 5, body: 6, face: 7, blink: 8, breath: 9, emphasis: 10, impulses: 11, gestures: 12, chat: 14, cueGestures: 15, regime: 16, idle: 17, sway: 18, smile: 19 }

// Fixed integration grid. Processes advance only in whole steps and the output is
// interpolated between the two grid states around the current time, so frame
// partition never changes the sampled path and draws stay deterministic per seed.
const step = 1 / 120

// Seconds over which a changed review gain eases in, so a mute never snaps the head.
const reviewEaseSeconds = 0.25
// Seconds: first-order time constant over which the applied pep follows `setPep`, so a card switch never pops.
const pepEaseSeconds = 1
// Pep divides the blink interval by `1 + pepBlinkRate * pep` and scales the lid times by `1 - pepBlinkSpeed * pep`.
const pepBlinkRate = 1.25
const pepBlinkSpeed = 0.42
// Attention-led head motion (docs/ai/adr/2026-11-25-attention-led-head-motion.md). Pep at or above this value is
// fully attention-led; below it the share rises linearly from 0, so pep 0 keeps the random shifts bit for bit.
const attentionLedPep = 0.25
// Fully attention-led, a hold between posture shifts lasts this many times as long, and at most the limit in seconds.
const attentionHoldScale = 6
const attentionHoldLimitSeconds = 12
// Head units of yaw and pitch per eye unit of gaze when a posture shift follows the eyes.
const headAimShare = { x: 1, y: 0.8 }

// Critically damped follower time constants (seconds): the head trails eye pursuit.
const followers = {
  cursorX: 0.22,
  cursorY: 0.26,
}
// Attention calms autonomous posture without freezing it.
const attentionCalm = 0.3

// Head widths: outer distance where cursor approach starts smoothing.
const approachFarDistance = 1.6
// Head widths: inner distance where cursor approach reaches full strength.
const approachNearDistance = 0.9
// Seconds: smoothing time for the cursor approach.
const approachSmoothingSeconds = 0.2
// Head widths above the eye anchor: threshold for the upward-cursor pose.
const aboveAnchorThreshold = 0.2
// Eye-target units: maximum upward cursor target during approach.
const aboveAnchorEyeLimit = 0.35
// Hand-relative scale: horizontal pet-hand offset for the gaze override.
const petOverrideXScale = 0.1
// Eye-target units: downward gaze override while petting.
const petOverrideY = -0.12
// Seconds: minimum pet duration before the camera glance at pet end.
const longPetDurationSeconds = 3
// Seconds: duration of the camera glance after a long pet.
const petGlanceDurationSeconds = 1.2
// Unitless pet level above which the pet owns the gaze override.
const petOverrideLevel = 0.5
// Seconds: smoothing time for the gaze-on-cursor pose response.
const cursorFixationSmoothingSeconds = 0.3
// Unitless: retained head-follow share when gaze is not fixed on the cursor.
const headFollowBaseShare = 0.4
// Unitless: additional head-follow share when gaze is fixed on the cursor.
const headFollowCursorShare = 0.6
// Unitless head-pitch contribution: downward tuck at full approach.
const approachHeadTuck = 0.05
// Unitless eye-opening reduction: softening at full approach.
const approachEyeSoftening = 0.12

type Axis = keyof typeof followers

interface Snapshot {
  head: Vec3
  /** The head pose without the continuous wobble; the eyes counter-rotate for this one only. */
  compensationHead: Vec3
  body: Vec3
  gaze: GazePoint
  face: NaturalFaceOutput
  blinkFactor: number
  breath: NaturalBreathOutput
}

/**
 * Owns autonomous posture, gaze, body, face, blink, and breath, without model or renderer state.
 * Times are monotonic seconds. The first advance establishes the time origin.
 * Suspension freezes every process and active time; resume continues from the frozen state.
 * Cursor loss fades attention; deliberate dismissal also ends pursuit immediately.
 *
 * It is the one inbox of its host. Per-frame inputs arrive with `advance` (`NaturalFrameInput`), and orders (an
 * episode, a gesture, a poke, an idle order, ...) are queued without a time and applied at the next `advance`, after
 * its inputs where an order reads them. The setters without a time (strengths, settings, baseline, rig traits, review
 * gains) take effect at once.
 */
export class NaturalMotion {
  private readonly posture: NaturalPostureLayers
  private readonly gaze: NaturalGazeLayer
  private readonly chatRandom: RandomStream
  private chat: NaturalChatInput | null = null
  private onChatLevel = 0
  private chatGlance: { at: number, point: GazePoint, hold: number, cause: 'chat-sent' | 'chat-unfold' } | null = null
  /** A reading glance keeps its drawn hold instead of being interrupted by a posture-led fixation. */
  private chatGlanceUntil = 0
  /** The renderer's gait moves her; the gaze arbiter reads it from the next grid step. */
  private traveling = false
  /** The gait guards her attention itself; see `NaturalMotionInput.travelGuarded`. */
  private travelGuarded = false
  /** The mind settled her in; the idle layer ends a held posture and refuses one while it holds. */
  private settled = false
  private readonly cursorAttention: NaturalCursorAttention
  private readonly body: NaturalBodyLayer
  private readonly attention: NaturalAttentionShifts
  private readonly face: NaturalFaceLayer
  private readonly blink: NaturalBlinkScheduler
  private readonly breath: NaturalBreathLayer
  private readonly energy = new NaturalPerformanceEnergy()
  private readonly placement = new NaturalPlacement()
  private yawBias = 0
  private lastEmittedYawBias = 0
  private readonly emotions: typeof naturalEmotions
  private readonly mood: NaturalMood
  private readonly hold: NaturalHoldLayer
  private readonly gestures: NaturalGestures
  private readonly cueGestures: NaturalCueGestures
  private readonly idleLayer: NaturalIdleActivities
  /** Follows the idle behaviour for the observer. */
  private readonly idleReports = new IdleBehaviourReports()
  /** Idle reports of the current `advance`, delivered once at its end. */
  private readonly pendingIdleReports: IdleReport[] = []
  /** The idle layer's view last reported, and whether it was reported active. */
  private reportedIdleView: IdleView | null = null
  private reportedIdleActive = true
  private readonly idleListeners = new Set<(reports: readonly IdleReport[]) => void>()
  /** Natural's estimate of the beat, on active time; a bound sway plays on it. */
  private beatClock: BeatClockState = initialBeatClock
  /** Beat intervals received since the latest grid step, stamped at the next one. */
  private readonly pendingBeats: number[] = []
  /** The groove lock last reported to the observer. */
  private reportedGrooveLock: IdleGrooveLock | null = null
  /** Cursor reports of the current `advance`, delivered once at its end. */
  private readonly pendingCursorReports: CursorReport[] = []
  private readonly cursorListeners = new Set<(reports: readonly CursorReport[]) => void>()
  /** The review gains asked for, and the eased values the grid applies; both rest at exactly 1. */
  private reviewTarget: NaturalReviewGains = { ...neutralReviewGains }
  private readonly review: NaturalReviewGains = { ...neutralReviewGains }
  /** The pep asked for; the grid eases the applied value toward it. */
  private pepTarget = 0
  /** The pep the grid applies; it stays exactly 0 while the target is 0. */
  private pep = 0
  private readonly sway: NaturalSwayLayer
  private readonly smile: NaturalSmileClosure
  /** The closed-eye smile's lid closure at the latest grid step, for `idleLidFactor`. */
  private smileLidClose = 0
  private emotionStrengths: Partial<Record<PerformanceEmotion, number>> = {}
  private performanceSettings = defaultExpressionPerformanceSettings
  private readonly emphasis: NaturalSpeechEmphasis
  private readonly impulses: NaturalImpulses
  private readonly onsetShifts = new SpeechOnsetShifts()
  private readonly pet = new NaturalPetLayer()
  private readonly faceBaseline = new FaceBaselineFilter()
  private petHand = { x: 0, y: 0 }
  private petStartedAt: number | null = null
  private petOverride = false
  /** Active-time deadline, including the saccade, of the grateful camera hold. */
  private petGlanceUntil = 0
  /** Gives each poke's surprise its own episode id; reaction ids reject reuse without escalation. */
  private pokes = 0
  private readonly pending: PendingAction[] = []
  private voice: NaturalMotionVoice = { speaking: false, speechActiveOrRecent: false, level: 0 }
  private saccadeCount = 0
  private cursor: GazePoint | null = null
  private cursorMode: 'live' | 'dismissed' = 'live'
  /** Keep the last destination while a missing cursor's attention fades. */
  private mappedCursor = mapCursor({ x: 0, y: 0 })
  private onCursor = 0
  private approach = 0
  private bodyFromHeadPhysics: NaturalRigTraits['bodyFromHeadPhysics'] = { x: false, y: false, z: false }
  /** The rig's physics hangs a body axis from the head, so the idle posture is smoothed before the rig reads it. */
  private hungBody = false
  private readonly postureSmoothing = new HungBodySmoothing()
  private readonly slowPoseSmoothing = new HungBodySmoothing()
  private shiftCount = 0
  private readonly u = Object.fromEntries(Object.keys(followers).map(axis => [axis, 0])) as Record<Axis, number>
  private readonly x = { ...this.u }
  private lastTimestamp: number | undefined
  private activeTime = 0
  private stepIndex = 0
  private previous: Snapshot
  private next: Snapshot
  /** Whether the grid is frozen: the host suspended Natural, or Natural does not drive the model. */
  private suspended = false
  private hostSuspended = false
  private driving = true
  /** The idle drive, pet, and held emotion the host last sent; Natural plays them only while it drives. */
  private hostIdleDrive: NaturalIdleDrive | null = null
  private hostPet: { x: number, y: number } | null = null
  private hostHeld: { readonly emotion: PerformanceEmotion, readonly strength: number } | null = null
  /** The placement input last applied; a fresh controller has no placement signal. */
  private placementInput: number | null = null
  /** Orders queued since the latest `advance`, which applies them in this fixed order. */
  private readonly inbox = {
    gestures: [] as { kind: CueGestureKind, count: number }[],
    /** The mind's mood seed, kept until Natural drives; a newer seed replaces it. */
    moodLevel: null as Omit<MoodDose, 'id'> | null,
    moods: [] as MoodDose[],
    idleCues: [] as { kind: IdleCueKind, intentId: string | null }[],
    idle: [] as IdleOrder[],
    cursor: [] as CursorOrder[],
    beats: [] as number[],
    errands: [] as { seq: number, outcome: 'done' | 'refused' }[],
    desktop: [] as ({ kind: 'wake' } | { kind: 'react', reaction: 'wake' | 'screen-change' })[],
    impulses: [] as NaturalEpisode[],
    pokes: [] as { region: NaturalTouchRegion, x: number, y: number, surprise: boolean }[],
    chatReads: [] as NaturalChatRead[],
    looks: [] as { target: NaturalLookTarget, holdSeconds: number }[],
  }

  /** Follows the idle behaviour once per `advance` for the host, masked while Natural does not drive. */
  private readonly behaviourReports = new IdleBehaviourReports()
  private readonly behaviourListeners = new Set<(reports: readonly IdleBehaviourReport[]) => void>()
  private observer: NaturalMotionObserver | null = null
  private headTerms: NaturalBodyIntent['head'] = {
    posture: [0, 0, 0],
    slow: [0, 0, 0],
    emphasis: [0, 0, 0],
    impulse: [0, 0, 0],
    pet: [0, 0, 0],
    held: [0, 0, 0],
    gesture: [0, 0, 0],
    cue: [0, 0, 0],
    sway: [0, 0, 0],
  }

  private cursorShare = 0
  private pokeSeq = 0
  private reactEventSeq = 0
  private latestPoke: NaturalBodyIntent['touch']['poke'] = null
  private latestReact: NaturalBodyIntent['react'] = null
  private latestBodyIntent: NaturalBodyIntent | undefined
  /** The hold last reported to the observer; only compared while one is attached. */
  private reportedHoldEmotion: PerformanceEmotion | null = null
  private reportedHoldSide: -1 | 1 | null = null
  /** Delivers one event to the observer; a failing observer cannot interrupt the step that reports to it. */
  private readonly notify = (event: NaturalMotionEvent) => {
    try {
      this.observer?.(event)
    }
    catch (error) {
      console.error('[natural-motion] The observer failed:', errorMessageFrom(error) ?? 'unknown error')
    }
  }

  constructor(options: NaturalMotionOptions = {}) {
    this.emotions = options.emotionTable ?? naturalEmotions
    this.mood = new NaturalMood()
    this.hold = new NaturalHoldLayer(this.emotions)
    const seed = options.seed ?? Math.floor((options.random ?? Math.random)() * 2 ** 32)
    const stream = (layer: keyof typeof streamIndex) => createRandomStream(deriveSeed(seed, streamIndex[layer]))
    const home = postureHomes[options.home ?? 'product']
    this.posture = new NaturalPostureLayers([...home], {
      drift: stream('drift'),
      continuous: stream('continuous'),
      gain: stream('gain'),
      shift: stream('shift'),
      regime: stream('regime'),
    })
    this.chatRandom = stream('chat')
    this.gaze = new NaturalGazeLayer(stream('gaze'), this.chatRandom, ({ source, ...outcome }) => {
      if (this.observer)
        this.notify({ kind: 'glance', cause: source, ...outcome })
    })
    this.cursorAttention = new NaturalCursorAttention()
    this.body = new NaturalBodyLayer(stream('body'), home)
    this.attention = new NaturalAttentionShifts(stream('attention'))
    this.face = new NaturalFaceLayer(stream('face'))
    this.blink = new NaturalBlinkScheduler(stream('blink'))
    this.breath = new NaturalBreathLayer(stream('breath'))
    this.emphasis = new NaturalSpeechEmphasis(stream('emphasis'))
    this.impulses = new NaturalImpulses(stream('impulses'), this.emotions)
    this.gestures = new NaturalGestures(stream('gestures'))
    this.cueGestures = new NaturalCueGestures(stream('cueGestures'), this.gaze)
    this.idleLayer = new NaturalIdleActivities(stream('idle'))
    this.sway = new NaturalSwayLayer(stream('sway'), step)
    this.smile = new NaturalSmileClosure(stream('smile'), step)
    this.previous = { head: [...home], compensationHead: [...home], body: this.body.pose, gaze: { x: 0, y: 0 }, face: NaturalFaceLayer.rest(), blinkFactor: 1, breath: this.breath.output }
    this.next = this.integrate()
  }

  /**
   * Steps the grid to `nowSeconds` on the inputs Natural holds, then applies `input` and the queued orders, and returns
   * the frame at `nowSeconds`. Calling it again at the same time steps nothing, so a host may send inputs or orders at
   * any time this way. The reports of the steps reach their listeners before the orders apply, so an order a listener
   * sends at once (the mind answering a cursor report) applies in this call. A listener may queue orders but must not
   * call `advance`.
   */
  advance(nowSeconds: number, input: NaturalFrameInput = {}): NaturalMotionFrame {
    const elapsed = this.lastTimestamp === undefined ? 0 : nowSeconds - this.lastTimestamp
    this.lastTimestamp = nowSeconds
    if (!this.suspended && elapsed > 0) {
      this.activeTime += elapsed
      while (this.activeTime > this.stepIndex * step) {
        this.previous = this.next
        this.next = this.integrate()
      }
    }
    this.flushIdleReports()
    this.flushCursorReports()
    this.apply(input)
    // A refused idle order and a suspension that changed whether she runs.
    this.flushIdleReports()
    this.reportBehaviours()
    const expressionTilt = input.expressionTilt
    this.latestBodyIntent = {
      time: this.activeTime,
      head: {
        posture: [...this.headTerms.posture],
        slow: [...this.headTerms.slow],
        emphasis: [...this.headTerms.emphasis],
        impulse: [...this.headTerms.impulse],
        pet: [...this.headTerms.pet],
        held: [...this.headTerms.held],
        gesture: [...this.headTerms.gesture],
        cue: [...this.headTerms.cue],
        sway: [...this.headTerms.sway],
      },
      posture: { shiftSeq: this.posture.shiftCount, amplitude: this.posture.amplitudeScale, shiftRate: this.posture.shiftRateScale, activityGain: this.posture.activityGain },
      gaze: { on: this.petOverride ? 'pet' : this.gaze.onCursor ? 'cursor' : this.onChat ? 'chat' : this.energy.aside ? 'aside' : 'free', saccadeSeq: this.gaze.saccadeCount, saccadeSize: this.gaze.saccadeSize, held: this.gaze.held, claim: this.gaze.claim?.source ?? null },
      breath: { phase: this.breath.phaseRadians, period: this.breath.period * this.breath.periodScale, scale: this.breath.amplitudeScale },
      voice: { speaking: this.voice.speaking, level: this.voice.level, slow: this.emphasis.slowEnvelope, onsetSeq: this.emphasis.onsetCount, emphasis: this.emphasis.latestEmphasis && { ...this.emphasis.latestEmphasis } },
      mood: this.moodState,
      energy: this.energy.state,
      held: { emotion: this.hold.emotion, strength: this.hold.strength, level: this.hold.level, side: this.hold.side },
      impulse: this.impulses.latestImpulse && { ...this.impulses.latestImpulse },
      gesture: this.gestures.latestGesture && { ...this.gestures.latestGesture },
      cue: this.cueGestures.latestCue && { ...this.cueGestures.latestCue },
      touch: { poke: this.latestPoke && { ...this.latestPoke }, pet: { level: this.pet.level, active: this.pet.active, ...this.pet.easedHand } },
      react: this.latestReact && { ...this.latestReact },
      attention: { approach: this.approach, cursorShare: this.cursorShare },
      idle: { behaviour: this.idleLayer.record, errand: this.idleLayer.errand, groovePhase: this.idleLayer.groovePhase },
    }
    const weight = clamp((this.activeTime - (this.stepIndex - 1) * step) / step, 1)
    const { previous: a, next: b } = this
    const breath = lerpRecord(a.breath, b.breath, weight)
    let [headX, postureY, headZ] = a.head.map((value, axis) => lerp(value, b.head[axis], weight))
    // Breath coupling (0.001, see breath.ts) rides on the applied pitch, so eye compensation sees it too.
    let headY = clamp(postureY + breath.headY, 1)
    // Same snapshot pair and weight as the head, so a wobble-free head gives exactly the old eye command.
    let [compX, compPostureY] = a.compensationHead.map((value, axis) => lerp(value, b.compensationHead[axis], weight))
    // Keep the zero-weight path byte-identical, including signed zeros and existing clamps.
    if (expressionTilt && expressionTilt.weight !== 0) {
      const x = expressionTilt.headX * expressionTilt.weight
      const y = expressionTilt.headY * expressionTilt.weight
      const z = expressionTilt.headZ * expressionTilt.weight
      headX = clamp(headX + x, 1)
      headY = clamp(headY + y, 1)
      headZ = clamp(headZ + z, 1)
      compX += x
      compPostureY += y
    }
    const [bodyX, bodyY, bodyZ] = a.body.map((value, axis) => lerp(value, b.body[axis], weight))
    const fixation = { x: lerp(a.gaze.x, b.gaze.x, weight), y: lerp(a.gaze.y, b.gaze.y, weight) }
    const eye = NaturalGazeLayer.eye(fixation, { x: compX, y: clamp(compPostureY + breath.headY, 1) })
    const physics = this.bodyFromHeadPhysics
    return {
      pose: {
        headX,
        headY,
        headZ,
        bodyX: physics.x ? null : bodyX,
        bodyY: physics.y ? null : bodyY,
        bodyZ: physics.z ? null : bodyZ,
        eyeX: clamp(eye.x, 0.95),
        eyeY: clamp(eye.y, 0.95),
      },
      fixation,
      face: {
        ...lerpRecord(a.face, b.face, weight),
        // Grid states integrated before a voice change may still hold an opening.
        ...(this.voice.speechActiveOrRecent ? { silentMouthOpen: 0 } : {}),
      },
      blink: { blinkFactor: lerp(a.blinkFactor, b.blinkFactor, weight) },
      breath,
    }
  }

  /** The read-only intent of the most recently produced frame. Call advance before reading. */
  bodyIntent(): NaturalBodyIntent {
    if (this.latestBodyIntent === undefined)
      throw new Error('Call advance() before reading bodyIntent()')
    return this.latestBodyIntent
  }

  /**
   * Reports performed impulses, holds, gestures, cursor attention, and touch to `observer`, or stops reporting with `null`.
   * Reporting never changes motion: the observer receives values the controller already computed, and
   * observer events are built only while attached; intent records are always retained.
   * A newly attached observer receives the current hold, if any, on the next grid step.
   */
  setObserver(observer: NaturalMotionObserver | null) {
    this.observer = observer
    this.reportedHoldEmotion = null
    this.reportedHoldSide = null
  }

  /**
   * Applies a frame's inputs and the queued orders, in a fixed order: an order the inputs gate or feed comes after
   * them, so the drive moves this frame's energy, and a chat read or a look sees this frame's chat and cursor.
   */
  private apply(input: NaturalFrameInput) {
    const drivingChanged = input.driving !== undefined && input.driving !== this.driving
    if (input.driving !== undefined)
      this.driving = input.driving
    this.setSuspended(this.hostSuspended || !this.driving)
    // The mind hears that she runs again before the orders apply, so an idle order it sends at once applies now.
    this.flushIdleReports()
    const driving = this.driving
    if (input.idleDrive !== undefined)
      this.hostIdleDrive = input.idleDrive
    // Before the performance state, whose energy the drive moves. A drive of equal values keeps the current one.
    if (input.idleDrive !== undefined || drivingChanged)
      this.idleLayer.setDrive(driving ? this.hostIdleDrive : null)
    if (input.pep !== undefined)
      this.pepTarget = Math.max(0, Math.min(1, Number.isFinite(input.pep) ? input.pep : 0))
    // The slow mood and the hour move the user's energy setting; without an idle drive the offset is exactly 0.
    if (input.performance)
      this.energy.setState(input.performance.state, input.performance.energy + this.idleLayer.energyOffset)
    if (input.voice) {
      this.voice = { ...input.voice }
      this.face.speechActiveOrRecent = input.voice.speechActiveOrRecent
      this.breath.speaking = input.voice.speaking
    }
    // An order received while Natural does not drive is stale by the time it does.
    const take = <T>(queue: T[]): T[] => {
      const orders = queue.splice(0)
      return driving ? orders : []
    }
    const inbox = this.inbox
    for (const { kind, count } of take(inbox.gestures))
      this.pending.push({ kind: 'gesture', gesture: kind, count })
    if (driving && inbox.moodLevel) {
      this.pending.push({ kind: 'mood-level', level: inbox.moodLevel })
      inbox.moodLevel = null
    }
    for (const dose of take(inbox.moods))
      this.pending.push({ kind: 'mood', dose })
    for (const { kind, intentId } of take(inbox.idleCues))
      this.idleLayer.cue(kind, intentId)
    // Not gated: a suspended controller refuses the order at once, and the mind hears it.
    for (const order of inbox.idle.splice(0)) {
      if (this.suspended) {
        this.idleLayer.refuse(order, 'suspended')
        this.idleLayer.drainReports(this.pendingIdleReports)
      }
      else {
        this.idleLayer.order(order)
      }
    }
    for (const order of inbox.cursor.splice(0))
      this.cursorAttention.order(order)
    // A suspended controller drops a beat: the song goes on while active time stops.
    for (const intervalSeconds of take(inbox.beats)) {
      if (!this.suspended)
        this.pendingBeats.push(intervalSeconds)
    }
    for (const { seq, outcome } of take(inbox.errands))
      this.idleLayer.answerErrand(seq, outcome)
    for (const request of take(inbox.desktop))
      this.pending.push(request.kind === 'wake' ? { kind: 'wake' } : { kind: 'react', reaction: request.reaction })
    for (const episode of take(inbox.impulses))
      this.pending.push({ kind: 'emotion', episode })
    for (const { region, x, y, surprise } of take(inbox.pokes))
      this.pending.push({ kind: 'poke', region, x, y, surprise })
    if (input.pet !== undefined)
      this.hostPet = input.pet
    if (input.pet !== undefined || drivingChanged)
      this.setPet(driving ? this.hostPet : null)
    if (input.heldEmotion !== undefined)
      this.hostHeld = input.heldEmotion
    if (input.heldEmotion !== undefined || drivingChanged)
      this.hold.set(driving ? this.hostHeld : null)
    if (input.traveling !== undefined)
      this.traveling = input.traveling
    if (input.travelGuarded !== undefined)
      this.travelGuarded = input.travelGuarded
    if (input.cursor !== undefined)
      this.setCursor(input.cursor, input.cursorDismissed ? 'dismissed' : 'live')
    // A repeated value would be a no-op, but every `null` stamps a placement event into an observed capture.
    if (input.placement !== undefined && input.placement !== this.placementInput) {
      this.placementInput = input.placement
      this.setPlacement(input.placement)
    }
    if (input.chat !== undefined && !sameChat(input.chat, this.chat))
      this.setChat(input.chat)
    // After the chat input, so a chat that just unfolded has its target. A hidden chat or talking can still drop it.
    for (const read of take(inbox.chatReads)) {
      if (this.chat !== null)
        this.pending.push({ kind: 'chat', cue: read.cue, words: read.words })
    }
    for (const { target, holdSeconds } of take(inbox.looks))
      this.pending.push({ kind: 'look', target: this.lookPoint(target), holdSeconds })
  }

  /** A look target as an eye point, `away`, or `null` when its cursor or chat target is missing. */
  private lookPoint(target: NaturalLookTarget): GazePoint | 'away' | null {
    if (target === 'camera')
      return { x: 0, y: 0 }
    if (target === 'cursor' || target === 'chat') {
      const point = target === 'chat' ? this.chat?.target : this.cursor
      return point ? mapCursor(point).eye : null
    }
    return target && typeof target === 'object' ? { ...target } : target
  }

  private setCursor(offset: GazePoint | null, mode: 'live' | 'dismissed') {
    this.cursor = offset === null ? null : { x: clamp(offset.x, 100), y: clamp(offset.y, 100) }
    this.cursorMode = mode
    if (this.cursor !== null)
      this.mappedCursor = mapCursor(this.cursor)
  }

  /** Null disables chat and cancels pending reads; a null target means hidden chat. */
  private setChat(chat: NaturalChatInput | null) {
    this.chat = chat === null ? null : { ...chat, target: chat.target && { ...chat.target } }
    if (chat?.target == null) {
      this.onChatLevel = 0
      this.chatGlance = null
      this.chatGlanceUntil = 0
      for (let i = this.pending.length - 1; i >= 0; i--) {
        if (this.pending[i].kind === 'chat')
          this.pending.splice(i, 1)
      }
      this.gaze.setChatTarget(null, false, this.activeTime)
    }
  }

  /**
   * Reads the chat, as the character mind decided: after a short delay the gaze glances at the chat target and holds
   * it, longer for more words. Dropped while chat is disabled; a hidden chat, talking, or the gaze arbiter can still
   * drop it later.
   */
  chatRead(read: NaturalChatRead) {
    this.inbox.chatReads.push({ ...read })
  }

  /** A look tool the director asked for, holding its target for `holdSeconds`. */
  look(target: NaturalLookTarget, holdSeconds: number) {
    this.inbox.looks.push({ target: target && typeof target === 'object' ? { ...target } : target, holdSeconds })
  }

  /** Whether gaze is currently in an autonomous typing fixation. */
  get onChat(): boolean {
    return this.gaze.onChat
  }

  /** The current normalized head-follow target contribution, zero immediately when chat is hidden or disabled. */
  get chatHeadFollow(): GazePoint {
    if (this.onChatLevel === 0 || this.chat?.target == null)
      return { x: 0, y: 0 }
    const head = mapCursor(this.chat.target).head
    return { x: 0.6 * this.onChatLevel * head.x, y: 0.6 * this.onChatLevel * head.y }
  }

  private setPlacement(u: number | null) {
    this.placement.set(u)
    this.cueGestures.placement = u ?? 0
    if (u === null) {
      this.yawBias = 0
      this.gaze.setInward(0)
      this.lastEmittedYawBias = 0
      if (this.observer)
        this.notify({ kind: 'placement', at: this.activeTime, inward: 0, yawBias: 0 })
    }
  }

  /** The normalized head-X placement term applied in the latest grid step. */
  get placementYawBias(): number {
    return this.yawBias
  }

  /** Starts an emotion episode. */
  impulse(episode: NaturalEpisode) {
    this.inbox.impulses.push(episode)
  }

  /**
   * Requests the body language around a reach-out: `about-to-speak` holds a lifted look at the user until she talks,
   * `let-go` answers it, or it times out; `let-go` shows that she decided not to say it. Ignored without an idle drive
   * and while she is busy or asleep. `intentId` names the mind's `cue` intent, which the behaviour's record and reports
   * carry.
   */
  idleCue(kind: IdleCueKind, intentId: string | null) {
    this.inbox.idleCues.push({ kind, intentId })
  }

  /**
   * The part of the frame's `blinkFactor` that she closes on purpose (sleep, a stretch, a yawn, a nod-off, and pep's
   * closed-eye smile), at the latest grid step: 1 open, 0 closed. A renderer whose blinks are switched off applies it
   * in place of the blink factor. It stays outside the frame so recorded frames keep their shape.
   */
  get idleLidFactor(): number {
    const idle = this.idleLayer.contributing ? 1 - this.idleLayer.output.lidClose : 1
    return this.smileLidClose !== 0 ? idle * (1 - this.smileLidClose) : idle
  }

  /**
   * Plays what the character mind's idle policy decided. See `NaturalIdleActivities.order`; while the controller is
   * suspended the order is refused, and the refusal is in that `advance`'s idle reports.
   */
  idle(order: IdleOrder) {
    this.inbox.idle.push(order)
  }

  /**
   * Whether the character mind has settled her in, from its `settle` intent. It holds from the next grid step: a held
   * posture ends there with one `ended` report, and an order for one queued with the settle is refused.
   */
  settle(settled: boolean) {
    this.settled = settled
  }

  /**
   * A beat the music detector heard, `intervalSeconds` after its previous beat on the audio clock. It reaches the beat
   * clock at the next grid step, stamped with that step's active time. A suspended controller drops it.
   */
  beat(intervalSeconds: number) {
    this.inbox.beats.push(intervalSeconds)
  }

  /**
   * Plays the cursor episode the character mind drew for a report. A grid step drops it when the report is no longer
   * awaited, permission is not `full`, or the cursor is gone. See `NaturalCursorAttention.order`.
   */
  cursorEpisode(order: CursorOrder) {
    this.inbox.cursor.push(order)
  }

  /**
   * Calls `listener` with the cursor reports of each `advance` that produced one: each is a notice the character mind
   * answers with `cursorEpisode`. Returns the function that stops it.
   */
  onCursorReports(listener: (reports: readonly CursorReport[]) => void): () => void {
    this.cursorListeners.add(listener)
    return () => {
      this.cursorListeners.delete(listener)
    }
  }

  /**
   * Calls `listener` with the idle reports of each `advance` that produced one, in order: what started, ended, or
   * was refused, and the layer's view whenever a field of it changed (the drive compared by value), last. A
   * suspension that changes whether Natural runs reports the view with its new `active`. Returns the function that
   * stops it.
   */
  onIdleReports(listener: (reports: readonly IdleReport[]) => void): () => void {
    this.idleListeners.add(listener)
    return () => {
      this.idleListeners.delete(listener)
    }
  }

  /**
   * The idle behaviour of the latest grid step, and a counter that increments at every start, so a host that reads
   * once per frame also sees a behaviour that started and ended between two reads.
   */
  get idleState(): { seq: number, behaviour: IdleBehaviourKind | null, intentId: string | null, grooveLock: IdleGrooveLock | null } {
    return { seq: this.idleLayer.seq, behaviour: this.idleLayer.behaviour, intentId: this.idleLayer.record?.intentId ?? null, grooveLock: this.idleLayer.grooveLock }
  }

  /** The latest errand the idle draw started for the host to realise, kept after it ends; null before the first. */
  get idleErrand(): IdleErrandRecord | null {
    return this.idleLayer.errand
  }

  /**
   * Calls `listener` with the idle behaviours that started or ended by each `advance` that saw one, an end before the
   * start that follows it. A behaviour in progress counts as ended while Natural does not drive. Returns the function
   * that stops it.
   */
  onIdleBehaviour(listener: (reports: readonly IdleBehaviourReport[]) => void): () => void {
    this.behaviourListeners.add(listener)
    return () => {
      this.behaviourListeners.delete(listener)
    }
  }

  /** Ends the behaviour in progress for the reader of `onIdleBehaviour`, when the host stops advancing Natural. */
  endIdleBehaviour(): IdleBehaviourReport[] {
    return this.behaviourReports.read({ seq: this.idleLayer.seq, behaviour: null })
  }

  private reportBehaviours() {
    const state = this.idleState
    const reports = this.behaviourReports.read(this.driving ? state : { seq: state.seq, behaviour: null })
    if (reports.length === 0)
      return
    for (const listener of this.behaviourListeners) {
      try {
        listener(reports)
      }
      catch (error) {
        console.error('[natural-motion] An idle behaviour listener failed:', errorMessageFrom(error) ?? 'unknown error')
      }
    }
  }

  /** The realiser's answer to errand `seq`. See `NaturalIdleActivities.answerErrand`. */
  answerIdleErrand(seq: number, outcome: 'done' | 'refused') {
    this.inbox.errands.push({ seq, outcome })
  }

  /**
   * Sets the review gains from the next grid step; see {@link NaturalReviewGains}. Each gain is clamped to 0..2
   * (`shiftRate` to 0.1..2, because a rate of 0 would never start another shift) and a value that is not finite
   * counts as 1.
   */
  setReviewGains(gains: Readonly<NaturalReviewGains>) {
    const bounded = (value: number, min: number) => Number.isFinite(value) ? Math.max(min, Math.min(2, value)) : 1
    this.reviewTarget = {
      shifts: bounded(gains.shifts, 0),
      shiftRate: bounded(gains.shiftRate, 0.1),
      drift: bounded(gains.drift, 0),
      wobble: bounded(gains.wobble, 0),
      eyes: bounded(gains.eyes, 0),
      body: bounded(gains.body, 0),
    }
  }

  /** What drives the head and the eyes at the latest grid step. It draws nothing and changes no state. */
  reviewState(): NaturalReviewState {
    const now = this.stepIndex * step
    const errand = this.idleLayer.errand
    return {
      time: this.activeTime,
      mode: this.energy.currentMode,
      head: {
        seq: this.posture.shiftCount,
        moving: this.posture.shiftMoving,
        size: this.posture.shiftDistance * this.posture.amplitudeScale * this.review.shifts,
        withGlance: this.attention.ledShift === this.posture.shiftCount,
      },
      eyes: { seq: this.gaze.saccadeCount, target: this.petOverride ? 'pet' : this.gaze.targetKind },
      act: this.idleLayer.behaviour,
      errand: errand !== null && errand.endedAt === null ? errand.kind : null,
      owner: this.pet.active
        ? 'pet'
        : this.onCursor > 0.5
          ? 'cursor'
          : Math.max(this.gestures.activeUntil(), this.cueGestures.activeUntil()) > now
            ? 'gesture'
            : this.hold.emotion !== null ? 'emotion' : null,
    }
  }

  /** Starts an explicit cue, independently of held-emotion settings. */
  gesture(kind: CueGestureKind, count: number) {
    this.inbox.gestures.push({ kind, count })
  }

  /** A mood dose the character mind decided (a touch's or an emotion episode's). */
  addMood(dose: MoodDose) {
    this.inbox.moods.push({ ...dose })
  }

  /**
   * Replaces the mood level with the character mind's, under the same mood switch as doses, before that frame's doses.
   * The scene seeds a controller once when it is created or becomes Natural again; the level then decays on this clock.
   * It waits until Natural drives, and a newer level replaces it.
   */
  setMood(level: Omit<MoodDose, 'id'>) {
    this.inbox.moodLevel = { valence: level.valence, arousal: level.arousal, tension: level.tension }
  }

  /** Per-model values are clamped to 0..2; malformed persisted entries use 1. Zero disables new emotion performance. */
  setEmotionStrengths(record: Partial<Record<PerformanceEmotion, number>>) {
    this.emotionStrengths = {}
    for (const emotion of PERFORMANCE_EMOTIONS) {
      const value = record[emotion]
      this.emotionStrengths[emotion] = Number.isFinite(value) ? Math.max(0, Math.min(2, value ?? 1)) : 1
    }
    this.hold.setStrengths(this.emotionStrengths)
  }

  /**
   * Sets the resting face target. The applied baseline follows it with a 1.5 s first-order filter on the
   * grid, independently of held-emotion and mood settings; the neutral baseline leaves every frame unchanged.
   */
  setFaceBaseline(baseline: Readonly<FaceBaseline>) {
    this.faceBaseline.set(baseline)
  }

  /** The scale the last step set on newly drawn blink open intervals from held emotion and the face baseline; 1 when both are neutral. */
  get blinkIntervalScale() {
    return this.blink.intervalScale
  }

  /** The current mood afterglow; all zero at rest. */
  get moodState(): { valence: number, arousal: number, tension: number } {
    return { valence: this.mood.valence, arousal: this.mood.arousal, tension: this.mood.tension }
  }

  /** Switches apply on the next grid step. Disabled mood keeps decaying but receives no new doses. */
  setPerformanceSettings(settings: ExpressionPerformanceSettings) {
    this.performanceSettings = structuredClone(settings)
    this.impulses.setPerformanceSettings(settings.naturalBands, settings.bands)
    this.mood.setPerformanceSettings(settings.moodDynamics)
    this.hold.setSettings(settings.held)
  }

  /**
   * Starts a poke reaction. Position is relative to the touched region's center: x from -1 left to 1 right, y from
   * -1 top to 1 bottom. The head flinches away, the face shows surprise when `surprise` is set (the character mind's
   * dedupe), and gaze meets the camera.
   */
  poke(region: NaturalTouchRegion, x: number, y: number, surprise: boolean) {
    this.inbox.pokes.push({ region, x, y, surprise })
  }

  /** Ends a sleep with the gentle wake (eyes to the camera as the lids open). Awake, she ignores it, so a caller may send it on every return. */
  wake() {
    this.inbox.desktop.push({ kind: 'wake' })
  }

  /**
   * Starts a desktop reaction: `wake` lifts the head, glances at the camera, and rouses her from sleep with a start;
   * `screen-change` glances at the screen.
   */
  react(reaction: 'wake' | 'screen-change') {
    this.inbox.desktop.push({ kind: 'react', reaction })
  }

  /** The pet gradually takes gaze and head from the cursor; `null` ends it. */
  private setPet(hand: { x: number, y: number } | null) {
    if (hand !== null)
      this.petHand = { x: clamp(hand.x, 1), y: clamp(hand.y, 1) }
    this.pet.set(hand)
  }

  /**
   * Suspends Natural for a paused or hidden stage, at once and at the time of the latest `advance`. The mind hears the
   * change in this call. Queued orders wait for the next `advance`, which judges them with that frame's inputs.
   */
  suspend(suspended: boolean) {
    this.hostSuspended = suspended
    this.setSuspended(suspended || !this.driving)
    this.flushIdleReports()
  }

  /**
   * Suspension freezes every layer; resume keeps all state, so output continues without a jump. The beat clock is the
   * exception: the song goes on while active time stops, so suspension clears it.
   */
  private setSuspended(suspended: boolean) {
    if (suspended === this.suspended)
      return
    this.suspended = suspended
    if (suspended) {
      this.beatClock = initialBeatClock
      this.pendingBeats.length = 0
    }
    // Idle time stops with her: the mind hears it with this advance, not at the next grid step, which does not come
    // while suspended.
    const view = this.reportedIdleView
    if (view !== null && this.reportedIdleActive === suspended) {
      this.reportedIdleActive = !suspended
      this.pendingIdleReports.push({ kind: 'view', view: { ...view, active: !suspended } })
    }
  }

  /** Delivers the cursor reports gathered since the last delivery; a failing listener cannot interrupt the others. */
  private flushCursorReports() {
    if (this.pendingCursorReports.length === 0)
      return
    const reports = this.pendingCursorReports.splice(0)
    for (const listener of this.cursorListeners) {
      try {
        listener(reports)
      }
      catch (error) {
        console.error('[natural-motion] A cursor report listener failed:', errorMessageFrom(error) ?? 'unknown error')
      }
    }
  }

  /** Delivers the idle reports gathered since the last delivery; a failing listener cannot interrupt the others. */
  private flushIdleReports() {
    if (this.pendingIdleReports.length === 0)
      return
    const reports = this.pendingIdleReports.splice(0)
    for (const listener of this.idleListeners) {
      try {
        listener(reports)
      }
      catch (error) {
        console.error('[natural-motion] An idle report listener failed:', errorMessageFrom(error) ?? 'unknown error')
      }
    }
  }

  /**
   * Applies rig ownership. Body axes that rig physics derives from the head are
   * reported as `null`; their processes keep running, so ownership changes never reset motion.
   */
  setRigTraits(traits: NaturalRigTraits) {
    this.bodyFromHeadPhysics = { ...traits.bodyFromHeadPhysics }
    const hung = traits.bodyFromHeadPhysics.x || traits.bodyFromHeadPhysics.y || traits.bodyFromHeadPhysics.z
    if (hung !== this.hungBody) {
      this.hungBody = hung
      this.postureSmoothing.reset()
      this.slowPoseSmoothing.reset()
    }
  }

  /** Advances every process by one grid step and returns the new grid state. */
  private integrate(): Snapshot {
    const stepStart = this.stepIndex * step
    this.stepIndex++
    this.placement.step(step)
    this.cueGestures.advance(stepStart)
    this.gaze.setInward(this.placement.value)
    this.gaze.setScreenPointActive(this.energy.screen || this.energy.watching)
    // Before any glance of this step, so a walk that started refuses the lower ones.
    this.gaze.setTravel(this.traveling, stepStart, this.travelGuarded)
    const chatTarget = this.chat?.target
    this.gaze.setChatTarget(chatTarget && !this.energy.talking ? mapCursor(chatTarget).eye : null, this.chat?.typing === true && !this.energy.talking, stepStart)
    if (this.energy.talking) {
      this.onChatLevel = 0
      this.chatGlance = null
      this.chatGlanceUntil = 0
    }
    const permission = this.cursorMode === 'dismissed' || this.energy.aside || this.energy.screen ? 'dismiss' : 'full'
    if (permission === 'dismiss')
      this.petGlanceUntil = 0
    const attention = this.cursorAttention.step(step, stepStart, { cursor: this.cursor, permission })
    this.pendingCursorReports.push(...attention.reports)
    const noticedCursor = attention.events.some(event => event.kind === 'notice')
    const mapped = this.mappedCursor
    const proximity = this.cursor !== null && permission === 'full'
      ? Math.max(0, Math.min(1, (approachFarDistance - mapped.distance) / (approachFarDistance - approachNearDistance)))
      : 0
    this.approach += (proximity * proximity * (3 - 2 * proximity) - this.approach) * (1 - Math.exp(-step / approachSmoothingSeconds))
    const above = this.cursor !== null && this.cursor.y > aboveAnchorThreshold
    this.pet.step(step)
    const cursorShare = attention.weight * (1 - this.pet.level)
    this.cursorShare = cursorShare
    this.gaze.setCursorTarget({ x: mapped.eye.x, y: above ? Math.min(aboveAnchorEyeLimit, mapped.eye.y) : mapped.eye.y }, attention.oriented ? cursorShare : 0)
    for (const event of attention.events) {
      if (event.kind === 'notice')
        this.gaze.orient(stepStart)
      else if (event.kind === 'release')
        this.gaze.disengage(stepStart)
      else if (event.kind === 'dismiss')
        this.gaze.dismiss(stepStart)
      if (this.observer)
        this.notify({ kind: 'attention', at: event.at, phase: event.kind, distance: event.distance })
    }
    this.gaze.setAside(this.energy.aside, stepStart)
    // Clearing an override starts a new fixation. Defer that transition (and
    // cursor reorientation) until the long-pet camera glance has fully held.
    if (stepStart >= this.petGlanceUntil) {
      // A dismissed release tail cannot reacquire gaze when permission returns;
      // only an active pet or its still-owned tail can keep the override.
      const overriding = permission === 'full' && this.pet.level > petOverrideLevel && (this.pet.active || this.petOverride)
      if (overriding) {
        this.gaze.setOverride({ x: petOverrideXScale * this.petHand.x, y: petOverrideY }, stepStart)
      }
      else if (this.petOverride) {
        this.gaze.setOverride(null, stepStart)
        if (attention.oriented && attention.weight > releaseAt)
          this.gaze.orient(stepStart)
      }
      this.petOverride = overriding
    }
    if (this.pet.active && this.petStartedAt === null) {
      this.petStartedAt = stepStart
      if (this.observer)
        this.notify({ kind: 'touch', at: stepStart, touch: 'pet-start', region: 'head' })
    }
    else if (!this.pet.active && this.petStartedAt !== null) {
      if (permission === 'full' && stepStart - this.petStartedAt > longPetDurationSeconds)
        this.petGlanceUntil = this.gaze.glance({ source: 'pet-end', point: { x: 0, y: 0 }, hold: petGlanceDurationSeconds }, stepStart) ?? this.petGlanceUntil
      this.petStartedAt = null
      if (this.observer)
        this.notify({ kind: 'touch', at: stepStart, touch: 'pet-end', region: 'head' })
    }
    const pending = this.pending.splice(0)
    for (const action of pending) {
      if (action.kind !== 'chat')
        continue
      if (chatTarget == null || this.energy.talking)
        continue
      this.chatGlance = {
        at: stepStart + (action.cue === 'sent' ? 0.18 + 0.12 * this.chatRandom() : 0.25),
        point: mapCursor(chatTarget).eye,
        hold: action.cue === 'sent' ? Math.max(0.6, Math.min(3, 0.5 + 0.25 * action.words)) : 0.8,
        cause: action.cue === 'sent' ? 'chat-sent' : 'chat-unfold',
      }
    }
    if (this.chatGlance !== null && stepStart >= this.chatGlance.at) {
      const glance = this.chatGlance
      this.chatGlance = null
      if (chatTarget != null && !this.energy.talking)
        this.chatGlanceUntil = this.gaze.glance({ source: glance.cause, point: glance.point, hold: glance.hold }, stepStart) ?? this.chatGlanceUntil
    }
    if (this.observer) {
      for (const action of pending) {
        if (action.kind === 'poke')
          this.notify({ kind: 'touch', at: stepStart, touch: 'poke', region: action.region })
      }
    }
    const pokeState = startPending(pending.filter(action => action.kind !== 'chat' && action.kind !== 'wake'), stepStart, { impulses: this.impulses, gaze: this.gaze, energy: this.energy, mood: this.mood, gestures: this.gestures, cueGestures: this.cueGestures, emotionStrengths: this.emotionStrengths, settings: this.performanceSettings, emotions: this.emotions, notify: this.observer ? this.notify : undefined }, { pokes: this.pokes })
    this.pokeSeq += pokeState.pokeEvents.length
    this.reactEventSeq += pokeState.reactEvents.length
    this.latestPoke = pokeState.pokeEvents.length ? { seq: this.pokeSeq, ...pokeState.pokeEvents[pokeState.pokeEvents.length - 1] } : this.latestPoke
    this.latestReact = pokeState.reactEvents.length ? { seq: this.reactEventSeq, ...pokeState.reactEvents[pokeState.reactEvents.length - 1] } : this.latestReact
    this.pokes = pokeState.pokes
    this.energy.step(step)
    this.mood.step(step)
    this.faceBaseline.step(step)
    const baseline = this.faceBaseline.value
    if (this.performanceSettings.heldEmotions)
      this.hold.step(step)
    if (this.observer)
      this.reportHold(stepStart)
    // A beat is stamped with the active time of the first step after it arrived, never with a wall-clock time.
    for (const intervalSeconds of this.pendingBeats.splice(0))
      this.beatClock = advanceBeatClock(this.beatClock, { at: stepStart, intervalSeconds })
    const startedGesture = pending.some(action => action.kind === 'poke' || action.kind === 'emotion' || action.kind === 'gesture' || action.kind === 'react')
    this.idleLayer.step(stepStart, step, {
      mode: this.energy.currentMode,
      away: this.energy.userAway,
      settled: this.settled,
      traveling: this.traveling,
      blocked: this.pet.active || this.petOverride || stepStart < this.petGlanceUntil || stepStart < this.chatGlanceUntil || this.chatGlance !== null
        || this.gaze.onChat || this.onCursor > 0.5 || this.cueGestures.activeUntil() > stepStart
        || (this.performanceSettings.heldEmotions && (this.gestures.activeUntil() > stepStart || this.hold.level > 0.3)),
      interrupt: startedGesture || noticedCursor || this.pet.active,
      rouse: this.pet.active || pending.some(action => action.kind === 'poke' || (action.kind === 'react' && action.reaction === 'wake')),
      wake: pending.some(action => action.kind === 'wake'),
      placement: this.placement.value,
      screenPoint: this.gaze.screenPoint(),
      beatClock: this.beatClock,
    }, this.gaze)
    if (this.observer) {
      // The observer hears a bind as its own `groove-lock` event, so its `idle` events carry no groove.
      for (const report of this.idleReports.read({ seq: this.idleLayer.seq, behaviour: this.idleLayer.behaviour }))
        this.notify({ kind: 'idle', at: stepStart, phase: report.phase, behaviour: report.behaviour })
      const lock = this.idleLayer.grooveLock
      if (lock !== null && lock !== this.reportedGrooveLock)
        this.notify({ kind: 'groove-lock', at: lock.at, beatSeconds: lock.beatSeconds, beatsPerCycle: lock.beatsPerCycle })
    }
    this.reportedGrooveLock = this.idleLayer.grooveLock
    this.idleLayer.drainReports(this.pendingIdleReports)
    if (this.idleLayer.view !== this.reportedIdleView && this.idleLayer.view !== null) {
      this.reportedIdleView = this.idleLayer.view
      this.reportedIdleActive = true
      this.pendingIdleReports.push({ kind: 'view', view: this.idleLayer.view })
    }
    // Read only while a behaviour contributes, so a controller without an idle drive composes exactly as before.
    const idle = this.idleLayer.contributing ? this.idleLayer.output : null
    const moodScales = modulateByMood({
      amplitudeScale: this.energy.amplitudeScale * this.pet.postureAmplitudeScale * (1 - attentionCalm * cursorShare),
      shiftRateScale: this.energy.shiftRateScale,
      cameraFixationProbability: this.energy.cameraFixationProbability,
      emphasisAcceptance: this.energy.emphasisAcceptance,
    }, this.mood, this.performanceSettings)
    this.posture.amplitudeScale = moodScales.amplitudeScale
    this.posture.shiftRateScale = moodScales.shiftRateScale
    this.gaze.cameraFixationProbability = moodScales.cameraFixationProbability
    this.gaze.targetWeights = this.energy.targetWeights
    let emphasisAcceptance = moodScales.emphasisAcceptance
    let blinkInterval = 1
    let breathPeriod = 1
    let nodSize = 1
    if (this.performanceSettings.heldEmotions) {
      const mod = this.hold.modulation()
      this.posture.amplitudeScale *= mod.amplitude
      this.gaze.cameraFixationProbability = Math.max(0, Math.min(1, this.gaze.cameraFixationProbability + mod.cameraFixation))
      // Gaze normalizes relative weights at selection. Leave the neutral weights untouched.
      if (mod.deskWeight !== 0)
        this.gaze.targetWeights = { ...this.gaze.targetWeights, desk: this.gaze.targetWeights.desk + mod.deskWeight }
      emphasisAcceptance = Math.max(0, Math.min(1, emphasisAcceptance + mod.nodAcceptance))
      blinkInterval = mod.blinkInterval
      breathPeriod = mod.breathPeriod
      nodSize = mod.nodSize
    }
    // Every scale is recomputed from the base every step: scaling a stored value would compound, and a scale kept
    // from an earlier step would outlive the switch or the idle behaviour that set it.
    this.blink.intervalScale = blinkInterval / (1 + baseline.blinkRateOffset)
    this.breath.periodScale = breathPeriod * (idle?.breathPeriodScale ?? 1)
    this.emphasis.sizeScale = nodSize
    if (idle) {
      this.posture.amplitudeScale *= idle.amplitudeScale
      this.posture.shiftRateScale *= idle.shiftRateScale
      this.blink.intervalScale *= idle.blinkIntervalScale
    }
    // Only while the act's own glance holds the eyes: a higher glance that took them lets her blink.
    this.blink.held = idle !== null && idle.blinkHold && this.gaze.claim?.source === 'idle-act'
    // A gain at its target moves by exactly 0, so the neutral gains multiply every term by exactly 1.
    const reviewEase = 1 - Math.exp(-step / reviewEaseSeconds)
    for (const layer of ['shifts', 'drift', 'wobble', 'eyes', 'body'] as const)
      this.review[layer] += (this.reviewTarget[layer] - this.review[layer]) * reviewEase
    // The rate changes only when the next hold is drawn, so it needs no ease.
    this.review.shiftRate = this.reviewTarget.shiftRate
    // A target and value of exactly 0 move by exactly 0, so pep 0 stays exactly 0.
    this.pep += (this.pepTarget - this.pep) * (1 - Math.exp(-step / pepEaseSeconds))
    // The ease never arrives on its own; landing it returns a card set back to 0 to the exact calm baseline.
    if (Math.abs(this.pepTarget - this.pep) < 1e-4)
      this.pep = this.pepTarget
    if (this.pep !== 0) {
      this.blink.intervalScale /= 1 + pepBlinkRate * this.pep
      this.blink.durationScale = 1 - pepBlinkSpeed * this.pep
    }
    else {
      this.blink.durationScale = 1
    }
    this.posture.shiftRateScale *= this.review.shiftRate
    this.posture.layerGains.shift = this.review.shifts
    this.posture.layerGains.drift = this.review.drift
    this.posture.layerGains.continuous = this.review.wobble
    // With pep the head follows attention: every shift is led by the eyes and aimed where they look, holds are
    // longer, and a led fixation reaches further. All of it is exactly off at pep 0.
    const led = Math.min(1, this.pep / attentionLedPep)
    this.posture.aimShare = led
    this.posture.holdLimit = led === 0 ? Number.POSITIVE_INFINITY : attentionHoldLimitSeconds
    if (led !== 0)
      this.posture.shiftRateScale /= 1 + (attentionHoldScale - 1) * led
    this.attention.share = attentionShare + (1 - attentionShare) * led
    this.attention.wide = led
    // Speech onsets can lead a due posture shift, so detection runs before attention and posture see the shift time.
    const emphasis = this.emphasis.step(step, this.voice.level, emphasisAcceptance)
    this.onsetShifts.update(this.posture, this.emphasis, this.voice.speaking)
    const remaining = Math.max(this.performanceSettings.heldEmotions ? this.gestures.activeUntil() : 0, this.cueGestures.activeUntil()) - stepStart
    // Postpone only a due shift. Adding the remaining duration every step would accumulate minutes of idle delay.
    if (remaining > 0.5 && this.posture.secondsUntilShift <= step)
      this.posture.postponeShift(remaining)
    // A tool's explicit hold owns the eyes too; a free posture-led fixation must not shorten it.
    if (stepStart >= this.petGlanceUntil && stepStart >= this.chatGlanceUntil && this.gaze.claim?.source !== 'look-tool' && !this.cueGestures.eyesActive(stepStart) && !this.idleLayer.eyesOwned(stepStart))
      this.attention.update(this.posture, this.gaze, stepStart, step)
    this.onCursor += (Number(this.gaze.onCursor) - this.onCursor) * (1 - Math.exp(-step / cursorFixationSmoothingSeconds))
    if (this.gaze.onChat || this.onChatLevel !== 0)
      this.onChatLevel += (Number(this.gaze.onChat) - this.onChatLevel) * (1 - Math.exp(-step / cursorFixationSmoothingSeconds))
    const headShare = cursorShare * (headFollowBaseShare + headFollowCursorShare * this.onCursor)
    const followTarget = {
      cursorX: headShare * mapped.head.x,
      cursorY: headShare * (above ? mapped.head.y * (1 - this.approach) - approachHeadTuck * this.approach : mapped.head.y),
    }
    if (this.onChatLevel !== 0) {
      const chatHead = this.chatHeadFollow
      followTarget.cursorX += chatHead.x
      followTarget.cursorY += chatHead.y
    }
    this.follow(followTarget)
    this.posture.continuousScale = Math.min(this.performanceSettings.heldEmotions ? this.gestures.continuousScale(stepStart + step) : 1, this.cueGestures.continuousScale(stepStart + step))
    if (idle)
      this.posture.continuousScale = Math.min(this.posture.continuousScale, idle.continuousScale)
    // Steps whatever the pep, so its draws depend only on time and the inputs; at pep 0 both terms are exactly 0.
    const sway = this.sway.step({ talking: this.voice.speaking, onsetCount: this.emphasis.onsetCount, pep: this.pep, amplitude: this.posture.amplitudeScale, duck: this.posture.continuousScale })
    const swayHead = sway.head
    this.yawBias = 0.10 * this.placement.value * (1 - this.onCursor)
    if (this.observer && Math.abs(this.yawBias - this.lastEmittedYawBias) >= 0.005) {
      this.lastEmittedYawBias = this.yawBias
      this.notify({ kind: 'placement', at: stepStart, inward: this.placement.value, yawBias: this.yawBias })
    }
    if (this.posture.aimShare !== 0) {
      // A layer that holds the eyes moves the head itself (an act, a gesture, an emotion, the chat, the pet hand), so
      // the posture stays. The cursor turns the head through the follow bias, so a shift during pursuit aims at the home.
      const owned = this.gaze.claim !== null || this.gaze.onChat || this.petOverride
      const looking = this.gaze.onCursor ? { x: 0, y: 0 } : this.gaze.fixationPoint
      this.posture.aim = owned ? null : [headAimShare.x * looking.x, headAimShare.y * looking.y]
    }
    let posture = this.posture.step(step, this.yawBias !== 0
      ? [this.x.cursorX + this.yawBias, this.x.cursorY, 0]
      : [this.x.cursorX, this.x.cursorY, 0])
    // Read after this step's posture.step: the slow pose is the posture without the continuous wobble.
    let slowPose = this.posture.slowPose
    // Only the idle posture is smoothed. Gestures, reactions, emphasis and the pet keep their timing and size, and the
    // eyes counter-rotate for the smoothed slow pose, so they stay on their fixation while the head arrives late.
    if (this.hungBody) {
      posture = this.postureSmoothing.step(posture, step)
      slowPose = this.slowPoseSmoothing.step(slowPose, step)
    }
    const impulse = this.impulses.headOffset(stepStart + step)
    const petHead = this.pet.headOffset()
    const heldPosture = this.performanceSettings.heldEmotions ? this.hold.posture() : [0, 0, 0]
    const gestureHead = this.performanceSettings.heldEmotions ? this.gestures.headOffset(stepStart + step) : [0, 0, 0]
    const cueHead = this.cueGestures.headOffset(stepStart + step)
    this.headTerms = { posture, slow: slowPose, emphasis, impulse, pet: petHead, held: [heldPosture[0], heldPosture[1], heldPosture[2]], gesture: [gestureHead[0], gestureHead[1], gestureHead[2]], cue: cueHead, sway: [swayHead[0], swayHead[1], swayHead[2]] }
    // The eyes counter-rotate for the head without the continuous wobble: the same terms, minus that one. A focus act
    // whose head turns with its own look leaves its own part out of that while its glance holds the eyes.
    const carried = idle !== null && this.gaze.claim?.source === 'idle-act' ? idle.carriedHead : null
    const compose = (base: Readonly<Vec3>, uncarried: Readonly<Vec3> | null = null) => base.map((value, axis) => {
      let total = value + emphasis[axis] + impulse[axis] + petHead[axis]
      if (heldPosture[axis] !== 0)
        total += heldPosture[axis]
      if (gestureHead[axis] !== 0)
        total += gestureHead[axis]
      if (cueHead[axis] !== 0)
        total += cueHead[axis]
      if (idle && idle.head[axis] !== 0)
        total += uncarried && uncarried[axis] !== 0 ? idle.head[axis] - uncarried[axis] : idle.head[axis]
      if (swayHead[axis] !== 0)
        total += swayHead[axis]
      return clamp(total, 1)
    }) as Vec3
    const head = compose(posture)
    const compensationHead = compose(slowPose, carried)
    // Emotion recruitment owns its body lean; following its head pulse would leak clear into body.
    // Physics-owned body axes still follow the full head through rig physics, outside Natural's control.
    // The pet tilt is a whole-head gesture like a desktop nudge, so the body follows it.
    const nudge = this.impulses.headOffset(stepStart + step, false)
    const followerHead = posture.map((value, axis) => {
      const total = value + emphasis[axis] + nudge[axis] + petHead[axis]
      // Held posture recruits the follower at every band; short gestures own their separate strong-only body offset.
      return clamp(heldPosture[axis] === 0 ? total : total + heldPosture[axis], 1)
    }) as Vec3
    if (this.posture.shiftCount !== this.shiftCount) {
      this.shiftCount = this.posture.shiftCount
      this.body.beginShift()
    }
    const gaze = this.gaze.step(step)
    if (this.gaze.saccadeCount !== this.saccadeCount) {
      this.saccadeCount = this.gaze.saccadeCount
      this.blink.onGazeShift(this.gaze.saccadeSize)
      this.face.onGazeShift(this.gaze.saccadeSize)
    }
    const lean = this.impulses.bodyOffset(stepStart + step)
    const cueBody = this.cueGestures.bodyOffset(stepStart + step)
    for (const axis of [0, 1, 2] as const) {
      if (cueBody[axis] !== 0)
        lean[axis] += cueBody[axis]
      if (idle && idle.body[axis] !== 0)
        lean[axis] += idle.body[axis]
      if (sway.body[axis] !== 0)
        lean[axis] += sway.body[axis]
    }
    if (this.performanceSettings.heldEmotions) {
      const gestureBody = this.gestures.bodyOffset(stepStart + step)
      for (const axis of [0, 1, 2] as const) {
        if (gestureBody[axis] !== 0)
          lean[axis] += gestureBody[axis]
      }
    }
    const face = withHints(this.face.step(step), stepStart + step, this.impulses, this.pet, moodMouthForm(this.mood, this.performanceSettings), baseline, this.performanceSettings.heldEmotions && this.hold.level > 0 ? { hold: this.hold, accentScale: this.performanceSettings.held.accentScale } : undefined)
    const cueFace = this.cueGestures.faceOffset(stepStart + step)
    face.browLY += cueFace.browY
    face.browRY += cueFace.browY
    face.mouthForm += cueFace.mouthForm
    if (this.performanceSettings.heldEmotions) {
      // The laugh pulses ride on the composed face; the adapter clamps the smile and mouth to the rig range.
      // The mouth stays shut while speech is active or recent, like the idle mouth opening.
      const laugh = this.gestures.faceOffset(stepStart + step)
      face.eyeSmile += laugh.eyeSmile
      if (!this.face.speechActiveOrRecent)
        face.silentMouthOpen += laugh.mouthOpen
    }
    face.eyeOpenMultiplier *= (1 - approachEyeSoftening * this.approach) * (1 + baseline.eyeOpen)
    if (idle) {
      face.eyeOpenMultiplier *= idle.eyeOpen
      face.eyeOpenHint += idle.eyeOpenHint
      face.browLY += idle.browY
      face.browRY += idle.browY
      face.mouthForm += idle.mouthForm
      face.eyeSmile += idle.eyeSmile
      // A yawn is silent: the mouth stays with speech while it is active or recent.
      if (!this.face.speechActiveOrRecent)
        face.silentMouthOpen += idle.mouthOpen
    }
    const blinkFactor = idle ? this.blink.step(step) * (1 - idle.lidClose) : this.blink.step(step)
    // A closed-eye smile never starts against a held or fixated gaze, a pet, an idle act, a moving lid, or an empty room.
    const smile = this.smile.step({
      pep: this.pep,
      valence: this.mood.valence,
      blocked: this.gaze.claim !== null || this.gaze.onCursor || this.gaze.onChat || this.petOverride
        || idle !== null || this.idleLayer.eyesOwned(stepStart) || this.blink.lidMoving || this.energy.userAway,
    })
    if (smile.eyeSmile !== 0)
      face.eyeSmile += smile.eyeSmile
    this.smileLidClose = smile.lidClose
    return {
      head,
      compensationHead,
      body: this.body.step(step, followerHead).map((value, axis) => clamp(this.review.body * value + lean[axis], 1)) as Vec3,
      gaze: this.review.eyes === 1 ? gaze : { x: this.review.eyes * gaze.x, y: this.review.eyes * gaze.y },
      face,
      // Closing lids ride on the blink factor, the one eye channel every adapter lets reach fully closed.
      blinkFactor: smile.lidClose !== 0 ? blinkFactor * (1 - smile.lidClose) : blinkFactor,
      breath: this.breath.step(step),
    }
  }

  /** Reports the performed hold when its emotion or side differs from the last report; switched-off held emotions perform none. */
  private reportHold(at: number) {
    const emotion = this.performanceSettings.heldEmotions ? this.hold.emotion : null
    const side = emotion === null ? null : this.hold.side
    if (emotion === this.reportedHoldEmotion && side === this.reportedHoldSide)
      return
    this.reportedHoldEmotion = emotion
    this.reportedHoldSide = side
    this.notify({ kind: 'hold', at, emotion, strength: emotion === null ? 0 : this.hold.strength, side })
  }

  /** Exact two-stage critically damped follower update over one grid step. */
  private follow(targets: Record<Axis, number>) {
    for (const [axis, target] of Object.entries(targets) as [Axis, number][]) {
      const h = step / followers[axis]
      const e = Math.exp(-h)
      const oldU = this.u[axis]
      this.u[axis] = target + (oldU - target) * e
      this.x[axis] = target + ((this.x[axis] - target) + (oldU - target) * h) * e
    }
  }
}

/**
 * The orders a stage hands a Natural performer as the character mind decided them, without a time. A scene lends its
 * {@link NaturalMotion} through this view, so the stage does not forward them one by one.
 */
export type NaturalOrders = Pick<NaturalMotion, 'gesture' | 'addMood' | 'setFaceBaseline' | 'idleCue' | 'wake' | 'react' | 'chatRead' | 'beat' | 'idle' | 'cursorEpisode'>
