import { randomUUID } from 'node:crypto'
import { rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

/**
 * Writes `content` to a new hidden file in `folder`, and lets `publish` give that whole file its real name. No part of a
 * file ever has the real name, and a failure removes only the hidden file. That one stays when AIRI ends in between.
 */
export async function publishWhole<T>(folder: string, content: string | Uint8Array, publish: (written: string) => Promise<T>): Promise<T> {
  const written = join(folder, `.airi-window-report-${randomUUID()}.tmp`)
  try {
    await writeFile(written, content, { flag: 'wx', mode: 0o600, flush: true })
    return await publish(written)
  }
  finally {
    await rm(written, { force: true }).catch(() => {})
  }
}
