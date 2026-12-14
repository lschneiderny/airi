import type { ReplaySideView, ReplayView } from '../replay-view'
import type { WorstMoment, WorstReading } from '../worst-moments'

import { describe, expect, it } from 'vitest'

import { buildCase, faultArguments, summaryMarkdown } from './worst-package'

function side(key: 'a' | 'b'): ReplaySideView {
  return { key, gitSha: key.repeat(40), dirty: false, solver: 'secondary', hangDegrees: 8, capturedAt: '2026-12-14T00:00:00.000Z', omitted: ['morphs'], measured: null }
}

const view: ReplayView & { problem: null } = {
  id: 'speak-s3-0123456789ab',
  createdAt: '2026-12-14T00:00:00.000Z',
  problem: null,
  scenario: { id: 'speak', class: 'talk', seed: 3 },
  assetSha256: 'f'.repeat(64),
  hz: 60,
  frames: 3000,
  scoredFrom: 10,
  sides: [side('a'), side('b')],
}

const recipes = { a: ['--scenario=speak', '--seed=3', '--seconds=40', '--warmup=10', '--pep=0.5'], b: ['--scenario=speak', '--seed=3', '--seconds=40', '--warmup=10', '--pep=0.5'] }

const spike = (peak: number, part = 'hair hairA'): WorstMoment => ({ id: `spike:movement:${part}@${peak}`, kind: 'spike', source: 'movement.reading.flips.hair.worst', part, value: 90, unit: 'degrees', peak, from: peak, to: peak, injected: false })

function reading(moments: WorstMoment[]): WorstReading {
  return { status: 'complete', missing: [], warmupFrames: 600, scoredFrames: 2400, moments, untimed: [], ordinary: { from: 0, to: 179, clearFrames: 100, overlaps: 0 }, injectedFaults: [], omitted: ['morphs'], morphs: null, totals: { 'hair fast swing episodes': moments.length } }
}

describe('buildCase', () => {
  it('keeps the baseline failure when the candidate\'s worst moves, and names each match', () => {
    const readings = new Map<unknown, WorstReading>([
      ['A', reading([spike(900), spike(1500, 'hair hairB')])],
      ['B', reading([spike(910), spike(2000, 'hair hairB'), spike(300, 'hair hairC')])],
    ])
    const built = buildCase({ view, reports: { a: 'A', b: 'B' }, faults: { a: [], b: [] }, recipes }, 'a', json => readings.get(json)!)
    expect(built.status).toBe('complete')
    expect(built.moments.map(entry => [entry.side, entry.part, entry.peak, entry.match.kind])).toEqual([
      ['baseline', 'hair hairA', 900, 'both'],
      ['baseline', 'hair hairB', 1500, 'shifted'],
      ['candidate', 'hair hairA', 910, 'both'],
      ['candidate', 'hair hairB', 2000, 'shifted'],
      ['candidate', 'hair hairC', 300, 'not-among-the-other-worst'],
    ])
    // The original interval keeps its address on the replay, in run frames.
    expect(built.moments[1].address).toBe('#speak-s3-0123456789ab@2100/2040-2160')
    expect(built.regression.find(row => row.measure === 'hair fast swing episodes')).toMatchObject({ baseline: 2, candidate: 3 })
  })

  it('marks a case incomplete when a side has no report, and says so in the summary', () => {
    const built = buildCase({ view, reports: { a: 'A', b: null }, faults: { a: ['flip:hairA@15'], b: [] }, recipes }, 'a', () => reading([spike(900)]))
    expect(built.status).toBe('incomplete')
    expect(built.missing).toEqual(['candidate: no secondary report, so its moments are unmeasured'])
    expect(built.moments[0].match.kind).toBe('other-unmeasured')
    expect(built.reproduce.join('\n')).toContain('--secondary-report --inject-fault flip:hairA@15')
    expect(built.reproduce[1]).toBe(`pnpm qa:motion3d capture --model <the model with SHA-256 ${'f'.repeat(64)}> --scenario=speak --seed=3 --seconds=40 --warmup=10 --pep=0.5 --solver secondary --hang 8 --out <capture a>`)
    expect(built.reproduce.at(-1)).toBe('pnpm -F @proj-airi/motion-review replay <capture a> <capture b> --report-a <report a>/secondary-report.json')
    const summary = summaryMarkdown([built], { perf: [], site: 'site' })
    expect(summary).toContain('Status: **incomplete**')
    expect(summary).toContain('Performance evidence: none given for this package.')
    expect(summary).not.toMatch(/\/home\/|\/opt\//)
  })

  it('compares no footage moment with a side whose movement reading is a detector check', () => {
    const faulted = { ...reading([{ ...spike(900), injected: true }]), injectedFaults: ['flip:hairA@frame 900'] }
    const readings = new Map<unknown, WorstReading>([['clean', reading([spike(900)])], ['faulted', faulted]])
    const built = buildCase({ view, reports: { a: 'clean', b: 'faulted' }, faults: { a: [], b: ['flip:hairA@15'] }, recipes: { a: recipes.a, b: 'scenario gone' } }, 'a', json => readings.get(json)!)
    expect(built.moments.map(entry => entry.match.kind)).toEqual(['other-unmeasured', 'detector-check'])
    expect(built.reproduce).toContain(`# side B at ${'b'.repeat(40)}: no reproduction command, scenario gone`)
  })

  it('makes no comparison row of an injected fault, and keeps one ordinary window clear of both sides', () => {
    const injected = { ...spike(1200, 'hair hairX'), id: 'injected', injected: true }
    const readings = new Map<unknown, WorstReading>([
      ['clean', reading([])],
      ['faulted', reading([injected, { ...spike(0, 'hair hairB'), to: 400 }])],
    ])
    const built = buildCase({ view, reports: { a: 'clean', b: 'faulted' }, faults: { a: [], b: ['flip:hairX@20'] }, recipes }, 'a', json => readings.get(json)!)
    expect(built.regression.find(row => row.measure.startsWith('One-frame spike'))).toMatchObject({ baseline: null, candidate: 90 })
    expect(built.moments.find(entry => entry.injected)).toMatchObject({ part: 'hair hairX', match: { kind: 'detector-check' } })
    // The candidate's interval covers the first scored frames, so the shared window leaves them.
    expect(built.ordinary!.from).toBeGreaterThan(600 + 400)
    expect(built.ordinary!.overlaps).toBe(0)
  })
})

describe('faultArguments', () => {
  it('turns a report\'s faults back into the arguments that injected them', () => {
    expect(faultArguments({ movement: { faults: [{ kind: 'flip', bone: 'hairA', frame: 900 }, { kind: 'freeze', bone: 'hairB', from: 120, to: 300 }] } })).toEqual(['flip:hairA@15', 'freeze:hairB@2-5'])
  })
})
