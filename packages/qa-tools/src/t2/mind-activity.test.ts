import type { MindStep } from '@proj-airi/character-mind'
import type { IdleBehaviourKind } from '@proj-airi/motion-driver-natural/idle-activities'

import type { MindActivityEvent, PacingInputs } from './mind-activity'

import { describe, expect, it } from 'vitest'

import { countShortRepeats, LIVE2D_NEUTRAL_DRIVE, MindActivityLog, pacingMismatch, summarizePacing } from './mind-activity'

const inputs: PacingInputs = { seeds: [1], minutes: 10, hz: 60, modes: ['idle', 'watching'], drive: LIVE2D_NEUTRAL_DRIVE, rig: 'rig.model3.json' }

let seq = 0
/** An autonomous act from `at` to `end`; `how` other than finished is an interruption. */
function act(kind: IdleBehaviourKind, at: number, end: number, how: 'finished' | 'released' = 'finished', origin: 'autonomous' | 'manual' = 'autonomous'): MindActivityEvent[] {
  seq++
  return [
    { at, kind: 'start', origin, act: kind, intentId: `${seq}`, seq },
    { at: end, kind: 'end', origin, act: kind, seq, how },
  ]
}

describe('countShortRepeats', () => {
  it('counts each overlapping A-B-A once and ignores A-A-A', () => {
    expect(countShortRepeats(['peer', 'check-in', 'peer', 'check-in', 'peer'])).toBe(3)
    expect(countShortRepeats(['peer', 'peer', 'peer'])).toBe(0)
    expect(countShortRepeats(['peer', 'check-in'])).toBe(0)
  })
})

describe('summarizePacing', () => {
  it('counts interrupted starts, skips refusals and manual starts, and divides repeats by every autonomous start', () => {
    const events: MindActivityEvent[] = [
      { at: 0, kind: 'mode', mode: 'idle' },
      ...act('peer', 10, 15),
      { at: 30, kind: 'refused', origin: 'autonomous', act: 'zone-out', intentId: 'r' },
      ...act('check-in', 40, 42, 'released'),
      ...act('look-around', 50, 55, 'finished', 'manual'),
      ...act('peer', 70, 75),
    ]
    const idle = summarizePacing([{ seed: 1, durationSeconds: 100, events }], inputs).modes.idle!

    expect(idle.autonomousStarts).toBe(3)
    expect(idle.meanDistinctPerSpan).toBe(2)
    expect(idle.interruptedStarts).toBe(1)
    expect(idle.refusals).toBe(1)
    expect(idle.manualStarts).toBe(1)
    // The manual look-around does not break peer, check-in, peer.
    expect(idle.repeats).toEqual({ count: 1, starts: 3, share: 1 / 3 })
    // From 0 to 10, 15 to 40, and the manual act's end at 55 to 70; the wait open at 75 is censored.
    expect(idle.waits).toMatchObject({ n: 3, censored: 1, p50: 15, max: 25 })
  })

  it('resets history at a mode change and at each session, and keeps empty sessions in the means', () => {
    const first: MindActivityEvent[] = [
      ...act('peer', 10, 12),
      ...act('check-in', 20, 22),
      { at: 25, kind: 'mode', mode: 'watching' },
      ...act('peer', 30, 32),
    ]
    const second: MindActivityEvent[] = [...act('peer', 5, 7)]
    const report = summarizePacing([
      { seed: 1, durationSeconds: 60, events: first },
      { seed: 2, durationSeconds: 60, events: second },
      { seed: 3, durationSeconds: 60, events: [] },
    ], inputs)

    expect(report.modes.idle).toMatchObject({ spans: 3, emptySpans: 1, autonomousStarts: 3, repeats: { count: 0 } })
    expect(report.modes.idle!.meanStartsPerSpan).toBe(1)
    expect(report.modes.idle!.meanDistinctPerSpan).toBe(1)
    expect(report.modes.watching).toMatchObject({ spans: 1, autonomousStarts: 1, repeats: { count: 0, starts: 1, share: 0 } })
  })

  it('reports no share and no waits when a mode has no start', () => {
    const watching = summarizePacing([{ seed: 1, durationSeconds: 60, events: [{ at: 0, kind: 'mode', mode: 'watching' }] }], inputs).modes.watching!

    expect(watching.repeats).toEqual({ count: 0, starts: 0, share: null })
    expect(watching.waits).toMatchObject({ n: 0, censored: 1, mean: null, p90: null })
    expect(watching.meanStartsPerSpan).toBe(0)
  })
})

describe('mindActivityLog', () => {
  const step = (intents: MindStep['intents'], refusals: MindStep['refusals'] = []) => ({ intents, refusals })

  it('tells autonomous orders, manual requests, cue starts and refusals apart', () => {
    const log = new MindActivityLog()
    log.step(step([
      { id: 'a', cause: 1, channel: 'posture', kind: 'idle-act', act: 'peer', seed: 1, requested: false },
      { id: 'm', cause: 2, channel: 'posture', kind: 'idle-act', act: 'look-around', seed: 2, requested: true },
    ]), 1)
    log.step(step([], [{ cause: 3, kind: 'idle-act', reason: 'undeclared' }]), 1.5)
    log.reports([
      { kind: 'started', intentId: 'a', seq: 1, act: 'peer' },
      { kind: 'started', intentId: 'm', seq: 2, act: 'look-around' },
      { kind: 'ended', seq: 1, act: 'peer', how: 'released' },
      { kind: 'started', intentId: null, seq: 3, act: 'about-to-speak' },
      { kind: 'refused', intentId: 'm', reason: 'busy' },
    ], 2)

    expect(log.events.map(event => [event.kind, 'origin' in event ? event.origin : null])).toEqual([
      ['order', null],
      ['order', null],
      ['declined', null],
      ['start', 'autonomous'],
      ['start', 'manual'],
      ['end', 'autonomous'],
      ['start', 'cue'],
      ['refused', 'manual'],
    ])
  })
})

describe('pacingMismatch', () => {
  it('names the inputs that differ', () => {
    expect(pacingMismatch(inputs, { ...inputs })).toBeNull()
    expect(pacingMismatch(inputs, { ...inputs, seeds: [1, 2], hz: 30 })).toBe('inputs differ in seeds, hz')
  })
})
