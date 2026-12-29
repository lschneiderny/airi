/** What moves a window, when AIRI itself does or starts it. */
export type WindowMovementCause = 'drag' | 'resize' | 'animation'

type Listener = (window: object, cause: WindowMovementCause | null) => void

const listeners = new Set<Listener>()

/**
 * Says why `window` moves from now on, for window history. It changes nothing about the window.
 *
 * Call it before the first change, and again with each step of a gesture. The movement ends with
 * {@link endWindowMovement}, or by itself 250 ms after the last step or change. Without a listener, it does nothing.
 */
export function beginWindowMovement(window: object, cause: WindowMovementCause): void {
  for (const listener of listeners)
    listener(window, cause)
}

/** Says that the last change of the movement was applied. */
export function endWindowMovement(window: object): void {
  for (const listener of listeners)
    listener(window, null)
}

/** `cause` is `null` for an end. Returns the function that stops it. */
export function onWindowMovement(listener: Listener): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}
