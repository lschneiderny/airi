import { describe, expect, it } from 'vitest'

import { momentWindow, ORDINARY_FRAMES, worstMoments } from './worst-moments'

const at = (frame: number) => ({ frame, seconds: frame / 60 })
const episode = (bone: string, part: string, from: number, to: number, peak: number, value: number) => ({ bone, part, from: at(from), to: at(to), frames: to - from + 1, peak: { ...at(peak), value } })
const interval = (from: number, to: number, peakDepth: number) => ({ from: from / 60, to: to / 60, seconds: (to - from + 1) / 60, peakDepth })

interface Options {
  scored?: number
  measured?: number
  armCases?: unknown[]
  surfaceCases?: unknown[]
  flips?: unknown[]
  clothFlips?: unknown[]
  frozen?: unknown[]
  faults?: unknown[]
  faultReadings?: unknown[]
  movementStatus?: 'measured' | 'missing'
  limits?: unknown[]
}

/** A secondary report v4 with the fields the ranking reads, clean unless the options say otherwise. */
function report(options: Options = {}) {
  const scored = options.scored ?? 2400
  return {
    kind: 'motion3d-secondary-report',
    version: 4,
    recipe: { hz: 60 },
    frames: { warmup: 600, scored, measured: options.measured ?? scored },
    observations: { omitted: ['morphs'], morphs: { vertexMorphs: 10, movingTested: ['smile'], movingCrossed: [] } },
    armGarment: { status: options.armCases?.length ? 'crossed' : 'clean', missing: [], contact: { crossedFrames: 0, cases: options.armCases ?? [] } },
    surface: { status: options.surfaceCases?.length ? 'crossed' : 'clean', missing: [], contact: { cases: options.surfaceCases ?? [] } },
    movement: {
      status: options.movementStatus ?? 'measured',
      missing: options.movementStatus === 'missing' ? ['frames-short'] : [],
      faults: options.faults ?? [],
      reading: {
        frames: scored,
        turns: [],
        follow: {
          hair: { lag: { median: 0.01, p95: 0.05 }, rebound: { perSecond: 4 }, frozen: { frames: 0, longest: options.frozen ?? [] } },
          cloth: null,
        },
        flips: { hair: { episodes: options.flips?.length ?? 0, worst: options.flips ?? [] }, cloth: { episodes: options.clothFlips?.length ?? 0, worst: options.clothFlips ?? [] } },
        skirt: null,
        limits: { readings: options.limits ?? [] },
        faults: options.faultReadings ?? [],
      },
    },
  }
}

describe('worstMoments', () => {
  it('finds nothing in a clean control, and still offers an ordinary window and the untimed jitter', () => {
    const reading = worstMoments(report())
    expect(reading.status).toBe('complete')
    expect(reading.moments).toEqual([])
    expect(reading.ordinary).toEqual({ from: 0, to: ORDINARY_FRAMES - 1, clearFrames: 2400, overlaps: 0 })
    expect(reading.untimed.map(entry => entry.part)).toEqual(['hair'])
    expect(reading.missing).toEqual(['collapse: the rig has no skirt the measure reads'])
  })

  it('keeps a one-frame spike at its frame, and the crossing depth inside its interval', () => {
    const reading = worstMoments(report({
      flips: [episode('hairA', 'hair', 900, 900, 900, 95)],
      armCases: [{ side: 'left', segment: 'forearm', piece: 'garment-3', deepest: { depth: 0.45, at: 1550 / 60 }, longest: interval(1444, 1676, 0.45), intervals: [interval(100, 110, 0.1), interval(1444, 1676, 0.45)] }],
    }))
    const spike = reading.moments.find(entry => entry.kind === 'spike')!
    expect(spike).toMatchObject({ part: 'hair hairA', peak: 900, from: 900, to: 900, value: 95, unit: 'degrees', injected: false })
    expect(reading.moments.find(entry => entry.kind === 'crossing-depth')).toMatchObject({ peak: 1550, from: 1444, to: 1676, unit: 'arm-share' })
    expect(reading.moments.find(entry => entry.kind === 'crossing-duration')).toMatchObject({ peak: 1444, from: 1444, to: 1676, value: 233 / 60 })
    // The ordinary window stays clear of every peak.
    const { from, to } = reading.ordinary!
    expect([900, 1550, 1444].every(peak => peak < from || peak > to)).toBe(true)
  })

  it('ranks the largest swing first across hair and cloth', () => {
    const reading = worstMoments(report({
      flips: [episode('braid', 'hair', 12, 12, 12, 52)],
      clothFlips: [episode('hem', 'cloth', 18, 18, 18, 110)],
    }))
    expect(reading.moments.map(moment => moment.value)).toEqual([110, 52])
  })

  it('lists injected faults apart from the worst lists, even when a worse real swing fills them', () => {
    const real = [1, 2, 3, 4].map(k => episode(`hair${k}`, 'hair', k * 100, k * 100, k * 100, 170))
    const flip = episode('hairX', 'hair', 1200, 1201, 1200, 120)
    const freeze = episode('hairY', 'hair', 1800, 1900, 1850, 0.002)
    const reading = worstMoments(report({
      flips: real,
      faults: [{ kind: 'flip', bone: 'hairX', frame: 1200 }, { kind: 'freeze', bone: 'hairY', from: 1800, to: 1901 }],
      faultReadings: [{ flips: [flip], frozen: [] }, { flips: [], frozen: [freeze] }],
    }))
    const found = reading.moments.filter(entry => entry.source.startsWith('movement.reading.faults'))
    expect(found.map(entry => [entry.kind, entry.part, entry.peak])).toEqual([['spike', 'hair hairX', 1200], ['frozen', 'hair hairY', 1850]])
    expect(reading.moments.filter(entry => entry.kind === 'spike' && entry.source.startsWith('movement.reading.flips'))).toHaveLength(3)
    expect(reading.injectedFaults).toEqual(['flip:hairX@frame 1200', 'freeze:hairY@frames 1800-1901'])
    // The faults reach the whole movement measure, so its other readings are detector checks too.
    expect(reading.moments.every(entry => entry.injected)).toBe(true)
    expect(Object.keys(reading.totals).filter(key => key.startsWith('hair'))).toEqual([])
  })

  it('says when the measure found no episode of an injected fault', () => {
    const reading = worstMoments(report({
      faults: [{ kind: 'freeze', bone: 'hairY', from: 1800, to: 1901 }],
      faultReadings: [{ flips: [], frozen: [] }],
    }))
    expect(reading.injectedFaults).toEqual(['freeze:hairY@frames 1800-1901 (the measure did not find it)'])
  })

  it('ranks no limit moment for a bone that never passed its limit', () => {
    const limit = (bone: string, degrees: number) => ({ bone, part: 'hair', max: { ...at(100), degrees }, longest: degrees > 0 ? { from: at(90), to: at(110), frames: 21 } : null })
    const reading = worstMoments(report({ limits: [limit('calm', 0), limit('past', 12)] }))
    expect(reading.moments.filter(entry => entry.kind === 'limit-excess').map(entry => entry.part)).toEqual(['hair past'])
  })

  it('makes an incomplete run visible: a short measure, a missing movement reading, and a report it cannot read', () => {
    const short = worstMoments(report({ measured: 1200, movementStatus: 'missing' }))
    expect(short.status).toBe('incomplete')
    expect(short.missing).toEqual(expect.arrayContaining(['frames: measured 1200 of 2400 scored', 'movement: frames-short']))
    const unreadable = worstMoments({ kind: 'motion3d-secondary-report', version: 2 })
    expect(unreadable.status).toBe('incomplete')
    expect(unreadable.missing[0]).toMatch(/not a secondary report v4/)
  })
})

describe('momentWindow', () => {
  it('shows a second either side of the peak in run frames, and grows to hold a short interval whole', () => {
    const reading = { warmupFrames: 600, scoredFrames: 2400 }
    expect(momentWindow({ peak: 900, from: 900, to: 900 }, reading)).toEqual({ peak: 1500, from: 1440, to: 1560 })
    expect(momentWindow({ peak: 1550, from: 1444, to: 1676 }, reading)).toEqual({ peak: 2150, from: 2044, to: 2276 })
    // A long interval is not held whole, and the scored frames bound the window.
    expect(momentWindow({ peak: 10, from: 0, to: 2399 }, reading)).toEqual({ peak: 610, from: 600, to: 670 })
  })
})
