import type { Buffer } from 'node:buffer'

import process from 'node:process'

import { constants } from 'node:fs'
import { access, link, lstat } from 'node:fs/promises'
import { dirname } from 'node:path'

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
 * Refuses a path that can take no new file. It creates nothing, so ask this before the user reviews an image.
 *
 * @throws {OutputFileFailure} `output-exists`, also for a link that leads nowhere, or `output-not-writable`.
 */
export async function requireNewFile(path: string): Promise<void> {
  if (await lstat(path).then(() => true, () => false))
    throw new OutputFileFailure('output-exists')
  await access(dirname(path), constants.W_OK | constants.X_OK).catch(() => {
    throw new OutputFileFailure('output-not-writable')
  })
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
