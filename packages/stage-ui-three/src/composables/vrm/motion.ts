import type { VRMCore } from '@pixiv/three-vrm-core'
import type { ContactPivot, LibraryActBody, LibraryActReading, LibraryActRequest, LibraryRig, LibrarySpeech, LibraryStyle, RigPose, StageTravel, StageTravelFrame, StageTravelMeasure, StageTravelRequest, TravelStatus } from '@proj-airi/motion-driver-humanoid/library'
import type { Foot, MotionLibrary, Vec3 } from '@proj-airi/motion-library'
import type { AnimationClip, AnimationMixer, Object3D } from 'three'

import type { VRMMotionFailure, VRMMotionMode, VRMMotionStatus } from '../../stores/vrm-motion'
import type { VRMArmsMeasurement, VRMArmSprings } from './arms'

import { errorMessageFrom } from '@moeru/std'
import { buildLibraryRig, createContactMeter, createRigSolver, createStageTravel, DEFAULT_STYLE, emptyActReading, FACE_SETTLE_SECONDS, facingTurnPending, heldPivots, LIBRARY_ARM_HANG, readLibraryActs, remainingSpeech, restingLibraryPose, travelStatus } from '@proj-airi/motion-driver-humanoid/library'
import { LIBRARY_BONES, loadMotionLibrary, slerp } from '@proj-airi/motion-library'
import { MathUtils, Quaternion, Vector3 } from 'three'

import { loadIdleClip, reAnchorRootPositionTrack } from './animation'
import { VRMArms } from './arms'
import { applyVRMLibraryPose, facingFlip, readVRMLibraryRest, vrmToLibrary } from './library'
import { measureVRMSoleReserve } from './sole-reserve'

/** How far along her gaze the look-at aims while her eyes lead toward a new goal, in leg lengths. */
const EYE_LEAD_LEGS = 3
/** Seconds over which the pose a placement took her in gives way to standing. */
const LEAVE_SECONDS = 0.5

export interface VRMMotionOptions {
  /** Loads the motion library for Natural. Tests pass a failing loader to stand in for an unavailable library. */
  loadLibrary?: () => Promise<MotionLibrary>
  /** Loads the idle clip for the animation mode. */
  loadIdle?: (vrm: VRMCore) => Promise<AnimationClip>
  /** The model's spring bones, which the arm measurement reads for her head colliders and cloth; null or absent without. */
  springs?: VRMArmSprings | null
}

/** What the library performer plays under Natural, as the stage diagnostics show it (`library`); it owns her whole pose. */
export type VRMLibraryReading = { share: number, rest: string, looking: boolean } & LibraryActReading

/** What the travel of the last Natural frame left: her root on the stage, the gait mode and her leg length. */
export interface VRMTravelState {
  /** Root x in model units along the stage's x, where library +X points. */
  rootX: number
  mode: StageTravelFrame['mode']
  legLength: number
}

/**
 * What the stage host reads of her travel each frame: her root and gait, whether she may walk, the rig's travel status,
 * and `takeMeasure`, which
 * returns her measured travel and starts a new skate peak window, so the host calls it only when it publishes.
 */
export type VRMTravelReport = VRMTravelState & {
  walks: boolean
  travel: TravelStatus | null
  takeMeasure: () => StageTravelMeasure | null
  /** Measures her arms on the skeleton as last drawn (`VRMMotion.takeArms`); call only when publishing. */
  takeArms: () => VRMArmsMeasurement | null
  library: () => VRMLibraryReading | null
}

const NO_TRAVEL: StageTravelRequest = { goal: null, facing: null }
const footPoint = new Vector3()

/**
 * The one writer of a VRM's normalized humanoid pose. It plays the chosen mode: Natural through the shared library
 * performer and the rig calibrated when the model loaded, or the library idle on the animation mixer. A mode switch
 * releases the old one first: the mixer stops, the performer and its foot anchors are dropped, and the pose returns to
 * rest. When a mode cannot load, the model holds a safe standing pose and the status says why, until a retry or another
 * mode succeeds. Expressions, look-at, constraints and spring bones keep running after it in the frame.
 *
 * Natural carries her root on `vrm.scene`: the travel's root moves and turns that node inside the model group, and the
 * pose is written relative to it. Without a stage host the root stays where she stands, so the window shows her as
 * before; on the desktop stage the host's goals walk her across the stage.
 *
 * Under Natural the same performer also takes directed acts (`act`), touch reactions, ordinary attention (`look`, which
 * turns the head while the model's look-at keeps the eyes), her speech's stresses (`speak`, which it times beats to) and
 * the model's optional style. Animation mode ignores them.
 */
export class VRMMotion {
  /** The calibrated rig; null when the model lacks hips, so Natural cannot pose it. */
  readonly rig: LibraryRig | null
  /** Whether the library may walk the rig, or why not; null without a rig. */
  readonly travelStatus: TravelStatus | null
  /** How far below her standing mesh her soles may draw as she walks (`measureVRMSoleReserve`), read at rest on load. */
  readonly soleReserve: number
  /** Called whenever the status changes. The component that shows the model sets it, again when it reuses a cached one. */
  onStatus?: (status: Omit<VRMMotionStatus, 'modelId'>) => void
  private mode: VRMMotionMode | null = null
  private state: VRMMotionStatus['state'] = 'loading'
  private failure: VRMMotionFailure | null = null
  private travel: StageTravel | null = null
  private travelState: VRMTravelState | null = null
  /** Where the travel's x 0 stands on the stage, in model units: a placement of her standing moves it, not her performer. */
  private originX = 0
  /** Seconds since a placement while she still stands from one; null once she has stepped, or before the first. */
  private placedSeconds: number | null = null
  /** The goal and facing the next Natural frame walks to; the stage host sets it, the classic window never does. */
  private travelRequest: StageTravelRequest = NO_TRAVEL
  private safePose: RigPose | null = null
  private request = 0
  private actSeq = 0
  private act: LibraryActRequest | null = null
  /** Where her attention goes, a world point; converted into the performer's frame each frame as her root moves. */
  private lookPoint: Vector3 | null = null
  private returning = false
  private speechSeq = 0
  private speech: LibrarySpeech | null = null
  /** Seconds of frames this motion has run, and that clock when `speech` was measured. */
  private clock = 0
  private speechAt = 0
  private style: LibraryStyle = DEFAULT_STYLE
  /** The last Natural frame, for `measure`; null outside Natural. */
  private frame: StageTravelFrame | null = null
  /** Seconds she has rested without a goal, for the arrival turn she has still to make. */
  private restSeconds = 0
  /** Her planted feet on the final skeleton, measured as MMD's are. */
  private readonly meter = createContactMeter()
  /** Each foot's raw bone with its heel and ball as the solver holds them, in that bone's frame; empty on a rig the library cannot walk. */
  private readonly feet: { foot: Foot, node: Object3D, points: Record<ContactPivot, Vector3> }[] = []
  private readonly feetNames: Foot[] = []
  private feetMeasure: StageTravelMeasure['feet'] | null = null
  private skatePeak = 0
  /** The performer's acting as of the last Natural frame; it keeps the last interruption between snapshots. */
  private readonly acts = emptyActReading()
  /** The pose the last Natural frame drew, relative to her root. */
  private drawn: RigPose | null = null
  /** The pose a placement took her in `age` seconds ago, which still eases out. */
  private leaving: { pose: RigPose, age: number } | null = null
  private readonly arms: VRMArms
  private readonly loadLibrary: () => Promise<MotionLibrary>
  private readonly loadIdle: (vrm: VRMCore) => Promise<AnimationClip>

  constructor(private readonly vrm: VRMCore, private readonly mixer: AnimationMixer, options: VRMMotionOptions = {}) {
    this.loadLibrary = options.loadLibrary ?? loadMotionLibrary
    this.loadIdle = options.loadIdle ?? loadIdleClip
    let rig: LibraryRig | null = null
    this.arms = new VRMArms(vrm, options.springs ?? null)
    try {
      const rest = readVRMLibraryRest(vrm)
      // Her body, measured once from the skinned mesh, keeps her arms clear of her hips and rigid clothing.
      rig = buildLibraryRig({ ...rest, body: this.arms.libraryBody(rest.joints) })
    }
    catch {
      // three-vrm requires hips on every humanoid, so this is a malformed file; the status reports it.
    }
    this.rig = rig
    this.travelStatus = rig ? travelStatus(rig.travel) : null
    // `readVRMLibraryRest` left the normalized pose at rest; the raw bones the meshes skin to follow it on update.
    vrm.humanoid.update()
    vrm.scene.updateMatrixWorld(true)
    const feet = [vrm.humanoid.getRawBoneNode('leftFoot'), vrm.humanoid.getRawBoneNode('rightFoot')].filter(foot => foot !== null)
    this.soleReserve = measureVRMSoleReserve(vrm.scene, feet)
    if (rig)
      this.safePose = createRigSolver(rig).solve(restingLibraryPose(), 0).pose
    if (rig?.travel.available)
      this.bindFeet(rig)
  }

  get status(): Omit<VRMMotionStatus, 'modelId'> {
    return { mode: this.mode ?? 'natural', state: this.state, failure: this.failure, travel: this.travelStatus }
  }

  /** Plays `mode`, releasing the current one. Loading the same mode again is a retry. Never rejects. */
  async setMode(mode: VRMMotionMode): Promise<void> {
    const request = ++this.request
    this.release()
    this.mode = mode
    this.setState('loading', null)
    try {
      if (mode === 'natural') {
        if (!this.rig) {
          this.setState('failed', { reason: 'rig' })
          return
        }
        const library = await this.loadLibrary()
        if (request !== this.request)
          return
        // The performer refuses a library without its rest loop, which is the invalid case that matters here.
        this.travel = createStageTravel({ library, rig: this.rig, seed: 1, style: this.style })
        this.originX = this.travelState?.rootX ?? 0
        this.ageSpeech()
      }
      else {
        const clip = await this.loadIdle(this.vrm)
        if (request !== this.request)
          return
        this.vrm.humanoid.resetNormalizedPose()
        reAnchorRootPositionTrack(clip, this.vrm)
        this.mixer.clipAction(clip).play()
      }
      this.setState('ready', null)
    }
    catch (error) {
      if (request === this.request) {
        // A failed dynamic import is a TypeError in every browser; the loader's own refusals are MotionLibraryError.
        const reason = error instanceof TypeError ? 'unreachable' : 'library'
        this.setState('failed', { reason, message: errorMessageFrom(error) ?? 'The motion library did not load.' })
      }
    }
  }

  /** Loads the current mode again. After an `unreachable` failure the host must reload the page instead. */
  retry(): Promise<void> {
    return this.setMode(this.mode ?? 'natural')
  }

  /**
   * Asks Natural for a directed act or a touch reaction; false when Natural is not playing, so the host can fall back. A
   * newer request takes over from the one playing.
   */
  perform(act: LibraryActBody): boolean {
    if (!this.travel || this.state !== 'ready')
      return false
    this.act = { ...act, seq: ++this.actSeq } as LibraryActRequest
    return true
  }

  /**
   * Seconds her first sound should wait for a beat to prepare the first of `stresses` it acts, each `in` seconds after
   * that sound, within `allowance`; 0 when Natural is not playing.
   */
  speechLead(stresses: readonly { in: number, strength: number }[], allowance: number): number {
    return this.travel && this.state === 'ready' ? this.travel.speechLead(stresses, allowance) : 0
  }

  /** The stresses of her speech still to come, seconds from now; null when she has nothing more to say. */
  speak(stresses: readonly { in: number, strength: number }[] | null): void {
    this.speech = stresses ? { seq: ++this.speechSeq, accents: stresses } : null
    this.speechAt = this.clock
  }

  /** Speech stopped early: no more beats, and one that plays eases out from where it is. */
  cancelSpeech(): void {
    this.speech = null
    this.travel?.cancelSpeech()
  }

  /** Where her attention goes, a world point, or null to look ahead. The model's look-at aims the eyes at the same point. */
  look(point: Vector3 | null): void {
    this.lookPoint = point ? (this.lookPoint ?? point.clone()).copy(point) : null
  }

  /**
   * A world point in the performer's frame, in leg lengths, wherever her root has walked: where she looks or waves. Null
   * without a calibrated rig.
   */
  toLibrary(point: Vector3): Vec3 | null {
    if (!this.rig)
      return null
    // `vrm.scene` stands on her root, turned as drawn: turn and move its frame into the performer's, which `originX` does
    // not shift.
    const [x, y, z] = vrmToLibrary(this.vrm, point, this.rig.legLength)
    const root = this.travel?.root ?? { x: 0, z: 0 }
    const cos = Math.cos(this.vrm.scene.rotation.y)
    const sin = Math.sin(this.vrm.scene.rotation.y)
    return [root.x / this.rig.legLength + cos * x + sin * z, y, root.z / this.rig.legLength - sin * x + cos * z]
  }

  /** The model's optional style; the default is its calibration. Kept across mode switches. */
  setStyle(style: LibraryStyle): void {
    this.style = style
    this.travel?.setStyle(style)
  }

  /** Writes this frame's pose. Call before `vrm.humanoid.update()`. */
  update(delta: number): void {
    this.clock += delta
    if (this.state === 'ready' && this.mode === 'animation') {
      this.mixer.update(delta)
      return
    }
    if (this.state === 'ready' && this.travel) {
      const target = this.lookPoint && this.toLibrary(this.lookPoint)
      const request = this.travelRequest
      const goal = request.goal && { ...request.goal, x: request.goal.x - this.originX }
      // Placed, she settles before she turns to face, as after an arrival.
      const settling = this.placedSeconds !== null && this.placedSeconds < FACE_SETTLE_SECONDS
      const frame = this.travel.step(delta, { act: this.act, look: target && { target }, speech: this.speech }, { ...request, goal, facing: settling ? null : request.facing })
      // The performer took the act on this frame; a performer a placement makes anew must not hear it again.
      this.act = null
      this.frame = frame
      this.restSeconds = request.goal === null && frame.mode === 'idle' ? this.restSeconds + delta : 0
      if (this.placedSeconds !== null)
        this.placedSeconds = frame.mode === 'idle' ? this.placedSeconds + delta : null
      this.drawn = this.easeLeaving(delta, frame.pose)
      const root = this.stageRoot(this.travel)
      this.placeRoot(root)
      this.travelState = { rootX: root.x, mode: frame.mode, legLength: this.travel.legLength }
      this.returning = frame.performer.attention.returning
      readLibraryActs(this.acts, frame.performer)
      applyVRMLibraryPose(this.vrm, this.drawn)
      return
    }
    // Loading or failed: a calm standing pose instead of the T-pose, so the model stays visible and usable.
    if (this.safePose)
      applyVRMLibraryPose(this.vrm, this.safePose)
  }

  /**
   * Measures her planted feet on the final skeleton. Call once a frame after `vrm.humanoid.update()`, which moves the
   * raw bones the renderer draws; outside Natural, or while the pose a placement took her in eases out, it measures
   * nothing.
   */
  measure(): void {
    const contacts = this.state === 'ready' && !this.leaving ? this.frame?.performer.pose.contacts : undefined
    if (!contacts || this.feet.length === 0) {
      this.meter.clear()
      this.feetMeasure = null
      return
    }
    this.feetMeasure = this.meter.measure(contacts, this.feetNames, (foot, pivot) => {
      const entry = this.feet.find(candidate => candidate.foot === foot)!
      return entry.node.localToWorld(footPoint.copy(entry.points[pivot])).toArray()
    })
    this.skatePeak = Math.max(this.skatePeak, this.feetMeasure.skate)
  }

  /**
   * Her matched travel as `measure` last read it, in model units, and starts a new window for its skate peak; null
   * outside Natural, before a measured frame or while the pose a placement took her in eases out. Under Natural
   * the travel supplies her whole pose, so `weight` is 1, and the mode reads `turning` while she rests short of the facing
   * she still turns to, as MMD's does.
   */
  takeMeasure(): StageTravelMeasure | null {
    const frame = this.frame
    const feet = this.feetMeasure
    if (this.state !== 'ready' || !this.travel || !frame || !feet)
      return null
    const skatePeak = this.skatePeak
    this.skatePeak = 0
    const root = this.stageRoot(this.travel)
    const attention = frame.performer.attention
    const turning = frame.mode === 'idle' && this.travelRequest.goal === null && facingTurnPending(root.yaw, this.travelRequest.facing, this.restSeconds)
    return {
      mode: turning ? 'turning' : frame.mode,
      root: { x: root.x, z: root.z, yaw: root.yaw },
      speed: frame.speed,
      weight: 1,
      feet,
      skatePeak,
      attention: { looking: attention.looking, leading: attention.leading, eyeYawDeg: attention.eyes.yaw * 180 / Math.PI, headYawDeg: attention.head.yaw * 180 / Math.PI },
    }
  }

  /**
   * Her arms measured against her body on the skeleton as last drawn (`VRMArms`), in model units; null while loading or
   * failed, or when the model gives no body to measure. It builds the body model on its first call, so call it only when
   * diagnostics are published.
   */
  takeArms(): VRMArmsMeasurement | null {
    if (this.state !== 'ready')
      return null
    const arms = this.rig?.arms
    const hangRad = arms ? Math.max(arms.clear, arms.hang + this.style.armCarry * Math.PI / 180) : LIBRARY_ARM_HANG
    return this.arms.measure({ animation: this.mode === 'animation', hangRad })
  }

  /** What the library plays and the last act it cut short; null outside Natural or before its first frame. */
  get library(): VRMLibraryReading | null {
    const frame = this.frame
    if (this.state !== 'ready' || this.mode === 'animation' || !frame)
      return null
    return { share: 1, rest: frame.performer.travel.id, looking: frame.performer.attention.looking, ...this.acts, actGroups: this.acts.actGroups && [...this.acts.actGroups] }
  }

  /** The stage host's goal and facing for the next Natural frames; `null` stops her where she stands. */
  setTravel(request: StageTravelRequest | null): void {
    this.travelRequest = request ?? NO_TRAVEL
  }

  /** Her root and gait as of the last frame. Outside Natural she stands where her root last was. */
  get travelRoot(): VRMTravelState {
    const legLength = this.rig?.legLength ?? 1
    return this.travel && this.travelState ? this.travelState : { rootX: this.travelState?.rootX ?? 0, mode: 'idle', legLength }
  }

  /**
   * True while the walk holds her attention on the way for a start, stop, turn or the goal: the head has let go of the
   * look point, and the eyes, which the model's look-at aims, should too.
   */
  get gazeReturning(): boolean {
    return this.returning && this.state === 'ready' && this.mode !== 'animation'
  }

  /**
   * Where her eyes lead while the walk turns them toward a new goal far round her (issue 465), a world point three leg
   * lengths along her gaze at head height, written to `out`; null otherwise, and outside Natural. A held glance outranks
   * the lead, so the performer leads only without one.
   */
  eyeLead(out: Vector3): Vector3 | null {
    const attention = this.frame?.performer.attention
    const head = this.vrm.humanoid.getNormalizedBoneNode('head')
    if (!attention?.leading || !this.rig || !head || this.state !== 'ready' || this.mode === 'animation')
      return null
    const yaw = attention.head.yaw + attention.eyes.yaw
    const reach = EYE_LEAD_LEGS * this.rig.legLength * (facingFlip(this.vrm) ? -1 : 1)
    this.vrm.scene.worldToLocal(head.getWorldPosition(out))
    out.x += Math.sin(yaw) * reach
    out.z += Math.cos(yaw) * reach
    return this.vrm.scene.localToWorld(out)
  }

  /** True while Natural plays on a rig that can walk, so the stage host may give her goals. */
  get walks(): boolean {
    return this.state === 'ready' && this.travel !== null && this.rig?.travel.available === true
  }

  /**
   * Puts her root at `x`, as a drag, its release and a teleport do. She keeps her heading, as MMD's `rebase` does, and
   * turns afterwards, on her feet, once the travel request asks for a facing. The first placement ends her walk or turn:
   * a new performer stands her there, and the pose she was drawn in eases out into its rest. Until she steps again,
   * later placements carry that performer, so her rest, look and ease run on.
   */
  place(x: number): void {
    this.resetMeasure()
    if (this.travel && this.placedSeconds === null) {
      this.travel.place(0, this.travel.root.yaw)
      this.leaving = this.drawn && { pose: this.drawn, age: 0 }
      this.ageSpeech()
    }
    // Her rest sways her root about the travel's x 0, so the origin takes that up and she stands at `x` itself.
    this.originX = x - (this.travel?.root.x ?? 0)
    this.placedSeconds = this.travel && 0
    const root = this.travel ? this.stageRoot(this.travel) : { x, z: 0, yaw: 0 }
    this.placeRoot(root)
    this.travelState = { rootX: x, mode: 'idle', legLength: this.rig?.legLength ?? 1 }
  }

  dispose(): void {
    ++this.request
    this.release()
  }

  private release(): void {
    this.mixer.stopAllAction()
    // Each load makes a new idle clip; drop the old actions so switching back and forth does not pile them up.
    this.mixer.uncacheRoot(this.mixer.getRoot())
    this.travel = null
    this.travelRequest = NO_TRAVEL
    this.resetMeasure()
    this.drawn = null
    this.leaving = null
    this.placedSeconds = null
    this.act = null
    this.speech = null
    // The animation mode and the safe pose stand at the root's last place, which the stage host still reports, facing
    // the viewer: a turn an act or a walk left belongs to Natural. The look point stays, as the host sets it only on change.
    this.placeRoot({ x: this.travelState?.rootX ?? 0, z: 0, yaw: 0 })
    this.vrm.humanoid.resetNormalizedPose()
  }

  /** A new travel, or one placed anew, starts without planted feet, facing or rest. */
  private resetMeasure(): void {
    this.frame = null
    this.restSeconds = 0
    this.meter.clear()
    this.feetMeasure = null
    this.skatePeak = 0
  }

  /**
   * Finds each foot's raw bone and puts its heel and ball as the solver holds them (`heldPivots`), measured at rest in
   * library axes relative to the ankle, into that bone's frame, so `measure` reads them off the skeleton the renderer
   * draws whatever rest turn the bone has.
   */
  private bindFeet(rig: LibraryRig): void {
    const pivots = heldPivots(rig)
    const flip = facingFlip(this.vrm)
    this.vrm.humanoid.resetNormalizedPose()
    this.vrm.humanoid.update()
    this.vrm.scene.updateMatrixWorld(true)
    const turn = this.vrm.scene.getWorldQuaternion(new Quaternion())
    for (const foot of ['left', 'right'] as const) {
      const node = this.vrm.humanoid.getRawBoneNode(foot === 'left' ? 'leftFoot' : 'rightFoot')
      if (!node)
        continue
      const ankle = node.getWorldPosition(new Vector3())
      const point = (offset: Vec3) => node.worldToLocal(new Vector3(flip ? -offset[0] : offset[0], offset[1], flip ? -offset[2] : offset[2]).applyQuaternion(turn).add(ankle))
      this.feet.push({ foot, node, points: { heel: point(pivots[foot].heel.offset), ball: point(pivots[foot].ball.offset) } })
      this.feetNames.push(foot)
    }
  }

  /** A new performer has heard none of her speech: hand it only the stresses still to come. */
  private ageSpeech(): void {
    if (!this.speech)
      return
    this.speech = remainingSpeech(this.speech, this.clock - this.speechAt, ++this.speechSeq)
    this.speechAt = this.clock
  }

  /** `next` on the way out of the pose a placement took her in; `next` itself once that is over. */
  private easeLeaving(delta: number, next: RigPose): RigPose {
    if (!this.leaving)
      return next
    this.leaving.age += delta
    const share = MathUtils.smoothstep(this.leaving.age, 0, LEAVE_SECONDS)
    if (share >= 1) {
      this.leaving = null
      return next
    }
    const from = this.leaving.pose
    const rotations: RigPose['rotations'] = {}
    for (const bone of LIBRARY_BONES) {
      const [start, end] = [from.rotations[bone], next.rotations[bone]]
      if (start && end)
        rotations[bone] = slerp(start, end, share)
    }
    const hip = (axis: 0 | 1 | 2) => MathUtils.lerp(from.hips[axis], next.hips[axis], share)
    return { hips: [hip(0), hip(1), hip(2)], rotations }
  }

  /** Her root on the stage; the travel's own stands about `originX`. */
  private stageRoot(travel: StageTravel): StageTravel['root'] {
    return { ...travel.root, x: this.originX + travel.root.x }
  }

  /** Moves `vrm.scene` to the travel root; a rig that faces -Z is turned half a turn, as its pose is. */
  private placeRoot(root: { x: number, z: number, yaw: number }): void {
    const flip = facingFlip(this.vrm)
    this.vrm.scene.position.set(flip ? -root.x : root.x, this.vrm.scene.position.y, flip ? -root.z : root.z)
    this.vrm.scene.rotation.y = root.yaw
    this.vrm.scene.updateMatrixWorld(true)
  }

  private setState(state: VRMMotionStatus['state'], failure: VRMMotionFailure | null): void {
    this.state = state
    this.failure = failure
    this.onStatus?.(this.status)
  }
}
