import type { GenerationProvider } from '@proj-airi/provider-inference'

import type { Recipe } from '../recipes'

import en from '@proj-airi/i18n/locales/en'

import { composePrompt } from '@proj-airi/stage-shared/stage-contract'
import { createPinia, disposePinia } from 'pinia'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { render } from 'vitest-browser-vue'
import { defineComponent, h } from 'vue'
import { createI18n } from 'vue-i18n'

import { useLlmToolsStore } from '../ai/chat-llm/tools'
import { useMemoryStore } from '../memory'
import { useProviderStore } from '../providers/provider'
import { useCardAsk } from './card-ask'
import { useChatPrompt } from './prompt'
import { composeCardAskPrompt } from './prompt-recipe'
import { useChatSessionStore } from './session-store'

const recipe: Recipe = { id: 'user:chess', name: 'Chess', description: 'Plays chess.', instructions: 'Answer with one move.', keywords: [], source: 'user', enabled: true, approved: true }

function cardOf(name: string, systemPrompt: string, model: string) {
  const modules = { consciousness: { provider: 'openai', model }, vision: { provider: '', model: '' }, speech: { provider: '', model: '', voice_id: '' } }
  return { name, version: '1.0', systemPrompt, extensions: { airi: { agents: {}, modules } } }
}

afterEach(() => {
  vi.restoreAllMocks()
  localStorage.clear()
})

it('asks the character that owns the session, with her composed prompt, the recipe steps in the card segment, and no tools', async () => {
  localStorage.setItem('airi-cards', JSON.stringify([
    ['on-stage', cardOf('Ada', 'You are Ada.', 'ada-model')],
    ['owner', cardOf('Bea', 'You are Bea.', 'bea-model')],
  ]))
  localStorage.setItem('airi-card-active-id', 'on-stage')
  const pinia = createPinia()
  let ask!: ReturnType<typeof useCardAsk>['ask']
  let buildChatPromptSegments!: ReturnType<typeof useChatPrompt>['buildChatPromptSegments']
  const view = render(defineComponent({ setup() {
    ask = useCardAsk().ask
    buildChatPromptSegments = useChatPrompt().buildChatPromptSegments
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
  useLlmToolsStore(pinia).addTools({ id: 'fixture', type: 'function', function: { name: 'fixture', parameters: { type: 'object', properties: {} } }, execute: async () => 'ok' })

  const requests: Array<{ model: string, tools?: unknown, messages: Array<{ role: string, content: unknown }> }> = []
  const provider: GenerationProvider = { generation: model => ({ protocol: 'chat-completions', config: {
    model,
    baseURL: 'https://example.com/v1/',
    fetch: async (_url: RequestInfo | URL, init?: RequestInit) => {
      requests.push(JSON.parse(String(init?.body)))
      return new Response('data: {"choices":[{"index":0,"delta":{"content":"{\\"move\\":\\"e4\\"}"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n', { headers: { 'Content-Type': 'text/event-stream' } })
    },
  } }) }
  vi.spyOn(useProviderStore(pinia), 'getChatProviderInstance').mockResolvedValue(provider)

  expect(await ask({ recipe, sessionId, card: 'board', text: 'An empty board.', prompt: 'Your move?' })).toEqual({ value: { move: 'e4' } })

  expect(requests).toHaveLength(1)
  const [request] = requests
  expect(request!.model).toBe('bea-model')
  expect(request!.tools).toBeUndefined()
  const segments = buildChatPromptSegments({ characterId: 'owner', cardSupplement: composeCardAskPrompt(recipe) })
  expect(request!.messages[0]).toEqual({ role: 'system', content: composePrompt(segments).text })
  const cardSegment = segments.find(segment => segment.id === 'card')!.text
  expect(cardSegment).toContain('You are Bea.')
  expect(cardSegment).toContain('Recipe steps:\nAnswer with one move.')
  expect(request!.messages[0]!.content).toContain('The owner likes the Dutch.')
  expect(JSON.stringify(request)).not.toContain('You are Ada.')
  expect(JSON.stringify(request!.messages[1])).toContain('Your move?')
  expect(sessions.getSessionMessages(sessionId)).toEqual([])
})
