import type { GenerationProvider } from '@proj-airi/provider-inference'

import type { Recipe } from '../recipes'

import en from '@proj-airi/i18n/locales/en'

import { createOpenAICompatibleProvider } from '@proj-airi/provider-inference'
import { seedCachedCharacters, seedProfileSetting } from '@proj-airi/stage-shared/storage'
import { createPinia, disposePinia } from 'pinia'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { render } from 'vitest-browser-vue'
import { defineComponent, h } from 'vue'
import { createI18n } from 'vue-i18n'

import { useLlmToolsStore } from '../ai/chat-llm/tools'
import { useLlmToolsetPromptsStore } from '../ai/chat-llm/toolset-prompts'
import { useMemoryStore } from '../memory'
import { useProviderStore } from '../providers/provider'
import { useCardAsk } from './card-ask'
import { useChatSessionStore } from './session-store'

const recipe: Recipe = { id: 'user:chess', name: 'Chess', description: 'Plays chess.', instructions: 'Answer with one move.', keywords: [], source: 'user', enabled: true, approved: true }

function cardOf(name: string, systemPrompt: string, model: string) {
  const modules = { consciousness: { provider: 'openai', model }, vision: { provider: '', model: '' }, speech: { provider: '', model: '', voice_id: '' }, artistry: { provider: '', model: '', widgetInstruction: 'Spawn a widget for each picture.' } }
  return { name, version: '1.0', systemPrompt, extensions: { airi: { agents: {}, modules } } }
}

afterEach(() => {
  vi.restoreAllMocks()
})

// The answer goes to a script that can have the network, so the prompt holds nothing of the memory of the owner. The
// script reads no cue and calls no tool, so the prompt teaches neither.
it('asks the character that owns the session with her persona, her register, and the recipe steps only', async () => {
  seedCachedCharacters([
    ['on-stage', cardOf('Ada', 'You are Ada.', 'ada-model')],
    ['owner', cardOf('Bea', 'You are Bea.', 'bea-model')],
  ])
  seedProfileSetting('card.active-id', 'on-stage')
  const pinia = createPinia()
  let ask!: ReturnType<typeof useCardAsk>['ask']
  const view = render(defineComponent({ setup() {
    ask = useCardAsk().ask
    return () => h('div')
  } }), { global: { plugins: [pinia, createI18n({ legacy: false, locale: 'en', messages: { en } })] } })
  onTestFinished(() => {
    view.unmount()
    disposePinia(pinia)
  })
  const sessions = useChatSessionStore(pinia)
  await sessions.initialize()
  const sessionId = await sessions.createSession('owner', { setActive: false })
  const memory = useMemoryStore(pinia)
  await memory.ready()
  await memory.write({ description: 'The owner likes the Dutch.', body: 'Always.' }, 'owner')
  onTestFinished(() => memory.resetState())
  useLlmToolsStore(pinia).addTools({ id: 'fixture', name: 'fixture', inputSchema: { schema: { type: 'object', properties: {} } }, execute: async () => 'ok' })
  useLlmToolsetPromptsStore(pinia).registerToolsetPrompts('fixture', [{ id: 'fixture', title: 'Fixture', content: 'Call the fixture tool.' }])

  const requests: Array<{ model: string, tools?: unknown, messages: Array<{ role: string, content: unknown }> }> = []
  const provider: GenerationProvider = createOpenAICompatibleProvider({
    baseURL: 'https://example.com/v1/',
    fetch: async (request) => {
      requests.push(await request.json())
      return new Response('data: {"choices":[{"index":0,"delta":{"content":"{\\"move\\":\\"e4\\"}"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n', { headers: { 'Content-Type': 'text/event-stream' } })
    },
  })
  vi.spyOn(useProviderStore(pinia), 'getChatProviderInstance').mockResolvedValue(provider)

  expect(await ask({ recipe, sessionId, card: 'board', text: 'An empty board.', prompt: 'Your move?' })).toEqual({ value: { move: 'e4' } })

  expect(requests).toHaveLength(1)
  const [request] = requests
  expect(request!.model).toBe('bea-model')
  expect(request!.tools).toBeUndefined()
  const system = String(request!.messages[0]!.content)
  expect(system).toContain('You are Bea.')
  expect(system).toContain('You are talking with them out loud.')
  expect(system).toContain('Your reply goes back to the card, not to the chat')
  expect(system).toContain('When your JSON has a `line`')
  expect(system).toContain('Purpose: Plays chess.\nRecipe steps:\nAnswer with one move.')
  expect(system).not.toContain('The owner likes the Dutch.')
  expect(system).not.toContain('builtIn_readMemory')
  expect(system).not.toContain('<|')
  expect(system).not.toContain('Call the fixture tool.')
  expect(system).not.toContain('Spawn a widget for each picture.')
  expect(JSON.stringify(request)).not.toContain('You are Ada.')
  expect(JSON.stringify(request!.messages[1])).toContain('Your move?')
  expect(sessions.getSessionMessages(sessionId)).toEqual([])
})
