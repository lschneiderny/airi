import type { MotionTraceSource } from '@proj-airi/motion-driver-humanoid/motion-trace'
import type { SkinnedMesh } from 'three'

import { createHash } from 'node:crypto'

import * as v from 'valibot'

export const POSE_RECORDING_KIND = 'motion3d-pose-recording'
export const POSE_RECORDING_VERSION = 1
/** The two files of a recording in a run directory: the header and its float block. */
export const POSE_RECORDING_FILES = { header: 'pose.json', data: 'pose.bin' } as const

/**
 * The header of a pose recording: what a player needs to show a headless run again on the same model, with its own
 * physics. Bone and morph numbers are indices into `rig.bones` and `rig.morphs`.
 *
 * The float block is little-endian float32, in this order:
 * - the base: per bone of `rig.bones`, its local rotation (x, y, z, w) and position (x, y, z) on frame 0, then per
 *   morph of `rig.morphs`, its weight on frame 0;
 * - per frame: the mesh's own rotation and position (7 values), then the rotation (4) of each `tracks.rotation` bone,
 *   the position (3) of each `tracks.translation` bone, the rotation (4) of each `tracks.afterPhysics` bone, and the
 *   weight of each `tracks.morph` morph.
 *
 * Bone values are local, read once grants and IK are solved and before physics runs. A bone or morph without a track
 * keeps its base value on every frame. A physics-owned bone has no track.
 */
export interface PoseRecordingV1 {
  kind: typeof POSE_RECORDING_KIND
  version: typeof POSE_RECORDING_VERSION
  /** The run it was recorded from. */
  source: Pick<MotionTraceSource, 'scenario' | 'gitSha' | 'dirty'>
  rig: {
    /** The model file's hash, as in the run's trace. */
    assetSha256: string | null
    /** Every bone of the skeleton, in skeleton order. */
    bones: string[]
    /** Every morph, in the order of the mesh's morph weights. */
    morphs: string[]
    /** The bones the recording does not pose: a player leaves them to its own physics. */
    physicsOwned: number[]
  }
  /** Frames per second; frame `n` is at motion time `n / hz`. */
  hz: number
  frames: number
  /** Scoring starts at this motion time in seconds; earlier frames are warm-up, as in the trace. */
  scoredFrom: number
  tracks: {
    rotation: number[]
    translation: number[]
    /**
     * Bones the model evaluates after physics. Their track holds the rotation at the end of the frame, so a player
     * sets it after its physics step. It follows the run's own physics where the bone's source is a physics bone.
     */
    afterPhysics: number[]
    morph: number[]
  }
}

/** A recording that cannot be read or does not fit the model it is applied to. */
export class PoseRecordingRefusal extends Error {
  override readonly name = 'PoseRecordingRefusal'
}

export interface PoseRecording {
  readonly header: PoseRecordingV1
  /** The base and the frames, as the header describes them. */
  readonly values: Float32Array
  /** The bones the recording poses: every bone physics does not own. */
  readonly posed: readonly number[]
}

const BONE_WIDTH = 7
const ROOT_WIDTH = 7
const finite = v.pipe(v.number(), v.finite())
const count = v.pipe(finite, v.integer(), v.minValue(0))
const indices = v.array(count)
const headerSchema = v.object({
  kind: v.literal(POSE_RECORDING_KIND),
  version: v.literal(POSE_RECORDING_VERSION),
  source: v.object({
    scenario: v.object({ id: v.string(), class: v.picklist(['idle', 'talk', 'gaze', 'emotion', 'walk', 'react']), seed: v.nullable(v.pipe(finite, v.integer())) }),
    gitSha: v.nullable(v.string()),
    dirty: v.nullable(v.boolean()),
  }),
  rig: v.object({
    assetSha256: v.nullable(v.pipe(v.string(), v.regex(/^[a-f0-9]{64}$/i))),
    bones: v.array(v.string()),
    morphs: v.array(v.string()),
    physicsOwned: indices,
  }),
  hz: v.pipe(finite, v.minValue(Number.MIN_VALUE)),
  frames: count,
  scoredFrom: v.pipe(finite, v.minValue(0)),
  tracks: v.object({ rotation: indices, translation: indices, afterPhysics: indices, morph: indices }),
}) satisfies v.GenericSchema<unknown, PoseRecordingV1>

/** Where the frames start in the float block, and where each part starts in a frame. */
function layout(header: PoseRecordingV1) {
  const { rig, tracks } = header
  const start = rig.bones.length * BONE_WIDTH + rig.morphs.length
  const rotation = ROOT_WIDTH
  const translation = rotation + tracks.rotation.length * 4
  const afterPhysics = translation + tracks.translation.length * 3
  const morph = afterPhysics + tracks.afterPhysics.length * 4
  const stride = morph + tracks.morph.length
  return { start, rotation, translation, afterPhysics, morph, stride, length: start + header.frames * stride }
}

/**
 * A channel of `width` values at `offset` gets a track on the first frame its values leave the base, filled with the
 * base up to that frame.
 */
function follow(tracks: Map<number, number[]>, channel: number, frame: number, base: ArrayLike<number>, values: ArrayLike<number>, offset: number, width: number): void {
  let track = tracks.get(channel)
  if (!track) {
    let moved = false
    for (let k = 0; k < width; k++)
      moved ||= values[offset + k] !== base[offset + k]
    if (!moved)
      return
    track = []
    for (let i = 0; i < frame * width; i++)
      track.push(base[offset + i % width])
    tracks.set(channel, track)
  }
  for (let k = 0; k < width; k++)
    track.push(values[offset + k])
}

/**
 * Records a skinned mesh's pose frame by frame. Each frame takes two calls: `posed` once grants and IK are solved and
 * before physics runs, and `stepped` when the frame is complete. It only reads the mesh, and allocates only for the
 * channels that have a track.
 */
export class PoseRecorder {
  private readonly owned: ReadonlySet<number>
  /** Every bone's rotation and position on frame 0, and on the frame being read. */
  private readonly base: Float64Array
  private readonly current: Float64Array
  private baseMorphs: number[] = []
  private readonly root: number[] = []
  private readonly rotation = new Map<number, number[]>()
  private readonly translation = new Map<number, number[]>()
  private readonly morph = new Map<number, number[]>()
  private readonly afterPhysics: number[] = []
  private frames = 0

  /** `rig` holds the skeleton indices of the bones physics owns, and of the other bones the model evaluates after physics. */
  constructor(private readonly mesh: SkinnedMesh, private readonly rig: { readonly physicsOwned: readonly number[], readonly afterPhysics: readonly number[] }) {
    this.owned = new Set(rig.physicsOwned)
    this.base = new Float64Array(mesh.skeleton.bones.length * BONE_WIDTH)
    this.current = new Float64Array(this.base.length)
  }

  posed(): void {
    const { mesh, frames, current } = this
    const { bones } = mesh.skeleton
    this.root.push(mesh.quaternion.x, mesh.quaternion.y, mesh.quaternion.z, mesh.quaternion.w, mesh.position.x, mesh.position.y, mesh.position.z)
    for (let index = 0; index < bones.length; index++) {
      bones[index].quaternion.toArray(current, index * BONE_WIDTH)
      bones[index].position.toArray(current, index * BONE_WIDTH + 4)
    }
    if (frames === 0)
      this.base.set(current)
    for (let index = 0; index < bones.length; index++) {
      if (this.owned.has(index))
        continue
      follow(this.rotation, index, frames, this.base, current, index * BONE_WIDTH, 4)
      follow(this.translation, index, frames, this.base, current, index * BONE_WIDTH + 4, 3)
    }
  }

  stepped(): void {
    const { mesh, frames } = this
    for (const index of this.rig.afterPhysics) {
      const { quaternion } = mesh.skeleton.bones[index]
      this.afterPhysics.push(quaternion.x, quaternion.y, quaternion.z, quaternion.w)
    }
    const weights = mesh.morphTargetInfluences ?? []
    if (frames === 0)
      this.baseMorphs = [...weights]
    for (let index = 0; index < weights.length; index++)
      follow(this.morph, index, frames, this.baseMorphs, weights, index, 1)
    this.frames += 1
  }

  /** The recording so far, as the header and the bytes of its float block. */
  finish(run: Pick<PoseRecordingV1, 'source' | 'hz' | 'scoredFrom'> & { readonly assetSha256: string | null }): { header: PoseRecordingV1, data: Uint8Array } {
    const { mesh, frames } = this
    const ascending = (tracks: Map<number, number[]>) => [...tracks.keys()].sort((a, b) => a - b)
    const header: PoseRecordingV1 = {
      kind: POSE_RECORDING_KIND,
      version: POSE_RECORDING_VERSION,
      source: { scenario: run.source.scenario, gitSha: run.source.gitSha, dirty: run.source.dirty },
      rig: {
        assetSha256: run.assetSha256,
        bones: mesh.skeleton.bones.map(bone => bone.name),
        // One name per weight, in weight order. The mesh's morph dictionary holds two morphs of one name once.
        morphs: (mesh.geometry.morphAttributes.position ?? []).map(morph => morph.name),
        physicsOwned: [...this.rig.physicsOwned].sort((a, b) => a - b),
      },
      hz: run.hz,
      frames,
      scoredFrom: run.scoredFrom,
      tracks: { rotation: ascending(this.rotation), translation: ascending(this.translation), afterPhysics: [...this.rig.afterPhysics], morph: ascending(this.morph) },
    }
    const view = new DataView(new ArrayBuffer(layout(header).length * 4))
    let offset = 0
    const write = (values: ArrayLike<number>, from = 0, to = values.length) => {
      for (let i = from; i < to; i++, offset += 4)
        view.setFloat32(offset, values[i], true)
    }
    write(this.base)
    write(this.baseMorphs)
    for (let frame = 0; frame < frames; frame++) {
      write(this.root, frame * ROOT_WIDTH, (frame + 1) * ROOT_WIDTH)
      for (const index of header.tracks.rotation)
        write(this.rotation.get(index) ?? [], frame * 4, frame * 4 + 4)
      for (const index of header.tracks.translation)
        write(this.translation.get(index) ?? [], frame * 3, frame * 3 + 3)
      write(this.afterPhysics, frame * this.rig.afterPhysics.length * 4, (frame + 1) * this.rig.afterPhysics.length * 4)
      for (const index of header.tracks.morph)
        write(this.morph.get(index) ?? [], frame, frame + 1)
    }
    return { header, data: new Uint8Array(view.buffer) }
  }
}

/** Reads a recording from its parsed header file and the bytes of its float block, and refuses one that does not hold together. */
export function parsePoseRecording(header: unknown, data: Uint8Array): PoseRecording {
  const parsed = v.safeParse(headerSchema, header)
  if (!parsed.success)
    throw new PoseRecordingRefusal(`not a ${POSE_RECORDING_KIND} version ${POSE_RECORDING_VERSION} header: ${v.summarize(parsed.issues)}`)
  const { rig, tracks } = parsed.output
  const bones = [rig.physicsOwned, tracks.rotation, tracks.translation, tracks.afterPhysics]
  if (bones.some(list => list.some(index => index >= rig.bones.length)) || tracks.morph.some(index => index >= rig.morphs.length))
    throw new PoseRecordingRefusal('the header names a bone or a morph the rig does not have')
  const owned = new Set(rig.physicsOwned)
  if ([tracks.rotation, tracks.translation, tracks.afterPhysics].some(list => list.some(index => owned.has(index))))
    throw new PoseRecordingRefusal('the header tracks a physics-owned bone')
  const { length } = layout(parsed.output)
  if (data.byteLength !== length * 4)
    throw new PoseRecordingRefusal(`the float block holds ${data.byteLength} bytes, the header describes ${length * 4}`)
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
  const values = new Float32Array(length)
  for (let i = 0; i < length; i++)
    values[i] = view.getFloat32(i * 4, true)
  if (values.some(value => !Number.isFinite(value)))
    throw new PoseRecordingRefusal('the float block holds a value that is not finite')
  return { header: parsed.output, values, posed: rig.bones.flatMap((_, index) => owned.has(index) ? [] : [index]) }
}

function frameOffset(recording: PoseRecording, frame: number, mesh: SkinnedMesh): number {
  const { header } = recording
  if (!Number.isInteger(frame) || frame < 0 || frame >= header.frames)
    throw new PoseRecordingRefusal(`frame ${frame} is outside the recording's ${header.frames} frames`)
  if (mesh.skeleton.bones.length !== header.rig.bones.length || (mesh.morphTargetInfluences?.length ?? 0) !== header.rig.morphs.length)
    throw new PoseRecordingRefusal('the mesh is not the recording\'s rig: its bone or morph count differs')
  const { start, stride } = layout(header)
  return start + frame * stride
}

/**
 * Sets a mesh to one recorded frame, as the run held it before physics: the mesh's own rotation and position, every
 * bone physics does not own, and every morph weight. Physics-owned bones are left alone. The caller then steps its
 * physics and calls `applyPoseAfterPhysics`.
 */
export function applyPoseFrame(recording: PoseRecording, frame: number, mesh: SkinnedMesh): void {
  const { header, values } = recording
  const { rig, tracks } = header
  const at = frameOffset(recording, frame, mesh)
  const parts = layout(header)
  const { bones } = mesh.skeleton
  mesh.quaternion.fromArray(values, at)
  mesh.position.fromArray(values, at + 4)
  for (const index of recording.posed) {
    bones[index].quaternion.fromArray(values, index * BONE_WIDTH)
    bones[index].position.fromArray(values, index * BONE_WIDTH + 4)
  }
  tracks.rotation.forEach((index, k) => bones[index].quaternion.fromArray(values, at + parts.rotation + k * 4))
  tracks.translation.forEach((index, k) => bones[index].position.fromArray(values, at + parts.translation + k * 3))
  const weights = mesh.morphTargetInfluences ?? []
  for (let index = 0; index < weights.length; index++)
    weights[index] = values[rig.bones.length * BONE_WIDTH + index]
  tracks.morph.forEach((index, k) => {
    weights[index] = values[at + parts.morph + k]
  })
}

/** Sets the bones the model evaluates after physics to their rotation at the end of one recorded frame. */
export function applyPoseAfterPhysics(recording: PoseRecording, frame: number, mesh: SkinnedMesh): void {
  const at = frameOffset(recording, frame, mesh) + layout(recording.header).afterPhysics
  recording.header.tracks.afterPhysics.forEach((index, k) => mesh.skeleton.bones[index].quaternion.fromArray(recording.values, at + k * 4))
}

/**
 * The SHA-256 of everything a recording holds that is read before physics: the mesh's own pose, every bone physics does
 * not own on frame 0, the morph weights on frame 0, and the rotation, translation and morph tracks with the names they
 * belong to. The `afterPhysics` tracks are left out, because they follow the run's own physics. Two runs of one recipe
 * with the same performer give the same digest whichever backend simulated hair and cloth.
 */
export function performerSha256(recording: PoseRecording): string {
  const { header, values } = recording
  const { rig, tracks } = header
  const hash = createHash('sha256')
  hash.update(JSON.stringify({
    posed: recording.posed.map(index => rig.bones[index]),
    morphs: rig.morphs,
    rotation: tracks.rotation.map(index => rig.bones[index]),
    translation: tracks.translation.map(index => rig.bones[index]),
    morph: tracks.morph.map(index => rig.morphs[index]),
    frames: header.frames,
  }))
  const bytes = (from: number, to: number) => new Uint8Array(values.buffer, values.byteOffset + from * 4, (to - from) * 4)
  for (const index of recording.posed)
    hash.update(bytes(index * BONE_WIDTH, (index + 1) * BONE_WIDTH))
  const parts = layout(header)
  hash.update(bytes(rig.bones.length * BONE_WIDTH, parts.start))
  for (let frame = 0; frame < header.frames; frame++) {
    const at = parts.start + frame * parts.stride
    hash.update(bytes(at, at + parts.afterPhysics))
    hash.update(bytes(at + parts.morph, at + parts.stride))
  }
  return hash.digest('hex')
}
