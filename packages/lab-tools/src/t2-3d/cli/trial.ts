import type { LibraryTrialCue, LibraryTrialFrame } from '@proj-airi/motion-driver-humanoid/library'

import type { Motion3dCliContext } from '../../../bin/motion3d'
import type { ViewCamera } from '../frames/render'
import type { TrialBody } from '../trial/bodies'

import process from 'node:process'

import { execFileSync, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { mkdir, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'

import { errorMessageFrom } from '@moeru/std'
import { createLibraryTrial, createRigSolver } from '@proj-airi/motion-driver-humanoid/library'
import { loadMotionLibrary } from '@proj-airi/motion-library'

import { chooseClipCodec, findOnPath, isExecutableFile } from '../frames/clip'
import { drawText, GLYPH_HEIGHT } from '../frames/font'
import { cameraToward, framingFor, rasterize, VIEW_CAMERAS } from '../frames/render'
import { loadMMDBody, loadVRMBody } from '../trial/bodies'
import { createContactMeasure } from '../trial/measure'

const usage = 'Usage: lab:motion3d trial [--mmd <pmx>] [--vrm <vrm>] --out <dir> [--seed <n>] [--distance <leg lengths>] [--urgency <0-1>] [--rest-phase <s>] [--wave-side right|left|none] [--wave-at <s>] [--goal-at <s>] [--seconds <s>] [--repeat] [--video]'

const HZ = 60
/** Seconds she rests before scene time 0. Cue times are scene times. */
const WARMUP_SECONDS = 1
const VIDEO_HZ = 30
const PANEL = { width: 360, height: 480 }
const HEADER = 3 * (GLYPH_HEIGHT + 2) * 2

class TrialUsageError extends Error {}

function parse(args: readonly string[], cwd: string) {
  const { values } = parseArgs({
    args: [...args],
    options: {
      'mmd': { type: 'string' },
      'vrm': { type: 'string' },
      'out': { type: 'string' },
      'seed': { type: 'string', default: '1' },
      'distance': { type: 'string', default: '4.6' },
      'urgency': { type: 'string', default: '0.5' },
      'rest-phase': { type: 'string', default: '0' },
      'wave-side': { type: 'string', default: 'right' },
      'wave-at': { type: 'string', default: '2.4' },
      'goal-at': { type: 'string', default: '1' },
      'seconds': { type: 'string', default: '8' },
      'repeat': { type: 'boolean', default: false },
      'video': { type: 'boolean', default: false },
    },
  })
  if (!values.out || (!values.mmd && !values.vrm))
    throw new TrialUsageError(usage)
  const number = (name: keyof typeof values) => {
    const value = Number(values[name])
    if (!Number.isFinite(value))
      throw new TrialUsageError(`--${name} must be a number`)
    return value
  }
  const side = values['wave-side']
  if (!['right', 'left', 'none'].includes(side!))
    throw new TrialUsageError('--wave-side must be right, left or none')
  return {
    mmd: values.mmd ? resolve(cwd, values.mmd) : null,
    vrm: values.vrm ? resolve(cwd, values.vrm) : null,
    out: resolve(cwd, values.out),
    seed: number('seed'),
    distance: number('distance'),
    urgency: number('urgency'),
    restPhase: number('rest-phase'),
    waveSide: side as 'right' | 'left' | 'none',
    waveAt: number('wave-at'),
    goalAt: number('goal-at'),
    seconds: number('seconds'),
    repeat: values.repeat,
    video: values.video,
  }
}

type TrialOptions = ReturnType<typeof parse>

/** She starts at the origin facing +X along her stage line; her right is +Z, toward the camera. */
function cues(options: TrialOptions): LibraryTrialCue[] {
  const list: LibraryTrialCue[] = [{ at: WARMUP_SECONDS + options.goalAt, kind: 'goal', x: options.distance, urgency: options.urgency }]
  if (options.waveSide !== 'none')
    list.push({ at: WARMUP_SECONDS + options.waveAt, kind: 'wave', target: [options.distance * 0.75, 1.5, options.waveSide === 'right' ? 3 : -3] })
  return list
}

interface BodyRun {
  body: TrialBody
  measure: ReturnType<typeof createContactMeasure>
  solver: ReturnType<typeof createRigSolver>
  digest: ReturnType<typeof createHash>
  rootX: number
}

/** Walks every body through the same director and performer frames and measures each after its own frame. */
async function runOnce(options: TrialOptions, onFrame?: (frame: LibraryTrialFrame, runs: BodyRun[], index: number) => Promise<void>) {
  const library = await loadMotionLibrary()
  const bodies: TrialBody[] = []
  if (options.mmd)
    bodies.push(await loadMMDBody(options.mmd))
  if (options.vrm)
    bodies.push(await loadVRMBody(options.vrm))
  const runs: BodyRun[] = bodies.map(body => ({ body, measure: createContactMeasure(body), solver: createRigSolver(body.rig), digest: createHash('sha256'), rootX: 0 }))
  const trial = createLibraryTrial({ library, seed: options.seed, start: { x: 0, z: 0, yaw: Math.PI / 2, restPhase: options.restPhase - WARMUP_SECONDS }, cues: cues(options) })
  const events: LibraryTrialFrame['events'] = []
  const timeline: { time: number, travel: string, wave: string | null }[] = []
  // Hair and cloth settle while she rests before the scene starts; the warm-up is neither measured nor drawn.
  for (let index = 0; index < WARMUP_SECONDS * HZ; index++) {
    const frame = trial.step(1 / HZ)
    for (const run of runs)
      run.body.step(run.solver.solve(frame.pose, 1 / HZ).pose, 1 / HZ)
  }
  const frames = Math.round(options.seconds * HZ)
  let last: LibraryTrialFrame | null = null
  for (let index = 0; index < frames; index++) {
    const stepped = trial.step(1 / HZ)
    const frame = { ...stepped, time: stepped.time - WARMUP_SECONDS }
    last = frame
    events.push(...frame.events.map(event => ({ ...event, time: event.time - WARMUP_SECONDS })))
    if (index % (HZ / 10) === 0)
      timeline.push({ time: Number(frame.time.toFixed(3)), travel: frame.travel.id, wave: frame.wave?.id ?? null })
    for (const run of runs) {
      const { pose, report } = run.solver.solve(frame.pose, 1 / HZ)
      run.body.step(pose, 1 / HZ)
      run.measure.observe(frame.time, frame.pose, report, frame.travel.id, frame.wave !== null && frame.wave.weight > 0.5)
      run.digest.update(run.body.digest())
      run.rootX = pose.hips[0] / run.body.rig.legLength
    }
    await onFrame?.(frame, runs, index)
  }
  const summary = {
    selection: events.map((event) => {
      if (event.kind === 'travel-choice') {
        const ranked = event.candidates.filter(candidate => candidate.rejected === undefined).sort((a, b) => a.cost - b.cost).slice(0, 3)
        const rejected = event.candidates.filter(candidate => candidate.rejected && candidate.rejected !== 'role').map(candidate => `${candidate.id}:${candidate.rejected}`)
        return { time: Number(event.time.toFixed(3)), kind: event.kind, from: event.from, chosen: event.chosen, warp: Number(event.warp.toFixed(4)), steer: Number(event.steer.toFixed(4)), ranked: ranked.map(candidate => ({ id: candidate.id, cost: Number(candidate.cost.toFixed(4)) })), rejected }
      }
      if (event.kind === 'wave-choice')
        return { time: Number(event.time.toFixed(3)), kind: event.kind, chosen: event.chosen, delay: event.delay, candidates: event.candidates.map(candidate => ({ id: candidate.id, cost: Number(candidate.cost.toFixed(4)), rejected: candidate.rejected ?? null })) }
      return { ...event, time: Number(event.time.toFixed(3)) }
    }),
    finalRootX: last ? Number(last.pose.root[0].toFixed(4)) : null,
    timeline,
    bodies: runs.map(run => ({
      format: run.body.format,
      asset: run.body.assetSha256.slice(0, 12),
      legLength: Number(run.body.rig.legLength.toFixed(4)),
      missingOptional: ['upperChest', 'leftShoulder', 'rightShoulder', 'leftToes', 'rightToes', 'neck'].filter(bone => !run.body.rig.bones.includes(bone as never)),
      arrivalError: Number(Math.abs(run.rootX - options.distance).toFixed(4)),
      ...run.measure.result(),
      digest: run.digest.digest('hex'),
    })),
  }
  for (const run of runs)
    run.body.dispose()
  return summary
}

function smoothFollow(previous: number | null, value: number): number {
  return previous === null ? value : previous + (value - previous) * 0.08
}

export async function trialMotion3d(args: string[], context: Motion3dCliContext): Promise<number> {
  let options: TrialOptions
  try {
    options = parse(args, context.cwd)
  }
  catch (error) {
    console.error(errorMessageFrom(error) ?? 'usage error')
    return 2
  }
  await mkdir(options.out, { recursive: true })

  let encoder: ReturnType<typeof spawn> | null = null
  let render: ((frame: LibraryTrialFrame, runs: BodyRun[], index: number) => Promise<void>) | undefined
  if (options.video) {
    const ffmpeg = findOnPath('ffmpeg', process.env.PATH, isExecutableFile)
    if (!ffmpeg) {
      console.error('lab:motion3d trial: --video encodes through a system ffmpeg and none is on PATH')
      return 2
    }
    const out = join(options.out, 'trial.mp4')
    const codec = chooseClipCodec(out, execFileSync(ffmpeg, ['-hide_banner', '-encoders'], { encoding: 'utf8' }))
    if (!codec) {
      console.error(`lab:motion3d trial: ${ffmpeg} has no H.264 encoder`)
      return 2
    }
    const views: { name: string, camera: ViewCamera }[] = [
      { name: 'three-quarter', camera: cameraToward([0.75, 0, 0.661]) },
      { name: 'profile', camera: VIEW_CAMERAS.front },
    ]
    const centres = new Map<string, number | null>()
    render = async (frame, runs, index) => {
      if (index % (HZ / VIDEO_HZ) !== 0)
        return
      if (!encoder) {
        const width = PANEL.width * views.length * runs.length
        encoder = spawn(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', `${width}x${PANEL.height + HEADER}`, '-r', String(VIDEO_HZ), '-i', '-', ...codec.args, out], { stdio: ['pipe', 'inherit', 'inherit'] })
      }
      const width = PANEL.width * views.length * runs.length
      const height = PANEL.height + HEADER
      const image = new Uint8Array(width * height * 3).fill(255)
      runs.forEach((run, bodyIndex) => {
        const { vertices, triangles } = run.body.mesh()
        const floor = floorTiles(run.body.rig.legLength)
        const merged = new Float32Array(vertices.length + floor.vertices.length)
        merged.set(vertices)
        merged.set(floor.vertices, vertices.length)
        const base = vertices.length / 3
        const allTriangles = new Uint32Array(triangles.length + floor.triangles.length)
        allTriangles.set(triangles)
        allTriangles.set(floor.triangles.map(value => value + base), triangles.length)
        const framing = framingFor(run.body.bind, PANEL.width, PANEL.height)
        views.forEach((view, viewIndex) => {
          const hips = run.rootX * run.body.rig.legLength
          const across = view.camera.across[0] * hips
          const key = `${bodyIndex}:${viewIndex}`
          const centre = smoothFollow(centres.get(key) ?? null, across)
          centres.set(key, centre)
          const panel = rasterize(merged, allTriangles, view.camera, framing, centre)
          const left = (bodyIndex * views.length + viewIndex) * PANEL.width
          for (let y = 0; y < PANEL.height; y++)
            image.set(panel.subarray(y * PANEL.width * 3, (y + 1) * PANEL.width * 3), ((y + HEADER) * width + left) * 3)
          drawText(image, width, height, left + 6, 4, `${run.body.format} ${view.name}`, 2)
        })
      })
      drawText(image, width, height, 6, 4 + (GLYPH_HEIGHT + 2) * 2, `t ${frame.time.toFixed(2)}s  ${frame.travel.id}${frame.wave ? `  ${frame.wave.id} ${frame.wave.weight.toFixed(2)}` : ''}`, 2)
      drawText(image, width, height, 6, 4 + (GLYPH_HEIGHT + 2) * 4, 'QA renderer: posed mesh only, flat grey. Ground posts every 0.5 leg lengths.', 2)
      if (!encoder!.stdin!.write(image))
        await once(encoder!.stdin!, 'drain')
    }
  }

  const summary = await runOnce(options, render)
  if (encoder) {
    const finished = once(encoder as ReturnType<typeof spawn>, 'exit')
    ;(encoder as ReturnType<typeof spawn>).stdin!.end()
    const [code] = await finished
    if (code !== 0) {
      console.error(`lab:motion3d trial: ffmpeg exited ${code}`)
      return 1
    }
  }
  let replay: { identical: boolean, digests: string[] } | null = null
  if (options.repeat) {
    const again = await runOnce(options)
    const digests = again.bodies.map(body => body.digest)
    replay = {
      identical: JSON.stringify(again.selection) === JSON.stringify(summary.selection) && again.bodies.every((body, index) => body.digest === summary.bodies[index]!.digest),
      digests,
    }
  }
  const document = {
    kind: 'motion3d-library-trial',
    version: 1,
    scene: { seed: options.seed, distance: options.distance, urgency: options.urgency, restPhase: options.restPhase, goalAt: options.goalAt, waveAt: options.waveAt, waveSide: options.waveSide, seconds: options.seconds, hz: HZ },
    ...summary,
    replay,
  }
  await writeFile(join(options.out, 'summary.json'), `${JSON.stringify(document, null, 2)}\n`)
  for (const body of document.bodies)
    console.info(`${body.format}: leg ${body.legLength}, contact max drift ${body.contact.maxDrift.toFixed(4)} L (p95 ${body.contact.p95Drift.toFixed(4)}), max height ${body.contact.maxHeight.toFixed(4)} L, reach error ${body.maxReachError.toFixed(4)} L, anchor correction ${body.maxAnchorCorrection.toFixed(4)} L, hips drop ${body.maxHipsDrop.toFixed(4)} L, arrival error ${body.arrivalError} L, wave frames ${body.wave.frames} (travelling ${body.wave.travelling}, grounded ${body.wave.grounded})`)
  console.info(`choices: ${document.selection.map(event => 'chosen' in event ? event.chosen : event.kind).join(' ')}`)
  if (replay)
    console.info(`replay: ${replay.identical ? 'IDENTICAL' : 'DIFFERENT'}`)
  console.info(`wrote ${join(options.out, 'summary.json')}${options.video ? ` and ${join(options.out, 'trial.mp4')}` : ''}`)
  return replay && !replay.identical ? 1 : 0
}

/**
 * Short posts behind her line every half leg length: the views look level, so a floor would be drawn edge on, and the
 * posts show a sliding foot against the ground instead.
 */
function floorTiles(legLength: number): { vertices: Float32Array, triangles: Uint32Array } {
  const step = 0.5 * legLength
  const vertices: number[] = []
  const triangles: number[] = []
  const height = 0.06 * legLength
  const half = 0.012 * legLength
  for (let i = -6; i < 24; i++) {
    const x = i * step
    for (const z of [-0.8 * legLength]) {
      // A thin box, so both level views see a face of it.
      const base = vertices.length / 3
      for (const [dx, dz] of [[-half, -half], [half, -half], [half, half], [-half, half]] as const)
        vertices.push(x + dx, 0, z + dz, x + dx, height, z + dz)
      for (let side = 0; side < 4; side++) {
        const a = base + side * 2
        const b = base + ((side + 1) % 4) * 2
        triangles.push(a, b, b + 1, a, b + 1, a + 1)
      }
    }
  }
  return { vertices: new Float32Array(vertices), triangles: new Uint32Array(triangles) }
}
