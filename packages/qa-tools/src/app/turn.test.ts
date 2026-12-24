import type { MotionQaEvent, MotionQaEventsResult } from '@proj-airi/stage-shared/motion-scenario'

import { describe, expect, it } from 'vitest'

import { eventGap, EventRingGapError, TurnEvents } from './turn'

function event(seq: number, kind: MotionQaEvent['kind'], phase?: string): MotionQaEvent {
  return { seq, time: seq, kind, payload: phase === undefined ? {} : { phase } }
}

function batch(events: MotionQaEvent[], lastSeq = events.at(-1)?.seq ?? 0, dropped = 0): MotionQaEventsResult {
  return { events, lastSeq, dropped }
}

/** A ring that answers each poll with the next scripted batch, on a clock that only the poll and the pause advance. */
function fakeRing(batches: MotionQaEventsResult[], pollMs = 0) {
  let now = 0
  const polls: { sinceSeq: number, timeoutMs: number, at: number }[] = []
  const pauses: number[] = []
  return {
    polls,
    pauses,
    now: () => now,
    poll: async (sinceSeq: number, timeoutMs: number) => {
      polls.push({ sinceSeq, timeoutMs, at: now })
      now += pollMs
      return batches.shift() ?? batch([], sinceSeq)
    },
    sleep: async (ms: number) => {
      pauses.push(ms)
      now += ms
    },
  }
}

describe('eventGap', () => {
  it('returns the last seen and the first returned sequence when the ring evicted events between them', () => {
    expect(eventGap(batch([event(15, 'act')]), 10)).toEqual({ from: 10, to: 15 })
  })

  it('returns null for a batch that continues the cursor', () => {
    expect(eventGap(batch([event(11, 'act')]), 10)).toBeNull()
  })

  it('returns null for an empty batch', () => {
    expect(eventGap(batch([], 30), 10)).toBeNull()
  })
})

describe('turnEvents', () => {
  it('returns once every expected kind arrived, polling from each batch\'s last sequence', async () => {
    const ring = fakeRing([batch([event(11, 'act')], 12), batch([event(13, 'turn', 'end')])])
    const turn = new TurnEvents(10, ['act', 'turn'])

    await turn.wait({ poll: ring.poll, deadline: 5_000, pauseMs: 100, now: ring.now, sleep: ring.sleep })

    expect(ring.polls.map(poll => poll.sinceSeq)).toEqual([10, 12])
    expect(turn.missing).toEqual([])
    expect(turn.lastSeq).toBe(13)
    expect(turn.events.map(item => item.seq)).toEqual([11, 13])
  })

  it('counts a turn or speech only at its end, and nothing at or before the cursor', async () => {
    const ring = fakeRing([batch([event(10, 'act'), event(11, 'turn', 'start'), event(12, 'tts', 'start')])])
    const turn = new TurnEvents(10, ['act', 'turn', 'tts'])

    await turn.wait({ poll: ring.poll, deadline: 300, pauseMs: 100, now: ring.now, sleep: ring.sleep })

    expect(turn.missing).toEqual(['act', 'turn', 'tts'])
  })

  it('returns at the deadline with the missing kinds and starts no poll at or after it', async () => {
    const ring = fakeRing([], 40)
    const turn = new TurnEvents(10, ['turn'])

    await expect(turn.wait({ poll: ring.poll, deadline: 250, pauseMs: 100, now: ring.now, sleep: ring.sleep })).resolves.toBeUndefined()

    expect(turn.missing).toEqual(['turn'])
    expect(ring.polls.map(poll => poll.at)).toEqual([0, 140])
  })

  it('caps each pause by the time left when its poll started, so the last pause ends past the deadline', async () => {
    const ring = fakeRing([], 40)
    const turn = new TurnEvents(10, ['turn'])

    await turn.wait({ poll: ring.poll, deadline: 250, pauseMs: 100, now: ring.now, sleep: ring.sleep })

    expect(ring.pauses).toEqual([100, 100])
    expect(ring.now()).toBe(280)
  })

  it('gives each poll the time left up to 10 s and caps each pause by the time left', async () => {
    const ring = fakeRing([])
    const turn = new TurnEvents(10, ['turn'])

    await turn.wait({ poll: ring.poll, deadline: 12_100, pauseMs: 250, now: ring.now, sleep: ring.sleep })

    expect(ring.polls[0]).toEqual({ sinceSeq: 10, timeoutMs: 10_000, at: 0 })
    expect(ring.polls[9]).toEqual({ sinceSeq: 10, timeoutMs: 9_850, at: 2_250 })
    expect(ring.polls.at(-1)).toEqual({ sinceSeq: 10, timeoutMs: 100, at: 12_000 })
    expect(ring.pauses[0]).toBe(250)
    expect(ring.pauses.at(-1)).toBe(100)
  })

  it('refuses a gap before recording its batch when asked to', async () => {
    const ring = fakeRing([batch([event(11, 'act')], 11, 0), batch([event(20, 'turn', 'end')], 20, 8)])
    const turn = new TurnEvents(10, ['act', 'turn'])

    await expect(turn.wait({ poll: ring.poll, deadline: 5_000, pauseMs: 100, refuseGap: true, now: ring.now, sleep: ring.sleep })).rejects.toThrow(EventRingGapError)

    expect(turn.events.map(item => item.seq)).toEqual([11])
    expect(turn.lastSeq).toBe(11)
    expect(turn.dropped).toBe(0)
    expect(turn.missing).toEqual(['turn'])
  })

  it('records a gap batch and goes on without the refusal', async () => {
    const ring = fakeRing([batch([event(20, 'turn', 'end')], 20, 8)])
    const turn = new TurnEvents(10, ['turn'])

    await turn.wait({ poll: ring.poll, deadline: 5_000, pauseMs: 100, now: ring.now, sleep: ring.sleep })

    expect(turn.missing).toEqual([])
    expect(turn.dropped).toBe(8)
  })

  it('stops with the signal\'s reason when aborted, and keeps what it recorded', async () => {
    const controller = new AbortController()
    const ring = fakeRing([batch([event(11, 'act')])])
    const turn = new TurnEvents(10, ['act', 'turn'])
    const sleep = async () => controller.abort(new Error('interrupted'))

    await expect(turn.wait({ poll: ring.poll, deadline: 5_000, pauseMs: 100, signal: controller.signal, now: ring.now, sleep })).rejects.toThrow('interrupted')

    expect(turn.events.map(item => item.seq)).toEqual([11])
    expect(turn.missing).toEqual(['turn'])
  })
})
