import type { ChatReactionPayload, ChatUnpromptedPayload, ChatUnpromptedResult } from '../stores/chat'
import type { SituationChatControls } from '../stores/situation'

import { vi } from 'vitest'

import { useSituationStore } from '../stores/situation'

/** `T` with an optional `sessionId`, which is then the stage session. */
type ForStageSession<T extends { sessionId: string }> = Omit<T, 'sessionId'> & Partial<Pick<T, 'sessionId'>>

/** The chat controls that start an unprompted or a reaction turn, by default in the stage session as the store does. */
export interface ChatTurnControls {
  submitUnprompted: (payload: ForStageSession<ChatUnpromptedPayload>) => Promise<ChatUnpromptedResult>
  submitReaction: (payload: ForStageSession<ChatReactionPayload>) => Promise<ChatUnpromptedResult>
  extractionSelection: SituationChatControls['extractionSelection']
}

/**
 * Captures the controls that the chat store hands the situation store through `observeChat`, which are the only way
 * to start an unprompted or a reaction turn. It spies on the situation store of the active Pinia, so call it before
 * anything creates the chat store. A control called before the chat store exists throws.
 */
export function captureChatControls(): ChatTurnControls {
  const observeChat = vi.spyOn(useSituationStore(), 'observeChat')
  const handed = (): SituationChatControls => {
    const controls = observeChat.mock.calls[0]?.[1]
    if (!controls)
      throw new Error('No chat store handed over its controls since the capture started')
    return controls
  }
  return {
    submitUnprompted: payload => handed().submitUnprompted({ sessionId: handed().stageSessionId(), ...payload }),
    submitReaction: payload => handed().submitReaction({ sessionId: handed().stageSessionId(), ...payload }),
    extractionSelection: sessionId => handed().extractionSelection(sessionId),
  }
}
