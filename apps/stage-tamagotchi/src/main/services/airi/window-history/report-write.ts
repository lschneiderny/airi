import type { FileHandle } from 'node:fs/promises'

import { randomUUID } from 'node:crypto'
import { open, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

interface HiddenFileSteps {
  /** Looks at the hidden file while it is empty. When it throws, no content goes there. */
  beforeWrite?: (handle: FileHandle, written: string) => Promise<void>
  /** Runs when the hidden file could not be removed, after a failure or after `publish`. */
  onLeftover?: () => void
}

/**
 * Writes `content` to a new hidden file in `folder`, and lets `publish` give that whole file its real name. No part of a
 * file ever has the real name, and a failure removes only the hidden file. That one stays when the process ends in between.
 */
export async function publishWhole<T>(folder: string, content: string | Uint8Array, publish: (written: string) => Promise<T>, { beforeWrite, onLeftover }: HiddenFileSteps = {}): Promise<T> {
  const written = join(folder, `.airi-window-report-${randomUUID()}.tmp`)
  // A file that is already there belongs to someone else. Opening fails then, before the cleanup below can remove it.
  const handle = await open(written, 'wx', 0o600)
  try {
    try {
      await beforeWrite?.(handle, written)
      await writeFile(handle, content)
      await handle.sync()
    }
    finally {
      await handle.close()
    }
    return await publish(written)
  }
  finally {
    await rm(written, { force: true }).catch(() => onLeftover?.())
  }
}
