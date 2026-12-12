import type { StandJoint, StandLink, StandTake } from './take'

import { percentile } from '../gate/bands'
import { STAND_HZ, STAND_JOINTS, STAND_LINKS } from './take'

/**
 * How a stand is cut and read. The weight's rules are those of the StayStill stand measurements note
 * (`docs/ai/audits/2026-12-05-staystill-stand-measurements.md`) and of `captured build`, so a reading here compares with
 * that note's tables.
 */
export const STAND_RULES = {
  /** Seconds between the frames the ankles' speed is read at, and the speed, leg lengths a second, under which a foot is planted. */
  plantStep: 0.1,
  plantSpeed: 0.12,
  /** The shortest planted stretch that is read, seconds, and the longest lapse that does not end one. */
  plantSeconds: 12,
  plantLapse: 0.4,
  /** The pelvis is parked beyond this many half ankle spacings to either side. */
  parked: 0.3,
  /** The moving average, seconds, under which a shift and its crossing time are read. */
  shiftAverage: 0.25,
  /** The Gaussian low-pass, seconds of standard deviation, under which the parked time, the offset and the stays are read. */
  calm: 0.35,
  /** A return inside the parked threshold of up to this many seconds does not end a stay. */
  stayLapse: 0.4,
  /** The shortest stay whose sway is read, and the seconds left out at each end of it, where the weight arrives and leaves. */
  swayStay: 4,
  swayTrim: 1,
  /** Frames to each side of a frame step over a speed ceiling that are cut with it. */
  ceilingMargin: 10,
  /** The window a rate band's size is read in, seconds, and the step from one window to the next. */
  window: 30,
  hop: 15,
  /** Where the slow band ends and where the fast band starts, Hz: slow drift, the rate of weight shifts, faster. */
  slowHz: 0.1,
  fastHz: 1,
  /** The rates among which the breath is looked for, Hz. */
  breathHz: [0.15, 0.5],
} as const

export const STAND_BANDS = ['slow', 'mid', 'fast'] as const
export type StandBand = typeof STAND_BANDS[number]

/** What is read by rate band: each one's size is the root mean square of that band inside a window. */
export const STAND_SERIES = {
  pelvisSide: { label: 'pelvis over the feet, sideways', unit: 'L', digits: 4 },
  pelvisFore: { label: 'pelvis over the feet, fore-aft', unit: 'L', digits: 4 },
  pelvisUp: { label: 'pelvis height', unit: 'L', digits: 4 },
  hipTilt: { label: 'hip line tilt', unit: 'deg', digits: 2 },
  shoulderTilt: { label: 'shoulder line tilt', unit: 'deg', digits: 2 },
  trunkSide: { label: 'trunk lean, sideways', unit: 'deg', digits: 2 },
  trunkFore: { label: 'trunk lean, fore-aft', unit: 'deg', digits: 2 },
  trunkTwist: { label: 'shoulder line turn against the hip line', unit: 'deg', digits: 2 },
  lowerPitch: { label: 'lower trunk pitch, the performer\'s channel', unit: 'deg', digits: 2 },
  shoulderRise: { label: 'shoulders\' height over the hips', unit: 'L', digits: 4 },
  headSide: { label: 'head over the feet, sideways', unit: 'L', digits: 4 },
  headFore: { label: 'head over the feet, fore-aft', unit: 'L', digits: 4 },
  headUp: { label: 'head height', unit: 'L', digits: 4 },
  headYaw: { label: 'head turn', unit: 'deg', digits: 2 },
  headPitch: { label: 'head nod', unit: 'deg', digits: 2 },
  headRoll: { label: 'head tilt', unit: 'deg', digits: 2 },
  hand: { label: 'hand against its shoulder, all axes', unit: 'L', digits: 4 },
  handSide: { label: 'hand against its shoulder, sideways', unit: 'L', digits: 4 },
  handFore: { label: 'hand against its shoulder, fore-aft', unit: 'L', digits: 4 },
  handUp: { label: 'hand against its shoulder, height', unit: 'L', digits: 4 },
} as const
export type StandSeries = keyof typeof STAND_SERIES

/** What is read once for a take. */
export const STAND_SCALARS = {
  stance: { label: 'ankle spacing along the hip line', unit: 'L', digits: 3 },
  parkedShare: { label: 'share of the time parked on one leg', unit: '', digits: 2 },
  parkedSide: { label: 'pelvis offset while parked', unit: 'half ankle spacings', digits: 2 },
  parkedPelvis: { label: 'pelvis offset while parked', unit: 'L', digits: 3 },
  parkedHipsRoll: { label: 'hips roll from level while parked, 95th percentile', unit: 'deg', digits: 2 },
  staySway: { label: 'pelvis sideways about its own place through a stay of 4 s or more, its first and last second left out, root mean square, median of the stays', unit: 'half ankle spacings', digits: 3 },
  homeShare: { label: 'share of the parked time on the leg with more of it', unit: '', digits: 2 },
  returnsPerMinute: { label: 'returns inside the parked threshold and out again on the same leg, a minute parked', unit: 'a minute', digits: 2 },
  shiftsPerMinute: { label: 'weight shifts', unit: 'a minute', digits: 1 },
  staySeconds: { label: 'stay beyond the parked threshold, median', unit: 's', digits: 1 },
  legSeconds: { label: 'time on one leg between shifts, median', unit: 's', digits: 1 },
  crossingSeconds: { label: 'time a shift takes between the two parked thresholds, median', unit: 's', digits: 2 },
  travelSeconds: { label: 'time a shift takes from a tenth to nine tenths of the way between two stays, median', unit: 's', digits: 2 },
  pelvisDropPerSide: { label: 'pelvis sinks for each half ankle spacing it is to a side', unit: 'L', digits: 4 },
  freeHipDrop: { label: 'free hip below the standing hip while parked', unit: 'deg', digits: 1 },
  sideHipCorr: { label: 'pelvis side with hip line, correlation', unit: '', digits: 2 },
  shoulderCounter: { label: 'standing shoulder below the free shoulder while parked', unit: 'deg', digits: 1 },
  trunkToStance: { label: 'trunk lean toward the standing leg while parked', unit: 'deg', digits: 1 },
  standingKnee: { label: 'standing knee bend while parked', unit: 'deg', digits: 1 },
  freeKnee: { label: 'free knee bend while parked', unit: 'deg', digits: 1 },
  freeAnkleRise: { label: 'free ankle above the standing ankle while parked', unit: 'L', digits: 3 },
  freeKneeMore: { label: 'free knee bend over the standing knee\'s while parked', unit: 'deg', digits: 1 },
  hipsYawAnswer: { label: 'hips yaw, for each half ankle spacing the pelvis is toward the left foot', unit: 'deg', digits: 2 },
  hipsRollAnswer: { label: 'hips roll, for each half ankle spacing the pelvis is toward the left foot', unit: 'deg', digits: 2 },
  lowerYawAnswer: { label: 'lower trunk yaw, for each half ankle spacing the pelvis is toward the left foot', unit: 'deg', digits: 2 },
  lowerPitchAnswer: { label: 'lower trunk pitch, for each half ankle spacing the pelvis is toward the left foot', unit: 'deg', digits: 2 },
  lowerRollAnswer: { label: 'lower trunk roll, for each half ankle spacing the pelvis is toward the left foot', unit: 'deg', digits: 2 },
  midRollAnswer: { label: 'mid trunk roll, for each half ankle spacing the pelvis is toward the left foot', unit: 'deg', digits: 2 },
  upperRollAnswer: { label: 'upper trunk roll, for each half ankle spacing the pelvis is toward the left foot', unit: 'deg', digits: 2 },
  chestYawAnswer: { label: 'yaw of the trunk above its lower link, for each half ankle spacing the pelvis is toward the left foot', unit: 'deg', digits: 2 },
  chestRollAnswer: { label: 'roll of the trunk above its lower link, for each half ankle spacing the pelvis is toward the left foot', unit: 'deg', digits: 2 },
  neckRollAnswer: { label: 'neck roll, for each half ankle spacing the pelvis is toward the left foot', unit: 'deg', digits: 2 },
  headRollAnswer: { label: 'head roll, for each half ankle spacing the pelvis is toward the left foot', unit: 'deg', digits: 2 },
  clavicleLiftAnswer: { label: 'left clavicle raised over the right, for each half ankle spacing the pelvis is toward the left foot', unit: 'deg', digits: 2 },
  foreLeanCorr: { label: 'trunk lean fore-aft with the pelvis fore-aft, correlation', unit: '', digits: 2 },
  foreLeanPerPelvis: { label: 'trunk lean fore-aft for each leg length the pelvis is ahead', unit: 'deg/L', digits: 1 },
  armOut: { label: 'upper arm out from the vertical', unit: 'deg', digits: 1 },
  armFore: { label: 'upper arm forward of the vertical', unit: 'deg', digits: 1 },
  elbow: { label: 'elbow bend', unit: 'deg', digits: 1 },
  handOut: { label: 'hand outside its hip joint', unit: 'L', digits: 3 },
  handAhead: { label: 'hand ahead of its hip joint', unit: 'L', digits: 3 },
  handsForeCorr: { label: 'the two hands fore-aft, correlation', unit: '', digits: 2 },
  handsSideCorr: { label: 'the two hands sideways, mirrored, correlation', unit: '', digits: 2 },
  breathHz: { label: 'breath rate read at the shoulders', unit: 'Hz', digits: 2 },
  breathRise: { label: 'shoulder rise at that rate', unit: 'L', digits: 4 },
  pelvisSpeed: { label: 'pelvis travel over the feet', unit: 'L/s', digits: 4 },
  trunkSpeed: { label: 'trunk lean travel', unit: 'deg/s', digits: 3 },
  headSpeed: { label: 'head travel over the feet', unit: 'L/s', digits: 4 },
  handSpeed: { label: 'hand travel against its shoulder', unit: 'L/s', digits: 4 },
  pelvisChange: { label: 'pelvis travel, one half minute against the next', unit: 'times', digits: 2 },
  headChange: { label: 'head travel, one half minute against the next', unit: 'times', digits: 2 },
  handChange: { label: 'hand travel, one half minute against the next', unit: 'times', digits: 2 },
} as const
export type StandScalar = keyof typeof STAND_SCALARS

export type StandKey = StandScalar | `${StandSeries}.${StandBand}`
export const STAND_KEYS: readonly StandKey[] = [
  ...Object.keys(STAND_SCALARS) as StandScalar[],
  ...(Object.keys(STAND_SERIES) as StandSeries[]).flatMap(series => STAND_BANDS.map(band => `${series}.${band}` as const)),
]

export function standMeasure(key: StandKey): { readonly label: string, readonly unit: string, readonly digits: number } {
  if (key in STAND_SCALARS)
    return STAND_SCALARS[key as StandScalar]
  const [series, band] = key.split('.') as [StandSeries, StandBand]
  const { label, unit, digits } = STAND_SERIES[series]
  return { label: `${label}, ${band === 'slow' ? `slower than ${STAND_RULES.slowHz} Hz` : band === 'fast' ? `faster than ${STAND_RULES.fastHz} Hz` : `${STAND_RULES.slowHz} to ${STAND_RULES.fastHz} Hz`}`, unit, digits }
}

/** One stay of the weight on one side. */
export interface StandStay {
  /** The planted stretch it lies in, and its first frame in the take. */
  readonly stretch: number
  readonly start: number
  readonly seconds: number
  /** 1 over the left foot, -1 over the right. */
  readonly sign: 1 | -1
  /** The median pelvis offset through it, half ankle spacings, unsigned. */
  readonly side: number
  /** The stretch's start or end cut it, so it lasted at least this long. */
  readonly cut: boolean
}

/** The time the weight is on one leg between two shifts: its stays on that side and the returns toward the middle between them. */
export interface StandLeg {
  readonly seconds: number
  readonly stays: number
  readonly cut: boolean
  /** 1 over the left foot, -1 over the right. */
  readonly sign: 1 | -1
}

/** A return toward the middle within a leg: the weight comes back inside the parked threshold and goes out again on the same side. */
export interface StandReturn {
  /** The time inside the threshold, seconds. */
  readonly seconds: number
  /** The pelvis offset nearest the other foot through it, half ankle spacings, positive while still on the leg's side. */
  readonly nearest: number
}

/** The legs of a reading's stays, in order. */
export function standLegs(stays: readonly StandStay[]): StandLeg[] {
  const legs: StandLeg[] = []
  let first: StandStay | null = null
  let last: StandStay | null = null
  let count = 0
  let cut = false
  const close = () => {
    if (first && last)
      legs.push({ seconds: (last.start - first.start) / STAND_HZ + last.seconds, stays: count, cut, sign: first.sign })
  }
  for (const stay of stays) {
    if (!first || !last || stay.stretch !== last.stretch || stay.sign !== last.sign) {
      close()
      first = stay
      count = 0
      cut = false
    }
    last = stay
    count++
    cut ||= stay.cut
  }
  close()
  return legs
}

export interface StandReading {
  readonly id: string
  /** The planted stretches that were read, and their seconds together. */
  readonly stretches: number
  readonly seconds: number
  readonly values: Readonly<Record<StandKey, number | null>>
  readonly stays: readonly StandStay[]
  /** Each return toward the middle within a leg, in order. */
  readonly returns: readonly StandReturn[]
  /** Seconds parked over the left foot and over the right. */
  readonly parked: { readonly left: number, readonly right: number }
  /** Each shift's time from beyond the parked threshold on one side to beyond it on the other, seconds. */
  readonly crossings: readonly number[]
  readonly shifts: number
}

export interface StandOptions {
  /** The shortest planted stretch that is read, seconds, where the take is cut to a stand shorter than `plantSeconds`. */
  readonly least?: number
  /** Frames of bad capture, by the take's frame: a stretch is cut at each. */
  readonly marked?: (frame: number) => boolean
  /** A frame step in which a joint is faster than its ceiling, leg lengths a second, is cut with its neighbours. */
  readonly ceiling?: Readonly<Record<JitterJoint, number>>
}

/** The fifteen joints whose frame steps are held against a speed ceiling: the pelvis is the middle of the two hips. */
export const JITTER_JOINTS = ['pelvis', ...STAND_JOINTS] as const
export type JitterJoint = typeof JITTER_JOINTS[number]

const DEG = 180 / Math.PI
const HIPS_ROLL = STAND_LINKS.indexOf('hipsRoll')
type Vec = readonly [number, number, number]

function at(take: StandTake, joint: StandJoint, frame: number): Vec {
  const p = take.joints[joint]
  return [p[frame * 3], p[frame * 3 + 1], p[frame * 3 + 2]]
}
const sub = (a: Vec, b: Vec): Vec => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
const mid = (a: Vec, b: Vec): Vec => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2]
const dot = (a: Vec, b: Vec) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const mean = (values: ArrayLike<number>) => Array.prototype.reduce.call(values, (sum, value) => (sum as number) + (value as number), 0) as number / values.length

/** Each joint's speed between two frames, leg lengths a second: what a speed ceiling is held against, or made from. */
export function frameStepSpeeds(take: StandTake, frame: number): Record<JitterJoint, number> {
  const speed = (now: Vec, before: Vec) => Math.hypot(...sub(now, before)) * STAND_HZ
  const speeds = Object.fromEntries(STAND_JOINTS.map(joint => [joint, speed(at(take, joint, frame), at(take, joint, frame - 1))])) as Record<JitterJoint, number>
  speeds.pelvis = speed(mid(at(take, 'leftHip', frame), at(take, 'rightHip', frame)), mid(at(take, 'leftHip', frame - 1), at(take, 'rightHip', frame - 1)))
  return speeds
}

/** A Gaussian low-pass of `sigma` frames, the ends held at their own values. */
export function lowPass(values: ArrayLike<number>, sigma: number): Float64Array {
  const reach = Math.ceil(3 * sigma)
  const weights = Float64Array.from({ length: 2 * reach + 1 }, (_, k) => Math.exp(-((k - reach) ** 2) / (2 * sigma * sigma)))
  const total = weights.reduce((sum, weight) => sum + weight, 0)
  const out = new Float64Array(values.length)
  const last = values.length - 1
  for (let i = 0; i <= last; i++) {
    let sum = 0
    for (let k = -reach; k <= reach; k++)
      sum += weights[k + reach] * values[Math.max(0, Math.min(last, i + k))]
    out[i] = sum / total
  }
  return out
}

/** The Gaussian whose response is half power at `hz`, as frames of standard deviation. */
const sigmaFor = (hz: number) => Math.sqrt(Math.LN2) / (2 * Math.PI * hz) * STAND_HZ

function movingAverage(values: ArrayLike<number>, frames: number): Float64Array {
  const half = Math.floor(frames / 2)
  const out = new Float64Array(values.length)
  for (let i = 0; i < values.length; i++) {
    let sum = 0
    let count = 0
    for (let k = Math.max(0, i - half); k <= Math.min(values.length - 1, i + half); k++) {
      sum += values[k]
      count++
    }
    out[i] = sum / count
  }
  return out
}

/** The planted stretches of a take, each [start, end) in frames, cut at marked frames and at steps over the ceiling. */
export function plantedStretches(take: StandTake, options: StandOptions = {}): [number, number][] {
  const step = Math.round(STAND_RULES.plantStep * STAND_HZ)
  const ok = new Uint8Array(take.frames)
  for (let f = step; f < take.frames; f += step) {
    let fastest = 0
    for (const ankle of ['leftAnkle', 'rightAnkle'] as const)
      fastest = Math.max(fastest, Math.hypot(...sub(at(take, ankle, f), at(take, ankle, f - step))) / STAND_RULES.plantStep)
    if (fastest < STAND_RULES.plantSpeed)
      ok.fill(1, f - step, f)
  }
  // The stretches of planted feet first, on the take as it is; then the cuts, as the note's filter orders them.
  const least = Math.round((options.least ?? STAND_RULES.plantSeconds) * STAND_HZ)
  const lapse = Math.round(STAND_RULES.plantLapse * STAND_HZ)
  const stretches: [number, number][] = []
  let start = -1
  let last = -1
  for (let f = 0; f <= take.frames; f++) {
    if (ok[f]) {
      if (start < 0)
        start = f
      last = f
    }
    else if (start >= 0 && (f === take.frames || f - last > lapse)) {
      if (last + 1 - start >= least)
        stretches.push([start, last + 1])
      start = -1
    }
  }
  const cut = new Uint8Array(take.frames)
  if (options.marked) {
    for (let f = 0; f < take.frames; f++)
      cut[f] = options.marked(f) ? 1 : 0
  }
  if (options.ceiling) {
    for (let f = 1; f < take.frames; f++) {
      const speeds = frameStepSpeeds(take, f)
      if (JITTER_JOINTS.some(joint => speeds[joint] > (options.ceiling?.[joint] ?? Infinity)))
        cut.fill(1, Math.max(0, f - STAND_RULES.ceilingMargin), Math.min(take.frames, f + STAND_RULES.ceilingMargin + 1))
    }
  }
  const pieces: [number, number][] = []
  for (const [from, to] of stretches) {
    let open = -1
    for (let f = from; f <= to; f++) {
      if (f < to && !cut[f]) {
        if (open < 0)
          open = f
      }
      else if (open >= 0) {
        if (f - open >= least)
          pieces.push([open, f])
        open = -1
      }
    }
  }
  return pieces
}

function correlation(a: ArrayLike<number>, b: ArrayLike<number>): number | null {
  const ma = mean(a)
  const mb = mean(b)
  let ab = 0
  let aa = 0
  let bb = 0
  for (let i = 0; i < a.length; i++) {
    ab += (a[i] - ma) * (b[i] - mb)
    aa += (a[i] - ma) ** 2
    bb += (b[i] - mb) ** 2
  }
  return aa > 0 && bb > 0 ? ab / Math.sqrt(aa * bb) : null
}

const median = (values: readonly number[]) => values.length ? percentile(values, 0.5) : null

interface Piece {
  readonly frames: number
  /** The pelvis side in half ankle spacings: as read, under the shift average, and under the calm low-pass. */
  readonly side: Float64Array
  readonly sideCalm: Float64Array
  readonly sideAverage: Float64Array
  readonly half: number
  readonly series: Readonly<Record<Exclude<StandSeries, 'hand'>, Float64Array | null>>
  /** Each hand against its shoulder: sideways (outward), fore-aft and height. */
  readonly hands: readonly (readonly [Float64Array, Float64Array, Float64Array])[]
  readonly knees: readonly [Float64Array, Float64Array]
  readonly ankleRise: Float64Array
  readonly posture: { armOut: number, armFore: number, elbow: number, handOut: number, handAhead: number }
  /** `STAND_LINKS` at each frame, radians; null where the take has none. */
  readonly links: Float64Array | null
}

/** One planted stretch in the frame of its own mean hip line: +X her left, +Y up, +Z ahead. */
function readPiece(take: StandTake, from: number, to: number): Piece {
  const frames = to - from
  let lx = 0
  let lz = 0
  for (let f = from; f < to; f++) {
    const line = sub(at(take, 'leftHip', f), at(take, 'rightHip', f))
    lx += line[0]
    lz += line[2]
  }
  const norm = Math.hypot(lx, lz)
  const left: Vec = [lx / norm, 0, lz / norm]
  const up: Vec = [0, 1, 0]
  // Ahead is left x up.
  const ahead: Vec = [-left[2], 0, left[0]]
  const frame = (v: Vec): Vec => [dot(v, left), dot(v, up), dot(v, ahead)]
  const column = () => new Float64Array(frames)
  const names = ['pelvisSide', 'pelvisFore', 'pelvisUp', 'hipTilt', 'shoulderTilt', 'trunkSide', 'trunkFore', 'trunkTwist', 'shoulderRise', 'headSide', 'headFore', 'headUp'] as const
  const series = Object.fromEntries(names.map(name => [name, column()])) as Record<typeof names[number], Float64Array>
  const head = take.head ? { yaw: column(), pitch: column(), roll: column() } : null
  const hands = [[column(), column(), column()], [column(), column(), column()]] as const
  const knees = [column(), column()] as const
  const ankleRise = column()
  const posture = { armOut: 0, armFore: 0, elbow: 0, handOut: 0, handAhead: 0 }
  let spacing = 0
  const bend = (a: Vec, b: Vec) => Math.acos(Math.max(-1, Math.min(1, dot(a, b) / (Math.hypot(...a) * Math.hypot(...b))))) * DEG
  for (let i = 0; i < frames; i++) {
    const f = from + i
    const j = (joint: StandJoint) => frame(at(take, joint, f))
    const hips = [j('leftHip'), j('rightHip')] as const
    const ankles = [j('leftAnkle'), j('rightAnkle')] as const
    const kneeJoints = [j('leftKnee'), j('rightKnee')] as const
    const shoulders = [j('leftShoulder'), j('rightShoulder')] as const
    const elbows = [j('leftElbow'), j('rightElbow')] as const
    const wrists = [j('leftWrist'), j('rightWrist')] as const
    const pelvis = sub(mid(hips[0], hips[1]), mid(ankles[0], ankles[1]))
    spacing += Math.abs(ankles[0][0] - ankles[1][0]) / frames
    series.pelvisSide[i] = pelvis[0]
    series.pelvisFore[i] = pelvis[2]
    series.pelvisUp[i] = pelvis[1]
    const hipLine = sub(hips[0], hips[1])
    const shoulderLine = sub(shoulders[0], shoulders[1])
    // A line's tilt is positive with its left end higher, its turn positive with its left end back.
    series.hipTilt[i] = Math.atan2(hipLine[1], Math.hypot(hipLine[0], hipLine[2])) * DEG
    series.shoulderTilt[i] = Math.atan2(shoulderLine[1], Math.hypot(shoulderLine[0], shoulderLine[2])) * DEG
    series.trunkTwist[i] = (Math.atan2(-shoulderLine[2], shoulderLine[0]) - Math.atan2(-hipLine[2], hipLine[0])) * DEG
    const trunk = sub(j('neck'), mid(hips[0], hips[1]))
    series.trunkSide[i] = Math.atan2(trunk[0], trunk[1]) * DEG
    series.trunkFore[i] = Math.atan2(trunk[2], trunk[1]) * DEG
    series.shoulderRise[i] = mid(shoulders[0], shoulders[1])[1] - mid(hips[0], hips[1])[1]
    const headJoint = sub(j('head'), mid(ankles[0], ankles[1]))
    series.headSide[i] = headJoint[0]
    series.headFore[i] = headJoint[2]
    series.headUp[i] = headJoint[1]
    if (head && take.head) {
      const [x, y, z, w] = take.head.subarray(f * 4, f * 4 + 4)
      // The head's own forward and up axes in the world, then in the stretch's frame.
      const forward = frame([2 * (x * z + w * y), 2 * (y * z - w * x), 1 - 2 * (x * x + y * y)])
      const top = frame([2 * (x * y - w * z), 1 - 2 * (x * x + z * z), 2 * (y * z + w * x)])
      head.yaw[i] = Math.atan2(forward[0], forward[2]) * DEG
      head.pitch[i] = Math.asin(Math.max(-1, Math.min(1, -forward[1]))) * DEG
      head.roll[i] = Math.atan2(-top[0], top[1]) * DEG
    }
    for (const side of [0, 1] as const) {
      const sigma = side === 0 ? 1 : -1
      const hand = sub(wrists[side], shoulders[side])
      hands[side][0][i] = sigma * hand[0]
      hands[side][1][i] = hand[2]
      hands[side][2][i] = hand[1]
      const thigh = sub(hips[side], kneeJoints[side])
      const shank = sub(ankles[side], kneeJoints[side])
      knees[side][i] = 180 - bend(thigh, shank)
      const upper = sub(elbows[side], shoulders[side])
      const fore = sub(wrists[side], elbows[side])
      posture.armOut += Math.atan2(sigma * upper[0], -upper[1]) * DEG / (2 * frames)
      posture.armFore += Math.atan2(upper[2], -upper[1]) * DEG / (2 * frames)
      posture.elbow += bend(upper, fore) / (2 * frames)
      const beside = sub(wrists[side], hips[side])
      posture.handOut += sigma * beside[0] / (2 * frames)
      posture.handAhead += beside[2] / (2 * frames)
    }
    ankleRise[i] = ankles[0][1] - ankles[1][1]
  }
  const half = spacing / 2
  const side = series.pelvisSide.map(value => value / half)
  // The hips and the lower trunk are read against the way the stretch faces.
  const heading = Math.atan2(ahead[0], ahead[2])
  let links: Float64Array | null = null
  if (take.links) {
    links = new Float64Array(frames * STAND_LINKS.length)
    for (let i = 0; i < frames; i++)
      take.links(from + i, heading, links, i * STAND_LINKS.length)
  }
  const pitchAt = STAND_LINKS.indexOf('lowerPitch')
  const lowerPitch = links ? Float64Array.from({ length: frames }, (_, i) => (links as Float64Array)[i * STAND_LINKS.length + pitchAt] * DEG) : null
  return {
    frames,
    side,
    sideCalm: lowPass(side, STAND_RULES.calm * STAND_HZ),
    sideAverage: movingAverage(side, Math.round(STAND_RULES.shiftAverage * STAND_HZ)),
    half,
    series: { ...series, lowerPitch, headYaw: head?.yaw ?? null, headPitch: head?.pitch ?? null, headRoll: head?.roll ?? null, handSide: null, handFore: null, handUp: null },
    hands,
    knees,
    ankleRise,
    posture,
    links,
  }
}

interface Bands { readonly slow: Float64Array, readonly mid: Float64Array, readonly fast: Float64Array, readonly smooth: Float64Array }

/** A series split by rate: what is slower than `slowHz`, what is faster than `fastHz`, and what lies between. */
export function splitBands(values: Float64Array): Bands {
  const slow = lowPass(values, sigmaFor(STAND_RULES.slowHz))
  const smooth = lowPass(values, sigmaFor(STAND_RULES.fastHz))
  return { slow, smooth, mid: smooth.map((value, i) => value - slow[i]), fast: values.map((value, i) => value - smooth[i]) }
}

function rootMeanSquare(values: Float64Array, from: number, to: number, aboutMean: boolean): number {
  let centre = 0
  if (aboutMean) {
    for (let i = from; i < to; i++)
      centre += values[i] / (to - from)
  }
  let sum = 0
  for (let i = from; i < to; i++)
    sum += (values[i] - centre) ** 2
  return Math.sqrt(sum / (to - from))
}

/**
 * The windows a stretch is read in: `window` seconds each where it is long enough, else the stretch whole and `full`
 * false. Only the fast band is read in a window that is not full, which is too short to tell the two slower bands apart.
 */
function windowsOf(frames: number): { from: number, to: number, full: boolean }[] {
  const size = Math.round(STAND_RULES.window * STAND_HZ)
  const hop = Math.round(STAND_RULES.hop * STAND_HZ)
  if (frames < size)
    return [{ from: 0, to: frames, full: false }]
  const windows: { from: number, to: number, full: boolean }[] = []
  for (let from = 0; from + size <= frames; from += hop)
    windows.push({ from, to: from + size, full: true })
  return windows
}

/** The largest sinusoid of `values` among the breath's rates inside one window: its rate, Hz, and its size. */
function breathPeak(values: Float64Array, from: number, to: number): { hz: number, size: number } {
  const n = to - from
  let centre = 0
  for (let i = from; i < to; i++)
    centre += values[i] / n
  let best = { hz: 0, size: 0 }
  const first = Math.ceil(STAND_RULES.breathHz[0] * n / STAND_HZ)
  const last = Math.floor(STAND_RULES.breathHz[1] * n / STAND_HZ)
  for (let k = first; k <= last; k++) {
    let cos = 0
    let sin = 0
    for (let i = 0; i < n; i++) {
      const angle = 2 * Math.PI * k * i / n
      cos += (values[from + i] - centre) * Math.cos(angle)
      sin += (values[from + i] - centre) * Math.sin(angle)
    }
    const size = 2 * Math.hypot(cos, sin) / n
    if (size > best.size)
      best = { hz: k * STAND_HZ / n, size }
  }
  return best
}

/**
 * Reads a standing take: where its weight is and how it shifts, how the hip line, the trunk, the knees and the arms
 * answer, and how much the pelvis, the trunk, the head and the hands move, in position and in rotation, split by rate.
 * Only stretches through which both feet stay planted are read. A take without one has no values.
 */
export function readStand(take: StandTake, options: StandOptions = {}): StandReading {
  const stretches = plantedStretches(take, options)
  const pieces = stretches.map(([from, to]) => readPiece(take, from, to))
  const frames = pieces.reduce((sum, piece) => sum + piece.frames, 0)
  const values = Object.fromEntries(STAND_KEYS.map(key => [key, null])) as Record<StandKey, number | null>
  const stays: StandStay[] = []
  const returns: StandReturn[] = []
  const crossings: number[] = []
  const travels: number[] = []
  let shifts = 0
  if (!frames)
    return { id: take.id, stretches: 0, seconds: 0, values, stays, returns, parked: { left: 0, right: 0 }, crossings, shifts }
  const weighted = (pick: (piece: Piece) => number) => pieces.reduce((sum, piece) => sum + pick(piece) * piece.frames, 0) / frames
  values.stance = weighted(piece => 2 * piece.half)
  for (const key of ['armOut', 'armFore', 'elbow', 'handOut', 'handAhead'] as const)
    values[key] = weighted(piece => piece.posture[key])

  // The weight: parked frames, stays and shifts, piece by piece.
  const lapse = Math.round(STAND_RULES.stayLapse * STAND_HZ)
  const parked = { side: [] as number[], pelvis: [] as number[], hipDrop: [] as number[], shoulder: [] as number[], trunk: [] as number[], standingKnee: [] as number[], freeKnee: [] as number[], ankle: [] as number[] }
  let parkedFrames = 0
  // Parked frames over the left foot and over the right.
  const parkedSides = [0, 0]
  const hipCorrelations: number[] = []
  const hipsRolls: number[] = []
  const staySways: number[] = []
  const drop = { together: 0, spread: 0 }
  const answers = { weight: 0, sums: Object.fromEntries(STAND_LINKS.map(link => [link, 0])) as Record<StandLink, number> }
  pieces.forEach((piece, stretch) => {
    const where = (value: number) => value > STAND_RULES.parked ? 1 : value < -STAND_RULES.parked ? -1 : 0
    const tilt = piece.series.hipTilt as Float64Array
    for (let i = 0; i < piece.frames; i++) {
      const sign = where(piece.sideCalm[i])
      if (!sign)
        continue
      parkedFrames++
      parkedSides[sign > 0 ? 0 : 1]++
      if (piece.links)
        hipsRolls.push(Math.abs(piece.links[i * STAND_LINKS.length + HIPS_ROLL]) * DEG)
      parked.side.push(Math.abs(piece.sideCalm[i]))
      parked.pelvis.push(Math.abs(piece.sideCalm[i]) * piece.half)
      // Positive side is over the left foot: the free hip is the right one, lower when the left end of the line is higher.
      parked.hipDrop.push(sign * tilt[i])
      parked.shoulder.push(-sign * (piece.series.shoulderTilt as Float64Array)[i])
      parked.trunk.push(sign * (piece.series.trunkSide as Float64Array)[i])
      parked.standingKnee.push(piece.knees[sign > 0 ? 0 : 1][i])
      parked.freeKnee.push(piece.knees[sign > 0 ? 1 : 0][i])
      parked.ankle.push(-sign * piece.ankleRise[i])
    }
    const r = correlation(piece.side, tilt)
    if (r !== null)
      hipCorrelations.push(r)
    // How the pelvis's height goes with its distance from the middle: the slope of one on the other, summed over pieces.
    const up = piece.series.pelvisUp as Float64Array
    const away = piece.sideCalm.map(Math.abs)
    const meanUp = mean(up)
    const meanAway = mean(away)
    for (let i = 0; i < piece.frames; i++) {
      drop.together += (up[i] - meanUp) * (away[i] - meanAway)
      drop.spread += (away[i] - meanAway) ** 2
    }
    // Each link's mean on the left foot less its mean on the right, over the pelvis's alike, so what the take holds
    // on both sides (a rest pose, a facing) drops out. A piece counts by the shorter of its two sides.
    if (piece.links) {
      const count = [0, 0]
      const offset = [0, 0]
      const sums = [new Float64Array(STAND_LINKS.length), new Float64Array(STAND_LINKS.length)]
      for (let i = 0; i < piece.frames; i++) {
        const sign = where(piece.sideCalm[i])
        if (!sign)
          continue
        const k = sign > 0 ? 0 : 1
        count[k]++
        offset[k] += piece.sideCalm[i]
        for (let link = 0; link < STAND_LINKS.length; link++)
          sums[k][link] += piece.links[i * STAND_LINKS.length + link]
      }
      const weight = Math.min(count[0], count[1])
      if (weight >= 2 * STAND_HZ) {
        const apart = offset[0] / count[0] - offset[1] / count[1]
        answers.weight += weight
        STAND_LINKS.forEach((link, k) => answers.sums[link] += weight * (sums[0][k] / count[0] - sums[1][k] / count[1]) / apart * DEG)
      }
    }
    // Stays on the calm side: a return inside the threshold of up to `lapse` frames does not end one, a pass to the other side does.
    let sign = 0
    let start = 0
    let lastBeyond = 0
    const close = (end: number, cut: boolean) => {
      if (sign) {
        const through = Array.from(piece.sideCalm.subarray(start, end), Math.abs)
        stays.push({ stretch, start: stretches[stretch][0] + start, seconds: (end - start) / STAND_HZ, sign: sign > 0 ? 1 : -1, side: percentile(through, 0.5), cut: cut || start === 0 })
      }
      sign = 0
    }
    for (let i = 0; i < piece.frames; i++) {
      const now = where(piece.sideCalm[i])
      if (sign && now === sign) {
        lastBeyond = i
      }
      else if (sign && (now === -sign || i - lastBeyond > lapse)) {
        close(lastBeyond + 1, false)
      }
      if (!sign && now) {
        sign = now
        start = i
        lastBeyond = i
      }
    }
    close(lastBeyond + 1, lastBeyond + 1 >= piece.frames - lapse)
    // How the pelvis sways about its place within a stay, away from the shifts at either end.
    const trim = Math.round(STAND_RULES.swayTrim * STAND_HZ)
    for (const stay of stays) {
      if (stay.stretch !== stretch || stay.seconds < STAND_RULES.swayStay)
        continue
      const from = stay.start - stretches[stretch][0] + trim
      staySways.push(rootMeanSquare(piece.sideCalm, from, from + Math.round(stay.seconds * STAND_HZ) - 2 * trim, true))
    }
    // Shifts and crossing times under the shift average: from the last frame beyond on one side to the first beyond on the other.
    const countShifts = (side: Float64Array, onCrossing?: (seconds: number) => void) => {
      let count = 0
      let held = 0
      let left = 0
      for (let i = 0; i < piece.frames; i++) {
        const now = where(side[i])
        if (!now)
          continue
        if (held && now !== held) {
          count++
          onCrossing?.((i - left) / STAND_HZ)
        }
        held = now
        left = i
      }
      return count
    }
    countShifts(piece.sideAverage, seconds => crossings.push(seconds))
    shifts += countShifts(piece.sideCalm)
    // How long the way from one stay to the next on the other side takes, between a tenth and nine tenths of it: the
    // last frame still within a tenth of the stay she leaves, to the first within a tenth of the stay she reaches.
    const here = stays.filter(stay => stay.stretch === stretch)
    for (let k = 1; k < here.length; k++) {
      const [from, to] = [here[k - 1], here[k]]
      if (from.sign === to.sign) {
        const begin = from.start - stretches[stretch][0] + Math.round(from.seconds * STAND_HZ)
        const end = to.start - stretches[stretch][0]
        let nearest = Infinity
        for (let i = begin; i < end; i++)
          nearest = Math.min(nearest, from.sign * piece.sideCalm[i])
        returns.push({ seconds: (end - begin) / STAND_HZ, nearest })
        continue
      }
      const a = from.sign * from.side
      const b = to.sign * to.side
      const toward = Math.sign(b - a)
      const begin = from.start - stretches[stretch][0]
      const end = Math.min(piece.frames, to.start - stretches[stretch][0] + Math.round(to.seconds * STAND_HZ))
      let reached = -1
      for (let i = begin; i < end && reached < 0; i++) {
        if (toward * (piece.sideAverage[i] - (a + 0.9 * (b - a))) >= 0)
          reached = i
      }
      let leaves = reached
      while (leaves > begin && toward * (piece.sideAverage[leaves] - (a + 0.1 * (b - a))) > 0)
        leaves--
      if (reached > leaves)
        travels.push((reached - leaves) / STAND_HZ)
    }
  })
  values.parkedShare = parkedFrames / frames
  values.parkedHipsRoll = hipsRolls.length ? percentile(hipsRolls, 0.95) : null
  values.staySway = median(staySways)
  // Under three seconds parked, a take says nothing of how it parks.
  if (parkedFrames >= 3 * STAND_HZ) {
    values.homeShare = Math.max(parkedSides[0], parkedSides[1]) / parkedFrames
    values.returnsPerMinute = returns.length / (parkedFrames / STAND_HZ / 60)
  }
  // Fewer than three say little of a take's middle one.
  const middle = (seconds: readonly number[]) => seconds.length >= 3 ? percentile(seconds, 0.5) : null
  values.staySeconds = middle(stays.map(stay => stay.seconds))
  values.legSeconds = middle(standLegs(stays).map(leg => leg.seconds))
  values.crossingSeconds = middle(crossings)
  values.travelSeconds = middle(travels)
  values.shiftsPerMinute = shifts / (frames / STAND_HZ / 60)
  values.sideHipCorr = median(hipCorrelations)
  // Under three seconds parked, a take says nothing of how it parks.
  if (parkedFrames >= 3 * STAND_HZ) {
    values.parkedSide = median(parked.side)
    values.parkedPelvis = median(parked.pelvis)
    values.freeHipDrop = median(parked.hipDrop)
    values.shoulderCounter = median(parked.shoulder)
    values.trunkToStance = median(parked.trunk)
    values.standingKnee = median(parked.standingKnee)
    values.freeKnee = median(parked.freeKnee)
    values.freeAnkleRise = median(parked.ankle)
    values.freeKneeMore = median(parked.freeKnee.map((free, k) => free - parked.standingKnee[k]))
  }
  // A take that never leaves the middle, or never the side, has no slope.
  if (drop.spread / frames > 0.01)
    values.pelvisDropPerSide = -drop.together / drop.spread
  if (answers.weight) {
    for (const link of STAND_LINKS)
      values[`${link}Answer`] = answers.sums[link] / answers.weight
  }

  // Amounts by rate band, window by window.
  const sizes = Object.fromEntries(STAND_KEYS.map(key => [key, [] as number[]])) as Record<StandKey, number[]>
  const changes = { pelvis: [] as number[], head: [] as number[], hand: [] as number[] }
  for (const piece of pieces) {
    const windows = windowsOf(piece.frames)
    const record = (name: StandSeries, bands: readonly Bands[]) => {
      for (const window of windows) {
        for (const band of STAND_BANDS) {
          if (band !== 'fast' && !window.full)
            continue
          // Several components add as squares: a hand's three axes, and the two hands' mean.
          sizes[`${name}.${band}`].push(Math.sqrt(bands.reduce((sum, split) => sum + rootMeanSquare(split[band], window.from, window.to, band === 'slow') ** 2, 0)))
        }
      }
    }
    const split = {} as Record<Exclude<StandSeries, 'hand'>, Bands | null>
    for (const [name, series] of Object.entries(piece.series) as [Exclude<StandSeries, 'hand'>, Float64Array | null][]) {
      split[name] = series ? splitBands(series) : null
      if (series)
        record(name, [split[name] as Bands])
    }
    const hands = piece.hands.map(axes => axes.map(axis => splitBands(axis)))
    const both = (pick: (axes: Bands[]) => Bands[], name: StandSeries) => {
      // The mean of the two hands, each hand's axes added as squares.
      for (const window of windows) {
        for (const band of STAND_BANDS) {
          if (band !== 'fast' && !window.full)
            continue
          const each = hands.map(axes => Math.sqrt(pick(axes).reduce((sum, s) => sum + rootMeanSquare(s[band], window.from, window.to, band === 'slow') ** 2, 0)))
          sizes[`${name}.${band}`].push((each[0] + each[1]) / 2)
        }
      }
    }
    both(axes => axes, 'hand')
    both(axes => [axes[0]], 'handSide')
    both(axes => [axes[1]], 'handFore')
    both(axes => [axes[2]], 'handUp')
    // Travel: the speed of what is slower than the fast band, so capture noise does not count as motion.
    const speed = (parts: readonly Float64Array[], from: number, to: number) => {
      let sum = 0
      for (let i = from + 1; i < to; i++)
        sum += Math.hypot(...parts.map(part => part[i] - part[i - 1])) * STAND_HZ
      return sum / (to - from - 1)
    }
    const smooth = (name: Exclude<StandSeries, 'hand'>) => (split[name] as Bands).smooth
    const perWindow = windows.map(window => ({
      pelvis: speed([smooth('pelvisSide'), smooth('pelvisFore'), smooth('pelvisUp')], window.from, window.to),
      head: speed([smooth('headSide'), smooth('headFore'), smooth('headUp')], window.from, window.to),
      trunk: speed([smooth('trunkSide'), smooth('trunkFore')], window.from, window.to),
      hand: (speed(hands[0].map(s => s.smooth), window.from, window.to) + speed(hands[1].map(s => s.smooth), window.from, window.to)) / 2,
    }))
    const stride = Math.round(STAND_RULES.window / STAND_RULES.hop)
    perWindow.forEach((window, k) => {
      sizes.pelvisSpeed.push(window.pelvis)
      sizes.headSpeed.push(window.head)
      sizes.trunkSpeed.push(window.trunk)
      sizes.handSpeed.push(window.hand)
      // One window against the next that shares no frame with it.
      const next = perWindow[k + stride]
      if (next && windows[k].full) {
        for (const part of ['pelvis', 'head', 'hand'] as const) {
          if (window[part] > 0 && next[part] > 0)
            changes[part].push(Math.abs(Math.log(next[part] / window[part])))
        }
      }
    })
    const rise = piece.series.shoulderRise as Float64Array
    for (const window of windows) {
      const peak = breathPeak(rise, window.from, window.to)
      sizes.breathHz.push(peak.hz)
      sizes.breathRise.push(peak.size)
      const smoothHands = [0, 1].map(axis => hands.map(hand => hand[axis].smooth.subarray(window.from, window.to)))
      const side = correlation(smoothHands[0][0], smoothHands[0][1])
      const fore = correlation(smoothHands[1][0], smoothHands[1][1])
      if (side !== null)
        sizes.handsSideCorr.push(side)
      if (fore !== null)
        sizes.handsForeCorr.push(fore)
      // Whether the trunk leans the way the pelvis goes, as a body that sways about its ankles does, and how far.
      const pelvisFore = smooth('pelvisFore').subarray(window.from, window.to)
      const lean = smooth('trunkFore').subarray(window.from, window.to)
      const together = correlation(pelvisFore, lean)
      if (together !== null) {
        sizes.foreLeanCorr.push(together)
        sizes.foreLeanPerPelvis.push(together * rootMeanSquare(lean, 0, lean.length, true) / rootMeanSquare(pelvisFore, 0, pelvisFore.length, true))
      }
    }
  }
  for (const key of STAND_KEYS) {
    if (sizes[key].length)
      values[key] = median(sizes[key])
  }
  for (const part of ['pelvis', 'head', 'hand'] as const)
    values[`${part}Change`] = changes[part].length ? Math.exp(percentile(changes[part], 0.5)) : null
  return { id: take.id, stretches: pieces.length, seconds: frames / STAND_HZ, values, stays, returns, parked: { left: parkedSides[0] / STAND_HZ, right: parkedSides[1] / STAND_HZ }, crossings, shifts }
}
