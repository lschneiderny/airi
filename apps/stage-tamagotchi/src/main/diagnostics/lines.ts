import type { FileHandle } from 'node:fs/promises'

import { Buffer } from 'node:buffer'

export interface FileLine {
  /** Counts from 1. */
  number: number
  /** `null` for a line longer than the limit. Its content is dropped while it is read. */
  bytes: Buffer | null
  /** Only the last line of a file can lack its newline. */
  terminated: boolean
}

const READ_BYTES = 64 * 1024
const NEWLINE = 0x0A

/**
 * Reads lines up to the current end of the file and holds at most one line of `maxBytes` in memory. After `readLimit`
 * bytes it stops as it does at the end of the file, for a caller that needs only the first line.
 */
export async function* readLines(file: FileHandle, maxBytes: number, readLimit = Number.POSITIVE_INFINITY): AsyncGenerator<FileLine> {
  const chunk = Buffer.allocUnsafe(READ_BYTES)
  let parts: Buffer[] = []
  let length = 0
  let number = 1
  let remaining = readLimit

  const add = (part: Buffer): void => {
    length += part.length
    if (length > maxBytes)
      parts = []
    else
      parts.push(Buffer.from(part))
  }
  const take = (terminated: boolean): FileLine => {
    const line = { number, bytes: length > maxBytes ? null : Buffer.concat(parts), terminated }
    parts = []
    length = 0
    number += 1
    return line
  }

  while (true) {
    const { bytesRead } = await file.read(chunk, 0, Math.min(READ_BYTES, remaining), null)
    if (bytesRead === 0)
      break
    remaining -= bytesRead
    let start = 0
    for (let end = chunk.indexOf(NEWLINE); end !== -1 && end < bytesRead; end = chunk.indexOf(NEWLINE, start)) {
      add(chunk.subarray(start, end))
      yield take(true)
      start = end + 1
    }
    add(chunk.subarray(start, bytesRead))
  }
  if (length > 0)
    yield take(false)
}
