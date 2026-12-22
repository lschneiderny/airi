import type { Motion3dCliContext } from '../../../bin/motion3d'
import type { PoseTrack } from '../realism/body-pose'
import type { RealismModel } from '../realism/model'

import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { basename, join, resolve } from 'node:path'

import { errorMessageFrom } from '@moeru/std'
import { MOTION_TRACE_CHANNELS } from '@proj-airi/motion-driver-humanoid/motion-trace'
import { parseTrace, readTrace } from '@proj-airi/qa-tools/t2-3d/read-trace'

import { GESTURE_POSE, gesturePose, writeGesturePose } from '../gesture-model/pose'
import { GestureGenerator, parseGestureWeights } from '../gesture-model/runtime'
import { levelFromPcm, readWav, VOICE_INPUTS, voiceInputs } from '../gesture-model/voice'
import { POSE_CHANNELS, poseFromTrace } from '../realism/body-pose'
import { featureWindows } from '../realism/features'
import { readRealism } from '../realism/model'
import { ingestClip } from '../reference/ingest'
import { readManifest } from '../reference/manifest'
import { formatRealism, readRealismModel } from './realism'

export const usage = [
  'Usage: lab:motion3d gesture-model export --from <reference directory> --out <dataset directory> [--manifest <clips.json>]',
  '       lab:motion3d gesture-model generate --weights <weights.json> --run <run directory> --out <directory> [--seed <n>] [--temperature <t>] [--model <realism model.json>]',
].join('\n')

/** The speech dataset: talk clips of the realism manifest whose capture has a matching recorded voice. */
const SPEECH_DATASET = 'zeroeggs-geno'
/** Where the ZeroEGGS voice recordings sit in the reference directory, named as the Geno retargets are. */
const VOICE_DIRECTORY = 'zeroeggs/clean'

function option(args: string[], name: string): string | undefined {
  const at = args.indexOf(name)
  if (at < 0)
    return undefined
  const [, value] = args.splice(at, 2)
  return value
}

/**
 * Writes one float32 file per speech clip, frame-major: the `VOICE_INPUTS` and then the `GESTURE_POSE` values at 60 Hz,
 * and `index.json` naming the columns, clips and splits. A training script reads it; nothing here trains.
 */
async function exportDataset(args: string[], context: Motion3dCliContext): Promise<number> {
  const from = option(args, '--from')
  const out = option(args, '--out')
  const manifestPath = resolve(context.cwd, option(args, '--manifest') ?? join(context.repoRoot, 'packages/lab-tools/fixtures/motion3d/realism-clips.json'))
  if (!from || !out || args.length) {
    console.error(usage)
    return 2
  }
  const directory = resolve(context.cwd, from)
  const target = resolve(context.cwd, out)
  await mkdir(target, { recursive: true })
  const manifest = await readManifest(manifestPath)
  const clips = []
  for (const clip of manifest.clips.filter(c => c.dataset === SPEECH_DATASET)) {
    if (context.signal.aborted)
      return 130
    const track = poseFromTrace(parseTrace(await ingestClip(directory, clip)))
    const { samples, sampleRate } = readWav(await readFile(join(directory, VOICE_DIRECTORY, `${basename(clip.file, '.bvh')}.wav`)))
    const voice = voiceInputs(levelFromPcm(samples, sampleRate, track.hz, track.frames), track.hz)
    const width = VOICE_INPUTS.length + GESTURE_POSE.length
    const rows = new Float32Array(track.frames * width)
    for (let f = 0; f < track.frames; f++) {
      rows.set(voice.subarray(f * VOICE_INPUTS.length, (f + 1) * VOICE_INPUTS.length), f * width)
      rows.set(gesturePose(track, f), f * width + VOICE_INPUTS.length)
    }
    const name = `${basename(clip.file, '.bvh')}.f32`
    await writeFile(join(target, name), new Uint8Array(rows.buffer))
    clips.push({ file: name, split: clip.split, frames: track.frames })
    console.info(`CLIP ${clip.split} ${name} frames=${track.frames}`)
  }
  await writeFile(join(target, 'index.json'), `${JSON.stringify({ hz: 60, voice: VOICE_INPUTS, pose: GESTURE_POSE, clips }, null, 2)}\n`)
  console.info(`DATASET ${target} clips=${clips.length}`)
  return 0
}

/**
 * Drives a trained generator with a headless run's voice level, so the generated pose and the run's own pose answer the
 * same speech, and reads the generated pose against human talk. The run itself is read with `lab:motion3d realism`.
 */
async function generate(args: string[], context: Motion3dCliContext): Promise<number> {
  const weightsPath = option(args, '--weights')
  const runDir = option(args, '--run')
  const out = option(args, '--out')
  const seed = Number(option(args, '--seed') ?? 1)
  const temperature = Number(option(args, '--temperature') ?? 1)
  const realismPath = option(args, '--model')
  if (!weightsPath || !runDir || !out || args.length || !Number.isInteger(seed) || !(temperature >= 0)) {
    console.error(usage)
    return 2
  }
  const weights = parseGestureWeights(JSON.parse(await readFile(resolve(context.cwd, weightsPath), 'utf8')))
  const input = await readTrace(join(resolve(context.cwd, runDir), 'trace.json'))
  const { trace, channels } = input
  const stride = MOTION_TRACE_CHANNELS.length
  const levelColumn = MOTION_TRACE_CHANNELS.indexOf('voiceLevel')
  const level = Float64Array.from({ length: trace.frames }, (_, f) => channels[f * stride + levelColumn])
  const voice = voiceInputs(level, trace.hz)
  const generator = new GestureGenerator(weights, seed, temperature)
  const reference = poseFromTrace(input)
  const start = trace.frames - reference.frames
  const width = POSE_CHANNELS.length
  const values = new Float32Array(reference.frames * width)
  const held = { left: 0, right: 0 }
  for (let f = 0; f < trace.frames; f++) {
    const pose = generator.step(voice.subarray(f * VOICE_INPUTS.length, (f + 1) * VOICE_INPUTS.length))
    // Warm-up frames step the model but are not scored, as the run's own warm-up is not.
    if (f >= start)
      writeGesturePose(pose, values, (f - start) * width, held)
  }
  const track: PoseTrack = { hz: trace.hz, frames: reference.frames, values, times: reference.times }
  const target = resolve(context.cwd, out)
  await mkdir(target, { recursive: true })
  await writeFile(join(target, 'pose.json'), `${JSON.stringify({ channels: POSE_CHANNELS, hz: track.hz, times: Array.from(track.times), values: Array.from(values) })}\n`)
  const model: RealismModel = await readRealismModel(resolve(context.cwd, realismPath ?? join(context.repoRoot, 'packages/lab-tools/fixtures/motion3d/realism-v2.json')))
  const reading = readRealism(model.classes.talk, featureWindows(track))
  const text = formatRealism(`gesture model ${basename(weightsPath)} seed ${seed} temperature ${temperature}, voice of ${trace.source.scenario.id} seed ${trace.source.scenario.seed}, against human talk`, reading)
  await writeFile(join(target, 'realism.json'), `${JSON.stringify({ class: 'talk', ...reading }, null, 2)}\n`)
  await writeFile(join(target, 'realism.txt'), text)
  console.info(text)
  return 0
}

/** `lab:motion3d gesture-model`: the dataset and the comparison for a learned co-speech gesture generator. */
export async function gestureModelMotion3d(args: readonly string[], context: Motion3dCliContext): Promise<number> {
  const [command, ...rest] = args
  try {
    if (command === 'export')
      return await exportDataset(rest, context)
    if (command === 'generate')
      return await generate(rest, context)
    console.error(usage)
    return 2
  }
  catch (error) {
    if (context.signal.aborted)
      return 130
    console.error(`lab:motion3d gesture-model: ${errorMessageFrom(error) ?? 'failed'}`)
    return 2
  }
}
