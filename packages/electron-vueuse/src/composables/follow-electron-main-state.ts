import type { Eventa, EventContext } from '@moeru/eventa'

export interface FollowedElectronMainState<T> {
  /**
   * Calls `get` and applies its answer unless a `changed` event with a body arrived first or `stop` was called. Resolves
   * after the answer was applied or dropped, and rejects as `get` rejects. Call it once.
   */
  read: (get: () => Promise<T>) => Promise<void>
  /** Removes the listener and drops an answer that is still pending. */
  stop: () => void
}

/**
 * Follows state that the main process holds: subscribes to `changed` on `context` now, and applies each event with a
 * body. Eventa does not order an event before a reply, so a change event can overtake an answer that main computed
 * before the change. An event with a body therefore takes precedence over the answer: once one arrives, `read` drops
 * its answer. An answer that main computed after that event is dropped too, so main must emit `changed` for every change
 * of the state that `get` answers with.
 *
 * The caller owns the lifetime. A site in a component registers `stop` with its scope; a site that lives as long as
 * the renderer never calls it. The caller also handles a failed read, because the helper catches nothing.
 */
export function followElectronMainState<T>(
  context: Pick<EventContext<unknown, unknown>, 'on'>,
  changed: Eventa<T>,
  apply: (value: T) => void,
): FollowedElectronMainState<T> {
  let eventArrived = false
  let stopped = false
  const off = context.on(changed, (event) => {
    if (event.body === undefined)
      return
    eventArrived = true
    apply(event.body)
  })

  return {
    async read(get) {
      const answer = await get()
      if (!eventArrived && !stopped)
        apply(answer)
    },
    stop() {
      stopped = true
      off()
    },
  }
}
