import type { StandFit } from './fit'

import process from 'node:process'

import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

import { readManifest } from '../reference/manifest'
import { fitLogNormal, fitStand, readStandFit, STAND_LINES, standDatasets, standLines } from './fit'
import { readStand } from './read'
import { readStandSources } from './sources'
import { stand } from './test-take'

const manifestPath = fileURLToPath(new URL('../../../fixtures/motion3d/realism-clips.json', import.meta.url))
const mocapDir = process.env.AIRI_QA_MOCAP_DIR

describe('the committed stand fit', () => {
  it('names each source with its licence, and holds no line without a band', () => {
    const committed = readStandFit()
    expect(committed.source.datasets.map(dataset => dataset.id)).toEqual(['people', 'relaxed', 'atEase', 'quiet'])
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
  }, 300000)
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
