import type { Motion3dCliContext } from '../../../bin/motion3d'
import type { ReferenceManifest } from '../reference/manifest'
import type { WalkHeadBands, WalkHeadStyle } from '../reports/walk-head'

import { execFile } from 'node:child_process'
import { readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'

import { errorMessageFrom } from '@moeru/std'
import { parseTrace } from '@proj-airi/qa-tools/t2-3d/read-trace'

import { sha256 } from '../gate/load'
import { prepareTrace } from '../metrics'
import { ingestClip } from '../reference/ingest'
import { readManifest } from '../reference/manifest'
import { WALK_HEAD_KEYS, WALK_HEAD_MEASURES, walkHeadBands, walkHeadOfCapture } from '../reports/walk-head'

export const usage = 'Usage: lab:motion3d walk-head fit --from <reference directory> --out <new bands.json> [--manifest <clips.json>]'

function option(args: string[], name: string): string | undefined {
  const at = args.indexOf(name)
  if (at < 0)
    return undefined
  const [, value] = args.splice(at, 2)
  return value
}

/** Reads every walk clip of the manifest, fit and held-out alike, and takes each statistic's P5 and P95 over them. */
export async function fitWalkHead(directory: string, manifest: ReferenceManifest, signal: AbortSignal): Promise<Pick<WalkHeadBands, 'styles' | 'bands'>> {
  const styles: WalkHeadStyle[] = []
  for (const clip of manifest.clips.filter(clip => clip.class === 'walk')) {
    signal.throwIfAborted()
    const trace = await ingestClip(directory, clip)
    const reading = walkHeadOfCapture(prepareTrace(parseTrace(trace)))
    const values = Object.fromEntries(WALK_HEAD_KEYS.map((key) => {
      const value = reading[key]
      if (value === null)
        throw new Error(`${trace.rig.id} has no ${WALK_HEAD_MEASURES[key].label}: no walking span of enough strides, or a bone the reading needs is missing`)
      return [key, value]
    })) as WalkHeadStyle['values']
    styles.push({ clip: trace.rig.id, strides: reading.strides, stepRate: reading.stepRate ?? 0, values })
  }
  if (!styles.length)
    throw new Error('the manifest lists no walk clip')
  return { styles, bands: walkHeadBands(styles) }
}

/** `lab:motion3d walk-head fit`: the bands `walk-form`'s head line judges against, from the capture walks. */
export async function walkHeadMotion3d(args: readonly string[], context: Motion3dCliContext): Promise<number> {
  const rest = [...args]
  const from = option(rest, '--from')
  const out = option(rest, '--out')
  const manifestPath = resolve(context.cwd, option(rest, '--manifest') ?? join(context.repoRoot, 'packages/lab-tools/fixtures/motion3d/realism-clips.json'))
  if (rest.shift() !== 'fit' || !from || !out || rest.length) {
    console.error(usage)
    return 2
  }
  try {
    const manifest = await readManifest(manifestPath)
    const fitted = await fitWalkHead(resolve(context.cwd, from), manifest, context.signal)
    const { stdout } = await promisify(execFile)('git', ['rev-parse', 'HEAD'], { cwd: context.repoRoot, signal: context.signal })
    const walkDatasets = new Set(manifest.clips.filter(clip => clip.class === 'walk').map(clip => clip.dataset))
    const bands: WalkHeadBands = {
      kind: 'walk-head-bands',
      version: 2,
      source: { gitSha: stdout.trim(), manifestSha256: sha256(await readFile(manifestPath, 'utf8')), datasets: manifest.datasets.filter(dataset => walkDatasets.has(dataset.id)) },
      ...fitted,
    }
    const bytes = `${JSON.stringify(bands, null, 2)}\n`
    await writeFile(resolve(context.cwd, out), bytes, { flag: 'wx' })
    for (const style of bands.styles)
      console.info(`STYLE ${style.clip} strides=${style.strides} steps/s=${style.stepRate.toFixed(2)} ${WALK_HEAD_KEYS.map(key => `${key}=${style.values[key].toFixed(WALK_HEAD_MEASURES[key].digits)}`).join(' ')}`)
    for (const key of WALK_HEAD_KEYS)
      console.info(`BAND ${key} p5=${bands.bands[key].p5.toFixed(WALK_HEAD_MEASURES[key].digits)} p95=${bands.bands[key].p95.toFixed(WALK_HEAD_MEASURES[key].digits)} ${WALK_HEAD_MEASURES[key].unit}`)
    console.info(`BANDS ${out} sha256=${sha256(bytes)}`)
    return 0
  }
  catch (error) {
    if (context.signal.aborted)
      return 130
    console.error(`lab:motion3d walk-head: ${errorMessageFrom(error) ?? 'failed'}`)
    return 2
  }
}
