import type { LanguageModelOptions, Message } from '@xsai/text'

const CACHE_CONTROL = Object.freeze({ type: 'ephemeral' as const })

/** A copy of the message with a breakpoint on its last text part, or nothing when it has no text part. */
function markLastText(message: Message): Message | undefined {
  // The adapter sends a breakpoint only from a text part, so a plain string becomes one.
  const content = typeof message.content === 'string' ? [{ type: 'text' as const, text: message.content }] : message.content
  const at = content.findLastIndex(part => part.type === 'text')
  const part = content[at]
  if (part?.type !== 'text')
    return undefined
  const providerMetadata = { ...part.providerMetadata, messages: { ...part.providerMetadata?.messages, cacheControl: CACHE_CONTROL } }
  // The content keeps the part types of its own role, because only a text part changes.
  return { ...message, content: content.with(at, { ...part, providerMetadata }) } as Message
}

/** Whether a message is a user message of tool results only. */
function isToolResults(message: Message | undefined) {
  return message?.role === 'user' && typeof message.content !== 'string' && message.content.every(part => part.type === 'tool-result')
}

/**
 * Places up to three prompt cache breakpoints, on copies. xsAI sends the same input array again at each step of a tool
 * loop, so a breakpoint written into it would stay, and the API takes at most four.
 *
 * - The end of the system prompt. It covers the tools too, because the API reads the tools before the system prompt.
 * - The end of the history before the newest input. The newest input holds what changes on every request, such as the
 *   situation block, so a later request finds the history before it unchanged. The adapter sends a breakpoint only on
 *   text. When the history ends in a tool call or an image, the last text before it carries the breakpoint.
 * - The end of a request that ends in tool results, for the next step of the tool loop. The adapter has no breakpoint
 *   for a tool result, so the request asks for one on its last block.
 *
 * https://platform.claude.com/docs/en/build-with-claude/prompt-caching
 */
export function placeCacheBreakpoints(options: LanguageModelOptions & { input: Message[] }): LanguageModelOptions {
  const input = [...options.input]
  const historyStart = input.findIndex(message => message.role !== 'system')
  const systemEnd = (historyStart < 0 ? input.length : historyStart) - 1
  if (systemEnd >= 0)
    input[systemEnd] = markLastText(input[systemEnd]) ?? input[systemEnd]

  // User messages in a row are one turn for the API, so the history ends before the first of them.
  let newest = input.findLastIndex(message => message.role === 'user' && !isToolResults(message))
  while (newest > 0 && input[newest - 1].role === 'user')
    newest--
  for (let index = newest - 1; index > systemEnd; index--) {
    const marked = markLastText(input[index])
    if (marked) {
      input[index] = marked
      break
    }
  }

  if (!isToolResults(input.at(-1)))
    return { ...options, input }
  return {
    ...options,
    input,
    providerOptions: {
      ...options.providerOptions,
      messages: { ...options.providerOptions?.messages, cacheControl: CACHE_CONTROL },
    },
  }
}
