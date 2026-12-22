import type { WebSocketEventOf } from '@proj-airi/server-sdk'
import type { ExecutableTool } from '@xsai/text'

import type { SparkNotifyRunRequest } from './types'

import { chat } from '@xsai/text-chat'
import { describe, expect, it, vi } from 'vitest'

import { createSparkNotifyAgent } from './agent'
import { createSparkNotifyObserverPlugin, createSparkNotifyReactionPlugin } from './plugins'

function createEvent(): WebSocketEventOf<'spark:notify'> {
  return {
    type: 'spark:notify',
    source: 'plugin:airi-plugin-game-chess',
    data: {
      id: 'spark-1',
      eventId: 'evt-1',
      kind: 'ping',
      urgency: 'immediate',
      headline: 'Chess update',
      destinations: ['character'],
    },
  }
}

describe('createSparkNotifyAgent', () => {
  it('runs the selected chat and sends reaction text through a plugin', async () => {
    const onDelta = vi.fn()
    const onEnd = vi.fn()
    const observedEvents: string[] = []
    const run = vi.fn(async (request: SparkNotifyRunRequest) => {
      expect(request.conversation.turns).toHaveLength(2)
      expect(request.tools).toHaveLength(2)
      await request.onStreamEvent({ type: 'text-delta', text: 'Checkmate.' })
    })
    const agent = createSparkNotifyAgent({
      runner: { run },
      plugins: [
        createSparkNotifyReactionPlugin({ onDelta, onEnd }),
        createSparkNotifyObserverPlugin((event) => {
          observedEvents.push(event.type)
        }),
      ],
      createId: () => 'generated-id',
    })

    const result = await agent.handle({
      event: createEvent(),
      selectedChat: {
        providerId: 'mock-provider',
        model: 'mock-model',
        provider: { generation: model => ({ protocol: 'chat-completions', model: chat({ model, baseURL: 'https://example.test/' }), config: { model, baseURL: 'https://example.test/' } }) },
      },
      systemPrompt: 'You are a character.',
    })

    expect(result.commands).toEqual([])
    expect(onDelta).toHaveBeenCalledWith('spark-1', 'Checkmate.')
    expect(onEnd).toHaveBeenCalledWith('spark-1', 'Checkmate.')
    expect(observedEvents).toContain('model-output-text')
    expect(observedEvents).toContain('result')
  })

  it('does not expose tools when the host forces a text response', async () => {
    const run = vi.fn(async (request: SparkNotifyRunRequest) => {
      expect(request.tools).toEqual([])
      await request.onStreamEvent({ type: 'text-delta', text: 'I will speak.' })
    })
    const agent = createSparkNotifyAgent({ runner: { run } })

    await agent.handle({
      event: createEvent(),
      selectedChat: {
        providerId: 'mock-provider',
        model: 'mock-model',
        provider: { generation: model => ({ protocol: 'chat-completions', model: chat({ model, baseURL: 'https://example.test/' }), config: { model, baseURL: 'https://example.test/' } }) },
      },
      systemPrompt: 'You are a character.',
      control: { forceTextResponse: true },
    })

    expect(run).toHaveBeenCalledTimes(1)
  })

  it('runs a commands-only notify with tools, no forced tool choice, and ignored text', async () => {
    const onDelta = vi.fn()
    const onEnd = vi.fn()
    const run = vi.fn(async (request: SparkNotifyRunRequest) => {
      expect(request.policy.supportsTools).toBe(true)
      expect(request.policy.waitForTools).toBe(true)
      expect(request.policy.toolChoice).toBeUndefined()
      expect(request.tools.map(tool => tool.name).sort()).toEqual(['builtIn_sparkCommand', 'builtIn_sparkNoResponse'])
      const sparkCommand = request.tools.find(tool => tool.name === 'builtIn_sparkCommand')
      await (sparkCommand as ExecutableTool | undefined)?.execute({ commands: [{ destinations: ['minecraft'], intent: 'action', priority: 'high', interrupt: 'false', ack: 'go', guidance: null }] }, { callId: 'call-1' })
      await request.onStreamEvent({ type: 'text-delta', text: 'This must not be spoken.' })
    })
    const agent = createSparkNotifyAgent({
      runner: { run },
      plugins: [createSparkNotifyReactionPlugin({ onDelta, onEnd })],
      createId: () => 'generated-id',
    })

    const result = await agent.handle({
      event: createEvent(),
      selectedChat: {
        providerId: 'mock-provider',
        model: 'mock-model',
        provider: { generation: model => ({ protocol: 'chat-completions', model: chat({ model, baseURL: 'https://example.test/' }), config: { model, baseURL: 'https://example.test/' } }) },
      },
      systemPrompt: 'You are a character.',
      // A text-forcing caller cannot turn a commands-only run into speech.
      control: { commandsOnly: true, forceTextResponse: true },
    })

    expect(run).toHaveBeenCalledTimes(1)
    expect(onDelta).not.toHaveBeenCalled()
    expect(onEnd).toHaveBeenCalledWith('spark-1', '')
    expect(result.commands).toEqual([expect.objectContaining({ destinations: ['minecraft'], parentEventId: 'spark-1', priority: 'high', ack: 'go' })])
  })

  // https://github.com/moeru-ai/airi/pull/2464#discussion_r3933609456
  it('keeps appended sections when the host replaces the user payload', async () => {
    const run = vi.fn(async (request: SparkNotifyRunRequest) => {
      expect(request.conversation.turns[1].type === 'user' ? request.conversation.turns[1].content : undefined).toEqual([{ type: 'text', text: 'Rendered board snapshot\n\nCaller context\n\nRuntime prompt' }])
    })
    const agent = createSparkNotifyAgent({ runner: { run } })

    await agent.handle({
      event: createEvent(),
      selectedChat: {
        providerId: 'mock-provider',
        model: 'mock-model',
        provider: { generation: model => ({ protocol: 'chat-completions', model: chat({ model, baseURL: 'https://example.test/' }), config: { model, baseURL: 'https://example.test/' } }) },
      },
      systemPrompt: 'You are a character.',
      runtimePrompt: 'Runtime prompt',
      control: {
        messageOverride: {
          replaceUserMessage: 'Rendered board snapshot',
          appendUserSections: ['Caller context'],
        },
      },
    })

    expect(run).toHaveBeenCalledTimes(1)
  })

  it('sends the host system prompt unchanged as the system turn', async () => {
    const run = vi.fn(async (_request: SparkNotifyRunRequest) => {})
    const agent = createSparkNotifyAgent({ runner: { run } })

    await agent.handle({
      event: createEvent(),
      selectedChat: {
        providerId: 'mock-provider',
        model: 'mock-model',
        provider: { generation: model => ({ protocol: 'chat-completions', model: chat({ model, baseURL: 'https://example.test/' }), config: { model, baseURL: 'https://example.test/' } }) },
      },
      systemPrompt: 'You are a character.',
      control: { messageOverride: { appendSystemInstructions: ['Caller instruction'] } },
    })

    const system = run.mock.lastCall?.[0].conversation.turns[0]
    expect(system?.type === 'system' ? system.content : undefined).toEqual([{ type: 'text', text: 'You are a character.' }])
  })

  it('sends no system turn for a blank host system prompt', async () => {
    const run = vi.fn(async (_request: SparkNotifyRunRequest) => {})
    const agent = createSparkNotifyAgent({ runner: { run } })

    await agent.handle({
      event: createEvent(),
      selectedChat: {
        providerId: 'mock-provider',
        model: 'mock-model',
        provider: { generation: model => ({ protocol: 'chat-completions', model: chat({ model, baseURL: 'https://example.test/' }), config: { model, baseURL: 'https://example.test/' } }) },
      },
      systemPrompt: ' \n',
    })

    expect(run.mock.lastCall?.[0].conversation.turns.map(turn => turn.type)).toEqual(['user'])
  })
})
