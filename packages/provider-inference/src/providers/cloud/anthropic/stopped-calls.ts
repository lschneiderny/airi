import type { TextEvent } from '@xsai/text'

/**
 * The stop reasons after which no tool call of the reply may run. A refusal can stop a call in the middle of its
 * arguments, and so can a full context window. The partial arguments can still read as valid JSON.
 *
 * `max_tokens` is not here. xsAI reads it as `length`, runs none of the calls, and tells the model why. After a full
 * context window that answer would not fit, so the turn ends.
 */
const STOPS_CALLS = new Set(['refusal', 'model_context_window_exceeded'])

/**
 * Leaves the tool calls out of a reply that Claude refused or that filled the context window. xsAI runs each call of a
 * reply with any other reason than `length`.
 *
 * Only the end of the step tells the reason, so each finished call waits for it. The start of a call and its arguments
 * pass at once, and the chat can show that Claude writes a call.
 */
export function dropStoppedCalls(events: ReadableStream<TextEvent>): ReadableStream<TextEvent> {
  let finishedCalls: TextEvent[] = []
  return events.pipeThrough(new TransformStream<TextEvent, TextEvent>({
    transform(event, controller) {
      if (event.type === 'content.end' && event.content.type === 'tool-call') {
        finishedCalls.push(event)
        return
      }
      if (event.type !== 'step.end') {
        controller.enqueue(event)
        return
      }
      if (event.status !== 'failed' && event.reason !== undefined && STOPS_CALLS.has(event.reason)) {
        const { content } = event.message
        finishedCalls = []
        controller.enqueue({
          ...event,
          // A full context window cuts the reply as the output limit does. The callers know that reason as `length`.
          ...(event.reason === 'model_context_window_exceeded' ? { reason: 'length', status: 'incomplete' } : {}),
          message: { ...event.message, content: typeof content === 'string' ? content : content.filter(part => part.type !== 'tool-call') },
        })
        return
      }
      for (const call of finishedCalls)
        controller.enqueue(call)
      finishedCalls = []
      controller.enqueue(event)
    },
  }))
}
