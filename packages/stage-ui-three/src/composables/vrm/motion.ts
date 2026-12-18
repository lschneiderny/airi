import type { VRMCore } from '@pixiv/three-vrm-core'
import type { LibraryActBody, LibraryActRequest, LibraryRig, LibrarySpeech, LibraryStyle, RigPose, StageTravel, StageTravelFrame, StageTravelRequest } from '@proj-airi/motion-driver-humanoid/library'
import type { MotionLibrary, Vec3 } from '@proj-airi/motion-library'
import type { AnimationClip, AnimationMixer, Vector3 } from 'three'

import type { VRMMotionFailure, VRMMotionMode, VRMMotionStatus } from '../../stores/vrm-motion'

import { errorMessageFrom } from '@moeru/std'
import { buildLibraryRig, createRigSolver, createStageTravel, DEFAULT_STYLE, remainingSpeech, restingLibraryPose, travelStatus } from '@proj-airi/motion-driver-humanoid/library'
import { loadMotionLibrary } from '@proj-airi/motion-library'

import { loadIdleClip, reAnchorRootPositionTrack } from './animation'
import { applyVRMLibraryPose, facingFlip, readVRMLibraryRest, vrmToLibrary } from './library'

export interface VRMMotionOptions {
  /** Loads the motion library for Natural. Tests pass a failing loader to stand in for an unavailable library. */
  loadLibrary?: () => Promise<MotionLibrary>
  /** Loads the idle clip for the animation mode. */
  loadIdle?: (vrm: VRMCore) => Promise<AnimationClip>
}

/** What the travel of the last Natural frame left: her root on the stage, the gait mode and her leg length. */
export interface VRMTravelState {
  /** Root x in model units along the stage's x, where library +X points. */
  rootX: number
  mode: StageTravelFrame['mode']
  legLength: number
}

const NO_TRAVEL: StageTravelRequest = { goal: null, facing: null }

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
  /** Called whenever the status changes. The component that shows the model sets it, again when it reuses a cached one. */
  onStatus?: (status: Omit<VRMMotionStatus, 'modelId'>) => void
  private mode: VRMMotionMode | null = null
  private state: VRMMotionStatus['state'] = 'loading'
  private failure: VRMMotionFailure | null = null
  private travel: StageTravel | null = null
  private travelState: VRMTravelState | null = null
  /** The goal and facing the next Natural frame walks to; the stage host sets it, the classic window never does. */
  private travelRequest: StageTravelRequest = NO_TRAVEL
  private safePose: RigPose | null = null
  private request = 0
  private actSeq = 0
  private act: LibraryActRequest | null = null
  /** Where her attention goes, a world point; converted into the performer's frame each frame as her root moves. */
  private lookPoint: Vector3 | null = null
  private speechSeq = 0
  private speech: LibrarySpeech | null = null
  /** Seconds of frames this motion has run, and that clock when `speech` was measured. */
  private clock = 0
  private speechAt = 0
  private style: LibraryStyle = DEFAULT_STYLE
  private readonly loadLibrary: () => Promise<MotionLibrary>
  private readonly loadIdle: (vrm: VRMCore) => Promise<AnimationClip>

  constructor(private readonly vrm: VRMCore, private readonly mixer: AnimationMixer, options: VRMMotionOptions = {}) {
    this.loadLibrary = options.loadLibrary ?? loadMotionLibrary
    this.loadIdle = options.loadIdle ?? loadIdleClip
    let rig: LibraryRig | null = null
    try {
      rig = buildLibraryRig(readVRMLibraryRest(vrm))
    }
    catch {
      // three-vrm requires hips on every humanoid, so this is a malformed file; the status reports it.
    }
    this.rig = rig
    if (rig)
      this.safePose = createRigSolver(rig).solve(restingLibraryPose(), 0).pose
  }

  get status(): Omit<VRMMotionStatus, 'modelId'> {
    return { mode: this.mode ?? 'natural', state: this.state, failure: this.failure, travel: this.rig ? travelStatus(this.rig.travel) : null }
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
        this.travel = createStageTravel({ library, rig: this.rig, seed: 1, start: this.travelState ? { x: this.travelState.rootX, yaw: 0 } : undefined, style: this.style })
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
    // `vrm.scene` stands on her root, so its frame is the root's: turn and move it into the performer's.
    const [x, y, z] = vrmToLibrary(this.vrm, point, this.rig.legLength)
    const root = this.travel?.root ?? { x: 0, z: 0, yaw: 0 }
    const cos = Math.cos(root.yaw)
    const sin = Math.sin(root.yaw)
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
      const frame = this.travel.step(delta, { act: this.act, look: target && { target }, speech: this.speech }, this.travelRequest)
      this.placeRoot(frame.root)
      this.travelState = { rootX: frame.root.x, mode: frame.mode, legLength: this.travel.legLength }
      applyVRMLibraryPose(this.vrm, frame.pose)
      return
    }
    // Loading or failed: a calm standing pose instead of the T-pose, so the model stays visible and usable.
    if (this.safePose)
      applyVRMLibraryPose(this.vrm, this.safePose)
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

  /** True while Natural plays on a rig that can walk, so the stage host may give her goals. */
  get walks(): boolean {
    return this.state === 'ready' && this.travel !== null && this.rig?.travel.available === true
  }

  /** Puts her root at `x` facing the viewer, as after a drag or a teleport; the foot anchors start over there. */
  place(x: number): void {
    this.travel?.place(x, 0)
    this.ageSpeech()
    if (this.travel)
      this.placeRoot(this.travel.root)
    this.travelState = { rootX: x, mode: 'idle', legLength: this.rig?.legLength ?? 1 }
    if (!this.travel)
      this.placeRoot({ x, z: 0, yaw: 0 })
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
    this.act = null
    this.speech = null
    // The animation mode and the safe pose stand at the root's last place, which the stage host still reports, facing
    // the viewer: a turn an act or a walk left belongs to Natural. The look point stays, as the host sets it only on change.
    this.placeRoot({ x: this.travelState?.rootX ?? 0, z: 0, yaw: 0 })
    this.vrm.humanoid.resetNormalizedPose()
  }

  /** A new performer has heard none of her speech: hand it only the stresses still to come. */
  private ageSpeech(): void {
    if (!this.speech)
      return
    this.speech = remainingSpeech(this.speech, this.clock - this.speechAt, ++this.speechSeq)
    this.speechAt = this.clock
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
