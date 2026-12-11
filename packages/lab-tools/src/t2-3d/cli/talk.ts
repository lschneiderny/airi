import type { Motion3dCliContext } from '../../../bin/motion3d'
import type { TalkVoiceFit } from '../talk/voice-fit'

import { readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'

import { errorMessageFrom } from '@moeru/std'

import { sha256 } from '../gate/load'
import { readManifest } from '../reference/manifest'
import { TALK_DATASET } from '../talk/capture'
import { VOICE_STATISTICS } from '../talk/voice'
import { fitTalkVoiceFromCapture, TALK_VOICE_SOURCE } from '../talk/voice-fit'

const USAGE = 'Usage: lab:motion3d talk voice-fit --from <reference directory> --out <new fit.json> [--manifest <clips.json>]'

function option(args: string[], name: string): string | undefined {
  const at = args.indexOf(name)
  if (at < 0)
    return undefined
  const [, value] = args.splice(at, 2)
  return value
}

/**
 * `lab:motion3d talk voice-fit` writes what the `talk` scenario synthesizes its voice from, and the bands a scenario's
 * voice is held against, from the recorded voices of the capture's talk takes as the app's lip-sync reads them.
 */
export async function talkMotion3d(args: readonly string[], context: Motion3dCliContext): Promise<number> {
  const rest = [...args]
  const from = option(rest, '--from')
  const out = option(rest, '--out')
  const manifestOption = option(rest, '--manifest')
  try {
    if (rest[0] === 'voice-fit' && rest.length === 1 && from && out)
      return await writeVoiceFit(from, out, manifestOption, context)
    console.error(USAGE)
    return 2
  }
  catch (error) {
    if (context.signal.aborted)
      return 130
    console.error(`lab:motion3d talk: ${errorMessageFrom(error) ?? 'failed'}`)
    return 2
  }
}

async function readSource(manifestOption: string | undefined, context: Motion3dCliContext) {
  const manifestPath = resolve(context.cwd, manifestOption ?? join(context.repoRoot, 'packages/lab-tools/fixtures/motion3d/realism-clips.json'))
  const manifest = await readManifest(manifestPath)
  return { manifest, manifestSha256: sha256(await readFile(manifestPath, 'utf8')), datasets: manifest.datasets.filter(dataset => dataset.id === TALK_DATASET) }
}

async function writeVoiceFit(from: string, out: string, manifestOption: string | undefined, context: Motion3dCliContext): Promise<number> {
  const { manifest, manifestSha256, datasets } = await readSource(manifestOption, context)
  const fitted = await fitTalkVoiceFromCapture(resolve(context.cwd, from), manifest, context.signal)
  const file: TalkVoiceFit = { kind: 'talk-voice-fit', version: 1, source: { manifestSha256, datasets, ...TALK_VOICE_SOURCE }, ...fitted }
  const bytes = `${JSON.stringify(file, null, 2)}\n`
  await writeFile(resolve(context.cwd, out), bytes, { flag: 'wx' })
  console.info(`TAKES ${file.takes.length} seconds=${file.takes.reduce((sum, take) => sum + take.seconds, 0).toFixed(0)}`)
  for (const [name, value] of Object.entries(file.fit))
    console.info(`FIT ${name} ${Array.isArray(value) ? value.join(' ') : value}`)
  for (const statistic of VOICE_STATISTICS)
    console.info(`BAND ${statistic} ${file.bands[statistic].p5.toFixed(3)} to ${file.bands[statistic].p95.toFixed(3)}`)
  console.info(`FIT ${out} sha256=${sha256(bytes)}`)
  return 0
}
