import type * as FsPromises from 'node:fs/promises'

import process from 'node:process'

import { hasErrorCode } from '../perf-recording/retention-fs'
import { WindowHistoryStorageFailure } from './failure'

/** The asynchronous file operations of the storage. `node:fs/promises` satisfies it. */
export type WindowHistoryFs = Pick<typeof FsPromises, 'chmod' | 'lstat' | 'mkdir' | 'open' | 'readdir' | 'rename' | 'rm'>

/**
 * Makes sure that only the user can read the folder. Returns `false` when it does not exist.
 *
 * A link is refused, because the files behind it belong to something else.
 */
export async function securePrivateDirectory(fs: WindowHistoryFs, directory: string): Promise<boolean> {
  try {
    const found = await fs.lstat(directory)
    if (!found.isDirectory())
      throw new WindowHistoryStorageFailure('write-failed')
    // Windows has no such mode. The profile folder is private there.
    if (process.platform === 'win32' || (found.mode & 0o077) === 0)
      return true
    await fs.chmod(directory, 0o700)
    // Some file systems accept the change and ignore it.
    if (((await fs.lstat(directory)).mode & 0o077) !== 0)
      throw new WindowHistoryStorageFailure('write-failed')
    return true
  }
  catch (error) {
    if (hasErrorCode(error, 'ENOENT'))
      return false
    throw error
  }
}
