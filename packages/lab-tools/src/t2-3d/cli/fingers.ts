import type { Motion3dCliContext } from '../../../bin/motion3d'
import type { FeatureId, HandFeatures } from '../fingers/features'
import type { FingerModel, FingerTake } from '../fingers/fit'

import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { readdir, readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'

import { errorMessageFrom } from '@moeru/std'
import { parseTrace, readTrace } from '@proj-airi/qa-tools/t2-3d/read-trace'

import { FEATURE_IDS, fingerFeatures } from '../fingers/features'
import { FINGER_MODEL_VERSION, fitFingers } from '../fingers/fit'
import { fingersFromTrace, HAND_JOINTS, HAND_SIDES } from '../fingers/read'
import { parseBvh } from '../reference/bvh'
import { convertBvh } from '../reference/ingest'

export const usage = [
  'Usage: lab:motion3d fingers [--model <finger model.json>] [--style <style>] <run directory>...',
  '       lab:motion3d fingers fit --from <motion reference directory> --out <finger model.json>',
].join('\n')

/** The ZeroEGGS takes on the Geno skeleton, inside the reference directory; mirrored takes repeat their sources. */
const TAKES = 'geno-retarget/zeroeggs-retarget/bvh'
/** The style a run is read against when `--style` is not given, by scenario class: an idle hand against the Still takes. */
const STYLE_OF_CLASS: Record<string, string> = { idle: 'Still', talk: 'Neutral' }
const DEFAULT_MODEL = 'packages/lab-tools/fixtures/motion3d/fingers-v1.json'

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
  if (!from || !out || args.length) {
    console.error(usage)
    return 2
  }
  const directory = resolve(context.cwd, from, TAKES)
  const files = (await readdir(directory)).filter(f => f.endsWith('.bvh') && !f.includes('mirror')).sort()
  const takes: FingerTake[] = []
  for (const file of files) {
    if (context.signal.aborted)
      return 130
    const style = /^\d+_([A-Z]+)_/i.exec(file)?.[1]
    if (!style)
      throw new Error(`${file}: no style in the file name`)
    const bytes = await readFile(join(directory, file))
    const sha256 = createHash('sha256').update(bytes).digest('hex')
    const trace = convertBvh(parseBvh(bytes.toString('utf8')), { id: `zeroeggs:${file.replace(/\.bvh$/, '')}`, profile: 'geno', class: 'talk', assetSha256: sha256, fingers: true })
    takes.push({ id: file, style, sha256, track: fingersFromTrace(parseTrace(trace)) })
    console.info(`TAKE ${style} ${file} frames=${trace.frames}`)
  }
  const { stdout } = await promisify(execFile)('git', ['rev-parse', 'HEAD'], { cwd: context.repoRoot, signal: context.signal })
  const model = fitFingers(takes, stdout.trim())
  const bytes = `${JSON.stringify(model, null, 2)}\n`
  await writeFile(resolve(context.cwd, out), bytes)
  for (const [style, t] of Object.entries(model.timing))
    console.info(`STYLE ${style.padEnd(12)} moves/min=${t.movesPerMinute} hold=exp(${t.holdLogMean}±${t.holdLogSd}) s move=${t.moveSeconds} s size=${t.moveSize}°`)
  console.info(`REST ${model.rest.shapes.map((s, i) => `[${s.map(x => Math.round(x)).join(' ')}] ${model.rest.weights[i]}`).join('  ')}`)
  console.info(`SYNERGIES explained=${model.synergies.explained.join(',')} sd=${model.synergies.sd.join(',')}`)
  console.info(`MODEL ${out} sha256=${createHash('sha256').update(bytes).digest('hex')}`)
  return 0
}

export async function readFingerModel(path: string): Promise<FingerModel> {
  const model = JSON.parse(await readFile(path, 'utf8')) as FingerModel
  if (model.kind !== 'finger-model' || model.version !== FINGER_MODEL_VERSION || model.joints.join() !== HAND_JOINTS.join())
    throw new Error(`${path} is not a version ${FINGER_MODEL_VERSION} finger model with these joints; fit it again`)
  return model
}

const fmt = (x: number) => Number.isFinite(x) ? (Math.abs(x) >= 10 ? x.toFixed(1) : x.toFixed(2)) : '-'

export function formatFingers(title: string, hands: Record<string, HandFeatures>, style: string, bands: Readonly<Record<FeatureId, readonly [number, number, number]>>): string {
  const lines = [`fingers version ${FINGER_MODEL_VERSION}: ${title}, against ZeroEGGS ${style} (report only, never a verdict)`, LIMITS, '', `feature                    left     right   ${style} takes P10 / P50 / P90`]
  for (const id of FEATURE_IDS) {
    const [low, mid, high] = bands[id]
    const mark = (x: number) => !Number.isFinite(x) ? ' ' : x < low ? '<' : x > high ? '>' : ' '
    lines.push(`  ${id.padEnd(22)} ${fmt(hands.left[id]).padStart(7)}${mark(hands.left[id])} ${fmt(hands.right[id]).padStart(7)}${mark(hands.right[id])}   ${fmt(low)} / ${fmt(mid)} / ${fmt(high)}`)
  }
  lines.push('', `posture (degrees, ${HAND_JOINTS.join(' ')}):`)
  for (const side of HAND_SIDES)
    lines.push(`  ${side.padEnd(5)} ${hands[side].posture.map(x => fmt(x).padStart(6)).join(' ')}`)
  lines.push('', '< below the P10 of the takes\' hands, > above their P90.')
  return `${lines.join('\n')}\n`
}

async function read(args: string[], context: Motion3dCliContext): Promise<number> {
  const modelPath = resolve(context.cwd, option(args, '--model') ?? join(context.repoRoot, DEFAULT_MODEL))
  const forced = option(args, '--style')
  if (!args.length || args.some(a => a.startsWith('--'))) {
    console.error(usage)
    return 2
  }
  const model = await readFingerModel(modelPath)
  for (const arg of args) {
    const dir = resolve(context.cwd, arg)
    if (!existsSync(join(dir, 'trace.json'))) {
      console.error(`lab:motion3d fingers: ${dir} has no trace.json`)
      return 2
    }
    const input = await readTrace(join(dir, 'trace.json'))
    const style = forced ?? STYLE_OF_CLASS[input.trace.source.scenario.class]
    const reference = style === undefined ? undefined : model.styles[style]
    if (!style || !reference) {
      console.error(`lab:motion3d fingers: ${dir} needs --style (${Object.keys(model.styles).join('|')}); its scenario class ${input.trace.source.scenario.class} has no default`)
      return 2
    }
    const hands = fingerFeatures(fingersFromTrace(input))
    const text = formatFingers(`${input.trace.source.scenario.id} seed ${input.trace.source.scenario.seed} on ${input.trace.rig.id}`, hands, style, reference.bands)
    await writeFile(join(dir, 'fingers.json'), `${JSON.stringify({ model: modelPath, style, hands }, null, 2)}\n`)
    await writeFile(join(dir, 'fingers.txt'), text)
    console.info(`${dir}\n${text}`)
  }
  return 0
}

/** `lab:motion3d fingers`: how a run's fingers move, beside the ZeroEGGS takes of a style. */
export async function fingersMotion3d(args: readonly string[], context: Motion3dCliContext): Promise<number> {
  const rest = [...args]
  try {
    return rest[0] === 'fit' ? await fit(rest.slice(1), context) : await read(rest, context)
  }
  catch (error) {
    if (context.signal.aborted)
      return 130
    console.error(`lab:motion3d fingers: ${errorMessageFrom(error) ?? 'failed'}`)
    return 2
  }
}
