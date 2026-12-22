import type { ChatSessionsIndex } from '@proj-airi/stage-ui/types/chat-session'

import type { AudioInputSession } from '../../../src/types'

import { readClientRowsExpression } from '@proj-airi/stage-shared/client-rows'

/** The key of the chat index of the active profile: the `local` mount of the storage, then `chat/index/<PROFILE_CHAT_SCOPE_ID>`. */
const chatIndexKey = 'local:chat:index:profile'

/**
 * Returns the ID of the AIRI Card that owns one chat session, or undefined when the stored index does not list the
 * session.
 *
 * The value is read after the store saved it, so a session that the store creates before it begins a voice input is
 * always present.
 *
 * Source: `packages/stage-ui/src/database/storage.ts` and `chatSessionsRepo.saveIndex`.
 */
export async function readSessionCharacterId(runtime: AudioInputSession, sessionId: string): Promise<string | undefined> {
  const rows = await runtime.runtimePage.evaluate<{ key: string, value: unknown }[]>(readClientRowsExpression({ database: 'profile', store: 'sync_meta' }))
  const index = rows.find(row => row.key === chatIndexKey)?.value as ChatSessionsIndex | undefined
  return Object.entries(index?.characters ?? {}).find(([, character]) => sessionId in character.sessions)?.[0]
}
