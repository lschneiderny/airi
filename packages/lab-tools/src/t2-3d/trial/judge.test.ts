import type { TrialSummary } from './judge'
import type { ReversalOutcome, ReversalReading } from './reversal'

import { describe, expect, it } from 'vitest'

import { judgeTrial } from './judge'

type Body = TrialSummary['bodies'][number]
type Speech = NonNullable<TrialSummary['speech']>
type Beat = Speech['beats'][number]

/** A body exactly at each of its five limits, with no act and no wave. */
function body(overrides: Partial<Body> = {}): Body {
  return {
    format: 'vrm',
    contact: { maxDrift: 0.01, maxHeight: 0.01 },
    maxReachError: 0.01,
    root: { maxSpeed: 3 },
    arrivalError: 0.2,
    acting: { frames: 0, frontMargin: 0, profileMargin: 0 },
    viewer: { frames: 0, faceMargin: 0 },
    ...overrides,
  }
}

function reading(outcome: ReversalOutcome): ReversalReading & { format: string } {
  return { format: 'vrm', outcome, free: 'right', support: 'left', lift: 125, landing: 150, supportPivot: 'flat', freeTravel: 0.1, landingLead: 0, speedAtCue: 1, speedAtLanding: 0, checked: 150, nextLift: 200, heading: 160, unanchored: null }
}

const beat: Beat = { withdrawn: false, offset: 1 / 60, fresh: true, order: 'hips, ribs, hand' }

/** A scene with no look, no speech and no reversal. */
const PLAIN: TrialSummary = {
  bodies: [body()],
  attention: { looks: [], routeDeviation: null, footingChanges: null },
  speech: null,
  reversal: null,
}

/** Every optional group, each at its limit. */
const FULL: TrialSummary = {
  bodies: [body({ acting: { frames: 10, frontMargin: 0, profileMargin: 0 }, viewer: { frames: 5, faceMargin: 0 } })],
  attention: { looks: [{ eyesOnset: 0.1, headOnset: 0.3 }], routeDeviation: 1e-9, footingChanges: 0 },
  speech: { lead: 0.15, beats: [beat], afterStop: 0 },
  reversal: { frame: 120, delivered: 120, bodies: [reading('brake')] },
}

function failures(summary: TrialSummary) {
  return judgeTrial(summary).filter(check => !check.pass).map(({ name, value }) => ({ name, value }))
}

describe('judgeTrial', () => {
  it('passes a body exactly at each limit, with only the five body checks for a plain scene', () => {
    expect(judgeTrial(PLAIN)).toEqual([
      { name: 'vrm contact drift', value: 0.01, limit: 0.01, pass: true },
      { name: 'vrm contact height', value: 0.01, limit: 0.01, pass: true },
      { name: 'vrm reach error', value: 0.01, limit: 0.01, pass: true },
      { name: 'vrm root speed', value: 3, limit: 3, pass: true },
      { name: 'vrm arrival error', value: 0.2, limit: 0.2, pass: true },
    ])
  })

  it.each<[string, Partial<Body>, number]>([
    ['vrm contact drift', { contact: { maxDrift: 0.0100001, maxHeight: 0.01 } }, 0.01],
    ['vrm contact height', { contact: { maxDrift: 0.01, maxHeight: 0.0100001 } }, 0.01],
    ['vrm reach error', { maxReachError: 0.0100001 }, 0.01],
    ['vrm root speed', { root: { maxSpeed: 3.0000001 } }, 3],
    ['vrm arrival error', { arrivalError: 0.2000001 }, 0.2],
  ])('fails %s just over its limit, judged before the value is rounded', (name, overrides, shown) => {
    const checks = judgeTrial({ ...PLAIN, bodies: [body(overrides)] })

    expect(checks.filter(check => !check.pass).map(check => check.name)).toEqual([name])
    expect(checks.find(check => check.name === name)!.value).toBe(shown)
  })

  it('adds each optional group only with its data, 17 kinds in all, each passing at its limit', () => {
    expect(judgeTrial(FULL).map(check => [check.name, check.pass])).toEqual([
      ['vrm contact drift', true],
      ['vrm contact height', true],
      ['vrm reach error', true],
      ['vrm root speed', true],
      ['vrm arrival error', true],
      ['vrm forearm inside head front on', true],
      ['vrm forearm inside head in profile', true],
      ['vrm waving hand over the face seen by the person waved to', true],
      ['route changed by a glance', true],
      ['footing changed by a glance', true],
      ['head turned before the eyes', true],
      ['speech lead-in over the limit', true],
      ['beat stroke off its stress', true],
      ['beat from rest whose hand leads the hips or ribs', true],
      ['beat after speech stopped', true],
      ['vrm stride toward the discarded goal', true],
      ['reversal delivered off its update', true],
    ])
  })

  it.each<[string, TrialSummary, { name: string, value: number }]>([
    ['a forearm inside the head front on', { ...FULL, bodies: [body({ acting: { frames: 10, frontMargin: -0.002, profileMargin: 0 }, viewer: { frames: 5, faceMargin: 0 } })] }, { name: 'vrm forearm inside head front on', value: 0.002 }],
    ['a forearm inside the head in profile', { ...FULL, bodies: [body({ acting: { frames: 10, frontMargin: 0, profileMargin: -0.002 }, viewer: { frames: 5, faceMargin: 0 } })] }, { name: 'vrm forearm inside head in profile', value: 0.002 }],
    ['a waving hand over the face', { ...FULL, bodies: [body({ acting: { frames: 10, frontMargin: 0, profileMargin: 0 }, viewer: { frames: 5, faceMargin: -0.002 } })] }, { name: 'vrm waving hand over the face seen by the person waved to', value: 0.002 }],
    ['a glance that moves the route', { ...FULL, attention: { ...FULL.attention, routeDeviation: 2e-9 } }, { name: 'route changed by a glance', value: 0 }],
    ['a glance that changes the footing', { ...FULL, attention: { ...FULL.attention, footingChanges: 1 } }, { name: 'footing changed by a glance', value: 1 }],
    ['a head that turns with the eyes', { ...FULL, attention: { ...FULL.attention, looks: [{ eyesOnset: 0.2, headOnset: 0.2 }] } }, { name: 'head turned before the eyes', value: 1 }],
    ['eyes that never turn', { ...FULL, attention: { ...FULL.attention, looks: [{ eyesOnset: null, headOnset: null }] } }, { name: 'head turned before the eyes', value: 1 }],
    ['a lead-in over the limit', { ...FULL, speech: { ...FULL.speech!, lead: 0.16 } }, { name: 'speech lead-in over the limit', value: 0.01 }],
    ['a stroke a frame and a bit off', { ...FULL, speech: { ...FULL.speech!, beats: [{ ...beat, offset: -0.01712 }] } }, { name: 'beat stroke off its stress', value: 0.0171 }],
    ['a fresh beat out of order', { ...FULL, speech: { ...FULL.speech!, beats: [{ ...beat, order: 'out of order' }] } }, { name: 'beat from rest whose hand leads the hips or ribs', value: 1 }],
    ['a beat after speech stopped', { ...FULL, speech: { ...FULL.speech!, afterStop: 2 } }, { name: 'beat after speech stopped', value: 2 }],
    ['a stride on toward the old goal', { ...FULL, reversal: { ...FULL.reversal!, bodies: [reading('extra-stride')] } }, { name: 'vrm stride toward the discarded goal', value: 1 }],
    ['a reversal delivered an update late', { ...FULL, reversal: { ...FULL.reversal!, delivered: 121 } }, { name: 'reversal delivered off its update', value: 1 }],
    ['a reversal never delivered', { ...FULL, reversal: { ...FULL.reversal!, delivered: null } }, { name: 'reversal delivered off its update', value: 1 }],
  ])('fails %s', (_, summary, failure) => {
    expect(failures(summary)).toEqual([failure])
  })

  it('passes a beat out of order that was not fresh or was withdrawn', () => {
    const beats: Beat[] = [{ ...beat, fresh: false, order: 'out of order' }, { withdrawn: true, offset: null, fresh: true, order: 'out of order' }]

    expect(failures({ ...FULL, speech: { ...FULL.speech!, beats } })).toEqual([])
  })

  it('fails a beat that kept its stress but never struck it, with an infinite offset', () => {
    expect(failures({ ...FULL, speech: { ...FULL.speech!, beats: [beat, { ...beat, offset: null }] } })).toEqual([{ name: 'beat stroke off its stress', value: Infinity }])
  })
})
