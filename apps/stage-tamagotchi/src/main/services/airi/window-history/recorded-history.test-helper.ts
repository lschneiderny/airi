import type { WindowHistoryRecord } from '../../../../shared/window-history/recording'
import type { WindowObservation } from './windows'

import { vi } from 'vitest'

import { encodeWindowHistoryRecord, parseWindowHistoryRecord } from '../../../../shared/window-history/recording'
import { WindowHistorySession } from './session'
import { WindowObservations } from './windows'

/** Runs `event` as if the main process had been too busy for `ms` to run a timer. Use it with fake timers. */
export async function afterBusy(ms: number, event: () => unknown): Promise<void> {
  const clock = vi.spyOn(performance, 'now').mockReturnValue(performance.now() + ms)
  try {
    await event()
  }
  finally {
    clock.mockRestore()
  }
}

/** An operation or a movement in short. Numbers count from 1 in each test, because the real ones count on. */
interface Short {
  asked?: number
  ended?: number
  moved?: number | null
  [fact: string]: unknown
}

/** Observes AIRI's windows as a recording does, and gives what a reader of the file gets. */
export class RecordedHistory {
  readonly observations = new WindowObservations(new WindowHistorySession({ stageMode: 'window' }))
  readonly observed: WindowObservation[] = []

  start(): void {
    this.observations.start(observation => this.observed.push(observation))
  }

  records(): WindowHistoryRecord[] {
    return this.observed.map((observation, index) => parseWindowHistoryRecord(JSON.parse(encodeWindowHistoryRecord({ ...observation, seq: index + 1 })))!)
  }

  /** The requests, their ends, and the movements with the operation that they name, in order. */
  operations(): Short[] {
    const numbers = new Map<number, number>()
    const short = (operation: number) => numbers.get(operation) ?? numbers.set(operation, numbers.size + 1).size
    return this.records().flatMap((fact): Short[] => {
      if (fact.type === 'operation-requested')
        return [{ asked: short(fact.operation), action: fact.action, target: fact.target }]
      if (fact.type === 'operation-finished')
        return [{ ended: short(fact.operation), action: fact.action, outcome: fact.outcome, observed: fact.observed, durationMs: fact.durationMs }]
      if (fact.type === 'geometry-changed')
        return [{ moved: fact.operation === null ? null : short(fact.operation), outcome: fact.outcome, to: fact.to.position }]
      return []
    })
  }

  /** The ends alone. */
  ends(): Short[] {
    return this.operations().filter(fact => fact.ended !== undefined)
  }
}
