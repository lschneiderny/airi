import type { Buffer } from 'node:buffer'

import process from 'node:process'

import { constants } from 'node:fs'
import { access, link, lstat, realpath } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'

import { publishWhole } from '../services/airi/window-history/report-write'

/** Why a file could not be saved. */
export type OutputFileCode = 'output-exists' | 'output-not-writable'

/** It holds no error of the system, because that names the path. */
export class OutputFileFailure extends Error {
  constructor(readonly code: OutputFileCode) {
    super(code)
  }
}

const CANCEL_SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const

/**
 * Finds the real path of a new file, or refuses `path` when it can take none. It creates nothing, so ask this before the
 * user reviews an image. Then save under the returned path, because a link in `path` can lead elsewhere later.
 *
 * @param path An absolute path as the user wrote it. `linked/..` can be a folder that no longer shows once `resolve` or
 *   `join` shortened the path.
 * @throws {OutputFileFailure} `output-exists`, also for a link that leads nowhere, or `output-not-writable`.
 */
export async function requireNewFile(path: string): Promise<string> {
  const refuse = () => {
    throw new OutputFileFailure('output-not-writable')
  }
  const folder = await realpath(dirname(path)).catch(refuse)
  const file = join(folder, basename(path))
  if (await lstat(file).then(() => true, () => false))
    throw new OutputFileFailure('output-exists')
  await access(folder, constants.W_OK | constants.X_OK).catch(refuse)
  return file
}

/**
 * Writes `content` to a new file that only this user can read. The file gets its name only when it is whole. After a
 * failure or a Ctrl+C before that, nothing stays. A link takes a name only when it is free, so this neither replaces nor
 * removes a file of someone else. A drive without hard links, such as one with FAT or exFAT, takes no file.
 *
 * @throws {OutputFileFailure} `output-exists` or `output-not-writable`.
 */
export async function writeNewFile(path: string, content: Buffer): Promise<void> {
  const cancelled = new AbortController()
  const cancel = (): void => cancelled.abort()
  // Before anything is on the disk, because a signal without a listener ends the command and skips the cleanup.
  for (const signal of CANCEL_SIGNALS)
    process.on(signal, cancel)
  try {
    await publishWhole(dirname(path), content, async (written) => {
      cancelled.signal.throwIfAborted()
      await link(written, path)
    })
  }
  catch (error) {
    throw new OutputFileFailure(error instanceof Error && 'code' in error && error.code === 'EEXIST' ? 'output-exists' : 'output-not-writable')
  }
  finally {
    for (const signal of CANCEL_SIGNALS)
      process.off(signal, cancel)
  }
}
