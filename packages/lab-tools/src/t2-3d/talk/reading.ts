import type { DecodedMotionTrace } from '@proj-airi/qa-tools/t2-3d/read-trace'

import type { PreparedTrace } from '../metrics'
import type { FrameSpan } from './voice'

import { TALK_TRUNK_BANDS } from '@proj-airi/motion-driver-humanoid/performance'
import { SpeechOnsetDetector } from '@proj-airi/motion-driver-natural/speech-emphasis'
import { conjugate, HZ, multiply, rotate, yawQuat } from '@proj-airi/qa-tools/t2-3d/metrics/math'

import { percentile } from '../gate/bands'
import { prepareTrace } from '../metrics'
import { butterworth } from '../metrics/filter'
import { handPath, traceParent } from '../reports/kinematics'
import { talkSpans } from './voice'

const DEG = 180 / Math.PI
/** A stretch of talk is read in windows this long, each starting half a window after the last. */
const WINDOW_SECONDS = 4
/** Rotation faster than this is the capture's noise and a rig's jitter; every series is smoothed under it. */
const SMOOTH_HZ = 6
/**
 * The rates a rotation is split by: `mid` holds a head's nods, turns and tilts, `fast` what is quicker than they are,
 * and `slow` the trunk's and the hips' nods and leans of about a second and longer.
 */
export const TALK_BANDS = TALK_TRUNK_BANDS
/** A reversal of a rotation counts as a swing from this size, degrees. */
const SWING_DEGREES = 2
/** A hand's stroke counts from this much travel, arm lengths. */
const STROKE_TRAVEL = 0.1
/** A stroke is made alone when no stroke of the other hand peaks within this many seconds. */
const TOGETHER_SECONDS = 0.25
/** A part's vigour is its mean speed in stretches this long, one after the other. */
const VIGOUR_SECONDS = 1
/** A head slower than this against the chest is still, degrees a second. */
const STILL_SPEED = 5
/** A hand slower than this against the chest is still, arm lengths a second. */
const HAND_STILL_SPEED = 0.05
/** The stretch after a voice onset whose speed `onsetResponse` reads, seconds. */
const AFTER_ONSET = [0.1, 0.5] as const

/**
 * What the body does while it talks, each one number for a take or a run.
 *
 * - `headTurn`, `headNod` and `headTilt` are the head's yaw, pitch and roll against the chest in a band of
 *   `TALK_BANDS`, degrees root mean square, the median over the windows.
 * - `headSpeed` is the head's mean angular speed against the chest, degrees a second, and `headStill` the share of the
 *   time it is under `STILL_SPEED`.
 * - `headVigourVariety` is the standard deviation over the mean of the head's mean speed in stretches of
 *   `VIGOUR_SECONDS`, and `headVigourCarry` the correlation of one stretch's mean speed with the next's: how much
 *   the head's vigour changes from second to second, and how long a livelier or a calmer spell lasts.
 * - `handsAlone` is the share of the hands' strokes made alone, and `handsTogether` the correlation of the two hands'
 *   speeds, the median over the windows.
 * - `trunkNodSize` is the median size of the chest's pitch swings, degrees, `trunkNodVariety` the swings' standard
 *   deviation over their mean, `trunkNodSeconds` a swing's median length from one reversal to the next, and
 *   `trunkNodSpeed` the median of a swing's size over its length, degrees a second. `trunkTiltSwings` is the chest's
 *   roll swings a minute.
 * - `strokeSecondsVariety` is the strokes' lengths' standard deviation over their mean.
 * - `hipsSpeed` is the hips' mean angular speed against the facing, degrees a second.
 * - `strokeRate` is the two hands' strokes a minute; `strokeTravel`, `strokeSpeed` and `strokeSeconds` are a stroke's
 *   median travel in arm lengths, peak speed in arm lengths a second and length in seconds, and `strokeTravelVariety`
 *   the travels' standard deviation over their mean.
 * - `handSpeed` is a hand's mean speed against the chest, arm lengths a second, and `handsStill` the share of the time
 *   both hands are under `HAND_STILL_SPEED`: how much of her talk the hands spend at rest or in a hold.
 * - `handSide`, `handUp` and `handFore` are a hand's place in the chest's frame (`handFromChest`), to its side, up
 *   and forward, in a band, arm lengths root mean square, the mean of the two hands; `headSide`, `headUp` and `headFore` are the head
 *   joint's place from the hips joint against the facing, in thousandths of a leg length.
 * - `trunkTurn`, `trunkNod` and `trunkTilt` are the chest's yaw, pitch and roll against the facing in a band, degrees
 *   root mean square, and `trunkSpeed` its mean angular speed, degrees a second.
 * - `handLoudness`, `headLoudness` and `trunkLoudness` are the correlation, over stretches of `VIGOUR_SECONDS`, of the
 *   part's mean speed with the voice's mean level: how far the body's vigour follows the loudness of speech.
 * - `handOnsetResponse`, `headOnsetResponse` and `trunkOnsetResponse` are the part's mean speed in the stretch
 *   `AFTER_ONSET` after each onset of Natural's detector, over its mean speed in all talk: 1 when the part moves no
 *   more after an onset than at any other time. An onset counts when that stretch ends inside its stretch of talk,
 *   so what she does once she stops talking is not read.
 * - `trunkTurnSlow`, `trunkNodSlow` and `trunkTiltSlow` are the chest's yaw, pitch and roll against the facing in
 *   `TALK_BANDS.slow`, and `hipsTurn`, `hipsNod` and `hipsTilt` the hips' in each of the three bands, degrees root mean
 *   square. The hips' turn has no slow band: the facing is the hips' yaw under 0.5 Hz, so a capture take reads none.
 * - `trunkVigourVariety` and `trunkVigourCarry` are the chest's as `headVigourVariety` and `headVigourCarry` are the
 *   head's. `headTrunkVigour` is the correlation, over stretches of `VIGOUR_SECONDS`, of the head's mean speed with
 *   the chest's, and `handHeadVigour` of the hands' with the head's: how far a livelier second is livelier in both.
 * - `hipsTrunkTurn`, `hipsTrunkNod` and `hipsTrunkTilt` are the correlation of the hips' yaw, pitch and roll with the
 *   chest's, each with what is slower than the bands read of it taken off (under `TALK_BANDS.mid` for the turn, under
 *   `TALK_BANDS.slow` for the nod and the tilt), the median over the windows: how far the chest's motion is the hips'.
 * - `trunkLowerTurn`, `trunkMidTurn` and `trunkUpperTurn`, and the same for the nod and the tilt, are the share of the
 *   chest's motion each link of the trunk carries: the lower link (the spine joint against the facing), the mid link
 *   (the chest joint against the spine joint) and the upper link (the upper chest joint against the chest joint), as
 *   the lab solver reads the lower, mid and upper trunk channels from a pose (`CapturedSolver`). Each is the slope of
 *   the link's angle on the chest's, both with what is slower than the bands read of the chest taken off as for
 *   `hipsTrunkTurn`, the median over the windows. A trace without an upper chest joint has none.
 */
export const TALK_QUANTITIES = [
  'headTurnMid',
  'headTurnFast',
  'headNodMid',
  'headNodFast',
  'headTiltMid',
  'headTiltFast',
  'headSpeed',
  'headStill',
  'headVigourVariety',
  'headVigourCarry',
  'handsAlone',
  'handsTogether',
  'trunkNodSize',
  'trunkNodVariety',
  'trunkTiltSwings',
  'strokeSecondsVariety',
  'hipsSpeed',
  'handOnsetResponse',
  'headOnsetResponse',
  'trunkOnsetResponse',
  'strokeRate',
  'strokeTravel',
  'strokeSpeed',
  'strokeSeconds',
  'strokeTravelVariety',
  'handSpeed',
  'handsStill',
  'handSideMid',
  'handSideFast',
  'handUpMid',
  'handUpFast',
  'handForeMid',
  'handForeFast',
  'headSideMid',
  'headSideFast',
  'headUpMid',
  'headUpFast',
  'headForeMid',
  'headForeFast',
  'trunkTurnMid',
  'trunkTurnFast',
  'trunkNodMid',
  'trunkNodFast',
  'trunkTiltMid',
  'trunkTiltFast',
  'trunkSpeed',
  'handLoudness',
  'headLoudness',
  'trunkLoudness',
  'trunkNodSeconds',
  'trunkNodSpeed',
  'trunkTurnSlow',
  'trunkNodSlow',
  'trunkTiltSlow',
  'hipsTurnMid',
  'hipsTurnFast',
  'hipsNodSlow',
  'hipsNodMid',
  'hipsNodFast',
  'hipsTiltSlow',
  'hipsTiltMid',
  'hipsTiltFast',
  'trunkVigourVariety',
  'trunkVigourCarry',
  'headTrunkVigour',
  'handHeadVigour',
  'hipsTrunkTurn',
  'hipsTrunkNod',
  'hipsTrunkTilt',
  'trunkLowerTurn',
  'trunkMidTurn',
  'trunkUpperTurn',
  'trunkLowerNod',
  'trunkMidNod',
  'trunkUpperNod',
  'trunkLowerTilt',
  'trunkMidTilt',
  'trunkUpperTilt',
] as const
export type TalkQuantity = typeof TALK_QUANTITIES[number]

export interface TalkReading {
  /** The time read: the stretches of talk at least one window long. */
  readonly seconds: number
  /** Null when the trace has no such stretch or lacks a bone the reading needs. */
  readonly values: Readonly<Record<TalkQuantity, number>> | null
}

const mean = (values: readonly number[]) => values.reduce((sum, value) => sum + value, 0) / values.length
const variety = (values: readonly number[]) => Math.sqrt(mean(values.map(value => (value - mean(values)) ** 2))) / mean(values)

/** Yaw about y, pitch about x and roll about z of a rest-relative orientation, degrees, each unwrapped over the frames. */
function eulerSeries(orientations: readonly (readonly number[])[]): [number[], number[], number[]] {
  const series: [number[], number[], number[]] = [[], [], []]
  for (const [x, y, z, w] of orientations) {
    series[0].push(Math.atan2(2 * (x * z + y * w), 1 - 2 * (x * x + y * y)) * DEG)
    series[1].push(Math.asin(Math.max(-1, Math.min(1, -2 * (y * z - x * w)))) * DEG)
    series[2].push(Math.atan2(2 * (x * y + z * w), 1 - 2 * (x * x + z * z)) * DEG)
  }
  for (const values of series) {
    for (let i = 1; i < values.length; i++)
      values[i] -= 360 * Math.round((values[i] - values[i - 1]) / 360)
  }
  return series
}

function deviation(values: readonly number[], span: FrameSpan): number {
  const window = values.slice(span.from, span.to)
  const centre = mean(window)
  return Math.sqrt(mean(window.map(value => (value - centre) ** 2)))
}

/**
 * How much a series smoothed under `SMOOTH_HZ` moves in a band of rates: its deviation between the two rates in each
 * window, the median over the windows.
 */
export function bandDeviation(series: readonly number[], [low, high]: readonly [number, number], windows: readonly FrameSpan[]): number {
  const [under, over] = [butterworth(series, low), high === SMOOTH_HZ ? series : butterworth(series, high)]
  const between = over.map((value, i) => value - under[i])
  return percentile(windows.map(span => deviation(between, span)), 0.5)
}

/** The windows of a span of frames: each `WINDOW_SECONDS` long, starting half a window after the last. */
export function talkWindows(span: FrameSpan): FrameSpan[] {
  const window = WINDOW_SECONDS * HZ
  return Array.from({ length: Math.max(0, Math.floor((span.to - span.from - window) / (window / 2)) + 1) }, (_, i) => ({ from: span.from + i * window / 2, to: span.from + i * window / 2 + window }))
}

/** A series smoothed as the reading smooths every rotation. */
export const smoothed = (series: readonly number[]) => butterworth(series, SMOOTH_HZ)

/** The angular speed at each frame of a part whose yaw, pitch and roll are given in degrees. */
export function angularSpeed(angles: readonly (readonly number[])[]): number[] {
  const frames = angles[0].length
  return Array.from({ length: frames }, (_, i) => {
    const k = Math.min(i, frames - 2)
    return Math.hypot(...angles.map(axis => (axis[k + 1] - axis[k]) * HZ))
  })
}

/**
 * How a part's vigour changes inside the spans: `variety` is the standard deviation over the mean of its mean speed
 * in stretches of `VIGOUR_SECONDS`, and `carry` the correlation of one stretch's mean speed with the next's in the
 * same span.
 */
export function vigour(speed: readonly number[], spans: readonly FrameSpan[]): { variety: number, carry: number } {
  const stretch = VIGOUR_SECONDS * HZ
  const all: number[] = []
  const pairs: [number, number][] = []
  for (const span of spans) {
    const own: number[] = []
    for (let from = span.from; from + stretch <= span.to; from += stretch)
      own.push(mean(speed.slice(from, from + stretch)))
    all.push(...own)
    for (let i = 1; i < own.length; i++)
      pairs.push([own[i - 1], own[i]])
  }
  return {
    variety: all.length > 1 ? variety(all) : Number.NaN,
    carry: pairs.length > 2 ? correlation(pairs.map(pair => pair[0]), pairs.map(pair => pair[1])) : Number.NaN,
  }
}

interface Swing {
  /** Degrees. */
  readonly size: number
  readonly seconds: number
}

/** A series' swings inside a span: from one reversal to the next, each at least `SWING_DEGREES`. */
export function swings(values: readonly number[], span: FrameSpan): Swing[] {
  const found: Swing[] = []
  let anchor = span.from
  let extreme = span.from
  let direction = 0
  for (let i = span.from + 1; i < span.to; i++) {
    if (direction === 0) {
      if (Math.abs(values[i] - values[anchor]) >= SWING_DEGREES) {
        direction = Math.sign(values[i] - values[anchor])
        extreme = i
      }
    }
    else if ((values[i] - values[extreme]) * direction > 0) {
      extreme = i
    }
    else if (Math.abs(values[i] - values[extreme]) >= SWING_DEGREES) {
      found.push({ size: Math.abs(values[extreme] - values[anchor]), seconds: (extreme - anchor) / HZ })
      anchor = extreme
      extreme = i
      direction = -direction
    }
  }
  return found
}

interface Stroke {
  /** The frame of the stroke's peak speed. */
  readonly peak: number
  readonly seconds: number
  /** Arm lengths. */
  readonly travel: number
  /** The peak speed, arm lengths a second. */
  readonly speed: number
}

/** The strokes of a hand's speed inside a span: each rise to a peak and fall from it, with the travel between. */
function strokes(speed: readonly number[], span: FrameSpan): Stroke[] {
  const found: Stroke[] = []
  for (let i = span.from + 1; i < span.to - 1; i++) {
    if (!(speed[i] > speed[i - 1]) || !(speed[i] >= speed[i + 1]))
      continue
    let start = i
    while (start > span.from && speed[start - 1] < speed[start])
      start--
    let end = i
    while (end < span.to - 1 && speed[end + 1] < speed[end])
      end++
    let travel = 0
    for (let k = start; k < end; k++)
      travel += (speed[k] + speed[k + 1]) / 2 / HZ
    if (travel >= STROKE_TRAVEL)
      found.push({ peak: i, seconds: (end - start) / HZ, travel, speed: speed[i] })
  }
  return found
}

/** The mean of a series in each stretch of `VIGOUR_SECONDS` inside the spans, one after the other. */
function stretchMeans(series: readonly number[], spans: readonly FrameSpan[]): number[] {
  const stretch = VIGOUR_SECONDS * HZ
  return spans.flatMap(span => Array.from({ length: Math.floor((span.to - span.from) / stretch) }, (_, i) => mean(series.slice(span.from + i * stretch, span.from + (i + 1) * stretch))))
}

/**
 * The head joint's place from the hips joint at each frame, against the facing, in thousandths of a leg length: to
 * her side, up and forward. Forward kinematics over the trace's rest offsets, as `handPath` reads a hand. Null
 * without the chain.
 */
function headPlace(p: PreparedTrace): [number[], number[], number[]] | null {
  const { bones, parents, restOffsets, legLength } = p.input.trace.rig
  const chain: number[] = []
  for (let bone = bones.indexOf('head'); bone > 0; bone = parents[bone])
    chain.push(bone)
  if (!chain.length || chain.some(bone => !p.orientations[bones[parents[bone]]]))
    return null
  const place: [number[], number[], number[]] = [[], [], []]
  for (let i = 0; i < p.times.length; i++) {
    const sum = [0, 0, 0]
    for (const bone of chain) {
      const offset = rotate(p.orientations[bones[parents[bone]]]![i], restOffsets[bone])
      for (let axis = 0; axis < 3; axis++)
        sum[axis] += offset[axis]
    }
    const facing = rotate(yawQuat(-p.yaw[i]), [sum[0], sum[1], sum[2]])
    for (let axis = 0; axis < 3; axis++)
      place[axis].push(1000 * facing[axis] / legLength)
  }
  return place
}

/**
 * A hand's place at each frame in the frame of the bone its shoulder hangs from, arm lengths. `handPath` starts at
 * the upper arm's joint; this adds that joint's place on the bone that carries it, so a shoulder that lifts or rolls
 * moves the hand here as it does to a viewer. Null without the chain.
 */
function handFromChest(p: PreparedTrace, side: 'left' | 'right'): number[][] | null {
  const path = handPath(p, side)
  const { bones, restOffsets } = p.input.trace.rig
  const carrier = traceParent(p, `${side}UpperArm`)
  const carried = carrier ? p.orientations[carrier] : undefined
  const frame = path ? p.orientations[path.frame] : undefined
  if (!path || !carried || !frame)
    return null
  const joint = restOffsets[bones.indexOf(`${side}UpperArm`)]
  return path.position.map((point, i) => {
    const place = rotate(conjugate(frame[i]), rotate(carried[i], joint))
    return [0, 1, 2].map(axis => point[axis] + place[axis] / path.armLength)
  })
}

/**
 * How far two parts are livelier in the same seconds: the correlation, over stretches of `VIGOUR_SECONDS` inside the
 * spans, of the one's mean speed with the other's.
 */
export function vigourTogether(a: readonly number[], b: readonly number[], spans: readonly FrameSpan[]): number {
  const [own, other] = [stretchMeans(a, spans), stretchMeans(b, spans)]
  return own.length > 2 ? correlation(own, other) : Number.NaN
}

/**
 * How far one rotation is another's: the correlation of the two series in each window, each with what is slower
 * than `from` hertz taken off, the median over the windows.
 */
export function linkedMotion(a: readonly number[], b: readonly number[], from: number, windows: readonly FrameSpan[]): number {
  const [own, carried] = [a, b].map((series) => {
    const under = butterworth(series, from)
    return series.map((value, i) => value - under[i])
  })
  return percentile(windows.map(span => correlation(own.slice(span.from, span.to), carried.slice(span.from, span.to))), 0.5)
}

/**
 * How much of one rotation another carries: the slope of `part` on `whole` in each window, each with what is slower
 * than `from` hertz taken off, the median over the windows.
 */
export function sharedMotion(part: readonly number[], whole: readonly number[], from: number, windows: readonly FrameSpan[]): number {
  const [own, carried] = [part, whole].map((series) => {
    const under = butterworth(series, from)
    return series.map((value, i) => value - under[i])
  })
  return percentile(windows.map((span) => {
    const [a, b] = [own.slice(span.from, span.to), carried.slice(span.from, span.to)]
    const [meanA, meanB] = [mean(a), mean(b)]
    let ab = 0
    let bb = 0
    for (let i = 0; i < a.length; i++) {
      ab += (a[i] - meanA) * (b[i] - meanB)
      bb += (b[i] - meanB) ** 2
    }
    return bb > 0 ? ab / bb : Number.NaN
  }), 0.5)
}

function correlation(a: readonly number[], b: readonly number[]): number {
  const [meanA, meanB] = [mean(a), mean(b)]
  let ab = 0
  let aa = 0
  let bb = 0
  for (let i = 0; i < a.length; i++) {
    ab += (a[i] - meanA) * (b[i] - meanB)
    aa += (a[i] - meanA) ** 2
    bb += (b[i] - meanB) ** 2
  }
  return aa > 0 && bb > 0 ? ab / Math.sqrt(aa * bb) : 0
}

/**
 * Reads a trace's talk: the frames inside the stretches of talk of `level`, the mouth level of the voice it talks to,
 * one value for each scored frame. A capture take and a headless run are read the same way, through the trace's
 * joints.
 */
export function readTalk(input: DecodedMotionTrace, level: ArrayLike<number>): TalkReading {
  const p = prepareTrace(input)
  const frames = p.times.length
  const window = WINDOW_SECONDS * HZ
  const spans = talkSpans(Array.from(level).slice(0, frames)).filter(span => span.to - span.from >= window)
  const seconds = spans.reduce((sum, span) => sum + span.to - span.from, 0) / HZ
  const chest = p.orientations.upperChest ?? p.orientations.chest
  const { head, hips } = p.orientations
  const [left, right] = [handFromChest(p, 'left'), handFromChest(p, 'right')]
  const headFromHips = headPlace(p)
  if (!spans.length || !chest || !head || !hips || !left || !right || !headFromHips)
    return { seconds, values: null }
  const windows = spans.flatMap(talkWindows)
  const talking = (frame: number) => spans.some(span => frame >= span.from && frame < span.to)
  const minutes = seconds / 60

  const smooth = smoothed
  /** A part's smoothed yaw, pitch and roll, and its angular speed at each frame. */
  const part = (orientations: readonly (readonly number[])[]) => {
    const angles = eulerSeries(orientations).map(smooth)
    return { angles, speed: angularSpeed(angles) }
  }
  const headOnChest = part(head.map((orientation, i) => multiply(conjugate(chest[i]), orientation)))
  const chestInWorld = part(chest.map((orientation, i) => multiply(yawQuat(-p.yaw[i]), orientation)))
  const hipsInWorld = part(hips.map((orientation, i) => multiply(yawQuat(-p.yaw[i]), orientation)))
  const inTalk = (series: readonly number[]) => series.filter((_, i) => talking(i))
  const band = (series: readonly number[], rates: readonly [number, number]) => bandDeviation(series, rates, windows)

  const hands = [left, right].map((path) => {
    const position = [0, 1, 2].map(axis => smooth(path.map(point => point[axis])))
    const speed = Array.from({ length: frames }, (_, i) => {
      const k = Math.min(i, frames - 2)
      return Math.hypot(...position.map(axis => axis[k + 1] - axis[k])) * HZ
    })
    return { position, speed, strokes: spans.flatMap(span => strokes(speed, span)) }
  })
  const alone = (own: typeof hands[number], other: typeof hands[number]) => own.strokes.filter(stroke => !other.strokes.some(with_ => Math.abs(with_.peak - stroke.peak) <= TOGETHER_SECONDS * HZ)).length
  const allStrokes = hands.flatMap(hand => hand.strokes)

  const detector = new SpeechOnsetDetector()
  const inOneSpan = (from: number, to: number) => spans.some(span => from >= span.from && to <= span.to)
  const onsets = Array.from(level).slice(0, frames).flatMap((value, frame) => detector.step(1 / HZ, value) && inOneSpan(frame, frame + AFTER_ONSET[1] * HZ) ? [frame] : [])
  const onsetResponse = (speed: readonly number[]) => {
    const after = onsets.flatMap(onset => speed.slice(onset + AFTER_ONSET[0] * HZ, onset + AFTER_ONSET[1] * HZ))
    return after.length ? mean(after) / mean(inTalk(speed)) : Number.NaN
  }
  const nods = spans.flatMap(span => swings(chestInWorld.angles[1], span))
  const headVigour = vigour(headOnChest.speed, spans)
  const trunkVigour = vigour(chestInWorld.speed, spans)
  const median = (values: readonly number[]) => values.length ? percentile(values, 0.5) : Number.NaN
  const handsSpeed = hands[0].speed.map((speed, i) => speed + hands[1].speed[i])
  const handPlace = (axis: number, rates: readonly [number, number]) => mean(hands.map(hand => band(hand.position[axis], rates)))
  const headPlaces = headFromHips.map(smooth)
  const loudness = stretchMeans(Array.from(level).slice(0, frames), spans)
  const follows = (speed: readonly number[]) => loudness.length > 2 ? correlation(stretchMeans(speed, spans), loudness) : Number.NaN
  const linked = (axis: number, from: number) => linkedMotion(hipsInWorld.angles[axis], chestInWorld.angles[axis], from, windows)
  const { spine, chest: middle, upperChest } = p.orientations
  const links = spine && middle && upperChest
    ? [
        part(spine.map((orientation, i) => multiply(yawQuat(-p.yaw[i]), orientation))),
        part(middle.map((orientation, i) => multiply(conjugate(spine[i]), orientation))),
        part(upperChest.map((orientation, i) => multiply(conjugate(middle[i]), orientation))),
      ]
    : null
  /** The share of the chest's motion on `axis` that link `link` carries, from what is slower than `from` up. */
  const share = (link: number, axis: number, from: number) => links ? sharedMotion(links[link].angles[axis], chestInWorld.angles[axis], from, windows) : Number.NaN

  const values: Record<TalkQuantity, number> = {
    headTurnMid: band(headOnChest.angles[0], TALK_BANDS.mid),
    headTurnFast: band(headOnChest.angles[0], TALK_BANDS.fast),
    headNodMid: band(headOnChest.angles[1], TALK_BANDS.mid),
    headNodFast: band(headOnChest.angles[1], TALK_BANDS.fast),
    headTiltMid: band(headOnChest.angles[2], TALK_BANDS.mid),
    headTiltFast: band(headOnChest.angles[2], TALK_BANDS.fast),
    headSpeed: mean(inTalk(headOnChest.speed)),
    headStill: inTalk(headOnChest.speed).filter(speed => speed < STILL_SPEED).length / (seconds * HZ),
    headVigourVariety: headVigour.variety,
    headVigourCarry: headVigour.carry,
    handsAlone: allStrokes.length ? (alone(hands[0], hands[1]) + alone(hands[1], hands[0])) / allStrokes.length : Number.NaN,
    handsTogether: percentile(windows.map(span => correlation(hands[0].speed.slice(span.from, span.to), hands[1].speed.slice(span.from, span.to))), 0.5),
    trunkNodSize: median(nods.map(nod => nod.size)),
    trunkNodVariety: nods.length > 1 ? variety(nods.map(nod => nod.size)) : Number.NaN,
    trunkTiltSwings: spans.flatMap(span => swings(chestInWorld.angles[2], span)).length / minutes,
    strokeSecondsVariety: allStrokes.length > 1 ? variety(allStrokes.map(stroke => stroke.seconds)) : Number.NaN,
    hipsSpeed: mean(inTalk(hipsInWorld.speed)),
    handOnsetResponse: onsetResponse(handsSpeed),
    headOnsetResponse: onsetResponse(headOnChest.speed),
    trunkOnsetResponse: onsetResponse(chestInWorld.speed),
    strokeRate: allStrokes.length / minutes,
    strokeTravel: median(allStrokes.map(stroke => stroke.travel)),
    strokeSpeed: median(allStrokes.map(stroke => stroke.speed)),
    strokeSeconds: median(allStrokes.map(stroke => stroke.seconds)),
    strokeTravelVariety: allStrokes.length > 1 ? variety(allStrokes.map(stroke => stroke.travel)) : Number.NaN,
    handSpeed: mean(inTalk(handsSpeed)) / 2,
    handsStill: inTalk(hands[0].speed.map((speed, i) => Math.max(speed, hands[1].speed[i]))).filter(speed => speed < HAND_STILL_SPEED).length / (seconds * HZ),
    handSideMid: handPlace(0, TALK_BANDS.mid),
    handSideFast: handPlace(0, TALK_BANDS.fast),
    handUpMid: handPlace(1, TALK_BANDS.mid),
    handUpFast: handPlace(1, TALK_BANDS.fast),
    handForeMid: handPlace(2, TALK_BANDS.mid),
    handForeFast: handPlace(2, TALK_BANDS.fast),
    headSideMid: band(headPlaces[0], TALK_BANDS.mid),
    headSideFast: band(headPlaces[0], TALK_BANDS.fast),
    headUpMid: band(headPlaces[1], TALK_BANDS.mid),
    headUpFast: band(headPlaces[1], TALK_BANDS.fast),
    headForeMid: band(headPlaces[2], TALK_BANDS.mid),
    headForeFast: band(headPlaces[2], TALK_BANDS.fast),
    trunkTurnMid: band(chestInWorld.angles[0], TALK_BANDS.mid),
    trunkTurnFast: band(chestInWorld.angles[0], TALK_BANDS.fast),
    trunkNodMid: band(chestInWorld.angles[1], TALK_BANDS.mid),
    trunkNodFast: band(chestInWorld.angles[1], TALK_BANDS.fast),
    trunkTiltMid: band(chestInWorld.angles[2], TALK_BANDS.mid),
    trunkTiltFast: band(chestInWorld.angles[2], TALK_BANDS.fast),
    trunkSpeed: mean(inTalk(chestInWorld.speed)),
    handLoudness: follows(handsSpeed),
    headLoudness: follows(headOnChest.speed),
    trunkLoudness: follows(chestInWorld.speed),
    trunkNodSeconds: median(nods.map(nod => nod.seconds)),
    trunkNodSpeed: median(nods.map(nod => nod.size / nod.seconds)),
    trunkTurnSlow: band(chestInWorld.angles[0], TALK_BANDS.slow),
    trunkNodSlow: band(chestInWorld.angles[1], TALK_BANDS.slow),
    trunkTiltSlow: band(chestInWorld.angles[2], TALK_BANDS.slow),
    hipsTurnMid: band(hipsInWorld.angles[0], TALK_BANDS.mid),
    hipsTurnFast: band(hipsInWorld.angles[0], TALK_BANDS.fast),
    hipsNodSlow: band(hipsInWorld.angles[1], TALK_BANDS.slow),
    hipsNodMid: band(hipsInWorld.angles[1], TALK_BANDS.mid),
    hipsNodFast: band(hipsInWorld.angles[1], TALK_BANDS.fast),
    hipsTiltSlow: band(hipsInWorld.angles[2], TALK_BANDS.slow),
    hipsTiltMid: band(hipsInWorld.angles[2], TALK_BANDS.mid),
    hipsTiltFast: band(hipsInWorld.angles[2], TALK_BANDS.fast),
    trunkVigourVariety: trunkVigour.variety,
    trunkVigourCarry: trunkVigour.carry,
    headTrunkVigour: vigourTogether(headOnChest.speed, chestInWorld.speed, spans),
    handHeadVigour: vigourTogether(handsSpeed, headOnChest.speed, spans),
    hipsTrunkTurn: linked(0, TALK_BANDS.mid[0]),
    hipsTrunkNod: linked(1, TALK_BANDS.slow[0]),
    hipsTrunkTilt: linked(2, TALK_BANDS.slow[0]),
    trunkLowerTurn: share(0, 0, TALK_BANDS.mid[0]),
    trunkMidTurn: share(1, 0, TALK_BANDS.mid[0]),
    trunkUpperTurn: share(2, 0, TALK_BANDS.mid[0]),
    trunkLowerNod: share(0, 1, TALK_BANDS.slow[0]),
    trunkMidNod: share(1, 1, TALK_BANDS.slow[0]),
    trunkUpperNod: share(2, 1, TALK_BANDS.slow[0]),
    trunkLowerTilt: share(0, 2, TALK_BANDS.slow[0]),
    trunkMidTilt: share(1, 2, TALK_BANDS.slow[0]),
    trunkUpperTilt: share(2, 2, TALK_BANDS.slow[0]),
  }
  return { seconds, values }
}
