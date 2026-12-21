import type { Band, PerformanceEmotion } from '@proj-airi/stage-shared/expression-performance'
import type { PerformanceMode } from '@proj-airi/stage-shared/performance-state'

import type { ClipMaskGroup } from '../clip-mask'
import type { LocomotionFrame } from '../locomotion'
import type { TurnStep } from '../look-at'
import type { RestRelativeRotation, Vec3 } from '../types'
import type { BodySide } from './channels'

export type BodyBone = 'hips' | 'spine0' | 'spine1' | 'spine2' | 'spine3' | 'neck' | 'head'
export type BodyRest = 'none' | 'rest' | 'doze'
export type BodyActId = 'sigh' | 'shoulder-roll' | 'foot-replant' | 'look-around' | 'hand-inspect' | 'clasp-rock' | 'arm-swing' | 'hair-tuck' | 'yawn' | 'peek-chat' | 'heel-raise' | 'wave'
export type BodyEmotion = PerformanceEmotion
/** Natural's additive head terms; `sway` is pep's sway, zero at pep 0. */
export type BodyHeadTerm = 'emphasis' | 'impulse' | 'pet' | 'held' | 'gesture' | 'cue' | 'sway'
export type BodyCueKind = 'nod' | 'shake' | 'shrug' | 'lean' | 'glance'
/** Architecture 4a gesture forms; `hand-to-chest` and `thinking-hand` are the emotion-requested arm forms. */
export type BodyGestureForm = 'beat' | 'palm-up' | 'press' | 'point' | 'chop' | 'frame' | 'hand-to-chest' | 'thinking-hand'
/**
 * Held arm forms the gesture layer performs on a layer's request: an emotion's (4a) or an idle act's (4e). `clasp` is
 * the two-hand contact at 6.3's front-low anchor, requested for `both` hands. `hair-sweep` is the hair tuck's second
 * key, which the arm reaches from a held `hair-touch` without going home. The self-touch forms (`BodySelfTouchKind`)
 * are keys the act layer solves and plays itself; the gesture layer never holds them. `hip` rests one hand on her own
 * hip.
 */
export type BodyArmForm = Extract<BodyGestureForm, 'hand-to-chest' | 'thinking-hand'> | 'cover-mouth' | 'hair-touch' | 'hair-sweep' | 'clasp' | 'nail-curl' | 'nail-flat' | BodySelfTouchKind | 'wrist-glance' | 'clap' | 'push-stretch' | 'hip' | 'back-hold'
export type BodyGestureHand = BodySide | 'both'
export type BodyGesturePhase = 'rest' | 'preparation' | 'stroke' | 'hold' | 'retraction'
export type BodyReactionKind = 'body-poke' | 'head-poke' | 'pet' | 'drag'

/**
 * A gesture layer's report of its unit. `unitSeq` increments when a unit starts and `strokeSeq` when a stroke is
 * planned; `plannedHit` is that stroke's planned hit in performer seconds, null between strokes. `hand` names the
 * unit's hands, and from a stroke's start the hands that stroke.
 */
export interface BodyGestureReport {
  readonly unitSeq: number
  readonly strokeSeq: number
  readonly form: BodyGestureForm | null
  readonly hand: BodyGestureHand | null
  readonly phase: BodyGesturePhase
  readonly plannedHit: number | null
}

/** `seq` increments once per realised cue, emotion posture onset or release, or reaction. */
export interface BodyCueReport {
  readonly seq: number
  readonly kind: BodyCueKind | null
}

export interface BodyEmotionReport {
  readonly seq: number
  readonly emotion: PerformanceEmotion | null
  readonly phase: 'onset' | 'release' | null
}

export interface BodyReactionReport {
  readonly seq: number
  readonly kind: BodyReactionKind | null
}

export class BodyRigError extends Error {
  constructor(readonly field: string) {
    super(`Invalid body rig trait: ${field}`)
    this.name = 'BodyRigError'
  }
}

/** A leg segment a body rides on: the thigh turns about the hip joint, and the shin also bends at the knee. */
export interface BodyLegFollow {
  readonly side: BodySide
  readonly segment: 'thigh' | 'shin'
}

/** Absolute bind positions of one leg's IK joints, in the axes and units of `BodyArmTraits`. */
export interface BodyLegJoints {
  readonly hip: Readonly<Vec3>
  readonly knee: Readonly<Vec3>
  readonly ankle: Readonly<Vec3>
}

/** Kinematic obstacle, expressed in the rest-aligned axes of its canonical ancestor. */
export type BodyCollider = {
  readonly bone: BodyBone
  readonly centre: Readonly<Vec3>
  readonly rotation: Readonly<RestRelativeRotation>
  /**
   * A body on a leg bone keeps the hips as `bone`, where it sits at bind, and turns with this leg segment while the gait
   * carries the feet (`BodyPerformanceInput.gait.ankles`).
   */
  readonly leg?: BodyLegFollow
} & (
  | { readonly shape: 'sphere', readonly radius: number }
  | { readonly shape: 'capsule', readonly radius: number, readonly length: number }
  | { readonly shape: 'box', readonly halfSize: Readonly<Vec3> }
)

export interface BodyArmTraits {
  /** Absolute bind positions in model units, +X character left, +Y up, +Z forward. */
  readonly shoulder: Readonly<Vec3>
  readonly clavicle: Readonly<Vec3> | null
  /** Bind elbow minus shoulder, and wrist minus elbow, in the same axes and units. */
  readonly upperArm: Readonly<Vec3>
  readonly forearm: Readonly<Vec3>
  readonly handLength: number
  readonly fingers: 'full' | 'partial' | 'none'
  readonly twist: boolean
  /**
   * The abduction this arm rests at, radians from a straight-down arm: where the hanging arm clears this rig's body
   * (`BodyModel.rest`), or `DEFAULT_ARM_REST_POSE.abduct` for a rig nobody measured. The rest pose's other angles are
   * the performer's. The seeded rest pose, the reference the corrector fits its proxies to (`fitBody`) and
   * the pose every arm form starts from all take it.
   */
  readonly restAbduct: number
  /**
   * The `spineChain` link the clavicle (or, without one, the upper arm) hangs from, 0-based. Absent means the last
   * link. A rig whose chain runs above the shoulders, such as an MMD 上半身3 between 上半身2 and the neck, hangs the
   * arms lower on it, and a turn of a link above them moves the neck but not the shoulders (issue 502).
   */
  readonly parentLink?: number
}

export interface BodyRigTraits {
  readonly legLength: number
  readonly hips: Readonly<Vec3>
  /** Hierarchy order, lower to upper; one to four absolute bind positions. */
  readonly spineChain: readonly Readonly<Vec3>[]
  /** MMD commonly has hips and spine as siblings. */
  readonly spineParent: 'root' | 'hips'
  readonly neck: Readonly<Vec3>
  readonly head: Readonly<Vec3>
  /** Bind midpoint of the eye bones (one eye's place when the rig has only one); null when the rig has none. */
  readonly eyes: Readonly<Vec3> | null
  readonly arms: Readonly<Record<BodySide, BodyArmTraits>>
  readonly feet: Readonly<Record<BodySide, {
    readonly ankle: Readonly<Vec3>
    readonly toe: Readonly<Vec3> | null
    readonly heelBack: number
    readonly toeBend: boolean
    readonly toeIk: boolean
  }>>
  readonly legIk: boolean
  /** The leg IK chains' joints; null when either leg lacks one, and then leg bodies stay with the hips. */
  readonly legs: Readonly<Record<BodySide, BodyLegJoints>> | null
  readonly eyeYawLimit: number
  readonly eyePitchLimit: number
  /** Empty means use proportional torso and head proxies. Dynamic bodies never enter this list. */
  readonly colliders: readonly BodyCollider[]
  /**
   * Rigid clothing the arm guard clears each tick, as it clears `colliders`: a garment that moves with the bone it hangs
   * from, which the trunk can carry into a hanging arm. The arms plan without it, so it changes no key, capability or
   * back swing. Absent means none.
   */
  readonly clothing?: readonly BodyCollider[]
}

export interface BodyGazeGoal {
  readonly yaw: number
  readonly pitch: number
  readonly kind: 'free' | 'sustained' | 'travel'
}

/** Natural's idle behaviours, which the act layer gives a whole-body form. */
export type BodyIdleKind = 'stretch' | 'yawn' | 'look-around' | 'check-in' | 'peer' | 'zone-out' | 'nod-off' | 'sway' | 'sleep' | 'about-to-speak' | 'let-go' | 'sigh' | 'shoulder-roll' | 'shift-stance' | 'clasp-hands' | 'hair-touch' | 'heel-rock' | 'arm-swing' | 'hand-inspect' | 'contrapposto' | BodyScriptedKind

/** The kinds the act layer plays from a phase table (`act-scripts.ts`) on Natural's timing record. */
export type BodyScriptedKind = 'side-bend' | 'neck-stretch' | 'shake-out' | 'look-up' | 'outfit-look' | 'shoulder-look' | 'fly-follow' | 'head-shake' | 'wrist-glance' | BodySelfTouchKind | BodyHandsKind

/** The scripted kinds whose hand goes to a place on her body, each to the key of the arm form of its name. */
export type BodySelfTouchKind = 'eye-rub' | 'cheek-scratch' | 'lip-tap' | 'thigh-drum' | 'nape-scratch' | 'head-rub'

/**
 * The scripted kinds whose hands meet in front, both arms at one two-hand key (`HANDS_KEYS`), and play there: the rub,
 * the wring and the twiddle at the `clasp`, the `clap`, the `push-stretch` with the fingers interlaced, and the `clasp-hold`, the clasp held as a
 * posture for 20 to 120 s. `hands-on-hips` holds each hand at its own `hip` key as a posture, both or (variant 1) the
 * lead one. `hands-behind` holds both hands behind her back at their `back-hold` keys as a posture.
 */
export type BodyHandsKind = 'hand-rub' | 'hand-wring' | 'thumb-twiddle' | 'clap' | 'push-stretch' | 'clasp-hold' | 'hands-on-hips' | 'hands-behind'

/**
 * The idle behaviour the one idle scheduler (Natural) started, as the adapter maps it. The act layer plays its own form
 * of it from the tick it sees a new `seq`, and decides nothing. Times are seconds of the behaviour, not clock times.
 */
export interface BodyIdleAct {
  readonly seq: number
  readonly kind: BodyIdleKind
  /**
   * Natural's start, seconds on the clock the performer shares with it (the host rewinds both together). A scripted
   * kind plays from it, so its last phase and Natural's end report share one origin; the other kinds start at the tick
   * that first sees them.
   */
  readonly start: number
  /** Planned seconds from start to end; Infinity for sleep and the about-to-speak hold. */
  readonly duration: number
  /** Seconds a behaviour let go before its planned end fades over; null while it runs and after it ran its course. */
  readonly release: number | null
  readonly side: -1 | 1
  /** Sway period, seconds. */
  readonly period: number
  /** Repeats a body act fits into its duration: shoulder-roll sides, heel rocks, arm swings. */
  readonly count: number
  /** The act's variant: the clasp's place (0 in front, 1 behind the back), the hand inspect's hand (0 curled, 1 flat), a scripted kind's table. */
  readonly variant: 0 | 1
  /** Nod-off droops: `t` seconds after the start, sinking for `x` seconds. */
  readonly keys: readonly { readonly t: number, readonly x: number, readonly y: number }[]
  /** Glances in Natural's eye space (x right of the viewer, y up), `at` seconds after the start, held `hold` seconds. */
  readonly glances: readonly { readonly at: number, readonly x: number, readonly y: number, readonly hold: number }[]
  /** A scripted kind's phase lengths, seconds, in order; they add up to `duration`. Empty for the other kinds. */
  readonly phases: readonly number[]
}

/** Mapped intent; no Natural types cross this boundary. All times are active seconds. */
export interface BodyPerformanceInput {
  readonly head: {
    /** Natural posture only, converted to radians; terms stay separate for later whole-body layers. */
    readonly attitude: Readonly<RestRelativeRotation>
    readonly slow: Readonly<RestRelativeRotation>
    readonly terms: Readonly<Record<BodyHeadTerm, Readonly<RestRelativeRotation>>>
  }
  readonly posture: {
    readonly amplitude: number
    readonly shiftRate: number
    /** null releases the scheduler; positive support means the RIGHT foot. */
    readonly support: number | null
  }
  readonly gaze: BodyGazeGoal & {
    readonly saccadeSeq: number
    /** Natural openness, 1 open; body output is closure, 1 shut. */
    readonly blinkFactor: number
    /** High-passed eye residue, already in radians. */
    readonly micro: { readonly yaw: number, readonly pitch: number }
    /**
     * The scheduler's own idle act holds the gaze with a glance. Only then may an act that looks at the hand aim the goal
     * at it (`PerformancePlan.gaze`); a higher glance, such as a chat read, takes the claim and the act plays on unseen.
     */
    readonly idleAct: boolean
  }
  readonly breath: { readonly phase: number, readonly period: number, readonly scale: number }
  readonly voice: {
    readonly speaking: boolean
    readonly level: number
    readonly slow: number
    readonly onsetSeq: number
    readonly emphasis: { readonly seq: number, readonly at: number, readonly magnitude: number, readonly tau: number, readonly kind: 'nod' | 'tilt', readonly side: number } | null
  }
  readonly mood: { readonly valence: number, readonly arousal: number, readonly tension: number }
  readonly energy: { readonly level: number, readonly mode: PerformanceMode, readonly away: boolean, readonly reactingUntil: number }
  readonly held: { readonly emotion: BodyEmotion | null, readonly strength: number, readonly level: number, readonly side: number }
  readonly events: {
    readonly impulse: { readonly seq: number, readonly at: number, readonly emotion: BodyEmotion, readonly intensity: number, readonly band: Band, readonly side: number } | null
    readonly gesture: { readonly seq: number, readonly at: number, readonly kind: 'laugh' | 'recoil' | 'shake' | 'drop' | 'sway' | 'tilt-in' | 'look-away' | 'nod-off', readonly side: number, readonly scale: number, readonly lifetime: number } | null
    readonly cue: { readonly seq: number, readonly start: number, readonly end: number, readonly kind: BodyCueKind, readonly count: number, readonly side: number } | null
    readonly poke: { readonly seq: number, readonly at: number, readonly region: 'head' | 'body', readonly x: number, readonly y: number } | null
    readonly pet: { readonly level: number, readonly active: boolean, readonly x: number, readonly y: number }
    readonly react: { readonly seq: number, readonly at: number, readonly kind: 'wake' | 'screen-change' } | null
  }
  readonly directive: {
    readonly stance: 'stand' | 'sit' | 'sleep'
    readonly rest: BodyRest
    readonly act: { readonly seq: number, readonly id: BodyActId, readonly seed: number } | null
  }
  /** Actual facing in the stance frame; feed back facingYaw when no external planner owns it. */
  readonly facingYaw: number
  readonly allowTurn: boolean
  /**
   * Another writer carries her feet, such as a gait or library travel that holds her legs or hands them back: her weight
   * centres as it does through a turn, so her free heel rises about its ball only with her next weight shift once she
   * stands on her own. Absent is false.
   */
  readonly feetCarried?: boolean
  /**
   * The viewer's direction (the camera) in the stance frame, before Natural's fixation deflects it: the body's home,
   * which the feet return to face while the gaze is free. The facing when the body has no points.
   */
  readonly viewerYaw: number
  readonly dragging: boolean
  readonly attention: { readonly approach: number, readonly cursorShare: number }
  /** Root linear velocity in stance axes, model units/s; never integrated into root position. */
  readonly rootVelocity: Readonly<Vec3>
  readonly owned: Readonly<Record<ClipMaskGroup, number>>
  /** Null while gait is absent. Channels use BODY_CHANNELS: lower body overrides, torso/arms add. */
  readonly gait: {
    readonly weight: number
    readonly support: number
    readonly mode: LocomotionFrame['mode']
    readonly walkForm: boolean
    readonly channels: ArrayLike<number>
    /**
     * The ankle targets the leg IK reaches this tick (the gait's foot targets with their roll), in the stance frame and
     * model units; null without leg IK. The collision corrector poses the leg bodies from them.
     */
    readonly ankles: Readonly<Record<BodySide, Readonly<Vec3>>> | null
  } | null
  /**
   * Another writer's walk swing for the arms while it carries her and no gait does, such as library travel's: its
   * shoulder flexion (`Flex`) and elbow bend (`Elbow`) per side in `BODY_CHANNELS`, at `weight`; other channels are not
   * read. The arms swing as a gait's walk form swings them: they open by the walking clearance, the back swing eases into
   * the room behind the hip, the elbow bends at least as far as the swing's, and the corrector clears them. Absent or
   * null swings nothing.
   */
  readonly armSwing?: { readonly weight: number, readonly channels: ArrayLike<number> } | null
  /**
   * The trunk she shows while another writer turns her hips, spine, neck or head: channels `hipsYaw` to `headRoll`
   * in `BODY_CHANNELS` order. The collision corrector clears the arms against it; the frame keeps the performer's own
   * trunk channels. Absent or null clears them against the performer's trunk.
   */
  readonly trunk?: ArrayLike<number> | null
  /**
   * Per-side abduction added to the rig's rest (`BodyArmTraits.restAbduct`), radians: a host's override of the hang, 0
   * otherwise. It moves the arm only; the rest reference, the fitted proxies and the arm forms keep the rig's rest.
   */
  readonly armLift: Readonly<Record<BodySide, number>>
  /** The latest idle behaviour Natural started, kept after it ends; null before the first and without an idle drive. */
  readonly idle: BodyIdleAct | null
  /**
   * The phase, radians, at which the sway of `idle` plays while it is bound to the beat (Natural's
   * `bodyIntent().idle.groovePhase`, blended across the ticks of a display frame); null otherwise, and always without
   * beats.
   */
  readonly groovePhase: number | null
}

export interface BodyCapabilities {
  readonly gestures: Readonly<Record<BodySide, boolean>>
  readonly headClearance: Readonly<Record<BodySide, boolean>>
  /**
   * Both arms reach the two-hand `clasp` at 6.3's front-low anchor, clear of the proxies inside the limits. Without it
   * the rig does not clasp (6.3), and a host tells its idle scheduler so that it does not draw the clasp.
   */
  readonly clasp: boolean
  /**
   * The rig performs the hair tuck (4e act 8): both arms reach its two keys (`hair-touch`, then `hair-sweep` from it),
   * clear of the proxies inside the limits, which is the head clearance the act requires. Without it a host tells its
   * idle scheduler not to draw the tuck.
   */
  readonly hairTouch: boolean
  /**
   * The rig performs the hand inspect (4e act 5): its fingers are present, so the hand shows something to look at, and
   * both arms reach both of the act's keys (`nail-curl`, `nail-flat`) clear of the proxies inside the limits. Without it
   * a host tells its idle scheduler not to draw the act.
   */
  readonly handInspect: boolean
  /**
   * The rig performs each self-touch act: its fingers are present, so the fingers' motion shows, and both arms reach
   * the act's key (the arm form of its name) clear of the proxies inside the limits. Without it a host tells its idle
   * scheduler not to draw the act.
   */
  readonly selfTouch: Readonly<Record<BodySelfTouchKind, boolean>>
  /**
   * The rig performs each hands-together act: both arms reach its two-hand key (`HANDS_KEYS`), and for the thumb
   * twiddle, which plays in the thumbs, every finger bone of both hands is present. Without it a host tells its idle
   * scheduler not to draw the act.
   */
  readonly hands: Readonly<Record<BodyHandsKind, boolean>>
  /**
   * The rig performs the wrist glance: both arms reach its key (`wrist-glance`) clear of the proxies inside the limits.
   * Without it a host tells its idle scheduler not to draw the act.
   */
  readonly wristGlance: boolean
}

export interface BodyActFeedback {
  readonly seq: number
  readonly id: BodyActId
  readonly state: 'playing' | 'finished' | 'cancelled'
}

/**
 * An in-place re-plant of one foot (architecture 4e act 3), issued on the tick it starts: the foot lifts `lift` model
 * units at mid-step and lands `yaw` radians from its standing angle, the facing the turn steps keep. `startTime` is
 * performer seconds, the turn steps' clock.
 */
export interface BodyFootStep {
  readonly foot: BodySide
  readonly startTime: number
  readonly duration: number
  readonly yaw: number
  readonly lift: number
  /**
   * Where the foot lands, model units from its standing place (its bind spot beside the root, turned with the facing),
   * in the standing frame: `x` toward her left, `z` forward. Omitted, the foot turns about the root to `yaw` from where
   * it stands, as a turn step does. A placement is absolute, so re-plants never add up and every layer may issue one.
   */
  readonly offset?: { readonly x: number, readonly z: number }
}

/** Borrowed until the next step/reset; copy channels for display interpolation. */
export interface BodyPerformanceFrame {
  readonly tick: number
  readonly channels: Float32Array
  /** Same pelvis channels, scaled by legLength, in stance model units. */
  readonly pelvis: Readonly<Vec3>
  readonly support: number
  /** Absolute stance-frame line; use the rendered head to aim the eyes closed-loop. */
  readonly gaze: { readonly yaw: number, readonly pitch: number }
  /**
   * Limited residual in the canonical FK head frame, for diagnostics; adapters aim per eye. `aimYaw` and `aimPitch`
   * are the residual before the eyes' limits: past a limit, the head carries the line of sight.
   */
  readonly eyes: { readonly yaw: number, readonly pitch: number, readonly aimYaw: number, readonly aimPitch: number }
  readonly facingYaw: number
  readonly turning: boolean
  readonly turnStarted: boolean
  readonly turnSteps: readonly TurnStep[]
  readonly footSteps: readonly BodyFootStep[]
  /**
   * The latest startle a layer raised (`PerformanceModulation.startleSeq`), for the host to hand its gait on the next
   * tick (`LocomotionInput.startle`): `seq` counts startles from construction or reset, `strength` is the latest one's,
   * in [0, 1]. The gait checks a walking stride by it and ignores it while she stands.
   */
  readonly startle: { readonly seq: number, readonly strength: number }
  readonly lidClose: number
  readonly mouthOpen: number
  readonly act: BodyActFeedback | null
  readonly capabilities: BodyCapabilities
  readonly diagnostics: {
    readonly shiftTarget: number
    readonly dwell: number
    readonly speechLift: number
    readonly inhales: number
    readonly gazeShifts: number
    readonly blinks: number
    readonly correction: Readonly<Record<BodySide, number>>
    readonly penetration: Readonly<Record<BodySide, number>>
    readonly headPenetration: Readonly<Record<BodySide, number>>
    /**
     * Ticks on which an arm had no pose clear of the proxies and kept its last valid arm, hand and finger channels
     * while the rest of the body moved on; `last` names the latest side, its remaining depth in model units and tick.
     */
    readonly collisions: { readonly count: number, readonly last: { readonly side: BodySide, readonly depth: number, readonly tick: number } | null }
    /**
     * Arm ticks, since construction or reset, on which the corrector's discontinuous fallbacks ran: `capHits` when the
     * 6 degree step cap bounded a projection, `guardScans` when a contact survived projection and the guard scan began.
     * A hold (`collisions.count`) follows a failed scan.
     */
    readonly corrector: { readonly capHits: number, readonly guardScans: number }
    /**
     * The latest report of each layer kind (zeros and nulls while no layer reports). `gesture.activation` is the
     * largest weight any gesture layer applied this tick to a channel of each side's arm, measured by the stack.
     */
    readonly gesture: BodyGestureReport & { readonly activation: Readonly<Record<BodySide, number>> }
    readonly cue: BodyCueReport
    readonly emotion: BodyEmotionReport
    readonly reaction: BodyReactionReport
  }
}
