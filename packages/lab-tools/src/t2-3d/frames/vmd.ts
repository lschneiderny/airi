import type { DecodedMotionTrace } from '@proj-airi/qa-tools/t2-3d/read-trace'

import type { Quat, Vec3 } from '../metrics'
import type { FrameRig } from './pose'

import { conjugate, multiply, normalize, rotate, sub } from '@proj-airi/qa-tools/t2-3d/metrics/math'

import { poseFrame } from './pose'

/** VMD keys frames at 30 per second; a headless trace samples at 60 Hz, so every second trace frame becomes a key. */
export const VMD_FPS = 30
const TRACE_HZ = 60

/** One bone key in MMD's left-handed model axes: the bone's local offset from bind and its local rotation. */
export interface VmdBoneKey {
  readonly bone: string
  readonly frame: number
  readonly position: Vec3
  readonly rotation: Quat
}

export interface VmdMotion {
  /** Written to the header; MMD only warns when it differs from the loaded model, so an unencodable name is left empty. */
  readonly modelName: string
  readonly keys: readonly VmdBoneKey[]
  /** IK bones switched off by one property key at frame 0, so the keyed FK pose is what plays. */
  readonly ikOff: readonly string[]
}

export class VmdRefusal extends Error {
  override readonly name = 'VmdRefusal'
}

let shiftJisTable: Map<string, readonly number[]> | null = null

/**
 * Unicode to Shift-JIS (Windows-31J, the code page MMD and mmd_tools read), inverted from the runtime's WHATWG
 * `shift_jis` decoder: no workspace package encodes Shift-JIS, and the decoder already holds the whole table.
 */
function shiftJis(): Map<string, readonly number[]> {
  if (shiftJisTable)
    return shiftJisTable
  const decoder = new TextDecoder('shift_jis')
  const table = new Map<string, readonly number[]>()
  const add = (bytes: number[]) => {
    const char = decoder.decode(Uint8Array.from(bytes))
    // The first code wins where two codes decode to one character, as Windows-31J encoders prefer the lower code.
    if (char.length === 1 && char !== '�' && !table.has(char))
      table.set(char, bytes)
  }
  for (let byte = 0; byte < 0x80; byte++)
    add([byte])
  for (let byte = 0xA1; byte <= 0xDF; byte++)
    add([byte])
  for (let lead = 0x81; lead <= 0xFC; lead++) {
    if (lead > 0x9F && lead < 0xE0)
      continue
    for (let trail = 0x40; trail <= 0xFC; trail++) {
      if (trail !== 0x7F)
        add([lead, trail])
    }
  }
  shiftJisTable = table
  return table
}

/** `text` in Shift-JIS, zero-padded to a `size`-byte field; null when a character has no Shift-JIS form or the text does not fit. */
export function shiftJisField(text: string, size: number): Uint8Array | null {
  const table = shiftJis()
  const bytes: number[] = []
  for (const char of text) {
    const encoded = table.get(char)
    if (!encoded)
      return null
    bytes.push(...encoded)
  }
  if (bytes.length > size)
    return null
  const field = new Uint8Array(size)
  field.set(bytes)
  return field
}

/**
 * Bézier control points (20, 20) and (107, 107) on all four curves (x, y, z, rotation): a straight line, so keys play
 * linearly. Row 0 holds x1 of each curve, then y1, x2, y2; rows 1 to 3 repeat row 0 shifted by one byte each, the layout
 * MMD writes and mmd_tools reads its y, z and rotation curves from.
 */
const LINEAR_INTERPOLATION = (() => {
  const row = [...Array.from<number>({ length: 8 }).fill(20), ...Array.from<number>({ length: 8 }).fill(107)]
  const bytes = new Uint8Array(64)
  for (let shift = 0; shift < 4; shift++)
    bytes.set(row.slice(shift), shift * 16)
  return bytes
})()

const SIGNATURE = 'Vocaloid Motion Data 0002'

/** The VMD file of `motion`: header, bone keys, empty morph, camera, light and self-shadow sections, and the IK switch. */
export function encodeVmd(motion: VmdMotion): Uint8Array {
  const field = (text: string, size: number, what: string) => {
    const bytes = shiftJisField(text, size)
    if (!bytes)
      throw new VmdRefusal(`${what} ${text} has no Shift-JIS form of at most ${size} bytes, so MMD could not match it`)
    return bytes
  }
  const keyBytes = 15 + 4 + 12 + 16 + 64
  const ikBytes = motion.ikOff.length ? 4 + 1 + 4 + motion.ikOff.length * 21 : 0
  const buffer = new ArrayBuffer(30 + 20 + 4 + motion.keys.length * keyBytes + 4 * 5 + ikBytes)
  const bytes = new Uint8Array(buffer)
  const view = new DataView(buffer)
  let at = 0
  const put = (data: Uint8Array) => {
    bytes.set(data, at)
    at += data.length
  }
  const u32 = (value: number) => {
    view.setUint32(at, value, true)
    at += 4
  }
  const f32 = (values: readonly number[]) => {
    for (const value of values) {
      view.setFloat32(at, value, true)
      at += 4
    }
  }
  put(new TextEncoder().encode(SIGNATURE))
  at = 30
  put(shiftJisField(motion.modelName, 20) ?? new Uint8Array(20))
  u32(motion.keys.length)
  const names = new Map<string, Uint8Array>()
  for (const key of motion.keys) {
    const name = names.get(key.bone) ?? field(key.bone, 15, 'bone')
    names.set(key.bone, name)
    put(name)
    u32(key.frame)
    f32(key.position)
    f32(key.rotation)
    put(LINEAR_INTERPOLATION)
  }
  // Morph, camera, light and self-shadow keys: none.
  for (let section = 0; section < 4; section++)
    u32(0)
  u32(motion.ikOff.length ? 1 : 0)
  if (motion.ikOff.length) {
    u32(0)
    bytes[at++] = 1 // the model is shown
    u32(motion.ikOff.length)
    for (const name of motion.ikOff) {
      put(field(name, 20, 'IK bone'))
      bytes[at++] = 0 // off
    }
  }
  return bytes
}

/**
 * three-mmd loads a VMD by mirroring z: a position (x, y, z) becomes (x, y, -z) and a rotation (x, y, z, w) becomes
 * (-x, -y, z, w) (`@moeru/three-mmd` dist/index.js, the bone tracks of its animation builder). Both are their own
 * inverse, so the same flip takes a three local transform back to VMD.
 */
const vmdPosition = (p: Vec3): Vec3 => [p[0], p[1], -p[2]]
const vmdRotation = (q: Quat): Quat => [-q[0], -q[1], q[2], q[3]]

/**
 * Bone keys for every second trace frame, posed as `lab:motion3d clip --pose trace` poses them. Traced bones take their
 * local rotation under the posed parent; untraced root-level bones (全ての親, or センター on a rig without it) take the
 * translation that carries the hips to the trace's root. Every other bone is left unkeyed: at bind, or turned by
 * MMD's own append (grant) solve, which `poseFrame` mirrors, or by physics.
 */
export function vmdBoneKeys(rig: FrameRig, input: DecodedMotionTrace): VmdBoneKey[] {
  // A rendered trace's rate is a median over uneven frames, so only a headless run's fixed 60 Hz halves exactly.
  if (input.trace.source.level !== 't2-3d' || input.trace.hz !== TRACE_HZ)
    throw new VmdRefusal(`the trace is a ${input.trace.source.level} trace at ${input.trace.hz} Hz; only a ${TRACE_HZ} Hz headless (t2-3d) run resamples to ${VMD_FPS} fps by dropping every second frame`)
  const traced = new Set(input.trace.rig.bones)
  const keyed = rig.bones.flatMap((bone, index) => (bone.slot && traced.has(bone.slot)) || (bone.parent < 0 && !bone.physics) ? [index] : [])
  const step = TRACE_HZ / VMD_FPS
  const keys: VmdBoneKey[] = []
  const previous = new Map<number, Quat>()
  for (let frame = 0; frame < input.trace.frames; frame += step) {
    const posed = poseFrame(rig, input, frame, 'trace')
    for (const index of keyed) {
      const bone = rig.bones[index]
      const parent = bone.parent >= 0 ? rig.bones[bone.parent] : null
      // three's local transform of the bone, now and at bind: VMD keys the local rotation and the offset from bind.
      const toParent = parent ? conjugate(posed.rotations[bone.parent]) : [0, 0, 0, 1] as const
      const local = normalize(multiply(toParent, posed.rotations[index]))
      const position = parent ? rotate(toParent, sub(posed.positions[index], posed.positions[bone.parent])) : posed.positions[index]
      const bindPosition = parent ? rotate(conjugate(parent.bindRotation), sub(bone.bindPosition, parent.bindPosition)) : bone.bindPosition
      // Keys interpolate component-wise in Blender, so each key stays on the hemisphere of the one before it.
      const before = previous.get(index)
      const rotation: Quat = before && before[0] * local[0] + before[1] * local[1] + before[2] * local[2] + before[3] * local[3] < 0
        ? [-local[0], -local[1], -local[2], -local[3]]
        : local
      previous.set(index, rotation)
      keys.push({ bone: bone.name, frame: frame / step, position: vmdPosition(sub(position, bindPosition)), rotation: vmdRotation(rotation) })
    }
  }
  return keys
}
