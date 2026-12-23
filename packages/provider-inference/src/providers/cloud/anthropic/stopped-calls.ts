import type { TextEvent } from '@xsai/text'

/**
 * The stop reasons after which no tool call of the reply may run, with what the call reports instead. A refusal can stop
 * a call in the middle of its arguments, and so can a full context window. The partial arguments can still read as
 * valid JSON.
 *
 * `max_tokens` is not here. xsAI reads it as `length`, runs none of the calls, and tells the model why. After a full
 * context window that answer would not fit, so the turn ends.
 */
const STOPPED = new Map([
  ['refusal', 'Claude refused to continue the reply.'],
  ['model_context_window_exceeded', 'The context window was full before the reply was complete.'],
])

/**
 * Fails the tool calls of a reply that Claude refused or that filled the context window. xsAI runs each call in the
 * message of a step that ends with any other reason than `length`.
 *
 * The end of the step names the reason, and the listeners know the calls by then. So the calls leave the message, which
 * also is what the next request repeats, and each one gets an error result after the step, as xsAI gives after `length`.
 */
export function failStoppedCalls(events: ReadableStream<TextEvent>): ReadableStream<TextEvent> {
  return events.pipeThrough(new TransformStream<TextEvent, TextEvent>({
    transform(event, controller) {
      const detail = event.type === 'step.end' && event.status !== 'failed' && event.reason !== undefined ? STOPPED.get(event.reason) : undefined
      if (event.type !== 'step.end' || event.status === 'failed' || detail === undefined) {
        controller.enqueue(event)
        return
      }
      const content = typeof event.message.content === 'string' ? [] : event.message.content
      const calls = content.filter(part => part.type === 'tool-call')
      controller.enqueue({
        ...event,
        // A full context window cuts the reply as the output limit does. The callers know that reason as `length`.
        ...(event.reason === 'model_context_window_exceeded' ? { reason: 'length', status: 'incomplete' } : {}),
        message: calls.length > 0 ? { ...event.message, content: content.filter(part => part.type !== 'tool-call') } : event.message,
      })
      for (const [index, call] of calls.entries()) {
        controller.enqueue({ type: 'content.start', contentType: 'tool-result', index })
        controller.enqueue({
          type: 'content.end',
          index,
          content: { type: 'tool-result', callId: call.callId, isError: true, output: `Tool "${call.name}" did not run: ${detail}` },
        })
      }
    },
  }))
}
