import type { MMD } from '@moeru/three-mmd'
import type { BodyModel } from '@proj-airi/motion-driver-humanoid/body-model'
import type { ClipBoneMask, ClipMaskGroup } from '@proj-airi/motion-driver-humanoid/clip-mask'
import type { BodyDirectorInput } from '@proj-airi/motion-driver-humanoid/director'
import type { PlantedContacts, TravelStatus } from '@proj-airi/motion-driver-humanoid/library'
import type { GaitBaseline, GaitStyle, LocomotionFrame, MutableGaitStyle } from '@proj-airi/motion-driver-humanoid/locomotion'
import type { BodyCapabilities, BodyGazeGoal, BodyPerformanceInput, BodyRigTraits } from '@proj-airi/motion-driver-humanoid/performance'
import type { BodyIntent, Vec3 } from '@proj-airi/motion-driver-humanoid/types'
import type { NaturalBodyIntent, NaturalMotionFrame } from '@proj-airi/motion-driver-natural/frame-types'
import type { IdleBodyKind } from '@proj-airi/motion-driver-natural/idle-activities'
import type { MotionLibrary } from '@proj-airi/motion-library'
import type { AnimationClip } from 'three'

import type { MMDCleanPose, MMDFrameContext, MMDFrameStage } from '../frame-pipeline'
import type { MMDLibraryBody } from '../library'
import type { MMDRigProfile } from '../rig'
import type { MMDTouchCollider } from '../touch/colliders'
import type { MMDArmsMeasurement, MMDBodyModelSummary } from './arms'
import type { MMDBodyPoints } from './attention'
import type { MMDBodyModel } from './body-model'
import type { MMDBodyRoot, MMDLocomotionGoal } from './locomotion'
import type { MMDBodyEvent, MMDBodyWeights } from './performer'

import { summariseBodyModel } from '@proj-airi/motion-driver-humanoid/body-model'
import { buildLibraryRig, travelStatus } from '@proj-airi/motion-driver-humanoid/library'
import { NEUTRAL_GAIT_STYLE, walkStyleFrom } from '@proj-airi/motion-driver-humanoid/locomotion'
import { BODY_CHANNELS, BODY_TICK, createPerformanceLayers, writeGaitChannels } from '@proj-airi/motion-driver-humanoid/performance'
import { WALK_URGENCY } from '@proj-airi/motion-driver-humanoid/types'
import { Quaternion, Vector3 } from 'three'

import { readMMDLibraryRest } from '../library'
import { fnv1a32 } from '../natural/seed'
import { buildMMDClipMask, toRigTraits } from '../rig'
import { buildMMDClothColliders, buildMMDHeadColliders } from '../touch/colliders'
import { MMDArms } from './arms'
import { readMMDBodyModel } from './body-model'
import { MMDBodyClock } from './clock'
import { MMDEyes } from './eyes'
import { meshAnkleTarget, MMDFootContact } from './feet'
import { MMDBodyIntent } from './intent'
import { MMDLibraryTravel } from './library-travel'
import { MMDLocomotion } from './locomotion'
import { MMDBodyPerformer } from './performer'
import { MMDBodyPose } from './pose'
import { buildBodyRigTraits, fitMMDArmVolumes } from './rig-traits'
import { readMMDArmCollisionReport } from './secondary-motion'

export type { MMDBodyModel } from './body-model'
export { readMMDBodyModel } from './body-model'
export type { MMDBodyRoot, MMDLocomotionGoal } from './locomotion'
export type { MMDBodyEvent } from './performer'
export type { MMDArmCollisionReport } from './secondary-motion'
export { prepareMMDSecondaryMotion } from './secondary-motion'

/** The body model as the diagnostics snapshot publishes it (`arms.bodyModel`); `MMDArms` fills `armCollisions` once the setup ran. */
function mmdBodyModelSummary(model: BodyModel): MMDBodyModelSummary {
  return { ...summariseBodyModel(model), armCollisions: null }
}

/**
 * The whole-body idle kinds this rig cannot perform, for `NaturalIdleDrive.unreachable`: the clasp without the `clasp`
 * capability, the hair touch without `hairTouch` (both arms reach the tuck's keys, clear of the head, which is 4e
 * act 8's head clearance), the hand inspect without `handInspect` (finger bones, and both of its keys reached), each
 * self-touch act without its `selfTouch` entry (finger bones, and both arms reach its key), each hands-together act
 * without its `hands` entry (both arms reach its two-hand key), and the wrist glance without `wristGlance`. A rig
 * without a body performer (`null`) performs none of them. The scene and the headless runner hand Natural the same
 * list, so neither draws an act that would show nothing.
 */
export function idleKindsOutOfReach(capabilities: BodyCapabilities | null): readonly IdleBodyKind[] {
  const kinds: IdleBodyKind[] = []
  if (!capabilities?.clasp)
    kinds.push('clasp-hands')
  if (!capabilities?.hairTouch)
    kinds.push('hair-touch')
  if (!capabilities?.handInspect)
    kinds.push('hand-inspect')
  for (const kind of ['eye-rub', 'cheek-scratch', 'lip-tap', 'thigh-drum', 'nape-scratch', 'head-rub'] as const) {
    if (!capabilities?.selfTouch[kind])
      kinds.push(kind)
  }
  for (const kind of ['hand-rub', 'hand-wring', 'thumb-twiddle', 'clap', 'push-stretch', 'clasp-hold', 'hands-on-hips', 'hands-behind'] as const) {
    if (!capabilities?.hands[kind])
      kinds.push(kind)
  }
  if (!capabilities?.wristGlance)
    kinds.push('wrist-glance')
  return kinds
}

export interface MMDBodyInput {
  readonly enabled: boolean
  /** True when the host moves the root through the `root` handle (stage mode). Without it the gait never leaves idle. */
  readonly rootMotion: boolean
  readonly frame: NaturalMotionFrame
  /** `controller.bodyIntent()` of the same Natural frame. */
  readonly intent: NaturalBodyIntent
  /** The host energy handed to Natural, 0-1. */
  readonly energy?: number
  /** The director's stance; standing when absent. */
  readonly stance?: BodyIntent['stance']
  /** The director's clip-free rest or doze. */
  readonly rest?: BodyIntent['rest']
  /** The world-space points the gaze goal chooses from by `intent.gaze.on`; null when the host tracks no gaze. */
  readonly points: MMDBodyPoints | null
  readonly disableFootContact: boolean
  /** QA switch: the head, neck and eyes keep the clip pose and the gaze point is cleared. */
  readonly disableLookAt: boolean
  /** Looping base clips. They duck the body fully but keep half of the head's gaze. */
  readonly stanceClips: ReadonlySet<string>
  /** Debug override of the arm rest hang angle in degrees below horizontal (0-90); null or absent keeps the body model's rest clearance. */
  readonly armRestHangDeg?: number | null
  /** The user drags the character. */
  readonly dragging: boolean
  /** The clip the animation manager reports on its layer (`snapshot().layer.name`); `performing()` reads its weight. */
  readonly layerClip?: string | null
  /**
   * The director's full-layer action is in its `playing` phase. It owns root and leg IK from that frame on, because the
   * clip's weight is still 0 on the frame the manager creates the layer.
   */
  readonly fullLayerPlaying?: boolean
  /** The director's playing action is a library act, which the library performer plays without a clip. */
  readonly libraryActPlaying?: boolean
  /** A walk style that replaces the one her mood, energy and baseline give (QA and lab runs). */
  readonly walkStyle?: GaitStyle
  /** The character's walking baseline, which her mood and energy move; the neutral walk's when absent. */
  readonly walkBaseline?: GaitBaseline
}

export interface MMDRegisterClipOptions {
  /** Groups the clip owns even though its mask keyed none of their bones, so a full-body action stops the gait. */
  readonly forceGroups?: readonly ClipMaskGroup[]
}

const OWNERSHIP_GROUPS: readonly ClipMaskGroup[] = ['root', 'leftLegIk', 'rightLegIk', 'lowerBody', 'leftArm', 'rightArm', 'leftFingers', 'rightFingers', 'upperBody', 'head']

export type MMDBodyOwnership = Readonly<Record<ClipMaskGroup, number>>

/** Share of the head and neck gaze kept under a fully weighted stance clip. */
export const STANCE_HEAD_ATTENTION = 0.5

/** Time constant over which a turned hip yaw hands facing over to the root once the gait leaves idle. */
const FACING_HANDOFF = 0.1
/** Seconds over which standing acting passes between the generated body and the library, either way. */
const LIBRARY_HANDOFF_SECONDS = 0.5
/** Seconds she stands free before the library takes her, so a pause between phrases does not hand her back and forth. */
const LIBRARY_SETTLE_SECONDS = 1.5
/** A free fixation of one Natural gaze unit is 20 degrees of visual angle. */
const FIXATION_SPAN = 20 * Math.PI / 180
/** Walking looks along the travel direction, slightly down. */
const TRAVEL_PITCH = 5 * Math.PI / 180
/** Lid closure the face shows at which a blink starts, and below which the lids count as open again. */
const LID_ONSET = 0.1
const LID_REOPEN = 0.05

/** Owns one model's body: ownership, the 120 Hz clock, the gait and the performer, and the stages that pose them. */
export class MMDBody {
  readonly poseStages: MMDFrameStage[]
  readonly surfaceStage: MMDFrameStage
  readonly traits: BodyRigTraits | null
  /** The body model the arms clear, with its volumes as colliders; null when the rig lacks a bone it needs. */
  readonly bodyModel: MMDBodyModel | null
  /**
   * What the arm gate measures and the collider overlay draws: the model's hard volumes (region `body`), the author's
   * kinematic head and neck bodies (region `head`), and the rest shapes of the model's locked garments (region `body`),
   * each at the scale the performer's corrector fitted it to the rest hang (`MMDBodyPerformer.colliderFit`), without any
   * it fitted to nothing.
   */
  readonly armVolumes: readonly MMDTouchCollider[]
  private readonly pose: MMDBodyPose
  private readonly eyes: MMDEyes
  private readonly feet: MMDFootContact
  private readonly locomotion: MMDLocomotion | null
  /** Whether she may walk, calibrated from the rig when the model loads; without it she stands and acts in place. */
  readonly travel: TravelStatus
  private readonly performer: MMDBodyPerformer | null
  private readonly arms: MMDArms
  private readonly clock = new MMDBodyClock()
  private readonly intent = new MMDBodyIntent()
  private readonly listeners = new Set<(event: MMDBodyEvent) => void>()
  private lidsClosing = false
  private readonly masks = new Map<string, ClipBoneMask>()
  private readonly owned: Record<ClipMaskGroup, number> = { root: 0, leftLegIk: 0, rightLegIk: 0, lowerBody: 0, leftArm: 0, rightArm: 0, leftFingers: 0, rightFingers: 0, upperBody: 0, head: 0 }
  /** Ownership by non-stance clips only. Stance clips reduce foot contact through their foot-IK tracks instead. */
  private readonly oneShotOwned: Record<ClipMaskGroup, number> = { root: 0, leftLegIk: 0, rightLegIk: 0, lowerBody: 0, leftArm: 0, rightArm: 0, leftFingers: 0, rightFingers: 0, upperBody: 0, head: 0 }
  private readonly weights: MMDBodyWeights = { pelvis: 0, hips: 0, torso: 0, head: 0, leftArm: 0, rightArm: 0, leftFingers: 0, rightFingers: 0 }
  /** `weights` with the pelvis and hips the library holds, for the torso stage (`torsoWeights`). */
  private readonly heldWeights: MMDBodyWeights = { ...this.weights }
  private stanceWeight = 0
  private facingWeight = 0
  private contactDuck = 1
  private readonly clipWeights = new Map<string, number>()
  private armsSnapshot: MMDArmsMeasurement | null = null
  private readonly root: MMDBodyRoot | undefined
  private goal: MMDLocomotionGoal | null = null
  private gait: LocomotionFrame | null = null
  private readonly gaitEvents: LocomotionFrame['events'][number][] = []
  private readonly gaitChannels = new Float64Array(BODY_CHANNELS.length)
  /** The walk style her mood, energy and baseline give this frame. */
  private readonly walkStyle: MutableGaitStyle = { ...NEUTRAL_GAIT_STYLE }
  /** The leg IK's ankle targets of the latest gait tick, mesh-local: the performer's corrector poses the leg bodies from them. */
  private readonly gaitAnkles = { left: { x: 0, y: 0, z: 0 }, right: { x: 0, y: 0, z: 0 } }
  /**
   * Library travel's arm swing for the performer (`BodyPerformanceInput.armSwing`). Travel poses once a display frame, so
   * each body tick reads the swing between the previous frame's and this frame's at its own time; the performer's follower
   * inverse then sees a smooth signal at any display rate.
   */
  private readonly travelSwing = { weight: 0, channels: new Float64Array(BODY_CHANNELS.length) }
  private readonly swingFrom = { weight: 0, channels: new Float64Array(BODY_CHANNELS.length) }
  private readonly swingTo = { weight: 0, channels: new Float64Array(BODY_CHANNELS.length) }
  private swingWarm = false
  private readonly gaitInput: { weight: number, support: number, mode: LocomotionFrame['mode'], walkForm: boolean, channels: Float64Array, ankles: Record<'left' | 'right', Vec3> | null } = { weight: 0, support: 0, mode: 'idle', walkForm: false, channels: this.gaitChannels, ankles: null }
  private gaitEnabled = false
  /** Library travel on the desktop stage; null keeps the generated gait. */
  private libraryTravel: MMDLibraryTravel | null = null
  private libraryHeld = false
  /** The clean pose Natural's stages write on this frame: the pipeline's, or the library's walking base. */
  private frameClean: MMDCleanPose | null = null
  private rootX = 0
  /** Her root's depth off the ground line: only library travel moves it, as its turns leave her. */
  private rootZ = 0
  private rootYaw = 0
  private readonly rootPosition = new Vector3()
  private readonly rootVelocity = { x: 0, y: 0, z: 0 }
  private support = 0
  /** The performer's latest startle (`BodyPerformanceFrame.startle`), handed to the gait on the next tick. */
  private readonly startle = { seq: 0, strength: 0 }
  private skate = 0
  private skateContact = 0
  /** The largest per-frame contact skate since the last `resetSkateContactPeak()` (model units per frame). */
  private skateContactPeak = 0
  /** Library travel's pivot skate and error after the pose stages, the largest since the last snapshot (`resetSkateContactPeak`). */
  private readonly posedPeak = { skate: 0, error: 0 }
  /**
   * A placement took her while the generated gait still posed her legs, so she had no standing feet to keep: every
   * placement of that drag re-plants both feet at bind, and her knees jump. Library travel steps in instead (`takeFromWalk`).
   */
  private pickedUpWalking = false
  private facing = 0
  private turns = 0
  private turning = false
  private headYaw = 0
  private offset = new Vector3()
  private input: MMDBodyInput | null = null
  private readonly clips = new Map<string, AnimationClip>()
  private feetSnapshot: { maxError: number, errorL: number, errorR: number, contact: number, pivots: PlantedContacts['pivots'] | null } = { maxError: 0, errorL: 0, errorR: 0, contact: 0, pivots: null }
  private readonly gazeGoal = { yaw: 0, pitch: 0, kind: 'free' as BodyGazeGoal['kind'] }
  /** The camera direction in the stance frame, before Natural's fixation deflects it; the facing without points. */
  private viewerYaw = 0
  /** Mesh-local start and length of the gaze line; the eyes aim at its far end. */
  private readonly gazeOrigin = new Vector3()
  private gazeDistance = 0
  private readonly gazePoint = new Vector3()
  private readonly scratch = new Vector3()
  private gazeTarget: Vector3 | null = null
  private library: MMDLibraryBody | null = null
  /** The library's linear share of standing acting; the stages ease it with a smoothstep. */
  private libraryOwn = 0
  /** Seconds she has stood free without a break. */
  private freeSeconds = 0
  /** The trunk she showed in the last frame while the standing or travel library turned it, for the performer's arms; null otherwise. */
  private readonly libraryTrunkChannels = new Float32Array(BODY_CHANNELS.length)
  private libraryTrunk: Float32Array | null = null
  /** The share of each arm the performer clears as drawn this frame (`clearDrawnArms`): an act's, or Natural's under a clip's or the library's trunk. */
  private readonly drawnArms = { left: 0, right: 0 }
  /** The trunk she shows this frame from the bind pose, which `clearDrawnArms` clears those arms against. */
  private readonly drawnTrunk = new Float32Array(BODY_CHANNELS.length)
  private readonly attentionPoint = new Vector3()

  constructor(mmd: MMD, rig: MMDRigProfile, options: { modelKey: string, input: () => MMDBodyInput | null, root?: MMDBodyRoot }) {
    this.pose = new MMDBodyPose(mmd, rig)
    this.eyes = new MMDEyes(this.pose)
    this.feet = new MMDFootContact(this.pose)
    const legs = this.feet.bindLegs
    this.travel = calibrateTravel(this.pose, legs !== null)
    this.locomotion = legs && this.travel.available ? new MMDLocomotion(legs, toRigTraits(rig), fnv1a32(`${options.modelKey}:locomotion`), this.feet.rollGeometry) : null
    if (this.locomotion)
      this.rootPosition.copy(this.locomotion.frame.root.position)
    this.root = options.root
    const { skeleton, bindMatrix } = mmd.mesh
    // The arms plan around the body model's volumes and rest at its rest abduction; the guard also clears its locked
    // garments. The model fits no head, so the author's kinematic head and neck bodies follow its volumes; the author's
    // simulated bodies are only reported as cloth contact.
    this.bodyModel = readMMDBodyModel(mmd, rig)
    const head = buildMMDHeadColliders(mmd.pmx, skeleton.boneInverses, bindMatrix, rig)
    const bodyRig = this.bodyModel ? buildBodyRigTraits(mmd.pmx, rig, { rest: this.bodyModel.model.rest, volumes: this.bodyModel.volumes, clothing: this.bodyModel.clothing }, head, { boneInverses: skeleton.boneInverses, bindMatrix }) : null
    this.traits = bodyRig?.traits ?? null
    const seed = fnv1a32(options.modelKey)
    this.performer = this.traits
      ? new MMDBodyPerformer(this.pose, this.traits, { seed, layers: createPerformanceLayers({ traits: this.traits, seed }), onEvent: event => this.listeners.forEach(listener => listener(event)) })
      : null
    // The arm gate measures what the corrector clears: each volume at the scale the corrector fitted its own body to the
    // rest hang, and none fitted to nothing. Without a performer the gate measures them whole.
    this.armVolumes = this.performer && bodyRig
      ? fitMMDArmVolumes(bodyRig.volumes, this.performer.colliderFit())
      : [...this.bodyModel?.volumes.map(volume => volume.collider) ?? [], ...head]
    this.arms = new MMDArms(this.pose, { kinematic: this.armVolumes.filter(collider => collider.region === 'body'), dynamic: buildMMDClothColliders(mmd.pmx, skeleton.boneInverses, bindMatrix, rig) }, this.armVolumes.filter(collider => collider.region === 'head'), this.bodyModel && mmdBodyModelSummary(this.bodyModel.model), () => readMMDArmCollisionReport(mmd)?.status ?? null)
    this.poseStages = [
      // Root motion lands before every bone write and before physics, so the pose and Ammo both see this frame's root.
      { id: 'locomotion', run: (context) => {
        this.input = options.input()
        this.updateOwnership(context.clean.clipWeights)
        if (this.input?.enabled)
          this.advance(context)
        this.frameClean = this.libraryTravel && this.input?.enabled ? this.libraryTravel.apply(context.clean) : context.clean
        this.updateLibraryOwnership(context.dt)
      } },
      { id: 'body-torso', run: (context) => {
        const clean = this.frameClean ?? context.clean
        this.offset.set(0, 0, 0)
        if (this.input?.enabled && this.performer)
          this.offset.copy(this.performer.applyTorso(clean, this.torsoWeights()))
      } },
      { id: 'foot-contact', run: (context) => {
        if (!this.input?.enabled)
          return
        // The library's solver has planted the feet while it holds the legs; its IK chains are off.
        if (this.libraryTravel?.holding) {
          this.feet.hold(context, { disabled: this.input.disableFootContact, contactDuck: this.contactDuck, clips: this.clips })
          return
        }
        // Evaluate IK parent space with this frame's FINAL facing. Restore it
        // immediately: the head stage is the owner of the visible center yaw.
        const center = this.pose.bone(rig.hipsTranslation.center)
        const before = center?.quaternion.clone()
        this.applyFacing(context.clean)
        this.feet.plan(context, {
          offset: this.offset,
          translationBase: this.frameClean ?? undefined,
          duck: 1 - this.torsoWeights().pelvis,
          contactDuck: this.contactDuck,
          disabled: this.input.disableFootContact,
          turnSteps: this.performer?.turnSteps ?? [],
          footSteps: this.performer?.footSteps ?? [],
          now: this.clock.time,
          clips: this.clips,
          root: { x: this.rootX, z: this.rootZ, yaw: this.rootYaw },
          gait: this.gait && this.gait.weight > 0 ? this.gait : null,
          footPitch: this.performer?.footPitch,
          // An act keeps the hips by its own weight and can outlast her standing's share, so the share by which the library
          // posed them in the last frame counts too (issue 542). Not the translation's: a rig may have no bone to move.
          libraryShare: Math.max(this.libraryOwn, this.library?.hipsWeight ?? 0),
        })
        if (center && before) {
          center.quaternion.copy(before)
          center.updateWorldMatrix(false, true)
        }
      } },
      { id: 'body-head', run: (context) => {
        const clean = this.frameClean ?? context.clean
        if (!this.input?.enabled)
          return
        this.applyFacing(clean)
        if (this.performer && !this.input.disableLookAt)
          this.headYaw = this.performer.applyHead(clean, Math.max(this.weights.head, this.libraryTravel?.trunkShare ?? 0))
      } },
      { id: 'body-arms', run: (context) => {
        // Natural's arms are a turn from the bind pose, which already swing with travel (`armSwing`): they are written
        // on the clip pose, not on the arms travel posed (issue 495).
        if (this.input?.enabled && this.performer)
          this.performer.applyArms(context.clean, this.weights)
      } },
      { id: 'library', run: (context) => {
        if (!this.input?.enabled)
          return
        const clean = this.frameClean ?? context.clean
        const own = this.library ? this.libraryOwn * this.libraryOwn * (3 - 2 * this.libraryOwn) : 0
        // While the travel library carries her, the standing library eases out from the pose travel set this frame.
        this.library?.run(clean === context.clean ? context : { ...context, clean }, { own, look: this.resolveAttentionPoint(), poke: this.input.intent.touch.poke, hipsHeld: this.libraryTravel?.legShare ?? 0, speech: this.libraryActsSpeech })
        // The performer clears the arms against the trunk she shows, from the next tick: the standing library's, read
        // against the clip pose its channels turn from, or travel's, which replaces the clip's trunk (issue 495).
        const travelling = (this.libraryTravel?.weight ?? 0) > 0
        this.libraryTrunk = this.performer && (own > 0 || travelling) ? this.libraryTrunkChannels : null
        if (this.libraryTrunk)
          this.performer!.readTrunk(travelling ? null : context.clean, this.libraryTrunk)
        // The performer's corrector cleared the arms before an act turned them, and against its own trunk, without a clip's
        // turn of the hips or spine, and with the library's only as it stood in the last frame. So the arms are cleared
        // once more here, as drawn, against the trunk she shows this frame: all of an arm an act turned (issue 498), else
        // Natural's share of it under a clip's trunk (issue 502) or a library's, which can turn a spine link 6 degrees in
        // the one frame it hands her back (issue 508). The library poses world targets, so both read from the bind pose.
        if (!this.performer)
          return
        const acts = this.library?.armWeights
        // The clip's share from ownership, since `weights` also hands the trunk to a library that owns her standing body.
        const trunkTurned = this.libraryTrunk !== null || this.stanceWeight > 0 || this.owned.lowerBody > 0 || this.owned.upperBody > 0
        this.drawnArms.left = (acts?.left ?? 0) > 0 ? 1 : trunkTurned ? 1 - this.weights.leftArm : 0
        this.drawnArms.right = (acts?.right ?? 0) > 0 ? 1 : trunkTurned ? 1 - this.weights.rightArm : 0
        if (this.drawnArms.left > 0 || this.drawnArms.right > 0)
          this.performer.clearDrawnArms(this.performer.readTrunk(null, this.drawnTrunk), this.drawnArms)
      } },
      // The legs seat on the planned feet from the hips as every writer before this left them, the library's last (issue 448).
      // On a rig without a groove bone the library moves the bone foot contact lowered; the seat restores that share.
      { id: 'foot-seat', run: (context) => {
        const moved = this.library?.hipsTranslation
        this.feet.seat(context, moved && moved.bone === (rig.hipsTranslation.groove ?? rig.hipsTranslation.center) ? moved.weight : 0)
      } },
      { id: 'eyes', run: (context) => {
        const clean = this.frameClean ?? context.clean
        if (!this.input?.enabled)
          return
        // While the library acts standing, the eyes lead its attention: they aim at Natural's target as the head now is.
        // While library travel carries her, the eyes turn as its attention does: they lead a glance and ease back with it.
        // They lead toward a new goal far round her from the update it arrives, before the walk takes her body (issue 465).
        // The look-at switch keeps the clip's eyes through travel too.
        const travelEyes = this.libraryTravel && !this.input.disableLookAt && (this.libraryTravel.weight >= 0.5 || this.libraryTravel.leading) ? this.libraryTravel.eyeAngles : null
        if (travelEyes)
          this.eyes.applyAngles(clean, travelEyes)
        else if (this.libraryTravel && this.libraryTravel.weight >= 0.5)
          this.eyes.apply(clean, { point: null, weight: 1 })
        else if (this.library && this.libraryOwn >= 0.5)
          this.eyes.apply(clean, { point: this.resolveAttentionPoint(), weight: 1 })
        else
          this.eyes.apply(clean, { point: this.input.disableLookAt ? null : this.resolveGazePoint(), weight: 1 - this.weights.head })
        // The last body pose stage: library travel's pivots as the pose stages leave them, before IK, grants and physics.
        if (this.libraryTravel && this.libraryTravel.weight > 0 && !this.libraryTravel.parting) {
          const posed = this.libraryTravel.measurePosed()
          this.posedPeak.skate = Math.max(this.posedPeak.skate, posed.skate)
          this.posedPeak.error = Math.max(this.posedPeak.error, posed.errorL, posed.errorR)
        }
      } },
    ]
    this.surfaceStage = { id: 'body-diagnostics', run: (context) => {
      // The frame's IK and physics have run: the IK flags go back as the animation set them, and while the library does
      // not hold her legs it keeps the stance they show for its next engagement.
      this.libraryTravel?.restoreIk()
      if (this.libraryTravel && !this.libraryTravel.holding)
        this.libraryTravel.keepStance()
      if (!this.input?.enabled)
        return
      // A rolling foot's contact point is its pivot (owner decision O6); without the gait a carried foot is flat, or on
      // its ball while the performer pitches it toe-down.
      const gaitFeet = this.gait && this.gait.weight > 0 ? this.gait.feet : null
      const pivot = (side: 'left' | 'right') => {
        const kind = gaitFeet ? gaitFeet[side].roll.pivot : this.feet.standingPivots[side]
        return kind === 'air' ? 'flat' : kind
      }
      const { skate, skateContact, ...feet } = this.feet.measure({ left: pivot('left'), right: pivot('right') }, context.dt)
      // While the library holds her legs, foot contact stands down with its targets, and the library's planted ankles
      // are what may slide or drift from where they landed.
      const library = this.libraryTravel && this.libraryTravel.weight > 0 && !this.libraryTravel.parting ? this.libraryTravel.measure() : null
      this.feetSnapshot = library
        ? { maxError: Math.max(library.errorL, library.errorR), errorL: library.errorL, errorR: library.errorR, contact: library.contact, pivots: library.pivots }
        : { ...feet, pivots: null }
      this.skate = library?.skate ?? skate
      this.skateContact = library?.skate ?? skateContact
      this.skateContactPeak = Math.max(this.skateContactPeak, this.skateContact)
      const performance = this.performer?.diagnostics
      this.armsSnapshot = this.arms.measure(this.owned, performance?.correctionDeg ?? { left: 0, right: 0 })
    } }
  }

  /** Body events (`blink`, `gaze-shift`) as the performer plans them, on the frame's tick. Returns the unsubscribe. */
  onEvent(listener: (event: MMDBodyEvent) => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  /**
   * Hands Natural's standing acting to the library: its rests, acts, touch reactions and attention, whenever she stands
   * free. Null takes it back, as when the library could not load.
   */
  attachLibrary(library: MMDLibraryBody | null): void {
    this.library = library
    if (!library) {
      this.libraryOwn = 0
      this.freeSeconds = 0
      this.libraryTrunk = null
    }
  }

  /**
   * Whether the library acts her speech: it holds at least half of her standing. While it holds any, the generated
   * performer hears no voice, so speech has one actor.
   */
  get libraryActsSpeech(): boolean {
    return this.library !== null && this.libraryOwn >= 0.5
  }

  /**
   * Natural's speech acting through the library, for the stage's speech timing; null without a library. The library
   * asks for no lead-in and plays no beat while the generated body acts her, for example while she walks.
   */
  get speechActing(): Pick<MMDLibraryBody, 'speechLead' | 'speak' | 'cancelSpeech'> | null {
    const library = this.library
    if (!library)
      return null
    return { speechLead: library.speechLead, speak: library.speak, cancelSpeech: library.cancelSpeech }
  }

  /** The library's share of standing acting, 0 to 1, as the stages apply it. */
  get libraryShare(): number {
    return this.libraryOwn * this.libraryOwn * (3 - 2 * this.libraryOwn)
  }

  /** Body lid closure [0, 1]; the face shows `max(Natural's closure, lidClose)`. */
  get lidClose(): number {
    return this.performer?.lidClose ?? 0
  }

  get capabilities(): BodyCapabilities | null {
    return this.performer?.capabilities ?? null
  }

  /** Turns one performance layer on or off for tuning; the stack eases it in or out. */
  setPerformanceLayer(layer: string, enabled: boolean): void {
    this.performer?.setLayerEnabled(layer, enabled)
  }

  /**
   * Rewinds the performer and its clock with a fresh Natural controller, so event timestamps and performer time share
   * one origin. The root, the gait and the planted feet stay where they are.
   */
  resetPerformance(): void {
    this.library?.reset()
    this.libraryOwn = 0
    this.freeSeconds = 0
    this.libraryTrunk = null
    this.performer?.reset()
    this.clock.reset()
    this.intent.reset()
  }

  /** World positions of bones with the arms in the standing rest pose; see `MMDArms.restPositions`. */
  restPositions(clean: MMDCleanPose, names: readonly string[]): Map<string, [number, number, number]> {
    const performer = this.performer
    return this.arms.restPositions(names, () => {
      if (!performer)
        return
      // The performer's rest pose is the rig's: it carries the body model's rest abduction (`BodyArmTraits.restAbduct`).
      performer.applyArms(clean, { pelvis: 0, hips: 0, torso: 0, head: 0, leftArm: 0, rightArm: 0, leftFingers: 0, rightFingers: 0 }, performer.restChannels())
    })
  }

  registerClip(name: string, clip: AnimationClip, options: MMDRegisterClipOptions = {}): void {
    this.clips.set(name, clip)
    const mask = buildMMDClipMask(clip, this.pose.rig)
    const groups = { ...mask.groups }
    for (const group of options.forceGroups ?? [])
      groups[group] = true
    this.masks.set(name, { ...mask, groups })
  }

  /**
   * How much of each bone group the playing clips own this frame, `min(1, sum(weight * mask))`. A playing clip that was
   * never registered with the body owns every group, so unknown motion still stops the gait.
   */
  ownership(): MMDBodyOwnership {
    return this.owned
  }

  /**
   * The clip on the manager's layer and its captured weight this frame, or null when no layer clip has weight.
   * The weight returns to 0 once the layer has eased out and been torn down.
   */
  performing(): { name: string, weight: number } | null {
    const name = this.input?.layerClip
    const weight = name ? this.clipWeights.get(name) ?? 0 : 0
    return name && weight > 0 ? { name, weight } : null
  }

  /** The only reader of raw clip weights in the body; every duck term is derived from the ownership it records. */
  private updateOwnership(weights: ReadonlyMap<string, number>): void {
    for (const group of OWNERSHIP_GROUPS) {
      this.owned[group] = 0
      this.oneShotOwned[group] = 0
    }
    this.stanceWeight = 0
    this.clipWeights.clear()
    const stanceClips = this.input?.stanceClips
    for (const [name, weight] of weights) {
      if (!(weight > 0))
        continue
      this.clipWeights.set(name, weight)
      const stance = stanceClips?.has(name) ?? false
      if (stance)
        this.stanceWeight += weight
      const mask = this.masks.get(name)
      for (const group of OWNERSHIP_GROUPS) {
        if (!mask || mask.groups[group]) {
          this.owned[group] += weight
          if (!stance)
            this.oneShotOwned[group] += weight
        }
      }
    }
    for (const group of OWNERSHIP_GROUPS) {
      this.owned[group] = Math.min(1, this.owned[group])
      this.oneShotOwned[group] = Math.min(1, this.oneShotOwned[group])
    }
    this.stanceWeight = Math.min(1, this.stanceWeight)
    // Each written group blends toward the clip once, in the performer. Stance clips duck the whole body but leave the
    // head half its gaze; a gesture that owns only an arm or the fingers keeps breath, sway and planted feet.
    const { owned, oneShotOwned: oneShot, stanceWeight: stance } = this
    this.weights.pelvis = Math.max(stance, owned.root, owned.lowerBody)
    this.weights.hips = Math.max(stance, owned.lowerBody)
    this.weights.torso = Math.max(stance, owned.upperBody)
    this.weights.head = Math.min(1, oneShot.head + stance * (1 - STANCE_HEAD_ATTENTION))
    this.weights.leftArm = owned.leftArm
    this.weights.rightArm = owned.rightArm
    this.weights.leftFingers = owned.leftFingers
    this.weights.rightFingers = owned.rightFingers
    this.facingWeight = Math.max(stance, owned.root)
    // Planner duck: one-shots only. Stance clips reduce contact through their foot-IK tracks.
    this.contactDuck = 1 - Math.max(oneShot.root, oneShot.leftLegIk, oneShot.rightLegIk, oneShot.lowerBody)
  }

  /**
   * The single entry point for walk goals: the director's locomotion intent as it comes, where a null `goalX` is no goal.
   * A goal set while a clip owns the travel is dropped, not deferred.
   */
  setLocomotionGoal(goal: MMDLocomotionGoal | null): void {
    this.goal = goal?.goalX === null ? null : goal
  }

  /**
   * The body's half of the director's world this frame, so every host reads the same answers: where she rests, the gait
   * mode, and whether a clip owns her travel. The host supplies the rest, the root's position included.
   */
  get directorWorld(): Pick<BodyDirectorInput, 'restX' | 'locomotionMode' | 'clipOwnsRoot'> {
    if (this.libraryTravel)
      return { restX: this.rootX, locomotionMode: this.libraryTravel.mode, clipOwnsRoot: this.clipOwnsTravel }
    return { restX: this.gait?.restX ?? null, locomotionMode: this.gait?.mode ?? 'idle', clipOwnsRoot: this.clipOwnsTravel }
  }

  /**
   * A clip that keys the root or a leg IK bone owns the body's travel: the gait stops and the director issues no goal.
   * Clips that animate only arms, fingers or the head, such as an idle-slot VMD, leave walking on.
   */
  private get clipOwnsTravel(): boolean {
    return this.owned.root > 0 || this.owned.leftLegIk > 0 || this.owned.rightLegIk > 0
  }

  /**
   * The host has put the root at `x` on the ground line (a drag or a teleport). The gait returns to idle there and the
   * goal is cleared, so the next gait frame never undoes the move. Standing, she keeps her feet as they stand beside the
   * root; taken from a library walk, she steps to her stance there; taken from the generated gait, both feet re-plant at
   * bind. Physics is the host's call.
   */
  rebase(x: number, yaw = this.rootYaw): void {
    if (this.takeFromWalk(x, yaw))
      return
    this.pickedUpWalking ||= !this.libraryTravel && (this.gait?.weight ?? 0) > 0
    this.placeRoot(x, 0, yaw, !this.pickedUpWalking)
  }

  /**
   * A placement while library travel still poses her, or while her feet still step to a stance after one. The walk and
   * its goal end at once and the root lands where the host put it. Her loaded foot stays beside her, the swinging one
   * steps to its standing place and the loaded one after it (`MMDFootContact.recover`), and the pose the walk had her in
   * leaves over those same seconds (`MMDLibraryTravel.letGo`). Returns false when neither applies.
   */
  private takeFromWalk(x: number, yaw: number): boolean {
    const travel = this.libraryTravel
    if (!travel || (travel.weight <= 0 && !this.feet.recovering))
      return false
    const root = { x, z: 0, yaw }
    const walked = travel.holding
    const seconds = walked ? this.feet.recover(root, travel.loadedFeet, this.clock.time) : undefined
    if (!walked)
      this.feet.carry(root)
    this.setRoot(x, 0, yaw)
    travel.letGo(x, yaw, 0, walked, seconds)
    this.libraryHeld = false
    return true
  }

  /** Puts her root at `x`, depth `z` and `yaw`, with her feet as they stand beside it (`keepFeet`) or re-planted at bind. */
  private placeRoot(x: number, z: number, yaw: number, keepFeet = false): void {
    this.setRoot(x, z, yaw)
    // Her first placement comes before any frame has planted her feet, so there is no stance to carry.
    if (keepFeet && this.feet.hasStance)
      this.feet.carry({ x, z, yaw })
    else
      this.feet.rebase({ x, z, yaw })
    this.libraryTravel?.place(x, yaw, z)
  }

  /** Drops the goal and stands the root at `x`, depth `z` and `yaw`, with the generated gait idle there. */
  private setRoot(x: number, z: number, yaw: number): void {
    this.goal = null
    this.rootX = x
    this.rootZ = z
    this.rootYaw = yaw
    this.locomotion?.rebase(x, z, yaw, this.clock.time)
    this.gait = this.locomotion?.frame ?? null
    if (this.gait)
      this.rootPosition.copy(this.gait.root.position)
  }

  /**
   * The ownership the torso stage writes under. While library travel holds her legs it owns the pelvis offset and the
   * hips outright, from the first frame of its engagement: both carry the legs, and with the leg IK off nothing
   * re-plants a foot that Natural's sway or hip turn moved. The stance it eases from already holds the pelvis and hips
   * Natural last wrote, so a share of Natural's on top would move them twice. Letting go, it hands them back with its
   * weight, as the foot contact eases the legs back, so the hips do not jump under the planted feet. The spine and head
   * cross-fade with the library's weight: its walk and attention turn them, so Natural's gaze does not turn them a
   * second time.
   */
  private torsoWeights(): MMDBodyWeights {
    const travel = this.libraryTravel
    if (!travel || travel.weight <= 0)
      return this.weights
    Object.assign(this.heldWeights, this.weights)
    this.heldWeights.torso = Math.max(this.weights.torso, travel.trunkShare)
    this.heldWeights.pelvis = Math.max(this.weights.pelvis, travel.legShare)
    this.heldWeights.hips = Math.max(this.weights.hips, travel.legShare)
    return this.heldWeights
  }

  /** Whether the library performer carries her travel, so the director counts her arrival by its tolerance. */
  get walksWithLibrary(): boolean {
    return this.libraryTravel !== null
  }

  /** The latest gait frame with every gait event of this display frame. */
  get locomotionFrame(): LocomotionFrame | null {
    return this.gait
  }

  /**
   * The gait carries her: it turns, starts, walks, or sidesteps, but is neither idle nor stopping. The gaze arbiter
   * reads it as travel (`MMDNaturalInput` `traveling`), and `resolveGaze` aims along the walk while no glance holds.
   */
  get traveling(): boolean {
    const mode = this.libraryTravel ? this.libraryTravel.mode : this.gait?.mode ?? 'idle'
    return mode !== 'idle' && mode !== 'stopping'
  }

  /**
   * Library travel guards her attention: its performer returns her gaze to the way before a start, stop, turn or the
   * goal, so Natural's arbiter lets ordinary glances hold briefly while she walks (`MMDNaturalInput` `travelGuarded`).
   * The generated gait does not, and keeps the gaze on the travel line below travel's rank.
   */
  get travelGuarded(): boolean {
    return this.libraryTravel !== null
  }

  /** Runs this display frame's ticks: the gait first, then the performer with that tick's gait frame. */
  private advance({ dt, clean }: MMDFrameContext): void {
    const input = this.input
    if (!input)
      return
    if (!input.dragging)
      this.pickedUpWalking = false
    this.gaitEnabled = input.rootMotion && this.root !== undefined && !this.clipOwnsTravel && !input.fullLayerPlaying
    if (!this.gaitEnabled)
      this.goal = null
    const due = this.clock.advance(dt)
    const first = this.clock.ticks - due
    const lift = this.arms.lift(input.armRestHangDeg ?? null)
    this.resolveGaze(input)
    walkStyleFrom({ mood: input.intent.mood, energy: input.energy ?? 0.5, baseline: input.walkBaseline, urgency: this.goal?.urgency }, this.walkStyle)
    this.intent.capture({
      intent: input.intent,
      frame: input.frame,
      dt,
      gaze: this.gazeGoal,
      viewerYaw: this.viewerYaw,
      energy: input.energy ?? 0.5,
      stance: input.stance ?? 'stand',
      rest: input.rest ?? 'none',
      dragging: input.dragging,
      owned: this.owned,
      armLift: lift,
      eyeLimits: { yaw: this.performer?.traits.eyeYawLimit ?? 0, pitch: this.performer?.traits.eyePitchLimit ?? 0 },
    })
    this.performer?.beginFrame()
    this.gaitEvents.length = 0
    const plantedFeet = this.feet.anchors()
    const library = this.libraryTravel
    if (library) {
      // A clip that owns her root or legs takes them from the library at once, even mid-turn.
      if (this.gaitEnabled) {
        // From rest, the hip yaw her stance turned to becomes the root's heading, so the library starts from the heading
        // she shows: the hip yaw turns the legs too, and with the leg IK off a planted foot would swing with it.
        const shown = this.facing * (1 - this.facingWeight)
        const handsOver = this.goal?.goalX != null && library.weight === 0 && shown !== 0
        if (handsOver) {
          library.turnInPlace(shown)
          this.intent.handOverTurn(this.facing)
          this.facing = 0
        }
        library.step(dt, this.goal, this.travelLook(), !input.disableLookAt)
        // The root turns below, after this frame's gaze was resolved: the goal keeps its direction in the world, and so
        // does the viewer's, which is not resolved again while she looks at the cursor or the chat.
        if (handsOver) {
          this.gazeGoal.yaw -= shown
          this.viewerYaw -= shown
        }
      }
      else {
        library.yield()
      }
      this.gait = null
    }
    // Travel's arm swing as its track posed the arms in the last frame; the performer swings and clears them (issue 495).
    const track = library && library.weight > 0 && this.performer ? library.trackPose : null
    if (track) {
      const { swingFrom: from, swingTo: to } = this
      to.channels.set(this.performer!.readTravelSwing(clean, track))
      to.weight = library!.armShare
      if (!this.swingWarm) {
        from.channels.set(to.channels)
        from.weight = to.weight
      }
      this.swingWarm = true
    }
    else {
      this.swingWarm = false
    }
    const armSwing = track ? this.travelSwing : null
    // Travel posed the previous frame's swing at this frame's start and this frame's swing at its end.
    const frameStart = (this.clock.ticks + this.clock.fraction) * BODY_TICK - dt
    for (let k = 0; k < due; k++) {
      let gait: BodyPerformanceInput['gait'] = null
      if (this.locomotion && !library) {
        const frame = this.locomotion.tick({
          now: (first + k + 1) * BODY_TICK,
          goalX: this.goal?.goalX ?? null,
          urgency: this.goal?.urgency ?? WALK_URGENCY,
          step: this.goal?.step,
          arriveFacing: this.goal?.arriveFacing ?? 0,
          enabled: this.gaitEnabled,
          idleSupport: this.support,
          plantedFeet,
          style: input.walkStyle ?? this.walkStyle,
          startle: this.startle,
        })
        this.gaitEvents.push(...frame.events)
        this.measureRootVelocity(frame)
        writeGaitChannels(frame, this.performer?.traits.legLength ?? 1, this.gaitChannels)
        this.gaitInput.weight = frame.weight
        this.gaitInput.support = frame.support
        this.gaitInput.mode = frame.mode
        this.gaitInput.walkForm = frame.walkForm
        // The foot stage reaches these same targets while the gait weight is above 0 (`feet.apply`, `meshAnkleTarget`).
        this.gaitInput.ankles = this.performer?.traits.legs ? this.gaitAnkles : null
        for (const side of ['left', 'right'] as const) {
          const { position } = meshAnkleTarget(frame.feet[side].target, frame.feet[side].roll, { x: frame.root.position.x, z: this.rootZ, yaw: frame.root.yaw })
          Object.assign(this.gaitAnkles[side], position)
        }
        gait = this.gaitInput
        this.gait = frame
      }
      // While the gait moves it owns facing through the root, so the hip yaw hands over and no turn is planned.
      const moving = library ? library.weight > 0 || this.feet.recovering : this.gait !== null && this.gait.mode !== 'idle'
      if (moving)
        this.facing *= Math.exp(-BODY_TICK / FACING_HANDOFF)
      if (!this.performer)
        continue
      if (armSwing)
        this.blendSwing(Math.min(1, Math.max(0, ((first + k + 1) * BODY_TICK - frameStart) / dt)))
      this.performer.step(this.intent.tick({ alpha: (k + 1) / due, facingYaw: this.facing, allowTurn: !moving, feetCarried: moving, rootVelocity: this.rootVelocity, gait, trunk: this.libraryTrunk, armSwing, voiceHeld: this.library !== null && this.libraryOwn > 0 }))
      const frame = this.performer.frame
      if (!frame)
        continue
      this.support = frame.support
      this.startle.seq = frame.startle.seq
      this.startle.strength = frame.startle.strength
      if (!moving)
        this.facing = frame.facingYaw + this.intent.frameYaw
      this.turning = frame.turning
      if (frame.turnStarted)
        this.turns++
    }
    if (armSwing) {
      this.swingFrom.channels.set(this.swingTo.channels)
      this.swingFrom.weight = this.swingTo.weight
    }
    this.performer?.sample(this.clock.fraction)
    this.observeLids(input)
    if (library) {
      this.followLibrary(library)
      return
    }
    if (this.gait)
      this.gait = { ...this.gait, events: [...this.gaitEvents] }
    const gait = this.gait
    if (!gait || (gait.root.position.x === this.rootX && gait.root.yaw === this.rootYaw))
      return
    this.rootX = gait.root.position.x
    this.rootYaw = gait.root.yaw
    this.root?.setPose(this.rootX, this.rootYaw, this.rootZ)
  }

  private blendSwing(alpha: number): void {
    const { swingFrom: from, swingTo: to, travelSwing: out } = this
    out.weight = from.weight + (to.weight - from.weight) * alpha
    for (let c = 0; c < out.channels.length; c++)
      out.channels[c] = from.channels[c] + (to.channels[c] - from.channels[c]) * alpha
  }

  /**
   * Moves the root with the library's travel. When the library lets go, Natural's feet and the generated gait re-plant
   * where she stopped, so the stance takes over there and nothing walks her back.
   */
  private followLibrary(library: MMDLibraryTravel): void {
    const held = library.holding
    if (this.libraryHeld && !held) {
      this.locomotion?.rebase(this.rootX, this.rootZ, this.rootYaw, this.clock.time)
      this.feet.faceRoot()
      // Fading out, she stands where the library put her feet; a clip that took her body at once starts from the stance.
      if (library.weight > 0)
        this.feet.plantInPlace({ x: this.rootX, z: this.rootZ, yaw: this.rootYaw }, library.heldPivots())
      else
        this.feet.rebase({ x: this.rootX, z: this.rootZ, yaw: this.rootYaw })
    }
    this.libraryHeld = held
    const { x, z, yaw } = library.root
    if (x === this.rootX && z === this.rootZ && yaw === this.rootYaw)
      return
    this.rootX = x
    this.rootZ = z
    this.rootYaw = yaw
    this.root?.setPose(x, yaw, z)
  }

  /**
   * Hands her travel to the library performer, as the desktop stage does, or back to the generated gait with null. The
   * library starts where she stands. A rig the library cannot walk keeps the generated gait. Returns whether the
   * library now carries her travel.
   */
  setLibraryTravel(library: MotionLibrary | null): boolean {
    this.libraryTravel?.release()
    this.libraryTravel = null
    // A library that held her legs leaves her facing on the root, as `followLibrary` does when it lets go.
    if (this.libraryHeld)
      this.feet.faceRoot()
    this.libraryHeld = false
    const rig = library ? buildLibraryRig(readMMDLibraryRest(this.pose)) : null
    if (library && rig?.travel.available)
      this.libraryTravel = new MMDLibraryTravel(this.pose, rig, library, { x: this.rootX, z: this.rootZ, yaw: this.rootYaw })
    else
      // The generated gait walks along the stage at the depth she stands.
      this.placeRoot(this.rootX, this.rootZ, this.rootYaw)
    return this.libraryTravel !== null
  }

  /**
   * Raises one `blink` at the onset of each lid closure the face shows, `max(1 - Natural's blinkFactor, lidClose)` as
   * `MMDNaturalAdapter.applySurface` applies it, naming the source that closes the lids.
   */
  private observeLids(input: MMDBodyInput): void {
    const natural = 1 - input.frame.blink.blinkFactor
    const body = this.lidClose
    const closure = Math.max(natural, body)
    if (!this.lidsClosing && closure > LID_ONSET) {
      this.lidsClosing = true
      const event: MMDBodyEvent = { kind: 'blink', source: body >= natural ? 'body' : 'natural' }
      this.listeners.forEach(listener => listener(event))
    }
    else if (this.lidsClosing && closure < LID_REOPEN) {
      this.lidsClosing = false
    }
  }

  /** Root velocity in stance axes, model units per second; it swings the arms and never moves the root. */
  private measureRootVelocity(frame: LocomotionFrame): void {
    const { position, yaw } = frame.root
    const dx = (position.x - this.rootPosition.x) / BODY_TICK
    const dz = (position.z - this.rootPosition.z) / BODY_TICK
    this.rootVelocity.x = Math.cos(yaw) * dx - Math.sin(yaw) * dz
    this.rootVelocity.y = (position.y - this.rootPosition.y) / BODY_TICK
    this.rootVelocity.z = Math.sin(yaw) * dx + Math.cos(yaw) * dz
    this.rootPosition.copy(position)
  }

  /**
   * The gaze goal in the stance frame (mesh-local, so facing is the hip yaw on the center bone), architecture 3e, first
   * match wins: the travel direction while walking unless a glance that outranks travel holds (Natural's `gaze.held`);
   * the cursor while Natural fixates it; the chat while Natural looks at it; otherwise the camera direction deflected by
   * Natural's free fixation, which is where a held glance shows. Without points (gaze mode `none`) the free fixation is
   * taken around the facing. No forced attention point exists yet, so 3e's forced row is absent.
   */
  private resolveGaze(input: MMDBodyInput): void {
    const { pose } = this
    const head = pose.bone(pose.rig.bones.head)
    if (head)
      this.gazeOrigin.copy(pose.mmd.mesh.worldToLocal(head.getWorldPosition(this.gazeOrigin)))
    const far = 100 * (this.performer?.traits.legLength ?? 10)
    const points = input.disableLookAt ? null : input.points
    const on = input.intent.gaze.on
    this.gazeTarget = (on === 'cursor' ? points?.cursor : on === 'chat' ? points?.chat : null) ?? null
    if (this.gait && (this.traveling || this.gait.lookAhead !== this.gait.root.yaw) && !input.intent.gaze.held) {
      // Architecture 5.5: the eyes and head lead a turn toward the facing still to come; on a straight walk they run
      // along the travel line. That direction is the stance forward turned about up by the remaining yaw.
      const ahead = this.scratch.copy(this.pose.forward).applyAxisAngle(this.pose.up, this.gait.lookAhead - this.gait.root.yaw)
      this.gazeGoal.yaw = Math.atan2(ahead.dot(this.pose.right), ahead.dot(this.pose.forward))
      this.gazeGoal.pitch = TRAVEL_PITCH
      this.gazeGoal.kind = 'travel'
      this.gazeDistance = far
      return
    }
    if (this.gazeTarget) {
      this.gazeDistance = this.aim(this.gazeTarget)
      this.gazeGoal.kind = 'sustained'
      return
    }
    if (points) {
      this.aim(points.camera)
    }
    else {
      this.gazeGoal.yaw = this.facing
      this.gazeGoal.pitch = 0
    }
    this.viewerYaw = this.gazeGoal.yaw
    const { fixation } = input.frame
    this.gazeGoal.yaw += FIXATION_SPAN * fixation.x
    this.gazeGoal.pitch -= FIXATION_SPAN * fixation.y
    this.gazeGoal.kind = 'free'
    this.gazeDistance = far
  }

  /**
   * Whether she stands free for the library: Natural drives her standing on her own feet, no clip, stance clip, drag,
   * walk, sit, rest or doze holds her, and Natural plays nothing of its own through the body (a pet, an idle act, a
   * gesture, a cue or a groove), which the generated body still performs. Speech does not hold her: the library acts it.
   */
  private standsFree(): boolean {
    const input = this.input
    if (!input?.enabled || !this.library || input.dragging || this.traveling)
      return false
    if (this.gait && this.gait.mode !== 'idle')
      return false
    if ((input.stance ?? 'stand') !== 'stand' || (input.rest ?? 'none') !== 'none')
      return false
    if (input.fullLayerPlaying && !input.libraryActPlaying)
      return false
    if (this.stanceWeight > 0 || OWNERSHIP_GROUPS.some(group => this.oneShotOwned[group] > 0))
      return false
    const intent = input.intent
    // Speech keeps her free: the library acts it with its own beats.
    if (intent.touch.pet.active || intent.idle.groovePhase !== null)
      return false
    // Natural keeps the latest idle behaviour after it ends; only one that still plays needs the generated body.
    const idle = intent.idle.behaviour
    if (idle && intent.time < (idle.releasedAt !== null && idle.releasedAt < idle.end ? idle.releasedAt + idle.releaseSeconds : idle.end))
      return false
    if (intent.gesture && intent.time < intent.gesture.at + intent.gesture.lifetime)
      return false
    return !intent.cue || intent.time >= intent.cue.end
  }

  /**
   * Eases standing acting toward the library while she stands free and back to the generated body otherwise. Once the
   * library owns it fully, the generated body yields the hips, trunk and head as it yields to a clip, so each bone has
   * one writer. The resting arms, the fingers and the planted feet stay with the generated body, whose arm guard clears
   * the model's clothes; the library turns an arm only while one of its acts plays there.
   */
  private updateLibraryOwnership(dt: number): void {
    const step = dt / LIBRARY_HANDOFF_SECONDS
    this.freeSeconds = this.standsFree() ? this.freeSeconds + dt : 0
    // Anything that needs the generated body takes her back at once; standing free hands her over only once it lasts.
    if (this.freeSeconds === 0)
      this.libraryOwn = Math.max(0, this.libraryOwn - step)
    else if (this.freeSeconds >= LIBRARY_SETTLE_SECONDS)
      this.libraryOwn = Math.min(1, this.libraryOwn + step)
    if (this.libraryOwn < 1)
      return
    this.weights.hips = 1
    this.weights.torso = 1
    this.weights.head = 1
  }

  /**
   * What she attends to while library travel carries her: the cursor or the chat while Natural fixates it, or the point
   * of any glance Natural's arbiter holds (a cursor notice, a poke's look), each capped to a brief hold while she walks;
   * null looks along her way, as between glances. The travel performer then glances with the eyes first and returns
   * before a step that needs her attention.
   */
  private travelLook(): Vector3 | null {
    if (!this.input || this.input.disableLookAt)
      return null
    return this.gazeTarget ?? (this.input.intent.gaze.claim !== null ? this.resolveAttentionPoint() : null)
  }

  /** Natural's attention as a world point: the cursor, the chat, or the camera turned by her free fixation. */
  private resolveAttentionPoint(): Vector3 | null {
    if (!this.input || this.input.disableLookAt)
      return null
    const { yaw, pitch } = this.gazeGoal
    const { right, up, forward } = this.pose
    this.attentionPoint.copy(this.gazeOrigin)
      .addScaledVector(right, Math.sin(yaw) * Math.cos(pitch) * this.gazeDistance)
      .addScaledVector(up, -Math.sin(pitch) * this.gazeDistance)
      .addScaledVector(forward, Math.cos(yaw) * Math.cos(pitch) * this.gazeDistance)
    return this.pose.mmd.mesh.localToWorld(this.attentionPoint)
  }

  /** Sets the goal direction toward a world point from the gaze origin; returns the distance in model units. */
  private aim(point: Vector3): number {
    const { pose } = this
    const d = pose.mmd.mesh.worldToLocal(this.scratch.copy(point)).sub(this.gazeOrigin)
    const right = d.dot(pose.right)
    const forward = d.dot(pose.forward)
    this.gazeGoal.yaw = Math.atan2(right, forward)
    this.gazeGoal.pitch = Math.atan2(-d.dot(pose.up), Math.hypot(right, forward))
    return d.length()
  }

  /** The far end of the displayed gaze line in world space; without a performer, the sustained target itself. */
  private resolveGazePoint(): Vector3 | null {
    if (!this.performer)
      return this.gazeTarget
    const { pitch } = this.performer.gazeLine
    const yaw = this.performer.gazeLine.yaw + this.intent.frameYaw
    const { right, up, forward } = this.pose
    this.gazePoint.copy(this.gazeOrigin)
      .addScaledVector(right, Math.sin(yaw) * Math.cos(pitch) * this.gazeDistance)
      .addScaledVector(up, -Math.sin(pitch) * this.gazeDistance)
      .addScaledVector(forward, Math.cos(yaw) * Math.cos(pitch) * this.gazeDistance)
    return this.pose.mmd.mesh.localToWorld(this.gazePoint)
  }

  private applyFacing(clean: MMDCleanPose): void {
    const name = this.pose.rig.hipsTranslation.center
    const center = this.pose.bone(name)
    const index = name ? this.pose.indices.get(name) : undefined
    if (center && index !== undefined) {
      center.quaternion.copy(clean.quaternions[index])
      this.pose.premultiply(center, new Quaternion().setFromAxisAngle(this.pose.up, this.facing * (1 - this.facingWeight)))
    }
  }

  /** Starts a new peak window for `skateContactPeak` and `posed`; the scene calls it after each diagnostics snapshot it publishes. */
  resetSkateContactPeak(): void {
    this.skateContactPeak = 0
    this.posedPeak.skate = 0
    this.posedPeak.error = 0
  }

  get diagnostics() {
    const performer = this.performer
    return {
      feet: this.feetSnapshot,
      lookAt: {
        target: this.gazeTarget,
        yaw: this.headYaw,
        pitch: performer ? performer.channel(16) + performer.channel(19) : 0,
        turning: this.turning,
        turns: this.turns,
      },
      arms: this.armsSnapshot,
      library: this.library
        ? (({ own: _own, ...acting }) => ({ share: this.libraryShare, ...acting }))(this.library.diagnostics)
        : null,
      performance: performer
        ? { ...performer.diagnostics, gaze: { ...performer.diagnostics.gaze, kind: this.gazeGoal.kind } }
        : null,
      locomotion: this.libraryTravel
        ? {
            source: 'library' as const,
            mode: this.libraryTravel.mode,
            position: { x: this.rootX, z: this.rootZ },
            yaw: this.rootYaw,
            goalX: this.goal?.goalX ?? null,
            reason: this.goal?.reason ?? null,
            urgency: this.goal?.urgency ?? null,
            speed: this.libraryTravel.speed,
            phase: 0,
            weight: this.libraryTravel.weight,
            skate: this.skate,
            leashClamps: 0,
            enabled: this.gaitEnabled,
            skateContact: this.skateContact,
            skateContactPeak: this.skateContactPeak,
            attention: this.libraryTravel.attention,
            arrivalTolerance: null,
            goalEnd: null,
            posed: { skatePeak: this.posedPeak.skate, errorPeak: this.posedPeak.error },
          }
        : this.gait && this.locomotion
          ? {
              source: 'generated' as const,
              mode: this.gait.mode,
              position: { x: this.gait.root.position.x, z: this.gait.root.position.z },
              yaw: this.gait.root.yaw,
              goalX: this.goal?.goalX ?? null,
              reason: this.goal?.reason ?? null,
              urgency: this.goal?.urgency ?? null,
              speed: this.gait.speed,
              phase: this.gait.phase,
              weight: this.gait.weight,
              skate: this.skate,
              leashClamps: this.locomotion.leashClamps,
              enabled: this.gaitEnabled,
              skateContact: this.skateContact,
              skateContactPeak: this.skateContactPeak,
              attention: null,
              arrivalTolerance: null,
              goalEnd: null,
              posed: null,
            }
          : null,
    }
  }
}

/**
 * The shared library calibration of the rig's legs, which every humanoid import gets: missing or collapsed legs, legs
 * of different lengths, or feet off the model's floor withhold walking. A rig whose leg IK the generated gait cannot
 * bind cannot walk either. A rig without hips keeps the generated gait's own answer.
 */
function calibrateTravel(pose: MMDBodyPose, legIk: boolean): TravelStatus {
  let library: TravelStatus = { available: true }
  try {
    library = travelStatus(buildLibraryRig(readMMDLibraryRest(pose)).travel)
  }
  catch {
    // No hips: nothing for the library to calibrate.
  }
  if (!library.available)
    return library
  return legIk ? library : { available: false, reason: 'leg-ik-missing' }
}
