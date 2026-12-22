import type { Motion3dCliContext } from '../../../bin/motion3d'
import type { ReferenceManifest } from '../reference/manifest'
import type { WalkHandsFit, WalkHandsTake } from '../walk-hands/fit'
import type { HangingHand, WalkHandsReading } from '../walk-hands/read'

import { readFile, writeFile } from 'node:fs/promises'
import { basename, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { errorMessageFrom } from '@moeru/std'
import { parseTrace, readTrace } from '@proj-airi/qa-tools/t2-3d/read-trace'

import { sha256 } from '../gate/load'
import { ingestClip } from '../reference/ingest'
import { readManifest } from '../reference/manifest'
import { bothHands, bothTurns, fitWalkHands, HAND_TURNS, readWalkHandsFit, takeOf, WALK_HAND_KEYS, WALK_HANDS_CLIPS_FILE } from '../walk-hands/fit'
import { HAND_SIDES, readHangingHands, readWalkHands, WALK_HAND_SERIES } from '../walk-hands/read'

export const usage = [
  'Usage: lab:motion3d walk-hands <walk run directory>...',
  '       lab:motion3d walk-hands fit --from <reference directory> --out <new fit.json> [--manifest <clips.json>]',
  '       lab:motion3d walk-hands hanging <run directory>...',
  '       lab:motion3d walk-hands hanging --from <reference directory> [--manifest <clips.json>]',
].join('\n')

function option(args: string[], name: string): string | undefined {
  const at = args.indexOf(name)
  if (at < 0)
    return undefined
  const [, value] = args.splice(at, 2)
  return value
}

/** Reads every walk clip of the manifest and fits the walking hand over them. */
export async function fitWalkHandsFromCapture(directory: string, manifest: ReferenceManifest, signal: AbortSignal): Promise<Pick<WalkHandsFit, 'takes' | 'fit' | 'bands'>> {
  const takes: WalkHandsTake[] = []
  for (const clip of manifest.clips.filter(clip => clip.class === 'walk')) {
    signal.throwIfAborted()
    const id = `${clip.dataset}:${basename(clip.file, '.bvh')}`
    const take = takeOf(id, clip.subject, readWalkHands(parseTrace(await ingestClip(directory, clip, { fingers: true }))))
    if (!take)
      throw new Error(`${id} has no walking span of enough strides, or lacks a hand or knuckle joint`)
    takes.push(take)
  }
  if (!takes.length)
    throw new Error('the manifest lists no walk clip')
  return { takes, ...fitWalkHands(takes) }
}

const bandText = (band: { p5: number, p25: number, p50: number, p75: number, p95: number }) => `p5 ${band.p5.toFixed(2)}, p25 ${band.p25.toFixed(2)}, median ${band.p50.toFixed(2)}, p75 ${band.p75.toFixed(2)}, p95 ${band.p95.toFixed(2)}`

function printWalk(label: string, reading: WalkHandsReading, fit: WalkHandsFit): void {
  console.info(`RUN ${label} strides=${reading.strides} steps/s=${reading.stepRate?.toFixed(2) ?? 'n/a'}`)
  if (!reading.sides)
    return
  for (const series of WALK_HAND_SERIES) {
    for (const key of WALK_HAND_KEYS) {
      const both = bothHands(reading.sides, series, key)
      const band = fit.bands[series][key]
      const where = both === null ? 'not read' : both < band.p5 ? 'below' : both > band.p95 ? 'above' : 'inside'
      console.info(`HAND ${series} ${key}: left ${reading.sides.left[series][key === 'range' ? 'front' : key].toFixed(2)}${key === 'range' ? `+${reading.sides.left[series].back.toFixed(2)}` : ''}, right ${reading.sides.right[series][key === 'range' ? 'front' : key].toFixed(2)}${key === 'range' ? `+${reading.sides.right[series].back.toFixed(2)}` : ''}, both ${both?.toFixed(2) ?? 'n/a'} (${where}); capture walks ${bandText(band)}`)
    }
  }
  console.info(`FIT palm facing backward ${bothHands(reading.sides, 'palmBack', 'mean')?.toFixed(2) ?? 'n/a'} deg, fit ${fit.fit.palmBack.value.toFixed(3)} (${fit.fit.palmBack.p5.toFixed(3)} to ${fit.fit.palmBack.p95.toFixed(3)})`)
  printTurns(reading.sides, fit)
}

/** Each turn of the hand with the stride (`HAND_TURNS`): its size and when it peaks after the hand's swing forward. */
function printTurns(sides: WalkHandsReading['sides'], fit: WalkHandsFit): void {
  for (const name of HAND_TURNS) {
    const turn = bothTurns(sides, name)
    const { size, lag } = fit.fit.turns[name]
    console.info(`TURN ${name}: size ${turn?.size.toFixed(2) ?? 'n/a'} deg, lag ${turn?.lag.toFixed(3) ?? 'n/a'} strides; capture size ${size.value.toFixed(2)} (${size.p5.toFixed(2)} to ${size.p95.toFixed(2)}), lag ${lag.value.toFixed(3)} (${lag.p5.toFixed(3)} to ${lag.p95.toFixed(3)}, concentration ${lag.concentration.toFixed(2)})`)
  }
}

function printHanging(label: string, reading: HangingHand): void {
  console.info(`HANGING ${label} frames=${reading.frames}`)
  if (!reading.sides)
    return
  for (const series of WALK_HAND_SERIES)
    console.info(`  ${series}: ${HAND_SIDES.map(side => `${side} p10 ${reading.sides![side][series].p10.toFixed(1)} p50 ${reading.sides![side][series].p50.toFixed(1)} p90 ${reading.sides![side][series].p90.toFixed(1)} speed ${reading.sides![side][series].speed.toFixed(1)}/s`).join('; ')}`)
}

async function writeFit(from: string, out: string, manifestPath: string, context: Motion3dCliContext): Promise<number> {
  const manifest = await readManifest(manifestPath)
  const fitted = await fitWalkHandsFromCapture(from, manifest, context.signal)
  const walkDatasets = new Set(manifest.clips.filter(clip => clip.class === 'walk').map(clip => clip.dataset))
  const file: WalkHandsFit = {
    kind: 'walk-hands-fit',
    version: 2,
    source: { manifestSha256: sha256(await readFile(manifestPath, 'utf8')), datasets: manifest.datasets.filter(dataset => walkDatasets.has(dataset.id)) },
    ...fitted,
  }
  const bytes = `${JSON.stringify(file, null, 2)}\n`
  await writeFile(out, bytes, { flag: 'wx' })
  for (const take of file.takes)
    console.info(`TAKE ${take.clip} subject=${take.subject} strides=${take.strides} palmBack=${((take.left.palmBack.mean + take.right.palmBack.mean) / 2).toFixed(2)} palmBackRange=${((take.left.palmBack.range + take.right.palmBack.range) / 2).toFixed(2)}`)
  console.info(`FIT palmBack ${file.fit.palmBack.value.toFixed(3)} deg (p5 ${file.fit.palmBack.p5.toFixed(3)}, p95 ${file.fit.palmBack.p95.toFixed(3)})`)
  for (const name of HAND_TURNS) {
    const { size, lag } = file.fit.turns[name]
    console.info(`FIT turn ${name}: size ${size.value.toFixed(3)} deg (p5 ${size.p5.toFixed(3)}, p95 ${size.p95.toFixed(3)}), lag ${lag.value.toFixed(3)} strides (p5 ${lag.p5.toFixed(3)}, p95 ${lag.p95.toFixed(3)}, concentration ${lag.concentration.toFixed(3)})`)
  }
  console.info(`FIT ${out} sha256=${sha256(bytes)}`)
  return 0
}

/**
 * `lab:motion3d walk-hands` reads the hands of a walk: the wrist's bend, sideways bend and twist, the palm's facing,
 * the hand's bend in the plane of the walk, and the fingers' curl and spread, each as a held value and as movement at,
 * below and above the step rate, beside the capture walks. `fit` writes the fit the walking hand is turned by; `hanging`
 * reads the hand of a trace that does not walk over the frames its arm hangs.
 */
export async function walkHandsMotion3d(args: readonly string[], context: Motion3dCliContext): Promise<number> {
  const rest = [...args]
  const from = option(rest, '--from')
  const out = option(rest, '--out')
  const manifestOption = option(rest, '--manifest')
  const manifestPath = manifestOption ? resolve(context.cwd, manifestOption) : fileURLToPath(WALK_HANDS_CLIPS_FILE)
  try {
    if (rest[0] === 'fit' && rest.length === 1 && from && out)
      return await writeFit(resolve(context.cwd, from), resolve(context.cwd, out), manifestPath, context)
    if (rest[0] === 'hanging' && rest.length === 1 && from && !out) {
      for (const clip of (await readManifest(manifestPath)).clips) {
        context.signal.throwIfAborted()
        printHanging(clip.file, readHangingHands(parseTrace(await ingestClip(resolve(context.cwd, from), clip, { fingers: true }))))
      }
      return 0
    }
    const hanging = rest[0] === 'hanging'
    const dirs = hanging ? rest.slice(1) : rest
    if (!dirs.length || dirs[0] === 'fit' || dirs.some(dir => dir.startsWith('-')) || from || out || manifestOption) {
      console.error(usage)
      return 2
    }
    const fit = readWalkHandsFit()
    for (const dir of dirs) {
      context.signal.throwIfAborted()
      const trace = await readTrace(join(resolve(context.cwd, dir), 'trace.json'))
      if (hanging)
        printHanging(dir, readHangingHands(trace))
      else
        printWalk(dir, readWalkHands(trace), fit)
    }
    return 0
  }
  catch (error) {
    if (context.signal.aborted)
      return 130
    console.error(`lab:motion3d walk-hands: ${errorMessageFrom(error) ?? 'failed'}`)
    return 2
  }
}
