import type { WindowHistoryBodyRecord } from '../../../../shared/window-history/recording'

import { isEqual } from 'es-toolkit'

type GeometryChange = Extract<WindowHistoryBodyRecord, { type: 'geometry-changed' }>
export type WindowGeometry = GeometryChange['to']
export type WindowMovementSummary = Pick<GeometryChange, 'cause' | 'from' | 'to' | 'endedBy' | 'outcome' | 'durationMs' | 'operation'>

interface WindowMovementOptions {
  read: () => WindowGeometry
  /** Milliseconds from a clock that never moves back. */
  elapsedMs: () => number
  /** Whether a compositor reports the last places only after AIRI's own gesture has ended. */
  reportsLate: () => boolean
  report: (summary: WindowMovementSummary) => void
}

/** A movement without an end signal ends when neither a change nor a step of its cause came for this long. */
export const MOVEMENT_QUIET_MS = 250

/**
 * Sums up every drag, resize and animation of one window as its first and its last geometry. It keeps no step in
 * between, so a history never holds the path of a pointer.
 *
 * A withdrawn position ends the movement at once. Otherwise, a position that comes back within the quiet time would
 * hide that nobody could vouch for the window meanwhile.
 */
export class WindowMovement {
  #last: WindowGeometry
  #open: { cause: GeometryChange['cause'], from: WindowGeometry, startedMs: number, changed: boolean, signaled: boolean, operation: number | null } | undefined
  /** The operation that moves the window now. */
  #operation: number | null = null
  #timer: NodeJS.Timeout | undefined

  constructor(private readonly options: WindowMovementOptions) {
    this.#last = options.read()
  }

  /** Reads the geometry again. Call it whenever it can have changed. */
  update(): void {
    const next = this.options.read()
    if (isEqual(next, this.#last))
      return
    const withdrawn = this.#last.position !== 'unavailable' && next.position === 'unavailable'
    this.#open ??= this.#opened('unattributed')
    this.#open.changed = true
    this.#last = next
    if (withdrawn)
      this.#finish('signal')
    else
      this.#waitForQuiet()
  }

  /** Attributes what follows to `cause`, until the end of the movement. Each step of a gesture can repeat it. */
  begin(cause: Exclude<GeometryChange['cause'], 'unattributed'>): void {
    this.update()
    // An operation that is over took its gesture with it, although the window can still move from it.
    const completed = !!this.#open && this.#open.operation !== null && this.#open.operation !== this.#operation
    if (this.#open && (completed || this.#open.signaled || this.#open.cause !== cause))
      this.#finish('signal')
    this.#open ??= this.#opened(cause)
    this.#waitForQuiet()
  }

  /** The owner of the movement says that it is over. */
  end(): void {
    this.update()
    if (!this.#open)
      return
    if (!this.options.reportsLate()) {
      this.#finish('signal')
      return
    }
    this.#open.signaled = true
    this.#waitForQuiet()
  }

  /**
   * Names `operation` as what moves the window from now on. A movement under way is not its work and ends here, unless
   * the operation completes the gesture that moves the window.
   */
  attribute(operation: number, completesGesture: boolean): void {
    this.update()
    if (this.#open && !completesGesture)
      this.#finish('signal')
    this.#operation = operation
    if (this.#open)
      this.#open.operation = operation
  }

  /**
   * The operation is over. Once a reading confirmed it, its movement is over too, so that a later change shows as one
   * of its own.
   */
  release(operation: number, confirmed: boolean): void {
    // The owner can learn of the confirming change before this does, and that change is still the work of the operation.
    if (confirmed)
      this.update()
    if (this.#operation === operation)
      this.#operation = null
    if (confirmed && this.#open?.operation === operation)
      this.#finish('signal')
  }

  /** Reports a movement that can go no further, because its window closed or nobody observes it any longer. */
  cut(): void {
    this.#finish('signal', 'cancelled')
  }

  dispose(): void {
    clearTimeout(this.#timer)
    this.#open = undefined
  }

  #opened(cause: GeometryChange['cause']) {
    return { cause, from: this.#last, startedMs: this.options.elapsedMs(), changed: false, signaled: false, operation: this.#operation }
  }

  #waitForQuiet(): void {
    clearTimeout(this.#timer)
    this.#timer = setTimeout(() => this.#finish(this.#open?.signaled ? 'signal' : 'quiet'), MOVEMENT_QUIET_MS)
  }

  #finish(endedBy: GeometryChange['endedBy'], outcome?: 'cancelled'): void {
    clearTimeout(this.#timer)
    const movement = this.#open
    this.#open = undefined
    if (!movement?.changed)
      return
    this.options.report({
      cause: movement.cause,
      from: movement.from,
      to: this.#last,
      endedBy,
      outcome: outcome ?? (this.#last.position === 'unavailable' ? 'unverifiable' : 'succeeded'),
      durationMs: this.options.elapsedMs() - movement.startedMs,
      operation: movement.operation,
    })
  }
}
