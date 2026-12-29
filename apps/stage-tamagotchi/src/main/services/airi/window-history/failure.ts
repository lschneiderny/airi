/**
 * Why nothing was stored. The values are the reasons of a `gap` record, so a lost observation can be reported as is.
 *
 * - `write-failed`: the folder is not private, or a file operation failed.
 * - `storage-limit`: the age or size limit could not be enforced.
 */
export type StorageFailureReason = 'write-failed' | 'storage-limit'

/** A refused or failed operation. It keeps no system error, because that names a path with the user's login. */
export class WindowHistoryStorageFailure extends Error {
  constructor(readonly reason: StorageFailureReason) {
    super(`Window history was not stored (${reason}).`)
  }
}

/** Runs file operations and replaces what they throw. A failure that already has a reason keeps it. */
export async function orFail<T>(reason: StorageFailureReason, operation: () => Promise<T>): Promise<T> {
  try {
    return await operation()
  }
  catch (error) {
    throw error instanceof WindowHistoryStorageFailure ? error : new WindowHistoryStorageFailure(reason)
  }
}
