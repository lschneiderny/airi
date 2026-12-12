import type { StandFit } from './fit'

import process from 'node:process'

import { fileURLToPath } from 'node:url'

import { createDriftNoise, deriveSeed } from '@proj-airi/motion-driver-humanoid/noise'
import { DRIFT_SLOW_SHARE, HIPS_ROLL_FREE, PELVIS_SIDE_FREE, STAND_FIT } from '@proj-airi/motion-driver-humanoid/performance'
import { describe, expect, it } from 'vitest'

import { readManifest } from '../reference/manifest'
import { deviationScale, fitLogNormal, fitStand, readStandFit, STAND_LINES, standDatasets, standLines } from './fit'
import { readStand } from './read'
import { readStandSources } from './sources'
import { STAND_HZ } from './take'
import { stand } from './test-take'

const manifestPath = fileURLToPath(new URL('../../../fixtures/motion3d/realism-clips.json', import.meta.url))
const mocapDir = process.env.AIRI_QA_MOCAP_DIR

describe('the stand generators', () => {
  it('hold the values of the committed fit', () => {
    const { leg, crossing, offset, pelvis, hipsRoll, answer, lean, fore } = readStandFit().fit
    const value = (link: keyof typeof STAND_FIT.answer) => answer[link].value
    expect(STAND_FIT).toEqual({
      leg: { home: { median: leg.home.median, sigma: leg.home.sigma }, off: { median: leg.off.median, sigma: leg.off.sigma }, shortest: leg.shortest, longest: leg.longest },
      crossingSeconds: crossing.seconds.value,
      offset: { median: offset.value, own: { p5: offset.own.p5, p25: offset.own.p25, p50: offset.own.p50, p75: offset.own.p75, p95: offset.own.p95 } },
      answer: { hipsYaw: value('hipsYaw'), hipsRoll: value('hipsRoll'), lowerRoll: value('lowerRoll'), midRoll: value('midRoll'), upperRoll: value('upperRoll'), chestYaw: value('chestYaw'), clavicleLift: value('clavicleLift') },
      leanSlowDegrees: lean.slowDegrees,
      foreSlow: fore.slow.value,
    })
    expect(PELVIS_SIDE_FREE).toBe(pelvis.parked.p95)
    expect(HIPS_ROLL_FREE).toBe(hipsRoll.parked.p95)
  })

  it('size the lean and the pelvis\'s drift fore and aft by the share of a drift that the lab reads slower than 0.1 Hz', () => {
    // The pelvis rides the drift fore and aft, as the lean does, 0.05 leg lengths for each unit.
    const shares = [1, 2, 3, 4, 5, 6, 7, 8].map((seed) => {
      const drift = createDriftNoise({ seed: deriveSeed(seed * 7919, 8) })
      const values = Float64Array.from({ length: 600 * STAND_HZ }, () => {
        let value = 0
        for (let tick = 0; tick < 120 / STAND_HZ; tick++)
          value = drift.step(1 / 120)
        return value
      })
      return (readStand(stand(600, t => ({ fore: 0.05 * values[Math.round(t * STAND_HZ)] }))).values['pelvisFore.slow'] ?? Number.NaN) / 0.05
    })
    expect(shares.reduce((sum, share) => sum + share, 0) / shares.length).toBeCloseTo(DRIFT_SLOW_SHARE, 2)
  })
})

describe('the committed stand fit', () => {
  it('names each source with its licence, and holds no line without a band', () => {
    const committed = readStandFit()
    expect(committed.source.datasets.map(dataset => dataset.id)).toEqual(['people', 'relaxed', 'atEase', 'speakers', 'quiet'])
    expect(committed.source.datasets.every(dataset => dataset.licence && dataset.url && dataset.read > 0)).toBe(true)
    for (const line of STAND_LINES) {
      if (line.key !== 'longStayOffset')
        expect(committed.bands[line.source][line.key], line.id).not.toBeNull()
    }
  })

  it.runIf(mocapDir)('is what the capture reads', async () => {
    const committed = readStandFit()
    const sources = await readStandSources(mocapDir ?? '', await readManifest(manifestPath), new AbortController().signal)
    expect(standDatasets(sources)).toEqual(committed.source.datasets)
    const rebuilt = fitStand(sources)
    expect(rebuilt.fit).toEqual(committed.fit)
    expect(rebuilt.weight).toEqual(committed.weight)
    expect(rebuilt.bands).toEqual(committed.bands)
  }, 3600000)
})

describe('deviationScale', () => {
  it('finds the factor on both deviations at which the mean of the two means is the one asked for', () => {
    const home = { median: 16, sigma: 0.6 }
    const off = { median: 6, sigma: 0.8 }
    const k = deviationScale(home, off, 12) ?? Number.NaN
    expect((home.median * Math.exp((k * home.sigma) ** 2 / 2) + off.median * Math.exp((k * off.sigma) ** 2 / 2)) / 2).toBeCloseTo(12, 9)
    // Below the mean of the medians, or above the mean at the most likely deviations, no factor in [0, 1] reaches it.
    expect(deviationScale(home, off, 10)).toBeNull()
    expect(deviationScale(home, off, 20)).toBeNull()
  })
})

describe('fitLogNormal', () => {
  const whole = [4, 8, 16].map(seconds => ({ seconds, cut: false }))

  it('is the mean and deviation of the logarithms where nothing is cut', () => {
    const { median, sigma } = fitLogNormal(whole)
    expect(median).toBeCloseTo(8, 9)
    expect(sigma).toBeCloseTo(Math.log(2) * Math.sqrt(2 / 3), 9)
  })

  it('counts a cut duration as lasting at least its length', () => {
    // Cut at 16 s, the longest one may have lasted longer, so the median lies above 8 s.
    const cut = fitLogNormal([...whole.slice(0, 2), { seconds: 16, cut: true }])
    expect(cut.median).toBeGreaterThan(8.5)
    // A cut one far below the others says next to nothing.
    const early = fitLogNormal([...whole, { seconds: 0.01, cut: true }])
    expect(early.median).toBeCloseTo(8, 1)
  })
})

describe('standLines', () => {
  /** The committed fit with one band replaced. */
  function fitWith(key: string, p5: number, p95: number): StandFit {
    const committed = readStandFit()
    return { ...committed, bands: { ...committed.bands, relaxed: { ...committed.bands.relaxed, [key]: { p5, p50: (p5 + p95) / 2, p95, takes: 5 } } } }
  }
  const shifting = (t: number) => (Math.floor(t / 10) % 2 ? -1 : 1) * 0.8

  it('passes a reading inside its source\'s 5th to 95th percentile and fails one outside', () => {
    const reading = readStand(stand(60, t => ({ side: shifting(t), hipTilt: 7.5 * shifting(t) })))
    const line = (fit: StandFit) => standLines(reading, fit).find(one => one.id === 'free-hip-drop')
    expect(line(fitWith('freeHipDrop', 5.5, 6.5))).toMatchObject({ pass: true, low: 5.5, high: 6.5, source: 'relaxed', fault: 'trunk' })
    expect(line(fitWith('freeHipDrop', 5.5, 6.5))?.value).toBeCloseTo(6, 1)
    expect(line(fitWith('freeHipDrop', 6.5, 7))?.pass).toBe(false)
  })

  it('holds the long stays\' offset to the people\'s own medians, and fails a stand that never parks', () => {
    const committed = readStandFit()
    const parked = standLines(readStand(stand(60, t => ({ side: 0.8 * (Math.floor(t / 20) % 2 ? -1 : 1) }))), committed).find(one => one.id === 'parked-offset')
    expect(parked?.value).toBeCloseTo(0.8, 2)
    expect(parked).toMatchObject({ pass: true, low: committed.fit.offset.p5, high: committed.fit.offset.p95 })
    const square = standLines(readStand(stand(60, () => ({}))), committed)
    expect(square.find(one => one.id === 'parked-offset')).toMatchObject({ value: null, pass: false })
    expect(square.find(one => one.id === 'free-hip-drop')).toMatchObject({ value: null, pass: false })
  })
})
