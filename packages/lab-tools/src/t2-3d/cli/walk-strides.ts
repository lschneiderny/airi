import type { Motion3dCliContext } from '../../../bin/motion3d'
import type { ReferenceManifest } from '../reference/manifest'
import type { WalkStridesBand, WalkStridesFit, WalkStridesReading, WalkStridesStyle } from '../walk-strides/fit'

import { readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'

import { errorMessageFrom } from '@moeru/std'
import { parseTrace, readTrace } from '@proj-airi/qa-tools/t2-3d/read-trace'

import { sha256 } from '../gate/load'
import { ingestClip } from '../reference/ingest'
import { readManifest } from '../reference/manifest'
import { addTravelPace, carryRead, fitWalkStrides, readWalkStrides, readWalkStridesFit, travelNetChange, WALK_PACE_KEYS, WALK_PACE_MEASURES, WALK_STRIDE_LABELS, WALK_STRIDE_PARTS, WALK_STRIDE_SWINGS, WALK_STRIDE_TOGETHER_KEYS, WALK_STRIDE_TOGETHER_LABELS, WALK_TRAVEL_PACE } from '../walk-strides/fit'

export const usage = 'Usage: lab:motion3d walk-strides fit --from <reference directory> --out <new fit.json> [--manifest <clips.json>]\n       lab:motion3d walk-strides <walk run directory>...'

function option(args: string[], name: string): string | undefined {
  const at = args.indexOf(name)
  if (at < 0)
    return undefined
  const [, value] = args.splice(at, 2)
  return value
}

/** Reads every walk clip of the manifest, fit and held-out alike, and fits the strides' variation over them. */
export async function fitWalkStridesFromCapture(directory: string, manifest: ReferenceManifest, signal: AbortSignal): Promise<Pick<WalkStridesFit, 'styles' | 'fit' | 'bands'>> {
  const styles: WalkStridesStyle[] = []
  for (const clip of manifest.clips.filter(clip => clip.class === 'walk')) {
    signal.throwIfAborted()
    const trace = await ingestClip(directory, clip)
    const reading = readWalkStrides(parseTrace(trace))
    if (!reading)
      throw new Error(`${trace.rig.id} has no pair of steady strides, or lacks a joint the reading needs`)
    styles.push({ clip: trace.rig.id, ...reading })
  }
  if (!styles.length)
    throw new Error('the manifest lists no walk clip')
  return { styles, ...fitWalkStrides(styles) }
}

const bandText = (band: WalkStridesBand, digits = 3) => `p5 ${band.p5.toFixed(digits)}, p25 ${band.p25.toFixed(digits)}, median ${band.p50.toFixed(digits)}, p75 ${band.p75.toFixed(digits)}, p95 ${band.p95.toFixed(digits)}`
const sideOf = (value: number, band: WalkStridesBand) => value < band.p5 ? 'below' : value > band.p95 ? 'above' : 'inside'
const signed = (value: number) => `${value < 0 ? '' : '+'}${value.toFixed(2)}`
const carryText = (carry: number | null) => carry === null ? 'not read, no steady run of three strides that differ' : signed(carry)

/**
 * `lab:motion3d walk-strides fit` writes what the gait varies its strides by, and the bands `walk-form` judges a
 * walk's sameness and pace against, from the capture walks. `lab:motion3d walk-strides <run>` reads a walk run the
 * same way and prints it beside them; given several runs, it also reads each part's carry from them together.
 */
export async function walkStridesMotion3d(args: readonly string[], context: Motion3dCliContext): Promise<number> {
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
    console.error(`lab:motion3d walk-strides: ${errorMessageFrom(error) ?? 'failed'}`)
    return 2
  }
}

function printReading(reading: WalkStridesReading, { fit, bands }: Pick<WalkStridesFit, 'fit' | 'bands'>) {
  for (const key of WALK_PACE_KEYS)
    console.info(`PACE ${WALK_PACE_MEASURES[key].label} ${WALK_PACE_MEASURES[key].unit}: ${reading.pace[key].toFixed(3)} (${sideOf(reading.pace[key], bands.pace[key])}); capture ${bandText(bands.pace[key])}`)
  const carry = (spread: WalkStridesReading['size'][keyof WalkStridesReading['size']]) => carryText(carryRead([{ triples: reading.triples, spread }]))
  for (const part of WALK_STRIDE_PARTS) {
    const size = reading.size[part]
    console.info(`SIZE ${WALK_STRIDE_LABELS[part]}: change ${size.change.toFixed(3)} (${sideOf(size.change, bands.size[part])}), carry ${carry(size)}; capture ${bandText(bands.size[part])}, carry ${signed(fit.size[part].carry.value)} (${signed(fit.size[part].carry.p5)} to ${signed(fit.size[part].carry.p95)})`)
  }
  for (const part of WALK_STRIDE_SWINGS) {
    const timing = reading.timing[part]
    console.info(`TIMING ${WALK_STRIDE_LABELS[part]} strides: change ${timing.change.toFixed(3)} (${sideOf(timing.change, bands.timing[part])}), carry ${carry(timing)}; capture ${bandText(bands.timing[part])}, carry ${signed(fit.timing[part].carry.value)} (${signed(fit.timing[part].carry.p5)} to ${signed(fit.timing[part].carry.p95)})`)
  }
  const net = travelNetChange(reading.travelPace, fit.travelNet.coefficients)
  console.info(`NET pelvis travel's size change net of its pace, by capture's coefficients: ${net.toFixed(3)} of ${reading.size.travel.change.toFixed(3)} over ${reading.travelPace.n} pairs; capture ${fit.travelNet.change.value.toFixed(3)} (${fit.travelNet.change.p5.toFixed(3)} to ${fit.travelNet.change.p95.toFixed(3)})`)
  for (const name of WALK_STRIDE_TOGETHER_KEYS) {
    const { size, timing } = reading.together[name]
    const band = bands.together[name]
    console.info(`TOGETHER ${WALK_STRIDE_TOGETHER_LABELS[name]}: size ${signed(size)} (${sideOf(size, band.size)}), timing ${signed(timing)} (${sideOf(timing, band.timing)}); capture size ${signed(band.size.p5)} to ${signed(band.size.p95)}, median ${signed(band.size.p50)}, timing ${signed(band.timing.p5)} to ${signed(band.timing.p95)}, median ${signed(band.timing.p50)}`)
  }
}

/**
 * Each part's `carry` read from several runs together, as the fit reads it from the capture walks together (`carryOf`):
 * one run's few steady runs of three strides read a carry too loosely to tell a slow drift from strides that each
 * differ a little.
 */
function printPooled(readings: readonly WalkStridesReading[], { fit }: Pick<WalkStridesFit, 'fit'>) {
  const triples = readings.reduce((sum, reading) => sum + reading.triples, 0)
  const line = (label: string, spread: (reading: WalkStridesReading) => WalkStridesReading['size'][keyof WalkStridesReading['size']], carry: WalkStridesFit['fit']['size'][keyof WalkStridesFit['fit']['size']]['carry']) => {
    const value = carryRead(readings.map(reading => ({ triples: reading.triples, spread: spread(reading) })))
    const read = value === null ? carryText(value) : `${signed(value)} (${value < carry.p5 ? 'below' : value > carry.p95 ? 'above' : 'inside'})`
    console.info(`POOLED ${label}: carry ${read}; capture ${signed(carry.value)} (${signed(carry.p5)} to ${signed(carry.p95)})`)
  }
  console.info(`POOLED ${readings.length} runs, ${triples} steady runs of three`)
  for (const part of WALK_STRIDE_PARTS)
    line(`SIZE ${WALK_STRIDE_LABELS[part]}`, reading => reading.size[part], fit.size[part].carry)
  for (const part of WALK_STRIDE_SWINGS)
    line(`TIMING ${WALK_STRIDE_LABELS[part]}`, reading => reading.timing[part], fit.timing[part].carry)
  const sums = addTravelPace(readings.map(reading => reading.travelPace))
  console.info(`POOLED pelvis travel's size change net of its pace, by capture's coefficients: ${travelNetChange(sums, fit.travelNet.coefficients).toFixed(3)} over ${sums.n} pairs; capture ${fit.travelNet.change.value.toFixed(3)} (${fit.travelNet.change.p5.toFixed(3)} to ${fit.travelNet.change.p95.toFixed(3)})`)
}

async function readRuns(dirs: readonly string[], context: Motion3dCliContext): Promise<number> {
  const committed = readWalkStridesFit()
  const readings: WalkStridesReading[] = []
  for (const dir of dirs) {
    context.signal.throwIfAborted()
    const reading = readWalkStrides(await readTrace(join(resolve(context.cwd, dir), 'trace.json')))
    console.info(`RUN ${dir} strides=${reading?.strides ?? 0} steady pairs=${reading?.pairs ?? 0} steady runs of three=${reading?.triples ?? 0}`)
    if (reading) {
      printReading(reading, committed)
      readings.push(reading)
    }
  }
  if (readings.length > 1)
    printPooled(readings, committed)
  return 0
}

async function writeFit(from: string, out: string, manifestOption: string | undefined, context: Motion3dCliContext): Promise<number> {
  const manifestPath = resolve(context.cwd, manifestOption ?? join(context.repoRoot, 'packages/lab-tools/fixtures/motion3d/realism-clips.json'))
  const manifest = await readManifest(manifestPath)
  const fitted = await fitWalkStridesFromCapture(resolve(context.cwd, from), manifest, context.signal)
  const walkDatasets = new Set(manifest.clips.filter(clip => clip.class === 'walk').map(clip => clip.dataset))
  const file: WalkStridesFit = {
    kind: 'walk-strides-fit',
    version: 2,
    source: { manifestSha256: sha256(await readFile(manifestPath, 'utf8')), datasets: manifest.datasets.filter(dataset => walkDatasets.has(dataset.id)) },
    ...fitted,
  }
  const bytes = `${JSON.stringify(file, null, 2)}\n`
  await writeFile(resolve(context.cwd, out), bytes, { flag: 'wx' })
  for (const style of file.styles) {
    console.info(`STYLE ${style.clip} strides=${style.strides} pairs=${style.pairs} triples=${style.triples} ${WALK_PACE_KEYS.map(key => `${key}=${style.pace[key].toFixed(3)}`).join(' ')}`)
    console.info(`  size ${WALK_STRIDE_PARTS.map(part => `${part}=${style.size[part].change.toFixed(3)}`).join(' ')}`)
    console.info(`  timing ${WALK_STRIDE_SWINGS.map(part => `${part}=${style.timing[part].change.toFixed(3)}`).join(' ')}`)
  }
  const { fit, bands } = file
  for (const key of WALK_PACE_KEYS)
    console.info(`BAND ${WALK_PACE_MEASURES[key].label} ${WALK_PACE_MEASURES[key].unit}: ${bandText(bands.pace[key])}`)
  for (const part of WALK_STRIDE_PARTS)
    console.info(`FIT size of ${WALK_STRIDE_LABELS[part]}: change ${fit.size[part].change.value.toFixed(3)} (p5 ${fit.size[part].change.p5.toFixed(3)}, p95 ${fit.size[part].change.p95.toFixed(3)}), carry ${signed(fit.size[part].carry.value)} (${signed(fit.size[part].carry.p5)} to ${signed(fit.size[part].carry.p95)})`)
  for (const part of WALK_STRIDE_SWINGS)
    console.info(`FIT timing of ${WALK_STRIDE_LABELS[part]}, strides: change ${fit.timing[part].change.value.toFixed(3)} (p5 ${fit.timing[part].change.p5.toFixed(3)}, p95 ${fit.timing[part].change.p95.toFixed(3)}), carry ${signed(fit.timing[part].carry.value)} (${signed(fit.timing[part].carry.p5)} to ${signed(fit.timing[part].carry.p95)})`)
  const net = fit.travelNet
  console.info(`FIT pelvis travel's size change net of its pace: ${net.change.value.toFixed(3)} (p5 ${net.change.p5.toFixed(3)}, p95 ${net.change.p95.toFixed(3)}); the pace explains ${net.explained.toFixed(3)} of its mean square; coefficients ${WALK_TRAVEL_PACE.map((name, i) => `${name} ${net.coefficients[i].toFixed(3)}`).join(', ')}`)
  for (const name of WALK_STRIDE_TOGETHER_KEYS)
    console.info(`BAND ${WALK_STRIDE_TOGETHER_LABELS[name]} together: size ${signed(bands.together[name].size.p5)} to ${signed(bands.together[name].size.p95)}, median ${signed(bands.together[name].size.p50)}; timing ${signed(bands.together[name].timing.p5)} to ${signed(bands.together[name].timing.p95)}, median ${signed(bands.together[name].timing.p50)}`)
  console.info(`FIT ${out} sha256=${sha256(bytes)}`)
  return 0
}
