import type { SkinnedMesh } from 'three'

import type { PoseRecording } from '../pose-recording'

import { Quaternion, Vector3 } from 'three'

import { applyPoseFrame, layout } from '../pose-recording'

/** A recording time as the frame before it and the share of the way to the next frame. */
export interface RecordingPoint {
  readonly frame: number
  readonly share: number
}

/**
 * Places recording time `seconds` between two recorded frames. A time outside the recording is refused, so a short
 * recording cannot pass for a frozen pose. A frame in `steps` begins with a step: the time before it holds the frame
 * before, and the step's own time shows the new frame.
 */
export function recordingPoint(seconds: number, hz: number, frames: number, steps: ReadonlySet<number>): RecordingPoint {
  const position = seconds * hz
  const frame = Math.floor(position + 1e-9)
  if (position < -1e-9 || position > frames - 1 + 1e-9)
    throw new RangeError(`recording time ${seconds} s lies outside the recording's ${((frames - 1) / hz).toFixed(4)} s`)
  if (frame >= frames - 1)
    return { frame: frames - 1, share: 0 }
  const share = Math.max(position - frame, 0)
  return { frame, share: share < 1e-9 || steps.has(frame + 1) ? 0 : share }
}

/**
 * Sets a mesh to any time of a pose recording, as a replay at another rate needs it: translations, the root's position
 * and morph weights interpolate linearly, and rotations, the root's included, along the shortest arc. The pose and the
 * mesh's own transform can come from two recording times, as a pose cut that leaves the body in place needs.
 */
export class RecordingSampler {
  private readonly parts: ReturnType<typeof layout>
  private readonly steps: ReadonlySet<number>
  private readonly from = new Quaternion()
  private readonly to = new Quaternion()
  private readonly a = new Vector3()
  private readonly b = new Vector3()

  /** `steps`: the frames that begin with a step, which no time before them blends into. */
  constructor(readonly recording: PoseRecording, steps: Iterable<number> = []) {
    this.parts = layout(recording.header)
    this.steps = new Set(steps)
  }

  point(seconds: number): RecordingPoint {
    const { hz, frames } = this.recording.header
    return recordingPoint(seconds, hz, frames, this.steps)
  }

  /**
   * The pose at recording time `pose` and the mesh's own transform at recording time `root`, moved `offsetX` along the
   * ground line. Physics-owned bones are left alone.
   */
  apply(mesh: SkinnedMesh, pose: number, root: number, offsetX = 0): void {
    const { values, header } = this.recording
    const { tracks } = header
    const { start, stride } = this.parts
    const at = this.point(pose)
    applyPoseFrame(this.recording, at.frame, mesh)
    if (at.share > 0) {
      const a = start + at.frame * stride
      const b = a + stride
      const { bones } = mesh.skeleton
      tracks.rotation.forEach((index, k) => this.slerp(bones[index].quaternion, a + this.parts.rotation + k * 4, b + this.parts.rotation + k * 4, at.share))
      tracks.translation.forEach((index, k) => {
        const offset = this.parts.translation + k * 3
        bones[index].position.copy(this.a.fromArray(values, a + offset).lerp(this.b.fromArray(values, b + offset), at.share))
      })
      const weights = mesh.morphTargetInfluences ?? []
      tracks.morph.forEach((index, k) => {
        const offset = this.parts.morph + k
        weights[index] = values[a + offset] + (values[b + offset] - values[a + offset]) * at.share
      })
    }
    const r = this.point(root)
    const ra = start + r.frame * stride
    this.slerp(mesh.quaternion, ra, ra + stride, r.share)
    mesh.position.fromArray(values, ra + 4)
    if (r.share > 0)
      mesh.position.lerp(this.a.fromArray(values, ra + stride + 4), r.share)
    mesh.position.x += offsetX
  }

  /** Sets the bones the model evaluates after physics to their recorded rotation at recording time `pose`. */
  applyAfterPhysics(mesh: SkinnedMesh, pose: number): void {
    const at = this.point(pose)
    const a = this.parts.start + at.frame * this.parts.stride
    const { bones } = mesh.skeleton
    this.recording.header.tracks.afterPhysics.forEach((index, k) => {
      const offset = this.parts.afterPhysics + k * 4
      this.slerp(bones[index].quaternion, a + offset, a + this.parts.stride + offset, at.share)
    })
  }

  /** Writes the rotation at `a`, or its shortest-arc blend towards `b` by `share`, into `target`. */
  private slerp(target: Quaternion, a: number, b: number, share: number): void {
    const { values } = this.recording
    this.from.fromArray(values, a)
    if (share > 0)
      this.from.slerp(this.to.fromArray(values, b), share)
    target.copy(this.from)
  }
}
