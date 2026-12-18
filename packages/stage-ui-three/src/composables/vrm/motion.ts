import type { VRMCore } from '@pixiv/three-vrm-core'
import type { LibraryPerformer, LibraryRig, RigPose } from '@proj-airi/motion-driver-humanoid/library'
import type { MotionLibrary } from '@proj-airi/motion-library'
import type { AnimationClip, AnimationMixer } from 'three'

import type { VRMMotionFailure, VRMMotionMode, VRMMotionStatus } from '../../stores/vrm-motion'

import { errorMessageFrom } from '@moeru/std'
import { buildLibraryRig, createLibraryPerformer, createRigSolver, restingLibraryPose, travelStatus } from '@proj-airi/motion-driver-humanoid/library'
import { loadMotionLibrary } from '@proj-airi/motion-library'

import { loadIdleClip, reAnchorRootPositionTrack } from './animation'
import { applyVRMLibraryPose, readVRMLibraryRest } from './library'

export interface VRMMotionOptions {
  /** Loads the motion library for Natural. Tests pass a failing loader to stand in for an unavailable library. */
  loadLibrary?: () => Promise<MotionLibrary>
  /** Loads the idle clip for the animation mode. */
  loadIdle?: (vrm: VRMCore) => Promise<AnimationClip>
}

/**
 * The one writer of a VRM's normalized humanoid pose. It plays the chosen mode: Natural through the shared library
 * performer and the rig calibrated when the model loaded, or the library idle on the animation mixer. A mode switch
 * releases the old one first: the mixer stops, the performer and its foot anchors are dropped, and the pose returns to
 * rest. When a mode cannot load, the model holds a safe standing pose and the status says why, until a retry or another
 * mode succeeds. Expressions, look-at, constraints and spring bones keep running after it in the frame.
 */
export class VRMMotion {
  /** The calibrated rig; null when the model lacks hips, so Natural cannot pose it. */
  readonly rig: LibraryRig | null
  /** Called whenever the status changes. The component that shows the model sets it, again when it reuses a cached one. */
  onStatus?: (status: Omit<VRMMotionStatus, 'modelId'>) => void
  private mode: VRMMotionMode | null = null
  private state: VRMMotionStatus['state'] = 'loading'
  private failure: VRMMotionFailure | null = null
  private performer: LibraryPerformer | null = null
  private solver: ReturnType<typeof createRigSolver> | null = null
  private safePose: RigPose | null = null
  private request = 0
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
        this.performer = createLibraryPerformer({ library, seed: 1, start: { x: 0, z: 0, yaw: 0, restPhase: 0 } })
        this.solver = createRigSolver(this.rig)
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

  /** Writes this frame's pose. Call before `vrm.humanoid.update()`. */
  update(delta: number): void {
    if (this.state === 'ready' && this.mode === 'animation') {
      this.mixer.update(delta)
      return
    }
    if (this.state === 'ready' && this.performer && this.solver) {
      const frame = this.performer.step(delta, { goal: null, wave: null })
      applyVRMLibraryPose(this.vrm, this.solver.solve(frame.pose, delta).pose)
      return
    }
    // Loading or failed: a calm standing pose instead of the T-pose, so the model stays visible and usable.
    if (this.safePose)
      applyVRMLibraryPose(this.vrm, this.safePose)
  }

  dispose(): void {
    ++this.request
    this.release()
  }

  private release(): void {
    this.mixer.stopAllAction()
    // Each load makes a new idle clip; drop the old actions so switching back and forth does not pile them up.
    this.mixer.uncacheRoot(this.mixer.getRoot())
    this.performer = null
    this.solver = null
    this.vrm.humanoid.resetNormalizedPose()
  }

  private setState(state: VRMMotionStatus['state'], failure: VRMMotionFailure | null): void {
    this.state = state
    this.failure = failure
    this.onStatus?.(this.status)
  }
}
