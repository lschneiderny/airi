import type { Buffer } from 'node:buffer'
import type { FileHandle } from 'node:fs/promises'

import process from 'node:process'

import { constants } from 'node:fs'
import { access, lstat, open, unlink } from 'node:fs/promises'
import { dirname } from 'node:path'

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
 * Writes `content` to a new file that only this user can read. After a failure or a Ctrl+C, no part of it stays. It
 * neither replaces nor removes a file of someone else, also not one that takes the name meanwhile.
 *
 * @throws {OutputFileFailure} `output-exists` or `output-not-writable`.
 */
export async function writeNewFile(path: string, content: Buffer): Promise<void> {
  const file = await open(path, 'wx', 0o600).catch((error: unknown) => {
    throw new OutputFileFailure(error instanceof Error && 'code' in error && error.code === 'EEXIST' ? 'output-exists' : 'output-not-writable')
  })
  const cancelled = new AbortController()
  const cancel = (): void => cancelled.abort()
  for (const signal of CANCEL_SIGNALS)
    process.on(signal, cancel)
  try {
    await file.writeFile(content, { signal: cancelled.signal })
    await file.sync()
    cancelled.signal.throwIfAborted()
  }
  catch {
    await removeOwn(path, file)
    throw new OutputFileFailure('output-not-writable')
  }
  finally {
    await file.close().catch(() => {})
    for (const signal of CANCEL_SIGNALS)
      process.off(signal, cancel)
  }
}

/** Removes the file at `path` only while it is still the one that `file` opened. */
async function removeOwn(path: string, file: FileHandle): Promise<void> {
  try {
    const [own, found] = await Promise.all([file.stat({ bigint: true }), lstat(path, { bigint: true })])
    if (own.dev === found.dev && own.ino === found.ino)
      await unlink(path)
  }
  catch {
    // The file is gone already, or the folder is no longer writable.
  }
}
