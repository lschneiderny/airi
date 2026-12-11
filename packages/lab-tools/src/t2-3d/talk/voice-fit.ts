import type { ReferenceManifest } from '../reference/manifest'
import type { VoiceReading } from './voice'

import { readFileSync } from 'node:fs'

import * as v from 'valibot'

import { percentile } from '../gate/bands'
import { takeName, takeVoiceLevel, talkTakes, VOICE_LOUD_LEVEL } from './capture'
import { rankCorrelation, readVoice, VOICE_SHAPES, VOICE_STATISTICS } from './voice'

/** The shares of a distribution a fitted row holds a value for. */
export const VOICE_FIT_SHARES = [0.05, 0.25, 0.5, 0.75, 0.95] as const

const finite = v.pipe(v.number(), v.finite())
const row = v.tuple([finite, finite, finite, finite, finite])
const each = <const K extends string, S extends v.GenericSchema>(keys: readonly K[], schema: S) => v.strictObject(Object.fromEntries(keys.map(key => [key, schema])) as Record<K, S>)
const talkVoiceFitSchema = v.strictObject({
  kind: v.literal('talk-voice-fit'),
  version: v.literal(1),
  source: v.strictObject({
    manifestSha256: v.string(),
    datasets: v.array(v.strictObject({ id: v.string(), licence: v.string(), url: v.string() })),
    /** The loud level each recording was scaled to before the app's lip-sync read it (`VOICE_LOUD_LEVEL`). */
    loudLevel: finite,
  }),
  /** One take each: derived statistics only, never its level. `medians` holds the median of each shape. */
  takes: v.array(v.strictObject({ clip: v.string(), seconds: finite, statistics: each(VOICE_STATISTICS, finite), medians: each(VOICE_SHAPES, finite) })),
  /**
   * What the `talk` scenario synthesizes its voice from, over every take's values together: the percentiles of
   * `VOICE_FIT_SHARES` of five shapes, the median `dipWidth`, and `dipWithGap`, the rank correlation of a dip's share
   * with the gap between its peaks.
   */
  fit: v.strictObject({ voicedSeconds: row, silentSeconds: row, peakGapSeconds: row, peakLevel: row, dipShare: row, dipWidth: finite, dipWithGap: finite }),
  /** The takes' 5th and 95th percentiles of each statistic: what a scenario's voice is held against. */
  bands: each(VOICE_STATISTICS, v.strictObject({ p5: finite, p95: finite })),
})
export type TalkVoiceFit = v.InferOutput<typeof talkVoiceFitSchema>
export type TalkVoiceTake = TalkVoiceFit['takes'][number]

/** Fitted values are stored to a thousandth, so the scenario's copy is exact. */
const stored = (value: number) => Math.round(value * 1000) / 1000 + 0

/** The fit and the bands over the takes' readings. One speaker made every take, so the bands are that speaker's range over their takes and styles. */
export function fitTalkVoice(readings: readonly VoiceReading[]): Pick<TalkVoiceFit, 'fit' | 'bands'> {
  const pooled = (shape: typeof VOICE_SHAPES[number]) => readings.flatMap(reading => reading[shape])
  const rowOf = (shape: typeof VOICE_SHAPES[number]) => VOICE_FIT_SHARES.map(share => stored(percentile(pooled(shape), share))) as [number, number, number, number, number]
  return {
    fit: {
      voicedSeconds: rowOf('voicedSeconds'),
      silentSeconds: rowOf('silentSeconds'),
      peakGapSeconds: rowOf('peakGapSeconds'),
      peakLevel: rowOf('peakLevel'),
      dipShare: rowOf('dipShare'),
      dipWidth: stored(percentile(pooled('dipWidth'), 0.5)),
      dipWithGap: stored(rankCorrelation(pooled('dipShare'), pooled('peakGapSeconds'))),
    },
    bands: Object.fromEntries(VOICE_STATISTICS.map((statistic) => {
      const values = readings.map(reading => reading[statistic])
      return [statistic, { p5: percentile(values, 0.05), p95: percentile(values, 0.95) }]
    })) as TalkVoiceFit['bands'],
  }
}

/** Reads the voice of every talk take of the manifest that has one, as the app's lip-sync would hand it to the body. */
export async function fitTalkVoiceFromCapture(directory: string, manifest: ReferenceManifest, signal: AbortSignal): Promise<Pick<TalkVoiceFit, 'takes' | 'fit' | 'bands'>> {
  const readings: VoiceReading[] = []
  const takes: TalkVoiceTake[] = []
  for (const clip of talkTakes(manifest)) {
    signal.throwIfAborted()
    const reading = readVoice(await takeVoiceLevel(directory, clip))
    readings.push(reading)
    takes.push({
      clip: takeName(clip),
      seconds: reading.seconds,
      statistics: Object.fromEntries(VOICE_STATISTICS.map(statistic => [statistic, reading[statistic]])) as TalkVoiceTake['statistics'],
      medians: Object.fromEntries(VOICE_SHAPES.map(shape => [shape, percentile(reading[shape], 0.5)])) as TalkVoiceTake['medians'],
    })
  }
  if (!takes.length)
    throw new Error('the manifest lists no talk take with a voice')
  return { takes, ...fitTalkVoice(readings) }
}

export const TALK_VOICE_SOURCE = { loudLevel: VOICE_LOUD_LEVEL }

export const TALK_VOICE_FIT_FILE = new URL('../../../fixtures/motion3d/talk-voice-v1.json', import.meta.url)

export function readTalkVoiceFit(file: URL | string = TALK_VOICE_FIT_FILE): TalkVoiceFit {
  return v.parse(talkVoiceFitSchema, JSON.parse(readFileSync(file, 'utf8')))
}
