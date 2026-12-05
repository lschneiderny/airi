const TRUNK = ['hips', 'lower', 'lowerHips', 'mid', 'upper', 'neck', 'head'] as const
const ARM = ['ClavElev', 'ClavProt', 'Flex', 'Abduct', 'Twist', 'Elbow', 'Pron', 'Wflex', 'Wdev'] as const

/**
 * What a captured clip stores per frame, rig-independent. `pelvisSide` is the pelvis's sideways offset from the midpoint
 * of the ankles in half ankle spacings, positive toward the character's left, so 1 stands it over the left ankle on any
 * rig; `pelvisY` and `pelvisZ` are leg lengths. Every other channel is an angle in radians with the meaning of the
 * performer's channel of the same name (`BODY_CHANNELS`): yaw, pitch and roll of each trunk control, then each arm's
 * nine joint angles from a straight-down arm. The lower trunk is stored twice, from the root (`lower*`) and from the
 * hips (`lowerHips*`), because a rig's spine hangs from either.
 */
export const CAPTURED_CHANNELS = [
  'pelvisSide',
  'pelvisY',
  'pelvisZ',
  ...TRUNK.flatMap(part => [`${part}Yaw`, `${part}Pitch`, `${part}Roll`] as const),
  ...(['left', 'right'] as const).flatMap(side => ARM.map(joint => `${side}${joint}` as const)),
] as const

export type CapturedChannel = typeof CAPTURED_CHANNELS[number]

const COUNT = CAPTURED_CHANNELS.length
const index = (channel: CapturedChannel) => CAPTURED_CHANNELS.indexOf(channel)
const LEFT_ARM = index('leftClavElev')
const RIGHT_ARM = index('rightClavElev')
/** The channels a mirror negates: the sideways pelvis offset and every trunk yaw and roll. */
const MIRROR_NEGATED = CAPTURED_CHANNELS.flatMap((channel, c) => channel === 'pelvisSide' || (c < LEFT_ARM && (channel.endsWith('Yaw') || channel.endsWith('Roll'))) ? [c] : [])

/** One quantisation step of a stored value: radians, leg lengths or half ankle spacings. */
export const CAPTURED_SCALE = 1e-4

/** The committed form of a library: every clip's frames as base64 little-endian int16, `CAPTURED_SCALE` per step. */
/** A capture dataset, with the credit its licence requires. */
export interface CapturedSource {
  readonly dataset: string
  readonly license: string
  readonly attribution: string
  readonly url: string
}

export interface CapturedLibraryFile {
  readonly version: 1
  /** The capture data the clips were solved from. */
  readonly source: CapturedSource
  /** The capture data the idle clips were solved from, when it is not `source`. */
  readonly idleSource?: CapturedSource
  readonly channels: readonly string[]
  readonly idle: readonly { readonly id: string, readonly hz: number, readonly frames: number, readonly data: string }[]
  /**
   * Walk strides, each resampled to `samples` frames from one left heel strike to the next and made periodic, so any
   * stride follows any other. `strideSeconds` and `speed` (leg lengths per second) are the means over the strides.
   */
  readonly walk: { readonly id: string, readonly samples: number, readonly strides: number, readonly strideSeconds: number, readonly speed: number, readonly data: string }
}

export interface CapturedIdleClip {
  readonly id: string
  readonly hz: number
  readonly frames: number
  /** `frames` rows of `CAPTURED_CHANNELS`. */
  readonly values: Float32Array
  /** The clip's mean pose, one row: the stand it holds. Its `pelvisSide` is the foot the stand's weight is toward. */
  readonly mean: Float32Array
}

export interface CapturedLibrary {
  /** Each stored idle clip, one standing take, followed by its mirror image. */
  readonly idle: readonly CapturedIdleClip[]
  /** `strides` rows of `samples` frames; each stored stride is followed by its mirror image. */
  readonly walk: { readonly samples: number, readonly strides: number, readonly strideSeconds: number, readonly speed: number, readonly values: Float32Array }
  /** Mean shoulder abduction of the idle clips' stands, radians: the hang the capture's arm swings are measured around. */
  readonly hangAbduct: number
}

export class CapturedLibraryError extends Error {
  override readonly name = 'CapturedLibraryError'
}

export function encodeCaptured(values: Float32Array): string {
  const bytes = new Uint8Array(values.length * 2)
  const view = new DataView(bytes.buffer)
  for (let i = 0; i < values.length; i++) {
    const step = Math.round(values[i] / CAPTURED_SCALE)
    if (!(Math.abs(step) <= 32767))
      throw new CapturedLibraryError(`value ${values[i]} at ${i} does not fit the library's range`)
    view.setInt16(i * 2, step, true)
  }
  let binary = ''
  for (let i = 0; i < bytes.length; i += 8192)
    binary += String.fromCharCode(...bytes.subarray(i, i + 8192))
  return btoa(binary)
}

function decode(data: string, length: number, what: string): Float32Array {
  const binary = atob(data)
  if (binary.length !== length * 2)
    throw new CapturedLibraryError(`${what} holds ${binary.length / 2} values, expected ${length}`)
  const values = new Float32Array(length)
  for (let i = 0; i < length; i++) {
    const step = binary.charCodeAt(i * 2) | binary.charCodeAt(i * 2 + 1) << 8
    values[i] = (step >= 32768 ? step - 65536 : step) * CAPTURED_SCALE
  }
  return values
}

/** The frame as the mirrored performer moves it: the arms swapped, the sideways offset and the trunk's yaw and roll negated. */
export function mirrorCapturedFrame(values: Float32Array, from: number, out: Float32Array, to: number): void {
  for (let c = 0; c < LEFT_ARM; c++)
    out[to + c] = values[from + c]
  for (const c of MIRROR_NEGATED)
    out[to + c] = -values[from + c]
  for (let j = 0; j < ARM.length; j++) {
    out[to + LEFT_ARM + j] = values[from + RIGHT_ARM + j]
    out[to + RIGHT_ARM + j] = values[from + LEFT_ARM + j]
  }
}

/** Decodes a library file and adds each clip's mirror image; refuses a file whose channels are not this build's. */
export function decodeCapturedLibrary(file: CapturedLibraryFile): CapturedLibrary {
  if (file.version !== 1)
    throw new CapturedLibraryError(`unknown library version ${String(file.version)}`)
  if (file.channels.length !== COUNT || file.channels.some((channel, c) => channel !== CAPTURED_CHANNELS[c]))
    throw new CapturedLibraryError('the library was built for other channels; rebuild it')
  if (!file.idle.length)
    throw new CapturedLibraryError('the library has no idle clip')
  const idle: CapturedIdleClip[] = []
  let abduct = 0
  let abductCount = 0
  for (const clip of file.idle) {
    if (!(clip.frames >= 4) || !(clip.hz > 0))
      throw new CapturedLibraryError(`idle clip ${clip.id} is too short`)
    const values = decode(clip.data, clip.frames * COUNT, `idle clip ${clip.id}`)
    const mirrored = new Float32Array(values.length)
    const mean = new Float32Array(COUNT)
    const mirroredMean = new Float32Array(COUNT)
    for (let f = 0; f < clip.frames; f++) {
      mirrorCapturedFrame(values, f * COUNT, mirrored, f * COUNT)
      for (let c = 0; c < COUNT; c++)
        mean[c] += values[f * COUNT + c] / clip.frames
    }
    mirrorCapturedFrame(mean, 0, mirroredMean, 0)
    abduct += mean[LEFT_ARM + 3] + mean[RIGHT_ARM + 3]
    abductCount += 2
    idle.push({ id: clip.id, hz: clip.hz, frames: clip.frames, values, mean }, { id: `${clip.id}-mirrored`, hz: clip.hz, frames: clip.frames, values: mirrored, mean: mirroredMean })
  }
  const { samples, strides } = file.walk
  if (!(strides >= 1) || !(samples >= 8) || samples % 2 !== 0)
    throw new CapturedLibraryError('the library has no walk stride')
  const stored = decode(file.walk.data, strides * samples * COUNT, 'the walk')
  const walk = new Float32Array(stored.length * 2)
  for (let k = 0; k < strides; k++) {
    for (let s = 0; s < samples; s++) {
      const from = (k * samples + s) * COUNT
      walk.set(stored.subarray(from, from + COUNT), (2 * k * samples + s) * COUNT)
      // The mirrored stride starts at its own left heel strike, which is the stored stride's right one.
      mirrorCapturedFrame(stored, (k * samples + (s + samples / 2) % samples) * COUNT, walk, ((2 * k + 1) * samples + s) * COUNT)
    }
  }
  return {
    idle,
    walk: { samples, strides: strides * 2, strideSeconds: file.walk.strideSeconds, speed: file.walk.speed, values: walk },
    hangAbduct: abduct / abductCount,
  }
}
