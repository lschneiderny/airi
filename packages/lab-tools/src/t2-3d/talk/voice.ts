import { SpeechOnsetDetector } from '@proj-airi/motion-driver-natural/speech-emphasis'
import { HZ } from '@proj-airi/qa-tools/t2-3d/metrics/math'

import { percentile } from '../gate/bands'

/** A mouth level under this is silence: the lip-sync's volume gate has closed the mouth. */
export const SILENT_LEVEL = 0.05
/** A silence this long ends a stretch of talk: a pause for thought, or the listening between two turns. */
export const TALK_PAUSE_SECONDS = 1
/** Two peaks of a voiced run are separate when the level falls by this much between them. */
const PEAK_DIP = 0.03

/** The quantities of a voice level that have one value for a take or a run, each read inside its stretches of talk. */
export const VOICE_STATISTICS = ['mean', 'deviation', 'median', 'loud', 'silentShare', 'silencesPerMinute', 'onsetsPerMinute', 'voicedMean', 'peaksPerVoicedSecond'] as const
export type VoiceStatistic = typeof VOICE_STATISTICS[number]

/** The quantities of a voice level that have many values in a take: one for each voiced run, silence, peak or dip. */
export const VOICE_SHAPES = ['voicedSeconds', 'silentSeconds', 'peakGapSeconds', 'peakLevel', 'dipShare', 'dipWidth'] as const
export type VoiceShape = typeof VOICE_SHAPES[number]

export interface FrameSpan { readonly from: number, readonly to: number }

/**
 * What a mouth level is like as the body hears it.
 *
 * A voiced run is a stretch at or over `SILENT_LEVEL` and a silence a stretch under it. A stretch of talk is voiced
 * runs with only silences shorter than `TALK_PAUSE_SECONDS` between them, and `seconds` is the stretches' time. `loud`
 * is the level's 90th percentile and `onsetsPerMinute` counts the onsets of Natural's detector, which start a speech
 * gesture and a head beat.
 *
 * The shapes leave out the runs at the two ends of the level, which are cut. A peak is a local maximum of a voiced
 * run, `peakGapSeconds` the time from one to the next, `dipShare` the lowest level between the two as a share of the
 * lower peak, and `dipWidth` the share of that time the level is under halfway from the lower peak to the dip.
 * `peakGapSeconds`, `dipShare` and `dipWidth` hold one value for each pair of peaks, in the same order.
 */
export type VoiceReading = Readonly<Record<VoiceStatistic, number> & Record<VoiceShape, readonly number[]>> & { readonly seconds: number, readonly spans: readonly FrameSpan[] }

function runsOf(values: readonly number[]): { from: number, to: number, voiced: boolean }[] {
  const runs: { from: number, to: number, voiced: boolean }[] = []
  for (let from = 0; from < values.length;) {
    const voiced = values[from] >= SILENT_LEVEL
    let to = from
    while (to < values.length && (values[to] >= SILENT_LEVEL) === voiced)
      to++
    runs.push({ from, to, voiced })
    from = to
  }
  return runs
}

/** The stretches of talk of a mouth level at the lab's frame rate, as `VoiceReading` defines one. */
export function talkSpans(level: ArrayLike<number>): FrameSpan[] {
  const spans: { from: number, to: number }[] = []
  for (const run of runsOf(Array.from(level)).filter(run => run.voiced)) {
    const last = spans.at(-1)
    if (last && run.from - last.to < TALK_PAUSE_SECONDS * HZ)
      last.to = run.to
    else
      spans.push({ from: run.from, to: run.to })
  }
  return spans
}

export function readVoice(level: ArrayLike<number>): VoiceReading {
  const values = Array.from(level)
  const spans = talkSpans(values)
  const talking = (frame: number) => spans.some(span => frame >= span.from && frame < span.to)
  const inside = spans.flatMap(span => values.slice(span.from, span.to))
  const frames = Math.max(1, inside.length)
  const minutes = frames / HZ / 60
  const mean = inside.reduce((sum, value) => sum + value, 0) / frames
  const runs = runsOf(values)
  const whole = runs.filter(run => run.from > 0 && run.to < values.length)
  const detector = new SpeechOnsetDetector()
  const onsets = values.filter((value, frame) => detector.step(1 / HZ, value) && talking(frame)).length
  const peakGapSeconds: number[] = []
  const peakLevel: number[] = []
  const dipShare: number[] = []
  const dipWidth: number[] = []
  let peaks = 0
  let voicedFrames = 0
  for (const run of runs.filter(run => run.voiced)) {
    const kept = run.from > 0 && run.to < values.length
    voicedFrames += run.to - run.from
    let last = -1
    for (let i = run.from + 1; i < run.to - 1; i++) {
      if (!(values[i] > values[i - 1]) || !(values[i] >= values[i + 1]))
        continue
      if (last >= 0) {
        const between = values.slice(last, i + 1)
        const low = Math.min(...between)
        const lower = Math.min(values[last], values[i])
        if (lower - low < PEAK_DIP) {
          // One peak with a ripple on it: keep its higher point.
          if (values[i] > values[last]) {
            if (kept)
              peakLevel[peakLevel.length - 1] = values[i]
            last = i
          }
          continue
        }
        if (kept) {
          peakGapSeconds.push((i - last) / HZ)
          dipShare.push(low / lower)
          dipWidth.push(between.filter(value => value < (low + lower) / 2).length / between.length)
        }
      }
      peaks++
      if (kept)
        peakLevel.push(values[i])
      last = i
    }
  }
  const voiced = inside.filter(value => value >= SILENT_LEVEL)
  return {
    seconds: inside.length / HZ,
    spans,
    mean,
    deviation: Math.sqrt(inside.reduce((sum, value) => sum + (value - mean) ** 2, 0) / frames),
    median: inside.length ? percentile(inside, 0.5) : 0,
    loud: inside.length ? percentile(inside, 0.9) : 0,
    silentShare: 1 - voiced.length / frames,
    silencesPerMinute: runs.filter(run => !run.voiced && talking(run.from)).length / minutes,
    onsetsPerMinute: onsets / minutes,
    voicedMean: voiced.reduce((sum, value) => sum + value, 0) / Math.max(1, voiced.length),
    peaksPerVoicedSecond: peaks / Math.max(1, voicedFrames) * HZ,
    voicedSeconds: whole.filter(run => run.voiced).map(run => (run.to - run.from) / HZ),
    silentSeconds: whole.filter(run => !run.voiced).map(run => (run.to - run.from) / HZ),
    peakGapSeconds,
    peakLevel,
    dipShare,
    dipWidth,
  }
}

/** Spearman's rank correlation, ties at their mean rank. */
export function rankCorrelation(a: readonly number[], b: readonly number[]): number {
  const ranks = (values: readonly number[]) => {
    const order = values.map((value, index) => ({ value, index })).sort((x, y) => x.value - y.value)
    const out = new Float64Array(values.length)
    for (let from = 0; from < order.length;) {
      let to = from
      while (to < order.length && order[to].value === order[from].value)
        to++
      for (let i = from; i < to; i++)
        out[order[i].index] = (from + to - 1) / 2
      from = to
    }
    return out
  }
  const [x, y] = [ranks(a), ranks(b)]
  const mean = (a.length - 1) / 2
  let xy = 0
  let xx = 0
  let yy = 0
  for (let i = 0; i < a.length; i++) {
    xy += (x[i] - mean) * (y[i] - mean)
    xx += (x[i] - mean) ** 2
    yy += (y[i] - mean) ** 2
  }
  return xy / Math.sqrt(xx * yy)
}
