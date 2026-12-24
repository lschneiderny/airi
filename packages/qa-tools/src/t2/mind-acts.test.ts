import type { MindActivityEvent } from './mind-activity'
import type { MindSession } from './mind-session'

import { describe, expect, it } from 'vitest'

import { mindActs } from './mind-session'

/** Trace samples every half second, as the parameters are kept at their own rate. */
const t = [0, 0.5, 1, 1.5, 2, 2.5, 3]

function session(channels: Record<string, number[]>, anchor: MindSession['anchor'] = null): MindSession {
  return {
    trace: {
      version: 2,
      t,
      channels,
      ranges: {},
      events: [],
      meta: { model: null, driver: 'natural', energy: 0, home: 'product', adapter: { weightMean: 0, bodyWrites: 0, physicsOutputSkips: 0 }, capturedAt: '2026-12-01T00:00:00.000Z', durationSeconds: 3 },
    },
    events: [],
    anchor,
  }
}

const still = session({ ParamAngleX: [0, 0, 0, 0, 0, 0, 0] })

const lookAround: MindActivityEvent[] = [
  { at: 0.9, kind: 'order', intentId: 'intent-1', act: 'look-around', requested: false, seed: 7 },
  { at: 1, kind: 'start', origin: 'autonomous', act: 'look-around', intentId: 'intent-1', seq: 1 },
  { at: 2, kind: 'end', origin: 'autonomous', act: 'look-around', seq: 1, how: 'finished' },
]

describe('mindActs', () => {
  it('pairs each start with its end by sequence and takes the seed from its order', () => {
    const [act] = mindActs(lookAround, 2, still, still, false)

    expect(act).toMatchObject({ act: 'look-around', origin: 'autonomous', seed: 7, start: 1, end: 2, how: 'finished' })
  })

  it('ends an unfinished start at the last trace sample as running, with no seed for a start without an order', () => {
    const events: MindActivityEvent[] = [{ at: 2.5, kind: 'start', origin: 'manual', act: 'peer', intentId: null, seq: 4 }]
    const run = session({ ParamAngleX: [0, 0, 0, 0, 0, 1, 4] })

    const [act] = mindActs(events, 2, run, still, false)

    expect(act).toMatchObject({ act: 'peer', seed: null, start: 2.5, end: null, how: 'running' })
    expect(act.parameters.run).toEqual({ ParamAngleX: 3 })
  })

  it('measures each look parameter\'s peak change from its value at the start, inside the act only, and leaves out parameters the rig lacks', () => {
    const run = session({ ParamAngleX: [9, 9, 5, 8, 3, 100, 100], ParamEyeBallY: [0, 0, 0.25, -0.5, 0.25, 0, 0] })
    const base = session({ ParamAngleX: [0, 0, 1, 1.5, 1, 0, 0] })

    const [act] = mindActs(lookAround, 2, run, base, false)

    expect(act.parameters).toEqual({ run: { ParamAngleX: 3, ParamEyeBallY: 0.75 }, base: { ParamAngleX: 0.5 } })
  })

  it('leaves the head measures null on a rig whose head is not measured', () => {
    const anchor = { x: [0, 0, 0, 3, 0, 0, 0], y: [0, 0, 0, 0, 0, 0, 0] }

    const [act] = mindActs(lookAround, 2, session({}, anchor), session({}, anchor), false)

    expect(act.head).toEqual({ run: null, base: null, deviation: null })
  })

  it('measures the head anchor\'s travel, its excursions and its deviation from the base idle', () => {
    const run = session({}, { x: [0, 0, 0, 3, 0, 0, 0], y: [0, 0, 0, 0, 0, 0, 0] })
    const base = session({}, { x: [0, 0, 0, 0, 0, 0, 0], y: [0, 0, 0, 0, 0, 0, 0] })

    const [act] = mindActs(lookAround, 2, run, base, true)

    expect(act.head).toEqual({ run: { peak: 3, movements: 1, returns: 1 }, base: { peak: 0, movements: 0, returns: 0 }, deviation: 3 })
  })

  it('leaves a session\'s head measure and the deviation null when that session recorded no anchor', () => {
    const run = session({}, { x: [0, 0, 0, 3, 0, 0, 0], y: [0, 0, 0, 0, 0, 0, 0] })

    const [act] = mindActs(lookAround, 2, run, session({}), true)

    expect(act.head.base).toBeNull()
    expect(act.head.deviation).toBeNull()
  })
})
