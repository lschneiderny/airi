import type { AiriCard } from '../../types/airiCard'

import { PiniaColada } from '@pinia/colada'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, nextTick, toRaw } from 'vue'

import { DEFAULT_ARTISTRY_WIDGET_SPAWNING_PROMPT } from '../../constants/prompts/character-defaults'
import { useProviderStore } from '../providers/provider'
import { useAiriCardStore } from './airi-card'
import { useArtistryStore } from './artistry'
import { useConsciousnessStore } from './consciousness'
import { useSpeechStore } from './speech'
import { useVisionStore } from './vision'

vi.mock('vue-i18n', () => ({
  useI18n: () => ({ locale: { value: 'en' }, t: (key: string) => key }),
}))

vi.mock('../../database/repos/memory.repo')
vi.mock('../../database/repos/character-state.repo')

// Node has no IndexedDB. An in-memory driver replaces the IndexedDB mounts.
vi.mock('../../database/storage', async (importOriginal) => {
  const { createStorage } = await import('unstorage')
  const { default: memoryDriver } = await import('unstorage/drivers/memory')
  return {
    ...await importOriginal<typeof import('../../database/storage')>(),
    storage: createStorage({ driver: memoryDriver() }),
  }
})

/** The card that `initialize` creates first on a device without cards. */
function starterCardId(cards: ReturnType<typeof useAiriCardStore>) {
  return [...cards.cards.keys()][0]
}

function card(provider = '', model = ''): AiriCard {
  return {
    name: 'Imported card',
    version: '1.0.0',
    description: '',
    extensions: {
      airi: {
        avatarModels: [],
        modules: {
          consciousness: { provider, model },
          vision: { provider: '', model: '' },
          speech: { provider: '', model: '', voice_id: '' },
        },
        agents: {},
      },
    },
  }
}

describe('card inheritance with real module stores', () => {
  it('resolves profiles by character and rejects invalid updates without changing stored state', async () => {
    const cards = useAiriCardStore()
    await cards.initialize()
    expect(cards.getModules(starterCardId(cards)).performance).toBeUndefined()
    const uploaded = card()
    uploaded.extensions.airi.modules.performance = { expressiveness: 1.3, future: 'kept' }
    const id = await cards.addCard(uploaded, 'import')
    expect(cards.getModules(id).performance).toEqual({ expressiveness: 1.3, future: 'kept' })
    const original = JSON.parse(JSON.stringify(cards.getCard(id)))
    uploaded.extensions.airi.modules.performance = { expressiveness: 3 }
    await expect(cards.updateCard(id, uploaded)).rejects.toThrow()
    expect(JSON.parse(JSON.stringify(cards.getCard(id)))).toEqual(original)
  })
  beforeEach(() => {
    const pinia = createPinia()
    createApp({}).use(pinia).use(PiniaColada)
    setActivePinia(pinia)
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ recommended: {}, voices: [], data: [] }))))
  })

  afterEach(() => vi.unstubAllGlobals())

  // https://github.com/moeru-ai/airi/pull/2332
  // ROOT CAUSE:
  // Empty fields skipped runtime writes, so the previous card became the default.
  // The module stores now hold only the defaults. An activation does not write them.
  it('keeps the global defaults when a card with its own values becomes active', async () => {
    const consciousness = useConsciousnessStore()
    consciousness.activeProvider = 'global-provider'
    consciousness.activeModel = 'global-model'
    const cards = useAiriCardStore()
    await cards.initialize()
    const explicit = await cards.addCard(card('card-provider', 'card-model'), 'import')
    const inherited = await cards.addCard(card(), 'import')
    await cards.activateCard(explicit)
    expect(cards.getModules(explicit).consciousness).toEqual({ provider: 'card-provider', model: 'card-model' })
    expect(consciousness.activeProvider).toBe('global-provider')
    expect(consciousness.activeModel).toBe('global-model')
    await cards.activateCard(inherited)
    expect(cards.getModules(inherited).consciousness).toEqual({ provider: 'global-provider', model: 'global-model' })
    expect(consciousness.activeProvider).toBe('global-provider')
    expect(consciousness.activeModel).toBe('global-model')
  })

  // https://github.com/moeru-ai/airi/pull/2332
  it('does not inherit a model from a different provider', async () => {
    const vision = useVisionStore()
    vision.activeProvider = 'global-provider'
    vision.activeModel = 'global-model'
    const cards = useAiriCardStore()
    await cards.initialize()
    const uploaded = card()
    uploaded.extensions.airi.modules.vision.provider = 'another-provider'
    const id = await cards.addCard(uploaded, 'import')
    await cards.activateCard(id)
    expect(cards.getModules(id).vision).toEqual({ provider: 'another-provider', model: '' })
    expect(vision.activeProvider).toBe('global-provider')
    expect(vision.activeModel).toBe('global-model')
  })

  // https://github.com/moeru-ai/airi/pull/2332
  // ROOT CAUSE:
  //
  // Cards from before v0.12.0 stored the unset global speech, `speech-noop`. It overrode the global speech,
  // so replies sent no speech request.
  //
  // We fixed this by giving a card no None for speech. A stored `speech-noop` inherits the global speech.
  it('speaks with the global speech setting for a card that stores the old no-speech placeholder', async () => {
    const speech = useSpeechStore()
    speech.activeSpeechProvider = 'speech-provider'
    speech.activeSpeechModel = 'global-model'
    speech.activeSpeechVoiceId = 'global-voice'
    const cards = useAiriCardStore()
    const old = card()
    old.extensions.airi.modules.speech.provider = 'speech-noop'
    cards.cards.set('default', old)

    await cards.initialize()

    expect(cards.getModules('default').speech).toEqual({ provider: 'speech-provider', model: 'global-model', voice_id: 'global-voice' })
    expect(speech.activeSpeechProvider).toBe('speech-provider')
  })

  it('keeps the default artistry instruction on a fresh profile', async () => {
    const cards = useAiriCardStore()
    await cards.initialize()
    expect(cards.activeCard?.extensions.airi.modules.artistry?.widgetInstruction).toBe(DEFAULT_ARTISTRY_WIDGET_SPAWNING_PROMPT)
    expect(cards.systemPrompt).toContain(DEFAULT_ARTISTRY_WIDGET_SPAWNING_PROMPT)
  })

  it('restores defaults when an active override is cleared in the editor', async () => {
    const consciousness = useConsciousnessStore()
    consciousness.activeProvider = 'global-provider'
    consciousness.activeModel = 'global-model'
    const cards = useAiriCardStore()
    await cards.initialize()
    const id = await cards.addCard(card('card-provider', 'card-model'), 'import')
    await cards.activateCard(id)
    await cards.updateCard(id, card())
    expect(consciousness.activeProvider).toBe('global-provider')
    expect(consciousness.activeModel).toBe('global-model')
  })

  it('inherits a model only within the same provider', async () => {
    const consciousness = useConsciousnessStore()
    consciousness.activeProvider = 'global-provider'
    consciousness.activeModel = 'global-model'
    const cards = useAiriCardStore()
    await cards.initialize()
    const id = await cards.addCard(card('global-provider'), 'import')
    await cards.activateCard(id)
    expect(consciousness.activeModel).toBe('global-model')
    expect(cards.activeCard?.extensions.airi.modules.consciousness.model).toBe('')
  })

  it('keeps imported cards without an AIRI extension inherited', async () => {
    const consciousness = useConsciousnessStore()
    consciousness.activeProvider = 'global-provider'
    consciousness.activeModel = 'global-model'
    const cards = useAiriCardStore()
    await cards.initialize()
    const id = await cards.addCard({ name: 'Portable card', version: '1.0.0', description: '' }, 'import')
    expect(cards.getCard(id)?.extensions.airi.modules.consciousness).toEqual({ provider: '', model: '' })
  })

  it('preserves imported extension fields while filling module defaults', async () => {
    const cards = useAiriCardStore()
    await cards.initialize()
    const uploaded = card()
    const extensions = {
      other: { theme: 'blue' },
      airi: {
        ...uploaded.extensions.airi,
        importedMetadata: { revision: 2 },
        modules: {
          ...uploaded.extensions.airi.modules,
          customModule: { enabled: true },
          speech: { ...uploaded.extensions.airi.modules.speech, customVoiceOptions: { volume: 0.7 }, rate: 1.2 },
        },
      },
    }
    const id = await cards.addCard({ ...uploaded, extensions }, 'import')
    expect(cards.getCard(id)?.extensions).toMatchObject(extensions)
  })

  it('does not restore a removed provider from saved defaults', async () => {
    const consciousness = useConsciousnessStore()
    consciousness.activeProvider = 'removed-provider'
    consciousness.activeModel = 'global-model'
    const cards = useAiriCardStore()
    await cards.initialize()
    const id = await cards.addCard(card('removed-provider', 'card-model'), 'import')
    await cards.activateCard(id)
    await cards.clearProviderSelections('removed-provider')
    expect(cards.moduleDefaults?.consciousness).toEqual({ provider: '', model: '' })
    expect(cards.getCard(id)?.extensions.airi.modules.consciousness).toEqual({ provider: '', model: '' })
    await cards.activateCard(starterCardId(cards))
    expect(consciousness.activeProvider).toBe('')
    expect(consciousness.activeModel).toBe('')
  })

  // https://github.com/moeru-ai/airi/issues/3154
  // ROOT CAUSE: Deleting a provider cleared only the defaults and the active card.
  // An inactive card restored the deleted provider when it became active.
  it('clears a deleted provider from inactive cards (Issue #3154)', async () => {
    const cards = useAiriCardStore()
    await cards.initialize()
    const uploaded = card('removed-provider', 'card-model')
    uploaded.extensions.airi.modules.speech = { provider: 'removed-provider', model: 'tts-1', voice_id: 'alloy' }
    const id = await cards.addCard(uploaded, 'import')
    expect(cards.activeCardId).not.toBe(id)

    await cards.clearProviderSelections('removed-provider')

    expect(cards.getCard(id)?.extensions.airi.modules.consciousness).toEqual({ provider: '', model: '' })
    expect(cards.getCard(id)?.extensions.airi.modules.speech).toEqual({ provider: '', model: '', voice_id: '' })
    await cards.activateCard(id)
    expect(useConsciousnessStore().activeProvider).not.toBe('removed-provider')
    expect(useSpeechStore().activeSpeechProvider).toBe('speech-noop')
  })

  it('does not inherit a voice from a different speech model', async () => {
    const speech = useSpeechStore()
    speech.activeSpeechProvider = 'speech-provider'
    speech.activeSpeechModel = 'global-model'
    speech.activeSpeechVoiceId = 'global-voice'
    const cards = useAiriCardStore()
    await cards.initialize()
    const uploaded = card()
    uploaded.extensions.airi.modules.speech.model = 'card-model'
    const id = await cards.addCard(uploaded, 'import')
    await cards.activateCard(id)
    expect(cards.getModules(id).speech).toEqual({ provider: 'speech-provider', model: 'card-model', voice_id: '' })
    expect(cards.getModules(starterCardId(cards)).speech).toEqual({ provider: 'speech-provider', model: 'global-model', voice_id: 'global-voice' })
    expect(speech.activeSpeechModel).toBe('global-model')
    expect(speech.activeSpeechVoiceId).toBe('global-voice')
  })

  it('keeps inherited defaults in step when a module store changes an inherited selection later', async () => {
    // ROOT CAUSE:
    //
    // Inherited defaults were remembered only when a card applied. A module store that changed an inherited selection
    // afterwards, such as a voice catalog that picks a voice once it loads, left the defaults stale, so replies
    // resolved speech from the old selection.
    //
    // The fix keeps inherited defaults in step with the runtime modules. Source: upstream moeru-ai/airi#3103.
    const speech = useSpeechStore()
    speech.activeSpeechProvider = 'speech-provider'
    speech.activeSpeechModel = 'global-model'
    speech.activeSpeechVoiceId = 'global-voice'
    const cards = useAiriCardStore()
    await cards.initialize()

    speech.activeSpeechVoiceId = 'voice-picked-later'

    await vi.waitFor(() => expect(cards.getModules(cards.activeCardId).speech).toMatchObject({
      provider: 'speech-provider',
      model: 'global-model',
      voice_id: 'voice-picked-later',
    }))
  })

  // ROOT CAUSE:
  //
  // Selecting Apple Vision stored an empty model on the card before the catalog
  // loaded. The catalog default changed only the runtime model, so applying the
  // card again restored the empty model.
  //
  // The vision store now holds the default, and the selection stores the catalog default there.
  // An activation does not write the vision store.
  it('keeps the catalog default of a selected vision provider when the card applies again', async () => {
    const cards = useAiriCardStore()
    await cards.initialize()
    useProviderStore().providerRuntimeState = {
      'apple-vision': { models: [], defaultModel: 'system', modelStatus: 'ready', modelError: null },
    }

    await useVisionStore().selectProvider('apple-vision')
    expect(useVisionStore()).toMatchObject({ enabled: true, activeProvider: 'apple-vision', activeModel: 'system' })
    expect(cards.activeCard?.extensions.airi.modules.vision).toEqual({ provider: '', model: '' })

    await cards.activateCard(cards.activeCardId)

    expect(useVisionStore()).toMatchObject({ activeProvider: 'apple-vision', activeModel: 'system' })
    expect(cards.getModules(cards.activeCardId).vision).toEqual({ provider: 'apple-vision', model: 'system' })
  })

  it('keeps artistry models and options within their provider', async () => {
    const artistry = useArtistryStore()
    artistry.globalProvider = 'comfyui'
    artistry.globalModel = 'global-model'
    artistry.globalProviderOptions = { workflow: 'global-workflow' }
    const cards = useAiriCardStore()
    await cards.initialize()
    const uploaded = card()
    uploaded.extensions.airi.modules.artistry = { enabled: true, provider: 'replicate', model: '' }
    const id = await cards.addCard(uploaded, 'import')
    await cards.activateCard(id)
    expect(artistry.activeProvider).toBe('replicate')
    expect(artistry.activeModel).toBe('')
    expect(artistry.providerOptions).toBeUndefined()
    await cards.activateCard(starterCardId(cards))
    expect(artistry.activeModel).toBe('global-model')
    expect(artistry.providerOptions).toEqual({ workflow: 'global-workflow' })
  })

  it('keeps the defaults of a follower unchanged after a card snapshot', async () => {
    const leader = createPinia()
    createApp({}).use(leader).use(PiniaColada)
    setActivePinia(leader)
    const consciousness = useConsciousnessStore(leader)
    consciousness.activeProvider = 'global-provider'
    consciousness.activeModel = 'global-model'
    const cards = useAiriCardStore(leader)
    await cards.initialize()
    const id = await cards.addCard(card('card-provider', 'card-model'), 'import')
    await cards.activateCard(id)
    const snapshot = structuredClone({
      cards: toRaw(cards.cards),
      activeCardId: cards.activeCardId,
    })

    const follower = createPinia()
    createApp({}).use(follower).use(PiniaColada)
    setActivePinia(follower)
    const followerConsciousness = useConsciousnessStore(follower)
    followerConsciousness.activeProvider = 'global-provider'
    followerConsciousness.activeModel = 'global-model'
    const followerCards = useAiriCardStore(follower)
    const updates = vi.fn()
    followerConsciousness.$subscribe(updates, { flush: 'sync' })
    followerCards.$patch(snapshot)
    await nextTick()
    // Applying a card snapshot must not start another runtime transition.
    expect(updates).not.toHaveBeenCalled()
    await followerCards.initialize()
    expect(followerCards.getModules(id).consciousness).toEqual({ provider: 'card-provider', model: 'card-model' })
    await followerCards.activateCard(starterCardId(followerCards))
    expect(followerConsciousness.activeProvider).toBe('global-provider')
    expect(followerConsciousness.activeModel).toBe('global-model')
  })
})
