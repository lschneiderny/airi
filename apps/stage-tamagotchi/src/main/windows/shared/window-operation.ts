import type { Point, Rectangle, Size } from 'electron'

type PositionTarget = { property: 'position' } & Point
type SizeTarget = { property: 'size' } & Size
type BoundsTarget = { property: 'bounds' } & Rectangle

/** Where a window was before the fullscreen mode, and the arrangement of the displays then, as the host vouched for both. */
export interface PlaceBeforeFullscreen {
  position: Point
  displays: Rectangle[]
}

/** What AIRI wants of one of its windows, in the words of window history. */
export type WindowOperationRequest = {
  /** Milliseconds that the host has to show the result. Default: 1000. */
  deadlineMs?: number
} & (
  | { action: 'place' | 'floating-chat-move', target: PositionTarget | BoundsTarget, /** It completes the drag under way. */ gesture?: boolean }
  | { action: 'resize', target: SizeTarget | BoundsTarget }
  /** `withoutPlace`: the layout has a place too, and AIRI asked only for the size because nobody can read the place. */
  | { action: 'tray-layout', target: PositionTarget | SizeTarget | BoundsTarget, withoutPlace?: boolean }
  | { action: 'pin', target: { property: 'always-on-top', enabled: boolean } }
  /**
   * Only the owner knows which bounds the mode has. `read` returns `null` while no trusted rectangle tells. The observer
   * calls `readPlace` when the mode begins and keeps the result until the mode or the observation ends, so the owner
   * holds nothing for it. `before` is that place, or `null` for a mode that the observer did not see begin.
   */
  | {
    action: 'fullscreen'
    target: { property: 'fullscreen', enabled: boolean }
    readPlace: () => PlaceBeforeFullscreen | null
    read: (before: PlaceBeforeFullscreen | null) => boolean | null
  }
  /** `display` and `read` are Electron's display ids, which no record holds. `null` while the window is on none for sure. */
  | { action: 'display-hand-off', target: { property: 'display', display: number }, read: () => number | null }
)

/**
 * What the owner of an operation learns about it. Nothing here makes it a success: only a trusted reading does. Every
 * call after the end of the operation does nothing, so a late answer cannot change a newer one.
 */
export interface WindowOperation {
  /** The host took the last request. A reading from before it can be older than the request, so it confirms nothing. */
  applied: () => void
  /** The host window that took the last request is gone, so its answer says nothing about the next one. */
  withdrawn: () => void
  /** The host refused the request. */
  failed: () => void
  /** The owner gave it up, or something else now decides about the same property. */
  end: (outcome: 'cancelled' | 'superseded') => void
  /** Gives the host this many milliseconds from now on. */
  extend: (deadlineMs: number) => void
}

/** Answers `undefined` for a window that it does not observe. A `step` belongs to a gesture that can go on. */
type Observer = (window: object, request: WindowOperationRequest, step: boolean) => WindowOperation | undefined

const unobserved: WindowOperation = { applied() {}, withdrawn() {}, failed() {}, end() {}, extend() {} }

let observer: Observer | undefined

/**
 * Tells window history what AIRI wants of `window`. It changes nothing about the window, so ask the host next and pass
 * on what it answers. A newer operation on the same property supersedes this one. Without a recording, it does nothing,
 * but it is still an object of its own, so the host tells the requests of one intent from those of the next either way.
 *
 * Call it where the intent is known and once for each intent, never for each frame or each step of a gesture.
 */
export function beginWindowOperation(window: object, request: WindowOperationRequest): WindowOperation {
  return observer?.(window, request, false) ?? { ...unobserved }
}

/**
 * The same for one step of a resize by hand, which no event ends. Only the last step becomes an operation, once no other
 * one came for 250 ms, so history holds no path.
 */
export function stepWindowOperation(window: object, request: Extract<WindowOperationRequest, { action: 'resize' }>): WindowOperation {
  return observer?.(window, request, true) ?? unobserved
}

/** Runs `ask`, and passes its error on after the operation failed with it. */
export function askHost(operation: WindowOperation, ask: () => void): void {
  try {
    ask()
  }
  catch (error) {
    operation.failed()
    throw error
  }
}

/** Returns the function that stops it. There is one observer at a time. */
export function observeWindowOperations(next: Observer): () => void {
  observer = next
  return () => {
    if (observer === next)
      observer = undefined
  }
}
