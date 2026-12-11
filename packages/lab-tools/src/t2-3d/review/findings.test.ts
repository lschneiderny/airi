import type { DecodedMotionTrace } from '@proj-airi/qa-tools/t2-3d/read-trace'

import type { KnownIssue } from './findings'
import type { Mark, ReviewEntry } from './store'

import { analyticTrace, angleX, TEST_BONES } from '@proj-airi/qa-tools/t2-3d/metrics/test-trace'
import { describe, expect, it } from 'vitest'

import { FEATURES } from '../realism/features'
import { formatFindings, partsOfFeature, sceneFindings, traceMismatch } from './findings'
import { sceneOf, storedScene } from './store'
import { poseHeader, TEST_RIG } from './test-recording'

const FIRST = '2026-01-02T10:00:00.000Z'
const SECOND = '2026-01-03T10:00:00.000Z'
const scene = sceneOf({ id: 'walk-1', createdAt: '2026-01-01T00:00:00.000Z', recording: { header: poseHeader(), run: '/home/user/run' }, reference: { header: poseHeader({ gitSha: 'captured00', seed: 2 }), run: '/home/user/reference' } })
const mark = (order: number, over: Partial<Mark> = {}): Mark => ({ kind: 'mark', at: '2026-01-03T10:05:00.000Z', session: SECOND, order, time: 3, part: 'head', word: null, note: null, ...over })
const issue = (number: number, body: string): KnownIssue => ({ number, title: `Issue ${number}`, url: `https://example.com/issues/${number}`, body })
const KEY = `motion-review:walk:${TEST_RIG.slice(0, 12)}`

function findings(entries: ReviewEntry[], over: { recording?: DecodedMotionTrace, reference?: DecodedMotionTrace, issues?: KnownIssue[] | null } = {}) {
  return sceneFindings({ stored: storedScene(scene, entries), recording: over.recording ?? null, reference: over.reference ?? null, realism: null, issues: over.issues ?? null })
}

describe('sceneFindings', () => {
  it('lists the latest session\'s marks in the session\'s order, as last revised', () => {
    const result = findings([
      mark(2, { part: 'left-arm', at: '2026-01-03T10:06:00.000Z' }),
      mark(1, { part: 'head' }),
      mark(1, { part: 'trunk', word: 'stiff', at: '2026-01-03T10:07:00.000Z' }),
      mark(1, { part: 'feet', session: FIRST, at: '2026-01-02T10:05:00.000Z' }),
      mark(2, { part: 'hips', session: FIRST, at: '2026-01-02T10:06:00.000Z' }),
    ])

    expect(result.session).toBe(SECOND)
    expect(result.findings.map(({ place, mark: { part, word } }) => [place, part, word])).toEqual([[1, 'trunk', 'stiff'], [2, 'left-arm', null]])
    expect(result.replaced).toEqual([{ session: FIRST, marks: 2 }])
  })

  it('makes no finding of a mark that was taken back', () => {
    const result = findings([
      mark(1),
      mark(2, { part: 'feet' }),
      { kind: 'retraction', at: '2026-01-03T10:08:00.000Z', session: SECOND, order: 1 },
    ])

    expect(result.findings.map(finding => finding.mark.part)).toEqual(['feet'])
    expect(result.takenBack).toBe(1)
  })

  it('replaces the earlier list with an empty one when every mark of the latest session was taken back', () => {
    const result = findings([
      mark(1, { part: 'feet', session: FIRST, at: '2026-01-02T10:05:00.000Z' }),
      mark(1),
      { kind: 'retraction', at: '2026-01-03T10:08:00.000Z', session: SECOND, order: 1 },
    ])

    expect(result.session).toBe(SECOND)
    expect(result.findings).toEqual([])
    expect(result.replaced).toEqual([{ session: FIRST, marks: 1 }])
    expect(formatFindings(result, { recording: 'not read', reference: 'not read', tracker: 'not read', readings: [] })).toContain('Every mark of the session was taken back, so the scene\'s list is empty.')
  })

  it('names the candidates and the channels without a trace', () => {
    const [finding] = findings([mark(1, { part: 'left-leg' })]).findings

    expect(finding.trace).toBeNull()
    expect(finding.channels).toEqual([])
    expect(finding.candidates.filter(candidate => candidate.direct).map(({ generator }) => generator.id)).toEqual(['gait', 'turn-planner', 'foot-contact'])
    expect(finding.issues).toBeNull()
  })

  it('joins a mark with the open issue of its scenario, rig and body part', () => {
    const issues = [
      issue(1, `Her head pops.\n\n\`${KEY}:head\``),
      issue(2, `${KEY}:feet`),
      issue(3, `motion-review:idle:${TEST_RIG.slice(0, 12)}:head`),
      issue(4, 'The head of another matter.'),
    ]
    const result = findings([mark(1), mark(2, { part: 'trunk' })], { issues })

    expect(result.findings[0].issues?.map(({ number }) => number)).toEqual([1])
    expect(result.findings[1].issues).toEqual([])
    expect(result.findings[1].key).toBe(`${KEY}:trunk`)
    expect(result.unmarked.map(({ number }) => number)).toEqual([2])
  })

  it('reads the part, the events and what is under way around the mark, beside the reference', () => {
    const nod = (degrees: number) => analyticTrace({
      seconds: 8,
      bones: TEST_BONES,
      world: (bone, t) => bone === 'head' ? angleX(degrees * Math.PI / 180 * Math.sin(2 * Math.PI * 2 * t)) : [0, 0, 0, 1],
      events: [
        { t: 0.5, kind: 'mode', mode: 'walking' },
        { t: 1, kind: 'marker', label: 'idle:stretch:start' },
        { t: 1.5, kind: 'marker', label: 'idle:stretch:end' },
        { t: 1.8, kind: 'marker', label: 'rest:doze:start' },
        { t: 2.5, kind: 'gait', gait: 'heelStrike', foot: 'left' },
        { t: 4.5, kind: 'gait', gait: 'liftOff', foot: 'right' },
      ],
    })
    const [finding] = findings([mark(1)], { recording: nod(10), reference: nod(2) }).findings
    const pitch = (side: 'reading' | 'reference') => finding.trace?.[side]?.rows.find(row => row.quantity === 'head pitch')?.range

    expect(pitch('reading')).toBeCloseTo(20, 0)
    expect(pitch('reference')).toBeCloseTo(4, 0)
    expect(finding.trace?.events).toEqual([{ t: 2.5, text: 'gait heelStrike left' }])
    expect(finding.trace?.underWay).toEqual([{ t: 0.5, text: 'mode mode=walking' }, { t: 1.8, text: 'rest:doze:start' }])
  })

  it('reads the realism features of the marked part over the windows that hold the mark', () => {
    const values = (value: number) => FEATURES.map(() => value)
    const model = { mean: values(1), sd: values(0.5), p5: values(0.2), p95: values(1.8) }
    const result = sceneFindings({
      stored: storedScene(scene, [mark(1, { part: 'trunk' }), mark(2, { part: 'feet' })]),
      recording: analyticTrace({ seconds: 8, bones: TEST_BONES }),
      reference: null,
      realism: { class: 'walk', model, windows: [{ start: 0, values: values(2) }, { start: 2, values: values(3) }, { start: 4, values: values(9) }] },
      issues: null,
    })
    const realism = result.findings[0].trace?.realism

    expect(realism?.windows).toEqual([0, 2])
    expect(realism?.rows.map(row => row.id)).toEqual(FEATURES.map(feature => feature.id).filter(id => id.includes('trunk')))
    expect(realism?.rows[0]).toMatchObject({ value: 2.5, p5: 0.2, p95: 1.8, z: 3 })
    expect(result.findings[1].trace?.realism).toBeNull()
  })
})

describe('partsOfFeature', () => {
  it('finds a body part for every realism feature', () => {
    expect(FEATURES.filter(feature => partsOfFeature(feature.id).length === 0)).toEqual([])
    expect(partsOfFeature('arm.elbowHand')).toEqual(['left-arm', 'right-arm', 'left-hand', 'right-hand'])
    expect(partsOfFeature('head.trunk')).toEqual(['head', 'neck-shoulders', 'trunk'])
  })
})

describe('traceMismatch', () => {
  const trace = (over: { id?: string, seed?: number, gitSha?: string } = {}) => {
    const { trace } = analyticTrace({ seconds: 1, bones: TEST_BONES })
    return { ...trace, source: { ...trace.source, scenario: { ...trace.source.scenario, id: over.id ?? 'walk', seed: over.seed ?? 1 }, gitSha: over.gitSha ?? 'c0ffee00aa' }, rig: { ...trace.rig, assetSha256: TEST_RIG } }
  }

  it('accepts the trace of the scene\'s own run', () => {
    expect(traceMismatch(scene, 'recording', trace())).toBeNull()
    expect(traceMismatch(scene, 'reference', trace({ gitSha: 'captured00', seed: 2 }))).toBeNull()
  })

  it('refuses a trace of another run in the same directory', () => {
    expect(traceMismatch(scene, 'recording', trace({ gitSha: 'deadbeef00', seed: 4 }))).toBe('its trace is of the commit deadbeef0, the seed 4')
    expect(traceMismatch(scene, 'recording', trace({ id: 'idle' }))).toBe('its trace is of the scenario idle')
  })
})

describe('formatFindings', () => {
  const sources = { recording: 'not read', reference: 'not read', tracker: 'not read', readings: [] }

  it('prints each finding with its issue, or that none is open', () => {
    const text = formatFindings(findings([mark(1, { word: 'jerky', note: 'pops on each step' }), mark(2, { part: 'feet' })], { issues: [issue(7, `${KEY}:head`)] }), sources)

    expect(text).toContain(`session ${SECOND}: 2 marks, worst first`)
    expect(text).toContain('1. head at 3.00 s, jerky: "pops on each step"\n   issue: #7 Issue 7 (https://example.com/issues/7)')
    expect(text).toContain(`2. feet at 3.00 s\n   issue: none open; a new one carries the key ${KEY}:feet`)
    expect(text.indexOf('1. head')).toBeLessThan(text.indexOf('2. feet'))
  })

  it('says so when the scene lists no mark', () => {
    expect(formatFindings(findings([]), sources)).toContain('The scene lists no mark, so it has no findings.')
  })
})
