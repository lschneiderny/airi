import type { Motion3dCliContext } from '../../../bin/motion3d'
import type { ReferenceManifest } from '../reference/manifest'
import type { WalkLegKey, WalkLegsBand, WalkLegsFit, WalkLegsReading, WalkLegsStyle, WalkStepKey } from '../walk-legs/fit'

import { readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'

import { errorMessageFrom } from '@moeru/std'
import { parseTrace, readTrace } from '@proj-airi/qa-tools/t2-3d/read-trace'

import { sha256 } from '../gate/load'
import { ingestClip } from '../reference/ingest'
import { readManifest } from '../reference/manifest'
import { bothLegs, fitWalkLegs, readWalkLegs, readWalkLegsFit, WALK_LEG_KEYS, WALK_LEG_MEASURES, WALK_STEP_KEYS } from '../walk-legs/fit'

export const usage = 'Usage: lab:motion3d walk-legs fit --from <reference directory> --out <new fit.json> [--manifest <clips.json>]\n       lab:motion3d walk-legs <walk run directory>...'

function option(args: string[], name: string): string | undefined {
  const at = args.indexOf(name)
  if (at < 0)
    return undefined
  const [, value] = args.splice(at, 2)
  return value
}

function styleOf(clip: string, reading: WalkLegsReading): WalkLegsStyle {
  if (!reading.legs || !reading.steps || reading.stepRate === null)
    throw new Error(`${clip} has no walking span of enough strides, or lacks a leg joint`)
  return { clip, strides: reading.strides, stepRate: reading.stepRate, left: reading.legs.left, right: reading.legs.right, steps: reading.steps }
}

/** Reads every walk clip of the manifest, fit and held-out alike, and fits the leg's plan over them. */
export async function fitWalkLegsFromCapture(directory: string, manifest: ReferenceManifest, signal: AbortSignal): Promise<Pick<WalkLegsFit, 'styles' | 'fit' | 'bands'>> {
  const styles: WalkLegsStyle[] = []
  for (const clip of manifest.clips.filter(clip => clip.class === 'walk')) {
    signal.throwIfAborted()
    const trace = await ingestClip(directory, clip)
    styles.push(styleOf(trace.rig.id, readWalkLegs(parseTrace(trace))))
  }
  if (!styles.length)
    throw new Error('the manifest lists no walk clip')
  return { styles, ...fitWalkLegs(styles) }
}

const bandText = (band: WalkLegsBand, digits: number) => `p5 ${band.p5.toFixed(digits)}, p25 ${band.p25.toFixed(digits)}, median ${band.p50.toFixed(digits)}, p75 ${band.p75.toFixed(digits)}, p95 ${band.p95.toFixed(digits)}`
const sideOf = (value: number, band: WalkLegsBand) => value < band.p5 ? 'below' : value > band.p95 ? 'above' : 'inside'

/**
 * `lab:motion3d walk-legs fit` writes the fit the gait's leg plan uses, and the bands `walk-form` judges the legs
 * against, from the capture walks. `lab:motion3d walk-legs <run>` reads a walk run the same way, turns left in, and
 * prints each leg beside them.
 */
export async function walkLegsMotion3d(args: readonly string[], context: Motion3dCliContext): Promise<number> {
  const rest = [...args]
  const from = option(rest, '--from')
  const out = option(rest, '--out')
  const manifestOption = option(rest, '--manifest')
  try {
    if (rest[0] === 'fit' && rest.length === 1 && from && out)
      return await writeFit(from, out, manifestOption, context)
    if (rest.length && rest[0] !== 'fit' && rest.every(arg => !arg.startsWith('-')) && from === undefined && out === undefined && manifestOption === undefined)
      return await readRuns(rest, context)
    console.error(usage)
    return 2
  }
  catch (error) {
    if (context.signal.aborted)
      return 130
    console.error(`lab:motion3d walk-legs: ${errorMessageFrom(error) ?? 'failed'}`)
    return 2
  }
}

async function readRuns(dirs: readonly string[], context: Motion3dCliContext): Promise<number> {
  const { fit, bands } = readWalkLegsFit()
  for (const dir of dirs) {
    context.signal.throwIfAborted()
    const reading = readWalkLegs(await readTrace(join(resolve(context.cwd, dir), 'trace.json')))
    console.info(`RUN ${dir} strides=${reading.strides} steps/s=${reading.stepRate?.toFixed(2) ?? 'n/a'}`)
    const { legs, steps } = reading
    if (!legs || !steps)
      continue
    for (const key of WALK_LEG_KEYS) {
      const { label, unit, digits } = WALK_LEG_MEASURES[key]
      const both = bothLegs(legs, key)
      console.info(`LEG ${label} ${unit}: left ${legs.left[key].toFixed(digits)}, right ${legs.right[key].toFixed(digits)}, both ${both.toFixed(digits)} (${sideOf(both, bands[key])}); capture ${bandText(bands[key], digits)}`)
    }
    for (const key of WALK_STEP_KEYS) {
      const { label, unit, digits } = WALK_LEG_MEASURES[key]
      console.info(`STEP ${label} ${unit}: ${steps[key].toFixed(digits)} (${sideOf(steps[key], bands[key])}); capture ${bandText(bands[key], digits)}`)
    }
    console.info(`FIT leg's reach at the strike ${bothLegs(legs, 'reachAtStrike').toFixed(4)}, fit ${fit.reach.value.toFixed(3)} (${fit.reach.p5.toFixed(3)} to ${fit.reach.p95.toFixed(3)})`)
    console.info(`FIT foot is most toe-down at ${bothLegs(legs, 'hangAt').toFixed(3)} of the stride, fit ${fit.hangAt.value.toFixed(3)} (${fit.hangAt.p5.toFixed(3)} to ${fit.hangAt.p95.toFixed(3)})`)
  }
  return 0
}

/** The readings a style's line prints. */
const STYLE_COLUMNS: readonly WalkLegKey[] = ['kneeAtStrike', 'reachAtStrike', 'kneeLoading', 'kneeAtOtherStrike', 'kneeSwing', 'footHang', 'hangAt', 'levelAt', 'ankleAtStrike', 'toeClearance']
const STEP_COLUMNS: readonly WalkStepKey[] = ['stepLength', 'stepWidthInHips', 'doubleSupport']

async function writeFit(from: string, out: string, manifestOption: string | undefined, context: Motion3dCliContext): Promise<number> {
  const manifestPath = resolve(context.cwd, manifestOption ?? join(context.repoRoot, 'packages/lab-tools/fixtures/motion3d/realism-clips.json'))
  const manifest = await readManifest(manifestPath)
  const fitted = await fitWalkLegsFromCapture(resolve(context.cwd, from), manifest, context.signal)
  const walkDatasets = new Set(manifest.clips.filter(clip => clip.class === 'walk').map(clip => clip.dataset))
  const file: WalkLegsFit = {
    kind: 'walk-legs-fit',
    version: 1,
    source: { manifestSha256: sha256(await readFile(manifestPath, 'utf8')), datasets: manifest.datasets.filter(dataset => walkDatasets.has(dataset.id)) },
    ...fitted,
  }
  const bytes = `${JSON.stringify(file, null, 2)}\n`
  await writeFile(resolve(context.cwd, out), bytes, { flag: 'wx' })
  for (const style of file.styles)
    console.info(`STYLE ${style.clip} strides=${style.strides} steps/s=${style.stepRate.toFixed(2)} ${STYLE_COLUMNS.map(key => `${key}=${bothLegs(style, key).toFixed(WALK_LEG_MEASURES[key].digits)}`).join(' ')} ${STEP_COLUMNS.map(key => `${key}=${style.steps[key].toFixed(3)}`).join(' ')}`)
  const { fit } = file
  console.info(`FIT leg's reach at the strike ${fit.reach.value.toFixed(3)} of the leg (p5 ${fit.reach.p5.toFixed(3)}, p95 ${fit.reach.p95.toFixed(3)})`)
  console.info(`FIT foot is most toe-down at ${fit.hangAt.value.toFixed(3)} of the stride (p5 ${fit.hangAt.p5.toFixed(3)}, p95 ${fit.hangAt.p95.toFixed(3)})`)
  for (const key of [...WALK_LEG_KEYS, ...WALK_STEP_KEYS])
    console.info(`BAND ${WALK_LEG_MEASURES[key].label} ${WALK_LEG_MEASURES[key].unit}: ${bandText(file.bands[key], WALK_LEG_MEASURES[key].digits)}`)
  console.info(`FIT ${out} sha256=${sha256(bytes)}`)
  return 0
}
