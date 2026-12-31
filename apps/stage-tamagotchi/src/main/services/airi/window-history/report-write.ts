import { randomUUID } from 'node:crypto'
import { open, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

/**
 * Writes `content` to a new hidden file in `folder`, and lets `publish` give that whole file its real name. No part of a
 * file ever has the real name, and a failure removes only the hidden file. That one stays when the process ends in between.
 */
export async function publishWhole<T>(folder: string, content: string | Uint8Array, publish: (written: string) => Promise<T>): Promise<T> {
  const written = join(folder, `.airi-window-report-${randomUUID()}.tmp`)
  // A file that is already there belongs to someone else. Opening fails then, before the cleanup below can remove it.
  const handle = await open(written, 'wx', 0o600)
  try {
    try {
      await writeFile(handle, content)
      await handle.sync()
    }
    finally {
      await handle.close()
    }
    return await publish(written)
  }
  finally {
    await rm(written, { force: true }).catch(() => {})
  }
}
