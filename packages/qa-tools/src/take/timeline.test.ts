import type { TakeEvent, TakeState, TakeStateSample } from './timeline'

import { describe, expect, it } from 'vitest'

import { summarizeTake } from './timeline'

function state(mode: TakeState['performanceMode'], options: { away?: boolean, loaded?: boolean } = {}): TakeState {
  return { modelLoaded: options.loaded ?? true, performanceMode: mode, performance: { away: options.away ?? false } }
}

function samples(from: number, to: number, make: (t: number) => TakeState | null): TakeStateSample[] {
  const rows: TakeStateSample[] = []
  for (let t = from; t < to; t++)
    rows.push({ t, state: make(t) })
  return rows
}

let seq = 0
function idle(t: number, phase: 'start' | 'end', behaviour: string): TakeEvent {
  return { t, seq: ++seq, time: t * 1000, kind: 'idle', payload: { phase, behaviour } }
}
function order(t: number, act: string, requested = false): TakeEvent {
  return { t, seq: ++seq, time: t * 1000, kind: 'mind', payload: { stimulus: 'idle-wake', intents: JSON.stringify([{ channel: 'posture', kind: 'idle-act', act, requested }]) } }
}

describe('summarizeTake', () => {
  it('credits each phase only while the sample shows its own mode', () => {
    const states = samples(0, 20, t => state(t < 12 ? 'watching' : 'idle'))
    const timeline = summarizeTake({ watchSeconds: 10, idleSeconds: 10, states, events: [] })
    expect(timeline.phases[0]).toMatchObject({ phase: 'watching', creditedSeconds: 10 })
    expect(timeline.phases[1]).toMatchObject({ phase: 'idle', creditedSeconds: 8, uncredited: { 'other-mode': 2 } })
  })

  it('never credits away, sleep, a missing sample or an unloaded model', () => {
    const states = samples(0, 20, (t) => {
      if (t === 2)
        return null
      if (t === 4)
        return state('watching', { loaded: false })
      if (t >= 12 && t < 14)
        return state('idle', { away: true })
      return state(t < 10 ? 'watching' : 'idle')
    })
    const events = [idle(15, 'start', 'sleep'), idle(17, 'end', 'sleep')]
    const timeline = summarizeTake({ watchSeconds: 10, idleSeconds: 10, states, events })
    expect(timeline.phases[0]).toMatchObject({ creditedSeconds: 8, uncredited: { 'missing-sample': 1, 'model-not-loaded': 1 } })
    expect(timeline.phases[1]).toMatchObject({ creditedSeconds: 6, uncredited: { away: 2, asleep: 2 } })
  })

  it('credits a sample for two seconds at most and stops at a sleep start inside its interval', () => {
    const states = [{ t: 0, state: state('idle') }, { t: 8, state: state('idle') }]
    const events = [idle(8.25, 'start', 'sleep'), idle(8.75, 'end', 'sleep')]
    const timeline = summarizeTake({ watchSeconds: 0, idleSeconds: 10, states, events })
    expect(timeline.phases[1]).toMatchObject({ creditedSeconds: 3.5, uncredited: { 'missing-sample': 6, 'asleep': 0.5 } })
    // 2.1 + 2 is 4.1 in floating point, but 4.1 - 2.1 is under 2: the expiry must use the cut's own boundary.
    const late = summarizeTake({ watchSeconds: 0, idleSeconds: 10, states: [{ t: 2.1, state: state('idle') }], events: [] })
    expect(late.phases[1].creditedSeconds).toBeCloseTo(2)
  })

  it('adds up the frontmost app per phase, so another session in front shows', () => {
    const own = { exeName: 'Electron.app', busy: null, ownProcess: true }
    const other = { ...own, ownProcess: false }
    const states = samples(0, 10, t => ({ ...state('watching'), foreground: t < 7 ? own : other }))
    const timeline = summarizeTake({ watchSeconds: 10, idleSeconds: 0, states, events: [] })
    expect(timeline.phases[0].foreground).toEqual({ 'Electron.app (own)': 7, 'Electron.app (other)': 3 })
  })

  it('tells autonomous starts from requested and unordered ones and counts A-B-A repeats among the autonomous', () => {
    const states = samples(0, 100, () => state('idle'))
    const events = [
      order(10, 'peer'),
      idle(10.2, 'start', 'peer'),
      idle(16, 'end', 'peer'),
      order(20, 'look-up', true),
      idle(20.1, 'start', 'look-up'),
      idle(25, 'end', 'look-up'),
      idle(30, 'start', 'nod'),
      order(40, 'check-in'),
      idle(40.1, 'start', 'check-in'),
      order(60, 'peer'),
      idle(60.1, 'start', 'peer'),
    ]
    const timeline = summarizeTake({ watchSeconds: 0, idleSeconds: 100, states, events })
    expect(timeline.acts.map(act => [act.behaviour, act.order, act.endT])).toEqual([
      ['peer', 'autonomous', 16],
      ['look-up', 'requested', 25],
      ['nod', 'unordered', null],
      ['check-in', 'autonomous', null],
      ['peer', 'autonomous', null],
    ])
    expect(timeline.phases[1]).toMatchObject({ autonomousStarts: 3, distinctAutonomous: 2, shortRepeats: 1 })
  })
})
