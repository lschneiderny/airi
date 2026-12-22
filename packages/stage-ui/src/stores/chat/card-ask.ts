import type { Recipe } from '../recipes'

import { errorMessageFrom } from '@moeru/std'
import { readJsonReply } from '@proj-airi/agents'
import { composePrompt } from '@proj-airi/stage-shared/stage-contract'

import { useTextGeneration } from '../../composables/text-generation'
import { useCharacterRuntimeConfig } from '../character/runtime-config'
import { useChatPrompt } from './prompt'
import { composeCardAskPrompt } from './prompt-recipe'

/** What the card asks, and where the card is. */
export interface CardAsk {
  recipe: Recipe
  /** The session of the part. A preview in Settings has none and asks the selected character. */
  sessionId?: string
  /** The name of the card in its recipe. */
  card: string
  /** The text of the part as it shows now. */
  text: string
  prompt: string
}

/** Special tokens of a model, for example the act tags of a persona, which a card cannot read. */
const SPECIAL_TOKENS = /<\|[^|]*\|>/g

/**
 * Reads the reply of the character for the card. A reply that is JSON, also inside a code fence, becomes the parsed
 * value, so the script reads its fields. Any other reply stays text.
 *
 * @example
 * answerOf('```json\n{ "row": 7, "say": "Your turn" }\n```')
 * // => { row: 7, say: 'Your turn' }
 */
export function answerOf(reply: string): unknown {
  const text = reply.replace(SPECIAL_TOKENS, '').trim()
  try {
    const value = readJsonReply(text)
    // A bare number or word parses as JSON too, but the card asked in words, so it reads words.
    return typeof value === 'object' && value !== null ? value : text
  }
  catch {
    return text
  }
}

/**
 * Asks the character for a card, as the effect `ask` does. The character that owns the session answers with its own model
 * and its persona and register, plus the steps of the recipe. It gets no memory, no stage instructions, and no tools, and
 * the conversation does not see the ask. The caller checks the capability `model` first.
 */
export function useCardAsk() {
  const runtimeConfig = useCharacterRuntimeConfig()
  const { buildChatPromptSegments } = useChatPrompt()
  const { generateText } = useTextGeneration()

  async function ask(request: CardAsk, signal?: AbortSignal): Promise<{ value: unknown } | { error: string }> {
    try {
      const resolved = request.sessionId
        ? runtimeConfig.resolveForSession(request.sessionId)
        : runtimeConfig.resolveStageCharacter()
      const { provider, model } = (resolved ?? runtimeConfig.resolveAccountDefaults()).consciousness
      // The provider `prompt-api` runs without a selected model.
      if (!provider || (!model && provider !== 'prompt-api'))
        return { error: 'No chat model is configured.' }
      const system = composePrompt(buildChatPromptSegments({ characterId: resolved?.characterId ?? '', forScript: true, cardSupplement: composeCardAskPrompt(request.recipe) })).text
      const reply = await generateText({ providerId: provider, model })({ turns: [
        { id: 'card-ask-instructions', type: 'system', authority: 'system', content: [{ type: 'text', text: system }] },
        { id: 'card-ask-request', type: 'user', content: [{ type: 'text', text: `The card "${request.card}" shows:\n${request.text}\n\nIt asks you:\n${request.prompt}` }] },
      ] }, signal ?? new AbortController().signal)
      return { value: answerOf(reply) }
    }
    catch (error) {
      return { error: errorMessageFrom(error) ?? 'The model did not answer.' }
    }
  }

  return { ask }
}
