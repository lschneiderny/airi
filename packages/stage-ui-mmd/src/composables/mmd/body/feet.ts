import type { Foot, FootAnchor, LegGeometry, PosedLeg } from '@proj-airi/motion-driver-humanoid/foot-contact'
import type { FootGeometry, LocomotionFoot, LocomotionFrame } from '@proj-airi/motion-driver-humanoid/locomotion'
import type { TurnStep } from '@proj-airi/motion-driver-humanoid/look-at'
import type { BodyFootStep } from '@proj-airi/motion-driver-humanoid/performance'
import type { Vec3 } from '@proj-airi/motion-driver-humanoid/types'
import type { AnimationClip, Bone, Object3D } from 'three'

import type { MMDCleanPose, MMDFrameContext } from '../frame-pipeline'
import type { MMDBodyPose } from './pose'

import { minJerk } from '@proj-airi/motion-driver-humanoid/dynamics'
import { createFootContact, planFootPlacement, planFootSteps, POSED_REACH_SHARE, STANDING_REACH_SHARE } from '@proj-airi/motion-driver-humanoid/foot-contact'
import { ballRoll, GAIT_REACH_SHARE } from '@proj-airi/motion-driver-humanoid/locomotion'
import { Euler, Matrix3, Matrix4, Quaternion, Vector3 } from 'three'

import { toRigTraits } from '../rig'

const sides = ['left', 'right'] as const
/** The axis that turns the gait foot frame's forward (+Z) toward up (+Y). */
const FOOT_LATERAL = new Vector3(-1, 0, 0)

/**
 * Which ground contact a carried foot pivots about (owner decision O6): the solved ankle while flat, or the rig's heel or
 * ball point. Only the kind is the performer's report; the points come from the rig (`MMDFootContact`).
 */
export type MMDFootPivot = 'flat' | 'heel' | 'ball'

/**
 * The rig's heel and ball points in the ankle bone's local frame, read from the bind skeleton: the ball is the toe bone
 * (つま先, the rig traits' `feet[side].toe`), the heel lies under the ankle at the toe bone's height (PMX has no heel
 * point; the rig traits' `heelBack` is 0). Null without a toe bone.
 */
function contactPoints(pose: MMDBodyPose, ankle: Bone, side: Foot): Record<'heel' | 'ball', Vector3> | null {
  const toe = pose.bone(pose.rig.bones[`${side}Toes`])
  if (!toe)
    return null
  ankle.updateWorldMatrix(true, false)
  toe.updateWorldMatrix(false, false)
  const local = ankle.matrixWorld.clone().invert()
  const ball = toe.getWorldPosition(new Vector3())
  const heel = ankle.getWorldPosition(new Vector3())
  heel.y = ball.y
  return { heel: heel.applyMatrix4(local), ball: ball.applyMatrix4(local) }
}

/**
 * A planted heel or ball another writer hands back, in the ankle's local frame (mesh axes at bind), and how long the
 * hand-back takes (`MMDFootContact.plantInPlace`).
 */
export interface MMDHeldPivot {
  readonly pivot: 'heel' | 'ball'
  readonly point: { readonly x: number, readonly y: number, readonly z: number }
  readonly seconds: number
}

/**
 * One foot on its way from where a walk left it to its standing place beside her (`MMDFootContact.recover`), all
 * mesh-local, so it travels with her. Until `delay` it stays as it stands; then it steps.
 */
interface FootRecovery {
  /** The contact clock's time the recovery began. */
  readonly start: number
  readonly delay: number
  readonly duration: number
  readonly from: Vector3
  readonly turn: Quaternion
  /** The ankle's speed as the walk left it, model units a second: a foot already swinging keeps swinging. */
  readonly velocity: Vector3
  readonly lift: number
  /** The leg's length share at the start, which a walk may stretch past the standing reach. */
  reach: number | null
}

/** A recovery step's least seconds, and the ankle distance (leg lengths) and turn (radians) it covers a second. */
const RECOVERY_SECONDS = 0.35
const RECOVERY_SPEED = 1.1
const RECOVERY_TURN = 2.6
/** How high a recovery step lifts its foot at most, in leg lengths, for a step of `RECOVERY_LIFT_SPAN` leg lengths or more. */
const RECOVERY_LIFT = 0.06
const RECOVERY_LIFT_SPAN = 0.3
/** The longest a recovering leg may stay, as a share of its length: what a walk stretches it to, still bent at the knee. */
const RECOVERY_REACH = 0.995

/** What an initial speed of 1 adds to a minimum-jerk move over `t` 0 to 1: 0 at both ends, slope 1 at the start. */
function runOut(t: number): number {
  const u = Math.min(1, Math.max(0, t))
  return u - 6 * u ** 3 + 8 * u ** 4 - 3 * u ** 5
}

/**
 * The model root: world x along the ground line, world z off it (library travel's turns leave her off the line, and
 * she stands there until a host puts her back), and yaw about +Y.
 */
export interface MMDRootPose {
  readonly x: number
  readonly z: number
  readonly yaw: number
}

/** Ground frame (world x and z, model-unit heights) to the mesh-local frame of a root at `root`. */
function toMeshAnchor(anchor: FootAnchor, root: MMDRootPose): FootAnchor {
  const dx = anchor.position.x - root.x
  const dz = anchor.position.z - root.z
  const cos = Math.cos(root.yaw)
  const sin = Math.sin(root.yaw)
  return { position: { x: cos * dx - sin * dz, y: anchor.position.y, z: sin * dx + cos * dz }, yaw: anchor.yaw - root.yaw }
}

/**
 * The leg IK's ankle target in the mesh-local frame: a ground anchor with the gait's roll applied, which moves the ankle
 * about its pivot along the foot's forward axis.
 */
export function meshAnkleTarget(ground: FootAnchor, roll: LocomotionFoot['roll'] | undefined, root: MMDRootPose): FootAnchor {
  return toMeshAnchor(roll
    ? { position: { x: ground.position.x + Math.sin(ground.yaw) * roll.ankleOffset[0], y: ground.position.y + roll.ankleOffset[1], z: ground.position.z + Math.cos(ground.yaw) * roll.ankleOffset[0] }, yaw: ground.yaw }
    : ground, root)
}

function toGroundAnchor(anchor: FootAnchor, root: MMDRootPose): FootAnchor {
  const { x, y, z } = anchor.position
  const cos = Math.cos(root.yaw)
  const sin = Math.sin(root.yaw)
  return { position: { x: root.x + cos * x + sin * z, y, z: root.z - sin * x + cos * z }, yaw: anchor.yaw + root.yaw }
}

/**
 * The world turn a foot at world turn `foot` takes once its toe IK has aimed it: turned the shortest way that points
 * `toe` (the toe in the ankle's frame) along `aim`.
 */
function seatFoot(foot: Quaternion, toe: Vector3, aim: Vector3): Quaternion {
  return new Quaternion().setFromUnitVectors(toe.clone().applyQuaternion(foot).normalize(), aim).multiply(foot)
}

/** What the foot stage reads each frame (`MMDFootContact.plan`). */
export interface FootContactInput {
  offset: Vector3
  /**
   * The pose the pelvis offset adds to: the frame's clean pose, or the one library travel leaves while it lets go, so
   * a rig whose pelvis offset moves the center keeps the library's share of it.
   */
  translationBase?: MMDCleanPose
  duck: number
  /** Planner duck: one-shots only. Stance clips reduce contact through their foot-IK tracks. */
  contactDuck: number
  disabled: boolean
  /** The performer's turn steps issued during this frame's ticks; `startTime` is on the same clock as `now`. */
  turnSteps: readonly TurnStep[]
  /** The performer's foot re-plants issued during this frame's ticks, on the same clock. */
  footSteps: readonly BodyFootStep[]
  now: number
  clips: ReadonlyMap<string, AnimationClip>
  root: MMDRootPose
  /** Gait foot targets in the ground frame; they own both feet while the gait weight is above 0. */
  gait: Pick<LocomotionFrame, 'feet' | 'walkForm' | 'weight'> | null
  /**
   * The performer's foot pitch per foot, radians (its `FootPitch` channels); a negative pitch turns a standing foot
   * toe-down about its ball (architecture 5.1), as a heel raise does. Read while the gait does not own the feet and
   * the rig has roll geometry; a pitch of 0 or above leaves the foot flat. Omitted, every foot stays flat.
   */
  footPitch?: Readonly<Record<Foot, number>>
  /**
   * The larger of this frame's standing share and the library's hips pose weight in the previous frame. The library
   * poses after this stage, so an act's own weight arrives a frame late: an act that starts at zero standing share still
   * gets the early reach check on its first frame, and skips it on the frame it releases. Above 0 the early check is
   * skipped. `seat` checks the reach from the posed hips on both frames. Omitted, 0.
   */
  libraryShare?: number
}

/**
 * Planted anchors live in the ground frame, so root motion never drags a planted foot. They are converted into the
 * mesh-local frame before every IK write. With the root at the origin both frames coincide exactly.
 */
export class MMDFootContact {
  private readonly legs
  private readonly planner
  private result: ReturnType<ReturnType<typeof createFootContact>['step']> | null = null
  private readonly targets: Partial<Record<Foot, FootAnchor>> = {}
  private readonly planted: Partial<Record<Foot, FootAnchor>> = {}
  /** Steps under way, on arcs in the ground frame. `from` is the root an arc was planned beside, once `carry` has moved her. */
  private readonly steps: Partial<Record<Foot, { start: number, arc: { readonly duration: number, sample: (elapsed: number) => FootAnchor }, from?: MMDRootPose }>> = {}
  private readonly last: Record<Foot, Vector3>
  /** Each ankle's mesh-local yaw at the last measurement. */
  private readonly lastYaw: Record<Foot, number> = { left: 0, right: 0 }
  /** Each ankle's mesh-local turn at the last measurement. */
  private readonly lastTurn: Record<Foot, Quaternion> = { left: new Quaternion(), right: new Quaternion() }
  /**
   * Feet taken back on a held heel or ball (`plantInPlace`): the point in the ankle's frame and on the ground, and the
   * foot's mesh-local turn then. The hand-back starts on the first frame that applies it.
   */
  private readonly handBacks: Partial<Record<Foot, { point: Vector3, ground: FootAnchor, turn: Quaternion, seconds: number, start: number | null }>> = {}
  /** Feet stepping from a walk's stride to their standing places (`recover`). */
  private readonly recoveries: Partial<Record<Foot, FootRecovery>> = {}
  /** Each ankle's mesh-local speed at the last measurement, model units a second. */
  private readonly speed: Record<Foot, Vector3> = { left: new Vector3(), right: new Vector3() }
  private readonly meshQuat = new Quaternion()
  private readonly ankleQuat = new Quaternion()
  private readonly yawEuler = new Euler()
  private readonly scratch = new Vector3()
  private readonly scale = new Vector3()
  private plannedYaw = 0
  /** The plan `seat` carries out this frame. */
  private pending: { context: MMDFrameContext, input: FootContactInput, samples: Record<Foot, { kneeAnimated: boolean, kneeTrackWeight: number }> } | null = null
  private root: MMDRootPose = { x: 0, z: 0, yaw: 0 }
  /** Feet that carry weight this frame, and their solved world ankles and ankle matrices from the previous measurement. */
  private readonly carrying: Record<Foot, boolean> = { left: false, right: false }
  private readonly carried: Partial<Record<Foot, { position: Vector3, matrix: Matrix4 }>> = {}
  private readonly pivots: Record<Foot, MMDFootPivot> = { left: 'flat', right: 'flat' }

  constructor(private readonly pose: MMDBodyPose) {
    this.legs = sides.flatMap((side) => {
      const chain = pose.rig.legIk[side]
      const hip = pose.bone(chain?.upperLeg)
      const knee = pose.bone(chain?.knee)
      const ankle = pose.bone(chain?.target)
      const ik = pose.bone(chain?.ikBone)
      if (!chain || !hip || !knee || !ankle || !ik)
        return []
      const geometry: LegGeometry = { hip: pose.localPosition(hip), knee: pose.localPosition(knee), ankle: pose.localPosition(ankle) }
      const upper = new Vector3().copy(geometry.knee).sub(geometry.hip)
      const lower = new Vector3().copy(geometry.ankle).sub(geometry.knee)
      const axis = new Vector3(1, 0, 0).applyQuaternion(knee.getWorldQuaternion(new Quaternion())).applyQuaternion(pose.mmd.mesh.getWorldQuaternion(new Quaternion()).invert())
      const restBend = Math.atan2(upper.clone().cross(lower).dot(axis), upper.dot(lower))
      return [{ side, chain, hip, knee, ankle, ik, geometry, upperLength: upper.length(), lowerLength: lower.length(), restBend, bindKnee: knee.quaternion.clone(), contacts: contactPoints(pose, ankle, side) }]
    })
    const left = this.legs.find(leg => leg.side === 'left')?.geometry ?? this.legs[0]?.geometry
    const right = this.legs.find(leg => leg.side === 'right')?.geometry ?? left
    this.planner = left && right ? createFootContact({ legs: { left, right }, traits: toRigTraits(pose.rig) }) : null
    this.last = {
      left: new Vector3().copy(left?.ankle ?? { x: 0, y: 0, z: 0 }),
      right: new Vector3().copy(right?.ankle ?? { x: 0, y: 0, z: 0 }),
    }
  }

  /** Bind geometry of both legs, or null when either leg IK chain is missing. */
  get bindLegs(): Record<Foot, LegGeometry> | null {
    const left = this.legs.find(leg => leg.side === 'left')?.geometry
    const right = this.legs.find(leg => leg.side === 'right')?.geometry
    return left && right ? { left, right } : null
  }

  /**
   * The heel and ball the gait rolls a foot over, from the same contact points `measure` reads under each pivot, so a
   * rolling foot pivots about exactly the point its contact skate is measured at. Null unless both feet have a toe bone
   * and a toe IK bone: the leg IK bone's pitch reaches the ankle only through the toe IK child.
   */
  get rollGeometry(): Record<Foot, FootGeometry> | null {
    const geometry: Partial<Record<Foot, FootGeometry>> = {}
    for (const leg of this.legs) {
      if (!leg.contacts || this.pose.rig.toeIk[leg.side] === null)
        return null
      // Ankle-local axes are the mesh axes at bind; the gait's foot frame is forward +Z, up +Y (as `toMeshAnchor`).
      geometry[leg.side] = { ankleHeight: -leg.contacts.ball.y, ballForward: leg.contacts.ball.z, heelBack: -leg.contacts.heel.z }
    }
    return geometry.left && geometry.right ? { left: geometry.left, right: geometry.right } : null
  }

  /** Whether both feet have a planted place, from a first placement or the first planned frame on. */
  get hasStance(): boolean {
    return this.planted.left !== undefined && this.planted.right !== undefined
  }

  /** Planted anchors in the ground frame, falling back to the bind ankles beside the root. */
  anchors(): Record<Foot, FootAnchor> {
    const bind = this.bindAnchors()
    return {
      left: this.planted.left ?? toGroundAnchor(bind.left, this.root),
      right: this.planted.right ?? toGroundAnchor(bind.right, this.root),
    }
  }

  /**
   * The writer that carried her legs left her facing on the root, as the gait does, so the turn steps start from it
   * (#437). A host placement keeps the yaw her turns planned.
   */
  faceRoot(): void {
    this.plannedYaw = 0
  }

  /**
   * The host placed her at `root` while she stands on her own feet: they keep their places and headings beside the root,
   * and a step under way or a held pivot handing back finishes there. Re-planted at their bind offsets under a body her
   * turn steps had turned, they moved her knees up to 17.74 degrees in one frame (issue 544). The planner's anchors are
   * mesh-local and turn steps never move them, so they stay: given the real foot places, it dropped the pelvis.
   */
  carry(root: MMDRootPose): void {
    const from = this.root
    this.root = root
    const beside = (anchor: FootAnchor) => toGroundAnchor(toMeshAnchor(anchor, from), root)
    for (const side of sides) {
      delete this.carried[side]
      const planted = this.planted[side]
      if (planted)
        this.planted[side] = beside(planted)
      const step = this.steps[side]
      if (step)
        step.from ??= from
      const handBack = this.handBacks[side]
      if (handBack)
        handBack.ground = beside(handBack.ground)
    }
  }

  /** The caller moved the root to `root`: re-plant both feet at their bind offsets beside it. */
  rebase(root: MMDRootPose): void {
    this.root = root
    const bind = this.bindAnchors()
    for (const side of sides) {
      delete this.steps[side]
      delete this.carried[side]
      delete this.handBacks[side]
      delete this.recoveries[side]
      this.planted[side] = toGroundAnchor(bind[side], root)
    }
    this.planner?.setAnchors(bind)
  }

  /**
   * Re-plants both feet where the last measurement found their ankles, as when library travel hands the legs back: the
   * stance takes them up where they stand instead of pulling them to the bind stance. A foot lands flat on the foot
   * baseline, except on a rig with toe IK a foot on a `held` heel or ball: over the hand-back's seconds the foot's turn
   * eases from the held one to its own yaw and pitch, the leg's twist keeps the held foot's roll and eases to its own,
   * and the ankle moves so that point stays where it stands. Neither the point nor the turn jumps. The leg IK starts from
   * its own seeds: the other writer's legs, blended away with its weight, straighten while her pelvis lowers, and the
   * solve missed the ankle by up to 0.19 model units from them.
   */
  plantInPlace(root: MMDRootPose, held: Partial<Record<Foot, MMDHeldPivot>> = {}): void {
    this.root = root
    const anchors = this.bindAnchors()
    for (const side of sides) {
      delete this.steps[side]
      delete this.carried[side]
      delete this.handBacks[side]
      delete this.recoveries[side]
      const at = this.last[side]
      const yaw = this.lastYaw[side]
      // Only a rig whose leg IK turns the foot (a toe IK) can keep a pivot through the turn it hands back.
      const hold = this.rollGeometry ? held[side] : undefined
      if (hold) {
        const point = new Vector3().copy(hold.point)
        const pivot = point.clone().applyQuaternion(this.lastTurn[side]).add(at)
        this.handBacks[side] = { point, ground: toGroundAnchor({ position: pivot, yaw }, root), turn: this.lastTurn[side].clone(), seconds: hold.seconds, start: null }
        anchors[side] = { position: { x: at.x, y: at.y, z: at.z }, yaw }
      }
      else {
        anchors[side] = { position: { x: at.x, y: anchors[side].position.y, z: at.z }, yaw }
      }
      this.planted[side] = toGroundAnchor(anchors[side], root)
    }
    this.planner?.setAnchors(anchors)
  }

  /** Whether a foot is still on its way from a stride to its standing place. */
  get recovering(): boolean {
    return this.recoveries.left !== undefined || this.recoveries.right !== undefined
  }

  /**
   * The host took her from a walk that posed her legs, at `now`, and placed her root at `root`. Both feet stay as the
   * last frame showed them beside her. The loaded one keeps its ground while the other steps to its standing place, and
   * then steps in itself: a stride is wider than a standing pelvis reaches. With both feet or neither loaded, the one
   * nearer its standing place waits. Returns the seconds until both stand.
   */
  recover(root: MMDRootPose, loaded: Readonly<Record<Foot, boolean>>, now: number): number {
    this.root = root
    this.plannedYaw = 0
    const bind = this.bindAnchors()
    const length = (side: Foot) => {
      const leg = this.legs.find(leg => leg.side === side)
      return leg ? leg.upperLength + leg.lowerLength : 1
    }
    const away = (side: Foot) => Math.hypot(this.last[side].x - bind[side].position.x, this.last[side].z - bind[side].position.z)
    const waits: Foot = loaded.left !== loaded.right ? (loaded.left ? 'left' : 'right') : away('left') <= away('right') ? 'left' : 'right'
    let end = 0
    for (const side of waits === 'left' ? ['right', 'left'] as const : ['left', 'right'] as const) {
      delete this.steps[side]
      delete this.carried[side]
      delete this.handBacks[side]
      const from = this.last[side].clone()
      const turn = this.lastTurn[side].clone()
      const span = away(side) / length(side)
      const duration = Math.max(RECOVERY_SECONDS, span / RECOVERY_SPEED, turn.angleTo(new Quaternion()) / RECOVERY_TURN)
      // Only `seat` ends a step, and it seats no foot without a leg IK chain.
      if (this.legs.some(leg => leg.side === side)) {
        this.recoveries[side] = {
          start: now,
          delay: end,
          duration,
          from,
          turn,
          velocity: side === waits || loaded[side] ? new Vector3() : this.carriedSpeed(side, from, bind[side].position, duration),
          lift: RECOVERY_LIFT * length(side) * Math.min(1, span / RECOVERY_LIFT_SPAN),
          reach: null,
        }
      }
      end += duration
      this.planted[side] = toGroundAnchor(bind[side], root)
    }
    this.planner?.setAnchors(bind)
    return end
  }

  /**
   * The part of a swinging foot's speed that already carries it toward `to`, at most what a step of `duration` takes
   * without passing its landing: a foot swinging away from it stops there.
   */
  private carriedSpeed(side: Foot, from: Vector3, to: Vec3, duration: number): Vector3 {
    const way = new Vector3(to.x - from.x, 0, to.z - from.z)
    const span = way.length()
    if (span < 1e-6)
      return way.set(0, 0, 0)
    way.divideScalar(span)
    return way.multiplyScalar(Math.min(1.5 * span / duration, Math.max(0, this.speed[side].dot(way))))
  }

  /** How far the lower of a foot's heel and ball stands above where a flat standing foot has them. */
  private clearance(side: Foot, ankleY: number, turn: Quaternion): number {
    const contacts = this.legs.find(leg => leg.side === side)?.contacts
    if (!contacts)
      return 0
    const lowest = Math.min(this.scratch.copy(contacts.heel).applyQuaternion(turn).y, this.scratch.copy(contacts.ball).applyQuaternion(turn).y)
    return ankleY + lowest - ((this.pose.rig.footBaselineY ?? 0) + contacts.ball.y)
  }

  /** Where a recovering foot is at `now`, mesh-local, and its eased share of the step; null once it stands. */
  private recovery(side: Foot, now: number): { share: number, turn: Quaternion, anchor: FootAnchor } | null {
    const step = this.recoveries[side]
    if (!step)
      return null
    const t = (now - step.start - step.delay) / step.duration
    if (t >= 1)
      return null
    const share = minJerk(t)
    const to = this.bindAnchors()[side].position
    const at = step.from.clone().lerp(new Vector3().copy(to), share).addScaledVector(step.velocity, step.duration * runOut(t))
    const turn = step.turn.clone().slerp(new Quaternion(), share)
    if (t > 0)
      at.y += step.lift * Math.sin(Math.PI * t) ** 2
    // The turning foot never dips its heel or ball under the floor it is stepping to.
    at.y -= Math.min(0, this.clearance(side, at.y, turn))
    return { share, turn, anchor: { position: { x: at.x, y: at.y, z: at.z }, yaw: 0 } }
  }

  /** The reach a recovering leg is held to: what the walk had stretched it to, eased to the standing leg's. */
  private recoveryReach(side: Foot, hip: Vector3, ankle: Vec3, share: number): number {
    const step = this.recoveries[side]!
    const leg = this.legs.find(leg => leg.side === side)!
    step.reach ??= Math.min(RECOVERY_REACH, Math.max(POSED_REACH_SHARE, hip.distanceTo(new Vector3().copy(ankle)) / (leg.upperLength + leg.lowerLength)))
    return step.reach + (POSED_REACH_SHARE - step.reach) * share
  }

  private bindAnchors(): Record<Foot, FootAnchor> {
    const anchor = (side: Foot): FootAnchor => {
      const ankle = this.legs.find(leg => leg.side === side)?.geometry.ankle ?? { x: 0, z: 0 }
      return { position: { x: ankle.x, y: this.pose.rig.footBaselineY ?? 0, z: ankle.z }, yaw: 0 }
    }
    return { left: anchor('left'), right: anchor('right') }
  }

  /**
   * Another writer carries the feet this frame and `plan` does not run: the contact weights take the weights the frame's
   * clips and switches ask for. Frozen, a contact a clip ducked just before library travel took her legs came back low at
   * the hand-back and pulled each leg IK target toward the clip's IK bones, up to 1 model unit in one frame (issue 463);
   * eased instead, a hand-back a frame after the walk took her legs still slid her heels 0.025.
   */
  hold(context: MMDFrameContext, input: Pick<FootContactInput, 'disabled' | 'contactDuck' | 'clips'>): void {
    // A fresh walk took over a foot still on its way.
    delete this.recoveries.left
    delete this.recoveries.right
    this.planner?.settle({ feet: this.samples(context.clean, input.clips), enabled: !input.disabled, duck: input.contactDuck })
  }

  /** Each foot as the planner reads it: where it last stood, and how much of it and its knee the frame's clips key. */
  private samples(clean: MMDCleanPose, clips: FootContactInput['clips']) {
    const sample = (side: Foot) => {
      const chain = this.pose.rig.legIk[side]
      let clipFootTrackWeight = 0
      let kneeTrackWeight = 0
      for (const [name, weight] of clean.clipWeights) {
        if (weight <= 0)
          continue
        for (const track of clips.get(name)?.tracks ?? []) {
          if (track.name === `.bones[${chain?.ikBone}].position`)
            clipFootTrackWeight += weight
          if (track.name === `.bones[${chain?.knee}].quaternion`)
            kneeTrackWeight += weight
        }
      }
      return {
        position: this.last[side],
        yaw: this.planted[side]?.yaw ?? 0,
        clipFootTrackWeight: Math.min(1, clipFootTrackWeight),
        kneeAnimated: kneeTrackWeight > 0,
        kneeTrackWeight: Math.min(1, kneeTrackWeight),
      }
    }
    return { left: sample('left'), right: sample('right') }
  }

  /**
   * Where the frame's clips put a leg IK bone, mesh-local: the end `seat` blends the goal from while contact is below 1.
   * Undefined at full contact, where it has no part in the goal, so a standing foot costs no matrix update.
   */
  private clipGoal({ side, chain, ik }: { readonly side: Foot, readonly chain: { readonly ikBoneIndex: number }, readonly ik: Object3D }, clean: MMDCleanPose, toMesh: Matrix4): Vector3 | undefined {
    if (!ik.parent || (this.result?.feet[side].c ?? 1) >= 1)
      return undefined
    ik.parent.updateWorldMatrix(true, false)
    return ik.parent.localToWorld(new Vector3().copy(clean.positions[chain.ikBoneIndex])).applyMatrix4(toMesh)
  }

  /**
   * Each settled standing leg as the planner checks its reach: the hip, mesh-local, without the pelvis translation the
   * torso stage already applied, as it stands now that her facing has turned it with the center, and the ankle target
   * `seat` gives a planted foot under its standing roll. A leg with no planted place, a step under way or starting this
   * frame, or a held pivot handing back is left out, because `seat` aims it elsewhere. Reads world matrices as they
   * are: the body applies her facing just before `plan`, which brings the center and every bone below it up to date.
   */
  private reachFrom(root: MMDRootPose, input: FootContactInput, base: MMDCleanPose, clean: MMDCleanPose): Partial<Record<Foot, PosedLeg>> {
    const toMesh = new Matrix4().copy(this.pose.mmd.mesh.matrixWorld).invert()
    const name = this.pose.rig.hipsTranslation.groove ?? this.pose.rig.hipsTranslation.center
    const translator = this.pose.bone(name)
    const index = name ? this.pose.indices.get(name) : undefined
    const applied = new Vector3()
    if (translator?.parent && index !== undefined) {
      applied.setFromMatrixPosition(translator.matrixWorld).applyMatrix4(toMesh)
      applied.sub(new Vector3().copy(base.positions[index]).applyMatrix4(translator.parent.matrixWorld).applyMatrix4(toMesh))
    }
    const starting = new Set<Foot>([...input.turnSteps, ...input.footSteps].map(step => step.foot))
    const reach: Partial<Record<Foot, PosedLeg>> = {}
    for (const leg of this.legs) {
      const planted = this.planted[leg.side]
      if (planted && !this.steps[leg.side] && !this.handBacks[leg.side] && !this.recoveries[leg.side] && !starting.has(leg.side))
        reach[leg.side] = { hip: new Vector3().setFromMatrixPosition(leg.hip.matrixWorld).applyMatrix4(toMesh).sub(applied), ankle: meshAnkleTarget(planted, this.standingRoll(leg.side, input.footPitch), root).position, clip: this.clipGoal(leg, clean, toMesh) }
    }
    return reach
  }

  /**
   * Lowers the pelvis, on the bone `plan` moved, so each settled standing leg reaches its ankle target from the hips as
   * every writer left them. Standing library acting poses the hips after `plan`, where `reachFrom` cannot see them; it
   * raised and turned a hip away from its planted foot until the leg stood past its length, and the heel lifted up to
   * 0.17 units while the drop cap still had room (issue 513). The extra drop joins the planner's one budget: the same
   * cap, eased back by its next step. It scales with the pelvis duck as `plan`'s offset does, so a clip that owns the
   * pelvis keeps it. Reads the hips from their world matrices, which the stages before this left current.
   */
  private lowerForPosedReach(input: FootContactInput, root: MMDRootPose, replaced: number, clean: MMDCleanPose): void {
    const name = this.pose.rig.hipsTranslation.groove ?? this.pose.rig.hipsTranslation.center
    const translator = this.pose.bone(name)
    // A clip that owns the pelvis keeps it, and the planner gets no drop it would show once the clip lets go.
    if (!translator || !this.planner || !this.result || !(input.duck > 0))
      return
    const restored = replaced * input.duck * this.result.drop
    // The planner tracks the full drop. Count the part the clip withheld as already planned,
    // or each frame adds it again and the pelvis sinks when the clip lets go.
    const withheld = (1 - input.duck) * this.result.drop
    const toMesh = new Matrix4().copy(this.pose.mmd.mesh.matrixWorld).invert()
    const legs: Partial<Record<Foot, PosedLeg>> = {}
    for (const leg of this.legs) {
      const planted = this.planted[leg.side]
      if (!planted || this.steps[leg.side] || this.handBacks[leg.side])
        continue
      const hip = new Vector3().setFromMatrixPosition(leg.hip.matrixWorld).applyMatrix4(toMesh)
      const recovery = this.recovery(leg.side, input.now)
      const reach = recovery ? this.recoveryReach(leg.side, hip, recovery.anchor.position, recovery.share) : undefined
      hip.y -= restored + withheld
      legs[leg.side] = recovery
        ? { hip, ankle: recovery.anchor.position, reach }
        : { hip, ankle: meshAnkleTarget(planted, this.standingRoll(leg.side, input.footPitch), root).position, clip: this.clipGoal(leg, clean, toMesh) }
    }
    const lower = restored + input.duck * this.planner.reachPosed(legs)
    if (!(lower > 0))
      return
    // Mesh down into the translator's parent frame, from the current matrices.
    const toParent = translator.parent ? new Matrix4().copy(translator.parent.matrixWorld).invert() : new Matrix4()
    translator.position.add(new Vector3(0, -lower, 0).applyMatrix3(new Matrix3().setFromMatrix4(toParent.multiply(this.pose.mmd.mesh.matrixWorld))))
    translator.updateWorldMatrix(false, true)
  }

  /**
   * Plans this frame's contacts and moves the pelvis by the planner's offset. The legs are seated on the planned targets
   * by `seat`, once every writer of the hips and trunk has run.
   */
  plan(context: MMDFrameContext, input: FootContactInput): void {
    if (!this.planner)
      return
    const { clean, dt } = context
    const root = input.root
    this.root = root
    const samples = this.samples(clean, input.clips)
    if (input.gait) {
      for (const side of sides) {
        const target = input.gait.feet[side].target
        this.planted[side] = { position: { ...target.position }, yaw: target.yaw }
        delete this.steps[side]
        delete this.handBacks[side]
        delete this.recoveries[side]
      }
      // The gait leaves facing on the root, so the hip yaw that turn steps track is zero again.
      this.plannedYaw = 0
      // The planner checks the legs' reach against the ankles the IK will be given, which the roll moves off the targets.
      const planted = this.anchors()
      this.planner.setAnchors(input.gait.walkForm
        ? { left: meshAnkleTarget(planted.left, input.gait.feet.left.roll, root), right: meshAnkleTarget(planted.right, input.gait.feet.right.roll, root) }
        : { left: toMeshAnchor(planted.left, root), right: toMeshAnchor(planted.right, root) })
    }
    const previous = this.result
    // `duck` is the body's `contactDuck`, from non-stance clip ownership only: a one-shot owning the root, a leg IK
    // or the lower body ducks it. A stance clip never does, even when it keys センター; it acts only through clipFootTrackWeight.
    this.result = this.planner.step({
      pelvisOffset: input.offset,
      feet: samples,
      enabled: !input.disabled,
      duck: input.contactDuck,
      // The gait's reach eases into the standing one with its weight: stepped at weight 0, it dropped the pelvis 0.008 L
      // in one frame at the end of every stop.
      ...input.gait?.walkForm ? { reach: STANDING_REACH_SHARE + (GAIT_REACH_SHARE - STANDING_REACH_SHARE) * input.gait.weight } : {},
      // Standing on the generated body, the reach also counts from the hips as her facing and trunk pose them to the
      // ankles as she stands. Natural's weight shift raises the hip over the carrying foot, and her facing turns both
      // hips and feet; counted only from the bind hips to the unturned anchors, that leg stood straighter than its IK
      // can reach once the standing library let go, and its ankle hung up to 0.07 units over its target (issue 472).
      // The gait keeps its own reach. While `libraryShare` is above 0, only `seat` checks it, from the hips the
      // library poses after this stage (issue 513).
      ...input.gait || (input.libraryShare ?? 0) > 0 ? {} : { reachFrom: this.reachFrom(root, input, input.translationBase ?? clean, clean) },
    }, dt)
    for (const leg of this.legs) {
      const contact = this.result.feet[leg.side]
      if (!input.gait && (!this.planted[leg.side] || (previous?.feet[leg.side].c === 0 && contact.c > 0)))
        this.planted[leg.side] = toGroundAnchor(contact.anchor, root)
    }
    for (const step of input.turnSteps) {
      this.plannedYaw += step.yaw
      const left = this.planted.left ?? toGroundAnchor(this.result.feet.left.anchor, root)
      const right = this.planted.right ?? toGroundAnchor(this.result.feet.right.anchor, root)
      const anchor = step.foot === 'left' ? left : right
      const [arc] = planFootSteps([{ foot: step.foot, yawDelta: root.yaw + this.plannedYaw - anchor.yaw, duration: step.duration }], { left, right }, { x: root.x, y: 0, z: root.z })
      this.steps[step.foot] = { start: step.startTime, arc }
    }
    // A re-plant without a placement turns the foot about the root like a turn step, to `yaw` from the standing angle;
    // one with a placement sets it down at that offset from its standing place. Neither changes the facing the turn
    // steps keep (`plannedYaw`).
    for (const step of input.footSteps) {
      const left = this.planted.left ?? toGroundAnchor(this.result.feet.left.anchor, root)
      const right = this.planted.right ?? toGroundAnchor(this.result.feet.right.anchor, root)
      const anchor = step.foot === 'left' ? left : right
      if (step.offset) {
        this.steps[step.foot] = { start: step.startTime, arc: planFootPlacement(anchor, this.standingPlace(step.foot, step.offset, step.yaw, root), step.duration, step.lift) }
        continue
      }
      const [arc] = planFootSteps([{ foot: step.foot, yawDelta: root.yaw + this.plannedYaw + step.yaw - anchor.yaw, duration: step.duration }], { left, right }, { x: root.x, y: 0, z: root.z }, step.lift)
      this.steps[step.foot] = { start: step.startTime, arc }
    }
    const offset = new Vector3().copy(input.offset).lerp(this.result.pelvisOffset, input.duck)
    this.pose.translate(this.pose.rig.hipsTranslation.groove ?? this.pose.rig.hipsTranslation.center, input.translationBase ?? clean, offset)
    this.pending = { context, input, samples }
  }

  /**
   * Seats each leg on the target `plan` set this frame: seeds the knee and aims the leg from the hips as the frame's
   * other stages left them, then writes the leg IK goal. The hips must be final first: standing library acting moves and
   * turns them after the plan, and a leg seeded from the planned hips left CCD stuck up to 0.17 model units off a
   * reachable ankle target (issue 448). Does nothing on a frame without a plan; a plan from an earlier frame is dropped.
   *
   * `replaced` is the share of the pelvis translation `plan` wrote that a later writer replaced on the same bone: the
   * standing library moves the center from the clean pose, which on a rig without a groove bone is the bone `plan`
   * lowered. That share of the drop is restored before the legs are seated.
   */
  seat(context: MMDFrameContext, replaced = 0): void {
    const pending = this.pending
    this.pending = null
    if (!pending || pending.context !== context || !this.result)
      return
    const { context: { clean, mmd }, input, samples } = pending
    const root = input.root
    if (!input.gait && !input.disabled)
      this.lowerForPosedReach(input, root, replaced, clean)
    // Both legs keep one seed until the last foot stands: the pose the walk left has eased out by then.
    const recovering = this.recovering
    for (const leg of this.legs) {
      const { side, chain, ik, knee } = leg
      const contact = this.result.feet[side]
      const step = this.steps[side]
      if (step) {
        // A step lifts the foot off the pivot it was handed back on.
        delete this.handBacks[side]
        delete this.recoveries[side]
        const at = step.arc.sample(input.now - step.start)
        this.planted[side] = step.from ? toGroundAnchor(toMeshAnchor(at, step.from), root) : at
        if (input.now - step.start >= step.arc.duration)
          delete this.steps[side]
      }
      const roll = input.gait ? input.gait.feet[side].roll : this.standingRoll(side, input.footPitch)
      const recovery = this.recovery(side, input.now)
      if (!recovery)
        delete this.recoveries[side]
      // A recovering foot is placed by its ankle, so it is held about that, with the turn its step has reached.
      const handBack = recovery
        ? { ...recovery, pivot: new Vector3().copy(recovery.anchor.position), point: new Vector3() }
        : input.gait ? null : this.handBack(side, input.now, roll, root)
      this.pivots[side] = !input.gait && roll?.pivot === 'ball' ? 'ball' : 'flat'
      const ground = this.planted[side] ?? toGroundAnchor(contact.anchor, root)
      let anchor = handBack?.anchor ?? meshAnkleTarget(ground, roll, root)
      this.targets[side] = anchor
      this.carrying[side] = !input.disabled && contact.c >= 1 && (input.gait ? input.gait.feet[side].planted : !this.steps[side] && (!recovery || !(recovery.share > 0)))
      if (input.disabled) {
        mmd.ikSolver.setEnabled(chain.ikBoneIndex, false)
        continue
      }
      if (contact.c <= 0)
        continue
      // updateAnimation may have disabled this chain through a VMD property track.
      mmd.ikSolver.setEnabled(chain.ikBoneIndex, true)
      const kneeIndex = this.pose.indices.get(knee.name)
      const kneeWeight = samples[side].kneeTrackWeight
      if (kneeIndex !== undefined && kneeWeight < 1 && (!samples[side].kneeAnimated || contact.c >= 1)) {
        const hipIndex = this.pose.indices.get(leg.hip.name)
        // A recovering leg starts from the pose the walk left, which is still easing out: seeded from the clip's, the thigh
        // turned about its own length by up to 8.6 degrees in the pickup's frame.
        const seed = recovering ? input.translationBase ?? clean : clean
        if (hipIndex !== undefined)
          leg.hip.quaternion.copy(seed.quaternions[hipIndex])
        leg.hip.updateWorldMatrix(true, true)
        // Seed CCD on the correct side of the straight-chain singularity. The
        // planner's minimum bend also needs the geometric flexion: a 4-degree
        // seed alone converges too slowly on near-straight 40-iteration PMX legs.
        const distance = this.pose.localPosition(leg.hip).distanceTo(new Vector3().copy(anchor.position))
        const cosine = (distance ** 2 - leg.upperLength ** 2 - leg.lowerLength ** 2) / (2 * leg.upperLength * leg.lowerLength)
        const flexion = this.pose.rig.kneeBendSign * Math.acos(Math.max(-1, Math.min(1, cosine))) - leg.restBend
        const bend = this.pose.rig.kneeBendSign * Math.max(Math.abs(contact.kneePreBend), Math.abs(flexion))
        const limit = chain.kneeLimit
        const pitch = limit ? Math.max(limit.min[0], Math.min(limit.max[0], bend)) : bend
        // A newly weighted knee track is still almost straight, so CCD still needs
        // the planted seed. Hand it back continuously with the track's weight;
        // a fully weighted clip keeps its original bend plane and solved pose.
        if (seed !== clean)
          this.bendFrom(leg, seed.quaternions[kneeIndex], distance)
        else
          knee.quaternion.copy(samples[side].kneeAnimated ? leg.bindKnee : clean.quaternions[kneeIndex]).multiply(new Quaternion().setFromEuler(new Euler(pitch, 0, 0)))
        if (samples[side].kneeAnimated)
          knee.quaternion.slerp(clean.quaternions[kneeIndex], kneeWeight)
        knee.updateWorldMatrix(true, true)
        const hipWorld = leg.hip.getWorldPosition(new Vector3())
        const from = leg.ankle.getWorldPosition(new Vector3()).sub(hipWorld).normalize()
        const to = mmd.mesh.localToWorld(new Vector3().copy(anchor.position)).sub(hipWorld).normalize()
        const parent = leg.hip.parent?.getWorldQuaternion(new Quaternion()) ?? new Quaternion()
        const align = new Quaternion().setFromUnitVectors(from, to)
        align.slerp(new Quaternion(), kneeWeight)
        const local = parent.clone().invert().multiply(align).multiply(parent)
        leg.hip.quaternion.premultiply(local)
        leg.hip.updateWorldMatrix(false, true)
        // Handed back, the leg twists about its hip-to-ankle line so the foot keeps the held roll, easing to its own.
        // The ankle then moves so the held point stays under the turn the foot will take, not last frame's.
        if (handBack && leg.contacts) {
          const turnAbout = (axis: Vector3, angle: number) => {
            leg.hip.quaternion.premultiply(parent.clone().invert().multiply(new Quaternion().setFromAxisAngle(axis, angle)).multiply(parent))
            leg.hip.updateWorldMatrix(false, true)
          }
          const axis = leg.ankle.getWorldPosition(new Vector3()).sub(hipWorld).normalize()
          const mesh = mmd.mesh.getWorldQuaternion(new Quaternion())
          const aim = leg.contacts.ball.clone().applyQuaternion(mesh.clone().multiply(handBack.turn)).normalize()
          turnAbout(axis, this.heldRollTwist(leg.ankle, axis, leg.contacts.ball, aim, mesh.clone().multiply(handBack.turn)) * (1 - handBack.share))
          const seated = mesh.invert().multiply(seatFoot(leg.ankle.getWorldQuaternion(new Quaternion()), leg.contacts.ball, aim))
          const offset = handBack.point.clone().applyQuaternion(seated)
          anchor = { position: { x: handBack.pivot.x - offset.x, y: handBack.pivot.y - offset.y, z: handBack.pivot.z - offset.z }, yaw: anchor.yaw }
          this.targets[side] = anchor
          const reached = leg.ankle.getWorldPosition(new Vector3()).sub(hipWorld).normalize()
          const wanted = mmd.mesh.localToWorld(new Vector3().copy(anchor.position)).sub(hipWorld).normalize()
          const reaim = new Vector3().crossVectors(reached, wanted)
          if (reaim.lengthSq() > 0)
            turnAbout(reaim.normalize(), reached.angleTo(wanted))
        }
      }
      ik.parent?.updateWorldMatrix(true, false)
      const planted = mmd.mesh.localToWorld(new Vector3().copy(anchor.position))
      ik.parent?.worldToLocal(planted)
      ik.position.copy(clean.positions[chain.ikBoneIndex]).lerp(planted, contact.c)
      const parent = ik.parent?.getWorldQuaternion(new Quaternion()) ?? new Quaternion()
      const worldYaw = mmd.mesh.getWorldQuaternion(new Quaternion())
      if (handBack) {
        worldYaw.multiply(handBack.turn)
      }
      else {
        worldYaw.multiply(new Quaternion().setFromAxisAngle(this.pose.up, anchor.yaw))
        // Pitch about the foot's lateral axis after its yaw; positive lifts the toes (+Z forward toward +Y up).
        if (roll && roll.pitch !== 0)
          worldYaw.multiply(new Quaternion().setFromAxisAngle(FOOT_LATERAL, roll.pitch))
      }
      ik.quaternion.copy(clean.quaternions[chain.ikBoneIndex]).slerp(parent.invert().multiply(worldYaw), contact.c)
      ik.updateWorldMatrix(false, true)
    }
  }

  /** Bends `leg`'s knee from the local turn `from`, about its own hinge, until the ankle stands `distance` from the hip. */
  private bendFrom(leg: MMDFootContact['legs'][number], from: Quaternion, distance: number): void {
    const { hip, knee, ankle } = leg
    knee.quaternion.copy(from)
    // The bend is close to a pure hinge turn, so a few secant steps settle it.
    const span = (angle: number) => {
      knee.quaternion.copy(from).multiply(new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), angle))
      knee.updateWorldMatrix(false, true)
      return this.pose.localPosition(ankle).distanceTo(this.pose.localPosition(hip))
    }
    let angle = 0
    let error = span(0) - distance
    let step = this.pose.rig.kneeBendSign * (error > 0 ? 0.02 : -0.02)
    for (let i = 0; i < 8 && Math.abs(error) > 1e-6; i++) {
      const next = span(angle + step) - distance
      const slope = (next - error) / step
      angle += step
      error = next
      if (Math.abs(slope) < 1e-6)
        break
      step = Math.max(-0.5, Math.min(0.5, -error / slope))
    }
  }

  /**
   * The ground anchor `offset` model units from the foot's standing place, in the standing frame (x toward her left, z
   * forward), turned `yaw` from the standing angle: the bind ankle beside the root, both turned with the facing the turn
   * steps keep, as `planFootSteps` turns a foot about the root.
   */
  private standingPlace(side: Foot, offset: { readonly x: number, readonly z: number }, yaw: number, root: MMDRootPose): FootAnchor {
    const bind = this.bindAnchors()[side]
    const cos = Math.cos(this.plannedYaw)
    const sin = Math.sin(this.plannedYaw)
    const x = bind.position.x + offset.x
    const z = bind.position.z + offset.z
    return toGroundAnchor({ position: { x: cos * x + sin * z, y: bind.position.y, z: -sin * x + cos * z }, yaw: this.plannedYaw + yaw }, root)
  }

  /**
   * A foot handed back on a held pivot this frame: the eased share of the hand-back, the leg IK bone's mesh-local turn
   * from the foot's held turn to its own yaw and pitch, the pivot (mesh-local) and the held point (the ankle's frame),
   * and the ankle target that keeps the pivot where it stands under the ankle's last measured turn. `seat` moves that
   * target under the turn the foot will take once the leg is seeded. Null once the hand-back has ended, when the foot is
   * planted where its own roll stands it.
   */
  private handBack(side: Foot, now: number, own: LocomotionFoot['roll'] | undefined, root: MMDRootPose): { share: number, turn: Quaternion, anchor: FootAnchor, pivot: Vector3, point: Vector3 } | null {
    const hold = this.handBacks[side]
    if (!hold)
      return null
    hold.start ??= now
    const progress = Math.min(1, (now - hold.start) / hold.seconds)
    const share = progress * progress * (3 - 2 * progress)
    const yaw = (this.planted[side]?.yaw ?? hold.ground.yaw) - root.yaw
    const turn = new Quaternion().setFromAxisAngle(this.pose.up, yaw)
    if (own && own.pitch !== 0)
      turn.multiply(new Quaternion().setFromAxisAngle(FOOT_LATERAL, own.pitch))
    turn.slerp(hold.turn, 1 - share)
    const pivot = toMeshAnchor(hold.ground, root).position
    const offset = this.scratch.copy(hold.point).applyQuaternion(this.lastTurn[side])
    const anchor: FootAnchor = { position: { x: pivot.x - offset.x, y: pivot.y - offset.y, z: pivot.z - offset.z }, yaw }
    if (progress >= 1) {
      // The foot stands here on its own roll from now on.
      delete this.handBacks[side]
      const [forward, up] = own?.ankleOffset ?? [0, 0]
      const flat = { x: anchor.position.x - Math.sin(anchor.yaw) * forward, y: anchor.position.y - up, z: anchor.position.z - Math.cos(anchor.yaw) * forward }
      this.planted[side] = toGroundAnchor({ position: flat, yaw: anchor.yaw }, root)
    }
    return { share, turn, anchor, pivot: new Vector3().copy(pivot), point: hold.point }
  }

  /**
   * The turn about the hip-to-ankle `axis` (world), radians, that gives the seeded leg's foot the roll of `held` (world)
   * about its toe line, once the toe IK has aimed the toe at `aim`. The toe IK cannot set that roll, so it follows the
   * leg's twist; a twist of a few degrees changes it in proportion, so one secant step solves it.
   */
  private heldRollTwist(ankle: Bone, axis: Vector3, toe: Vector3, aim: Vector3, held: Quaternion): number {
    const seeded = ankle.getWorldQuaternion(new Quaternion())
    const roll = (twist: number): number => {
      const left = held.clone().multiply(seatFoot(new Quaternion().setFromAxisAngle(axis, twist).multiply(seeded), toe, aim).invert())
      if (left.w < 0)
        left.set(-left.x, -left.y, -left.z, -left.w)
      return 2 * Math.atan2(new Vector3(left.x, left.y, left.z).dot(aim), left.w)
    }
    const step = 0.01
    const at = roll(0)
    const slope = (roll(step) - at) / step
    return Math.abs(slope) > 1e-6 ? -at / slope : 0
  }

  /** A standing foot's roll about its ball for the performer's toe-down pitch; undefined while the foot stays flat. */
  private standingRoll(side: Foot, pitches: Readonly<Record<Foot, number>> | undefined): LocomotionFoot['roll'] | undefined {
    const pitch = pitches?.[side] ?? 0
    const geometry = pitch < 0 ? this.rollGeometry : null
    return geometry ? ballRoll(geometry[side], pitch) : undefined
  }

  /** The pivot of each standing foot's last applied roll: `ball` while the performer pitches it, `flat` otherwise. */
  get standingPivots(): Readonly<Record<Foot, MMDFootPivot>> {
    return this.pivots
  }

  /**
   * Read after the real IK, grants, and physics, never the commanded IK target. `skate` is the largest horizontal
   * world movement of a solved ankle that carried weight in both this frame and the previous one; it should be 0.
   * `skateContact` is the same for each foot's contact point under this frame's `pivot` kind (flat when omitted): the
   * rig's heel or ball point, placed with this frame's and the previous frame's ankle matrix. A flat foot's contact point
   * is its ankle, so it reads `skate`'s own distance; so does a foot whose rig has no toe bone, whatever the kind.
   */
  measure(pivot: Partial<Record<Foot, MMDFootPivot>> = {}, dt = 0) {
    let errorL = 0
    let errorR = 0
    let contact = 0
    let skate = 0
    let skateContact = 0
    for (const leg of this.legs) {
      const world = leg.ankle.getWorldPosition(new Vector3())
      const before = this.carried[leg.side]
      if (this.carrying[leg.side]) {
        if (before) {
          const step = Math.hypot(world.x - before.position.x, world.z - before.position.z)
          skate = Math.max(skate, step)
          const kind = pivot[leg.side] ?? 'flat'
          const point = kind === 'flat' ? null : leg.contacts?.[kind]
          if (!point) {
            skateContact = Math.max(skateContact, step)
          }
          else {
            const now = point.clone().applyMatrix4(leg.ankle.matrixWorld)
            const then = point.clone().applyMatrix4(before.matrix)
            skateContact = Math.max(skateContact, Math.hypot(now.x - then.x, now.z - then.z))
          }
        }
        this.carried[leg.side] = { position: world, matrix: leg.ankle.matrixWorld.clone() }
      }
      else {
        delete this.carried[leg.side]
      }
      const solved = this.pose.localPosition(leg.ankle)
      if (dt > 0)
        this.speed[leg.side].copy(solved).sub(this.last[leg.side]).divideScalar(dt)
      this.last[leg.side].copy(solved)
      // `localPosition` brought both world matrices up to date; read them without another update.
      this.pose.mmd.mesh.matrixWorld.decompose(this.scratch, this.meshQuat, this.scale)
      leg.ankle.matrixWorld.decompose(this.scratch, this.ankleQuat, this.scale)
      this.lastTurn[leg.side].copy(this.meshQuat.invert().multiply(this.ankleQuat))
      this.lastYaw[leg.side] = this.yawEuler.setFromQuaternion(this.lastTurn[leg.side], 'YXZ').y
      const target = this.targets[leg.side]
      const error = target ? solved.distanceTo(new Vector3().copy(target.position)) : 0
      if (leg.side === 'left')
        errorL = error
      else
        errorR = error
      contact += this.result?.feet[leg.side].c ?? 0
    }
    return { maxError: Math.max(errorL, errorR), errorL, errorR, contact: this.legs.length ? contact / this.legs.length : 0, skate, skateContact }
  }
}
