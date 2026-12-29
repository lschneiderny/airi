import type { Destination, WindowHistoryBodyRecord } from '../../../shared/window-history/recording'

type ActionRecord = Extract<WindowHistoryBodyRecord, { type: 'action' }>

/** Where a window is, as its own page last said. `unavailable` while no page said so. */
export type ReadDestination = (window: object) => Destination | 'unavailable'

/** Who asked for something: a window, for what the user pressed in it, or `null` for the tray. */
export interface Asked {
  by: object | null
}

export interface UiActionRequest {
  action: ActionRecord['action']
  asked: Asked
  /** Reads whether the result shows now. `null` while nobody can tell. */
  read: (destinationOf: ReadDestination) => boolean | null
}

/**
 * What the owner of an action tells about it. Nothing here makes it a success: only a reading does. Every call after its
 * end does nothing.
 */
export interface UiAction {
  /** The owner did its part, such as loading a window. A reading counts from now on, and the time limit starts. */
  applied: () => void
  /** Something changed that no event of a window tells, so read again. */
  check: () => void
  /** The result comes in steps, and the next one needs this many milliseconds from now on. */
  extend: (deadlineMs: number) => void
  /** The owner could not do its part. */
  failed: () => void
  /** The owner gave it up, or the user asked for the opposite. */
  end: (outcome: 'cancelled' | 'superseded') => void
}

type Observer = (request: UiActionRequest) => UiAction

const unobserved: UiAction = { applied() {}, check() {}, extend() {}, failed() {}, end() {} }

let observer: Observer | undefined

/**
 * Tells window history that the user asked for something, such as the settings. It does nothing by itself, and without a
 * recording it is not even kept. A newer action of the same kind supersedes this one. Call it where the request arrives,
 * and never for what AIRI does unasked.
 */
export function beginUiAction(request: UiActionRequest): UiAction {
  return observer?.(request) ?? unobserved
}

/** Returns the function that stops it. There is one observer at a time. */
export function observeUiActions(next: Observer): () => void {
  observer = next
  return () => {
    if (observer === next)
      observer = undefined
  }
}
