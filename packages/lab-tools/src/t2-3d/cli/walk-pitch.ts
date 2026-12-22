import type { Motion3dCliContext } from '../../../bin/motion3d'
import type { ReferenceManifest } from '../reference/manifest'
import type { WalkPitchFit, WalkPitchReading, WalkPitchStyle } from '../walk-pitch/fit'

import { readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'

import { errorMessageFrom } from '@moeru/std'
import { parseTrace, readTrace } from '@proj-airi/qa-tools/t2-3d/read-trace'

import { sha256 } from '../gate/load'
import { ingestClip } from '../reference/ingest'
import { readManifest } from '../reference/manifest'
import { fitWalkPitch, readWalkPitch, readWalkPitchFit, strikeReadLead, WALK_PITCH_PARTS } from '../walk-pitch/fit'

export const usage = 'Usage: lab:motion3d walk-pitch fit --from <reference directory> --out <new fit.json> [--manifest <clips.json>]\n       lab:motion3d walk-pitch <walk run directory>...'

function option(args: string[], name: string): string | undefined {
  const at = args.indexOf(name)
  if (at < 0)
    return undefined
  const [, value] = args.splice(at, 2)
  return value
}

/** Reads every walk clip of the manifest, fit and held-out alike, and fits each part's size and lag over them. */
export async function fitWalkPitchFromCapture(directory: string, manifest: ReferenceManifest, signal: AbortSignal): Promise<Pick<WalkPitchFit, 'styles' | 'fit'>> {
  const styles: WalkPitchStyle[] = []
  for (const clip of manifest.clips.filter(clip => clip.class === 'walk')) {
    signal.throwIfAborted()
    const trace = await ingestClip(directory, clip)
    const reading = readWalkPitch(parseTrace(trace))
    if (!reading.parts || reading.stepRate === null)
      throw new Error(`${trace.rig.id} has no walking span of enough strides`)
    styles.push({ clip: trace.rig.id, strides: reading.strides, stepRate: reading.stepRate, parts: reading.parts })
  }
  if (!styles.length)
    throw new Error('the manifest lists no walk clip')
  return { styles, fit: fitWalkPitch(styles) }
}

const lagText = (lag: number) => `${lag < 0 ? '-' : '+'}${Math.abs(lag).toFixed(3)}`

/** Each part's pitch with each step beside the committed fit of the capture walks, one line a part. */
export function walkPitchLines(reading: WalkPitchReading): string[] {
  const { fit } = readWalkPitchFit()
  return WALK_PITCH_PARTS.map((part) => {
    const read = reading.parts?.[part]
    return `PART ${part} read=${read ? `${read.degrees.toFixed(3)} deg at ${lagText(read.lag)}` : 'n/a'} fit=${fit[part].degrees.value.toFixed(3)} deg (${fit[part].degrees.p5.toFixed(3)} to ${fit[part].degrees.p95.toFixed(3)}) at ${lagText(fit[part].lag.value)} (${lagText(fit[part].lag.p5)} to ${lagText(fit[part].lag.p95)})`
  })
}

/**
 * `lab:motion3d walk-pitch fit` writes the fit the gait's pitch with each step is held to, from the capture walks.
 * `lab:motion3d walk-pitch <run>` reads a walk run the same way and prints each part beside the fit, with how long
 * before the gait's own heel strike the lab read the strike.
 */
export async function walkPitchMotion3d(args: readonly string[], context: Motion3dCliContext): Promise<number> {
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
    console.error(`lab:motion3d walk-pitch: ${errorMessageFrom(error) ?? 'failed'}`)
    return 2
  }
}

async function readRuns(dirs: readonly string[], context: Motion3dCliContext): Promise<number> {
  for (const dir of dirs) {
    context.signal.throwIfAborted()
    const trace = await readTrace(join(resolve(context.cwd, dir), 'trace.json'))
    const reading = readWalkPitch(trace)
    const lead = strikeReadLead(trace)
    console.info(`RUN ${dir} strides=${reading.strides} steps/s=${reading.stepRate?.toFixed(2) ?? 'n/a'}`)
    console.info(walkPitchLines(reading).join('\n'))
    console.info(`STRIKE read ${lead ? `${lead.median.toFixed(3)} step before the gait's heel strike (p5 ${lead.p5.toFixed(3)}, p95 ${lead.p95.toFixed(3)}, ${lead.strikes} strikes)` : 'n/a: the trace has no gait events'}`)
  }
  return 0
}

async function writeFit(from: string, out: string, manifestOption: string | undefined, context: Motion3dCliContext): Promise<number> {
  const manifestPath = resolve(context.cwd, manifestOption ?? join(context.repoRoot, 'packages/lab-tools/fixtures/motion3d/realism-clips.json'))
  const manifest = await readManifest(manifestPath)
  const fitted = await fitWalkPitchFromCapture(resolve(context.cwd, from), manifest, context.signal)
  const walkDatasets = new Set(manifest.clips.filter(clip => clip.class === 'walk').map(clip => clip.dataset))
  const file: WalkPitchFit = {
    kind: 'walk-pitch-fit',
    version: 1,
    source: { manifestSha256: sha256(await readFile(manifestPath, 'utf8')), datasets: manifest.datasets.filter(dataset => walkDatasets.has(dataset.id)) },
    ...fitted,
  }
  const bytes = `${JSON.stringify(file, null, 2)}\n`
  await writeFile(resolve(context.cwd, out), bytes, { flag: 'wx' })
  for (const style of file.styles)
    console.info(`STYLE ${style.clip} strides=${style.strides} steps/s=${style.stepRate.toFixed(2)} ${WALK_PITCH_PARTS.map(part => `${part}=${style.parts[part].degrees.toFixed(3)}@${lagText(style.parts[part].lag)}`).join(' ')}`)
  for (const part of WALK_PITCH_PARTS)
    console.info(`FIT ${part} ${file.fit[part].degrees.value.toFixed(3)} deg (p5 ${file.fit[part].degrees.p5.toFixed(3)}, p95 ${file.fit[part].degrees.p95.toFixed(3)}) at ${lagText(file.fit[part].lag.value)} step (p5 ${lagText(file.fit[part].lag.p5)}, p95 ${lagText(file.fit[part].lag.p95)}, agreement ${file.fit[part].lag.agreement.toFixed(3)})`)
  console.info(`FIT ${out} sha256=${sha256(bytes)}`)
  return 0
}
