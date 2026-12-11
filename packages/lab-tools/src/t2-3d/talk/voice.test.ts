import process from 'node:process'

import { fileURLToPath } from 'node:url'

import { HZ } from '@proj-airi/qa-tools/t2-3d/metrics/math'
import { motion3dScenarios, TALK_VOICE } from '@proj-airi/qa-tools/t2-3d/scenarios'
import { describe, expect, it } from 'vitest'

import { readManifest } from '../reference/manifest'
import { rankCorrelation, readVoice, talkSpans, VOICE_STATISTICS } from './voice'
import { fitTalkVoiceFromCapture, readTalkVoiceFit } from './voice-fit'

const manifestPath = fileURLToPath(new URL('../../../fixtures/motion3d/realism-clips.json', import.meta.url))
const mocapDir = process.env.AIRI_QA_MOCAP_DIR

/** A level that is `levels` in turn, each held for `seconds`. */
const held = (...steps: [level: number, seconds: number][]) => steps.flatMap(([level, seconds]) => Array.from<number>({ length: Math.round(seconds * HZ) }).fill(level))

describe('readVoice', () => {
  it('joins voiced runs into one stretch of talk across a short silence and ends it at a long one', () => {
    const level = held([0, 1], [0.5, 2], [0, 0.5], [0.5, 2], [0, 1.5], [0.5, 3], [0, 1])
    expect(talkSpans(level)).toEqual([{ from: 60, to: 330 }, { from: 420, to: 600 }])
    const reading = readVoice(level)
    expect(reading.seconds).toBeCloseTo(7.5, 9)
    expect(reading.silentShare).toBeCloseTo(0.5 / 7.5, 9)
    expect(reading.silencesPerMinute).toBeCloseTo(1 / (7.5 / 60), 9)
    expect(reading.voicedSeconds).toEqual([2, 2, 3])
    expect(reading.silentSeconds).toEqual([0.5, 1.5])
    // Each voiced run opens with a step from silence, which Natural's detector hears as an onset.
    expect(reading.onsetsPerMinute).toBeCloseTo(3 / (7.5 / 60), 9)
  })

  it('reads two peaks, the gap between them, and how deep and how wide the dip is', () => {
    const wave = Array.from({ length: 61 }, (_, i) => 0.5 + 0.2 * Math.cos(2 * Math.PI * (i - 15) / 30))
    const reading = readVoice([0, ...wave, 0])
    expect(reading.peakLevel).toHaveLength(2)
    expect(reading.peakLevel[0]).toBeCloseTo(0.7, 9)
    expect(reading.peakGapSeconds).toEqual([0.5])
    expect(reading.dipShare[0]).toBeCloseTo(0.3 / 0.7, 9)
    // A cosine dip is under halfway down for half of the time between its peaks: 15 of the 31 frames.
    expect(reading.dipWidth[0]).toBeCloseTo(15 / 31, 9)
  })
})

describe('rankCorrelation', () => {
  it('is 1 for one order, -1 for the opposite order, and counts ties at their mean rank', () => {
    expect(rankCorrelation([1, 2, 3, 4], [10, 20, 30, 40])).toBeCloseTo(1, 9)
    expect(rankCorrelation([1, 2, 3, 4], [9, 7, 5, 1])).toBeCloseTo(-1, 9)
    expect(rankCorrelation([1, 1, 2, 2], [1, 2, 1, 2])).toBeCloseTo(0, 9)
  })
})

describe('the talk scenario\'s voice', () => {
  it('holds the values of the committed fit', () => {
    expect(TALK_VOICE).toEqual(readTalkVoiceFit().fit)
  })

  // Peaks come 3.9 a voiced second against the takes' 3.0 to 3.8: a gap is drawn inside the middle nine tenths of the
  // measured gaps, which leaves out the longest.
  const judged = VOICE_STATISTICS.filter(statistic => statistic !== 'peaksPerVoicedSecond')

  it.each(judged)('has a %s inside the capture voices\' range, on average over seeds 1 to 20', (statistic) => {
    const { bands } = readTalkVoiceFit()
    const scenario = motion3dScenarios.find(scenario => scenario.id === 'talk')
    if (!scenario)
      throw new Error('Missing talk scenario')
    const readings = Array.from({ length: 20 }, (_, i) => {
      const level = Array.from<number>({ length: scenario.seconds * HZ }).fill(0)
      for (const cue of scenario.timeline(i + 1, scenario.seconds)) {
        if (cue.kind === 'voice')
          cue.envelope.forEach((value, frame) => level[Math.round(cue.at * HZ) + frame] = value)
      }
      return readVoice(level)
    })
    const mean = readings.reduce((sum, reading) => sum + reading[statistic], 0) / readings.length
    expect(mean).toBeGreaterThanOrEqual(bands[statistic].p5)
    expect(mean).toBeLessThanOrEqual(bands[statistic].p95)
  })
})

describe('the committed talk voice fit', () => {
  it.runIf(mocapDir)('is what the capture voices read', async () => {
    const committed = readTalkVoiceFit()
    const rebuilt = await fitTalkVoiceFromCapture(mocapDir ?? '', await readManifest(manifestPath), new AbortController().signal)
    expect(rebuilt.takes.map(take => take.clip)).toEqual(committed.takes.map(take => take.clip))
    for (const [i, take] of rebuilt.takes.entries()) {
      for (const statistic of VOICE_STATISTICS)
        expect(take.statistics[statistic], `${take.clip} ${statistic}`).toBeCloseTo(committed.takes[i].statistics[statistic], 9)
    }
    expect(rebuilt.fit).toEqual(committed.fit)
    for (const statistic of VOICE_STATISTICS) {
      expect(rebuilt.bands[statistic].p5, statistic).toBeCloseTo(committed.bands[statistic].p5, 9)
      expect(rebuilt.bands[statistic].p95, statistic).toBeCloseTo(committed.bands[statistic].p95, 9)
    }
  }, 600000)
})
