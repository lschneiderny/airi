import type { LegacyDesktopArtistryConfig, LocalProfile } from '@proj-airi/stage-shared/storage'

import type { GoClient } from './bridges/opencode-go-client'

import { bootstrapClientStorage } from '@proj-airi/stage-shared/storage'
import { answerFlushRequests, settleClientStorage } from '@proj-airi/stage-ui/persistence/window-flush'

import { migrateGoCredentials } from './bridges/opencode-go-migration'

/** Held by the window that opens its data. The migrator holds a lock of its own meanwhile. */
const OPEN_LOCK = 'airi:client-data:open'

export interface ClientDataOptions {
  goClient: GoClient
  readLegacyArtistry: () => Promise<LegacyDesktopArtistryConfig | null | undefined>
}

/**
 * Opens the client databases, and on the first start moves the data of an older release into them. Every store reads
 * them synchronously at setup, so a window mounts its app only after this. Rejects when the data did not open.
 *
 * One window at a time runs this. The next one reads the data only after the move and the key transfer of the one
 * before it have ended, so it never holds a raw key that was already moved.
 *
 * From before the databases open until the page goes, the window answers the deletions of other windows. A deletion that
 * runs meanwhile waits until this window has opened its data and read the deletion.
 */
export async function openClientData(options: ClientDataOptions): Promise<LocalProfile> {
  const opened = Promise.withResolvers<void>()
  const stopAnswers = await answerFlushRequests(async () => {
    await opened.promise
    await settleClientStorage()
  })
  try {
    const profile = await navigator.locks.request(OPEN_LOCK, () => moveAndOpen(options))
    opened.resolve()
    return profile
  }
  catch (error) {
    // This window mounts no app, and its retry loads a new page.
    stopAnswers()
    throw error
  }
}

async function moveAndOpen({ goClient, readLegacyArtistry }: ClientDataOptions): Promise<LocalProfile> {
  const legacyDesktopArtistry = await readLegacyArtistry().catch(() => null)
  const { profile } = await bootstrapClientStorage({ legacyDesktopArtistry })
  // The state registry names these settings and pulls in every store, so it loads apart from the entry of the window.
  const { moveUnscopedModelSettings } = await import('@proj-airi/stage-ui/persistence/unscoped-model-settings')
  await moveUnscopedModelSettings(profile.id)
  try {
    await migrateGoCredentials(goClient)
  }
  catch {
    // The other providers work without the key store, so the app starts. The next start tries the keys again.
    console.warn('OpenCode Go credential transfer failed. Existing local copies were retained. Open Go settings to save the key again.')
  }
  return profile
}
