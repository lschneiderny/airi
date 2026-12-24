import type { ContactMeter, FootPoints, LibraryLegs, LibraryRig, PlantedContacts, StageTravel, StageTravelFrame } from '@proj-airi/motion-driver-humanoid/library'
import type { LocomotionFrame } from '@proj-airi/motion-driver-humanoid/locomotion'
import type { MotionLibrary, Vec3 } from '@proj-airi/motion-library'
import type { Bone } from 'three'

import type { MMDCleanPose } from '../frame-pipeline'
import type { MMDHeldPivot } from './feet'
import type { MMDLocomotionGoal } from './locomotion'
import type { MMDBodyPose } from './pose'

import { minJerk } from '@proj-airi/motion-driver-humanoid/dynamics'
import { createContactMeter, createStageTravel, facingTurnPending, heldPivots, placeLeg } from '@proj-airi/motion-driver-humanoid/library'
import { BONE_GROUP, LIBRARY_BONES } from '@proj-airi/motion-library'
import { Quaternion, Vector3 } from 'three'

const toVec = (v: Vector3): Vec3 => [v.x, v.y, v.z]
const turnScratch = new Quaternion()
const parentScratch = new Quaternion()

/** Turns `node` in the world so its world direction `from` points along `to` (both unit), and updates its subtree. */
function turnTo(node: Bone, from: Vector3, to: Vector3): void {
  node.parent?.getWorldQuaternion(parentScratch) ?? parentScratch.identity()
  turnScratch.setFromUnitVectors(from, to)
  // world = P * L; turning the world by q gives P * (P^-1 q P) L.
  node.quaternion.premultiply(parentScratch.clone().invert().multiply(turnScratch).multiply(parentScratch))
  node.updateWorldMatrix(false, true)
}

/** Matched travel stops within a fraction of a step of its goal; the director counts this many leg lengths as there. */
export const LIBRARY_ARRIVAL_LEGS = 0.25

/** The share of a pickup's recovery (`MMDFootContact.recover`) that passes before the walk's hips and legs start to ease out. */
const LEAVING_HOLD = 0.4
/** How high both ends of a foot stand off the ground, in leg lengths, for the foot to count as in the air. */
const LIFTED = 0.004

/** A base pose the library no longer drives, easing out on her bones: a pickup's, or that of a takeover called off. */
interface LeavingPose {
  /** The local pose `apply` last wrote, by bone index. */
  readonly pose: { readonly positions: readonly Vector3[], readonly quaternions: readonly Quaternion[] }
  /** What the library held of her when it let go: the whole base pose, her pelvis and hips, her trunk, and her arm swing. */
  readonly weight: number
  readonly legs: number
  readonly trunk: number
  readonly arms: number
  /** Whether a pickup ended a walk that still held her legs, so her feet step in while the pose leaves. */
  readonly walked: boolean
  readonly seconds: number
  elapsed: number
  /** How much of `weight`, `legs` and `arms` is left, 1 to 0. */
  share: number
}

/** What a `LeavingPose` still held when a fresh walk cut it short; that walk's takeover starts from it. */
interface CutPose {
  readonly trunk: number
  readonly arms: number
  /** Local turns by bone index: her trunk, arms and head as shown, and the track her arms swing by. */
  readonly turns: ReadonlyMap<number, Quaternion>
  readonly track: ReadonlyMap<number, Quaternion>
}

/** Seconds the library takes to take her legs from Natural's stance, and to hand them back once she rests. */
const ENGAGE_SECONDS = 0.2
const RELEASE_SECONDS = 0.4

/**
 * Library travel under MMD Natural on the desktop stage. While she walks, the shared library performer carries her root
 * and supplies the base pose: the legs and the hips as the rig solver planted them, and the trunk, arms and head as the
 * track moves them. Natural's torso, head, arm and eye stages then write their deltas on that base instead of on the
 * clip pose, so her gaze, gestures and breath ride on the walk. The leg and toe IK chains are off while it holds the legs,
 * because the solver has already put the feet on their anchors. At rest it fades out and Natural's stance takes the legs
 * back where she stopped.
 */
export class MMDLibraryTravel {
  private readonly travel: StageTravel
  private readonly flip: boolean
  private readonly nodes: { bone: (typeof LIBRARY_BONES)[number], node: Bone, index: number, carriesLegs: boolean }[] = []
  /**
   * The hips, legs and center as she last stood while the library held nothing, after the stance's leg IK: an engagement
   * blends from this pose rather than from the clip's own legs, which the stance's IK would have moved.
   */
  private readonly stance: { quaternions: Map<Bone, Quaternion>, center: Vector3, groove: Vector3, kept: boolean } = { quaternions: new Map(), center: new Vector3(), groove: new Vector3(), kept: false }
  /** Each foot's heel and ball on the ground where she last stood, in model units and library axes, for `plant`. */
  private readonly stanceFeet: Partial<Record<'left' | 'right', FootPoints>> = {}
  /** Whether each foot stood on its ball, its heel raised, where she last stood: a takeover holds that ball. */
  private readonly stanceOnBall = { left: false, right: false }
  /** Where the center stood in the world before `turnInPlace` turned the root under it; null once the stance has it. */
  private turnOrigin: Vector3 | null = null
  private readonly origin = new Vector3()
  /** Whether this engagement blends her legs from `stance`; cleared once the library holds them fully. */
  private fromStance = false
  private readonly translator: { node: Bone, index: number } | null
  /** The bones `apply` writes that no other written bone holds: one descendant pass from each brings the rest up to date. */
  private readonly writtenRoots: Bone[]
  /**
   * The hips translation bone below the translator, which Natural's pelvis offset moves on a rig that has both; the
   * library writes nothing to it, so an engagement only eases it from the stance back to the clip.
   */
  private readonly groove: { node: Bone, index: number } | null
  /** The rig's hips bone, which `placeHips` stands where the library puts it. */
  private readonly hips: Bone | null
  private readonly restHips: Vector3
  private readonly ikChains: number[]
  /** The IK flags the animation set this frame, while the library overrides them; null otherwise. */
  private ikFlags: boolean[] | null = null
  private frame: StageTravelFrame | null = null
  private facingPending = false
  private facing: number | null = null
  private engaged = 0
  /** Whether she walks, turns or waits to turn this frame; false while the library fades out and hands the legs back. */
  private holds = false
  /** Seconds she has rested without a goal, for the turn to face she makes after the performer's settle. */
  private restSeconds = 0
  private base: { positions: Vector3[], quaternions: Quaternion[] } | null = null
  /** Each written bone's local turn as the track poses it, before the engagement blends it; null before the first `apply`. */
  private track: Quaternion[] | null = null
  private cleanView: MMDCleanPose | null = null
  private readonly meshQuat = new Quaternion()
  private readonly parentQuat = new Quaternion()
  private readonly value = new Quaternion()
  private readonly offset = new Vector3()
  /**
   * Each planted foot's landing, as the renderers measure it alike: `final` for `measure`, on the final bones, and
   * `posed` for `measurePosed`, after the pose stages.
   */
  private readonly meters = { final: createContactMeter(), posed: createContactMeter() }
  private readonly point = new Vector3()
  private readonly ballAt = new Vector3()
  private readonly jointAt = new Vector3()
  private readonly depth = new Vector3()
  private leaving: LeavingPose | null = null
  /** Set from the frame a fresh walk cuts `leaving` short until that walk's takeover ends. */
  private cut: CutPose | null = null
  /** Whether each foot was in the air where she last stood, and where its heel and ball then were, for a walk that takes her mid-step. */
  private readonly stanceLifted = { left: false, right: false }
  private readonly stanceAt: Partial<Record<'left' | 'right', Record<'heel' | 'ball', Vector3>>> = {}
  private readonly pivotOffset = new Vector3()
  private readonly feet: { side: 'left' | 'right', node: Bone }[] = []
  private readonly feetSides: ('left' | 'right')[] = []
  /** Each foot's heel and ball relative to its ankle at rest, in library axes, as the library's solver holds them (`heldPivots`). */
  private readonly pivots: Record<'left' | 'right', Record<'heel' | 'ball', Vec3>>
  /** Each foot's heel and ball on the ground under its ankle at rest, which a stance is laid flat about. */
  private readonly grounds: LibraryLegs['pivots']
  /** How high the solver holds each ball above the ground: its toe joint's rest height. */
  private readonly ballHeight: Record<'left' | 'right', number>

  /** Each leg's upper leg, lower leg and foot nodes, for `holdPlantedLegs`; absent when the rig lacks one. */
  private readonly legs: Partial<Record<'left' | 'right', { node: Bone, index: number }[]>> = {}
  private readonly footQuat = new Quaternion()

  private readonly legLength: number
  private readonly lookAt = new Vector3()

  constructor(private readonly pose: MMDBodyPose, rig: LibraryRig, library: MotionLibrary, start: { x: number, z: number, yaw: number }) {
    this.legLength = rig.legLength
    // Library axes face +Z with +X on her left; a rig facing -Z is turned half a turn, as `readMMDLibraryRest` reads it.
    this.flip = pose.forward.z < 0
    this.travel = createStageTravel({ library, rig, seed: 1, start })
    for (const bone of LIBRARY_BONES) {
      const name = pose.rig.bones[bone]
      const node = pose.bone(name)
      const index = name ? pose.indices.get(name) : undefined
      if (node && index !== undefined && rig.bones.includes(bone))
        this.nodes.push({ bone, node, index, carriesLegs: BONE_GROUP[bone] === 'hips' || BONE_GROUP[bone] === 'legs' })
    }
    const translatorName = pose.rig.hipsTranslation.center ?? pose.rig.hipsTranslation.groove ?? pose.rig.bones.hips ?? null
    const translatorNode = pose.bone(translatorName)
    const translatorIndex = translatorName ? pose.indices.get(translatorName) : undefined
    this.translator = translatorNode && translatorIndex !== undefined ? { node: translatorNode, index: translatorIndex } : null
    const grooveName = pose.rig.hipsTranslation.groove !== translatorName ? pose.rig.hipsTranslation.groove : null
    const grooveNode = pose.bone(grooveName)
    const grooveIndex = grooveName ? pose.indices.get(grooveName) : undefined
    this.groove = grooveNode && grooveIndex !== undefined ? { node: grooveNode, index: grooveIndex } : null
    if (!rig.travel.available)
      throw new Error('library travel needs a rig the library can walk')
    const held = heldPivots(rig)
    this.pivots = { left: { heel: held.left.heel.offset, ball: held.left.ball.offset }, right: { heel: held.right.heel.offset, ball: held.right.ball.offset } }
    this.ballHeight = { left: held.left.ball.height, right: held.right.ball.height }
    this.grounds = rig.travel.pivots
    for (const side of ['left', 'right'] as const) {
      const chain = (['UpperLeg', 'LowerLeg', 'Foot'] as const).map(part => this.nodes.find(entry => entry.bone === `${side}${part}`))
      if (chain.every(entry => entry !== undefined))
        this.legs[side] = chain
    }
    for (const side of ['left', 'right'] as const) {
      const node = pose.bone(pose.rig.bones[side === 'left' ? 'leftFoot' : 'rightFoot'])
      if (node) {
        this.feet.push({ side, node })
        this.feetSides.push(side)
      }
    }
    const hips = pose.bone(pose.rig.bones.hips)
    this.hips = hips ?? null
    this.restHips = hips ? pose.restPosition(hips) : new Vector3()
    const written = new Set<Bone>([...this.nodes.map(entry => entry.node), ...this.translator ? [this.translator.node] : [], ...this.groove ? [this.groove.node] : []])
    this.writtenRoots = [...written].filter((node) => {
      for (let parent = node.parent; parent; parent = parent.parent) {
        if (written.has(parent as Bone))
          return false
      }
      return true
    })
    this.ikChains = [
      pose.rig.legIk.left?.ikBoneIndex,
      pose.rig.legIk.right?.ikBoneIndex,
      ...(['left', 'right'] as const).map(side => pose.indices.get(pose.rig.toeIk[side] ?? '')),
    ].filter((index): index is number => index !== undefined)
  }

  /** How much of her base pose the library supplies this frame, 0 to 1. */
  get weight(): number {
    return this.engaged
  }

  /**
   * The local turns of the bones travel writes, by bone index, as its track poses them at full weight; other entries mean
   * nothing. Natural's arm stage reads the walk's arm swing from it, at `armShare`. Current after `apply` in a frame where
   * `weight` is above 0.
   */
  get trackPose(): readonly Quaternion[] | null {
    return this.track
  }

  /**
   * Whether the library's solver plants her feet this frame, with the leg IK off. False while it fades out after she
   * rests: Natural's foot contact then holds the feet where the library left them, through the leg IK.
   */
  get holding(): boolean {
    return this.engaged > 0 && this.holds
  }

  /** Which feet the walk stands on this frame. */
  get loadedFeet(): Readonly<Record<'left' | 'right', boolean>> {
    const contacts = this.frame?.performer.pose.contacts
    return { left: !!contacts?.left, right: !!contacts?.right }
  }

  /** Her root on the stage: x, her depth `z` off the ground line, and heading. The stage root carries all three. */
  get root(): { x: number, z: number, yaw: number } {
    return this.travel.root
  }

  /** Root speed over the last frame, model units a second; 0 at rest. */
  get speed(): number {
    return this.engaged > 0 ? this.frame?.speed ?? 0 : 0
  }

  /**
   * How her planted feet hold, read once per frame after physics on the final bones, in world units, at the point each
   * planted foot pivots on as the library's solver holds it: its heel (also while flat) or its ball, from the same rig
   * geometry the library's solver holds still. `skate` is the largest horizontal movement this frame of a planted point
   * that kept the same landing and pivot (0 when planted feet stay put); `errorL` and `errorR` are each planted point's
   * distance from where it first stood on that landing and pivot, 0 for a foot in the air; `contact` is the share of
   * feet planted.
   */
  measure(): PlantedContacts {
    return this.measureWith(this.meters.final)
  }

  /**
   * The same measurement on the pose the pose stages leave, before the frame's IK, grants and physics, with its own
   * landings: read once per frame after the last pose stage, it tells a foot the pose moved from one the solve after it
   * moved.
   */
  measurePosed(): PlantedContacts {
    return this.measureWith(this.meters.posed)
  }

  private measureWith(meter: ContactMeter): PlantedContacts {
    let contacts = this.engaged > 0 ? this.frame?.performer.pose.contacts : undefined
    if (contacts) {
      const onBall = (side: 'left' | 'right') => {
        const contact = contacts![side]
        return contact && this.standsOnBall(side) && contact.pivot !== 'ball' ? { ...contact, pivot: 'ball' as const } : contact
      }
      contacts = { left: onBall('left'), right: onBall('right') }
    }
    // MMD bind bones carry no rotation, so the ankle's world rotation turns a rest-frame offset as the solver does.
    return meter.measure(contacts, this.feetSides, (side, pivot) => {
      const { node } = this.feet.find(foot => foot.side === side)!
      return this.pivotPoint(side, node, pivot, this.point).toArray()
    })
  }

  /**
   * The heel or ball each planted foot stands on as the library lets go, in the ankle's local frame, with the release's
   * length: Natural's foot contact keeps those points through the release (`MMDFootContact.plantInPlace`).
   */
  heldPivots(): Partial<Record<'left' | 'right', MMDHeldPivot>> {
    const contacts = this.frame?.performer.pose.contacts
    const held: Partial<Record<'left' | 'right', MMDHeldPivot>> = {}
    for (const { side } of this.feet) {
      if (!contacts?.[side])
        continue
      const pivot = contacts[side].pivot === 'ball' || this.standsOnBall(side) ? 'ball' : 'heel'
      const [x, y, z] = this.pivots[side][pivot]
      held[side] = { pivot, point: { x: this.flip ? -x : x, y, z: this.flip ? -z : z }, seconds: RELEASE_SECONDS }
    }
    return held
  }

  /**
   * Whether a planted foot stands on its ball while the track stands it on another point: taking her legs from a stance
   * on the balls of her feet, the blend holds each such ball while its heel comes down, also as a takeover called off
   * before full weight lets go, and the solver holds it until the track sets that heel down.
   */
  private standsOnBall(side: 'left' | 'right'): boolean {
    return (this.fromStance && this.stanceOnBall[side]) || this.frame?.report.anchors[side]?.pivot === 'ball'
  }

  /** Where `side`'s heel or ball stands on the final bones, in world units. */
  private pivotPoint(side: 'left' | 'right', node: Bone, pivot: 'heel' | 'ball', target: Vector3, table: Readonly<Record<'left' | 'right', Record<'heel' | 'ball', Vec3>>> = this.pivots): Vector3 {
    const offset = table[side][pivot]
    node.getWorldQuaternion(this.parentQuat)
    node.getWorldScale(this.depth)
    return node.getWorldPosition(target)
      .add(this.pivotOffset.set(this.flip ? -offset[0] : offset[0], offset[1], this.flip ? -offset[2] : offset[2]).multiply(this.depth).applyQuaternion(this.parentQuat))
  }

  /**
   * The director's locomotion mode of the playing track; `turning` while she settles and turns to face after a walk, so
   * a full-body clip waits for that turn; idle once the library has handed her back.
   */
  get mode(): LocomotionFrame['mode'] {
    if (this.engaged <= 0 || !this.frame)
      return 'idle'
    return this.frame.mode === 'idle' && this.facingPending ? 'turning' : this.frame.mode
  }

  /**
   * Puts her root at `x` with her heading `yaw` and `z` off the ground line, as after a drag, drops the foot anchors and
   * hands the legs back. It also drops the stance feet: a walk starting before the next `keepStance` planted them where
   * she stood before, and the solver lowered her hips to reach them, so a lifted foot sank through the floor (#489).
   */
  place(x: number, yaw: number, z = 0): void {
    this.reset(x, yaw, z)
    delete this.stanceFeet.left
    delete this.stanceFeet.right
    this.stanceOnBall.left = false
    this.stanceOnBall.right = false
  }

  /**
   * A host took her from a walk that still poses her: the walk ends at once and her root goes to `x`, `yaw` and `z`, as
   * in `place`, but the pose it had her in leaves over `seconds`, while her feet step to a stance beside her
   * (`MMDFootContact.recover`). `walked` is false once the library was already letting go: that release then runs out.
   */
  letGo(x: number, yaw: number, z: number, walked: boolean, seconds?: number): void {
    const leaving = this.leaving ?? this.outgoing(walked, seconds)
    this.place(x, yaw, z)
    this.leaving = leaving
    if (leaving)
      this.engaged = leaving.weight * leaving.share
  }

  /**
   * The base pose as `apply` last wrote it with the shares it holds, to ease out over `seconds`, by default a release as
   * long as its largest share; null while it holds nothing.
   */
  private outgoing(walked: boolean, seconds = Math.max(this.trunkShare, this.armShare) * RELEASE_SECONDS): LeavingPose | null {
    if (!this.base || this.engaged <= 0)
      return null
    return {
      pose: { positions: this.base.positions.map(p => p.clone()), quaternions: this.base.quaternions.map(q => q.clone()) },
      weight: this.engaged,
      legs: walked || this.fromStance ? 1 : this.engaged,
      trunk: this.trunkShare,
      arms: this.armShare,
      walked,
      seconds,
      elapsed: 0,
      share: 1,
    }
  }

  /** Whether an outgoing pose is still easing out: a pickup's, or that of a takeover called off. */
  get parting(): boolean {
    return this.leaving !== null
  }

  /** The share of her pelvis offset and hips the library holds: all of it while it holds her legs, then what still eases out. */
  get legShare(): number {
    if (this.holding)
      return 1
    return this.leaving ? this.leaving.legs * this.leaving.share : this.engaged
  }

  /**
   * How far the library keeps Natural's own turn off her torso and head: by its weight, except that a takeover which cuts
   * an outgoing pose short starts from the share that pose still held. Started from 0, Natural's turn toward the viewer
   * came in within one frame, 70 degrees at the head (issue 544). After a pickup it comes in over the whole recovery:
   * only her hips wait for the loaded foot, and in what is left after that wait her head turned faster than Natural
   * turns it.
   */
  get trunkShare(): number {
    if (!this.leaving)
      return this.engaged + (this.cut?.trunk ?? 0) * (1 - this.engaged)
    const { trunk, walked, seconds, elapsed } = this.leaving
    const t = seconds > 0 ? Math.min(1, elapsed / seconds) : 1
    return trunk * (1 - (walked ? minJerk(t) : t))
  }

  /** The weight of the arm swing `trackPose` holds; a takeover that cuts an outgoing pose short starts from its share. */
  get armShare(): number {
    return this.leaving ? this.leaving.arms * this.leaving.share : this.engaged + (this.cut?.arms ?? 0) * (1 - this.engaged)
  }

  /** Puts her root at `x`, `yaw` and `z` where her feet already stand, drops the foot anchors and hands the legs back. */
  private reset(x: number, yaw: number, z: number): void {
    this.travel.place(x, yaw, z)
    this.engaged = 0
    this.holds = false
    this.fromStance = false
    this.leaving = null
    this.cut = null
    this.frame = null
    this.facing = null
    this.facingPending = false
    this.clearMeasure()
  }

  /**
   * Turns her root's heading by `turn` where she stands, as when the hip yaw her stance turned the center by becomes the
   * heading the library starts from. The center turned about its own origin, which can stand off the root's axis, so the
   * stance keeps that origin where it is in the world and her feet do not move.
   */
  turnInPlace(turn: number): void {
    const root = this.travel.root
    const center = this.translator?.node.name === this.pose.rig.hipsTranslation.center ? this.translator?.node : undefined
    this.reset(root.x, root.yaw + turn, root.z)
    this.turnOrigin = center && this.stance.kept ? center.getWorldPosition(this.origin) : null
  }

  /** The performer's eyes in her head, radians (yaw toward her left, pitch down); null before her first frame. */
  get eyeAngles(): { yaw: number, pitch: number } | null {
    return this.frame?.performer.attention.eyes ?? null
  }

  /** Whether the performer's eyes lead toward a new goal far round her (issue 465), from the update it arrives. */
  get leading(): boolean {
    return this.frame?.performer.attention.leading === true
  }

  /** The performer's attention for diagnostics: whether it looks, and its eye and head yaw in degrees; null at rest. */
  get attention(): { looking: boolean, leading: boolean, eyeYawDeg: number, headYawDeg: number } | null {
    const attention = this.frame?.performer.attention
    return attention ? { looking: attention.looking, leading: attention.leading, eyeYawDeg: attention.eyes.yaw * 180 / Math.PI, headYawDeg: attention.head.yaw * 180 / Math.PI } : null
  }

  /**
   * A world point as the performer reads it, in leg lengths: across the stage and up from her ground, where the stage
   * world and library axes coincide, except that a rig facing -Z is turned half a turn about her root.
   */
  private toLibrary(point: Vector3): Vec3 {
    const root = this.travel.root
    const up = this.pose.mmd.mesh.worldToLocal(this.lookAt.copy(point)).y
    const [x, z] = this.flip ? [2 * root.x - point.x, 2 * root.z - point.z] : [point.x, point.z]
    return [x / this.legLength, up / this.legLength, z / this.legLength]
  }

  /**
   * A clip or a full-body layer took her body: the library lets go at once where she stands, without finishing a turn to
   * face. Known limit: the shares a takeover or a pickup still carried drop to 0 in this frame, they do not ease out.
   */
  yield(): void {
    if (this.engaged > 0 || this.frame)
      this.reset(this.travel.root.x, this.travel.root.yaw, this.travel.root.z)
  }

  /**
   * Steps the performer toward the director's goal. Without a goal she stops, turns to the facing the last goal asked
   * for, and rests; the library lets go once she rests there. With `attend` false her eyes and head take no look or
   * lead, as the look-at switch asks.
   */
  step(dt: number, goal: MMDLocomotionGoal | null, look: Vector3 | null = null, attend = true): void {
    if (goal && goal.goalX !== null)
      this.facing = goal.arriveFacing
    const request = { goal: goal && goal.goalX !== null ? { x: goal.goalX, urgency: goal.urgency } : null, facing: this.facing }
    if (this.leaving) {
      if (request.goal === null) {
        this.stepLeaving(this.leaving, dt)
        return
      }
      this.cutLeaving()
    }
    const wanted = request.goal !== null || (this.frame !== null && this.frame.mode !== 'idle')
    if (!wanted && this.engaged === 0 && this.frame === null)
      return
    // Taking her legs over from the stance, the library's solver plants them where they stand, not where its rest puts them.
    if (request.goal !== null && !this.holds && this.stance.kept)
      this.travel.plant(this.stanceFeet)
    const target = look && this.toLibrary(look)
    this.frame = this.travel.step(dt, { act: null, look: target && { target }, attend }, request)
    this.restSeconds = request.goal === null && this.frame.mode === 'idle' ? this.restSeconds + dt : 0
    // The performer settles before it turns to face; the library keeps her legs until that turn is done.
    this.facingPending = request.goal === null && facingTurnPending(this.travel.root.yaw, this.facing, this.restSeconds)
    const holds = request.goal !== null || this.frame.mode !== 'idle' || this.facingPending
    if (holds && !this.holds)
      this.fromStance = this.stance.kept
    this.holds = holds
    // A takeover from a stance is called off before it had her in full. That stance already holds the pelvis and hips
    // Natural wrote, so it leaves as a pickup's pose does, and Natural's come back only as it goes.
    if (!holds && this.fromStance) {
      this.leaving = this.outgoing(false)
      return
    }
    this.engaged = holds
      ? Math.min(1, this.engaged + dt / ENGAGE_SECONDS)
      : Math.max(0, this.engaged - dt / RELEASE_SECONDS)
    if (this.engaged >= 1) {
      this.fromStance = false
      this.cut = null
    }
    if (this.engaged === 0) {
      this.frame = null
      this.facing = null
      this.clearMeasure()
    }
  }

  /** Eases the outgoing pose out by `dt` and drops it once nothing is left. */
  private stepLeaving(leaving: LeavingPose, dt: number): void {
    leaving.elapsed += dt
    const t = leaving.seconds > 0 ? Math.min(1, leaving.elapsed / leaving.seconds) : 1
    // The loaded foot still stands a stride away until it steps, so her hips stay low and let go mostly in that step.
    leaving.share = 1 - (leaving.walked ? minJerk((t - LEAVING_HOLD) / (1 - LEAVING_HOLD)) : t)
    this.engaged = leaving.weight * leaving.share
    if (t < 1)
      return
    this.leaving = null
    this.engaged = 0
    this.fromStance = false
    this.cut = null
    this.frame = null
    this.facing = null
    this.clearMeasure()
  }

  /** A fresh walk takes her as she stands now, mid-step or not: her legs from the kept stance, the rest from what is left. */
  private cutLeaving(): void {
    const turns = new Map<number, Quaternion>()
    const track = new Map<number, Quaternion>()
    for (const { index, carriesLegs } of this.nodes) {
      track.set(index, this.track![index]!.clone())
      if (!carriesLegs)
        turns.set(index, this.base!.quaternions[index]!.clone())
    }
    this.cut = { trunk: this.trunkShare, arms: this.armShare, turns, track }
    this.leaving = null
    this.engaged = 0
    for (const { side } of this.feet) {
      if (this.stanceFeet[side])
        this.stanceFeet[side].midStep = true
    }
  }

  /**
   * Writes the library pose onto the bones by the current weight and returns the clean pose with those bones replaced,
   * for Natural's stages to write their deltas on; the pipeline's clean pose itself is never changed. Returns the clean
   * pose as it is while the library holds nothing.
   */
  apply(clean: MMDCleanPose): MMDCleanPose {
    if (this.leaving)
      return this.applyLeaving(clean, this.leaving)
    const frame = this.frame
    const weight = this.engaged
    if (!frame || weight <= 0)
      return clean
    if (this.holds)
      this.holdIk()
    const mesh = this.pose.mmd.mesh
    const flip = this.flip
    if (!this.base) {
      this.base = { positions: clean.positions.map(position => position.clone()), quaternions: clean.quaternions.map(quaternion => quaternion.clone()) }
      this.cleanView = { positions: this.base.positions, quaternions: this.base.quaternions, morphs: clean.morphs, clipWeights: clean.clipWeights }
      this.track = clean.quaternions.map(quaternion => quaternion.clone())
    }
    const base = this.base
    for (let i = 0; i < clean.positions.length; i++) {
      base.positions[i]!.copy(clean.positions[i]!)
      base.quaternions[i]!.copy(clean.quaternions[i]!)
    }
    if (this.translator && this.turnOrigin) {
      const parent = this.translator.node.parent
      parent?.updateWorldMatrix(true, false)
      this.stance.center.copy(parent ? parent.worldToLocal(this.turnOrigin) : this.turnOrigin)
      this.turnOrigin = null
    }
    if (this.translator) {
      const hips = frame.pose.hips
      // The stage root carries her whole root, her depth off the ground line included, so the hips stand relative to it.
      this.offset.set(flip ? -hips[0] : hips[0], hips[1], flip ? -hips[2] : hips[2]).sub(this.restHips)
      if (!this.fromStance)
        this.offset.multiplyScalar(weight)
      this.pose.translate(this.pose.rig.hipsTranslation.center ?? this.pose.rig.hipsTranslation.groove ?? this.pose.rig.bones.hips ?? null, clean, this.offset, false)
      if (this.fromStance) {
        this.translator.node.position.lerpVectors(this.stance.center, this.translator.node.position, weight)
        this.translator.node.updateWorldMatrix(false, false)
      }
      base.positions[this.translator.index]!.copy(this.translator.node.position)
    }
    if (this.groove && this.fromStance) {
      this.groove.node.position.lerpVectors(this.stance.groove, clean.positions[this.groove.index]!, weight)
      this.groove.node.updateWorldMatrix(true, false)
      base.positions[this.groove.index]!.copy(this.groove.node.position)
    }
    if (this.translator && this.hips)
      this.placeHips(frame, weight, base)
    mesh.updateWorldMatrix(true, false)
    mesh.getWorldQuaternion(this.meshQuat)
    for (const { bone, node, index, carriesLegs } of this.nodes) {
      const rotation = frame.pose.rotations[bone]
      if (!rotation)
        continue
      this.value.set(flip ? -rotation[0] : rotation[0], rotation[1], flip ? -rotation[2] : rotation[2], rotation[3])
      if (node.parent)
        node.parent.getWorldQuaternion(this.parentQuat)
      else
        this.parentQuat.identity()
      const local = this.parentQuat.invert().multiply(this.meshQuat).multiply(this.value)
      const swung = this.cut?.track.get(index)
      if (swung)
        this.track![index]!.copy(swung).slerp(local, weight / this.armShare)
      else
        this.track![index]!.copy(local)
      node.quaternion.copy((this.fromStance && carriesLegs && this.stance.quaternions.get(node)) || this.cut?.turns.get(index) || clean.quaternions[index]!).slerp(local, weight)
      base.quaternions[index]!.copy(node.quaternion)
    }
    // Each write above reads its parent through `getWorldQuaternion`, which brings that bone's ancestors up to date, so
    // the bones below the written ones are brought up to date once here, not after every write.
    for (const node of this.writtenRoots)
      node.updateWorldMatrix(true, true)
    if (weight < 1 && this.holds)
      this.holdPlantedLegs(frame, base)
    return this.cleanView!
  }

  /** Writes the outgoing walk pose by its share onto the bones travel writes, as `apply` does with a playing track. */
  private applyLeaving(clean: MMDCleanPose, { pose, share }: LeavingPose): MMDCleanPose {
    const base = this.base!
    for (let i = 0; i < clean.positions.length; i++) {
      base.positions[i]!.copy(clean.positions[i]!)
      base.quaternions[i]!.copy(clean.quaternions[i]!)
    }
    for (const moved of [this.translator, this.groove]) {
      if (moved)
        moved.node.position.copy(base.positions[moved.index]!.lerp(pose.positions[moved.index]!, share))
    }
    for (const { node, index } of this.nodes)
      node.quaternion.copy(base.quaternions[index]!.slerp(pose.quaternions[index]!, share))
    for (const node of this.writtenRoots)
      node.updateWorldMatrix(true, true)
    return this.cleanView!
  }

  /**
   * Moves the translator so the hips bone stands where the library puts it, by the library's weight. The translator
   * carries the library's hips offset on top of the clip's own center, and a stance clip also moves the groove and the
   * bones between it and the hips; the library's legs, solved for its own hips, would carry the planted feet with that
   * motion.
   */
  private placeHips(frame: StageTravelFrame, weight: number, base: { positions: Vector3[] }): void {
    const translator = this.translator!
    const mesh = this.pose.mmd.mesh
    const hips = frame.pose.hips
    const wanted = this.lookAt.set(this.flip ? -hips[0] : hips[0], hips[1], this.flip ? -hips[2] : hips[2])
    // Mesh-local delta from where the hips stand now, turned into the translator's parent frame.
    const delta = wanted.sub(this.pose.localPosition(this.hips!)).multiplyScalar(weight)
    const from = mesh.localToWorld(this.point.set(0, 0, 0))
    const to = mesh.localToWorld(this.depth.copy(delta))
    const parent = translator.node.parent
    if (parent) {
      parent.updateWorldMatrix(true, false)
      parent.worldToLocal(from)
      parent.worldToLocal(to)
    }
    translator.node.position.add(to.sub(from))
    translator.node.updateWorldMatrix(false, false)
    base.positions[translator.index]!.copy(translator.node.position)
  }

  /**
   * While the library takes her legs, the blend between the stance and its pose would carry each planted foot off the
   * anchor both of them hold it on. This re-solves each planted leg of the blended pose so its heel or ball stays on the
   * solver's anchor, with the foot turned as the blend turns it.
   */
  private holdPlantedLegs(frame: StageTravelFrame, base: { quaternions: Quaternion[] }): void {
    const mesh = this.pose.mmd.mesh
    const root = frame.root
    mesh.getWorldPosition(this.point)
    const ground = this.point.y
    for (const side of ['left', 'right'] as const) {
      const anchor = frame.report.anchors[side]
      const leg = this.legs[side]
      if (!anchor || !frame.performer.pose.contacts[side] || !leg)
        continue
      const [upper, lower, foot] = leg
      // A foot taken from a stance on its ball keeps that ball where it stood while the blend brings its heel down.
      const ball = this.fromStance && this.stanceOnBall[side] ? this.stanceFeet[side]?.ball : undefined
      const pivot = ball ? 'ball' : anchor.pivot === 'flat' ? 'heel' : anchor.pivot
      const lifted = this.fromStance && this.stanceFeet[side]?.midStep && this.stanceLifted[side] ? this.stanceAt[side]?.[pivot] : undefined
      const planted = ball ?? anchor.point
      // A foot the walk took from the air comes down to its place over the takeover instead of in one frame.
      const point: Vec3 = lifted ? [lifted.x + (planted[0] - lifted.x) * this.engaged, lifted.y + (planted[1] - lifted.y) * this.engaged, lifted.z + (planted[2] - lifted.z) * this.engaged] : planted
      const offset = this.pivots[side][pivot]
      foot.node.getWorldQuaternion(this.footQuat)
      foot.node.getWorldScale(this.depth)
      const target = this.lookAt.set(this.flip ? 2 * root.x - point[0] : point[0], ground + point[1], this.flip ? 2 * root.z - point[2] : point[2])
        .sub(this.pivotOffset.set(this.flip ? -offset[0] : offset[0], offset[1], this.flip ? -offset[2] : offset[2]).multiply(this.depth).applyQuaternion(this.footQuat))
      const hip = upper.node.getWorldPosition(new Vector3())
      const knee = lower.node.getWorldPosition(new Vector3())
      const ankle = foot.node.getWorldPosition(new Vector3())
      const fallback = new Vector3(0, 0, 1).applyQuaternion(upper.node.getWorldQuaternion(this.parentQuat))
      // A leg stretched to a foot far off the track's place can blend through straight, where its knee's side of the leg
      // flips: a takeover mid-step bends the knee where its thigh faces.
      const bend = this.fromStance && this.stanceFeet[side]?.midStep
        ? this.pose.forward.clone().transformDirection(upper.node.matrixWorld).add(hip)
        : knee
      const placed = placeLeg(toVec(hip), toVec(bend), toVec(target), { upper: knee.distanceTo(hip), lower: ankle.distanceTo(knee) }, toVec(fallback))
      turnTo(upper.node, knee.sub(hip).normalize(), new Vector3(...placed.knee).sub(hip).normalize())
      const kneeAt = lower.node.getWorldPosition(new Vector3())
      turnTo(lower.node, foot.node.getWorldPosition(ankle).sub(kneeAt).normalize(), new Vector3(...placed.ankle).sub(kneeAt).normalize())
      foot.node.parent!.getWorldQuaternion(this.parentQuat)
      foot.node.quaternion.copy(this.parentQuat.invert().multiply(this.footQuat))
      foot.node.updateWorldMatrix(false, true)
      for (const { node, index } of leg)
        base.quaternions[index]!.copy(node.quaternion)
    }
  }

  /**
   * Keeps her hips, legs and center as this frame left them, for the next engagement to blend from. Call it once per
   * frame after physics while the library does not hold her legs (`holding` is false).
   */
  keepStance(): void {
    for (const { node, carriesLegs } of this.nodes) {
      if (!carriesLegs)
        continue
      let kept = this.stance.quaternions.get(node)
      if (!kept)
        this.stance.quaternions.set(node, kept = new Quaternion())
      kept.copy(node.quaternion)
    }
    if (this.translator)
      this.stance.center.copy(this.translator.node.position)
    if (this.groove)
      this.stance.groove.copy(this.groove.node.position)
    // Stage world points in library axes: the stage root carries her whole root, so the two coincide, except that a rig
    // facing -Z is turned half a turn about her root.
    const root = this.travel.root
    for (const { side, node } of this.feet) {
      const points = this.stanceFeet[side] ?? (this.stanceFeet[side] = { heel: [0, 0, 0], ball: [0, 0, 0] })
      const heel = this.pivotPoint(side, node, 'heel', this.point, this.grounds)
      const ball = this.pivotPoint(side, node, 'ball', this.ballAt, this.grounds)
      // The library plants a foot flat: one rocked back on its heel is laid down about its heel, and one Natural left on
      // its ball about the toe joint that ball rolls on, which the solver holds until the track sets the heel down.
      this.stanceOnBall[side] = heel.y > ball.y
      const length = heel.distanceTo(ball)
      const ground = this.pose.mmd.mesh.getWorldPosition(this.depth).y
      this.stanceLifted[side] = Math.min(heel.y, ball.y) - ground > LIFTED * this.legLength
      if (this.stanceLifted[side]) {
        const kept = this.stanceAt[side] ?? (this.stanceAt[side] = { heel: new Vector3(), ball: new Vector3() })
        for (const pivot of ['heel', 'ball'] as const) {
          const at = this.pivotPoint(side, node, pivot, kept[pivot])
          // Library axes: a rig facing -Z is turned half a turn about her root; heights count from her ground.
          at.set(this.flip ? 2 * root.x - at.x : at.x, at.y - ground, this.flip ? 2 * root.z - at.z : at.z)
        }
      }
      if (this.stanceOnBall[side]) {
        const joint = this.pivotPoint(side, node, 'ball', this.jointAt)
        ball.x = joint.x
        ball.z = joint.z
      }
      const [low, high] = this.stanceOnBall[side] ? [ball, heel] : [heel, ball]
      const across = Math.hypot(high.x - low.x, high.z - low.z)
      if (across > 1e-6) {
        high.x = low.x + (high.x - low.x) * length / across
        high.z = low.z + (high.z - low.z) * length / across
      }
      for (const [pivot, at] of [['heel', heel], ['ball', ball]] as const) {
        const height = pivot === 'ball' ? this.ballHeight[side] : 0
        points[pivot] = this.flip ? [2 * root.x - at.x, height, 2 * root.z - at.z] : [at.x, height, at.z]
      }
      points.onBall = this.stanceOnBall[side]
      points.midStep = false
    }
    this.stance.kept = true
  }

  /** Hands the IK chains back, as when the body is torn down mid-walk. */
  release(): void {
    this.restoreIk()
    this.engaged = 0
    this.holds = false
    this.frame = null
    this.clearMeasure()
  }

  /**
   * Hands the leg and toe IK flags back as the animation set them this frame, once the frame's IK and physics have run.
   * Call it once per frame after physics: the library's override never outlives the frame it held the legs in, so a
   * clip's own IK flags reach the next frame untouched.
   */
  restoreIk(): void {
    if (!this.ikFlags)
      return
    this.ikChains.forEach((index, i) => this.pose.mmd.ikSolver.setEnabled(index, this.ikFlags![i]!))
    this.ikFlags = null
  }

  /**
   * Turns the leg and toe IK off for this frame's solve while it holds the legs, after the mixer set this frame's flags
   * (a VMD's IK property track can set them), and remembers those flags for `restoreIk`.
   */
  private holdIk(): void {
    this.ikFlags ??= this.ikChains.map(index => this.pose.mmd.ikSolver.isEnabled(index))
    for (const index of this.ikChains)
      this.pose.mmd.ikSolver.setEnabled(index, false)
  }

  private clearMeasure(): void {
    this.meters.final.clear()
    this.meters.posed.clear()
  }
}
