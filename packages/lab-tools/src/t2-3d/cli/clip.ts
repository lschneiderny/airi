import type { DecodedMotionTrace } from '@proj-airi/qa-tools/t2-3d/read-trace'

import type { Motion3dCliContext } from '../../../bin/motion3d'
import type { CloseUp } from '../frames/close-up'
import type { FramesSummary } from '../frames/frames'
import type { LocalPose } from '../frames/pose'
import type { FrameView } from '../frames/render'

import process from 'node:process'

import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, statSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'

import { errorMessageFrom } from '@moeru/std'
import { MOTION_TRACE_CHANNELS } from '@proj-airi/motion-driver-humanoid/motion-trace'
import { HZ, median } from '@proj-airi/qa-tools/t2-3d/metrics/math'
import { MotionTraceRefusal, readTrace } from '@proj-airi/qa-tools/t2-3d/read-trace'
import { loadHeadlessMMD } from '@proj-airi/qa-tools/t2-3d/runner/loader'
import { Motion3dUsageError, recordedKnobs, runRecipeLabels } from '@proj-airi/qa-tools/t2-3d/runner/recipe'

import * as v from 'valibot'

import { activeEvents, averageProgress, chooseClipCodec, CLIP_LIMITS, clipCodecs, clipTimes, composeClipFrame, findOnPath, heldLines, isExecutableFile, wrapHeader } from '../frames/clip'
import { CLOSE_UP_SIZE, closeUpBone, closeUpCamera, closeUpFraming, FACING_WINDOW_SECONDS, facingSeries, focusPoint, parseCloseUp } from '../frames/close-up'
import { eventLabel, frameAt, framesSummarySchema, selectWindows } from '../frames/frames'
import { frameRigFromMMD } from '../frames/model'
import { FramePoseRefusal, neededBones, poseFrame, skin, unposedBones } from '../frames/pose'
import { dot, framingFor, rasterize, VIEW_CAMERAS } from '../frames/render'
import { prepareTrace } from '../metrics'
import { gaitSteps, jointPositions } from '../metrics/gait'
import { DEFAULT_AFTER_SECONDS, DEFAULT_BEFORE_SECONDS, rerunRun } from './frames'

export const usage = 'Usage: lab:motion3d clip <run directory> --model <pmx> [--window <from>:<to> | --around <marker label prefix or event kind> [--before <s>] [--after <s>] [--match <n>]] [--compare <run directory> [--labels <left>,<right>]] [--views front,side] [--camera hips|progress|still] [--focus <traced bone> [--span <model units>]] [--hz <n>] [--pose rerun|trace] --out <file.mp4|.webm|.webp|.gif>'
const PANEL = { width: 270, height: 400 }
const CHANNELS: readonly string[] = MOTION_TRACE_CHANNELS

class ClipRefusal extends Error {
  override readonly name = 'ClipRefusal'
}

export interface ClipArguments {
  readonly run: string
  readonly compare: string | null
  /** What `--labels` names the two sides of a `--compare` clip; null without it. */
  readonly labels: readonly [string, string] | null
  readonly model: string
  readonly out: string
  readonly selection: { kind: 'whole' } | { kind: 'window', from: number, to: number } | { kind: 'around', marker: string, before: number, after: number, match: number }
  readonly views: readonly FrameView[]
  /**
   * What each panel is centred on: the hips at every frame, the body's average progress, where a walk's hips show their
   * own travel, or the hips' average place over the clip, where a stand's hips show theirs.
   */
  readonly camera: 'hips' | 'progress' | 'still'
  readonly hz: number
  readonly pose: 'rerun' | 'trace'
  readonly closeUp: CloseUp | null
}

export function parseClipArguments(args: readonly string[], cwd: string): ClipArguments {
  const values = new Map<string, string>()
  let run: string | null = null
  for (let i = 0; i < args.length; i++) {
    if (args[i].startsWith('--')) {
      if (!args[i + 1] || args[i + 1].startsWith('--'))
        throw new ClipRefusal(`${args[i]} needs a value`)
      values.set(args[i].slice(2), args[++i])
    }
    else if (run === null) {
      run = resolve(cwd, args[i])
    }
    else {
      throw new ClipRefusal(`unexpected argument ${args[i]}`)
    }
  }
  const unknown = [...values.keys()].filter(key => !['model', 'window', 'around', 'before', 'after', 'match', 'compare', 'labels', 'views', 'camera', 'focus', 'span', 'hz', 'pose', 'out'].includes(key))
  if (!run || !values.get('model') || !values.get('out') || unknown.length)
    throw new ClipRefusal(unknown.length ? `unknown option --${unknown[0]}` : 'a run directory, --model and --out are required')
  const number = (key: string, fallback: number) => {
    const value = values.has(key) ? Number(values.get(key)) : fallback
    if (!Number.isFinite(value))
      throw new ClipRefusal(`--${key} must be a number`)
    return value
  }
  if (values.has('window') && values.has('around'))
    throw new ClipRefusal('give at most one of --window and --around')
  if (!values.has('around') && ['before', 'after', 'match'].some(key => values.has(key)))
    throw new ClipRefusal('--before, --after and --match go with --around')
  let selection: ClipArguments['selection'] = { kind: 'whole' }
  if (values.has('window')) {
    const [from, to] = (values.get('window') ?? '').split(':').map(Number)
    if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from)
      throw new ClipRefusal('--window takes <from>:<to> seconds')
    selection = { kind: 'window', from, to }
  }
  else if (values.has('around')) {
    const match = number('match', 1)
    if (!Number.isInteger(match) || match < 1)
      throw new ClipRefusal('--match takes a positive integer')
    selection = { kind: 'around', marker: values.get('around') ?? '', before: number('before', DEFAULT_BEFORE_SECONDS), after: number('after', DEFAULT_AFTER_SECONDS), match }
  }
  let labels: ClipArguments['labels'] = null
  if (values.has('labels')) {
    const [left, right, ...more] = (values.get('labels') ?? '').split(',').map(label => label.trim())
    if (!values.has('compare'))
      throw new ClipRefusal('--labels goes with --compare')
    if (!left || !right || more.length)
      throw new ClipRefusal('--labels takes <left>,<right>: one name for each side')
    labels = [left, right]
  }
  const hz = number('hz', 30)
  if (hz <= 0 || hz > 60)
    throw new ClipRefusal('--hz must be above 0 and at most 60')
  const named = (values.get('views') ?? 'front,side').split(',')
  const views = named.filter((view): view is FrameView => view === 'front' || view === 'side')
  if (!views.length || views.length !== named.length)
    throw new ClipRefusal('--views takes front, side or both')
  const pose = values.get('pose') ?? 'rerun'
  if (pose !== 'rerun' && pose !== 'trace')
    throw new ClipRefusal('--pose takes rerun or trace')
  const out = resolve(cwd, values.get('out') ?? '')
  if (!clipCodecs(out).length)
    throw new ClipRefusal('--out must end in .mp4, .webm, .webp or .gif')
  const closeUp = parseCloseUp(values.get('focus'), values.get('span'))
  if (typeof closeUp === 'string')
    throw new ClipRefusal(closeUp)
  const camera = values.get('camera') ?? 'hips'
  if (camera !== 'hips' && camera !== 'progress' && camera !== 'still')
    throw new ClipRefusal('--camera takes hips, progress or still')
  if (camera !== 'hips' && closeUp)
    throw new ClipRefusal(`--camera ${camera} goes with a whole-body clip, not with --focus`)
  return { run, compare: values.has('compare') ? resolve(cwd, values.get('compare') ?? '') : null, labels, model: resolve(cwd, values.get('model') ?? ''), out, selection, views, camera, hz, pose, closeUp }
}

/**
 * The name burned into each side's header. Two sides without `--labels` get names that say nothing about them: a clip
 * also sets a generated walk beside a reference, and "before" and "after" there read as a verdict on the wrong side.
 */
export function sideLabels(sides: number, labels: ClipArguments['labels']): readonly string[] {
  return sides > 1 ? labels ?? ['RUN A', 'RUN B'] : ['RUN']
}

/**
 * The seconds of one stride of the run's walk: the median time between one foot's heel strikes inside a walking span, as
 * the gate reads them, so a pause between two walks is not a stride. One second for a run without two such strikes.
 */
function strideSeconds(input: DecodedMotionTrace): number {
  const p = prepareTrace(input)
  const { feet, walkingSpans } = gaitSteps(p, jointPositions(p))
  const strides = walkingSpans.flatMap(span => [feet.left, feet.right].flatMap((foot) => {
    const heel = (foot?.heel ?? []).filter(frame => frame >= span.start && frame < span.end)
    return heel.slice(1).map((frame, k) => (frame - heel[k]) / HZ)
  }))
  return strides.length ? median(strides) : 1
}

interface ClipRun {
  readonly dir: string
  readonly input: DecodedMotionTrace
  readonly summary: FramesSummary | null
}

async function readRun(dir: string): Promise<ClipRun> {
  const input = await readTrace(join(dir, 'trace.json'))
  const path = join(dir, 'summary.json')
  const parsed = existsSync(path) ? v.safeParse(framesSummarySchema, JSON.parse(await readFile(path, 'utf8'))) : null
  if (parsed && !parsed.success)
    throw new ClipRefusal(`${path} is not a motion3d run summary: ${v.summarize(parsed.issues)}`)
  return { dir, input, summary: parsed?.output ?? null }
}

interface PoseSource {
  readonly pose: (frame: number) => ((bone: number) => LocalPose | null) | 'trace' | undefined
  readonly unposed: readonly string[]
  readonly rerun: Awaited<ReturnType<typeof rerunRun>>['report'] | null
}

/**
 * `lab:motion3d clip`: the frames renderer's posed mesh at playback rate, encoded to one video or animated image by a
 * system ffmpeg, with a second run side by side. Exit 0 when the clip is written, 1 when ffmpeg fails, 2 on a usage
 * error or refusal (no ffmpeg or encoder, wrong model, scenario mismatch, a re-run that does not reproduce), 130 on
 * interrupt.
 */
export async function clipMotion3d(args: readonly string[], context: Motion3dCliContext): Promise<number> {
  try {
    const options = parseClipArguments(args, context.cwd)
    const ffmpeg = findOnPath('ffmpeg', process.env.PATH, isExecutableFile)
    if (!ffmpeg)
      throw new ClipRefusal('clip encodes through a system ffmpeg and none is on PATH; install ffmpeg, or use lab:motion3d frames for stills')
    const codec = chooseClipCodec(options.out, execFileSync(ffmpeg, ['-hide_banner', '-encoders'], { encoding: 'utf8' }))
    if (!codec)
      throw new ClipRefusal(`${ffmpeg} has none of ${clipCodecs(options.out).map(c => c.encoder).join(', ')} for ${options.out}; try another of .mp4, .webm, .webp, .gif`)
    const runs = await Promise.all([options.run, ...(options.compare ? [options.compare] : [])].map(readRun))
    const scenarios = runs.map(run => run.input.trace.source.scenario.id)
    if (new Set(scenarios).size > 1)
      throw new ClipRefusal(`--compare needs runs of one scenario; got ${scenarios.join(' and ')}`)
    const loaded = await loadHeadlessMMD(options.model)
    try {
      for (const run of runs) {
        if (loaded.assetSha256 !== run.input.trace.rig.assetSha256)
          throw new ClipRefusal(`the model hashes to ${loaded.assetSha256}, the rig of ${run.dir} to ${run.input.trace.rig.assetSha256 ?? 'nothing'}`)
      }
      const rig = frameRigFromMMD(loaded.mmd)
      const first = runs[0].input
      let from = first.channels[Math.round(first.trace.scoredFrom * first.trace.hz) * CHANNELS.length]
      let to = first.channels[(first.trace.frames - 1) * CHANNELS.length]
      if (options.selection.kind === 'window') {
        from = options.selection.from
        to = options.selection.to
      }
      else if (options.selection.kind === 'around') {
        const windows = selectWindows(first, { kind: 'around', marker: options.selection.marker, before: options.selection.before, after: options.selection.after, hz: options.hz })
        const window = windows[options.selection.match - 1]
        if (!window)
          throw new ClipRefusal(`${options.run} has ${windows.length} event(s) matching ${options.selection.marker}; --match ${options.selection.match} names none`)
        from = window.from
        to = window.to
        console.info(`clip: --around ${options.selection.marker} match ${options.selection.match} of ${windows.length} at ${window.name}`)
      }
      const times = clipTimes(from, to, options.hz)
      const sources: PoseSource[] = []
      for (const run of runs) {
        const traced = new Set(run.input.trace.rig.bones)
        const needed = neededBones(rig, traced)
        if (options.pose === 'trace') {
          const unposed = unposedBones(rig, traced).map(index => rig.bones[index].name)
          console.info(`clip ${run.dir}: posed from the trace only; ${needed.length - unposed.length} append bone(s) follow their append parent; ${unposed.length} skinned bone(s) keep their bind pose relative to their parent: ${unposed.join(', ') || 'none'}`)
          sources.push({ pose: () => 'trace', unposed, rerun: null })
        }
        else if (needed.length) {
          if (!run.summary)
            throw new ClipRefusal(`${run.dir} needs its summary.json for a re-run (scenario, seed, seconds, warm-up)`)
          const frames = new Set(times.map(t => frameAt(run.input, t)))
          console.info(`clip ${run.dir}: ${needed.length} skinned bone(s) come from a re-run through the product body; it must reproduce the stored trace`)
          const rerun = await rerunRun(context, options.model, run.summary, frames, run.input, rig)
          sources.push({ pose: frame => rerun.local(frame), unposed: [], rerun: rerun.report })
        }
        else {
          sources.push({ pose: () => undefined, unposed: [], rerun: null })
        }
      }
      const closeUp = options.closeUp
      const focusIndex = closeUp ? runs.map(run => closeUpBone(closeUp, rig, run.input)) : []
      const missing = focusIndex.find(index => typeof index === 'string')
      if (missing !== undefined)
        throw new ClipRefusal(missing)
      const facing = closeUp ? runs.map(run => facingSeries(run.input)) : []
      const panel = closeUp ? { width: CLOSE_UP_SIZE, height: CLOSE_UP_SIZE } : PANEL
      const framing = framingFor(skin(rig, { rotations: rig.bones.map(bone => bone.bindRotation), positions: rig.bones.map(bone => bone.bindPosition) }), panel.width, panel.height)
      const label = sideLabels(runs.length, options.labels)
      // Where each panel's centre stands across its view at every frame of the trace.
      const strides = options.camera === 'progress' ? runs.map(run => strideSeconds(run.input)) : []
      const centres = runs.map((run, r) => options.views.map((view) => {
        const hips = Array.from({ length: run.input.trace.frames }, (_, frame) => dot(VIEW_CAMERAS[view].across, [run.input.root[frame * 4], run.input.root[frame * 4 + 1], run.input.root[frame * 4 + 2]]))
        if (options.camera === 'progress')
          return averageProgress(hips, Math.round(strides[r] * run.input.trace.hz))
        if (options.camera === 'hips')
          return hips
        const place = times.reduce((sum, t) => sum + hips[frameAt(run.input, t)], 0) / times.length
        return hips.map(() => place)
      }))
      const footer = [
        `${options.pose === 'trace' ? 'posed from the trace only (untraced twist, physics and accessory bones at bind)' : 'posed from the trace and a reproducing re-run'}; ${options.hz} fps = real time`,
        ...options.camera === 'progress' ? [`camera follows the body's average progress, the hips averaged over one stride (${strides.map(seconds => seconds.toFixed(2)).join(' and ')} s), so the hips move in the panel`] : [],
        ...options.camera === 'still' ? ['camera stands still at the hips\' average place over the clip, so the hips move in the panel'] : [],
        ...closeUp ? [`close-up on ${closeUp.bone}, ${closeUp.span} model units across; views turn with her facing (root yaw over ${FACING_WINDOW_SECONDS} s); side seen from ${closeUp.bone.startsWith('right') ? 'her right' : 'her left'}`] : [],
        CLIP_LIMITS,
      ]
      const headerAt = (r: number, t: number) => {
        const run = runs[r]
        const frame = frameAt(run.input, t)
        const frameTime = run.input.channels[frame * CHANNELS.length]
        const source = run.input.trace.source
        return [
          `${label[r]} ${source.gitSha?.slice(0, 9) ?? '?'}${source.dirty ? '+dirty' : ''}`,
          `${source.scenario.id} seed ${source.scenario.seed ?? '-'}`,
          `t ${frameTime.toFixed(2)} s  f ${frame}${t > frameTime + 1 / options.hz ? ' (ended)' : ''}`,
          ...heldLines(run.input.trace.events, runRecipeLabels(recordedKnobs(source.detail)), frameTime),
          ...activeEvents(run.input.trace.events, frameTime, eventLabel).slice(0, 2),
        ]
      }
      // The first frame sizes the video, so the header takes the most lines any frame wraps to.
      const headerLines = Math.max(...times.flatMap(t => runs.map((_, r) => wrapHeader(headerAt(r, t), panel.width, options.views.length).length)))
      const drawFrame = (t: number) => composeClipFrame(runs.map((run, r) => {
        const frame = frameAt(run.input, t)
        const posed = poseFrame(rig, run.input, frame, sources[r].pose(frame))
        const vertices = skin(rig, posed)
        const index = focusIndex[r]
        const focus = closeUp && typeof index === 'number' ? focusPoint(rig, posed, index) : null
        return {
          header: headerAt(r, t),
          panels: options.views.map((view, k) => {
            if (closeUp && focus) {
              const camera = closeUpCamera(view, closeUp.bone, facing[r][frame])
              const placed = closeUpFraming(camera, focus, closeUp.span, panel.width)
              return { rgb: rasterize(vertices, rig.triangles, camera, placed.framing, placed.centre) }
            }
            return { rgb: rasterize(vertices, rig.triangles, VIEW_CAMERAS[view], framing, centres[r][k][frame]) }
          }),
        }
      }), panel.width, panel.height, footer, headerLines)
      const firstFrame = drawFrame(times[0])
      const encoder = spawn(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', `${firstFrame.width}x${firstFrame.height}`, '-r', String(options.hz), '-i', '-', ...codec.args, options.out], { stdio: ['pipe', 'inherit', 'inherit'] })
      const exited = once(encoder, 'close') as Promise<[number | null]>
      // The pipe breaks when ffmpeg exits early; its error is kept and reported with ffmpeg's exit code.
      const pipe: { error: unknown } = { error: null }
      encoder.stdin.on('error', (error) => {
        pipe.error = error
      })
      for (let i = 0; i < times.length && pipe.error === null; i++) {
        context.signal.throwIfAborted()
        if (!encoder.stdin.write(i === 0 ? firstFrame.rgb : drawFrame(times[i]).rgb))
          await Promise.race([once(encoder.stdin, 'drain'), exited])
      }
      encoder.stdin.end()
      const [code] = await exited
      if (code !== 0 || pipe.error !== null) {
        console.error(`lab:motion3d clip: ffmpeg exited ${code}${pipe.error ? ` (${errorMessageFrom(pipe.error) ?? 'pipe closed'})` : ''}`)
        return 1
      }
      const bytes = statSync(options.out).size
      await writeFile(`${options.out}.json`, `${JSON.stringify({
        kind: 'motion3d-clip',
        version: 1,
        out: options.out,
        bytes,
        from,
        to,
        hz: options.hz,
        frames: times.length,
        views: options.views,
        size: { width: firstFrame.width, height: firstFrame.height },
        pose: options.pose,
        // Absent with the camera on the hips, so such a clip's record stays what it was.
        camera: options.camera === 'progress' ? { follows: 'progress', strideSeconds: strides } : options.camera === 'still' ? { follows: 'still' } : undefined,
        // Absent without --focus, so a whole-body clip's record stays what it was.
        closeUp: closeUp ? { bone: closeUp.bone, span: closeUp.span, size: CLOSE_UP_SIZE, facingWindowSeconds: FACING_WINDOW_SECONDS } : undefined,
        runs: runs.map((run, r) => ({ label: label[r], run: run.dir, commit: run.input.trace.source.gitSha, dirty: run.input.trace.source.dirty, scenario: run.input.trace.source.scenario, unposedBones: sources[r].unposed, rerun: sources[r].rerun })),
        limits: CLIP_LIMITS,
      }, null, 2)}\n`)
      console.info(`clip: wrote ${options.out} (${(bytes / 1024 / 1024).toFixed(2)} MiB, ${times.length} frames, ${(times.length / options.hz).toFixed(1)} s at ${options.hz} fps, ${firstFrame.width}x${firstFrame.height}) from ${from.toFixed(2)} s to ${to.toFixed(2)} s motion time, and ${options.out}.json`)
      console.info(`  limits: ${CLIP_LIMITS}`)
      return 0
    }
    finally {
      loaded.dispose()
    }
  }
  catch (error) {
    if (context.signal.aborted)
      return 130
    if (!(error instanceof ClipRefusal) && !(error instanceof FramePoseRefusal) && !(error instanceof MotionTraceRefusal) && !(error instanceof Motion3dUsageError))
      throw error
    console.error(`lab:motion3d clip: ${errorMessageFrom(error) ?? 'refused'}${error instanceof ClipRefusal ? `\n${usage}` : ''}`)
    return 2
  }
}
