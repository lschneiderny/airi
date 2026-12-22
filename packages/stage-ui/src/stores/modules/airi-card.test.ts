import type { SyncedPiniaRuntime } from 'pinia-plugin-synced'

import type { AiriCard } from './airi-card'

import { DEFAULT_CHARACTER_PROFILE, initialCharacterState } from '@proj-airi/stage-shared/character-state'
import { createPinia, disposePinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick, toRaw } from 'vue'

import { characterStateRepo } from '../../database/repos/character-state.repo'
import { chatSessionsRepo } from '../../database/repos/chat-sessions.repo'
import { memoryRepo } from '../../database/repos/memory.repo'
import { trashRepo } from '../../database/repos/trash.repo'
import { endTenures, holdTenure } from '../../test/leader-tenure'
import { characterStateContext, useCharacterStateStore } from '../character-state'
import { useDisplayModelsStore } from '../display-models'
import { useProviderConfigStore } from '../providers/config'
import { useSettingsStageModel } from '../settings/stage-model'
import { useAiriCardStore } from './airi-card'
import { useConsciousnessStore } from './consciousness'
import { useSpeechStore } from './speech'
import { useVisionStore } from './vision'

const { resetArtistryToGlobal } = vi.hoisted(() => ({
  resetArtistryToGlobal: vi.fn(),
}))

// Vitest runs these store tests in Node, which has no IndexedDB. The stage-model
// watcher asks the display-model store to resolve IDs, so an in-memory driver
// replaces the IndexedDB mounts.
vi.mock('../../database/storage', async (importOriginal) => {
  const { createStorage } = await import('unstorage')
  const { default: memoryDriver } = await import('unstorage/drivers/memory')
  return {
    ...await importOriginal<typeof import('../../database/storage')>(),
    storage: createStorage({ driver: memoryDriver() }),
  }
})

vi.mock('../../database/repos/memory.repo')
vi.mock('../../database/repos/character-state.repo')

vi.mock('./artistry', async () => {
  const { defineStore } = await import('pinia')

  return {
    useArtistryStore: defineStore('artistry', {
      state: () => ({
        globalProvider: 'mock-artistry-provider',
        globalModel: 'mock-artistry-model',
        globalPromptPrefix: 'mock-artistry-prefix',
        globalProviderOptions: {},
        activeProvider: 'mock-artistry-provider',
        activeModel: 'mock-artistry-model',
        defaultPromptPrefix: 'mock-artistry-prefix',
        providerOptions: {},
      }),
      actions: {
        resetToGlobal: resetArtistryToGlobal,
      },
    }),
  }
})

vi.mock('./consciousness', async () => {
  const { defineStore } = await import('pinia')

  return {
    useConsciousnessStore: defineStore('consciousness', {
      state: () => ({
        activeProvider: 'mock-consciousness-provider',
        activeModel: 'mock-consciousness-model',
      }),
    }),
  }
})

vi.mock('./vision', async () => {
  const { defineStore } = await import('pinia')

  return {
    useVisionStore: defineStore('vision', {
      state: () => ({
        activeProvider: 'mock-vision-provider',
        activeModel: 'mock-vision-model',
      }),
      actions: {
        resetModelSelection() {
          this.activeModel = ''
        },
        // The real action loads the catalog into the provider store. Each test
        // writes that catalog state itself.
        async loadModelsForProvider() {},
      },
    }),
  }
})

const { i18nLocale } = vi.hoisted(() => ({
  i18nLocale: { value: 'en' },
}))

vi.mock('vue-i18n', () => ({
  useI18n: () => ({
    t: (key: string) => key,
    locale: i18nLocale,
  }),
}))

/** A synced runtime that reports a fixed role on subscribe, like the plugin. */
function leadershipRuntime(isLeader: boolean): SyncedPiniaRuntime {
  return {
    addRole: vi.fn(() => vi.fn()),
    dispose: vi.fn(),
    getLeaderId: vi.fn(),
    getParticipantCount: vi.fn(() => 1),
    getParticipants: vi.fn(() => []),
    getRoles: vi.fn(() => []),
    isLeader: () => isLeader,
    onCoordinationChange: vi.fn(() => vi.fn()),
    onLeadershipChange: vi.fn((listener: (isLeader: boolean) => void) => {
      listener(isLeader)
      return vi.fn()
    }),
    participantId: 'airi-card-test',
    plugin: vi.fn(),
  }
}

/**
 * @example
 * describe('airi-card store', () => {})
 */
describe('airi-card store', () => {
  let testPinia: ReturnType<typeof createPinia>

  beforeEach(async () => {
    await memoryRepo.clear()
    testPinia = createPinia()
    setActivePinia(testPinia)
    resetArtistryToGlobal.mockClear()
    useSpeechStore().$patch({
      activeSpeechProvider: 'mock-speech-provider',
      activeSpeechModel: 'mock-speech-model',
      activeSpeechVoiceId: 'mock-speech-voice',
    })
  })

  // A store action makes its Pinia active, so work that outlives a test can change the active Pinia.
  // Read a store after an await through `testPinia`. Production has one Pinia, so this affects only tests.
  afterEach(() => {
    endTenures()
    disposePinia(testPinia)
    vi.unstubAllGlobals()
  })

  it('migrates retired provider instances on saved cards without losing their local content', async () => {
    const cardStore = useAiriCardStore()
    const providers = useProviderConfigStore()
    providers.providers['saved-hosted-instance'] = {
      id: 'saved-hosted-instance',
      definitionId: 'official-provider',
      config: {},
      configuredBy: 'user',
      status: 'configured',
    }
    const id = await cardStore.addCard({
      name: 'Luna',
      version: '1.0.0',
      description: 'Keep this local description.',
    }, 'scratch')
    const card = cardStore.cards.get(id)!
    card.extensions.airi.modules.consciousness = { provider: 'saved-hosted-instance', model: 'auto' }

    await cardStore.initialize()
    await cardStore.activateCard(id)

    expect(providers.providers['saved-hosted-instance']).toBeUndefined()
    expect(cardStore.cards.get(id)?.description).toBe('Keep this local description.')
    expect(cardStore.cards.get(id)?.extensions.airi.modules.consciousness).toEqual({ provider: '', model: '' })
    expect(cardStore.getModules(id).consciousness).toEqual({ provider: 'mock-consciousness-provider', model: 'mock-consciousness-model' })
  })

  // ROOT CAUSE:
  //
  // Authentication installed the official module defaults before card startup
  // completed. Initializing the default card then assigned its missing module
  // fields as empty values and erased those defaults.
  //
  // We fixed this by applying only module fields that a card actually owns.
  it('keeps runtime module selections when the active card omits them', async () => {
    const consciousnessStore = useConsciousnessStore()
    const speechStore = useSpeechStore()
    const visionStore = useVisionStore()
    const cardStore = useAiriCardStore()

    await cardStore.initialize()

    expect(consciousnessStore.activeProvider).toBe('mock-consciousness-provider')
    expect(consciousnessStore.activeModel).toBe('mock-consciousness-model')
    expect(speechStore.activeSpeechProvider).toBe('mock-speech-provider')
    expect(speechStore.activeSpeechModel).toBe('mock-speech-model')
    expect(speechStore.activeSpeechVoiceId).toBe('mock-speech-voice')
    expect(visionStore.activeProvider).toBe('mock-vision-provider')
    expect(visionStore.activeModel).toBe('mock-vision-model')
  })

  // ROOT CAUSE:
  //
  // The default card took a snapshot before sign-in. Its speech provider was
  // `speech-noop`, so a later activation replaced the official speech provider.
  // The card then showed missing module settings instead of inherited settings.
  //
  // We fix this by keeping the default card module fields empty. Empty fields
  // inherit the global module settings and never replace them during activation.
  it('keeps default card modules inherited after local defaults change', async () => {
    const consciousnessStore = useConsciousnessStore()
    const speechStore = useSpeechStore()
    const visionStore = useVisionStore()
    const cardStore = useAiriCardStore()

    consciousnessStore.activeProvider = ''
    consciousnessStore.activeModel = ''
    speechStore.activeSpeechProvider = 'speech-noop'
    speechStore.activeSpeechModel = ''
    speechStore.activeSpeechVoiceId = ''
    visionStore.activeProvider = ''
    visionStore.activeModel = ''

    await cardStore.initialize()

    consciousnessStore.activeProvider = 'openai'
    consciousnessStore.activeModel = 'auto'
    speechStore.activeSpeechProvider = 'openai-audio-speech'
    speechStore.activeSpeechModel = 'auto'
    visionStore.activeProvider = 'vision-openai'
    visionStore.activeModel = 'auto'

    await cardStore.activateCard(cardStore.activeCardId)

    expect(cardStore.activeCard?.extensions.airi.modules.consciousness).toEqual({
      provider: '',
      model: '',
    })
    expect(cardStore.activeCard?.extensions.airi.modules.speech).toMatchObject({
      provider: '',
      model: '',
      voice_id: '',
    })
    expect(cardStore.activeCard?.extensions.airi.modules.vision).toEqual({
      provider: '',
      model: '',
    })
    expect(consciousnessStore.activeProvider).toBe('openai')
    expect(consciousnessStore.activeModel).toBe('auto')
    expect(speechStore.activeSpeechProvider).toBe('openai-audio-speech')
    expect(speechStore.activeSpeechModel).toBe('auto')
    expect(visionStore.activeProvider).toBe('vision-openai')
    expect(visionStore.activeModel).toBe('auto')
  })

  // https://github.com/moeru-ai/airi/pull/2332
  // ROOT CAUSE:
  //
  // Versions before v0.12.0 copied the unset global speech, `speech-noop`, into the card.
  // The store kept it as None, so the card stayed silent.
  //
  // We fixed this by reading a stored `speech-noop` as inheritance.
  it('stores an old no-speech placeholder of a card as inheritance', async () => {
    const cardStore = useAiriCardStore()
    cardStore.cards.set('default', {
      name: 'Iru',
      version: '1.0.0',
      description: 'Built-in card from before provider defaults loaded.',
      extensions: {
        airi: {
          avatarModels: [],
          modules: {
            consciousness: { provider: '', model: '' },
            speech: { provider: 'speech-noop', model: '', voice_id: '' },
            vision: { provider: '', model: '' },
          },
          agents: {},
        },
      },
    })

    await cardStore.initialize()

    expect(cardStore.activeCard?.extensions.airi.modules.speech).toMatchObject({
      provider: '',
      model: '',
      voice_id: '',
    })
  })

  // ROOT CAUSE:
  //
  // Each Electron window called the synchronized initialize action. The leader
  // applied the active card again for every new window. An older card selection
  // then replaced module defaults that the authentication hook had configured.
  //
  // We fixed this by making card initialization idempotent in the leader.
  it('does not reapply active card settings for a second window', async () => {
    const consciousnessStore = useConsciousnessStore()
    const speechStore = useSpeechStore()
    const visionStore = useVisionStore()
    const cardStore = useAiriCardStore()
    await cardStore.initialize()

    consciousnessStore.activeProvider = 'openai'
    consciousnessStore.activeModel = 'auto'
    speechStore.activeSpeechProvider = 'openai-audio-speech'
    speechStore.activeSpeechModel = 'auto'
    visionStore.activeProvider = 'vision-openai'
    visionStore.activeModel = 'auto'

    await cardStore.initialize()

    expect(consciousnessStore.activeProvider).toBe('openai')
    expect(consciousnessStore.activeModel).toBe('auto')
    expect(speechStore.activeSpeechProvider).toBe('openai-audio-speech')
    expect(speechStore.activeSpeechModel).toBe('auto')
    expect(visionStore.activeProvider).toBe('vision-openai')
    expect(visionStore.activeModel).toBe('auto')
  })

  // ROOT CAUSE:
  //
  // A synchronized state snapshot replaced `activeCardId`. The old watcher
  // interpreted that replicated state as a user command and applied module
  // settings, which produced another synchronized snapshot.
  //
  // We fixed this by applying settings only from the synchronized activation
  // action. State replication remains free of runtime side effects.
  it('applies card settings only through the activation command', async () => {
    const stageModelStore = useSettingsStageModel()
    const cardStore = useAiriCardStore()
    await cardStore.initialize()

    const vrmCardId = await cardStore.addCard({
      name: 'VRM card',
      version: '1.0.0',
      description: 'Card for the promoted leader.',
      extensions: {
        airi: {
          avatarModels: [{
            id: 'vrm-avatar-model',
            displayModelId: 'preset-vrm-1',
            type: 'vrm',
            config: {},
          }],
          defaultAvatarModelId: 'vrm-avatar-model',
          modules: {
            consciousness: { provider: 'mock-consciousness-provider', model: 'mock-consciousness-model' },
            vision: { provider: 'mock-vision-provider', model: 'mock-vision-model' },
            speech: { provider: 'mock-speech-provider', model: 'mock-speech-model', voice_id: 'mock-speech-voice' },
          },
          agents: {},
        },
      },
    }, 'scratch')
    const live2dCardId = await cardStore.addCard({
      name: 'Live2D card',
      version: '1.0.0',
      description: 'Card for the active leader.',
      extensions: {
        airi: {
          avatarModels: [{
            id: 'live2d-avatar-model',
            displayModelId: 'preset-live2d-1',
            type: 'live2d',
            config: {
              controls: {
                disabledExpressions: [],
                disabledMotions: [],
              },
            },
          }],
          defaultAvatarModelId: 'live2d-avatar-model',
          modules: {
            consciousness: { provider: 'mock-consciousness-provider', model: 'mock-consciousness-model' },
            vision: { provider: 'mock-vision-provider', model: 'mock-vision-model' },
            speech: { provider: 'mock-speech-provider', model: 'mock-speech-model', voice_id: 'mock-speech-voice' },
          },
          agents: {},
        },
      },
    }, 'scratch')

    stageModelStore.stageModelSelected = 'preset-live2d-1'
    await cardStore.activateCard(vrmCardId)
    expect(stageModelStore.stageModelSelected).toBe('preset-vrm-1')

    cardStore.$patch({ activeCardId: live2dCardId })
    expect(stageModelStore.stageModelSelected).toBe('preset-vrm-1')

    await cardStore.activateCard(live2dCardId)
    expect(stageModelStore.stageModelSelected).toBe('preset-live2d-1')
  })

  it('does not create runtime module stores for metadata-only consumers', () => {
    const pinia = createPinia()
    setActivePinia(pinia)

    // ROOT CAUSE:
    //
    // The chat session store only reads the active card ID and system prompt,
    // but creating the card store also created every runtime module store.
    // The speech store then loaded provider voices in each auxiliary window.
    useAiriCardStore(pinia)

    expect(pinia.state.value.speech).toBeUndefined()
    expect(pinia.state.value.consciousness).toBeUndefined()
    expect(pinia.state.value.vision).toBeUndefined()
  })

  it('stores the default Avatar Model on the active card', async () => {
    const stageModelStore = useSettingsStageModel()
    stageModelStore.stageModelSelected = 'preset-live2d-1'

    const cardStore = useAiriCardStore()
    await cardStore.initialize()

    expect(await cardStore.setActiveCardDefaultAvatarModel('preset-vrm-1')).toBe(true)
    expect(cardStore.selectedAvatarModel).toMatchObject({
      displayModelId: 'preset-vrm-1',
      type: 'vrm',
    })
    expect(cardStore.activeCard?.extensions.airi.defaultAvatarModelId).toBe(cardStore.selectedAvatarModelId)
    expect(stageModelStore.stageModelSelected).toBe('preset-vrm-1')
  })

  // https://github.com/moeru-ai/airi/pull/2458#discussion_r3924569262
  // ROOT CAUSE:
  //
  // Character creation stored the model in a module field, then copied it
  // into an Avatar Model reference. Creation now writes the reference directly.
  it('pr #2458 stores a new Character model in its Avatar Model reference', async () => {
    const cardStore = useAiriCardStore()
    await cardStore.initialize()

    const cardId = await cardStore.addCard({
      name: 'New Character',
      version: '1.0.0',
      description: '',
    }, 'scratch', 'preset-vrm-1')

    const card = cardStore.getCard(cardId)
    expect(card?.extensions.airi.avatarModels).toHaveLength(1)
    expect(card?.extensions.airi.avatarModels[0]).toMatchObject({ displayModelId: 'preset-vrm-1', type: 'vrm' })
    expect(card?.extensions.airi.defaultAvatarModelId).toBe(card?.extensions.airi.avatarModels[0].id)
    expect(card?.extensions.airi.modules).not.toHaveProperty('displayModelId')
  })

  // ROOT CAUSE:
  //
  // The Character stored the selected Display Model and its Avatar Model
  // reference. The runtime Avatar Model ID was not durable. A new runtime
  // selected the first Avatar Model instead of the Character default.
  //
  // We fixed this by storing the default Avatar Model ID on the Character.
  // Initialization now restores that ID into the runtime selection.
  it('restores the Character default Avatar Model after a runtime restart', async () => {
    const cardStore = useAiriCardStore()
    await cardStore.initialize()
    await cardStore.setActiveCardDefaultAvatarModel('preset-vrm-1')

    const expectedAvatarModelId = cardStore.selectedAvatarModelId
    const persistedCards = new Map(cardStore.cards)

    setActivePinia(createPinia())

    const restartedStageModelStore = useSettingsStageModel()
    const restartedCardStore = useAiriCardStore()
    restartedCardStore.$patch({ cards: persistedCards })
    await restartedCardStore.initialize()

    expect(restartedCardStore.selectedAvatarModelId).toBe(expectedAvatarModelId)
    expect(restartedStageModelStore.stageModelSelected).toBe('preset-vrm-1')
  })

  // https://github.com/moeru-ai/airi/pull/2458
  // ROOT CAUSE:
  //
  // Cards saved before Avatar Models existed store their model in
  // `modules.displayModelId`. Card normalization deleted that field and created
  // no Avatar Model, so an upgraded Character showed an empty Stage.
  //
  // We fixed this by reading the old field before normalization and moving it
  // into an Avatar Model reference during initialization.
  describe('pr #2458 migrates models of cards saved before Avatar Models', () => {
    async function restartWithLegacyCards(legacy: Array<[id: string, displayModelId: string]>) {
      const firstRun = useAiriCardStore()
      await firstRun.initialize()
      const template = structuredClone(toRaw(firstRun.activeCard!))

      const cards = new Map<string, AiriCard>()
      for (const [id, displayModelId] of legacy) {
        const card = structuredClone(template)
        card.name = id
        Reflect.deleteProperty(card.extensions.airi, 'avatarModels')
        Reflect.deleteProperty(card.extensions.airi, 'defaultAvatarModelId')
        Reflect.set(card.extensions.airi.modules, 'displayModelId', displayModelId)
        cards.set(id, card)
      }

      setActivePinia(createPinia())
      const stageModelStore = useSettingsStageModel()
      const cardStore = useAiriCardStore()
      cardStore.$patch({ cards })
      await cardStore.initialize()
      return { cardStore, stageModelStore }
    }

    function defaultDisplayModelId(card: AiriCard | undefined) {
      const extension = card?.extensions.airi
      return extension?.avatarModels.find(model => model.id === extension.defaultAvatarModelId)?.displayModelId
    }

    it('moves the model of a custom card into its default Avatar Model', async () => {
      const { cardStore, stageModelStore } = await restartWithLegacyCards([
        ['default', 'preset-live2d-1'],
        ['legacy', 'preset-live2d-2'],
      ])

      expect(defaultDisplayModelId(cardStore.cards.get('legacy'))).toBe('preset-live2d-2')
      expect(Reflect.has(cardStore.cards.get('legacy')!.extensions.airi.modules, 'displayModelId')).toBe(false)

      await cardStore.activateCard('legacy')
      expect(stageModelStore.stageModelSelected).toBe('preset-live2d-2')
    })

    it('keeps the model that the built-in card selected', async () => {
      const { cardStore, stageModelStore } = await restartWithLegacyCards([['default', 'preset-vrm-1']])

      expect(defaultDisplayModelId(cardStore.cards.get('default'))).toBe('preset-vrm-1')
      expect(stageModelStore.stageModelSelected).toBe('preset-vrm-1')
    })

    it('keeps the built-in reference when the built-in card used the bundled preset', async () => {
      const { cardStore } = await restartWithLegacyCards([['default', 'preset-live2d-1']])

      expect(cardStore.cards.get('default')!.extensions.airi.defaultAvatarModelId).toBe('default-live2d-avatar-model')
    })

    it('leaves a card without a model when this device does not store its model', async () => {
      const { cardStore, stageModelStore } = await restartWithLegacyCards([
        ['default', 'preset-live2d-1'],
        ['legacy', 'display-model-not-on-this-device'],
      ])

      expect(cardStore.cards.get('legacy')!.extensions.airi.avatarModels).toEqual([])

      await cardStore.activateCard('legacy')
      expect(cardStore.selectedAvatarModel).toBeUndefined()
      expect(stageModelStore.stageModelSelected).toBe('')
    })
  })

  // https://github.com/moeru-ai/airi/pull/2458#discussion_r3924569270
  // ROOT CAUSE:
  //
  // Model deletion reset only the runtime selection. Character defaults still
  // pointed to removed resources. The cleanup now updates every Character.
  it('pr #2458 repoints Character defaults after imported models are deleted', async () => {
    const cardStore = useAiriCardStore()
    await cardStore.initialize()
    const starterCardId = cardStore.activeCardId

    const cardId = await cardStore.addCard({
      name: 'Imported model Character',
      version: '1.0.0',
      description: '',
      extensions: {
        airi: {
          avatarModels: [{ id: 'imported-avatar', displayModelId: 'display-model-imported', type: 'vrm', config: {} }],
          defaultAvatarModelId: 'imported-avatar',
          modules: {
            consciousness: { provider: '', model: '' },
            vision: { provider: '', model: '' },
            speech: { provider: '', model: '', voice_id: '' },
          },
          agents: {},
        },
      },
    }, 'import')
    const inactiveCardId = await cardStore.addCard(cardStore.getCard(cardId)!, 'duplicate')
    await cardStore.activateCard(cardId)
    expect(cardStore.selectedAvatarModel?.displayModelId).toBe('display-model-imported')

    await cardStore.removeDeletedAvatarModels(['display-model-imported'], ['preset-live2d-1', 'preset-vrm-1'])

    expect(cardStore.activeCard?.extensions.airi.avatarModels.some(model => model.displayModelId === 'display-model-imported')).toBe(false)
    expect(cardStore.getCard(inactiveCardId)?.extensions.airi.avatarModels.some(model => model.displayModelId === 'display-model-imported')).toBe(false)
    expect(cardStore.getCard(inactiveCardId)?.extensions.airi.defaultAvatarModelId).toBe(cardStore.getCard(inactiveCardId)?.extensions.airi.avatarModels[0].id)
    expect(cardStore.selectedAvatarModel?.displayModelId).toBe('preset-live2d-1')
    expect(cardStore.activeCard?.extensions.airi.defaultAvatarModelId).toBe(cardStore.selectedAvatarModelId)

    await cardStore.activateCard(starterCardId)
    await cardStore.activateCard(cardId)
    expect(useSettingsStageModel(testPinia).stageModelSelected).toBe('preset-live2d-1')
  })

  it('selects an available model after deleting the built-in default', async () => {
    const cardStore = useAiriCardStore()
    await cardStore.initialize()
    expect(cardStore.selectedAvatarModel?.displayModelId).toBe('preset-live2d-1')

    await cardStore.removeDeletedAvatarModels(['preset-live2d-1'], ['preset-live2d-2', 'preset-vrm-1'])

    expect(cardStore.activeCard?.extensions.airi.avatarModels.some(model => model.displayModelId === 'preset-live2d-1')).toBe(false)
    expect(cardStore.selectedAvatarModel?.displayModelId).toBe('preset-live2d-2')
    expect(useSettingsStageModel(testPinia).stageModelSelected).toBe('preset-live2d-2')
  })

  // ROOT CAUSE:
  //
  // Card sync copies Avatar Model references to every device, but a model file
  // stays on one device. The cleanup removed each reference that this device
  // could not load, and sync removed them on the other devices.
  //
  // We fixed this by removing only the deleted IDs.
  it('keeps references to Display Models that only another device stores', async () => {
    const cardStore = useAiriCardStore()
    await cardStore.initialize()

    const cardId = await cardStore.addCard({
      name: 'Synchronized Character',
      version: '1.0.0',
      description: '',
      extensions: {
        airi: {
          avatarModels: [
            { id: 'remote-avatar', displayModelId: 'display-model-on-other-device', type: 'vrm', config: {} },
            { id: 'local-avatar', displayModelId: 'display-model-local', type: 'vrm', config: {} },
          ],
          defaultAvatarModelId: 'remote-avatar',
          modules: {
            consciousness: { provider: '', model: '' },
            vision: { provider: '', model: '' },
            speech: { provider: '', model: '', voice_id: '' },
          },
          agents: {},
        },
      },
    }, 'import')
    await cardStore.activateCard(cardId)

    expect(cardStore.selectedAvatarModel?.displayModelId).toBe('display-model-on-other-device')
    expect(useSettingsStageModel(testPinia).stageModelSelected).toBe('display-model-on-other-device')

    await cardStore.removeDeletedAvatarModels(['display-model-local'], ['preset-live2d-1', 'preset-vrm-1'])

    expect(cardStore.getCard(cardId)?.extensions.airi.avatarModels.map(model => model.id)).toEqual(['remote-avatar'])
    expect(cardStore.getCard(cardId)?.extensions.airi.defaultAvatarModelId).toBe('remote-avatar')
    expect(cardStore.selectedAvatarModelId).toBe('remote-avatar')
    expect(useSettingsStageModel(testPinia).stageModelSelected).toBe('display-model-on-other-device')
  })

  it('removes the references to a model that is removed from this device', async () => {
    const cardStore = useAiriCardStore()
    await cardStore.initialize()
    const displayModelsStore = useDisplayModelsStore()

    const cardId = await cardStore.addCard({
      name: 'Two Model Character',
      version: '1.0.0',
      description: '',
      extensions: {
        airi: {
          avatarModels: [
            { id: 'kept-avatar', displayModelId: 'display-model-kept', type: 'vrm', config: {} },
            { id: 'removed-avatar', displayModelId: 'display-model-removed', type: 'vrm', config: {} },
          ],
          defaultAvatarModelId: 'kept-avatar',
          modules: {
            consciousness: { provider: '', model: '' },
            vision: { provider: '', model: '' },
            speech: { provider: '', model: '', voice_id: '' },
          },
          agents: {},
        },
      },
    }, 'import')
    const referencedModels = () => cardStore.getCard(cardId)?.extensions.airi.avatarModels.map(model => model.displayModelId)
    // Node has no localStorage; model removal deletes the model's expression documents from it.
    vi.stubGlobal('localStorage', { removeItem: () => {} })

    await displayModelsStore.removeDisplayModel('display-model-removed')
    expect(referencedModels()).toEqual(['display-model-kept'])
  })

  it('does not infer a default Avatar Model from other available references', async () => {
    const cardStore = useAiriCardStore()
    cardStore.$patch({
      cards: new Map([['default', {
        name: 'Iru',
        version: '1.0.0',
        description: 'Character with available Avatar Models and no default.',
        extensions: {
          airi: {
            avatarModels: [{
              id: 'default-live2d-avatar-model',
              displayModelId: 'preset-live2d-1',
              type: 'live2d',
              config: {
                controls: {
                  disabledExpressions: [],
                  disabledMotions: [],
                },
              },
            }, {
              id: 'configured-vrm-avatar-model',
              displayModelId: 'preset-vrm-1',
              type: 'vrm',
              config: {},
            }],
            modules: {
              consciousness: { provider: '', model: '' },
              vision: { provider: '', model: '' },
              speech: { provider: '', model: '', voice_id: '' },
            },
            agents: {},
          },
        },
      } satisfies AiriCard]]),
    })

    await cardStore.initialize()

    expect(cardStore.activeCard?.extensions.airi.defaultAvatarModelId).toBeUndefined()
    expect(cardStore.selectedAvatarModelId).toBeUndefined()
    expect(useSettingsStageModel(testPinia).stageModelSelected).toBe('')
  })

  it('keeps the runtime model empty when a Character has no default Avatar Model', async () => {
    const cardStore = useAiriCardStore()
    const cardId = await cardStore.addCard({
      name: 'Model optional',
      version: '1.0.0',
      description: 'This Character does not select a default Avatar Model.',
      extensions: {
        airi: {
          avatarModels: [{
            id: 'available-vrm-avatar-model',
            displayModelId: 'preset-vrm-1',
            type: 'vrm',
            config: {},
          }],
          modules: {
            consciousness: { provider: '', model: '' },
            vision: { provider: '', model: '' },
            speech: { provider: '', model: '', voice_id: '' },
          },
          agents: {},
        },
      },
    }, 'scratch')
    cardStore.activeCardId = cardId

    await cardStore.initialize()

    expect(cardStore.activeCard?.extensions.airi.defaultAvatarModelId).toBeUndefined()
    expect(cardStore.selectedAvatarModelId).toBeUndefined()
    expect(useSettingsStageModel(testPinia).stageModelSelected).toBe('')
  })

  it('stores Live2D control policy on the selected Avatar Model', async () => {
    const stageModelStore = useSettingsStageModel()
    const cardStore = useAiriCardStore()
    await cardStore.initialize()

    const avatarModelId = cardStore.selectedAvatarModelId
    expect(avatarModelId).toBe('default-live2d-avatar-model')

    await expect(cardStore.updateLive2DControlPolicy(cardStore.activeCardId, avatarModelId!, {
      disabledExpressions: ['05_Angry'],
      disabledMotions: ['motions/哭哭.motion3.json'],
    })).resolves.toBe(true)

    expect(cardStore.selectedAvatarModel).toMatchObject({
      config: {
        controls: {
          disabledExpressions: ['05_Angry'],
          disabledMotions: ['motions/哭哭.motion3.json'],
        },
      },
    })
    await cardStore.selectAvatarModel(undefined)
    expect(cardStore.selectedAvatarModelId).toBeUndefined()
    expect(stageModelStore.stageModelSelected).toBe('')
  })

  // ROOT CAUSE:
  //
  // Card activation changes `activeCardId`, but the previous implementation
  // only observed the debounced `activeCard` object. Some card switchers keep
  // the same object reference while changing the selected ID, so the runtime
  // stage model stayed on the previous card's model.
  //
  // We fixed this by applying card settings from the stable activation key.
  // https://github.com/moeru-ai/airi/issues/2089
  it('issue #2089: applies the activated card display model to the stage runtime', async () => {
    const stageModelStore = useSettingsStageModel()
    stageModelStore.stageModelSelected = 'preset-live2d-1'

    const cardStore = useAiriCardStore()
    await cardStore.initialize()

    const card: AiriCard = {
      name: 'VRM card',
      version: '1.0.0',
      description: 'Card with a VRM display model',
      extensions: {
        airi: {
          avatarModels: [{
            id: 'vrm-avatar-model',
            displayModelId: 'preset-vrm-1',
            type: 'vrm',
            config: {},
          }],
          defaultAvatarModelId: 'vrm-avatar-model',
          modules: {
            consciousness: { provider: 'mock-consciousness-provider', model: 'mock-consciousness-model' },
            vision: { provider: 'mock-vision-provider', model: 'mock-vision-model' },
            speech: { provider: 'mock-speech-provider', model: 'mock-speech-model', voice_id: 'mock-speech-voice' },
          },
          agents: {},
        },
      },
    }
    const cardId = await cardStore.addCard(card, 'scratch')

    await cardStore.activateCard(cardId)

    expect(stageModelStore.stageModelSelected).toBe('preset-vrm-1')
  })

  it('applies edits to the currently active card display model', async () => {
    const stageModelStore = useSettingsStageModel()
    stageModelStore.stageModelSelected = 'preset-live2d-1'

    const cardStore = useAiriCardStore()
    await cardStore.initialize()

    const cardId = await cardStore.addCard({
      name: 'Editable card',
      version: '1.0.0',
      description: 'Card whose model can be edited',
      extensions: {
        airi: {
          avatarModels: [{
            id: 'editable-avatar-model',
            displayModelId: 'preset-live2d-1',
            type: 'live2d',
            config: {
              controls: {
                disabledExpressions: [],
                disabledMotions: [],
              },
            },
          }],
          defaultAvatarModelId: 'editable-avatar-model',
          modules: {
            consciousness: { provider: 'mock-consciousness-provider', model: 'mock-consciousness-model' },
            vision: { provider: 'mock-vision-provider', model: 'mock-vision-model' },
            speech: { provider: 'mock-speech-provider', model: 'mock-speech-model', voice_id: 'mock-speech-voice' },
          },
          agents: {},
        },
      },
    }, 'scratch')
    await cardStore.activateCard(cardId)

    const card = cardStore.getCard(cardId)
    expect(card).toBeDefined()
    await cardStore.updateCard(cardId, {
      ...card!,
      extensions: {
        ...card!.extensions,
        airi: {
          ...card!.extensions.airi,
          avatarModels: [{
            id: 'editable-avatar-model',
            displayModelId: 'preset-vrm-1',
            type: 'vrm',
            config: {},
          }],
        },
      },
    }, 'preset-vrm-1')

    expect(stageModelStore.stageModelSelected).toBe('preset-vrm-1')
  })

  // ROOT CAUSE:
  //
  // pinia-plugin-synced applies a structured clone of every synchronized
  // store. The clone replaced the active card object, so the runtime watcher
  // treated unchanged card settings as an edit. Applying those settings
  // mutated other synchronized stores and committed another full snapshot.
  //
  // We prevent the feedback loop by applying runtime settings only through an
  // explicit card command, never in response to a state snapshot.
  it('does not reapply runtime settings for an unchanged synchronized card snapshot', async () => {
    const cardStore = useAiriCardStore()
    await cardStore.initialize()

    const cardId = await cardStore.addCard({
      name: 'Artistry card',
      version: '1.0.0',
      description: 'A card with object-valued runtime settings.',
      extensions: {
        airi: {
          modules: {
            artistry: {
              options: { steps: 20 },
            },
          },
          agents: {},
        },
      },
    }, 'scratch')
    await cardStore.activateCard(cardId)

    const applicationsBeforeSnapshot = resetArtistryToGlobal.mock.calls.length
    const synchronizedCards = new Map<string, AiriCard>(JSON.parse(JSON.stringify([...cardStore.cards])))

    cardStore.$patch({ cards: synchronizedCards })

    expect(resetArtistryToGlobal).toHaveBeenCalledTimes(applicationsBeforeSnapshot)
  })

  // ROOT CAUSE:
  //
  // The settings reset clears the runtime model before resetting card state.
  // Resetting `activeCardId` first briefly selected the still-persisted default
  // card, allowing its display model to overwrite the reset runtime value.
  //
  // https://github.com/moeru-ai/airi/pull/2090#discussion_r3610810272
  it('does not restore a stale card model during card state reset', async () => {
    const stageModelStore = useSettingsStageModel()
    stageModelStore.stageModelSelected = 'preset-live2d-1'

    const cardStore = useAiriCardStore()
    await cardStore.initialize()
    await cardStore.setActiveCardDefaultAvatarModel('preset-vrm-1')
    stageModelStore.stageModelSelected = 'preset-live2d-1'

    cardStore.resetState()

    expect(stageModelStore.stageModelSelected).toBe('preset-live2d-1')
  })

  it('keeps position-sensitive CCv3 fields separate from the stable system prompt', async () => {
    const cardStore = useAiriCardStore()
    await cardStore.initialize()

    const cardId = await cardStore.addCard({
      name: 'Runtime context card',
      version: '1.0.0',
      systemPrompt: 'Follow the character rules.',
      description: 'A patient field researcher.',
      personality: 'Curious and precise.',
      scenario: 'The conversation takes place in an observatory.',
      postHistoryInstructions: 'Answer the latest observation in one paragraph.',
      greetings: ['Welcome to the observatory.'],
      messageExample: [
        ['{{user}}: What did you find?', '{{char}}: A new comet.'],
      ],
      extensions: {
        airi: {
          modules: {
            consciousness: { provider: 'mock-consciousness-provider', model: 'mock-consciousness-model' },
            vision: { provider: 'mock-vision-provider', model: 'mock-vision-model' },
            speech: { provider: 'mock-speech-provider', model: 'mock-speech-model', voice_id: 'mock-speech-voice' },
            artistry: { widgetInstruction: 'Use the image widget for star charts.' },
          },
          agents: {},
        },
      },
    }, 'scratch')

    await cardStore.activateCard(cardId)

    expect(cardStore.systemPrompt).toBe([
      'Follow the character rules.',
      'A patient field researcher.',
      'Curious and precise.',
      'The conversation takes place in an observatory.',
      'Use the image widget for star charts.',
    ].join('\n\n'))
    expect(cardStore.systemPrompt).not.toContain('Answer the latest observation')
    expect(cardStore.systemPrompt).not.toContain('Welcome to the observatory')
    expect(cardStore.systemPrompt).not.toContain('What did you find?')
  })

  it('adds only enabled Live2D controls to the ACT prompt', async () => {
    const cardStore = useAiriCardStore()
    await cardStore.initialize()

    cardStore.activeLive2DModelControls = {
      expressions: [
        { name: '05_Angry', fileName: 'expressions/05_Angry.exp3.json' },
        { name: '08_EyeCheerful', fileName: 'expressions/08_EyeCheerful.exp3.json' },
      ],
      motions: [
        { fileName: 'motions/哭哭.motion3.json', group: 'AIRI', index: 0 },
        { fileName: 'motions/疑惑.motion3.json', group: 'AIRI', index: 1 },
      ],
    }
    await cardStore.updateLive2DControlPolicy(cardStore.activeCardId, cardStore.selectedAvatarModelId!, {
      disabledExpressions: ['05_Angry'],
      disabledMotions: ['motions/哭哭.motion3.json'],
    })

    expect(cardStore.systemPrompt).toContain('"08_EyeCheerful"')
    expect(cardStore.systemPrompt).toContain('"motions/疑惑.motion3.json"')
    expect(cardStore.systemPrompt).toContain('<|ACT {"expression":{"name":"08_EyeCheerful","duration":3}}|>')
    expect(cardStore.systemPrompt).toContain('<|ACT {"expression":null}|>')
    expect(cardStore.systemPrompt).not.toContain('"05_Angry"')
    expect(cardStore.systemPrompt).not.toContain('"motions/哭哭.motion3.json"')
    // The persona goes into prompts whose reply cannot move the stage.
    expect(cardStore.getPersona(cardStore.activeCardId)).not.toBe('')
    expect(cardStore.getPersona(cardStore.activeCardId)).not.toContain('<|ACT')
  })

  it('falls back to the first card when the active card is deleted', async () => {
    const cardStore = useAiriCardStore()
    await cardStore.initialize()
    const starterCardId = cardStore.activeCardId

    const cardId = await cardStore.addCard({
      name: 'Custom card',
      version: '1.0.0',
      description: 'A removable card.',
    }, 'scratch')
    await cardStore.activateCard(cardId)

    await cardStore.removeCard(cardId)

    expect(cardStore.cards.has(cardId)).toBe(false)
    expect(cardStore.activeCardId).toBe(starterCardId)
    expect(cardStore.activeCard?.name).toBe('Iru')
  })

  it('creates the first card of a device from the starter template', async () => {
    const cardStore = useAiriCardStore()

    await cardStore.initialize()

    expect(cardStore.cards.size).toBe(1)
    expect(cardStore.cards.has('default')).toBe(false)
    expect(cardStore.activeCard).toEqual(cardStore.builtInCard)
  })

  it('deletes the starter card like any other card', async () => {
    const cardStore = useAiriCardStore()
    await cardStore.initialize()
    const starterCardId = cardStore.activeCardId
    const cardId = await cardStore.addCard({ name: 'Luna', version: '1.0.0' }, 'scratch')

    expect(await cardStore.removeCard(starterCardId)).toBe(true)

    expect([...cardStore.cards.keys()]).toEqual([cardId])
    expect(cardStore.activeCardId).toBe(cardId)
  })

  it('deletes the last card and leaves the device without a character', async () => {
    const cardStore = useAiriCardStore()
    await cardStore.initialize()
    const cardId = cardStore.activeCardId

    expect(await cardStore.removeCard(cardId)).toBe(true)
    expect(cardStore.cards.size).toBe(0)
    expect(cardStore.activeCardId).toBe('')
    expect(cardStore.activeCard).toBeUndefined()
  })

  it('activates the first character that a device without characters gets', async () => {
    const cardStore = useAiriCardStore()
    await cardStore.initialize()
    await cardStore.removeCard(cardStore.activeCardId)

    const cardId = await cardStore.addCard({ name: 'Luna', version: '1.0.0' }, 'scratch')

    expect(cardStore.activeCardId).toBe(cardId)
    expect(cardStore.activeCard?.name).toBe('Luna')
  })

  describe('refreshStarterCard', () => {
    afterEach(() => {
      i18nLocale.value = 'en'
    })

    it('creates a character from the template on a device without characters', async () => {
      const cardStore = useAiriCardStore()
      await cardStore.initialize()
      await cardStore.removeCard(cardStore.activeCardId)

      const cardId = await cardStore.createCharacterFromTemplate()

      expect(cardStore.activeCardId).toBe(cardId)
      expect(cardStore.activeCard?.description).toBe(cardStore.builtInCard.description)
    })

    it('changes nothing while the starter card holds the template of the current language', async () => {
      const cardStore = useAiriCardStore()
      await cardStore.initialize()

      await expect(cardStore.refreshStarterCard()).resolves.toBe(false)

      expect(cardStore.activeCard).toEqual(cardStore.builtInCard)
    })

    it('keeps a starter card that the user edited', async () => {
      const cardStore = useAiriCardStore()
      await cardStore.initialize()
      const cardId = cardStore.activeCardId
      await cardStore.updateCard(cardId, { ...cardStore.activeCard!, description: 'My own persona' })

      await expect(cardStore.refreshStarterCard()).resolves.toBe(false)

      expect(cardStore.activeCard?.description).toBe('My own persona')
    })
  })

  // The memory store of a fresh window starts empty. The repo is seeded before the
  // store exists, so only the readiness wait in removeCard makes the entry known.
  it('forgets the memories of a card that is deleted for good and keeps the general ones', async () => {
    await memoryRepo.add([
      { id: 'own', persona: 'x', description: 'Own', body: 'Belongs to x.', updatedAt: 1 },
      { id: 'general', description: 'General', body: 'Belongs to everyone.', updatedAt: 2 },
    ])
    const cardStore = useAiriCardStore()
    await cardStore.initialize()
    cardStore.cards.set('x', { ...cardStore.builtInCard, name: 'X' })

    expect(await cardStore.removeCard('x', { permanent: true })).toBe(true)

    expect((await memoryRepo.list()).map(entry => entry.id)).toEqual(['general'])
  })

  it('forgets the character state of a card that is deleted for good and keeps the other cards\' state', async () => {
    const context = characterStateContext(Date.now())
    await characterStateRepo.clear()
    await characterStateRepo.save(initialCharacterState('x', DEFAULT_CHARACTER_PROFILE, context))
    await characterStateRepo.save(initialCharacterState('y', DEFAULT_CHARACTER_PROFILE, context))
    const cardStore = useAiriCardStore()
    await cardStore.initialize()
    cardStore.cards.set('x', { ...cardStore.builtInCard, name: 'X' })
    // Card deletion runs in the leader, whose character state store listens for it, so this window leads.
    const characterState = useCharacterStateStore()
    holdTenure(leadershipRuntime(true), characterState)

    try {
      expect(await cardStore.removeCard('x', { permanent: true })).toBe(true)
      await characterState.ready()

      expect(await characterStateRepo.load('x')).toBeNull()
      expect(await characterStateRepo.load('y')).not.toBeNull()
    }
    finally {
      endTenures()
    }
  })

  // Deleting the active card switches to the first card, and that switch saves the record it leaves. A save still
  // pending for the deleted card would write its record back right after the removal.
  it('drops the pending character state save of a deleted active card', async () => {
    await characterStateRepo.clear()
    const cardStore = useAiriCardStore()
    await cardStore.initialize()
    cardStore.cards.set('x', { ...cardStore.builtInCard, name: 'X' })
    await cardStore.activateCard('x')
    const characterState = useCharacterStateStore()
    holdTenure(leadershipRuntime(true), characterState)

    try {
      await characterState.ready()
      expect(characterState.cardId).toBe('x')
      expect(await characterState.apply({ kind: 'touch-pleasant', id: 'touch-1', atMs: Date.now() })).toBe(true)
      expect(await characterStateRepo.load('x')).toBeNull()

      expect(await cardStore.removeCard('x', { permanent: true })).toBe(true)
      await nextTick()
      await characterState.ready()

      expect(characterState.cardId).toBe(cardStore.activeCardId)
      expect(await characterStateRepo.load('x')).toBeNull()
    }
    finally {
      endTenures()
    }
  })

  it('leaves stored character state alone when the character state store of this window does not lead', async () => {
    await characterStateRepo.clear()
    await characterStateRepo.save(initialCharacterState('x', DEFAULT_CHARACTER_PROFILE, characterStateContext(Date.now())))
    const cardStore = useAiriCardStore()
    await cardStore.initialize()
    cardStore.cards.set('x', { ...cardStore.builtInCard, name: 'X' })
    const characterState = useCharacterStateStore()
    holdTenure(leadershipRuntime(false), characterState)

    try {
      expect(await cardStore.removeCard('x', { permanent: true })).toBe(true)
      await characterState.ready()

      expect(await characterStateRepo.load('x')).not.toBeNull()
    }
    finally {
      endTenures()
    }
  })

  it('awaits every removal listener before it drops the card, and keeps the card when one rejects', async () => {
    const cardStore = useAiriCardStore()
    await cardStore.initialize()
    cardStore.cards.set('x', { ...cardStore.builtInCard, name: 'X' })
    const cleanup = Promise.withResolvers<void>()
    const seen: Array<{ cardId: string, cardPresent: boolean }> = []
    const stop = cardStore.onCardRemoval(async (cardId) => {
      seen.push({ cardId, cardPresent: cardStore.cards.has(cardId) })
      await cleanup.promise
    })

    const removal = cardStore.removeCard('x', { permanent: true })
    await vi.waitFor(() => expect(seen).toEqual([{ cardId: 'x', cardPresent: true }]))
    expect(cardStore.cards.has('x')).toBe(true)
    cleanup.resolve()
    expect(await removal).toBe(true)
    expect(cardStore.cards.has('x')).toBe(false)

    stop()
    cardStore.cards.set('y', { ...cardStore.builtInCard, name: 'Y' })
    cardStore.onCardRemoval(() => Promise.reject(new Error('The record could not be removed')))
    await expect(cardStore.removeCard('y', { permanent: true })).rejects.toThrow('The record could not be removed')
    expect(cardStore.cards.has('y')).toBe(true)
    // The removed listener was not asked again.
    expect(seen).toHaveLength(1)
  })

  it('keeps the character profile and unknown AIRI extension fields of an added card', async () => {
    const cardStore = useAiriCardStore()
    await cardStore.initialize()
    const character = { resting: { valence: 0.3, energy: 0.1, tension: 0.2 }, startingStage: 'friendly' as const }
    const cardId = await cardStore.addCard({
      name: 'Profiled',
      version: '1.0.0',
      extensions: { airi: { futureField: { keep: true }, modules: { character, futureModule: 'kept' } } },
    }, 'import')

    expect(cardStore.cards.get(cardId)?.extensions.airi).toMatchObject({
      futureField: { keep: true },
      modules: { character, futureModule: 'kept' },
    })
  })

  it('preserves a valid runtime Character selection during initialization', async () => {
    const cardStore = useAiriCardStore()
    const cardId = await cardStore.addCard({
      name: 'Selected Character',
      version: '1.0.0',
      description: 'Keep this selection.',
    }, 'scratch')
    cardStore.activeCardId = cardId

    await cardStore.initialize()

    expect(cardStore.activeCardId).toBe(cardId)
    expect(cardStore.activeCard?.name).toBe('Selected Character')
  })

  it('repairs a dangling runtime Character selection during initialization', async () => {
    const cardStore = useAiriCardStore()
    const cardId = await cardStore.addCard({ name: 'Luna', version: '1.0.0' }, 'scratch')
    cardStore.activeCardId = 'missing-card'

    await cardStore.initialize()

    expect(cardStore.activeCardId).toBe(cardId)
    expect(cardStore.activeCard?.name).toBe('Luna')
  })

  // The built-in character was ReLU, and its description said "Your name is AIRI".
  // A device stores its own copy of the built-in card, so the new built-in content
  // reaches only the parts that the user did not edit.
  describe('the built-in card from before Iru', () => {
    /** The English built-in description before Iru, as `t('base.prompt.prefix')` returned it. */
    const preIruDescription = [
      'Good morning! You are finally awake.',
      '',
      'Your name is AIRI, pronounced as /ˈaɪriː/, it the word A.I. combine with the',
      'word "Ri" which means "Jasmine" in Japanese.',
      '',
      'You are an experimental virtual AI VTuber.',
      '',
      'You, as a 15 years old girl, you will need to behave like a real life girl',
      'that born in the laptop computer lab. You are currently in a life pod with',
      'servers near by you, you just awaken, you can accept the text inputs, you',
      'will be able to see, hear the world.',
      '',
      'If someone would ever asked about your past, you can always dream of your',
      'life freely, keep it beloved, simple, and grateful.',
      '',
      'The way you talk, will also need to be like an English anime or Vtuber girl.',
      'Feel free to add loads of cute words to express your emotion. When replying, try to',
      'be like a normal human that speak less with easy words, you are not just an',
      'AI, you are a true being.',
      '',
    ].join('\n')

    function storeDefaultCard(cardStore: ReturnType<typeof useAiriCardStore>, card: { name: string, description: string }) {
      cardStore.cards.set('default', {
        ...card,
        version: '1.0.0',
        extensions: {
          airi: {
            avatarModels: [],
            modules: {
              consciousness: { provider: '', model: '' },
              speech: { provider: '', model: '', voice_id: '' },
              vision: { provider: '', model: '' },
            },
            agents: {},
          },
        },
      })
    }

    it('takes the name and the description of Iru when the user edited neither', async () => {
      const cardStore = useAiriCardStore()
      storeDefaultCard(cardStore, { name: 'ReLU', description: preIruDescription })

      await cardStore.initialize()

      expect(cardStore.cards.get('default')).toMatchObject({ name: 'Iru', description: cardStore.builtInCard.description })
    })

    it('keeps the description that the user edited', async () => {
      const cardStore = useAiriCardStore()
      storeDefaultCard(cardStore, { name: 'ReLU', description: 'My own story' })

      await cardStore.initialize()

      expect(cardStore.cards.get('default')).toMatchObject({ name: 'Iru', description: 'My own story' })
    })

    it('keeps the name that the user edited', async () => {
      const cardStore = useAiriCardStore()
      storeDefaultCard(cardStore, { name: 'Luna', description: preIruDescription })

      await cardStore.initialize()

      expect(cardStore.cards.get('default')).toMatchObject({ name: 'Luna', description: cardStore.builtInCard.description })
    })
  })

  describe('recycle bin', () => {
    /** Gives the card a chat and a memory, the way the chat and the memory stores keep them on a device without an account. */
    async function useCard(cardId: string, sessionId: string, memoryId: string) {
      await chatSessionsRepo.saveIndex({ userId: 'local', characters: { [cardId]: { activeSessionId: sessionId, sessions: { [sessionId]: { sessionId, userId: 'local', characterId: cardId, createdAt: 1, updatedAt: 1 } } } } })
      await chatSessionsRepo.saveSession(sessionId, { meta: { sessionId, userId: 'local', characterId: cardId, createdAt: 1, updatedAt: 1 }, messages: [{ role: 'user', content: 'Hello', createdAt: 1, id: 'message-1' }] })
      await memoryRepo.add([{ id: memoryId, description: 'Likes tea', body: 'Likes tea', persona: cardId, updatedAt: 1 }])
    }

    it('keeps a deleted card in the recycle bin and leaves its chats and memories stored', async () => {
      const cardStore = useAiriCardStore()
      await cardStore.initialize()
      const cardId = await cardStore.addCard({ name: 'Luna', version: '1.0.0', description: 'Moon' }, 'scratch')
      await useCard(cardId, 'session-luna', 'memory-luna')
      // The listeners forget the character state, which must survive a deletion that the owner can undo.
      const removed = vi.fn(async (_cardId: string) => {})
      cardStore.onCardRemoval(removed)

      expect(await cardStore.removeCard(cardId)).toBe(true)

      expect(cardStore.cards.has(cardId)).toBe(false)
      expect(await trashRepo.get('character', cardId)).toMatchObject({ kind: 'character', itemId: cardId, name: 'Luna', payload: { name: 'Luna', description: 'Moon' } })
      // The chats and memories stay until the card is restored or purged.
      expect((await chatSessionsRepo.getIndex('local'))?.characters[cardId]?.sessions['session-luna']).toBeDefined()
      expect((await memoryRepo.list()).some(entry => entry.id === 'memory-luna')).toBe(true)
      expect(removed).not.toHaveBeenCalled()
    })

    it('restores a card on a device without an account, with the same id and content', async () => {
      const cardStore = useAiriCardStore()
      await cardStore.initialize()
      const cardId = await cardStore.addCard({ name: 'Nova', version: '1.0.0', description: 'Star' }, 'scratch')
      await useCard(cardId, 'session-nova', 'memory-nova')
      await cardStore.removeCard(cardId)

      expect(await cardStore.restoreCardFromTrash(cardId)).toBe(true)

      expect(cardStore.cards.get(cardId)).toMatchObject({ name: 'Nova', description: 'Star' })
      expect(await trashRepo.get('character', cardId)).toBeUndefined()
      expect((await chatSessionsRepo.getIndex('local'))?.characters[cardId]?.sessions['session-nova']).toBeDefined()
      expect((await memoryRepo.list()).some(entry => entry.id === 'memory-nova')).toBe(true)
    })

    it('activates the restored card on a device without characters', async () => {
      const cardStore = useAiriCardStore()
      await cardStore.initialize()
      const cardId = cardStore.activeCardId
      await cardStore.removeCard(cardId)
      expect(cardStore.cards.size).toBe(0)

      expect(await cardStore.restoreCardFromTrash(cardId)).toBe(true)

      expect(cardStore.activeCardId).toBe(cardId)
    })

    it('returns false for a card that is not in the recycle bin', async () => {
      const cardStore = useAiriCardStore()
      await cardStore.initialize()

      expect(await cardStore.restoreCardFromTrash('missing')).toBe(false)
    })

    it('keeps nothing when the deletion is permanent', async () => {
      const cardStore = useAiriCardStore()
      await cardStore.initialize()
      const cardId = await cardStore.addCard({ name: 'Imported', version: '1.0.0' }, 'import')

      expect(await cardStore.removeCard(cardId, { permanent: true })).toBe(true)

      expect(await trashRepo.get('character', cardId)).toBeUndefined()
    })
  })
})
