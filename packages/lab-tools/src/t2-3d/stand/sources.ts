import type { ReferenceManifest } from '../reference/manifest'
import type { JitterJoint, StandReading } from './read'
import type { StandTake } from './take'

import { readdir, readFile } from 'node:fs/promises'
import { basename, join } from 'node:path'

import { parseTrace } from '@proj-airi/qa-tools/t2-3d/read-trace'

import { parseBvh } from '../reference/bvh'
import { convertBvh } from '../reference/ingest'
import { ingestSpeakerTake, SPEAKERS, speakerTakeName, speakerTakes } from '../talk/capture'
import { frameStepSpeeds, JITTER_JOINTS, readStand } from './read'
import { STAYSTILL_JOINTS, takeFromBvh, takeFromTrace } from './take'

/**
 * The capture a stand is compared with, by what each is: `people` are fifty people who wait, markerless capture;
 * `relaxed` is one actor who stands relaxed and talks, optical capture; `atEase` is the same actor standing silent with
 * her arms hanging; `speakers` are thirty people who stand and talk, optical capture; `quiet` are the stands before the walks of an inertial-suit capture, a few seconds to half a minute
 * each. `trust` says what each may be read for.
 */
export const STAND_SOURCES = {
  people: {
    dataset: 'StayStill, the idle takes on the capture\'s own skeleton',
    licence: 'MIT',
    url: 'https://zenodo.org/records/18741736',
    trust: 'The pelvis sideways over the feet: its offset, the time parked, the stays, how often and how fast the weight shifts, and the stance width. Not the hip line, the knees or the feet, which the capture gets wrong. Its trunk, head and arms are not checked against another capture.',
  },
  relaxed: {
    dataset: 'ZeroEGGS, the Relaxed takes (Geno retarget)',
    licence: 'CC BY-NC-ND 4.0 (Ghorbani et al., ZeroEGGS); Geno retarget by Daniel Holden, non-commercial research use',
    url: 'https://github.com/orangeduck/zeroeggs-retarget',
    trust: 'One actor in five takes: the weight, the hip line, the trunk and the knees. She talks, so her head and hands are no measure of a silent stand.',
  },
  atEase: {
    dataset: 'ZeroEGGS, the Still take (Geno retarget)',
    licence: 'CC BY-NC-ND 4.0 (Ghorbani et al., ZeroEGGS); Geno retarget by Daniel Holden, non-commercial research use',
    url: 'https://github.com/orangeduck/zeroeggs-retarget',
    trust: 'One take: how still a silent stand is. She does not shift her weight in it, so it says nothing of the weight.',
  },
  speakers: {
    dataset: 'BEAT, the English speech takes of thirty speakers (Liu et al.), on BEAT\'s own skeleton',
    licence: 'Apache-2.0',
    url: 'https://github.com/PantoMatrix/BEAT',
    trust: 'Thirty speakers who stand and talk to a camera, optical capture, read only where both feet stay planted for 12 s or more: the weight between utterances (which foot she favours, the stays and the returns within a leg) and the pelvis\'s drift. They talk and gesture, so their trunk, head and hands are no measure of a silent stand.',
  },
  quiet: {
    dataset: '100STYLE, the idle takes of the everyday styles (Geno retarget)',
    licence: 'CC BY 4.0 (Mason et al., 100STYLE); Geno retarget by Daniel Holden, non-commercial research use',
    url: 'https://github.com/orangeduck/100style-retarget',
    trust: 'Posture and the motion faster than 1 Hz. The stands are too short for the slower bands and for how the weight shifts.',
  },
} as const
export type StandSource = keyof typeof STAND_SOURCES
export const STAND_SOURCE_IDS = Object.keys(STAND_SOURCES) as StandSource[]

/** The shortest planted stretch of a quiet stand that is read, seconds: the dataset cuts them to 7 s and more. */
const QUIET_SECONDS = 5

const GENO = 'geno-retarget/zeroeggs-retarget/bvh'
const RELAXED = ['016_Relaxed_0', '017_Relaxed_1', '018_Relaxed_2', '019_Relaxed_3', '020_Relaxed_4'] as const
const AT_EASE = '054_Still_0'
const STAYSTILL = 'staystill/freemocap/idle'
const STAYSTILL_MARKS = 'staystill/repo/scripts/removeParts.csv'

const STYLE_CUTS = '100style/100STYLE/Frame_Cuts.csv'

/** A Geno retarget take as a stand; `range` cuts it to source frames first, START inclusive and STOP exclusive. */
async function genoTake(directory: string, file: string, range?: { start: number, stop: number }): Promise<StandTake> {
  const id = basename(file, '.bvh')
  const whole = parseBvh(await readFile(join(directory, file), 'utf8'))
  // The ingest converts a Geno clip whole, so a part of a take is cut from the clip before it.
  const clip = range ? { ...whole, rotations: whole.rotations.slice(range.start, range.stop), rootPositions: whole.rootPositions.slice(range.start, range.stop) } : whole
  return takeFromTrace(parseTrace(convertBvh(clip, { id, profile: 'geno', class: 'idle', assetSha256: '0'.repeat(64) })), id)
}

/** The fastest frame step of each joint over the takes: the relaxed ceiling of the StayStill note when they are the relaxed takes. */
export function speedCeiling(takes: readonly StandTake[]): Record<JitterJoint, number> {
  const ceiling = Object.fromEntries(JITTER_JOINTS.map(joint => [joint, 0])) as Record<JitterJoint, number>
  for (const take of takes) {
    for (let f = 1; f < take.frames; f++) {
      const speeds = frameStepSpeeds(take, f)
      for (const joint of JITTER_JOINTS)
        ceiling[joint] = Math.max(ceiling[joint], speeds[joint])
    }
  }
  return ceiling
}

/** The authors' ranges of bad capture, by take: `Idle_01,2843,2854` marks frames 2843 to 2854 of `idle_01.bvh`. */
function parseMarks(text: string): Map<string, [number, number][]> {
  const marks = new Map<string, [number, number][]>()
  for (const line of text.split(/\r?\n/).slice(1)) {
    const [name, from, to] = line.split(',')
    if (!name || !Number.isFinite(Number(from)) || !Number.isFinite(Number(to)))
      continue
    const id = name.trim().toLowerCase()
    marks.set(id, [...marks.get(id) ?? [], [Number(from), Number(to)]])
  }
  return marks
}

export interface StandSourceReadings {
  readonly readings: Readonly<Record<StandSource, readonly StandReading[]>>
  /** The speed ceiling the StayStill takes were cut at, leg lengths a second. */
  readonly ceiling: Readonly<Record<JitterJoint, number>>
}

/**
 * Reads every standing take of the capture under the reference directory. The actor's takes and the quiet stands are
 * read through the three-joint Geno retarget, as the bands' capture is. The people are read on the capture's own
 * skeleton, cut by the filter of the StayStill stand measurements note: at the authors' ranges of bad capture, and at
 * every frame step faster than the actor's fastest one while she stands and talks.
 */
export async function readStandSources(directory: string, manifest: ReferenceManifest, signal: AbortSignal): Promise<StandSourceReadings> {
  const relaxed: StandTake[] = []
  for (const take of RELAXED) {
    signal.throwIfAborted()
    relaxed.push(await genoTake(directory, join(GENO, `${take}_x_1_0.bvh`)))
  }
  const atEase = await genoTake(directory, join(GENO, `${AT_EASE}_x_1_0.bvh`))
  const ceiling = speedCeiling([...relaxed, atEase])
  // The retarget's file of a 100STYLE take is the whole recording: the actor walks to the mark, holds a T-pose, stands,
  // holds a T-pose again and walks off. The dataset's own frame cuts give the standing part.
  const cuts = (await readFile(join(directory, STYLE_CUTS), 'utf8')).trim().split(/\r?\n/).map(row => row.split(','))
  const quiet: StandReading[] = []
  for (const clip of manifest.clips.filter(clip => clip.class === 'idle' && clip.dataset === '100style-geno')) {
    signal.throwIfAborted()
    const style = basename(clip.file, '_ID.bvh')
    const row = cuts.find(row => row[0] === style)
    const start = Number(row?.[cuts[0].indexOf('ID_START')])
    const stop = Number(row?.[cuts[0].indexOf('ID_STOP')])
    if (!Number.isInteger(start) || !Number.isInteger(stop))
      throw new Error(`Frame_Cuts.csv has no ID range for ${style}`)
    quiet.push(readStand(await genoTake(directory, clip.file, { start, stop }), { least: QUIET_SECONDS }))
  }
  const marks = parseMarks(await readFile(join(directory, STAYSTILL_MARKS), 'utf8'))
  const people: StandReading[] = []
  for (const file of (await readdir(join(directory, STAYSTILL))).filter(file => file.endsWith('.bvh')).sort()) {
    signal.throwIfAborted()
    const id = basename(file, '.bvh')
    const take = takeFromBvh(parseBvh(await readFile(join(directory, STAYSTILL, file), 'utf8')), STAYSTILL_JOINTS, id)
    const ranges = marks.get(id) ?? []
    people.push(readStand(take, { ceiling, marked: frame => ranges.some(([from, to]) => frame >= from && frame <= to) }))
  }
  const speakers: StandReading[] = []
  for (let speaker = 1; speaker <= SPEAKERS.count; speaker++) {
    for (const take of await speakerTakes(directory, speaker)) {
      signal.throwIfAborted()
      speakers.push(readStand(takeFromTrace(parseTrace(await ingestSpeakerTake(directory, take)), speakerTakeName(take))))
    }
  }
  if (!quiet.length || !people.length || !speakers.length)
    throw new Error('the reference directory holds no quiet stand, no StayStill idle take or no BEAT speech take')
  return { readings: { people, relaxed: relaxed.map(take => readStand(take)), atEase: [readStand(atEase)], speakers, quiet }, ceiling }
}
