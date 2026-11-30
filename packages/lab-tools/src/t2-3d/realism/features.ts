import type { PoseTrack } from './body-pose'

import { armSegmentsFromAngles, poseChannel, PoseRefusal } from './body-pose'

/**
 * Window features of a `PoseTrack`, in two groups. `amount` says how much and where she moves: hand placement, the size
 * of the gesture space, trunk and head sway. It differs between styles of real people as much as between real and
 * generated motion. `manner` says how she moves, free of size: the shape of the speed profile, how often she holds
 * still, the motion's effective frequencies, and how the joints move together. A generated motion can match a person's
 * amount and still read as machine-made through its manner.
 */
export const FEATURES = [
  { id: 'hand.height', group: 'amount', unit: 'arm lengths', note: 'mean hand height above the shoulder, both hands' },
  { id: 'hand.forward', group: 'amount', unit: 'arm lengths', note: 'mean hand distance in front of the shoulder' },
  { id: 'hand.outward', group: 'amount', unit: 'arm lengths', note: 'mean hand distance out from the shoulder' },
  { id: 'hand.space', group: 'amount', unit: 'arm lengths', note: 'RMS spread of each hand about its mean' },
  { id: 'hand.speed', group: 'amount', unit: 'arm lengths/s', note: 'mean hand speed in the chest frame' },
  { id: 'hand.asymmetry', group: 'amount', unit: 'share', note: 'difference of the two hands\' mean speeds over their sum' },
  { id: 'elbow.mean', group: 'amount', unit: 'rad', note: 'mean elbow bend' },
  { id: 'trunk.pitch', group: 'amount', unit: 'rad', note: 'mean forward lean of the chest' },
  { id: 'trunk.sway', group: 'amount', unit: 'rad', note: 'RMS of the trunk angles about their means' },
  { id: 'head.pitch', group: 'amount', unit: 'rad', note: 'mean head pitch against the chest' },
  { id: 'head.sway', group: 'amount', unit: 'rad', note: 'RMS of the head angles about their means' },
  { id: 'hand.peakiness', group: 'manner', unit: 'log ratio', note: 'log of P90 hand speed over mean hand speed' },
  { id: 'hand.stillness', group: 'manner', unit: 'share', note: 'share of frames a hand moves under a quarter of its window mean speed' },
  { id: 'hand.frequency', group: 'manner', unit: 'Hz', note: 'RMS hand acceleration over 2 pi RMS hand speed' },
  { id: 'hand.jerkFrequency', group: 'manner', unit: 'Hz', note: 'RMS hand jerk over 2 pi RMS hand acceleration; pops and jitter raise it' },
  { id: 'arm.elbowHand', group: 'manner', unit: 'r', note: 'correlation of elbow speed with hand speed' },
  { id: 'arm.bilateral', group: 'manner', unit: 'r', note: 'correlation of the two hands\' speeds' },
  { id: 'trunk.hand', group: 'manner', unit: 'r', note: 'correlation of trunk speed with hand speed' },
  { id: 'head.hand', group: 'manner', unit: 'r', note: 'correlation of head speed with hand speed' },
  { id: 'head.trunk', group: 'manner', unit: 'r', note: 'correlation of head speed with trunk speed' },
  { id: 'head.frequency', group: 'manner', unit: 'Hz', note: 'RMS head acceleration over 2 pi RMS head speed' },
  { id: 'head.stillness', group: 'manner', unit: 'share', note: 'share of frames the head moves under a quarter of its window mean speed' },
  { id: 'trunk.frequency', group: 'manner', unit: 'Hz', note: 'RMS trunk acceleration over 2 pi RMS trunk speed' },
] as const
export type FeatureGroup = typeof FEATURES[number]['group']

/** 4 s holds a gesture phrase or a few idle shifts; 2 s hops keep neighbouring windows half independent. */
export const WINDOW_SECONDS = 4
export const HOP_SECONDS = 2
/** A centred moving average this many frames wide (83 ms at 60 Hz) before differentiating, applied to every source alike. */
const SMOOTH_FRAMES = 5
/** Speeds under this share of the window mean count as holding still. */
const STILL_SHARE = 0.25
/** Hand speed floor (arm lengths/s) under which ratios and correlations of a window read as frozen instead of dividing noise. */
const FROZEN_HAND = 1e-3
/** Angular speed floor (rad/s) for the head and trunk, as `FROZEN_HAND`. */
const FROZEN_ANGLE = 1e-3
/** Canonical arm proportions, so hand placement does not depend on a rig's or a performer's limb lengths. */
const UPPER_SHARE = 0.53

export interface FeatureWindow {
  /** Trace seconds of the window's first frame. */
  readonly start: number
  readonly values: readonly number[]
}

function smooth(x: Float64Array): Float64Array {
  const half = SMOOTH_FRAMES >> 1
  return Float64Array.from(x, (_, i) => {
    let sum = 0
    let count = 0
    for (let k = Math.max(0, i - half); k <= Math.min(x.length - 1, i + half); k++) {
      sum += x[k]
      count++
    }
    return sum / count
  })
}

function derivative(series: readonly Float64Array[], hz: number): Float64Array[] {
  return series.map(x => Float64Array.from({ length: Math.max(0, x.length - 1) }, (_, i) => (x[i + 1] - x[i]) * hz))
}

function norm(series: readonly Float64Array[]): Float64Array {
  return Float64Array.from({ length: series[0].length }, (_, i) => Math.hypot(...series.map(x => x[i])))
}

function mean(x: ArrayLike<number>, from = 0, to = x.length) {
  let sum = 0
  for (let i = from; i < to; i++)
    sum += x[i]
  return to > from ? sum / (to - from) : 0
}
function rmsOf(x: ArrayLike<number>, from: number, to: number) {
  let sum = 0
  for (let i = from; i < to; i++)
    sum += x[i] * x[i]
  return to > from ? Math.sqrt(sum / (to - from)) : 0
}
function spread(x: ArrayLike<number>, from: number, to: number): number {
  const m = mean(x, from, to)
  let sum = 0
  for (let i = from; i < to; i++)
    sum += (x[i] - m) ** 2
  return to > from ? sum / (to - from) : 0
}
/** Pearson r; 0 when either side is frozen, since a frozen joint carries no coupling. */
function correlation(a: ArrayLike<number>, b: ArrayLike<number>, from: number, to: number, floor: number): number {
  if (rmsOf(a, from, to) < floor || rmsOf(b, from, to) < floor)
    return 0
  const ma = mean(a, from, to)
  const mb = mean(b, from, to)
  let ab = 0
  let aa = 0
  let bb = 0
  for (let i = from; i < to; i++) {
    ab += (a[i] - ma) * (b[i] - mb)
    aa += (a[i] - ma) ** 2
    bb += (b[i] - mb) ** 2
  }
  return aa > 0 && bb > 0 ? ab / Math.sqrt(aa * bb) : 0
}
function stillness(speed: ArrayLike<number>, from: number, to: number, floor: number): number {
  const m = mean(speed, from, to)
  if (m < floor)
    return 1
  let still = 0
  for (let i = from; i < to; i++)
    still += speed[i] < STILL_SHARE * m ? 1 : 0
  return still / (to - from)
}
function percentile(x: ArrayLike<number>, from: number, to: number, p: number): number {
  const sorted = Array.prototype.slice.call(x, from, to).sort((a: number, b: number) => a - b) as number[]
  return sorted.length ? sorted[Math.floor(p * (sorted.length - 1))] : 0
}
/** RMS of a signal's derivative over 2 pi times its own RMS: the frequency a sinusoid of the same shape would have. */
function frequency(signal: ArrayLike<number>, derived: ArrayLike<number>, from: number, to: number, floor: number): number {
  const base = rmsOf(signal, from, to)
  return base < floor ? 0 : rmsOf(derived, from, Math.min(to, derived.length)) / (2 * Math.PI * base)
}

/** The frame rate features are read at: the human clips' and the headless runs'. Smoothing and windows count frames. */
const FEATURE_HZ = 60
/** Share of a frame interval a frame's time may miss the even grid by; a rendered trace that drops frames is refused. */
const GRID_TOLERANCE = 0.1

/** Every full window of the track, `HOP_SECONDS` apart. A track shorter than one window yields none. */
export function featureWindows(track: PoseTrack): FeatureWindow[] {
  const { hz } = track
  if (hz !== FEATURE_HZ)
    throw new PoseRefusal(`Features are read at ${FEATURE_HZ} Hz; the track is ${hz} Hz`)
  for (let i = 1; i < track.frames; i++) {
    if (Math.abs((track.times[i] - track.times[0]) * hz - i) > GRID_TOLERANCE)
      throw new PoseRefusal(`Frame ${i} is off the track's even ${hz} Hz grid`)
  }
  const channel = (name: Parameters<typeof poseChannel>[1]) => smooth(poseChannel(track, name))
  const hands = (['left', 'right'] as const).map((side) => {
    // Flex and twist wrap at pi, so the hand is placed from the raw angles and its position smoothed instead.
    const flex = poseChannel(track, `${side}Flex`)
    const abduct = poseChannel(track, `${side}Abduct`)
    const twist = poseChannel(track, `${side}Twist`)
    const rawElbow = poseChannel(track, `${side}Elbow`)
    const raw = [new Float64Array(track.frames), new Float64Array(track.frames), new Float64Array(track.frames)]
    const sigma = side === 'left' ? 1 : -1
    for (let i = 0; i < track.frames; i++) {
      const { upper, forearm } = armSegmentsFromAngles({ flex: flex[i], abduct: abduct[i], twist: twist[i], elbow: rawElbow[i] }, side)
      // Outward is positive on either side.
      raw[0][i] = sigma * (UPPER_SHARE * upper[0] + (1 - UPPER_SHARE) * forearm[0])
      raw[1][i] = UPPER_SHARE * upper[1] + (1 - UPPER_SHARE) * forearm[1]
      raw[2][i] = UPPER_SHARE * upper[2] + (1 - UPPER_SHARE) * forearm[2]
    }
    const axes = raw.map(smooth)
    const elbow = smooth(rawElbow)
    const velocity = derivative(axes, hz)
    const acceleration = derivative(velocity, hz)
    const jerk = derivative(acceleration, hz)
    return { axes, elbow, speed: norm(velocity), acceleration: norm(acceleration), jerk: norm(jerk), elbowSpeed: Float64Array.from(derivative([elbow], hz)[0], Math.abs) }
  })
  const angular = (names: readonly Parameters<typeof poseChannel>[1][]) => {
    const angles = names.map(channel)
    const velocity = derivative(angles, hz)
    return { angles, speed: norm(velocity), acceleration: norm(derivative(velocity, hz)) }
  }
  const trunk = angular(['trunkYaw', 'trunkPitch', 'trunkRoll'])
  const head = angular(['headYaw', 'headPitch', 'headRoll'])
  const handSpeed = Float64Array.from(hands[0].speed, (v, i) => (v + hands[1].speed[i]) / 2)
  const size = Math.round(WINDOW_SECONDS * hz)
  const hop = Math.round(HOP_SECONDS * hz)
  const windows: FeatureWindow[] = []
  // Speeds are one frame shorter than the track, accelerations two, jerks three; windows stay inside the jerk span.
  for (let from = 0; from + size <= track.frames - 3; from += hop) {
    const to = from + size
    const both = (f: (hand: typeof hands[number]) => number) => (f(hands[0]) + f(hands[1])) / 2
    const handMean = both(h => mean(h.speed, from, to))
    windows.push({
      start: track.times[from],
      values: [
        both(h => mean(h.axes[1], from, to)),
        both(h => mean(h.axes[2], from, to)),
        both(h => mean(h.axes[0], from, to)),
        both(h => Math.sqrt(h.axes.reduce((sum, axis) => sum + spread(axis, from, to), 0))),
        handMean,
        Math.abs(mean(hands[0].speed, from, to) - mean(hands[1].speed, from, to)) / (2 * handMean + FROZEN_HAND),
        both(h => mean(h.elbow, from, to)),
        mean(trunk.angles[1], from, to),
        Math.sqrt(trunk.angles.reduce((sum, axis) => sum + spread(axis, from, to), 0)),
        mean(head.angles[1], from, to),
        Math.sqrt(head.angles.reduce((sum, axis) => sum + spread(axis, from, to), 0)),
        both(h => Math.log((percentile(h.speed, from, to, 0.9) + FROZEN_HAND) / (mean(h.speed, from, to) + FROZEN_HAND))),
        both(h => stillness(h.speed, from, to, FROZEN_HAND)),
        both(h => frequency(h.speed, h.acceleration, from, to, FROZEN_HAND)),
        both(h => frequency(h.acceleration, h.jerk, from, to, FROZEN_HAND)),
        both(h => correlation(h.elbowSpeed, h.speed, from, to, FROZEN_ANGLE)),
        correlation(hands[0].speed, hands[1].speed, from, to, FROZEN_HAND),
        correlation(trunk.speed, handSpeed, from, to, FROZEN_ANGLE),
        correlation(head.speed, handSpeed, from, to, FROZEN_ANGLE),
        correlation(head.speed, trunk.speed, from, to, FROZEN_ANGLE),
        frequency(head.speed, head.acceleration, from, to, FROZEN_ANGLE),
        stillness(head.speed, from, to, FROZEN_ANGLE),
        frequency(trunk.speed, trunk.acceleration, from, to, FROZEN_ANGLE),
      ],
    })
  }
  return windows
}
