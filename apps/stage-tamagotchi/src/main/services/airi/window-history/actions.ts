import type { WindowHistoryBodyRecord } from '../../../../shared/window-history/recording'
import type { ReadDestination, UiAction, UiActionRequest } from '../../../windows/shared/ui-action'
import type { WindowHistoryInstant } from './session'

import { millisecondsInSecond } from 'date-fns/constants'

import { windowIdentityOf } from '../../../windows/shared/identity'

type ActionRecord = Extract<WindowHistoryBodyRecord, { type: 'action' }>

interface Tracked extends Pick<ActionRecord, 'action' | 'window'> {
  read: UiActionRequest['read']
  askedAtMs: number
  /** On the clock of `now`, and `Infinity` until the owner did its part. A busy main process runs `timer` later. */
  expiresAtMs: number
  timer: NodeJS.Timeout | undefined
}

/** How long the result has to show after the owner did its part. */
const DEADLINE_MS = millisecondsInSecond

/**
 * Follows what the user asked AIRI for until a reading shows it, or until the time is up.
 *
 * It never polls: it reads when the owner did its part, whenever `update` says that something changed, and at the end of
 * the time.
 */
export class UiActions {
  readonly #current = new Map<ActionRecord['action'], Tracked>()

  constructor(private readonly options: {
    now: () => WindowHistoryInstant
    destinationOf: ReadDestination
    report: (record: Omit<ActionRecord, 'seq'>) => void
  }) {}

  begin({ action, asked, read }: UiActionRequest): UiAction {
    const previous = this.#current.get(action)
    if (previous)
      this.#end(previous, 'superseded')
    const tracked: Tracked = {
      action,
      window: asked.by && windowIdentityOf(asked.by),
      read,
      askedAtMs: this.#nowMs(),
      expiresAtMs: Infinity,
      timer: undefined,
    }
    this.#current.set(action, tracked)
    const whileCurrent = (change: () => void) => () => {
      if (this.#isCurrent(tracked))
        change()
    }
    return {
      applied: whileCurrent(() => {
        this.#expireIn(tracked, DEADLINE_MS)
        this.#check(tracked)
      }),
      check: whileCurrent(() => this.#check(tracked)),
      extend: deadlineMs => whileCurrent(() => {
        if (tracked.expiresAtMs !== Infinity && !this.#expireIfLate(tracked))
          this.#expireIn(tracked, deadlineMs)
      })(),
      failed: whileCurrent(() => this.#finish(tracked, 'failed')),
      end: outcome => whileCurrent(() => this.#end(tracked, outcome))(),
    }
  }

  /** Reads the result of every action again. Call it whenever a window or its page changed. */
  update(): void {
    for (const tracked of this.#current.values())
      this.#check(tracked)
  }

  /** Reports every action under way as cancelled. */
  cut(): void {
    for (const tracked of this.#current.values())
      this.#end(tracked, 'cancelled')
  }

  /** Forgets every action under way without a report. */
  dispose(): void {
    for (const { timer } of this.#current.values())
      clearTimeout(timer)
    this.#current.clear()
  }

  #nowMs(): number {
    return this.options.now().elapsedMs
  }

  #isCurrent(tracked: Tracked): boolean {
    return this.#current.get(tracked.action) === tracked
  }

  #expireIn(tracked: Tracked, deadlineMs: number): void {
    clearTimeout(tracked.timer)
    tracked.expiresAtMs = this.#nowMs() + deadlineMs
    tracked.timer = setTimeout(() => {
      this.#check(tracked)
      if (this.#isCurrent(tracked))
        this.#expire(tracked)
    }, deadlineMs)
  }

  #check(tracked: Tracked): void {
    if (tracked.expiresAtMs === Infinity || this.#expireIfLate(tracked))
      return
    if (tracked.read(this.options.destinationOf) === true)
      this.#finish(tracked, 'succeeded')
  }

  /** The time is up. A result that shows only now says nothing about whether it came in time. */
  #expire(tracked: Tracked): void {
    this.#finish(tracked, tracked.read(this.options.destinationOf) === false ? 'timed-out' : 'unverifiable')
  }

  /** Returns whether the time was up already, for whatever a busy main process handles before the timer. */
  #expireIfLate(tracked: Tracked): boolean {
    if (this.#nowMs() <= tracked.expiresAtMs)
      return false
    this.#expire(tracked)
    return true
  }

  #end(tracked: Tracked, outcome: 'cancelled' | 'superseded'): void {
    if (!this.#expireIfLate(tracked))
      this.#finish(tracked, outcome)
  }

  #finish(tracked: Tracked, outcome: ActionRecord['outcome']): void {
    clearTimeout(tracked.timer)
    this.#current.delete(tracked.action)
    const now = this.options.now()
    this.options.report({
      type: 'action',
      ...now,
      window: tracked.window,
      action: tracked.action,
      outcome,
      durationMs: Math.max(0, now.elapsedMs - tracked.askedAtMs),
      operation: null,
    })
  }
}
