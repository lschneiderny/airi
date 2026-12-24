import type { MotionQaEvent, MotionQaEventsResult } from '@proj-airi/stage-shared/motion-scenario'

import { setTimeout } from 'node:timers/promises'

import { matchExpectations } from './summary'

type EventKind = MotionQaEvent['kind']

/** The longest one poll waits for the bridge, so a hung call fails well before a long turn budget runs out. */
const pollTimeoutMs = 10_000

/**
 * Whether the ring evicted events between two polls: the batch's first sequence is above `lastSeq + 1`. The events
 * after `from` and before `to` are lost. Null when the batch continues the cursor or is empty.
 */
export function eventGap(result: MotionQaEventsResult, lastSeq: number): { from: number, to: number } | null {
  const first = result.events[0]
  return first && first.seq > lastSeq + 1 ? { from: lastSeq, to: first.seq } : null
}

export class EventRingGapError extends Error {
  constructor() {
    super('Event log overflowed between polls; diagnostics are incomplete')
    this.name = 'EventRingGapError'
  }
}

export interface TurnWaitOptions {
  /** Reads the ring after `sinceSeq`. The caller wraps the bridge call in its own exit and abort guards. */
  poll: (sinceSeq: number, timeoutMs: number) => Promise<MotionQaEventsResult>
  /** Epoch milliseconds. No poll starts at or after it. */
  deadline: number
  /** The pause between polls while kinds are missing, capped by the time left when the poll started. */
  pauseMs: number
  signal?: AbortSignal
  /** Throw `EventRingGapError` on a gap, before the batch is recorded. Without it the wait records the batch and goes on. */
  refuseGap?: boolean
  now?: () => number
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>
}

/**
 * The events of one chat turn after the cursor `sinceSeq`, and the expected kinds still missing. The fields stay
 * readable after `wait` throws, so a caller can record a partial turn.
 */
export class TurnEvents {
  readonly events: MotionQaEvent[] = []
  lastSeq: number
  /** The ring's total evictions at the last recorded poll. */
  dropped = 0
  missing: EventKind[]

  constructor(readonly sinceSeq: number, readonly expected: readonly EventKind[]) {
    this.lastSeq = sinceSeq
    this.missing = matchExpectations(this.events, expected, sinceSeq)
  }

  /**
   * Polls until every expected kind arrived or the deadline passed. It never throws for missing kinds: each caller
   * decides what a turn that ran out of time means.
   */
  async wait(options: TurnWaitOptions): Promise<void> {
    const { poll, deadline, pauseMs, signal, refuseGap = false, now = () => Date.now(), sleep = pause } = options
    while (this.missing.length) {
      signal?.throwIfAborted()
      const left = deadline - now()
      if (left <= 0)
        return
      const result = await poll(this.lastSeq, Math.min(left, pollTimeoutMs))
      if (refuseGap && eventGap(result, this.lastSeq))
        throw new EventRingGapError()
      this.events.push(...result.events)
      this.lastSeq = result.lastSeq
      this.dropped = result.dropped
      this.missing = matchExpectations(this.events, this.expected, this.sinceSeq)
      // Capped by the time left when the poll started, as the callers' own loops did: once less than `pauseMs` is
      // left, the pause ends past the deadline and no further poll starts.
      if (this.missing.length)
        await sleep(Math.min(pauseMs, left), signal)
    }
  }
}

async function pause(ms: number, signal?: AbortSignal): Promise<void> {
  await setTimeout(ms, undefined, { signal })
}
