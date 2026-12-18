import type { LibraryTrialCue, LibraryTrialFrame } from '@proj-airi/motion-driver-humanoid/library'
import type { Foot, MotionLibrary } from '@proj-airi/motion-library'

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
import { ARRIVE_TOLERANCE, createLibraryTrial, createRigSolver } from '@proj-airi/motion-driver-humanoid/library'
import { loadMotionLibrary, MAX_ROOT_SPEED } from '@proj-airi/motion-library'

import { chooseClipCodec, findOnPath, isExecutableFile } from '../frames/clip'
import { drawText, GLYPH_HEIGHT } from '../frames/font'
import { cameraToward, framingFor, rasterize, VIEW_CAMERAS } from '../frames/render'
import { loadMMDBody, loadVRMBody } from '../trial/bodies'
import { createContactMeasure } from '../trial/measure'

const usage = 'Usage: lab:motion3d trial [--mmd <pmx>] [--vrm <vrm>] --out <dir> [--seed <n>] [--distance <leg lengths>] [--urgency <0-1>] [--rest-phase <s>] [--wave-side right|left|none] [--wave-at <s>] [--goal-at <s>] [--seconds <s>] [--reverse-to <leg lengths> [--reverse-at <s>] [--reverse-strike left|right|none] [--reverse-update before|after]] [--repeat] [--video]'

const HZ = 60
/** Seconds she rests before scene time 0. Cue times are scene times. */
const WARMUP_SECONDS = 1
const VIDEO_HZ = 30
const PANEL = { width: 360, height: 480 }
const HEADER = 3 * (GLYPH_HEIGHT + 2) * 2
/** The director keeps a goal this long before a new one may replace it, so a reversal comes after it by default. */
const GOAL_DWELL_SECONDS = 3.2
/** A planted pivot of the final body further than this from its anchor, across or up, fails the trial. Leg lengths. */
const CONTACT_LIMIT = 0.01
/** A leg falling this far short of its anchor fails the trial. Leg lengths. */
const REACH_LIMIT = 0.01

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
      'reverse-to': { type: 'string' },
      'reverse-at': { type: 'string' },
      'reverse-strike': { type: 'string', default: 'none' },
      'reverse-update': { type: 'string', default: 'after' },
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
  const strike = values['reverse-strike']
  if (!['right', 'left', 'none'].includes(strike!))
    throw new TrialUsageError('--reverse-strike must be right, left or none')
  if (!['before', 'after'].includes(values['reverse-update']!))
    throw new TrialUsageError('--reverse-update must be before or after')
  const goalAt = number('goal-at')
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
    goalAt,
    seconds: number('seconds'),
    reverse: values['reverse-to'] === undefined
      ? null
      : {
          to: number('reverse-to'),
          at: values['reverse-at'] === undefined ? goalAt + GOAL_DWELL_SECONDS : number('reverse-at'),
          strike: strike as Foot | 'none',
          update: values['reverse-update'] as 'before' | 'after',
        },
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

function trialOf(library: MotionLibrary, options: TrialOptions, list: LibraryTrialCue[]) {
  return createLibraryTrial({ library, seed: options.seed, start: { x: 0, z: 0, yaw: Math.PI / 2, restPhase: options.restPhase - WARMUP_SECONDS }, cues: list })
}

interface Strike { index: number, time: number, foot: Foot }

/** Each heel landing of the scene, by scene frame index and time: the support events a reversal is aligned to. */
function heelStrikes(frames: readonly { time: number, pose: LibraryTrialFrame['pose'] }[]): Strike[] {
  const strikes: Strike[] = []
  const seen: Record<Foot, number | null> = { left: null, right: null }
  frames.forEach((frame, index) => {
    for (const foot of ['left', 'right'] as const) {
      const contact = frame.pose.contacts[foot]
      if (contact && contact.id !== seen[foot] && contact.pivot === 'heel')
        strikes.push({ index, time: frame.time, foot })
      seen[foot] = contact?.id ?? seen[foot]
    }
  })
  return strikes
}

/**
 * A cue time that the trial delivers on scene frame `index`: a cue lands on the update whose time span holds it, so
 * the middle of that span is safe from float rounding.
 */
function cueTimeOf(index: number): number {
  return (WARMUP_SECONDS * HZ + index + 0.5) / HZ
}

type Reversal = { cue: LibraryTrialCue, index: number, strike: Strike | null } | null

/**
 * The reversal cue: at its time, or one update before or after the first heel strike of the named foot from then on,
 * found by playing the scene without it.
 */
function reversalCue(library: MotionLibrary, options: TrialOptions): Reversal {
  const reverse = options.reverse
  if (!reverse)
    return null
  const frameCount = Math.round(options.seconds * HZ)
  const cue = (index: number): LibraryTrialCue => {
    if (index < 0 || index >= frameCount)
      throw new TrialUsageError(`the reversal falls outside the ${options.seconds} s scene`)
    return { at: cueTimeOf(index), kind: 'goal', x: reverse.to, urgency: options.urgency }
  }
  // Scene frame n ends at (n + 1) / HZ seconds.
  if (reverse.strike === 'none') {
    const index = Math.max(0, Math.ceil(reverse.at * HZ - 1e-9) - 1)
    return { cue: cue(index), index, strike: null }
  }
  const trial = trialOf(library, options, cues(options))
  for (let index = 0; index < WARMUP_SECONDS * HZ; index++)
    trial.step(1 / HZ)
  const frames = Array.from({ length: frameCount }, () => {
    const frame = trial.step(1 / HZ)
    return { time: frame.time - WARMUP_SECONDS, pose: frame.pose }
  })
  const strike = heelStrikes(frames).find(candidate => candidate.foot === reverse.strike && candidate.time >= reverse.at)
  if (!strike)
    throw new TrialUsageError(`no ${reverse.strike} heel strike after ${reverse.at} s in the scene`)
  const index = strike.index + (reverse.update === 'before' ? -1 : 1)
  return { cue: cue(index), index, strike }
}

interface BodyRun {
  body: TrialBody
  measure: ReturnType<typeof createContactMeasure>
  solver: ReturnType<typeof createRigSolver>
  digest: ReturnType<typeof createHash>
  rootX: number
}

/** Walks every body through the same director and performer frames and measures each after its own frame. */
async function runOnce(options: TrialOptions, reversal: Reversal, onFrame?: (frame: LibraryTrialFrame, runs: BodyRun[], index: number) => Promise<void>) {
  const library = await loadMotionLibrary()
  const bodies: TrialBody[] = []
  if (options.mmd)
    bodies.push(await loadMMDBody(options.mmd))
  if (options.vrm)
    bodies.push(await loadVRMBody(options.vrm))
  const runs: BodyRun[] = bodies.map(body => ({ body, measure: createContactMeasure(body), solver: createRigSolver(body.rig), digest: createHash('sha256'), rootX: 0 }))
  const trial = trialOf(library, options, reversal ? [...cues(options), reversal.cue] : cues(options))
  const reverseAt = reversal ? reversal.index : null
  const events: LibraryTrialFrame['events'] = []
  const choices: { index: number, time: number, chosen: string, phase: number }[] = []
  const poses: { time: number, pose: LibraryTrialFrame['pose'] }[] = []
  // The scene frame on which the director first walks toward the reversed goal.
  let delivered: number | null = null
  let cueRootX: number | null = null
  let overrun = 0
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
    poses.push({ time: frame.time, pose: frame.pose })
    for (const event of frame.events) {
      if (event.kind === 'travel-choice')
        choices.push({ index, time: event.time - WARMUP_SECONDS, chosen: event.chosen, phase: event.phase })
    }
    if (options.reverse && delivered === null && frame.directed.goalX === options.reverse.to)
      delivered = index
    if (reverseAt !== null && index >= reverseAt) {
      cueRootX ??= frame.pose.root[0]
      overrun = Math.max(overrun, Math.sign(options.distance) * (frame.pose.root[0] - cueRootX))
    }
    events.push(...frame.events.map(event => ({ ...event, time: event.time - WARMUP_SECONDS })))
    if (index % (HZ / 10) === 0)
      timeline.push({ time: Number(frame.time.toFixed(3)), travel: frame.travel.id, wave: frame.wave?.id ?? null })
    for (const run of runs) {
      const { pose, report } = run.solver.solve(frame.pose, 1 / HZ)
      run.body.step(pose, 1 / HZ)
      run.measure.observe(frame.time, 1 / HZ, frame.pose, pose.hips, report, frame.travel.id, frame.wave !== null && frame.wave.weight > 0.5)
      run.digest.update(run.body.digest())
      run.rootX = pose.hips[0] / run.body.rig.legLength
    }
    await onFrame?.(frame, runs, index)
  }
  const target = options.reverse?.to ?? options.distance
  const afterCue = reverseAt === null ? [] : choices.filter(choice => choice.index >= reverseAt)
  // The next free step after the cue: the first frame on which a foot planted at the cue leaves the ground. A brake or
  // a pivot must be chosen before then, or that step carries her on toward the discarded goal.
  const planted = reverseAt === null ? [] : (['left', 'right'] as const).filter(foot => poses[reverseAt]?.pose.contacts[foot])
  const freeStep = reverseAt === null ? -1 : poses.findIndex((entry, index) => index > reverseAt && planted.some(foot => !entry.pose.contacts[foot]))
  const brake = afterCue.find(choice => /^walk-(?:stop|turn)-/.test(choice.chosen))
  const summary = {
    reversal: reversal && reverseAt !== null
      ? {
          // Scene frame indices: the update the cue was meant for and the one the director received it on.
          frame: reverseAt,
          delivered,
          time: Number(poses[reverseAt]!.time.toFixed(4)),
          strike: reversal.strike && { ...reversal.strike, time: Number(reversal.strike.time.toFixed(4)) },
          update: options.reverse!.strike === 'none' ? null : options.reverse!.update,
          choices: afterCue.slice(0, 4).map(choice => ({ frame: choice.index, time: Number(choice.time.toFixed(4)), chosen: choice.chosen, phase: Number(choice.phase.toFixed(4)) })),
          freeStep: freeStep < 0 ? null : freeStep,
          // Anything but a stop or a pivot chosen first, none at all, or one that comes only once the free step has lifted.
          strideTowardOldGoal: !brake || brake !== afterCue[0] || (freeStep >= 0 && brake.index >= freeStep),
          overrun: Number(overrun.toFixed(4)),
        }
      : null,
    supports: heelStrikes(poses),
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
      arrivalError: Number(Math.abs(run.rootX - target).toFixed(4)),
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
  // Schedule the reversal before anything runs, so a cue outside the scene is a usage error.
  let reversal: Reversal
  try {
    reversal = reversalCue(await loadMotionLibrary(), options)
  }
  catch (error) {
    if (!(error instanceof TrialUsageError))
      throw error
    console.error(error.message)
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

  const summary = await runOnce(options, reversal, render)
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
    const again = await runOnce(options, reversal)
    const digests = again.bodies.map(body => body.digest)
    replay = {
      identical: JSON.stringify(again.selection) === JSON.stringify(summary.selection) && again.bodies.every((body, index) => body.digest === summary.bodies[index]!.digest),
      digests,
    }
  }
  const checks = [
    ...summary.bodies.flatMap(body => [
      { name: `${body.format} contact drift`, value: body.contact.maxDrift, limit: CONTACT_LIMIT },
      { name: `${body.format} contact height`, value: body.contact.maxHeight, limit: CONTACT_LIMIT },
      { name: `${body.format} reach error`, value: body.maxReachError, limit: REACH_LIMIT },
      { name: `${body.format} root speed`, value: body.root.maxSpeed, limit: MAX_ROOT_SPEED },
      { name: `${body.format} arrival error`, value: body.arrivalError, limit: ARRIVE_TOLERANCE },
    ]),
    ...(summary.reversal
      ? [
          { name: 'stride toward the discarded goal', value: summary.reversal.strideTowardOldGoal ? 1 : 0, limit: 0 },
          { name: 'reversal delivered off its update', value: summary.reversal.delivered === null ? 1 : Math.abs(summary.reversal.delivered - summary.reversal.frame), limit: 0 },
        ]
      : []),
  ].map(check => ({ ...check, value: Number(check.value.toFixed(4)), pass: check.value <= check.limit }))
  const document = {
    kind: 'motion3d-library-trial',
    version: 2,
    scene: { seed: options.seed, distance: options.distance, urgency: options.urgency, restPhase: options.restPhase, goalAt: options.goalAt, waveAt: options.waveAt, waveSide: options.waveSide, seconds: options.seconds, reverse: options.reverse, hz: HZ },
    ...summary,
    checks,
    replay,
  }
  await writeFile(join(options.out, 'summary.json'), `${JSON.stringify(document, null, 2)}\n`)
  for (const body of document.bodies)
    console.info(`${body.format}: leg ${body.legLength}, contact max drift ${body.contact.maxDrift.toFixed(4)} L (p95 ${body.contact.p95Drift.toFixed(4)}), max height ${body.contact.maxHeight.toFixed(4)} L, reach error ${body.maxReachError.toFixed(4)} L, anchor correction ${body.maxAnchorCorrection.toFixed(4)} L, root speed ${body.root.maxSpeed.toFixed(3)} L/s (largest step ${body.root.maxVelocityStep.toFixed(3)} L/s), hips drop ${body.maxHipsDrop.toFixed(4)} L, arrival error ${body.arrivalError} L, wave frames ${body.wave.frames} (travelling ${body.wave.travelling}, grounded ${body.wave.grounded})`)
  console.info(`choices: ${document.selection.map(event => 'chosen' in event ? event.chosen : event.kind).join(' ')}`)
  if (document.reversal)
    console.info(`reversal on frame ${document.reversal.frame} (${document.reversal.time} s), delivered on frame ${document.reversal.delivered}${document.reversal.strike ? `, ${document.reversal.update} the ${document.reversal.strike.foot} heel strike on frame ${document.reversal.strike.index} (${document.reversal.strike.time} s)` : ''}: ${document.reversal.choices.map(choice => `${choice.chosen}@${choice.frame}`).join(' ')}, free step lifts on frame ${document.reversal.freeStep}, overrun ${document.reversal.overrun} L`)
  const failed = checks.filter(check => !check.pass)
  console.info(failed.length ? `FAIL: ${failed.map(check => `${check.name} ${check.value} > ${check.limit}`).join(', ')}` : `checks: all ${checks.length} pass`)
  if (replay)
    console.info(`replay: ${replay.identical ? 'IDENTICAL' : 'DIFFERENT'}`)
  console.info(`wrote ${join(options.out, 'summary.json')}${options.video ? ` and ${join(options.out, 'trial.mp4')}` : ''}`)
  return (replay && !replay.identical) || failed.length ? 1 : 0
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
