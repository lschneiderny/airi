import type { GenerationProvider } from '@proj-airi/provider-inference'

import type { Conversation, GenerationRound } from '../messages/types'
import type { LlmUsage, StreamOptions } from '../types/llm'

import process from 'node:process'

import { readFileSync, writeFileSync } from 'node:fs'

import { getDefinedProvider, getGenerationProvider } from '@proj-airi/provider-inference'
import { tool } from '@xsai/text'
import { chat } from '@xsai/text-chat'
import { expect, it, vi } from 'vitest'

import { streamFrom } from './llm-service'

// Replays replies that real providers sent, so a change of the SDK that reads them meets real framing: the order of
// the chunks, usage chunks, and fields that only one provider sends. The package README says how to record a file
// again ("Recorded provider replies").

/**
 * One HTTP exchange of a recorded turn. The strings of `response.body` join to the body that the provider sent. They
 * are split after each blank line, so one event reads as one line. No test reads `request`: it shows what was asked.
 */
interface Exchange {
  request: { url: string, body: unknown }
  response: { status: number, contentType: string, body: string[] }
}

const recording = process.env.AIRI_RECORD_PROVIDER_STREAM
/** A recording goes out through this one, because the Claude test replaces the global `fetch`. */
const network = globalThis.fetch
/** A recording waits for the provider, and a local model can take a minute to load. */
const timeout = recording ? 180_000 : undefined

/**
 * A `fetch` that answers with the exchanges of one file in `fixtures/provider-streams/`, in their order. When
 * `AIRI_RECORD_PROVIDER_STREAM` names the file, it sends each request to the provider, and `save` writes the file anew.
 */
function wire(file: string) {
  const path = new URL(`../../fixtures/provider-streams/${file}`, import.meta.url)
  const records = recording === file
  const exchanges: Exchange[] = records ? [] : JSON.parse(readFileSync(path, 'utf8'))
  let sent = 0
  const answer: typeof globalThis.fetch = async (input, init) => {
    if (records) {
      // Only the content type is kept, so no credential, account, or request header reaches the file.
      const request = new Request(input, init)
      const asked: unknown = JSON.parse(await request.clone().text())
      const response = await network(request)
      // An error reply, such as the answer to an expired key, is no recording. The runtime reports it.
      if (!response.ok)
        return response
      const body = await response.text()
      const contentType = response.headers.get('content-type') ?? ''
      exchanges.push({ request: { url: request.url, body: asked }, response: { status: response.status, contentType, body: body.split(/(?<=\n\n)/) } })
    }
    const exchange = exchanges[sent++]
    if (!exchange)
      throw new Error(`${file} holds ${exchanges.length} exchanges, and the runtime sent request ${sent}`)
    return new Response(exchange.response.body.join(''), { status: exchange.response.status, headers: { 'content-type': exchange.response.contentType } })
  }
  return {
    fetch: answer,
    save: () => {
      if (records)
        writeFileSync(path, `${JSON.stringify(exchanges, null, 2)}\n`)
    },
  }
}

/** The provider that a recording replays through. The key matters only while a file is recorded. */
function chatCompletions(config: { baseURL: string, fetch: typeof globalThis.fetch, apiKey?: string, headers?: Record<string, string>, reasoningEffort?: 'none' | 'low' }): GenerationProvider {
  const { reasoningEffort, fetch, ...endpoint } = config
  return {
    generation: model => ({
      protocol: 'chat-completions',
      config: { model, baseURL: config.baseURL, ...(reasoningEffort ? { reasoningEffort } : {}) },
      model: chat({
        ...endpoint,
        model,
        fetch: async request => fetch(request.url, { method: request.method, headers: request.headers, body: await request.text(), signal: request.signal }),
      }),
    }),
  }
}

const weatherQuestion: Conversation = { turns: [
  { type: 'system', id: 'system', authority: 'system', content: [{ type: 'text', text: 'You are a weather desk. Read the weather with the get_weather tool, then answer in one short sentence.' }] },
  { type: 'user', id: 'user', content: [{ type: 'text', text: 'What is the weather in Paris right now?' }] },
] }

const weatherTool = tool({
  name: 'get_weather',
  description: 'Reads the current weather of a city.',
  inputSchema: { type: 'object', properties: { city: { type: 'string' } }, required: ['city'] },
  execute: () => 'Sunny, 21 degrees Celsius.',
})

/**
 * Runs one turn against a recording and returns what the runtime made of the provider's replies. A recorded turn is
 * written only when it is complete, so a turn that fails halfway leaves the old file.
 */
async function generate(file: string, request: (fetch: typeof globalThis.fetch) => { model: string, chatProvider: GenerationProvider, conversation: Conversation, options?: StreamOptions }) {
  const { fetch, save } = wire(file)
  const input = request(fetch)
  const rounds: GenerationRound[] = []
  const streamed = { text: '', reasoning: '' }
  let usage: LlmUsage | undefined
  await streamFrom({
    ...input,
    options: {
      ...input.options,
      onGeneratedTurn: (turn) => { rounds.push(...turn.rounds) },
      onStreamEvent: (event) => {
        if (event.type === 'text-delta')
          streamed.text += event.text
        if (event.type === 'reasoning-delta')
          streamed.reasoning += event.text
      },
      onUsage: (total) => { usage = total },
    },
  })
  save()
  return {
    streamed,
    usage,
    rounds: rounds.map(round => ({
      text: round.content.flatMap(part => part.type === 'text' ? [part.text] : []).join(''),
      toolCalls: round.toolInvocations.map(call => ({ name: call.name, arguments: call.arguments, execution: call.execution })),
      finishReason: round.modelCall?.finishReason,
      usage: round.modelCall?.usage,
    })),
  }
}

/** The tool call round of the weather turn, apart from its usage. Providers space the arguments differently. */
function weatherCall(argumentsText: string) {
  return {
    text: '',
    toolCalls: [{
      name: 'get_weather',
      arguments: argumentsText,
      execution: { status: 'succeeded', output: [{ type: 'text', text: 'Sunny, 21 degrees Celsius.' }] },
    }],
    finishReason: 'tool-calls',
  }
}

// Ollama sends thinking in `reasoning`, the whole tool call in one chunk, and usage in a last chunk without choices.
it('reads a turn with a tool call from Ollama', async () => {
  const turn = await generate('ollama-tool-call.json', fetch => ({
    model: 'qwen3.5:4b',
    chatProvider: chatCompletions({ baseURL: 'http://localhost:11434/v1/', fetch, reasoningEffort: 'low' }),
    conversation: weatherQuestion,
    options: { tools: [weatherTool] },
  }))

  expect(turn.rounds).toEqual([
    { ...weatherCall('{"city":"Paris"}'), usage: { inputTokens: 301, outputTokens: 78, totalTokens: 379, cacheReadInputTokens: 0 } },
    {
      text: 'The weather in Paris right now is sunny with a temperature of 21 degrees Celsius.',
      toolCalls: [],
      finishReason: 'stop',
      usage: { inputTokens: 403, outputTokens: 58, totalTokens: 461, cacheReadInputTokens: 378 },
    },
  ])
  expect(turn.streamed.text).toBe('The weather in Paris right now is sunny with a temperature of 21 degrees Celsius.')
  expect(turn.streamed.reasoning).toBe(
    'The user is asking for the current weather in Paris. I need to use the get_weather tool to find out what the weather is currently in Paris. The tool requires a city parameter, and "Paris" should be provided as the city name.'
    + 'The weather tool returned information about Paris: "Sunny, 21 degrees Celsius." Now I need to answer the user\'s question in one short sentence as per the instructions.',
  )
  expect(turn.usage).toEqual({ inputTokens: 704, outputTokens: 136, totalTokens: 840, cacheReadInputTokens: 378, source: 'reported' })
}, timeout)

it('reads a reply that Ollama cut at the output token limit', async () => {
  const turn = await generate('ollama-output-limit.json', fetch => ({
    model: 'qwen3.5:4b',
    chatProvider: chatCompletions({ baseURL: 'http://localhost:11434/v1/', fetch, reasoningEffort: 'none' }),
    conversation: { turns: [{ type: 'user', id: 'user', content: [{ type: 'text', text: 'Count from 1 to 50, one number per line.' }] }] },
    options: { maxTokens: 12 },
  }))

  expect(turn.rounds).toEqual([{
    text: '1\n2\n3\n4\n5\n6',
    toolCalls: [],
    finishReason: 'length',
    usage: { inputTokens: 26, outputTokens: 12, totalTokens: 38, cacheReadInputTokens: 0 },
  }])
  expect(turn.streamed.text).toBe('1\n2\n3\n4\n5\n6')
  expect(turn.usage).toEqual({ inputTokens: 26, outputTokens: 12, totalTokens: 38, cacheReadInputTokens: 0, source: 'reported' })
}, timeout)

// OpenCode Go sends the name of the tool and its arguments in separate chunks, and the last piece of the arguments
// with the finish reason.
it('reads a turn with a tool call from OpenCode Go', async () => {
  const turn = await generate('opencode-go-tool-call.json', fetch => ({
    model: 'glm-5.3-flash',
    chatProvider: chatCompletions({
      baseURL: 'https://opencode.ai/inference/go/v1/',
      fetch,
      apiKey: process.env.OPENCODE_GO_API_KEY ?? 'replayed',
      headers: { 'User-Agent': 'Project-AIRI' },
    }),
    conversation: weatherQuestion,
    // OpenCode Go refuses a request without a session.
    options: { tools: [weatherTool], headers: { 'x-opencode-session': 'recorded-streams' } },
  }))

  expect(turn.rounds).toEqual([
    { ...weatherCall('{"city": "Paris"}'), usage: { inputTokens: 189, outputTokens: 12, totalTokens: 201, cacheReadInputTokens: 0, reasoningTokens: 0 } },
    {
      text: 'It\'s sunny in Paris right now, with a temperature of 21°C.',
      toolCalls: [],
      finishReason: 'stop',
      usage: { inputTokens: 213, outputTokens: 18, totalTokens: 231, cacheReadInputTokens: 0, reasoningTokens: 0 },
    },
  ])
  expect(turn.streamed).toEqual({ text: 'It\'s sunny in Paris right now, with a temperature of 21°C.', reasoning: '' })
  expect(turn.usage).toEqual({ inputTokens: 402, outputTokens: 30, totalTokens: 432, cacheReadInputTokens: 0, reasoningTokens: 0, source: 'reported' })
}, timeout)

// The file holds the exchanges of the native Messages API: named events, pings, and tool arguments as pieces of JSON.
// The Claude provider takes no `fetch` of its own, so the recording answers the global one.
it('reads a turn with a tool call from the Claude Messages API', async () => {
  const apiKey = process.env.ANTHROPIC_API_KEY ?? 'replayed'
  const chatProvider = getGenerationProvider(await getDefinedProvider('anthropic')!.createProvider({ apiKey }))!
  const turn = await generate('anthropic-messages-tool-call.json', (fetch) => {
    vi.stubGlobal('fetch', fetch)
    return { model: 'claude-haiku-5-5', chatProvider, conversation: weatherQuestion, options: { tools: [weatherTool] } }
  }).finally(() => vi.unstubAllGlobals())

  expect(turn.rounds).toEqual([
    { ...weatherCall('{"city": "Paris"}'), usage: { inputTokens: 412, outputTokens: 50, totalTokens: 462, cacheReadInputTokens: 0, cacheCreationInputTokens: 0, reasoningTokens: 0 } },
    {
      text: 'It\'s sunny in Paris right now, at 21°C.',
      toolCalls: [],
      finishReason: 'stop',
      usage: { inputTokens: 483, outputTokens: 20, totalTokens: 503, cacheReadInputTokens: 0, cacheCreationInputTokens: 0, reasoningTokens: 0 },
    },
  ])
  expect(turn.streamed).toEqual({ text: 'It\'s sunny in Paris right now, at 21°C.', reasoning: '' })
  expect(turn.usage).toEqual({ inputTokens: 895, outputTokens: 70, totalTokens: 965, cacheReadInputTokens: 0, cacheCreationInputTokens: 0, reasoningTokens: 0, source: 'reported' })
}, timeout)
