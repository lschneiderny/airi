import type { MotionTraceV1 } from '@proj-airi/motion-driver-humanoid/motion-trace'
import type { Profile } from 'wlipsync'

import type { ReferenceClip, ReferenceManifest } from '../reference/manifest'

import { createHash } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { basename, join } from 'node:path'

import { wlipsyncProfile } from '@proj-airi/model-driver-lipsync/shared/wlipsync'
import { HZ } from '@proj-airi/qa-tools/t2-3d/metrics/math'

import { readWav } from '../gesture-model/voice'
import { parseBvh } from '../reference/bvh'
import { convertBvh } from '../reference/ingest'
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

/** The app's mouth level of a recorded voice, at `VOICE_LOUD_LEVEL`, one value for each of `frames` lab frames. */
export async function voiceLevel(recording: string, frames?: number): Promise<Float64Array> {
  const { samples, sampleRate } = readWav(await readFile(recording))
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

/** The app's mouth level of a take's recorded voice. */
export function takeVoiceLevel(directory: string, clip: ReferenceClip, frames?: number): Promise<Float64Array> {
  return voiceLevel(join(directory, VOICE_DIRECTORY, `${takeName(clip)}.wav`), frames)
}

/**
 * The set with many speakers: BEAT's English speech takes, each a speaker standing and talking for about a minute, on
 * BEAT's own skeleton at 120 Hz with the voice at 16 kHz. `takes` are the speech takes read of every speaker: eight
 * neutral ones and the first of each of the seven emotions, the takes that all thirty speakers recorded (one speaker
 * lacks take 12). A speaker is known by number only.
 */
export const SPEAKERS = {
  dataset: { id: 'beat', licence: 'Apache-2.0 (Liu et al., BEAT)', url: 'https://github.com/PantoMatrix/BEAT' },
  /** Inside the reference directory: one folder for each speaker's number. */
  directory: 'beat/beat_english_v0.2.1',
  count: 30,
  takes: [9, 10, 11, 12, 13, 14, 15, 16, 65, 73, 81, 87, 95, 103, 111],
} as const

export interface SpeakerTake {
  readonly speaker: number
  readonly take: number
  /** The motion file and the recorded voice, inside the reference directory. */
  readonly motion: string
  readonly voice: string
}

/** A speaker take's name in a fixture: the speaker's and the take's numbers, never the file's name, which holds a first name. */
export const speakerTakeName = (take: Pick<SpeakerTake, 'speaker' | 'take'>) => `speaker-${String(take.speaker).padStart(2, '0')}-take-${String(take.take).padStart(3, '0')}`

/** The takes of `SPEAKERS` that the reference directory holds for one speaker, in `SPEAKERS.takes` order. */
export async function speakerTakes(directory: string, speaker: number): Promise<SpeakerTake[]> {
  const folder = join(SPEAKERS.directory, String(speaker))
  const files = await readdir(join(directory, folder))
  return SPEAKERS.takes.flatMap((take) => {
    // `<speaker>_<first name>_<recording type, 0 for English speech>_<take>_<take>`.
    const motion = files.find(file => new RegExp(`^${speaker}_[^_]+_0_${take}_${take}\\.bvh$`).test(file))
    return motion ? [{ speaker, take, motion: join(folder, motion), voice: join(folder, motion.replace(/\.bvh$/, '.wav')) }] : []
  })
}

/**
 * A BEAT motion file with the rows it holds. Some of the set's files hold fewer rows than their header counts (the
 * published files, by their checksums), and the BVH reader refuses a file that ends before its count. A last row that
 * is not whole is left out.
 */
function wholeRows(text: string): string {
  const head = text.slice(0, text.indexOf('\n', text.indexOf('Frame Time:')) + 1)
  const rows = text.slice(head.length).split(/\r?\n/).filter(row => row.trim() !== '')
  const width = (row: string) => row.trim().split(/\s+/).length
  if (width(rows[rows.length - 1]) !== width(rows[0]))
    rows.pop()
  return `${head.replace(/Frames:\s*\d+/, `Frames: ${rows.length}`)}${rows.join('\n')}\n`
}

/** A speaker take as a trace, read through the same joints as a Geno retarget (`beat` skeleton profile). */
export async function ingestSpeakerTake(directory: string, take: SpeakerTake): Promise<MotionTraceV1> {
  const bytes = await readFile(join(directory, take.motion))
  return convertBvh(parseBvh(wholeRows(bytes.toString('utf8'))), { id: `${SPEAKERS.dataset.id}:${speakerTakeName(take)}`, profile: 'beat', class: 'talk', assetSha256: createHash('sha256').update(bytes).digest('hex') })
}
