import type { DecodedMotionTrace } from '@proj-airi/qa-tools/t2-3d/read-trace'

import type { Motion3dCliContext } from '../../../bin/motion3d'
import type { FeatureWindow } from '../realism/features'
import type { ClassModel, CutTake, RealismModel, RealismReading } from '../realism/model'

import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'

import { errorMessageFrom } from '@moeru/std'
import { parseTrace, readTrace } from '@proj-airi/qa-tools/t2-3d/read-trace'

import { sha256 } from '../gate/load'
import { poseFromTrace } from '../realism/body-pose'
import { FEATURES, featureWindows, HOP_SECONDS, WINDOW_SECONDS } from '../realism/features'
import { CUT_RULE, fitClass, readRealism, REALISM_MODEL_VERSION } from '../realism/model'
import { ingestClip } from '../reference/ingest'
import { readManifest } from '../reference/manifest'

export const usage = [
  'Usage: lab:motion3d realism [--model <realism model.json>] [--class <talk|idle|walk>] <run directory>...',
  '       lab:motion3d realism fit --from <reference directory> --out <realism model.json> [--manifest <clips.json>]',
].join('\n')

/** The manifest's dataset of Geno retargets of 100STYLE takes, which the realism fit cuts to the dataset's frame cuts. */
const STYLE_RETARGETS = '100style-geno'

/** Scenario classes a character run is read against when `--class` is not given. */
const CLASS_OF_SCENARIO: Record<string, string> = { talk: 'talk', idle: 'idle', walk: 'walk' }

const LIMITS = 'Scores prove direction, size relative to the recipe, release, and detectability above the rig\'s idle noise. They do not prove naturalness, which stays a visual review.'

function option(args: string[], name: string): string | undefined {
  const at = args.indexOf(name)
  if (at < 0)
    return undefined
  const [, value] = args.splice(at, 2)
  return value
}

async function fit(args: string[], context: Motion3dCliContext): Promise<number> {
  const from = option(args, '--from')
  const out = option(args, '--out')
  const manifestPath = resolve(context.cwd, option(args, '--manifest') ?? join(context.repoRoot, 'packages/lab-tools/fixtures/motion3d/realism-clips.json'))
  if (!from || !out || args.length) {
    console.error(usage)
    return 2
  }
  const directory = resolve(context.cwd, from)
  const manifest = await readManifest(manifestPath)
  const windows: Record<string, { fit: FeatureWindow[], heldout: FeatureWindow[][], fitClips: string[], heldoutClips: string[] }> = {}
  const cuts: CutTake[] = []
  for (const clip of manifest.clips) {
    if (context.signal.aborted)
      return 130
    const cut = clip.dataset === STYLE_RETARGETS
    const trace = await ingestClip(directory, clip, { frameCuts: cut })
    if (cut) {
      const { sourceFrames, sourceStart, sourceStop } = trace.source.detail as { sourceFrames: number, sourceStart: number, sourceStop: number }
      cuts.push({ clip: trace.rig.id, sourceFrames, start: sourceStart, stop: sourceStop, kept: (sourceStop - sourceStart) / sourceFrames })
      console.info(`CUT ${trace.rig.id} ${sourceStart}-${sourceStop} of ${sourceFrames} frames, kept ${((sourceStop - sourceStart) / sourceFrames * 100).toFixed(1)}%`)
    }
    const read = featureWindows(poseFromTrace(parseTrace(trace)))
    const entry = windows[clip.class] ??= { fit: [], heldout: [], fitClips: [], heldoutClips: [] }
    if (clip.split === 'fit') {
      entry.fit.push(...read)
      entry.fitClips.push(trace.rig.id)
    }
    else {
      entry.heldout.push(read)
      entry.heldoutClips.push(trace.rig.id)
    }
    console.info(`CLIP ${clip.class} ${clip.split} ${trace.rig.id} windows=${read.length}`)
  }
  const { stdout } = await promisify(execFile)('git', ['rev-parse', 'HEAD'], { cwd: context.repoRoot, signal: context.signal })
  const classes: Record<string, ClassModel> = {}
  for (const [name, w] of Object.entries(windows))
    classes[name] = fitClass(w.fit, w.heldout, { fit: w.fitClips, heldout: w.heldoutClips })
  const model: RealismModel = {
    kind: 'realism-model',
    version: REALISM_MODEL_VERSION,
    features: FEATURES.map(f => f.id),
    windowSeconds: WINDOW_SECONDS,
    hopSeconds: HOP_SECONDS,
    source: { gitSha: stdout.trim(), manifestSha256: sha256(await readFile(manifestPath, 'utf8')), cuts: { rule: CUT_RULE, takes: cuts } },
    classes,
  }
  const bytes = `${JSON.stringify(model, null, 2)}\n`
  await writeFile(resolve(context.cwd, out), bytes, { flag: 'wx' })
  for (const [name, c] of Object.entries(classes))
    console.info(`CLASS ${name} fit=${c.fitWindows} heldout=${c.heldoutWindows} takes=${c.heldoutClips.length} amount=${c.groups.amount.baselineFrechet.map(v => v.toFixed(1)).join(',')} manner=${c.groups.manner.baselineFrechet.map(v => v.toFixed(1)).join(',')}`)
  console.info(`MODEL ${out} sha256=${sha256(bytes)}`)
  return 0
}

export function formatRealism(title: string, reading: RealismReading): string {
  const percent = (x: number | null) => x === null ? '-' : `${Math.round(x * 100)}%`
  const fixed = (x: number | null) => x === null ? '-' : x.toFixed(2)
  const lines = [
    `realism version ${REALISM_MODEL_VERSION}: ${title}, ${reading.windows} windows of ${WINDOW_SECONDS} s (report only, never a verdict)`,
    LIMITS,
    '',
    'group   frechet  held-out human takes: median / max (n)  farther than  ratio to median  windows past the human P95',
  ]
  for (const [name, g] of Object.entries(reading.groups))
    lines.push(`${name.padEnd(7)} ${g.frechet.toFixed(2).padStart(7)}  ${`${fixed(g.baseline.p50)} / ${fixed(g.baseline.max)} (${g.baseline.takes})`.padStart(37)}  ${percent(g.beyond).padStart(12)}  ${fixed(g.ratio).padStart(15)}  ${percent(g.outlying).padStart(4)}`)
  lines.push('', 'feature                run mean          z  outside human P5-P95')
  for (const f of reading.features) {
    const unit = FEATURES.find(d => d.id === f.id)?.unit ?? ''
    lines.push(`  ${f.group === 'amount' ? 'A' : 'M'} ${f.id.padEnd(19)} ${f.value.toFixed(3).padStart(8)} ${unit.padEnd(14)} ${`${f.z >= 0 ? '+' : ''}${f.z.toFixed(1)}`.padStart(5)}  ${percent(f.outside).padStart(4)}`)
  }
  for (const [name, g] of Object.entries(reading.groups)) {
    lines.push('', `farthest ${name} windows (start s, distance, features in fitting SDs):`)
    for (const w of g.farthest)
      lines.push(`  ${w.start.toFixed(1).padStart(6)}  ${w.distance.toFixed(1).padStart(5)}  ${w.drivers.join(', ')}`)
  }
  return `${lines.join('\n')}\n`
}

/** The human class a run's scenario belongs to with its fitted model; null when no human class covers the scenario. */
export function realismClassOf(model: RealismModel, input: DecodedMotionTrace): { class: string, model: ClassModel } | null {
  const name = CLASS_OF_SCENARIO[input.trace.source.scenario.class]
  const classModel = name === undefined ? undefined : model.classes[name]
  return name && classModel ? { class: name, model: classModel } : null
}

/** Reads a fitted model file; one fitted with another feature set or version is refused, never read with this one. */
export async function readRealismModel(path: string): Promise<RealismModel> {
  const model = JSON.parse(await readFile(path, 'utf8')) as RealismModel
  if (model.kind !== 'realism-model' || model.version !== REALISM_MODEL_VERSION || model.features.join() !== FEATURES.map(f => f.id).join())
    throw new Error(`${path} is not a version ${REALISM_MODEL_VERSION} realism model with this feature set; fit it again`)
  return model
}

async function read(args: string[], context: Motion3dCliContext): Promise<number> {
  const modelPath = resolve(context.cwd, option(args, '--model') ?? join(context.repoRoot, 'packages/lab-tools/fixtures/motion3d/realism-v2.json'))
  const forced = option(args, '--class')
  if (!args.length || args.some(a => a.startsWith('--'))) {
    console.error(usage)
    return 2
  }
  const model = await readRealismModel(modelPath)
  // Every run is read against one class, so all of them are checked before anything is written.
  const runs = []
  for (const arg of args) {
    const dir = resolve(context.cwd, arg)
    if (!existsSync(join(dir, 'trace.json'))) {
      console.error(`lab:motion3d realism: ${dir} has no trace.json`)
      return 2
    }
    const input = await readTrace(join(dir, 'trace.json'))
    runs.push({ dir, input, name: forced ?? CLASS_OF_SCENARIO[input.trace.source.scenario.class] })
  }
  const names = new Set(runs.map(run => run.name))
  const [name] = names
  const classModel = name === undefined ? undefined : model.classes[name]
  if (names.size !== 1 || !name || !classModel) {
    console.error(`lab:motion3d realism: the runs need one human class (${Object.keys(model.classes).join('|')}); their scenario classes give ${[...names].map(n => n ?? 'none').join(', ')}. Pass --class or read them apart`)
    return 2
  }
  const pooled: FeatureWindow[] = []
  for (const { dir, input } of runs) {
    const windows = featureWindows(poseFromTrace(input))
    pooled.push(...windows)
    const reading = readRealism(classModel, windows)
    const text = formatRealism(`${input.trace.source.scenario.id} seed ${input.trace.source.scenario.seed} on ${input.trace.rig.id}, against human ${name}`, reading)
    await writeFile(join(dir, 'realism.json'), `${JSON.stringify({ model: modelPath, class: name, ...reading }, null, 2)}\n`)
    await writeFile(join(dir, 'realism.txt'), text)
    console.info(`${dir}\n${text}`)
  }
  if (runs.length > 1)
    console.info(formatRealism(`${runs.length} runs pooled, against human ${name}`, readRealism(classModel, pooled)))
  return 0
}

/** `lab:motion3d realism`: how far a run's motion sits from human motion of its class, in features any rig shares. */
export async function realismMotion3d(args: readonly string[], context: Motion3dCliContext): Promise<number> {
  const rest = [...args]
  try {
    return rest[0] === 'fit' ? await fit(rest.slice(1), context) : await read(rest, context)
  }
  catch (error) {
    if (context.signal.aborted)
      return 130
    console.error(`lab:motion3d realism: ${errorMessageFrom(error) ?? 'failed'}`)
    return 2
  }
}
