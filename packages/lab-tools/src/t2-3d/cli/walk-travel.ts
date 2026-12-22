import type { Motion3dCliContext } from '../../../bin/motion3d'
import type { ReferenceManifest } from '../reference/manifest'
import type { WalkTravelFit, WalkTravelStyle } from '../walk-travel/fit'

import { readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'

import { errorMessageFrom } from '@moeru/std'
import { parseTrace, readTrace } from '@proj-airi/qa-tools/t2-3d/read-trace'

import { sha256 } from '../gate/load'
import { ingestClip } from '../reference/ingest'
import { readManifest } from '../reference/manifest'
import { fitWalkTravel, readWalkTravel, readWalkTravelFit, speedShare, WALK_TRAVEL_JUDGED, WALK_TRAVEL_LABELS, WALK_TRAVEL_PARTS } from '../walk-travel/fit'

export const usage = 'Usage: lab:motion3d walk-travel fit --from <reference directory> --out <new fit.json> [--manifest <clips.json>]\n       lab:motion3d walk-travel <walk run directory>...'

function option(args: string[], name: string): string | undefined {
  const at = args.indexOf(name)
  if (at < 0)
    return undefined
  const [, value] = args.splice(at, 2)
  return value
}

/** Reads every walk clip of the manifest, fit and held-out alike, and fits the pelvis's travel over them. */
export async function fitWalkTravelFromCapture(directory: string, manifest: ReferenceManifest, signal: AbortSignal): Promise<Pick<WalkTravelFit, 'styles' | 'fit' | 'bands'>> {
  const styles: WalkTravelStyle[] = []
  for (const clip of manifest.clips.filter(clip => clip.class === 'walk')) {
    signal.throwIfAborted()
    const trace = await ingestClip(directory, clip)
    const reading = readWalkTravel(parseTrace(trace))
    if (!reading.parts || reading.stepRate === null || reading.stepLength === null)
      throw new Error(`${trace.rig.id} has no walking span of enough strides`)
    styles.push({ clip: trace.rig.id, strides: reading.strides, stepRate: reading.stepRate, stepLength: reading.stepLength, parts: reading.parts })
  }
  if (!styles.length)
    throw new Error('the manifest lists no walk clip')
  return { styles, ...fitWalkTravel(styles) }
}

const lagText = (lag: number) => `${lag < 0 ? '-' : '+'}${Math.abs(lag).toFixed(3)}`

/**
 * `lab:motion3d walk-travel fit` writes the fit the gait's pelvis travels by with each step, and the bands `walk-form`
 * judges the trunk's top and the head against, from the capture walks. `lab:motion3d walk-travel <run>` reads a walk
 * run the same way, turns left in, and prints each part beside them.
 */
export async function walkTravelMotion3d(args: readonly string[], context: Motion3dCliContext): Promise<number> {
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
    console.error(`lab:motion3d walk-travel: ${errorMessageFrom(error) ?? 'failed'}`)
    return 2
  }
}

async function readRuns(dirs: readonly string[], context: Motion3dCliContext): Promise<number> {
  const { fit, bands } = readWalkTravelFit()
  for (const dir of dirs) {
    context.signal.throwIfAborted()
    const reading = readWalkTravel(await readTrace(join(resolve(context.cwd, dir), 'trace.json')))
    console.info(`RUN ${dir} strides=${reading.strides} steps/s=${reading.stepRate?.toFixed(2) ?? 'n/a'} step=${reading.stepLength?.toFixed(3) ?? 'n/a'} L`)
    for (const part of WALK_TRAVEL_PARTS) {
      const read = reading.parts?.[part]
      const band = part === 'trunkTop' || part === 'head' ? ` capture=${bands[part].p5.toFixed(4)} to ${bands[part].p95.toFixed(4)} L` : ''
      console.info(`PART ${WALK_TRAVEL_LABELS[part]} read=${read ? `${read.legLengths.toFixed(4)} L at ${lagText(read.lag)}` : 'n/a'}${band}`)
    }
    const base = reading.parts?.trunkBase
    console.info(`SHARE trunk base read=${base && reading.stepLength ? `${speedShare(base.legLengths, reading.stepLength).toFixed(3)} at ${lagText(base.lag)}` : 'n/a'} fit=${fit.share.value.toFixed(3)} (${fit.share.p5.toFixed(3)} to ${fit.share.p95.toFixed(3)}) at ${lagText(fit.lag.value)} (${lagText(fit.lag.p5)} to ${lagText(fit.lag.p95)})`)
  }
  return 0
}

async function writeFit(from: string, out: string, manifestOption: string | undefined, context: Motion3dCliContext): Promise<number> {
  const manifestPath = resolve(context.cwd, manifestOption ?? join(context.repoRoot, 'packages/lab-tools/fixtures/motion3d/realism-clips.json'))
  const manifest = await readManifest(manifestPath)
  const fitted = await fitWalkTravelFromCapture(resolve(context.cwd, from), manifest, context.signal)
  const walkDatasets = new Set(manifest.clips.filter(clip => clip.class === 'walk').map(clip => clip.dataset))
  const file: WalkTravelFit = {
    kind: 'walk-travel-fit',
    version: 1,
    source: { manifestSha256: sha256(await readFile(manifestPath, 'utf8')), datasets: manifest.datasets.filter(dataset => walkDatasets.has(dataset.id)) },
    ...fitted,
  }
  const bytes = `${JSON.stringify(file, null, 2)}\n`
  await writeFile(resolve(context.cwd, out), bytes, { flag: 'wx' })
  for (const style of file.styles)
    console.info(`STYLE ${style.clip} strides=${style.strides} steps/s=${style.stepRate.toFixed(2)} step=${style.stepLength.toFixed(3)} ${WALK_TRAVEL_PARTS.map(part => `${part}=${style.parts[part].legLengths.toFixed(4)}@${lagText(style.parts[part].lag)}`).join(' ')}`)
  console.info(`FIT share ${file.fit.share.value.toFixed(3)} of the walking speed (p5 ${file.fit.share.p5.toFixed(3)}, p95 ${file.fit.share.p95.toFixed(3)}) at ${lagText(file.fit.lag.value)} step (p5 ${lagText(file.fit.lag.p5)}, p95 ${lagText(file.fit.lag.p95)}, agreement ${file.fit.lag.agreement.toFixed(3)})`)
  for (const part of WALK_TRAVEL_JUDGED)
    console.info(`BAND ${WALK_TRAVEL_LABELS[part]} ${file.bands[part].p5.toFixed(4)} to ${file.bands[part].p95.toFixed(4)} L`)
  console.info(`FIT ${out} sha256=${sha256(bytes)}`)
  return 0
}
