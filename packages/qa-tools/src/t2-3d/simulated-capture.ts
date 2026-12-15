import type { SkinnedMesh } from 'three'

import type { PoseRecording } from './pose-recording'
import type { HeadlessMMDSolver } from './runner/loader'

import * as v from 'valibot'

export const SIMULATED_CAPTURE_KIND = 'motion3d-simulated-capture'
export const SIMULATED_CAPTURE_VERSION = 1
/** The two files of a capture in a run directory, beside the run's pose recording. */
export const SIMULATED_CAPTURE_FILES = { header: 'simulated.json', data: 'simulated.bin' } as const

/**
 * The header of a simulated capture: every bone's local pose at the end of each frame of one run, after the run's own
 * physics and the bones solved after it. With the run's pose recording, which holds the mesh's own pose and the morph
 * weights, it shows the run's final skeleton frame by frame without simulating or solving anything again. Bone numbers
 * are indices into `rig.bones`.
 *
 * The float block is little-endian float32, in this order:
 * - the base: per bone of `rig.bones`, its local rotation (x, y, z, w) and position (x, y, z) at the end of frame 0;
 * - per frame: the rotation (4) of each `tracks.rotation` bone, then the position (3) of each `tracks.translation` bone.
 *
 * A bone without a track keeps its base value on every frame. Frame `n` is at motion time `n / hz`, warm-up included,
 * as in the pose recording.
 */
export interface SimulatedCaptureV1 {
  kind: typeof SIMULATED_CAPTURE_KIND
  version: typeof SIMULATED_CAPTURE_VERSION
  /**
   * SHA-256 of the rest of the header, as `sealCapture` serializes it, and the float block: a block of another capture
   * of the same length, a relabelled setting or a moved track is refused.
   */
  sha256: string
  /** The run it was captured from: its recipe and the checkout that ran it. */
  source: {
    scenario: { id: string, class: string, seed: number | null }
    scenarioVersion: number
    seconds: number
    warmupSeconds: number
    /** The recipe's knobs as the trace source detail records them. */
    recipe: Record<string, string | number>
    gitSha: string | null
    dirty: boolean | null
  }
  /** The physics that moved hair and cloth, and its settings. `hangDegrees` is null under Bullet. */
  solver: { backend: HeadlessMMDSolver, hangDegrees: number | null }
  rig: {
    assetSha256: string | null
    /** Every bone of the skeleton, in skeleton order. */
    bones: string[]
  }
  /** The run's own pose recording this capture belongs to. */
  pose: {
    /** SHA-256 of the recording's float block. */
    sha256: string
    /** SHA-256 of the recording's header, as `sealCapture` serializes it. */
    headerSha256: string
    /** `performerSha256` of the recording: what the run fed physics. Two captures of identical body input share it. */
    performerSha256: string
  }
  hz: number
  frames: number
  scoredFrom: number
  /** When the capture finished, ISO 8601. */
  capturedAt: string
  /** The production stages the headless run left out, so the replay lacks their effect, such as surface morphs. */
  omitted: string[]
  tracks: { rotation: number[], translation: number[] }
}

/** A capture that cannot be read, is incomplete, or does not belong with what it is shown beside. */
export class SimulatedCaptureRefusal extends Error {
  override readonly name = 'SimulatedCaptureRefusal'
}

export interface SimulatedCapture {
  readonly header: SimulatedCaptureV1
  readonly values: Float32Array
}

const BONE_WIDTH = 7
/** Equal as JSON: the headers hold only plain values, written in one key order. */
/** JSON with every object's keys sorted, so equal values serialize alike whatever order they list their keys in. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value))
    return `[${value.map(canonicalJson).join(',')}]`
  if (value !== null && typeof value === 'object')
    return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonicalJson((value as Record<string, unknown>)[key])}`).join(',')}}`
  return JSON.stringify(value)
}

const same = (a: unknown, b: unknown) => canonicalJson(a) === canonicalJson(b)

/** Whether every number in a decoded JSON value is finite, so its canonical JSON says what it holds. */
function finiteJson(value: unknown): boolean {
  if (typeof value === 'number')
    return Number.isFinite(value)
  if (value !== null && typeof value === 'object')
    return Object.values(value).every(finiteJson)
  return true
}

/**
 * A recipe as a value to compare: a knob that holds JSON, such as a walk style or a mood, is compared as what it
 * encodes, so the order of its keys does not count. A knob whose JSON holds a number too large to be finite is compared
 * as written, since its canonical JSON would turn that number into null.
 */
/** A recipe without the knob that writes after physics, which a comparison may differ in. */
function withoutFault({ secondaryFault: _fault, ...recipe }: Record<string, string | number>): Record<string, string | number> {
  return recipe
}

function recipeValue(recipe: Record<string, string | number>): Record<string, unknown> {
  const decoded = (value: string | number) => {
    if (typeof value !== 'string')
      return value
    try {
      const json = JSON.parse(value) as unknown
      return finiteJson(json) ? { json } : value
    }
    catch {
      return value
    }
  }
  return Object.fromEntries(Object.entries(recipe).map(([key, value]) => [key, decoded(value)]))
}
const finite = v.pipe(v.number(), v.finite())
const count = v.pipe(finite, v.integer(), v.minValue(0))
const indices = v.array(count)
const sha256 = v.pipe(v.string(), v.regex(/^[a-f0-9]{64}$/))
const headerSchema = v.strictObject({
  kind: v.literal(SIMULATED_CAPTURE_KIND),
  version: v.literal(SIMULATED_CAPTURE_VERSION),
  sha256,
  source: v.strictObject({
    scenario: v.strictObject({ id: v.string(), class: v.string(), seed: v.nullable(v.pipe(finite, v.integer())) }),
    scenarioVersion: count,
    seconds: v.pipe(finite, v.minValue(0)),
    warmupSeconds: v.pipe(finite, v.minValue(0)),
    recipe: v.record(v.string(), v.union([v.string(), finite])),
    gitSha: v.nullable(v.string()),
    dirty: v.nullable(v.boolean()),
  }),
  solver: v.strictObject({ backend: v.picklist(['bullet', 'secondary']), hangDegrees: v.nullable(finite) }),
  rig: v.strictObject({ assetSha256: v.nullable(sha256), bones: v.array(v.string()) }),
  pose: v.strictObject({ sha256, headerSha256: sha256, performerSha256: sha256 }),
  hz: v.pipe(finite, v.minValue(Number.MIN_VALUE)),
  frames: v.pipe(count, v.minValue(1)),
  scoredFrom: v.pipe(finite, v.minValue(0)),
  capturedAt: v.pipe(v.string(), v.isoTimestamp()),
  omitted: v.array(v.string()),
  tracks: v.strictObject({ rotation: indices, translation: indices }),
}) satisfies v.GenericSchema<unknown, SimulatedCaptureV1>

function layout(header: Pick<SimulatedCaptureV1, 'rig' | 'tracks' | 'frames'>) {
  const start = header.rig.bones.length * BONE_WIDTH
  const translation = header.tracks.rotation.length * 4
  const stride = translation + header.tracks.translation.length * 3
  return { start, translation, stride, length: start + header.frames * stride }
}

/** What a capture records of its run besides the frames. */
export type SimulatedCaptureRun = Omit<SimulatedCaptureV1, 'kind' | 'version' | 'sha256' | 'rig' | 'hz' | 'frames' | 'tracks'> & {
  readonly assetSha256: string | null
  readonly hz: number
}

/**
 * Captures a run's final skeleton through the runner's read-only `onFrame` hook, after each frame's whole pipeline
 * step. It only reads the mesh, so the run it watches is the run it would be without it.
 */
export class SimulatedCaptureRecorder {
  /** Every bone's local rotation and position at the end of each frame, as float32. */
  private readonly frames: Float32Array[] = []

  readonly onFrame = (frame: number, mesh: SkinnedMesh): void => {
    // The runner calls once per frame from 0; any other order would shift every frame after it.
    if (frame !== this.frames.length)
      throw new SimulatedCaptureRefusal(`the capture expected frame ${this.frames.length} and was given frame ${frame}`)
    const { bones } = mesh.skeleton
    const values = new Float32Array(bones.length * BONE_WIDTH)
    bones.forEach((bone, index) => {
      bone.quaternion.toArray(values, index * BONE_WIDTH)
      bone.position.toArray(values, index * BONE_WIDTH + 4)
    })
    this.frames.push(values)
  }

  /**
   * The capture as its header without the block's hash, which `sealCapture` adds, and the bytes of its float block. A
   * bone's rotation or position has a track only if it moved.
   */
  finish(mesh: SkinnedMesh, run: SimulatedCaptureRun): { header: Omit<SimulatedCaptureV1, 'sha256'>, data: Uint8Array } {
    const { frames } = this
    if (frames.length === 0)
      throw new SimulatedCaptureRefusal('the capture holds no frame')
    const moved = (index: number, from: number, to: number) => frames.some((values) => {
      for (let i = index * BONE_WIDTH + from; i < index * BONE_WIDTH + to; i++) {
        if (values[i] !== frames[0][i])
          return true
      }
      return false
    })
    const bones = mesh.skeleton.bones.map((_, index) => index)
    const rotation = bones.filter(index => moved(index, 0, 4))
    const translation = bones.filter(index => moved(index, 4, 7))
    const { assetSha256, ...rest } = run
    const header: Omit<SimulatedCaptureV1, 'sha256'> = {
      kind: SIMULATED_CAPTURE_KIND,
      version: SIMULATED_CAPTURE_VERSION,
      ...rest,
      rig: { assetSha256, bones: mesh.skeleton.bones.map(bone => bone.name) },
      frames: frames.length,
      tracks: { rotation, translation },
    }
    const view = new DataView(new ArrayBuffer(layout(header).length * 4))
    let offset = 0
    const write = (values: Float32Array, from: number, width: number) => {
      for (let i = from; i < from + width; i++, offset += 4)
        view.setFloat32(offset, values[i], true)
    }
    write(frames[0], 0, frames[0].length)
    for (const values of frames) {
      for (const index of rotation)
        write(values, index * BONE_WIDTH, 4)
      for (const index of translation)
        write(values, index * BONE_WIDTH + 4, 3)
    }
    return { header, data: new Uint8Array(view.buffer) }
  }
}

/** Reads a capture from its parsed header file and the bytes of its float block, and refuses one that does not hold together. */
export function parseSimulatedCapture(header: unknown, data: Uint8Array): SimulatedCapture {
  const parsed = v.safeParse(headerSchema, header)
  if (!parsed.success)
    throw new SimulatedCaptureRefusal(`not a ${SIMULATED_CAPTURE_KIND} version ${SIMULATED_CAPTURE_VERSION} header: ${v.summarize(parsed.issues)}`)
  const { rig, tracks, solver } = parsed.output
  if ([tracks.rotation, tracks.translation].some(list => list.some(index => index >= rig.bones.length)))
    throw new SimulatedCaptureRefusal('the header tracks a bone the rig does not have')
  if ((solver.backend === 'secondary') !== (solver.hangDegrees !== null))
    throw new SimulatedCaptureRefusal('the header names a hang setting for Bullet, or none for the secondary solver')
  const { length } = layout(parsed.output)
  if (data.byteLength !== length * 4)
    throw new SimulatedCaptureRefusal(`the float block holds ${data.byteLength} bytes, the header describes ${length * 4}: the capture is truncated or of another run`)
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
  const values = new Float32Array(length)
  for (let i = 0; i < length; i++)
    values[i] = view.getFloat32(i * 4, true)
  if (values.some(value => !Number.isFinite(value)))
    throw new SimulatedCaptureRefusal('the float block holds a value that is not finite')
  return { header: parsed.output, values }
}

/** Refuses a mesh that is not the capture's rig: another bone count or another bone name. */
export function checkCaptureRig(capture: SimulatedCapture, mesh: SkinnedMesh): void {
  const { bones } = mesh.skeleton
  const names = capture.header.rig.bones
  if (bones.length !== names.length || bones.some((bone, index) => bone.name !== names[index]))
    throw new SimulatedCaptureRefusal('the mesh is not the capture\'s rig: its bones differ')
}

/**
 * Sets every bone to its local pose at the end of one captured frame: the skeleton the run drew, physics and the bones
 * solved after it included. The mesh's own pose and the morph weights are the pose recording's to set.
 */
export function applySimulatedFrame(capture: SimulatedCapture, frame: number, mesh: SkinnedMesh): void {
  const { header, values } = capture
  if (!Number.isInteger(frame) || frame < 0 || frame >= header.frames)
    throw new SimulatedCaptureRefusal(`frame ${frame} is outside the capture's ${header.frames} frames`)
  const { bones } = mesh.skeleton
  bones.forEach((bone, index) => {
    bone.quaternion.fromArray(values, index * BONE_WIDTH)
    bone.position.fromArray(values, index * BONE_WIDTH + 4)
  })
  const { start, translation, stride } = layout(header)
  const at = start + frame * stride
  header.tracks.rotation.forEach((index, k) => bones[index].quaternion.fromArray(values, at + k * 4))
  header.tracks.translation.forEach((index, k) => bones[index].position.fromArray(values, at + translation + k * 3))
}

/**
 * Refuses a capture that is not of the pose recording beside it, by what both headers say: another model, bones,
 * clock, scenario or checkout. `checkReplaySide` also compares the hashes.
 */
export function checkCaptureBelongs(pose: PoseRecording, capture: SimulatedCapture): void {
  const p = pose.header
  const c = capture.header
  const refuse = (what: string) => {
    throw new SimulatedCaptureRefusal(`the capture does not belong to the pose recording beside it: ${what}`)
  }
  if (p.rig.assetSha256 !== c.rig.assetSha256)
    refuse('it names another model')
  if (!same(p.rig.bones, c.rig.bones))
    refuse('its bones differ')
  if (p.hz !== c.hz || p.frames !== c.frames || p.scoredFrom !== c.scoredFrom)
    refuse(`its clock differs: ${c.frames} frames at ${c.hz} Hz from ${c.scoredFrom} s, the recording has ${p.frames} at ${p.hz} Hz from ${p.scoredFrom} s`)
  if (!same(p.source.scenario, c.source.scenario) || p.source.gitSha !== c.source.gitSha || p.source.dirty !== c.source.dirty)
    refuse('it names another scenario, seed or checkout')
}

/**
 * Refuses two captures that cannot be compared: another model, rig, scenario, recipe or clock, or another performer
 * digest, which means the runs fed their physics different body motion. The checkout and the physics may differ: that
 * is what a comparison shows. So may `secondaryFault`, which writes into the skeleton after physics: a faulted run
 * beside its clean control shows the fault, and the performer digest still holds the body motion equal.
 */
export function checkReplayPair(a: SimulatedCapture, b: SimulatedCapture): void {
  const [x, y] = [a.header, b.header]
  const refuse = (what: string) => {
    throw new SimulatedCaptureRefusal(`the two runs cannot be compared: ${what}`)
  }
  if (x.rig.assetSha256 !== y.rig.assetSha256 || !same(x.rig.bones, y.rig.bones))
    refuse('they are of different models')
  if (!same(x.source.scenario, y.source.scenario) || x.source.scenarioVersion !== y.source.scenarioVersion || !same(recipeValue(withoutFault(x.source.recipe)), recipeValue(withoutFault(y.source.recipe)))
    || x.source.seconds !== y.source.seconds || x.source.warmupSeconds !== y.source.warmupSeconds) {
    refuse('they ran different recipes')
  }
  if (x.hz !== y.hz || x.frames !== y.frames || x.scoredFrom !== y.scoredFrom)
    refuse('their clocks differ')
  if (x.pose.performerSha256 !== y.pose.performerSha256)
    refuse('their body motion before physics differs')
}
