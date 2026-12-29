import type { ClipMaskGroup } from '../clip-mask'

import { softLimit } from '../dynamics'

export const BODY_TICK = 1 / 120
export const DEG = Math.PI / 180
export const SIDES = ['left', 'right'] as const
export type BodySide = typeof SIDES[number]

/**
 * A live channel buffer lent to be read. `slice` copies it; `subarray` allocates only the view, which reads only too.
 * `Readonly<Float32Array>` would not do: `fill`, `set`, `buffer` and the array that `forEach` hands its callback all write.
 */
export interface ReadonlyChannels extends ArrayLike<number>, Readonly<Iterable<number>>, Readonly<Pick<Float32Array, 'slice'>> {
  readonly subarray: (begin?: number, end?: number) => ReadonlyChannels
}

/**
 * The array a helper writes into. TypeScript takes a readonly index for a writable one, so an index signature alone
 * would accept `ReadonlyChannels`; `fill`, which every writable array has, keeps it out.
 */
export interface WritableChannels {
  [index: number]: number
  fill: (value: number) => unknown
}

/** Stable indices; append channels rather than inserting them. Pelvis is in leg lengths, all angles in radians. */
export const BODY_CHANNELS = [
  'pelvisX',
  'pelvisY',
  'pelvisZ',
  'hipsYaw',
  'hipsPitch',
  'hipsRoll',
  'lowerYaw',
  'lowerPitch',
  'lowerRoll',
  'midYaw',
  'midPitch',
  'midRoll',
  'upperYaw',
  'upperPitch',
  'upperRoll',
  'neckYaw',
  'neckPitch',
  'neckRoll',
  'headYaw',
  'headPitch',
  'headRoll',
  'leftClavElev',
  'leftClavProt',
  'leftFlex',
  'leftAbduct',
  'leftTwist',
  'leftElbow',
  'leftPron',
  'leftWflex',
  'leftWdev',
  'leftThumb0',
  'leftThumb1',
  'leftThumb2',
  'leftIndex0',
  'leftIndex1',
  'leftIndex2',
  'leftMiddle0',
  'leftMiddle1',
  'leftMiddle2',
  'leftRing0',
  'leftRing1',
  'leftRing2',
  'leftLittle0',
  'leftLittle1',
  'leftLittle2',
  'leftSpread',
  'leftOpposition',
  'leftFootPitch',
  'leftToeBend',
  'rightClavElev',
  'rightClavProt',
  'rightFlex',
  'rightAbduct',
  'rightTwist',
  'rightElbow',
  'rightPron',
  'rightWflex',
  'rightWdev',
  'rightThumb0',
  'rightThumb1',
  'rightThumb2',
  'rightIndex0',
  'rightIndex1',
  'rightIndex2',
  'rightMiddle0',
  'rightMiddle1',
  'rightMiddle2',
  'rightRing0',
  'rightRing1',
  'rightRing2',
  'rightLittle0',
  'rightLittle1',
  'rightLittle2',
  'rightSpread',
  'rightOpposition',
  'rightFootPitch',
  'rightToeBend',
] as const

export type BodyChannel = typeof BODY_CHANNELS[number]

export function channelIndex(channel: BodyChannel): number {
  return BODY_CHANNELS.indexOf(channel)
}

export function channelGroup(channel: BodyChannel): ClipMaskGroup {
  if (channel.startsWith('pelvis') || channel.startsWith('hips'))
    return 'lowerBody'
  if (channel.startsWith('neck') || channel.startsWith('head'))
    return 'head'
  for (const side of SIDES) {
    if (channel.startsWith(side)) {
      const index = channelIndex(channel) - channelIndex(`${side}ClavElev`)
      if (index >= 26)
        return `${side}LegIk`
      return index >= 9 ? `${side}Fingers` : `${side}Arm`
    }
  }
  return 'upperBody'
}

/** Each channel's clip-mask group, in `BODY_CHANNELS` order, so a tick never rescans the channel names. */
export const CHANNEL_GROUPS: readonly ClipMaskGroup[] = BODY_CHANNELS.map(channelGroup)

/** The share of a group a layer keeps while a clip owns it by `owned` (0-1): all when free, none from half ownership on. */
export function freeShare(owned: number): number {
  return Math.max(0, Math.min(1, 1 - 2 * owned))
}

const torsoLimits = [
  [-12, 12],
  [-10, 15],
  [-10, 10],
  [-15, 15],
  [-12, 25],
  [-12, 12],
  [-12, 12],
  [-10, 18],
  [-10, 10],
  [-8, 8],
  [-6, 10],
  [-6, 6],
  [-30, 30],
  [-22, 25],
  [-15, 15],
  [-40, 40],
  [-28, 32],
  [-20, 20],
] as const
const armLimits = [
  [-6, 22],
  [-14, 14],
  [-35, 150],
  [-35, 110],
  [-70, 60],
  [3, 142],
  [-85, 85],
  [-60, 65],
  [-20, 30],
] as const

/** The share of the trunk's channels a spine of one bone takes: one bone bends less than three would. */
export const ONE_BONE_TRUNK_SHARE = 0.8

/**
 * How far to a side the pelvis goes before its bound starts to hold it back, leg lengths: as far as the relaxed stand
 * of the capture parks (`fit.pelvis.parked.p95` of `packages/lab-tools/fixtures/motion3d/stand-v2.json`, which a lab
 * test holds equal to this). The soft limit is free over the inner 0.8 of a bound.
 */
export const PELVIS_SIDE_FREE = 0.1886

/**
 * How far the hips roll from level before their bound starts to hold them back, degrees: as far as the relaxed stand of
 * the capture rolls them while she stands (`fit.hipsRoll.parked.p95` of
 * `packages/lab-tools/fixtures/motion3d/stand-v2.json`, which a lab test holds equal to this), so a deep park and the
 * contrapposto act's cock of the hip on top of it stay free. The soft limit is free over the inner 0.8 of a bound.
 */
export const HIPS_ROLL_FREE = 9.284
const HIPS_ROLL = BODY_CHANNELS.indexOf('hipsRoll')

/** Bounds align with BODY_CHANNELS. Float32 endpoints include the returned buffer's rounding. */
export const JOINT_LIMITS: readonly (readonly [number, number])[] = BODY_CHANNELS.map((_, index) => {
  if (index === 0)
    return [-PELVIS_SIDE_FREE / 0.8, PELVIS_SIDE_FREE / 0.8]
  if (index < 3)
    return [-0.12, 0.12]
  if (index === HIPS_ROLL)
    return [Math.fround(-HIPS_ROLL_FREE / 0.8 * DEG), Math.fround(HIPS_ROLL_FREE / 0.8 * DEG)]
  if (index < 21) {
    const [min, max] = torsoLimits[index - 3]
    return [Math.fround(min * DEG), Math.fround(max * DEG)]
  }
  const arm = (index - 21) % 28
  const bounds = arm < 9
    ? armLimits[arm]
    : arm < 24
      ? ([[-10, 90], [0, 100], [0, 70]] as const)[(arm - 9) % 3]
      : ([[-15, 15], [0, 60], [-35, 20], [0, 45]] as const)[arm - 24]
  return [Math.fround(bounds[0] * DEG), Math.fround(bounds[1] * DEG)]
})

/** Nonnegative joints need a zero fixed point: a tanh lower knee would bend a neutral toe. */
export function limitChannel(index: number, value: number): number {
  const [min, max] = JOINT_LIMITS[index]
  const knee = 0.1 * max
  if (min === 0 && value < knee) {
    if (value <= 0)
      return 0
    const t = value / knee
    // C1 at zero and at the identity region, with no change to the upper tanh knee.
    return knee * t * t * (2 - t)
  }
  return softLimit(value, min, max)
}

/**
 * How the performer shares one head rotation between the neck and head channels: posture's attitude, accent, and sway,
 * the stabilising counter (`steadyHead`), and the gait's head counter.
 */
export const NECK_HEAD_SPLIT = { neck: 0.35, head: 0.65 } as const

/** Contiguous blocks let the stack and FK use numeric buffers without property allocation. */
export const ARM_START = { left: 21, right: 49 } as const
export const TORSO_START = [6, 9, 12] as const
