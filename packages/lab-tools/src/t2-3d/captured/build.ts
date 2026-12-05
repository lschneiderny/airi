import type { CapturedChannel, CapturedLibraryFile } from '@proj-airi/motion-driver-humanoid/captured'
import type { DecodedMotionTrace } from '@proj-airi/qa-tools/t2-3d/read-trace'

import type { BvhClip } from '../reference/bvh'
import type { NeutralStance } from './solve'

import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

import { CAPTURED_CHANNELS, encodeCaptured } from '@proj-airi/motion-driver-humanoid/captured'
import { parseTrace } from '@proj-airi/qa-tools/t2-3d/read-trace'
import { Euler, Quaternion, Vector3 } from 'three'

import { parseBvh } from '../reference/bvh'
import { convertBvh } from '../reference/ingest'
import { CapturedSolver, measureNeutralStance, tracePose } from './solve'

const COUNT = CAPTURED_CHANNELS.length
const channel = (name: CapturedChannel) => CAPTURED_CHANNELS.indexOf(name)
const DEG = Math.PI / 180
/** The capture's frame rate, and the rate idle clips are stored at. */
const CAPTURE_HZ = 60
/** The rate an idle clip is stored at: a stand moves slower than 2 Hz, and playback interpolates. */
const IDLE_HZ = 15
/** Frames one stored walk stride is resampled to. */
const STRIDE_SAMPLES = 48
/** The most walk strides the library keeps, the straightest first. */
const STRIDES = 8
/** A walk stride is kept when its heading turns by less than this from heel strike to heel strike. */
const STRAIGHT = 10 * DEG
/**
 * How far below the take's upright stand the pelvis rides, leg lengths. A rig binds with straight legs, and the leg IK
 * needs this slack to keep both feet down while the captured pelvis sways over them.
 */
const KNEE_SLACK = 0.006

export class CapturedBuildError extends Error {
  override readonly name = 'CapturedBuildError'
}

/** The 100STYLE takes the library is built from: the style, and the takes' kinds in `Frame_Cuts.csv`. */
const SOURCE = {
  dataset: '100STYLE',
  license: 'CC BY 4.0',
  attribution: 'Ian Mason, Sebastian Starke, Taku Komura. Real-Time Style Modelling of Human Locomotion via Feature-Wise Transformations and Local Motion Phases. 2022.',
  url: 'https://www.ianxmason.com/100style/',
} as const
const STYLE = 'Neutral'
/**
 * The takes whose standing part is an ordinary stand: arms hanging, trunk upright, head within 12 degrees of level. Each
 * style's take opens with the actor standing before the styled walk, and these differ in the foot the weight is over,
 * the head's carriage and the shoulders' line, which is the stand's variety. A style that poses the arms, the trunk or
 * the head while standing is left out.
 */
const STANDS = [STYLE, 'BigSteps', 'CrossOver', 'DuckFoot', 'FlickLegs', 'HighKnees', 'Kick', 'LimpLeft', 'Lunge', 'PigeonToed', 'Skip', 'TogetherStep'] as const

/**
 * The capture the relaxed stands are solved from: ZeroEGGS as Daniel Holden retargeted it to the Geno skeleton. Its
 * licence forbids sharing anything made from it, so a library that holds these stands stays on the machine that built it.
 */
const RELAXED_SOURCE = {
  dataset: 'ZeroEGGS (Geno retarget)',
  license: 'CC BY-NC-ND 4.0',
  attribution: 'Saeed Ghorbani, Ylva Ferstl, Daniel Holden, Nikolaus F. Troje, Marc-André Carbonneau. ZeroEGGS: Zero-shot Example-based Gesture Generation from Speech. 2022. Retargeted to the Geno skeleton by Daniel Holden.',
  url: 'https://github.com/orangeduck/zeroeggs-retarget',
} as const
/**
 * The takes the actor speaks in a relaxed manner: he parks his weight over one foot for 10 to 30 s with the free hip
 * dropped, then shifts to the other. The retarget's file of a take is `<take>_x_1_0.bvh`.
 */
const RELAXED = ['016_Relaxed_0', '017_Relaxed_1', '018_Relaxed_2', '019_Relaxed_3', '020_Relaxed_4'] as const
/** A take the actor stands still through, arms hanging: the stand the relaxed takes' trunk angles are measured from. */
const AT_EASE = '054_Still_0'
/** Seconds between the frames a take's feet are read at. */
const PLANT_STEP = 0.1
/** A foot that moves slower than this, leg lengths per second, is planted. */
const PLANT_SPEED = 0.12
/** The shortest stretch of planted feet that becomes an idle clip, seconds, and the longest lapse that does not end one. */
const PLANT_SECONDS = 12
const PLANT_LAPSE = 0.4
/** The low-pass that takes the speech beats off a relaxed take's trunk, seconds of standard deviation (`calm`). */
const CALM_SECONDS = 0.35
/** Seconds one quiet stand cross-fades into the next above a relaxed stand's chest (`quietTape`). */
const QUIET_FADE = 1.5

export async function readTake(directory: string, style: string, kind: string): Promise<DecodedMotionTrace> {
  const cuts = (await readFile(join(directory, 'Frame_Cuts.csv'), 'utf8')).split(/\r?\n/).map(line => line.split(','))
  const header = cuts[0]
  const row = cuts.find(cells => cells[0] === style)
  const start = Number(row?.[header.indexOf(`${kind}_START`)])
  const stop = Number(row?.[header.indexOf(`${kind}_STOP`)])
  if (!Number.isInteger(start) || !Number.isInteger(stop))
    throw new CapturedBuildError(`Frame_Cuts.csv has no ${kind} range for ${style}`)
  const clip = parseBvh(await readFile(join(directory, style, `${style}_${kind}.bvh`), 'utf8'))
  return parseTrace(convertBvh(clip, { id: `${style}-${kind}`, profile: '100style', class: kind === 'ID' ? 'idle' : 'walk', assetSha256: '0'.repeat(64), range: { start, stop } }))
}

/** A Geno retarget take as a canonical trace; `from` and `to` are source frames. */
function genoTrace(clip: BvhClip, from = 0, to = clip.rotations.length): DecodedMotionTrace {
  // The ingest converts a Geno clip whole, so a part of a take is cut from the clip before it.
  const part = { ...clip, rotations: clip.rotations.slice(from, to), rootPositions: clip.rootPositions.slice(from, to) }
  return parseTrace(convertBvh(part, { id: 'take', profile: 'geno', class: 'idle', assetSha256: '0'.repeat(64) }))
}

/** The runs of true in `planted` at least `least` entries long, each [start, end); up to `lapse` false entries do not end one. */
export function plantedRuns(planted: readonly boolean[], least: number, lapse: number): [number, number][] {
  const runs: [number, number][] = []
  let start = -1
  let last = -1
  for (let i = 0; i <= planted.length; i++) {
    if (planted[i]) {
      if (start < 0)
        start = i
      last = i
    }
    else if (start >= 0 && (i === planted.length || i - last > lapse)) {
      if (last + 1 - start >= least)
        runs.push([start, last + 1])
      start = -1
    }
  }
  return runs
}

/** A [1 4 6 4 1] / 16 low-pass along time, in place: it takes the capture's frame noise off before a clip is thinned. */
function smooth(values: Float32Array, frames: number): void {
  const source = values.slice()
  const at = (f: number) => Math.max(0, Math.min(frames - 1, f)) * COUNT
  for (let f = 0; f < frames; f++) {
    for (let c = 0; c < COUNT; c++)
      values[f * COUNT + c] = (source[at(f - 2) + c] + 4 * source[at(f - 1) + c] + 6 * source[f * COUNT + c] + 4 * source[at(f + 1) + c] + source[at(f + 2) + c]) / 16
  }
}

const forward = (heading: number) => new Vector3(Math.sin(heading), 0, Math.cos(heading))
const leftward = (heading: number) => new Vector3(Math.cos(heading), 0, -Math.sin(heading))

/** A standing take as an idle clip at `IDLE_HZ`: every angle channel, and the pelvis over the feet. */
export function solveIdle(input: DecodedMotionTrace, stance: NeutralStance): { frames: number, values: Float32Array } {
  const { frames, rig } = input.trace
  let sin = 0
  let cos = 0
  for (let f = 0; f < frames; f++) {
    sin += Math.sin(input.root[f * 4 + 3])
    cos += Math.cos(input.root[f * 4 + 3])
  }
  const heading = Math.atan2(sin, cos)
  const left = leftward(heading)
  const ahead = forward(heading)
  const solver = new CapturedSolver(input, stance)
  const values = new Float32Array(frames * COUNT)
  const side = new Float64Array(frames)
  const height = new Float64Array(frames)
  const lead = new Float64Array(frames)
  const leftFoot = rig.bones.indexOf('leftFoot')
  const rightFoot = rig.bones.indexOf('rightFoot')
  let spacing = 0
  for (let f = 0; f < frames; f++) {
    const { positions } = solver.solve(f, heading, values, f * COUNT)
    const hips = positions[rig.bones.indexOf('hips')]
    const middle = positions[leftFoot].clone().add(positions[rightFoot]).multiplyScalar(0.5)
    spacing += Math.abs(positions[leftFoot].clone().sub(positions[rightFoot]).dot(left)) / 2 / frames
    side[f] = hips.clone().sub(middle).dot(left)
    lead[f] = hips.clone().sub(middle).dot(ahead)
    height[f] = hips.y
  }
  const upright = [...height].sort((a, b) => a - b)[Math.floor(frames * 0.9)]
  const centre = lead.reduce((sum, value) => sum + value, 0) / frames
  for (let f = 0; f < frames; f++) {
    values[f * COUNT + channel('pelvisSide')] = side[f] / spacing
    values[f * COUNT + channel('pelvisY')] = (height[f] - upright) / rig.legLength - KNEE_SLACK
    values[f * COUNT + channel('pelvisZ')] = (lead[f] - centre) / rig.legLength
  }
  smooth(values, frames)
  const step = CAPTURE_HZ / IDLE_HZ
  const kept = Math.floor(frames / step)
  const thinned = new Float32Array(kept * COUNT)
  for (let f = 0; f < kept; f++)
    thinned.set(values.subarray(f * step * COUNT, (f * step + 1) * COUNT), f * COUNT)
  return { frames: kept, values: thinned }
}

const NECK = channel('neckYaw')
const LEFT_ARM = channel('leftClavElev')
const TRUNK_PARTS = ['hips', 'lowerHips', 'mid', 'upper'] as const
interface Stand { frames: number, values: Float32Array }

function turnOf(values: Float32Array, at: number, part: typeof TRUNK_PARTS[number] | 'neck' | 'head'): Quaternion {
  return new Quaternion().setFromEuler(new Euler(values[at + channel(`${part}Pitch`)], values[at + channel(`${part}Yaw`)], values[at + channel(`${part}Roll`)], 'YXZ'))
}

/** The chest's turn from the facing, composed from a frame's trunk channels. */
function chestOf(values: Float32Array, at: number): Quaternion {
  const chest = new Quaternion()
  for (const part of TRUNK_PARTS)
    chest.multiply(turnOf(values, at, part))
  return chest
}

/**
 * A Gaussian low-pass of `seconds` standard deviation over the pelvis and trunk channels, in place. The actor speaks
 * through these takes: it keeps how he stands and shifts his weight, which takes a second or more, and takes off the
 * beats his trunk makes with his speech.
 */
function calm(stand: Stand, seconds: number): void {
  const sigma = seconds * IDLE_HZ
  const reach = Math.ceil(3 * sigma)
  const weights = Array.from({ length: 2 * reach + 1 }, (_, k) => Math.exp(-((k - reach) ** 2) / (2 * sigma * sigma)))
  const total = weights.reduce((sum, weight) => sum + weight, 0)
  const source = stand.values.slice()
  for (let f = 0; f < stand.frames; f++) {
    for (let c = 0; c < NECK; c++) {
      let sum = 0
      for (let k = -reach; k <= reach; k++)
        sum += weights[k + reach] * source[Math.max(0, Math.min(stand.frames - 1, f + k)) * COUNT + c]
      stand.values[f * COUNT + c] = sum / total
    }
  }
}

/**
 * `frames` frames of the quiet stands played one after another from `first`, each cross-faded into the next over
 * `QUIET_FADE` seconds as the player cross-fades its idle spans. A silent person's arms barely move within one stand;
 * what moves them is the change from one stand to the next.
 */
function quietTape(quiet: readonly Stand[], first: number, frames: number): Stand {
  const fade = Math.round(QUIET_FADE * IDLE_HZ)
  const values = new Float32Array(frames * COUNT)
  let at = 0
  for (let k = first; at < frames; k++) {
    const stand = quiet[k % quiet.length]
    for (let f = 0; f < stand.frames && at + f < frames; f++) {
      // The first frames of a stand fade in over the last frames of the one before it.
      const share = at > 0 && f < fade ? (f + 1) / (fade + 1) : 1
      const eased = share * share * (3 - 2 * share)
      for (let c = 0; c < COUNT; c++)
        values[(at + f) * COUNT + c] += eased * (stand.values[f * COUNT + c] - values[(at + f) * COUNT + c])
    }
    // The next stand starts where this one's last `fade` frames begin, which it wrote and the next fades over.
    at += stand.frames - fade
  }
  return { frames, values }
}

/**
 * Replaces what a stand carries above its chest with that of `quiet`, as many frames of a silent person whose arms
 * hang. The head keeps the turn from the facing it has in `quiet`, so it stays level and faces ahead while the chest
 * leans and turns under it, shared evenly between the neck and the head. A hanging arm follows gravity, not the chest:
 * each shoulder keeps the angle to the vertical it has in `quiet`.
 */
export function carryQuietly(stand: Stand, quiet: Stand): void {
  const down = new Vector3()
  const euler = new Euler()
  const hang = (chest: Quaternion) => {
    down.set(0, -1, 0).applyQuaternion(chest.clone().invert())
    return { flex: Math.atan2(down.z, -down.y), abduct: Math.asin(Math.max(-1, Math.min(1, down.x))) }
  }
  const write = (part: 'neck' | 'head', at: number, turn: Quaternion) => {
    euler.setFromQuaternion(turn, 'YXZ')
    stand.values[at + channel(`${part}Yaw`)] = euler.y
    stand.values[at + channel(`${part}Pitch`)] = euler.x
    stand.values[at + channel(`${part}Roll`)] = euler.z
  }
  for (let f = 0; f < stand.frames; f++) {
    const to = f * COUNT
    const quietChest = chestOf(quiet.values, to)
    const chest = chestOf(stand.values, to)
    const head = chest.clone().invert().multiply(quietChest).multiply(turnOf(quiet.values, to, 'neck')).multiply(turnOf(quiet.values, to, 'head'))
    const neck = new Quaternion().slerp(head, 0.5)
    write('neck', to, neck)
    write('head', to, neck.clone().invert().multiply(head))
    stand.values.set(quiet.values.subarray(to + LEFT_ARM, to + COUNT), to + LEFT_ARM)
    const source = hang(quietChest)
    const target = hang(chest)
    for (const side of ['left', 'right'] as const) {
      const sigma = side === 'left' ? 1 : -1
      stand.values[to + channel(`${side}Flex`)] += target.flex - source.flex
      stand.values[to + channel(`${side}Abduct`)] += sigma * (target.abduct - source.abduct)
    }
  }
}

/**
 * The relaxed stands of a local copy of the ZeroEGGS Geno retarget (`directory` holds its `.bvh` files): every stretch
 * of a `RELAXED` take the actor keeps both feet planted through, as an idle clip. He speaks and gestures through them,
 * so each clip keeps his stand and his weight shifts (`calm`) and takes its head and arms from `quiet`, stands of a
 * silent person, played one after another (`quietTape`, `carryQuietly`).
 */
async function solveRelaxedStands(directory: string, quiet: readonly Stand[]): Promise<CapturedLibraryFile['idle'][number][]> {
  const read = async (take: string) => parseBvh(await readFile(join(directory, `${take}_x_1_0.bvh`), 'utf8'))
  const still = await read(AT_EASE)
  /** The source frame of a 60 Hz trace frame, by the whole stride the ingest thins a clip with. */
  const source = (clip: BvhClip, frame: number) => frame * Math.round(1 / (CAPTURE_HZ * clip.frameTime))
  // Without the take's first and last two seconds, where the actor walks on and off his mark.
  const stance = measureNeutralStance(genoTrace(still, source(still, 2 * CAPTURE_HZ), still.rotations.length - source(still, 2 * CAPTURE_HZ)))
  const idle: CapturedLibraryFile['idle'][number][] = []
  for (const take of RELAXED) {
    const clip = await read(take)
    const whole = genoTrace(clip)
    const { rig, frames } = whole.trace
    const feet = [rig.bones.indexOf('leftFoot'), rig.bones.indexOf('rightFoot')]
    const step = Math.round(PLANT_STEP * CAPTURE_HZ)
    // Entry i says whether the feet stay planted from frame `i * step` to frame `(i + 1) * step`.
    const planted: boolean[] = []
    let previous = feet.map(foot => tracePose(whole, 0).positions[foot])
    for (let f = step; f < frames; f += step) {
      const { positions } = tracePose(whole, f)
      const now = feet.map(foot => positions[foot])
      planted.push(Math.max(...now.map((foot, k) => foot.distanceTo(previous[k]))) / rig.legLength / PLANT_STEP < PLANT_SPEED)
      previous = now
    }
    plantedRuns(planted, Math.round(PLANT_SECONDS / PLANT_STEP), Math.round(PLANT_LAPSE / PLANT_STEP)).forEach(([start, end], k) => {
      const stand = solveIdle(genoTrace(clip, source(clip, start * step), source(clip, end * step)), stance)
      calm(stand, CALM_SECONDS)
      carryQuietly(stand, quietTape(quiet, idle.length, stand.frames))
      idle.push({ id: `${take.replace(/^\d+_/, '').toLowerCase().replace('_', '-')}-${k}`, hz: IDLE_HZ, frames: stand.frames, data: encodeCaptured(stand.values) })
    })
  }
  if (!idle.length)
    throw new CapturedBuildError('the relaxed takes hold no planted stand')
  return idle
}

interface Stride {
  readonly from: number
  readonly to: number
  readonly turn: number
  readonly speed: number
}

/**
 * The straight strides of a walking take, left heel strike to left heel strike, each resampled to `STRIDE_SAMPLES`
 * frames and made periodic. The hips' yaw is measured from the direction of travel.
 */
function solveWalk(input: DecodedMotionTrace, stance: NeutralStance): { strides: number, seconds: number, speed: number, values: Float32Array } {
  const { frames, rig } = input.trace
  const hipsBone = rig.bones.indexOf('hips')
  const feet = { left: rig.bones.indexOf('leftFoot'), right: rig.bones.indexOf('rightFoot') }
  const hips: Vector3[] = []
  const ankles: Record<'left' | 'right', Vector3[]> = { left: [], right: [] }
  for (let f = 0; f < frames; f++) {
    const { positions } = tracePose(input, f)
    hips.push(positions[hipsBone])
    ankles.left.push(positions[feet.left])
    ankles.right.push(positions[feet.right])
  }
  // The direction of travel: the hips' velocity averaged over about a stride, which cancels the stride's own sway.
  const window = 40
  const heading = new Float64Array(frames)
  for (let f = 0; f < frames; f++) {
    const a = hips[Math.max(0, f - window)]
    const b = hips[Math.min(frames - 1, f + window)]
    const raw = Math.atan2(b.x - a.x, b.z - a.z)
    heading[f] = f === 0 ? raw : heading[f - 1] + Math.atan2(Math.sin(raw - heading[f - 1]), Math.cos(raw - heading[f - 1]))
  }
  // A heel strike: the ankle stops moving forward against the hips while it is ahead of them.
  const strikes: { foot: 'left' | 'right', frame: number }[] = []
  for (const foot of ['left', 'right'] as const) {
    const reach = (f: number) => ankles[foot][f].clone().sub(hips[f]).dot(forward(heading[f]))
    for (let f = 2; f < frames; f++) {
      if (reach(f - 1) > reach(f - 2) && reach(f) <= reach(f - 1) && reach(f) > 0.05 * rig.legLength)
        strikes.push({ foot, frame: f - 1 })
    }
  }
  strikes.sort((a, b) => a.frame - b.frame)
  const candidates: Stride[] = []
  for (let i = 0; i + 2 < strikes.length; i++) {
    const [a, b, c] = [strikes[i], strikes[i + 1], strikes[i + 2]]
    if (a.foot !== 'left' || b.foot !== 'right' || c.foot !== 'left' || a.frame < 4 || c.frame > frames - 5)
      continue
    let path = 0
    for (let f = a.frame; f < c.frame; f++)
      path += Math.hypot(hips[f + 1].x - hips[f].x, hips[f + 1].z - hips[f].z)
    candidates.push({ from: a.frame, to: c.frame, turn: Math.abs(heading[c.frame] - heading[a.frame]), speed: path / ((c.frame - a.frame) / CAPTURE_HZ) / rig.legLength })
  }
  const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]
  const length = median(candidates.map(stride => stride.to - stride.from))
  const straight = candidates.filter(stride => stride.turn < STRAIGHT && Math.abs(stride.to - stride.from - length) <= 0.15 * length)
  const pace = median(straight.map(stride => stride.speed))
  const chosen = straight.filter(stride => stride.speed >= 0.9 * pace).sort((a, b) => a.turn - b.turn).slice(0, STRIDES).sort((a, b) => a.from - b.from)
  if (!chosen.length)
    throw new CapturedBuildError('the walking take has no straight stride')
  const solver = new CapturedSolver(input, stance)
  const values = new Float32Array(chosen.length * STRIDE_SAMPLES * COUNT)
  const margin = 2
  chosen.forEach((stride, k) => {
    const count = stride.to - stride.from + 1 + 2 * margin
    const solved = new Float32Array(count * COUNT)
    for (let i = 0; i < count; i++)
      solver.solve(stride.from - margin + i, heading[stride.from - margin + i], solved, i * COUNT)
    smooth(solved, count)
    const span = stride.to - stride.from
    for (let c = 0; c < COUNT; c++) {
      if (c < 3)
        continue
      const at = (s: number) => {
        const position = margin + s / STRIDE_SAMPLES * span
        const floor = Math.floor(position)
        return solved[floor * COUNT + c] + (position - floor) * (solved[Math.min(count - 1, floor + 1) * COUNT + c] - solved[floor * COUNT + c])
      }
      // Periodic: the stride ends where it began, the difference taken off as a ramp along it.
      const drift = at(STRIDE_SAMPLES) - at(0)
      for (let s = 0; s < STRIDE_SAMPLES; s++)
        values[(k * STRIDE_SAMPLES + s) * COUNT + c] = at(s) - s / STRIDE_SAMPLES * drift
    }
  })
  const mean = (pick: (stride: Stride) => number) => chosen.reduce((sum, stride) => sum + pick(stride), 0) / chosen.length
  return { strides: chosen.length, seconds: mean(stride => (stride.to - stride.from) / CAPTURE_HZ), speed: mean(stride => stride.speed), values }
}

/**
 * Builds the captured motion library from a local copy of the 100STYLE dataset (`directory` holds `Frame_Cuts.csv` and
 * one folder per style): the standing part of each take in `STANDS` as an idle clip, and the straight strides of the
 * neutral forward walk. With `relaxed`, a local copy of the ZeroEGGS Geno retarget's `.bvh` files, the idle clips are
 * that capture's relaxed stands instead, with the 100STYLE stands' hanging arms.
 */
export async function buildCapturedLibrary(directory: string, relaxed?: string): Promise<CapturedLibraryFile> {
  const standing = await readTake(directory, STYLE, 'ID')
  const stance = measureNeutralStance(standing)
  const stands: { id: string, frames: number, values: Float32Array }[] = []
  for (const style of STANDS) {
    const stand = solveIdle(style === STYLE ? standing : await readTake(directory, style, 'ID'), stance)
    stands.push({ id: `${style.replace(/[A-Z]/g, (letter, at: number) => `${at ? '-' : ''}${letter.toLowerCase()}`)}-idle`, ...stand })
  }
  const idle = relaxed === undefined
    ? stands.map(stand => ({ id: stand.id, hz: IDLE_HZ, frames: stand.frames, data: encodeCaptured(stand.values) }))
    : await solveRelaxedStands(relaxed, stands)
  const walk = solveWalk(await readTake(directory, STYLE, 'FW'), stance)
  return {
    version: 1,
    source: SOURCE,
    ...relaxed === undefined ? {} : { idleSource: RELAXED_SOURCE },
    channels: [...CAPTURED_CHANNELS],
    idle,
    walk: { id: `${STYLE.toLowerCase()}-walk`, samples: STRIDE_SAMPLES, strides: walk.strides, strideSeconds: walk.seconds, speed: walk.speed, data: encodeCaptured(walk.values) },
  }
}
