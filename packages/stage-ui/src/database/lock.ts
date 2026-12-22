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

/** Every change that writes into more than one store shares this lock, in every window. Deleting all data holds it alone. */
const dataLock = 'airi:data-change'

/** All data was not deleted, because a change that writes into more than one store was still running. */
export class DataChangeRunningError extends Error {
  constructor() {
    super('Another change of the data is still running, so nothing was deleted.')
    this.name = 'DataChangeRunningError'
  }
}

/**
 * Runs a change that writes into more than one store, such as an import, its undo, or a restore. While all data is
 * deleted, in any window, it waits. A change can run inside another one, because a deletion never waits for the lock.
 */
export async function withDataChange<T>(run: () => Promise<T>): Promise<T> {
  return globalThis.navigator?.locks ? navigator.locks.request(dataLock, { mode: 'shared' }, run) : run()
}

/**
 * Runs the deletion of all data while no such change runs, in any window. It waits for none and stops none: when one
 * runs, it rejects with a {@link DataChangeRunningError} before `run` starts.
 */
export async function withoutDataChanges<T>(run: () => Promise<T>): Promise<T> {
  if (!globalThis.navigator?.locks)
    return run()
  return navigator.locks.request(dataLock, { ifAvailable: true }, async (lock) => {
    if (!lock)
      throw new DataChangeRunningError()
    return run()
  })
}
