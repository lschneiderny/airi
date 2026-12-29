import type * as FsPromises from 'node:fs/promises'

import type { SegmentFile } from '../../../../shared/window-history/recording'

import process from 'node:process'

import { constants } from 'node:fs'
import { join } from 'node:path'

import { parseSegmentFileName, segmentFileName } from '../../../../shared/window-history/recording'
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
  /** When the file system last saw a change to the file, or `null` while the recorder itself appends to it. */
  changedNs: bigint | null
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

/**
 * Every segment in the folder, of any session and format version. Other files are none of the recorder's business.
 *
 * It looks at each file every time, because the time of the folder does not show a second change within one tick, or a
 * copy that still grows. It reads a header only when the file differs from its entry in `known`.
 */
export async function listStoredSegments(fs: WindowHistoryFs, directory: string, known: readonly StoredSegment[]): Promise<StoredSegment[]> {
  const knownByName = new Map(known.map(segment => [segmentFileName(segment.file), segment]))
  const found = await Promise.all((await fs.readdir(directory, { withFileTypes: true })).map(async (entry) => {
    const file = entry.isFile() ? parseSegmentFileName(entry.name) : null
    return file && { file, stats: await unlessMissing(fs.lstat(join(directory, entry.name), { bigint: true })) }
  }))

  const segments: StoredSegment[] = []
  for (const entry of found) {
    if (!entry?.stats)
      continue
    const { file, stats: { size, mtimeNs, birthtimeNs, ctimeNs: changedNs } } = entry
    const name = segmentFileName(file)
    const bytes = Number(size)
    const before = knownByName.get(name)
    if (before && (before.changedNs === null || (before.changedNs === changedNs && before.bytes === bytes))) {
      segments.push({ file, startedAt: before.startedAt, bytes, changedNs })
      continue
    }
    // A torn header or a later format hides the oldest record. The file is about as old as that record. Some file
    // systems do not know when a file was created and report 0.
    const fileStartMs = Number(birthtimeNs > 0n && birthtimeNs < mtimeNs ? birthtimeNs : mtimeNs) / 1e6
    segments.push({ file, startedAt: await headerStart(fs, join(directory, name)) ?? new Date(fileStartMs).toISOString(), bytes, changedNs })
  }
  return segments
}

async function unlessMissing<T>(found: Promise<T>): Promise<T | null> {
  try {
    return await found
  }
  catch (error) {
    if (hasErrorCode(error, 'ENOENT'))
      return null
    throw error
  }
}
