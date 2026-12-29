import type * as FsPromises from 'node:fs/promises'

import type { SegmentFile } from '../../../../shared/window-history/recording'

import process from 'node:process'

import { constants } from 'node:fs'
import { join } from 'node:path'

import { parseSegmentFileName } from '../../../../shared/window-history/recording'
import { readSegmentStart } from '../../../diagnostics/reader'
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

export interface StoredSegment {
  file: SegmentFile
  /** The oldest time in the segment, which its age counts from. */
  startedAt: string
  bytes: number
}

/** The header of the segment, or `null` when nothing there can be read as format 1. */
async function headerStart(fs: WindowHistoryFs, path: string): Promise<string | null> {
  try {
    const handle = await fs.open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      return await readSegmentStart(handle)
    }
    finally {
      await handle.close()
    }
  }
  catch {
    return null
  }
}

/** Every segment in the folder, of any session and format version. Other files are none of the recorder's business. */
export async function listStoredSegments(fs: WindowHistoryFs, directory: string): Promise<StoredSegment[]> {
  const segments: StoredSegment[] = []
  for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
    const file = entry.isFile() ? parseSegmentFileName(entry.name) : null
    if (!file)
      continue
    const path = join(directory, entry.name)
    try {
      const { size, mtimeMs, birthtimeMs } = await fs.lstat(path)
      // A torn header or a later format hides the oldest record. The file is about as old as that record. Some file
      // systems do not know when a file was created and report 0.
      const fileStart = new Date(birthtimeMs > 0 ? Math.min(birthtimeMs, mtimeMs) : mtimeMs).toISOString()
      segments.push({ file, bytes: size, startedAt: await headerStart(fs, path) ?? fileStart })
    }
    catch (error) {
      if (!hasErrorCode(error, 'ENOENT'))
        throw error
    }
  }
  return segments
}
