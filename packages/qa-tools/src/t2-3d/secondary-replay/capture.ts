import type { SkinnedMesh } from 'three'

import type { PoseRecording } from '../pose-recording'
import type { SimulatedCaptureV1 } from '../simulated-capture'

import { PmxObject } from '@moeru/three-mmd'
import { DEFAULT_HANG_DEGREES } from '@proj-airi/motion-driver-humanoid/secondary-solver'
import { readMMDRigProfile } from '@proj-airi/stage-ui-mmd/composables/mmd/rig'

import { PoseRecorder } from '../pose-recording'
import { loadHeadlessMMD } from '../runner/loader'
import { SimulatedCaptureRecorder } from '../simulated-capture'
import { checkReplaySide, poseBinding, sealCapture } from '../simulated-capture-check'

/** The bones a replay's pose recording leaves to physics, and those the model evaluates after physics, by skeleton index. */
export async function replayCaptureRig(model: string): Promise<{ readonly physicsOwned: number[], readonly afterPhysics: number[] }> {
  const loaded = await loadHeadlessMMD(model, 'secondary')
  try {
    const { pmx } = loaded.mmd
    const owned = new Set(readMMDRigProfile(pmx).physicsOwned)
    return {
      physicsOwned: pmx.bones.flatMap((bone, index) => owned.has(bone.name) ? [index] : []),
      afterPhysics: pmx.bones.flatMap((bone, index) => (bone.flag & PmxObject.Bone.Flag.TransformAfterPhysics) !== 0 && !owned.has(bone.name) ? [index] : []),
    }
  }
  finally {
    loaded.dispose()
  }
}

/**
 * Records one replay's own output at its own rate as a pose recording and a simulated capture, so the motion review
 * site plays what the solver did at 30 or 144 Hz on the textured model, not a 60 Hz run. Each update is one frame,
 * read after the update's whole pipeline step through the replay's read-only `observe` hook: the recording holds the
 * replayed body pose, and the capture every bone the update ended with. Frame `n` is the update at `n / rate`: an
 * update a recording step adds between two of the rate's own is played, never shown, as the app would not draw it.
 */
export class ReplayCapture {
  private pose: PoseRecorder | null = null
  private readonly capture = new SimulatedCaptureRecorder()
  private mesh: SkinnedMesh | null = null
  private frames = 0

  constructor(private readonly rig: { readonly physicsOwned: readonly number[], readonly afterPhysics: readonly number[] }, private readonly plan: { readonly rate: number, readonly updates: readonly { readonly wall: number }[] }) {}

  readonly observe = (k: number, mesh: SkinnedMesh): void => {
    const at = this.plan.updates[k].wall * this.plan.rate
    if (Math.abs(at - this.frames) > 1e-6) {
      if (at > this.frames)
        throw new Error(`the replay has no update at frame ${this.frames} of its ${this.plan.rate} Hz grid`)
      return
    }
    this.frames++
    this.pose ??= new PoseRecorder(mesh, this.rig)
    this.mesh = mesh
    // Physics-owned bones have no track; the rest read the same before and after physics, and after-physics bones
    // keep the update's final rotation, as a run's recording does.
    this.pose.posed()
    this.pose.stepped()
    this.capture.onFrame(this.frames - 1, mesh)
  }

  /** The four files, checked as the review site reads them. `source` is the replayed run's, from its recording and trace. */
  finish(recording: PoseRecording, rate: number, source: SimulatedCaptureV1['source'], omitted: readonly string[]) {
    if (!this.pose || !this.mesh)
      throw new Error('the replay observed no update')
    // The recording is this replay's, so it names the checkout that replayed it, as the capture does.
    const pose = this.pose.finish({ source: { scenario: recording.header.source.scenario, gitSha: source.gitSha, dirty: source.dirty }, hz: rate, scoredFrom: recording.header.scoredFrom, assetSha256: recording.header.rig.assetSha256 })
    const capture = sealCapture(this.capture.finish(this.mesh, {
      source,
      solver: { backend: 'secondary', hangDegrees: DEFAULT_HANG_DEGREES },
      assetSha256: recording.header.rig.assetSha256,
      pose: poseBinding(pose),
      hz: rate,
      scoredFrom: recording.header.scoredFrom,
      capturedAt: new Date().toISOString(),
      omitted: [...omitted],
    }))
    checkReplaySide({ poseHeader: JSON.parse(JSON.stringify(pose.header)), poseData: pose.data, captureHeader: JSON.parse(JSON.stringify(capture.header)), captureData: capture.data })
    return { pose, capture }
  }
}
