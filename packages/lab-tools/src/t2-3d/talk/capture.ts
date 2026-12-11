import type { Profile } from 'wlipsync'

import type { ReferenceClip, ReferenceManifest } from '../reference/manifest'

import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { basename, join } from 'node:path'

import { wlipsyncProfile } from '@proj-airi/model-driver-lipsync/shared/wlipsync'
import { HZ } from '@proj-airi/qa-tools/t2-3d/metrics/math'

import { readWav } from '../gesture-model/voice'
import { mouthLevel } from './mouth-level'

/** The dataset of the realism manifest whose talk takes come with the speaker's voice. */
export const TALK_DATASET = 'zeroeggs-geno'
/** The recordings of that dataset's takes inside the reference directory, one `<take>.wav` each. */
const VOICE_DIRECTORY = 'zeroeggs/clean'
/**
 * The loud level a recording is scaled to before the app's lip-sync reads it: the 95th percentile of the root mean
 * square of its frames, as three voices of the app's local speech engine have it (0.097 to 0.122 on the clips at
 * hand). The lip-sync opens the mouth by absolute volume, and the capture's takes were recorded at gains from a half
 * to twice this.
 */
export const VOICE_LOUD_LEVEL = 0.11

/** The talk takes with a voice: the manifest's talk clips of `TALK_DATASET`, without their mirrored copies, which share a recording. */
export function talkTakes(manifest: ReferenceManifest): ReferenceClip[] {
  return manifest.clips.filter(clip => clip.class === 'talk' && clip.dataset === TALK_DATASET && !clip.file.includes('_mirror_'))
}

/** A take's name: its file without folder and extension. */
export const takeName = (clip: ReferenceClip) => basename(clip.file, '.bvh')

/** The app's mouth level of a take's recorded voice, at `VOICE_LOUD_LEVEL`, one value for each of `frames` lab frames. */
export async function takeVoiceLevel(directory: string, clip: ReferenceClip, frames?: number): Promise<Float64Array> {
  const { samples, sampleRate } = readWav(await readFile(join(directory, VOICE_DIRECTORY, `${takeName(clip)}.wav`)))
  const perFrame = sampleRate / HZ
  const count = Math.floor(samples.length / perFrame)
  const loudness = Float64Array.from({ length: count }, (_, frame) => {
    let sum = 0
    for (let i = Math.floor(frame * perFrame); i < Math.floor((frame + 1) * perFrame); i++)
      sum += (samples[i] / 32768) ** 2
    return Math.sqrt(sum / perFrame)
  }).sort()
  const gain = VOICE_LOUD_LEVEL / Math.max(1e-6, loudness[Math.floor(0.95 * (count - 1))])
  const wasm = await readFile(createRequire(import.meta.url).resolve('wlipsync/wlipsync.wasm'))
  return mouthLevel(Float32Array.from(samples, sample => sample / 32768 * gain), sampleRate, HZ, frames ?? count, wasm, wlipsyncProfile as Profile)
}
