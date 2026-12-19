import type { MotionQaEvent, MotionQaEventsResult } from '@proj-airi/stage-shared/motion-scenario'

import { describe, expect, it } from 'vitest'

import { formatBenchActs, observeBenchActs } from './acts'

const START_MS = 1_000_000
const END_MS = START_MS + 120_000

let seq = 0
function idle(seconds: number, phase: 'start' | 'end', behaviour: string): MotionQaEvent {
  return { seq: ++seq, time: START_MS + seconds * 1000, kind: 'idle', payload: { phase, behaviour } }
}
function order(seconds: number, act: string): MotionQaEvent {
  return { seq: ++seq, time: START_MS + seconds * 1000, kind: 'mind', payload: { stimulus: 'idle-wake', intents: JSON.stringify([{ channel: 'posture', kind: 'idle-act', act, requested: false }]) } }
}
function ring(events: MotionQaEvent[], options: { lastSeq?: number, dropped?: number } = {}): MotionQaEventsResult {
  return { events, lastSeq: options.lastSeq ?? events.at(-1)?.seq ?? 0, dropped: options.dropped ?? 0 }
}
const idleState = { performanceMode: 'idle', performance: { away: false }, idleActivities: true, modelLoaded: true }

describe('observeBenchActs', () => {
  it('reports acts that overlap the span, with those running at either end', () => {
    seq = 0
    // Read before the span (it starts at 0 s): one act still running from the settle.
    const before = ring([order(-12, 'zone-out'), idle(-12, 'start', 'zone-out')])
    // Read after the span, the whole ring: its end, an act inside, and one still running at 120 s.
    const after = ring([...before.events, idle(5, 'end', 'zone-out'), order(30, 'peer'), idle(30.2, 'start', 'peer'), idle(36, 'end', 'peer'), idle(110, 'start', 'look-around'), idle(124, 'end', 'look-around')])
    const observation = observeBenchActs({ startMs: START_MS, endMs: END_MS, before, after, stateBefore: idleState, stateAfter: idleState })

    expect(observation.coverage).toBe('observed')
    expect(observation.acts).toEqual([
      { behaviour: 'zone-out', order: 'autonomous', startSeconds: -12, endSeconds: 5, runningAtStart: true, runningAtEnd: false, measuredSeconds: 5 },
      { behaviour: 'peer', order: 'autonomous', startSeconds: 30.2, endSeconds: 36, runningAtStart: false, runningAtEnd: false, measuredSeconds: 5.8 },
      { behaviour: 'look-around', order: 'unordered', startSeconds: 110, endSeconds: 124, runningAtStart: false, runningAtEnd: true, measuredSeconds: 10 },
    ])
    expect(observation.starts).toBe(2)
    expect(observation.actSeconds).toBeCloseTo(20.8)
    expect(observation.quiet).toEqual([{ from: 5, to: 30.2 }, { from: 36, to: 110 }])
  })

  it('leaves out acts that ended before the span or started after it', () => {
    seq = 0
    const before = ring([idle(-30, 'start', 'stretch'), idle(-20, 'end', 'stretch')])
    const after = ring([idle(121, 'start', 'peer')])
    const observation = observeBenchActs({ startMs: START_MS, endMs: END_MS, before, after, stateBefore: idleState, stateAfter: idleState })
    expect(observation).toMatchObject({ coverage: 'observed', acts: [], starts: 0, actSeconds: 0, quiet: [{ from: 0, to: 120 }] })
    expect(formatBenchActs(observation)).toBe('acts observed: none ran in the 120 s span; mode idle to idle')
  })

  it('reports a failed read as missing, never as an empty span', () => {
    seq = 0
    const observation = observeBenchActs({ startMs: START_MS, endMs: END_MS, before: ring([]), after: null, stateBefore: idleState, stateAfter: null })
    expect(observation).toMatchObject({ coverage: 'missing', gaps: ['the event read after the span failed'], acts: [] })
    expect(formatBenchActs(observation)).toBe('acts missing (the event read after the span failed); mode idle to unknown')
  })

  it('marks events lost to the ring as incomplete and keeps an end whose start was evicted', () => {
    seq = 40
    const before = ring([idle(-1, 'end', 'peer')], { lastSeq: 41, dropped: 40 })
    // Seq 42 was evicted before the after-read.
    seq = 42
    const after = ring([idle(50, 'end', 'stretch')], { lastSeq: 43, dropped: 41 })
    const observation = observeBenchActs({ startMs: START_MS, endMs: END_MS, before, after, stateBefore: idleState, stateAfter: idleState })
    expect(observation.coverage).toBe('incomplete')
    expect(observation.gaps).toHaveLength(2)
    expect(observation.acts).toEqual([
      { behaviour: 'stretch', order: 'unordered', startSeconds: null, endSeconds: 50, runningAtStart: null, runningAtEnd: false, measuredSeconds: null },
    ])
    expect(observation).toMatchObject({ starts: 0, actSeconds: null, quiet: null })
  })

  it('never stretches an act whose end may have been evicted to the end of the span', () => {
    seq = 0
    const before = ring([idle(-3, 'start', 'peer')])
    // The peer end at about 5 s was evicted; nothing of the span survived.
    const after = ring([], { lastSeq: before.lastSeq + 600, dropped: 600 })
    const observation = observeBenchActs({ startMs: START_MS, endMs: END_MS, before, after, stateBefore: idleState, stateAfter: idleState })
    expect(observation.coverage).toBe('incomplete')
    expect(observation.acts).toEqual([
      { behaviour: 'peer', order: 'unordered', startSeconds: -3, endSeconds: null, runningAtStart: true, runningAtEnd: null, measuredSeconds: null },
    ])
    expect(formatBenchActs(observation)).toMatch(/^acts incomplete \(.*\): 0 started in the 120 s span: peer unordered running at start, end unread; mode idle to idle$/)
  })

  it('pairs each side of an eviction gap on its own', () => {
    seq = 0
    const before = ring([idle(-3, 'start', 'peer')])
    // The first peer's end and the second peer's start were evicted; only the second end survived.
    seq = before.lastSeq + 600
    const after = ring([idle(80, 'end', 'peer')], { dropped: 600 })
    const observation = observeBenchActs({ startMs: START_MS, endMs: END_MS, before, after, stateBefore: idleState, stateAfter: idleState })
    expect(observation.acts.map(act => [act.startSeconds, act.endSeconds, act.runningAtStart, act.runningAtEnd])).toEqual([
      [null, 80, null, false],
      [-3, null, true, null],
    ])
  })

  it('reports a reloaded page as missing', () => {
    seq = 100
    const before = ring([idle(-3, 'start', 'sleep')])
    seq = 0
    const after = ring([idle(30, 'start', 'peer')])
    const observation = observeBenchActs({ startMs: START_MS, endMs: END_MS, before, after, stateBefore: idleState, stateAfter: idleState })
    expect(observation).toMatchObject({ coverage: 'missing', acts: [] })
  })

  it('reports a reload whose new ring passed the old cursor as missing', () => {
    seq = 0
    const before = ring([idle(-3, 'start', 'peer')])
    seq = 0
    // The new page's own seq 1 and 2: the first read's seq 1 is gone, though nothing was evicted.
    const after = ring([idle(20, 'start', 'stretch'), idle(30, 'end', 'peer')])
    const observation = observeBenchActs({ startMs: START_MS, endMs: END_MS, before, after, stateBefore: idleState, stateAfter: idleState })
    expect(observation).toMatchObject({ coverage: 'missing', acts: [] })
  })

  it('counts an act stamped at the first millisecond of the span as a start', () => {
    seq = 0
    const observation = observeBenchActs({ startMs: START_MS, endMs: END_MS, before: ring([]), after: ring([idle(0, 'start', 'peer'), idle(4, 'end', 'peer')]), stateBefore: idleState, stateAfter: idleState })
    expect(observation.acts[0]).toMatchObject({ runningAtStart: false, measuredSeconds: 4 })
    expect(observation.starts).toBe(1)
  })

  it('reads the state of a commit whose contract differs as far as it can', () => {
    seq = 0
    const observation = observeBenchActs({ startMs: START_MS, endMs: END_MS, before: ring([]), after: ring([]), stateBefore: { performanceMode: 'watching' }, stateAfter: 'garbled' })
    expect(observation.state).toEqual({ atStart: { performanceMode: 'watching', away: null, idleActivities: null, modelLoaded: null }, atEnd: null })
    expect(formatBenchActs(observation)).toBe('acts observed: none ran in the 120 s span; mode watching to unknown, idle activities unknown')
  })
})
