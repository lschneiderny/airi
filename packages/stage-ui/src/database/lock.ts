const localLocks = new Map<string, Promise<unknown>>()

/**
 * Runs `run` while no other holder of the lock `name` runs, in any window. Without Web Locks, for example in Node
 * tests, the lock covers this module only.
 */
export function withLock<T>(name: string, run: () => Promise<T>): Promise<T> {
  if (globalThis.navigator?.locks)
    return globalThis.navigator.locks.request(name, run)
  const previous = localLocks.get(name) ?? Promise.resolve()
  const next = previous.catch(() => {}).then(run)
  localLocks.set(name, next)
  return next.finally(() => {
    if (localLocks.get(name) === next)
      localLocks.delete(name)
  })
}
