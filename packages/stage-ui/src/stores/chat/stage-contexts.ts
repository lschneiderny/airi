import type { ContextMessage } from '@proj-airi/core-agent'

/** The context id of the situation block, which says what the character on stage sees and does. */
export const SITUATION_CONTEXT_ID = 'system:situation'

/** The context id and registry source key of the character runtime context entry: her mood and relationship. */
export const CHARACTER_CONTEXT_ID = 'system:character'

/**
 * Returns the runtime contexts without the entries about the character on stage.
 *
 * The context registry keeps the last entry of each source for every session. So a request of a session that is not a
 * stage session would otherwise carry what the last stage session left there.
 */
export function withoutStageContexts(contexts: Record<string, ContextMessage[]>): Record<string, ContextMessage[]> {
  return Object.fromEntries(Object.entries(contexts).flatMap(([source, messages]) => {
    const kept = messages.filter(message => message.contextId !== SITUATION_CONTEXT_ID && message.contextId !== CHARACTER_CONTEXT_ID)
    return kept.length > 0 ? [[source, kept]] : []
  }))
}
