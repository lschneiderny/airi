import type { CapturedChannel, CapturedLibraryFile } from '@proj-airi/motion-driver-humanoid/captured'
import type { DecodedMotionTrace } from '@proj-airi/qa-tools/t2-3d/read-trace'

import type { NeutralStance } from './solve'

import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

import { CAPTURED_CHANNELS, encodeCaptured } from '@proj-airi/motion-driver-humanoid/captured'
import { parseTrace } from '@proj-airi/qa-tools/t2-3d/read-trace'
import { Vector3 } from 'three'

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
 * neutral forward walk.
 */
export async function buildCapturedLibrary(directory: string): Promise<CapturedLibraryFile> {
  const standing = await readTake(directory, STYLE, 'ID')
  const stance = measureNeutralStance(standing)
  const idle: CapturedLibraryFile['idle'][number][] = []
  for (const style of STANDS) {
    const stand = solveIdle(style === STYLE ? standing : await readTake(directory, style, 'ID'), stance)
    idle.push({ id: `${style.replace(/[A-Z]/g, (letter, at: number) => `${at ? '-' : ''}${letter.toLowerCase()}`)}-idle`, hz: IDLE_HZ, frames: stand.frames, data: encodeCaptured(stand.values) })
  }
  const walk = solveWalk(await readTake(directory, STYLE, 'FW'), stance)
  return {
    version: 1,
    source: SOURCE,
    channels: [...CAPTURED_CHANNELS],
    idle,
    walk: { id: `${STYLE.toLowerCase()}-walk`, samples: STRIDE_SAMPLES, strides: walk.strides, strideSeconds: walk.seconds, speed: walk.speed, data: encodeCaptured(walk.values) },
  }
}
