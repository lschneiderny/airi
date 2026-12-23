import type { Message, TextEvent } from '@xsai/text'

import type { ChatProvider } from '../../../types'

import { generateText, streamText, tool } from '@xsai/text'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { parse } from 'zod/v4/core'

import { providerAnthropic } from './index'

afterEach(() => vi.unstubAllGlobals())

type Block = Record<string, unknown> & { type: string }

/** The event stream of one Messages reply. The input of a tool call arrives as text, so a test can cut it. */
function messagesReply(blocks: Array<{ text: string } | { call: string, name: string, input: string }>, stopReason: string) {
  const events = [
    { type: 'message_start', message: { id: 'msg_1', type: 'message', role: 'assistant', model: 'claude-haiku-5-5', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 0 } } },
    ...blocks.flatMap((block, index) => [
      { type: 'content_block_start', index, content_block: 'text' in block ? { type: 'text', text: '' } : { type: 'tool_use', id: block.call, name: block.name, input: {} } },
      { type: 'content_block_delta', index, delta: 'text' in block ? { type: 'text_delta', text: block.text } : { type: 'input_json_delta', partial_json: block.input } },
      { type: 'content_block_stop', index },
    ]),
    { type: 'message_delta', delta: { stop_reason: stopReason, stop_sequence: null }, usage: { output_tokens: 1 } },
    { type: 'message_stop' },
  ]
  return new Response(events.map(event => `data: ${JSON.stringify(event)}\n\n`).join(''), { headers: { 'content-type': 'text/event-stream' } })
}

/** Answers the requests of the global `fetch` in order, and keeps each request. */
function stubReplies(...replies: Response[]) {
  const requests: Request[] = []
  vi.stubGlobal('fetch', vi.fn<typeof globalThis.fetch>(async (input, init) => {
    requests.push(new Request(input, init))
    const reply = replies.shift()
    if (!reply)
      throw new Error('The provider sent more requests than the test answers')
    return reply
  }))
  return requests
}

async function claude(config: { baseUrl?: string } = {}) {
  const provider = await providerAnthropic.createProvider({ apiKey: 'sk-ant-test', ...config }) as ChatProvider
  return provider.chat('claude-haiku-5-5')
}

/** The body that the provider sends for this input. */
async function sentBody(input: Message[]) {
  const requests = stubReplies(messagesReply([{ text: 'Ok.' }], 'end_turn'))
  await generateText((await claude()).model, { input })
  return await requests[0].json() as { cache_control?: unknown, system?: Block[], messages: Array<{ role: string, content: Block[] }> }
}

/** The places of the cache breakpoints in a request body. */
function breakpoints(body: Awaited<ReturnType<typeof sentBody>>) {
  return [
    ...(body.system ?? []).flatMap((block, index) => block.cache_control ? [`system ${index}`] : []),
    ...body.messages.flatMap((message, index) => message.content.flatMap((block, part) => block.cache_control ? [`message ${index} part ${part}`] : [])),
    ...(body.cache_control ? ['end of request'] : []),
  ]
}

describe('anthropic provider', () => {
  it('lists the live model catalog without retired models', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () => Response.json({
      data: [
        {
          id: 'claude-opus-5-5',
          display_name: 'Claude Opus 5.5',
          lifecycle: 'active',
          max_input_tokens: 1_000_000,
          capabilities: { image_input: { supported: true } },
        },
        {
          id: 'claude-haiku-4-5-20251001',
          display_name: 'Claude Haiku 4.5',
          lifecycle: 'deprecated',
          max_input_tokens: null,
          capabilities: null,
        },
        { id: 'claude-2.1', display_name: 'Claude 2.1', lifecycle: 'retired' },
      ],
      has_more: false,
    }))
    vi.stubGlobal('fetch', fetch)
    const schema = await providerAnthropic.createProviderConfig({ t: text => text })
    const config = parse(schema, { apiKey: 'sk-ant-test' })
    const provider = await providerAnthropic.createProvider(config)
    const models = await providerAnthropic.extraMethods?.listModels?.(config, provider, { t: text => text })

    expect(models).toEqual([
      {
        id: 'claude-opus-5-5',
        name: 'Claude Opus 5.5',
        provider: 'anthropic',
        metadata: { abilities: { vision: true } },
        contextLength: 1_000_000,
        deprecated: false,
      },
      {
        id: 'claude-haiku-4-5-20251001',
        name: 'Claude Haiku 4.5',
        provider: 'anthropic',
        deprecated: true,
      },
    ])
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(String(fetch.mock.calls[0]?.[0])).toBe('https://api.anthropic.com/v1/models?limit=1000')
    const headers = new Headers(fetch.mock.calls[0]?.[1]?.headers)
    expect(headers.get('x-api-key')).toBe('sk-ant-test')
    expect(headers.get('anthropic-version')).toBe('2023-06-01')
    expect(headers.get('anthropic-dangerous-direct-browser-access')).toBe('true')
  })

  it('reports a rejected key instead of an empty catalog', async () => {
    vi.stubGlobal('fetch', vi.fn<typeof globalThis.fetch>(async () => new Response('invalid x-api-key', { status: 401 })))
    const schema = await providerAnthropic.createProviderConfig({ t: text => text })
    const config = parse(schema, { apiKey: 'sk-ant-wrong' })
    const provider = await providerAnthropic.createProvider(config)

    await expect(providerAnthropic.extraMethods!.listModels!(config, provider, { t: text => text }))
      .rejects
      .toThrow('HTTP 401')
  })

  it.each([
    [undefined, 'https://api.anthropic.com/v1/messages'],
    ['messages', 'https://api.anthropic.com/v1/messages'],
    ['chat-completions', 'https://api.anthropic.com/v1/chat/completions'],
  ] as const)('sends chat with api %s to %s', async (api, endpoint) => {
    const events = endpoint.endsWith('/messages')
      ? [
          { type: 'message_start', message: { id: 'msg_1', type: 'message', role: 'assistant', model: 'claude-haiku-5-5', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 0 } } },
          { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
          { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Hi.' } },
          { type: 'content_block_stop', index: 0 },
          { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 1 } },
          { type: 'message_stop' },
        ]
      : [{ choices: [{ index: 0, delta: { content: 'Hi.' }, finish_reason: 'stop' }] }]
    const fetch = vi.fn<typeof globalThis.fetch>(async () => new Response(events.map(event => `data: ${JSON.stringify(event)}\n\n`).join(''), {
      headers: { 'content-type': 'text/event-stream' },
    }))
    vi.stubGlobal('fetch', fetch)
    const schema = await providerAnthropic.createProviderConfig({ t: text => text })
    const config = parse(schema, { apiKey: 'sk-ant-test', ...(api ? { api } : {}) })
    const provider = await providerAnthropic.createProvider(config)
    if (!('chat' in provider))
      throw new Error('Anthropic provider must support chat')

    const result = await generateText(provider.chat('claude-haiku-5-5').model, { input: 'Hi' })

    expect(result.text).toBe('Hi.')
    const request = new Request(...fetch.mock.calls[0]!)
    expect(request.url).toBe(endpoint)
    expect(request.headers.get('anthropic-dangerous-direct-browser-access')).toBe('true')
  })

  const call = { type: 'tool-call', callId: 'call_1', name: 'get_weather', arguments: '{}' } as const
  const result = { type: 'tool-result', callId: 'call_1', output: 'Sunny.' } as const
  it.each<{ name: string, history: Message[], marked: string[] }>([
    { name: 'a first message', history: [{ role: 'user', content: 'Hi' }], marked: ['system 0'] },
    {
      name: 'a history that ends in text',
      history: [{ role: 'user', content: 'Hi' }, { role: 'assistant', content: 'Hello.' }, { role: 'user', content: 'And now?' }],
      marked: ['system 0', 'message 1 part 0'],
    },
    {
      name: 'several user messages after the last reply',
      history: [{ role: 'user', content: 'Hi' }, { role: 'assistant', content: 'Hello.' }, { role: 'user', content: 'Situation' }, { role: 'user', content: 'And now?' }],
      marked: ['system 0', 'message 1 part 0'],
    },
    {
      name: 'a history that ends in a tool call',
      history: [{ role: 'user', content: 'Hi' }, { role: 'assistant', content: [{ type: 'text', text: 'One moment.' }, call] }, { role: 'user', content: [result, { type: 'text', text: 'Hurry.' }] }],
      marked: ['system 0', 'message 1 part 0'],
    },
    {
      name: 'a history whose last text is before a tool call and an image',
      history: [
        { role: 'user', content: [{ type: 'text', text: 'Look.' }, { type: 'image', data: 'data:image/png;base64,AAAA' }] },
        { role: 'assistant', content: [call] },
        { role: 'user', content: [result, { type: 'text', text: 'Hurry.' }] },
      ],
      marked: ['system 0', 'message 0 part 0'],
    },
    {
      name: 'a tool loop',
      history: [{ role: 'user', content: 'Hi' }, { role: 'assistant', content: 'Hello.' }, { role: 'user', content: 'Weather?' }, { role: 'assistant', content: [call] }, { role: 'user', content: [result] }],
      marked: ['system 0', 'message 1 part 0', 'end of request'],
    },
  ])('marks the prompt cache for $name and leaves the input as it was', async ({ history, marked }) => {
    const input: Message[] = [{ role: 'system', content: 'You are a test character.' }, ...history]
    const before = structuredClone(input)

    expect(breakpoints(await sentBody(input))).toEqual(marked)
    expect(input).toEqual(before)
  })

  it('leaves out blank text, which the Messages API rejects', async () => {
    const body = await sentBody([
      { role: 'system', content: 'You are a test character.' },
      { role: 'user', content: [{ type: 'text', text: ' ' }, { type: 'image', data: 'data:image/png;base64,AAAA' }] },
      { role: 'assistant', content: '' },
      { role: 'assistant', content: [{ type: 'text', text: '\n\n' }, call] },
      { role: 'user', content: [{ ...result, output: [{ type: 'text', text: '' }] }] },
    ])

    expect(body.messages.map(message => message.content.map(block => block.type))).toEqual([['image'], ['tool_use'], ['tool_result']])
    expect(body.messages[2].content[0].content).toEqual([])
  })

  it.each([
    ['https://proxy.example.com', 'https://proxy.example.com/v1/messages'],
    ['https://proxy.example.com/claude/', 'https://proxy.example.com/claude/v1/messages'],
    ['https://proxy.example.com/v1', 'https://proxy.example.com/v1/messages'],
  ])('sends chat with the base URL %s to %s, and lists the models beside it', async (baseUrl, endpoint) => {
    const requests = stubReplies(messagesReply([{ text: 'Ok.' }], 'end_turn'))
    await generateText((await claude({ baseUrl })).model, { input: 'Hi' })

    expect(requests[0].url).toBe(endpoint)

    const listed = stubReplies(Response.json({ data: [] }))
    const config = { apiKey: 'sk-ant-test', baseUrl }
    await providerAnthropic.extraMethods!.listModels!(config, await providerAnthropic.createProvider(config), { t: text => text })
    expect(listed[0].url).toBe(`${endpoint.replace(/messages$/, 'models')}?limit=1000`)
  })

  describe('a tool call of a reply that stopped early', () => {
    async function run(stopReason: string) {
      const requests = stubReplies(
        messagesReply([{ text: 'Let me look.' }, { call: 'call_1', name: 'get_weather', input: '{"city":"Paris"}' }, { text: 'Back soon.' }], stopReason),
        messagesReply([{ text: 'Ok.' }], 'end_turn'),
      )
      const execute = vi.fn(() => 'Sunny.')
      const getWeather = tool({ name: 'get_weather', inputSchema: { type: 'object', properties: { city: { type: 'string' } } }, execute })
      const events: TextEvent[] = []
      for await (const event of streamText((await claude()).model, { input: 'Weather?', tools: [getWeather] }))
        events.push(event)
      return { events, execute, requests }
    }
    /** What a listener sees finish, in order. */
    const finished = (events: TextEvent[]) => events.flatMap(event => event.type === 'content.end' ? [event.content.type === 'tool-result' && event.content.isError ? 'tool-error' : event.content.type] : [])
    const reasons = (events: TextEvent[]) => events.flatMap(event => event.type === 'step.end' ? [event.reason] : [])

    it.each([
      ['refusal', 'refusal'],
      ['model_context_window_exceeded', 'length'],
    ])('does not run after %s, fails for the listeners, and the turn ends', async (stopReason, reason) => {
      const { events, execute, requests } = await run(stopReason)

      expect(execute).not.toHaveBeenCalled()
      expect(requests).toHaveLength(1)
      expect(finished(events)).toEqual(['text', 'tool-call', 'text', 'tool-error'])
      expect(reasons(events)).toEqual([reason])
      expect(events.find(event => event.type === 'step.end')?.message.content).toMatchObject([{ type: 'text', text: 'Let me look.' }, { type: 'text', text: 'Back soon.' }])
    })

    it('does not run after max_tokens, and Claude reads why', async () => {
      const { events, execute, requests } = await run('max_tokens')

      expect(execute).not.toHaveBeenCalled()
      expect(reasons(events)).toEqual(['length', 'stop'])
      const body = await requests[1].json() as { messages: Array<{ content: Block[] }> }
      expect(body.messages.at(-1)?.content).toMatchObject([{ type: 'tool_result', tool_use_id: 'call_1', is_error: true }])
    })

    it('runs after tool_use, and the text after the call stays after it', async () => {
      const { events, execute } = await run('tool_use')

      expect(execute).toHaveBeenCalledOnce()
      expect(finished(events).slice(0, 4)).toEqual(['text', 'tool-call', 'text', 'tool-result'])
    })
  })
})
