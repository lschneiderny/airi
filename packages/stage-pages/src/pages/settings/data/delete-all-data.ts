import type { HostDataDeletion, HostDataLeftover } from '@proj-airi/stage-ui/composables/host-data-deletion'

import { HostDataLeftError } from '@proj-airi/stage-ui/composables/host-data-deletion'

interface DataDeletionFailure {
  /** The first failure, for the log. */
  error: unknown
  /** Sentences for the user. Empty when the host named nothing that is left. */
  messages: { textKey: string }[]
}

const LEFTOVER_MESSAGES: Record<HostDataLeftover, { textKey: string }> = {
  'window-history': { textKey: 'settings.pages.data.status.window_history_left' },
  'window-history-recording': { textKey: 'settings.pages.data.status.window_history_can_resume' },
}

/**
 * Runs "Delete all data" and says which data that the host names is left. `null` means that everything is gone.
 *
 * `deleteAll` rejects with its first failure only, and the host's deletion runs last, so this reads its failure at the
 * step itself.
 */
export async function deleteAllDataForPage(
  deleteAll: (host?: HostDataDeletion) => Promise<void>,
  host: HostDataDeletion | undefined,
): Promise<DataDeletionFailure | null> {
  const hostFailures: HostDataLeftError[] = []
  const notingHost = host && {
    ...host,
    all: async () => {
      try {
        await host.all()
      }
      catch (error) {
        if (error instanceof HostDataLeftError)
          hostFailures.push(error)
        throw error
      }
    },
  }

  try {
    await deleteAll(notingHost)
    return null
  }
  catch (error) {
    const messages = hostFailures.flatMap(({ left }) => left.map(leftover => LEFTOVER_MESSAGES[leftover]))
    if (hostFailures.some(failure => failure !== error || failure.errors.length > 0))
      messages.push({ textKey: 'settings.pages.data.status.other_data_left' })
    return { error, messages }
  }
}
