import type { LeadershipMode } from 'pinia-plugin-synced'

import type { StorageLocation } from '../persistence/state-registry'

import en from '@proj-airi/i18n/locales/en'
import Dexie from 'dexie'

import { PiniaColada } from '@pinia/colada'
import { modelScopedStorageKey } from '@proj-airi/stage-shared/composables'
import { blobsDatabase, closeClientDatabase, createLocalProfile, defineDeviceSetting, defineProfileSetting, deviceDatabase, flushAllClientStorage, getBootProfileId, getDeviceSettingValue, modelScopedSettingKey, PROFILE_CHAT_SCOPE_ID, profileDatabase, profileDatabaseName, resetClientStorageForTesting, seedDeviceSetting, SettingsRuntime, settingsRuntime } from '@proj-airi/stage-shared/storage'
import { useLive2DNaturalSettings } from '@proj-airi/stage-ui-live2d/composables/live2d'
import { useMMD } from '@proj-airi/stage-ui-mmd/stores/mmd'
import { useMMDNaturalSettings } from '@proj-airi/stage-ui-mmd/stores/natural-settings'
import { useTheme } from '@proj-airi/ui'
import { createPinia, disposePinia } from 'pinia'
import { createSyncedPiniaPlugin } from 'pinia-plugin-synced'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, nextTick, toRaw } from 'vue'
import { createI18n } from 'vue-i18n'

import { CardLedgerRepo } from '../database/repos/card-ledger.repo'
import { characterStateRepo } from '../database/repos/character-state.repo'
import { chatSessionsRepo } from '../database/repos/chat-sessions.repo'
import { memoryRepo } from '../database/repos/memory.repo'
import { recipeStorageRepo } from '../database/repos/recipe-storage.repo'
import { recipesRepo } from '../database/repos/recipes.repo'
import { stickersRepo } from '../database/repos/stickers.repo'
import { trashRepo } from '../database/repos/trash.repo'
import { storage } from '../database/storage'
import { useCharacterBehaviorSettings } from '../features/character-behavior/settings'
import { useHostNoticeSettings } from '../features/host-capabilities/notice-settings'
import { useExpressionPerformanceSettings } from '../features/performance/settings'
import { useSituationSettings } from '../features/situation/settings'
import { importData } from '../libs/data-transfer'
import { LeaderTenure } from '../libs/pinia/leader-tenure'
import { injectKeyPiniaSynced, syncedRoles } from '../libs/pinia/synced-context'
import { toStoredVoiceprint } from '../libs/voice/voiceprint'
import { stateRegistry } from '../persistence/state-registry'
import { answerFlushRequests } from '../persistence/window-flush'
import { useCharacterStateStore } from '../stores/character-state'
import { useChatStore } from '../stores/chat'
import { useChatMigrationStore } from '../stores/chat-migration'
import { useCardRuntimeStore } from '../stores/chat/card-runtime'
import { useChatSessionStore } from '../stores/chat/session-store'
import { useDisplayModelsStore } from '../stores/display-models'
import { useMemoryStore } from '../stores/memory'
import { useModsServerChannelStore } from '../stores/mods/api/channel-server'
import { useAiriCardStore } from '../stores/modules/airi-card'
import { useConsciousnessStore } from '../stores/modules/consciousness'
import { useConsciousnessSettingsStore } from '../stores/modules/consciousness-settings'
import { useDiscordStore } from '../stores/modules/discord'
import { useFactorioStore } from '../stores/modules/gaming-factorio'
import { useMinecraftStore } from '../stores/modules/gaming-minecraft'
import { useHearingStore } from '../stores/modules/hearing'
import { useHomeAssistantStore } from '../stores/modules/home-assistant'
import { useSpeechStore } from '../stores/modules/speech'
import { useVisionStore } from '../stores/modules/vision'
import { useWebSearchStore } from '../stores/modules/web-search'
import { useProviderConfigStore } from '../stores/providers/config'
import { useProviderStore } from '../stores/providers/provider'
import { useRecipesStore } from '../stores/recipes'
import { useSpeechOutputControlStore } from '../stores/speech-output-control'
import { useTrashStore } from '../stores/trash'
import { useVoiceprintStore } from '../stores/voiceprint'
import { DataChangeRunningError, useDataMaintenance } from './use-data-maintenance'

// Keep the model runtime outside this store regression. Voice selection needs no model download.
vi.mock('../libs/inference/adapters/kokoro', () => {
  // The runtime lists voices only from an adapter whose manifest names the loaded model.
  const adapter = {
    state: 'ready',
    manifest: null as { quantization: string, device: string } | null,
    loadModel: async (quantization: string, device: string) => {
      adapter.manifest = { quantization, device }
    },
    getVoices: () => ({ af_heart: { language: 'en-us', name: 'Heart', gender: 'Female' } }),
  }
  return { getKokoroAdapter: async () => adapter }
})

const cleanups: Array<() => void | Promise<void>> = []

/** Mounts the maintenance composable with real stores and a separate synchronization runtime. */
function mountMaintenance(namespace: string, leadership: LeadershipMode) {
  const pinia = createPinia()
  const runtime = createSyncedPiniaPlugin({ namespace, leadership })
  pinia.use(runtime.plugin)
  const pendingActions = new Set<symbol>()
  pinia.use(({ store }) => {
    store.$onAction(({ after, onError }) => {
      const action = Symbol('pending action')
      pendingActions.add(action)
      const settled = () => {
        pendingActions.delete(action)
      }
      after(settled)
      onError(settled)
    })
  })
  // https://github.com/moeru-ai/airi/pull/2477
  // ROOT CAUSE:
  // Maintenance initializes the module channel. A local server can send events
  // after this test destroys Pinia. Isolate the transport and close it before teardown.
  const channel = useModsServerChannelStore(pinia)
  void channel.initialize({ connector: () => ({
    connect: () => ({ send: vi.fn(), close: vi.fn() }),
  }) })
  let maintenance: ReturnType<typeof useDataMaintenance> | undefined
  const app = createApp({
    setup() {
      maintenance = useDataMaintenance()
      return () => null
    },
  })
  app.provide(injectKeyPiniaSynced, runtime)
    .use(pinia)
    .use(PiniaColada)
    .use(createI18n({ legacy: false, locale: 'en', messages: { en } }))
    .mount(document.createElement('div'))
  cleanups.push(async () => {
    // Imported settings wake asynchronous store watchers. Finish their actions before the transport closes.
    await nextTick()
    await vi.waitFor(() => expect(pendingActions.size).toBe(0))
    app.unmount()
    channel.dispose()
    disposePinia(pinia)
    runtime.dispose()
  })
  if (!maintenance)
    throw new Error('Maintenance composable did not initialize')
  return { pinia, runtime, maintenance }
}

// A deletion must reach the rows of the client databases, so every test runs on databases that are open.
beforeEach(async () => {
  await resetClientStorageForTesting()
})

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse())
    await cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  localStorage.clear()
})

// https://github.com/moeru-ai/airi/issues/3154
// ROOT CAUSE:
// Reset removed provider settings but kept module defaults and card overrides.
// Clear unavailable selections in leader actions, including inactive cards, without changing consciousness.
it.each(['leader-only', 'follower-only'] as const)('clears unavailable module providers on every card from %s (Issue #3154)', async (leadership) => {
  localStorage.clear()
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => Response.json({ voices: [], models: [], data: [] })))
  const namespace = `maintenance:${crypto.randomUUID()}`
  const leader = mountMaintenance(namespace, 'leader-only')
  await vi.waitFor(() => expect(leader.runtime.isLeader()).toBe(true))
  const { pinia } = leader
  const providers = useProviderConfigStore(pinia)
  for (const definitionId of ['openai', 'openai-audio-speech', 'openai-audio-transcription']) {
    providers.providers[definitionId] = {
      id: definitionId,
      definitionId,
      config: { apiKey: 'test-key' },
      status: 'configured',
      configuredBy: 'user',
    }
  }
  const consciousness = useConsciousnessStore(pinia)
  consciousness.activeProvider = 'openai'
  consciousness.activeModel = 'chat-model'
  const vision = useVisionStore(pinia)
  vision.activeProvider = 'vision-openai'
  vision.activeModel = 'vision-model'
  vision.customModelName = 'custom-vision-model'
  const speech = useSpeechStore(pinia)
  await speech.selectProviderModel('openai-audio-speech', 'tts-1', 'alloy')
  speech.pitch = 2
  const hearing = useHearingStore(pinia)
  hearing.activeTranscriptionProvider = 'openai-audio-transcription'
  hearing.activeTranscriptionModel = 'whisper-1'
  hearing.activeCustomModelName = 'custom-transcription-model'
  hearing.autoSendDelay = 1234
  const cards = useAiriCardStore(pinia)
  await cards.initialize()
  const inheritedId = await cards.addCard(structuredClone(toRaw(cards.activeCard!)), 'duplicate')
  const partial = structuredClone(toRaw(cards.activeCard!))
  partial.extensions.airi.modules.vision.model = 'card-vision-model'
  partial.extensions.airi.modules.speech.model = 'tts-1'
  partial.extensions.airi.modules.speech.voice_id = 'echo'
  const partialId = await cards.addCard(partial, 'duplicate')
  const explicit = structuredClone(toRaw(cards.activeCard!))
  explicit.extensions.airi.modules = {
    ...explicit.extensions.airi.modules,
    consciousness: { provider: 'openai', model: 'card-chat-model' },
    vision: { provider: 'vision-openai', model: 'card-vision-model' },
    speech: { provider: 'openai-audio-speech', model: 'tts-1', voice_id: 'echo' },
  }
  const inactiveId = await cards.addCard(explicit, 'duplicate')
  const activeId = await cards.addCard(explicit, 'duplicate')
  await cards.activateCard(activeId)
  const caller = leadership === 'leader-only' ? leader : mountMaintenance(namespace, leadership)
  await vi.waitFor(() => expect(caller.runtime.getLeaderId()).toBe(leader.runtime.participantId))
  await vi.waitFor(() => expect(useAiriCardStore(caller.pinia).activeCardId).toBe(activeId))
  const traffic = vi.spyOn(BroadcastChannel.prototype, 'postMessage')

  await caller.maintenance.resetProvidersSettings()

  expect(providers.providers.openai).toBeUndefined()
  expect(vision.activeProvider).toBe('')
  expect(vision.activeModel).toBe('')
  expect(vision.customModelName).toBe('')
  expect(speech.activeSpeechProvider).toBe('speech-noop')
  expect(speech.activeSpeechModel).toBe('')
  expect(speech.activeSpeechVoiceId).toBe('')
  expect(hearing.activeTranscriptionProvider).toBe('')
  expect(hearing.activeTranscriptionModel).toBe('')
  expect(hearing.activeCustomModelName).toBe('')
  expect(hearing.autoSendDelay).toBe(1234)
  expect(speech.pitch).toBe(2)
  expect(consciousness.activeProvider).toBe('openai')
  expect(consciousness.activeModel).toBe('chat-model')
  expect(cards.getModules(activeId).consciousness).toEqual({ provider: 'openai', model: 'card-chat-model' })
  for (const id of [activeId, inactiveId, inheritedId, partialId]) {
    expect(cards.getModules(id)?.vision).toEqual({ provider: '', model: '' })
    expect(cards.getModules(id)?.speech).toEqual({ provider: 'speech-noop', model: '', voice_id: '' })
  }
  expect(cards.getCard(inactiveId)?.extensions.airi.modules.consciousness).toEqual({ provider: 'openai', model: 'card-chat-model' })
  expect(cards.getCard(partialId)?.extensions.airi.modules.speech).toEqual({ provider: '', model: '', voice_id: '' })
  await cards.activateCard(inactiveId)
  expect(speech.activeSpeechProvider).toBe('speech-noop')
  await cards.activateCard(inheritedId)
  expect(vision.activeProvider).toBe('')
  expect(consciousness.activeModel).toBe('chat-model')
  await vi.waitFor(() => expect(useHearingStore(caller.pinia).activeTranscriptionProvider).toBe(''))
  await vi.waitFor(() => expect(useSpeechStore(caller.pinia).activeSpeechProvider).toBe('speech-noop'))
  await nextTick()
  expect(traffic.mock.calls.filter(([message]) => JSON.stringify(message).includes('replaceState'))).toHaveLength(0)
})

// https://github.com/moeru-ai/airi/issues/3154
// ROOT CAUSE:
// Clearing every selection also removes usable local providers. Clear only providers that need removed settings.
// An unavailable explicit override inherits the global speech setting. A card has no None for speech.
it('preserves usable local selections and clears unavailable card overrides (Issue #3154)', async () => {
  localStorage.clear()
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => Response.json({ voices: [], models: [], data: [] })))
  const { pinia, runtime, maintenance } = mountMaintenance(`maintenance:${crypto.randomUUID()}`, 'leader-only')
  await vi.waitFor(() => expect(runtime.isLeader()).toBe(true))
  const speech = useSpeechStore(pinia)
  await speech.selectProviderModel('kokoro-local', 'fp32', 'af_heart')
  const hearing = useHearingStore(pinia)
  hearing.activeTranscriptionProvider = 'browser-web-speech-api'
  hearing.activeTranscriptionModel = 'web-speech-api'
  const cards = useAiriCardStore(pinia)
  await cards.initialize()
  await vi.waitFor(() => expect(useProviderStore(pinia).moduleSpeechProvidersMetadata.some(provider => provider.id === 'kokoro-local')).toBe(true))
  const explicit = structuredClone(toRaw(cards.activeCard!))
  explicit.extensions.airi.modules.speech = { provider: 'openai-audio-speech', model: 'tts-1', voice_id: 'alloy' }
  const unavailableId = await cards.addCard(explicit, 'duplicate')

  await maintenance.resetProvidersSettings()

  expect(speech.activeSpeechProvider).toBe('kokoro-local')
  expect(speech.activeSpeechModel).toBe('fp32')
  expect(speech.activeSpeechVoiceId).toBe('af_heart')
  expect(hearing.activeTranscriptionProvider).toBe('browser-web-speech-api')
  expect(hearing.activeTranscriptionModel).toBe('web-speech-api')
  expect(cards.getCard(unavailableId)?.extensions.airi.modules.speech).toMatchObject({ provider: '', model: '', voice_id: '' })
  expect(cards.getModules(unavailableId)?.speech).toEqual({ provider: 'kokoro-local', model: 'fp32', voice_id: 'af_heart' })
  const snapshot = structuredClone(toRaw(cards.cards))
  await maintenance.resetProvidersSettings()
  await nextTick()
  expect(toRaw(cards.cards)).toEqual(snapshot)
  expect(speech.activeSpeechVoiceId).toBe('af_heart')
})

// https://github.com/moeru-ai/airi/issues/3154
// ROOT CAUSE:
// Custom provider IDs lose their definitions after reset. Account-owned providers also lose settings despite needing no API key.
// Clear both selections before a card initializes, and keep consciousness unchanged.
it('clears removed custom IDs and account-owned providers before card initialization (Issue #3154)', async () => {
  localStorage.clear()
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => Response.json({ voices: [], models: [], data: [] })))
  const { pinia, runtime, maintenance } = mountMaintenance(`maintenance:${crypto.randomUUID()}`, 'leader-only')
  await vi.waitFor(() => expect(runtime.isLeader()).toBe(true))
  const providers = useProviderConfigStore(pinia)
  providers.providers['custom-speech'] = {
    id: 'custom-speech',
    definitionId: 'openai-audio-speech',
    config: { apiKey: 'test-key' },
    status: 'configured',
    configuredBy: 'user',
  }
  providers.providers['custom-vision'] = {
    id: 'custom-vision',
    definitionId: 'openai',
    config: { apiKey: 'test-key' },
    status: 'configured',
    configuredBy: 'user',
  }
  const consciousness = useConsciousnessStore(pinia)
  consciousness.activeProvider = 'openai'
  consciousness.activeModel = 'chat-model'
  const speech = useSpeechStore(pinia)
  await speech.selectProviderModel('custom-speech', 'tts-1', 'alloy')
  const vision = useVisionStore(pinia)
  vision.activeProvider = 'custom-vision'
  vision.activeModel = 'vision-model'
  const hearing = useHearingStore(pinia)
  hearing.activeTranscriptionProvider = 'official-provider-transcription'
  hearing.activeTranscriptionModel = 'auto'
  expect(useAiriCardStore(pinia).activeCard).toBeUndefined()

  await maintenance.resetProvidersSettings()

  expect(speech.activeSpeechProvider).toBe('speech-noop')
  expect(speech.activeSpeechVoiceId).toBe('')
  expect(vision.activeProvider).toBe('')
  expect(vision.activeModel).toBe('')
  expect(hearing.activeTranscriptionProvider).toBe('')
  expect(hearing.activeTranscriptionModel).toBe('')
  expect(consciousness.activeProvider).toBe('openai')
  expect(consciousness.activeModel).toBe('chat-model')
})

// https://github.com/moeru-ai/airi/pull/2490#discussion_r3968502055
// ROOT CAUSE: Sequential awaits stopped independent module cleanup after one
// leader RPC failed. Every reset must settle before the caller receives the error.
it.each(['resetSettings', 'resetState'])('continues independent module resets when the %s RPC fails', async (action) => {
  localStorage.clear()
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => Response.json({ voices: [], models: [] })))
  const namespace = `maintenance:${crypto.randomUUID()}`
  const leader = mountMaintenance(namespace, 'leader-only')
  await vi.waitFor(() => expect(leader.runtime.isLeader()).toBe(true))
  const follower = mountMaintenance(namespace, 'follower-only')
  await vi.waitFor(() => expect(follower.runtime.getLeaderId()).toBe(leader.runtime.participantId))
  const { pinia } = follower
  await useConsciousnessSettingsStore(pinia).setReasoning(true)
  useMinecraftStore(pinia).latestRuntimeContextText = 'previous context'
  // A policy that a module reset must clear, so the picker cannot restore it.
  const homeAssistant = useHomeAssistantStore(pinia)
  homeAssistant.exposureMode = 'deny'
  homeAssistant.deniedEntities = ['lock.front_door']
  const modules = [
    useHearingStore(pinia),
    homeAssistant,
    useSpeechStore(pinia),
    useConsciousnessStore(pinia),
    useWebSearchStore(pinia),
    useDiscordStore(pinia),
    useFactorioStore(pinia),
    useMinecraftStore(pinia),
  ]
  const resetModules: string[] = []
  for (const module of modules) {
    module.$onAction(({ name }) => {
      if (name === 'resetState')
        resetModules.push(module.$id)
    })
  }
  const postMessage = BroadcastChannel.prototype.postMessage
  vi.spyOn(BroadcastChannel.prototype, 'postMessage').mockImplementation(function (this: BroadcastChannel, message) {
    if (JSON.stringify(message).includes(`"${action}"`))
      throw new Error('Reset transport unavailable')
    postMessage.call(this, message)
  })
  await expect(follower.maintenance.resetModulesSettings()).rejects.toThrow('Reset transport unavailable')
  expect(resetModules).toEqual(modules.map(module => module.$id))
  expect(useMinecraftStore(pinia).latestRuntimeContextText).toBe('')
  expect(homeAssistant.exposureMode).toBe('all')
  expect(homeAssistant.deniedEntities).toEqual([])
  expect(useConsciousnessSettingsStore(leader.pinia).reasoning).toBe(action === 'resetState')
})

// ROOT CAUSE:
// Deleting all data kept long-term memories and recipes, so the character still knew facts about the owner.
it('forgets memories and recipes when modules reset', async () => {
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => Response.json({ voices: [], models: [] })))
  const { pinia, runtime, maintenance } = mountMaintenance(`maintenance:${crypto.randomUUID()}`, 'leader-only')
  await vi.waitFor(() => expect(runtime.isLeader()).toBe(true))
  const memory = useMemoryStore(pinia)
  const recipes = useRecipesStore(pinia)
  await memory.write({ description: 'What the owner likes to be called.', body: 'Yumeka.' }, 'default')
  await recipes.add({ name: 'Check in', description: '', instructions: 'Greet softly.', keywords: [], enabled: true })

  await maintenance.resetModulesSettings()

  expect(memory.entries).toEqual([])
  expect(recipes.recipes.filter(recipe => recipe.source === 'user')).toEqual([])
})

it('removes downloaded speech models when all data is deleted', async () => {
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => Response.json({ voices: [], models: [] })))
  const origin = await navigator.storage.getDirectory()
  const root = await origin.getDirectoryHandle('airi-model-assets', { create: true })
  const stored = await (await root.getDirectoryHandle('speech', { create: true }))
    .getDirectoryHandle('v1', { create: true })
  const writable = await (await stored.getFileHandle('data', { create: true })).createWritable()
  await writable.write('model data')
  await writable.close()
  const { runtime, maintenance } = mountMaintenance(`maintenance:${crypto.randomUUID()}`, 'leader-only')
  await vi.waitFor(() => expect(runtime.isLeader()).toBe(true))

  await maintenance.deleteAllData()

  await expect(origin.getDirectoryHandle('airi-model-assets')).rejects.toThrow()
})

it('removes an MMD model cache only after the save that holds its lock has finished', async () => {
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => Response.json({ voices: [], models: [] })))
  const root = await navigator.storage.getDirectory()
  const name = `display-model-${crypto.randomUUID()}`
  const lock = `airi:mmd-opfs:${name}`
  const { runtime, maintenance } = mountMaintenance(`maintenance:${crypto.randomUUID()}`, 'leader-only')
  await vi.waitFor(() => expect(runtime.isLeader()).toBe(true))

  // A save in progress, as `OPFSCache.save` runs it: its last write lands after the deletion reached the cache.
  let settled = false
  let deletion: Promise<void> | undefined
  await navigator.locks.request(lock, async () => {
    await root.getDirectoryHandle(name, { create: true })
    deletion = maintenance.deleteAllData().finally(() => {
      settled = true
    })
    await vi.waitFor(async () => {
      const waiting = (await navigator.locks.query()).pending?.some(request => request.name === lock) ?? false
      expect(waiting || settled).toBe(true)
    }, { timeout: 10_000 })
    await (await root.getDirectoryHandle(name, { create: true })).getFileHandle('__meta.json', { create: true })
  })
  await deletion

  expect(await Array.fromAsync(root.keys())).not.toContain(name)
})

it('forgets derived conversation state, presence, expression, host notice, Natural, and MMD settings when all data is deleted', async () => {
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => Response.json({ voices: [], models: [] })))
  localStorage.setItem('settings/situation-inner', JSON.stringify({ v: 1, threads: [], savedAtMs: 1 }))
  // Documents of a model that is not loaded must go too.
  localStorage.setItem('expression-catalog:unloaded-model', JSON.stringify({ version: 1, overrides: [] }))
  localStorage.setItem('expression-rest:unloaded-model', JSON.stringify({ version: 1, active: [] }))
  // A key that a profile saved before the Natural settings documents; deletion must not leave it to be read back.
  localStorage.setItem('settings/mmd/natural-energy', '0.9')
  const { pinia, runtime, maintenance } = mountMaintenance(`maintenance:${crypto.randomUUID()}`, 'leader-only')
  await vi.waitFor(() => expect(runtime.isLeader()).toBe(true))
  const situationSettings = useSituationSettings(pinia)
  const expressionSettings = useExpressionPerformanceSettings(pinia)
  const hostNotice = useHostNoticeSettings(pinia)
  const mmd = useMMD(pinia)
  const live2dNatural = useLive2DNaturalSettings(pinia)
  const mmdNatural = useMMDNaturalSettings(pinia)
  expect(mmdNatural.document.energy).toBe(0.9)
  await live2dNatural.update({ energy: 0.9, touchHeadScale: { shuka: 1.5 } })
  await situationSettings.update({ shareForegroundWindow: false })
  await expressionSettings.update({ autoExpressions: false })
  await useCharacterBehaviorSettings(pinia).update({ emotion: { bands: false }, idleActivities: false })
  await hostNotice.dismiss('linux-wayland:wayland-cursor-unreported')
  expect(JSON.parse(localStorage.getItem('settings/host-notice')!).dismissedKeys).toEqual(['linux-wayland:wayland-cursor-unreported'])
  mmd.physicsEnabled = false

  await maintenance.deleteAllData()

  expect(localStorage.getItem('settings/situation-inner')).toBeNull()
  expect(Object.keys(localStorage).filter(key => key.startsWith('expression-'))).toEqual([])
  expect(situationSettings.document.shareForegroundWindow).toBe(true)
  expect(expressionSettings.document.autoExpressions).toBe(true)
  expect(useCharacterBehaviorSettings(pinia).document.emotion.bands).toBe(true)
  expect(useCharacterBehaviorSettings(pinia).document.idleActivities).toBe(true)
  expect(localStorage.getItem('settings/character-behavior')).toBeNull()
  expect(hostNotice.document.dismissedKeys).toEqual([])
  expect(localStorage.getItem('settings/host-notice')).toBeNull()
  expect(mmd.physicsEnabled).toBe(true)
  expect(live2dNatural.document).toMatchObject({ energy: 0.5, touchHeadScale: {} })
  expect(mmdNatural.document.energy).toBe(0.5)
  // The sweep after each owner reset removes the stored documents and the keys from before them.
  expect(Object.keys(localStorage).filter(key => /^settings\/(?:live2d|mmd)\/natural/.test(key))).toEqual([])
})

it('empties the character state of every card when all data is deleted', async () => {
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => Response.json({ voices: [], models: [] })))
  const { pinia, runtime, maintenance } = mountMaintenance(`maintenance:${crypto.randomUUID()}`, 'leader-only')
  await vi.waitFor(() => expect(runtime.isLeader()).toBe(true))
  const characterState = useCharacterStateStore(pinia)
  const tenure = new LeaderTenure(runtime, [characterState])
  cleanups.push(() => tenure.dispose())
  await characterState.ready()
  await characterState.importRecord('default', null)
  await characterState.importRecord('another-card', null)
  await expect(characterStateRepo.loadAll()).resolves.toHaveLength(2)

  await maintenance.deleteAllData()

  await expect(characterStateRepo.loadAll()).resolves.toEqual([])
  // No character is active until the next start creates the first one again, so nobody has a state.
  expect(characterState.reading).toBeNull()
})

it('forgets what the character learned when modules reset', async () => {
  const { pinia, runtime, maintenance } = mountMaintenance(`maintenance:${crypto.randomUUID()}`, 'leader-only')
  await vi.waitFor(() => expect(runtime.isLeader()).toBe(true))
  const memory = useMemoryStore(pinia)
  await memory.write({ description: 'What the owner likes to be called.', body: 'Yumeka.' }, 'default')
  memory.enabled = false

  await maintenance.resetModulesSettings()

  expect(memory.entries).toEqual([])
  expect(memory.enabled).toBe(true)
  await expect(storage.getKeys('memory')).resolves.toEqual([])
})

it('removes the voiceprints when all data is deleted', async () => {
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => Response.json({ voices: [], models: [] })))
  seedDeviceSetting('voiceprint.records', [toStoredVoiceprint({ embedding: new Float32Array([1, 0]), seconds: 8 }, { id: 'voiceprint-1', label: '', createdAt: Date.now() })])
  const { pinia, runtime, maintenance } = mountMaintenance(`maintenance:${crypto.randomUUID()}`, 'leader-only')
  await vi.waitFor(() => expect(runtime.isLeader()).toBe(true))
  expect(useVoiceprintStore(pinia).records).toHaveLength(1)

  await maintenance.deleteAllData()

  expect(useVoiceprintStore(pinia).records).toEqual([])
  expect(getDeviceSettingValue('voiceprint.records') ?? []).toEqual([])
})

it('runs every later deletion when an owner reset fails, and still rejects', async () => {
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => Response.json({ voices: [], models: [] })))
  seedDeviceSetting('voiceprint.records', [toStoredVoiceprint({ embedding: new Float32Array([1, 0]), seconds: 8 }, { id: 'voiceprint-1', label: '', createdAt: Date.now() })])
  await storage.setItemRaw('local:chat/sessions/orphan', { messages: [] })
  const { pinia, runtime, maintenance } = mountMaintenance(`maintenance:${crypto.randomUUID()}`, 'leader-only')
  await vi.waitFor(() => expect(runtime.isLeader()).toBe(true))
  vi.spyOn(useDisplayModelsStore(pinia), 'resetDisplayModels').mockRejectedValue(new Error('Model storage unavailable'))

  await expect(maintenance.deleteAllData()).rejects.toThrow('Model storage unavailable')

  expect(getDeviceSettingValue('voiceprint.records') ?? []).toEqual([])
  // The chat sessions come after the display models in the registry.
  await expect(storage.getItemRaw('local:chat/sessions/orphan')).resolves.toBeNull()
})

it('runs every part although the end of the access and the registry fail, and rejects with the first failure', async () => {
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => Response.json({ voices: [], models: [] })))
  const { pinia, runtime, maintenance } = mountMaintenance(`maintenance:${crypto.randomUUID()}`, 'leader-only')
  await vi.waitFor(() => expect(runtime.isLeader()).toBe(true))
  const resetDisplayModels = vi.spyOn(useDisplayModelsStore(pinia), 'resetDisplayModels').mockRejectedValue(new Error('Model storage unavailable'))
  const deleteHostData = vi.fn<() => Promise<void>>(async () => {
    throw new Error('Host unavailable')
  })

  await expect(maintenance.deleteAllDataWithHost({ endAccess: async () => {}, all: deleteHostData })).rejects.toThrow('Model storage unavailable')
  await expect(maintenance.deleteAllDataWithHost({ endAccess: () => Promise.reject(new Error('Main did not answer')), all: deleteHostData })).rejects.toThrow('Main did not answer')

  expect(resetDisplayModels).toHaveBeenCalledTimes(2)
  expect(deleteHostData).toHaveBeenCalledTimes(2)
})

// ROOT CAUSE:
// The reset removed the provider settings of the renderer alone. The host kept its keys, so a new OpenCode Go provider
// used the old key at once.
it('removes the keys of the host when the provider settings reset, and reports a failure of either part', async () => {
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => Response.json({ voices: [], models: [], data: [] })))
  const { pinia, runtime, maintenance } = mountMaintenance(`maintenance:${crypto.randomUUID()}`, 'leader-only')
  await vi.waitFor(() => expect(runtime.isLeader()).toBe(true))
  const providers = useProviderConfigStore(pinia)
  providers.providers.openai = { id: 'openai', definitionId: 'openai', config: { apiKey: 'test-key' }, status: 'configured', configuredBy: 'user' }
  const deleteHostKeys = vi.fn<() => Promise<void>>(async () => {})

  await maintenance.resetProvidersSettings(deleteHostKeys)

  expect(deleteHostKeys).toHaveBeenCalledOnce()
  expect(providers.providers).not.toHaveProperty('openai')
  deleteHostKeys.mockRejectedValueOnce(new Error('Host unavailable'))
  await expect(maintenance.resetProvidersSettings(deleteHostKeys)).rejects.toThrow('Host unavailable')
  vi.spyOn(useProviderStore(pinia), 'resetProviderSettings').mockRejectedValue(new Error('Provider reset failed'))
  await expect(maintenance.resetProvidersSettings(deleteHostKeys)).rejects.toThrow('Provider reset failed')
  expect(deleteHostKeys).toHaveBeenCalledTimes(3)
})

const marker = 'delete-all-data-marker'
/** Valid JSON, so the owners that read the marker before the deletion do not log parse errors. */
const storedMarker = JSON.stringify(marker)
/** A record that the display model list can read. */
const recordMarker = { name: marker }

function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

/** Opens a database that holds `store`, adding the store when the database lacks it. */
async function openWithStore(database: string, store: string): Promise<IDBDatabase> {
  const db = await requestResult(indexedDB.open(database))
  if (db.objectStoreNames.contains(store))
    return db
  db.close()
  const upgrade = indexedDB.open(database, db.version + 1)
  upgrade.onupgradeneeded = () => upgrade.result.createObjectStore(store)
  return await requestResult(upgrade)
}

async function withStore<T>(database: string, store: string, mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await openWithStore(database, store)
  try {
    return await requestResult(run(db.transaction(store, mode).objectStore(store)))
  }
  finally {
    db.close()
  }
}

/** Puts a marker into one location and returns a check that reads whether the marker is still there. */
async function seedMarker(location: StorageLocation): Promise<Array<() => Promise<string | undefined>>> {
  const left = (description: string, present: boolean) => present ? description : undefined
  switch (location.area) {
    case 'localStorage':
    case 'sessionStorage': {
      const area = location.area === 'localStorage' ? localStorage : sessionStorage
      const keys = 'key' in location
        ? [location.key]
        : 'prefix' in location
          ? [`${location.prefix}${marker}`]
          : [modelScopedStorageKey('model-a', location.perModel), modelScopedStorageKey('model-b', location.perModel)]
      keys.forEach(key => area.setItem(key, storedMarker))
      return keys.map(key => async () => left(`${location.area} ${key}`, area.getItem(key) === storedMarker))
    }
    case 'indexedDB': {
      const store = 'store' in location ? location.store : 'records'
      const key = 'store' in location ? `${location.prefix ?? ''}${marker}` : marker
      await withStore(location.database, store, 'readwrite', target => target.put(recordMarker, key))
      if (!('store' in location)) {
        return [async () => left(`indexedDB ${location.database}`, (await indexedDB.databases()).some(database => database.name === location.database))]
      }
      return [async () => left(`indexedDB ${location.database}/${store} ${key}`, await withStore(location.database, store, 'readonly', target => target.get(key)) !== undefined)]
    }
    case 'client': {
      const databases = { device: deviceDatabase, blobs: blobsDatabase, profile: () => profileDatabase(getBootProfileId()) }
      const table = databases[location.database]().table(location.store)
      const keys = 'key' in location
        ? [location.key]
        : 'perModel' in location
          ? [`avatar-default.${location.perModel}`, modelScopedSettingKey('model-b', location.perModel)]
          : [`${'prefix' in location ? location.prefix : ''}${marker}`]
      // Dexie tells every open window about the row, as a write of another window does. The time makes it the newest one.
      // A setting is seeded as a deleted one: its memory copy holds the row, and its ref holds the default, not a value
      // of the wrong type.
      const updatedAt = Date.now() + 60_000
      const deletedAt = location.store === 'settings' || location.store === 'device_settings' ? updatedAt : null
      await table.bulkPut(keys.map(key => ({ key, id: key, namespace: marker, value: recordMarker, card: { key, name: marker }, updatedAt, deletedAt })))
      return keys.map(key => async () => {
        const row: unknown = await table.get(key)
        return left(`${location.database}/${location.store} ${key}`, JSON.stringify(row)?.includes(marker) ?? false)
      })
    }
    case 'opfs': {
      const name = 'directory' in location ? location.directory : `display-model-${marker}`
      const root = await navigator.storage.getDirectory()
      await (await root.getDirectoryHandle(name, { create: true })).getFileHandle(marker, { create: true })
      return [async () => left(`opfs ${name}`, (await Array.fromAsync(root.keys())).includes(name))]
    }
    case 'cacheStorage':
      await (await caches.open(location.cache)).put(`https://example.com/${marker}`, new Response(marker))
      return [async () => left(`cacheStorage ${location.cache}`, await caches.has(location.cache))]
  }
}

// Step 5 of the state registry's focused test: "Delete all data" resets exactly the registered set.
it('leaves no registered location holding data when all data is deleted', async () => {
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => Response.json({ voices: [], models: [] })))
  const { runtime, maintenance } = mountMaintenance(`maintenance:${crypto.randomUUID()}`, 'leader-only')
  await vi.waitFor(() => expect(runtime.isLeader()).toBe(true))
  const checks: Array<() => Promise<string | undefined>> = []
  for (const registration of stateRegistry) {
    for (const location of registration.locations) {
      if (!('kept' in location) || !location.kept)
        checks.push(...await seedMarker(location))
    }
  }

  await maintenance.deleteAllData()
  // A copy that a window still held in memory would be written back now.
  await flushAllClientStorage()

  const remaining = (await Promise.all(checks.map(check => check()))).filter(Boolean)
  expect(remaining).toEqual([])
  // An enrollment that started before the deletion must still see when it happened.
  expect(await deviceDatabase().device_settings.get('voiceprint.deleted-at')).toBeDefined()
})

describe('the client databases after all data is deleted', () => {
  /** The databases of releases before the client databases, each with the store that held its records. */
  const oldDatabases = {
    'keyval-store': 'keyval',
    'localforage': 'keyvaluepairs',
    'airi-chat-assets': 'assets',
    'airi-memory': 'entries',
    'airi-recipes': 'recipes',
    'airi-recipe-storage': 'records',
    'airi-sticker-library': 'records',
    'airi-trash': 'items',
  }
  /** Settings of features that this client leaves out. The migrator still copies them, and no registration names them. */
  const oldKeys = ['settings/photon/api-key', 'settings/sync', 'airi:announcements:seen-ids', 'airi:daily-checkin:claimed-day', 'settings/providers/pending-deletes', 'devtools/notifications/title']

  /** Puts a row without a registration into every store of a client database. */
  async function seedEveryStore(database: Dexie) {
    await Promise.all(database.tables.map(table => table.put({ key: 'left-out.row', id: 'left-out.row', namespace: 'left-out', value: marker, updatedAt: 1, deletedAt: null })))
  }

  async function seedOtherProfile(name: string) {
    const profile = await createLocalProfile({ name, boundAccountId: `account-${name}` })
    await seedEveryStore(profileDatabase(profile.id))
    // The fork opens one profile, so no window keeps a connection to this one.
    closeClientDatabase(profileDatabaseName(profile.id))
    return { id: profile.id, database: profileDatabaseName(profile.id) }
  }

  /** The keys of every row in a database, as `store/key`. */
  async function rowsOf(name: string) {
    const db = await requestResult(indexedDB.open(name))
    try {
      const rows: string[] = []
      for (const store of db.objectStoreNames)
        rows.push(...(await requestResult(db.transaction(store).objectStore(store).getAllKeys())).map(key => `${store}/${key}`))
      return rows.sort()
    }
    finally {
      db.close()
    }
  }

  const databaseNames = async () => (await indexedDB.databases()).map(database => database.name)

  async function mountLeader() {
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => Response.json({ voices: [], models: [] })))
    const { runtime, maintenance } = mountMaintenance(`maintenance:${crypto.randomUUID()}`, 'leader-only')
    await vi.waitFor(() => expect(runtime.isLeader()).toBe(true))
    return maintenance
  }

  /** Makes every deletion of rows in one database fail, as a damaged database does. */
  function failDeletionsIn(database: string) {
    for (const method of ['clear', 'delete'] as const) {
      const original = IDBObjectStore.prototype[method] as (this: IDBObjectStore, ...args: unknown[]) => IDBRequest<undefined>
      vi.spyOn(IDBObjectStore.prototype, method).mockImplementation(function (this: IDBObjectStore, ...args: unknown[]) {
        if (this.transaction.db.name === database)
          throw new DOMException('The disk is damaged', 'UnknownError')
        return original.apply(this, args)
      })
    }
  }

  it('hold only the markers that the next start needs', async () => {
    // With a microphone, the reset selects the first one again, which is a new setting.
    vi.spyOn(navigator.mediaDevices, 'enumerateDevices').mockResolvedValue([])
    const maintenance = await mountLeader()
    const activeId = getBootProfileId()
    await seedEveryStore(profileDatabase(activeId))
    await seedEveryStore(deviceDatabase())
    await seedEveryStore(blobsDatabase())
    await deviceDatabase().profiles.update(activeId, { boundAccountId: 'account-active', name: 'Old name' })
    await profileDatabase(activeId).assets_index.put({ key: 'stickers:migrated-from:airi-stickers', value: 1 })
    const other = await seedOtherProfile('other')
    for (const [database, store] of Object.entries(oldDatabases))
      await withStore(database, store, 'readwrite', target => target.put(marker, 'left-out'))
    oldKeys.forEach(key => localStorage.setItem(key, storedMarker))

    await maintenance.deleteAllData()
    await flushAllClientStorage()

    expect(await rowsOf(profileDatabaseName(activeId))).toEqual(['assets_index/stickers:migrated-from:airi-stickers', 'sync_meta/meta/schema-version'])
    expect(await rowsOf('device')).toEqual([
      'device_settings/meta/active-profile-id',
      'device_settings/meta/schema-version',
      'device_settings/meta/v0-migrated-at',
      'device_settings/voiceprint.deleted-at',
      `profiles/${activeId}`,
    ])
    expect(await deviceDatabase().profiles.get(activeId)).toMatchObject({ name: 'Default', boundAccountId: null })
    expect(await rowsOf('blobs')).toEqual([])
    const names = await databaseNames()
    expect(names).not.toContain(other.database)
    expect(Object.keys(oldDatabases).filter(name => names.includes(name))).toEqual([])
    expect(oldKeys.filter(key => localStorage.getItem(key) !== null)).toEqual([])
  })

  it('are empty also for a profile and an old database that another connection holds open', async () => {
    const maintenance = await mountLeader()
    const other = await seedOtherProfile('other')
    await withStore('keyval-store', 'keyval', 'readwrite', target => target.put(marker, 'left-out'))
    const held = [await requestResult(indexedDB.open(other.database)), await requestResult(indexedDB.open('keyval-store'))]
    try {
      await maintenance.deleteAllData()

      for (const connection of held) {
        for (const store of connection.objectStoreNames)
          expect(await requestResult(connection.transaction(store).objectStore(store).count()), `${connection.name}/${store}`).toBe(0)
      }
      expect(await deviceDatabase().profiles.toCollection().primaryKeys()).toEqual([getBootProfileId()])
      // The deletions of both databases still wait. A second run must not wait behind them.
      await maintenance.deleteAllData()
    }
    finally {
      held.forEach(connection => connection.close())
    }
    await vi.waitFor(async () => expect(await databaseNames()).not.toContain(other.database))
  })

  it('keep a profile listed that could not be cleared, name it, and open the emptied one at the next start', async () => {
    const maintenance = await mountLeader()
    const activeId = getBootProfileId()
    await seedEveryStore(profileDatabase(activeId))
    await seedEveryStore(blobsDatabase())
    const broken = await seedOtherProfile('broken')
    const other = await seedOtherProfile('other')
    localStorage.setItem(oldKeys[0], storedMarker)
    failDeletionsIn(broken.database)
    const deleteHostData = vi.fn<() => Promise<void>>(async () => {})

    await expect(maintenance.deleteAllDataWithHost({ endAccess: async () => {}, all: deleteHostData })).rejects.toThrow(broken.database)

    expect(deleteHostData).toHaveBeenCalledOnce()
    expect(await rowsOf(broken.database)).toContain('characters/left-out.row')
    expect(await rowsOf(profileDatabaseName(activeId))).not.toContain('characters/left-out.row')
    expect(await rowsOf('blobs')).toEqual([])
    expect(await databaseNames()).not.toContain(other.database)
    expect(localStorage.getItem(oldKeys[0])).toBeNull()
    expect((await deviceDatabase().profiles.toCollection().primaryKeys()).toSorted()).toEqual([activeId, broken.id].toSorted())
    // The next start.
    const started = await resetClientStorageForTesting({ deleteDatabases: false })
    expect(started).toMatchObject({ id: activeId, boundAccountId: null })

    vi.mocked(IDBObjectStore.prototype.clear).mockRestore()
    vi.mocked(IDBObjectStore.prototype.delete).mockRestore()
    await maintenance.deleteAllData()
    expect(await databaseNames()).not.toContain(broken.database)
    expect(await deviceDatabase().profiles.toCollection().primaryKeys()).toEqual([activeId])
  })

  it('get no row back from a window that kept its settings in memory', async () => {
    defineProfileSetting('left-out', 'row', { syncGroup: 'preferences' })
    defineDeviceSetting('left-out', 'row')
    const maintenance = await mountLeader()
    const activeId = getBootProfileId()
    const other = await seedOtherProfile('other')
    await seedEveryStore(profileDatabase(activeId))
    await seedEveryStore(deviceDatabase())
    // Each runtime stands for another window: one on the same profile, one on a profile that the deletion removes.
    const windows = [new SettingsRuntime(), new SettingsRuntime()]
    cleanups.push(() => windows.forEach(window => window.reset()))
    await windows[0].hydrate(activeId)
    await windows[1].hydrate(other.id)
    windows.forEach(window => expect(window.getProfileValue('left-out.row')).toBe(marker))

    await maintenance.deleteAllData()

    for (const window of windows) {
      await vi.waitFor(() => expect(window.getProfileValue('left-out.row')).toBeUndefined())
      await vi.waitFor(() => expect(window.getDeviceValue('left-out.row')).toBeUndefined())
      await window.settled()
    }
    // The last writes of a window that closes.
    globalThis.dispatchEvent(new Event('pagehide'))
    await Promise.all(windows.map(window => window.flush()))
    expect(await profileDatabase(activeId).settings.get('left-out.row')).toBeUndefined()
    expect(await profileDatabase(other.id).settings.get('left-out.row')).toBeUndefined()
    expect(await deviceDatabase().device_settings.get('left-out.row')).toBeUndefined()
  })

  // ROOT CAUSE:
  // The databases were emptied once, and the windows were asked for their last writes only after it. A change that still
  // waited in a window was then stored in the empty database.
  it('hold no change that another window made while they were emptied', async () => {
    defineProfileSetting('left-out', 'row', { syncGroup: 'preferences' })
    const maintenance = await mountLeader()
    const { settings } = profileDatabase(getBootProfileId())
    await settings.put({ key: 'left-out.other', namespace: 'left-out', value: marker, revision: 0, dirty: 1, syncGroup: 'preferences', secret: false, updatedAt: 1, deletedAt: null })
    const window = new SettingsRuntime()
    await window.hydrate(getBootProfileId())
    cleanups.push(await answerFlushRequests(() => window.settled()), () => window.reset())
    // No registration names this row, so it goes when the databases are emptied. The window is in the middle of a task
    // then, so its change waits until the next request.
    const change = vi.fn<() => void>(() => {
      const queue = vi.spyOn(globalThis, 'queueMicrotask').mockImplementation(() => {})
      window.setProfileValue('left-out.row', marker)
      queue.mockRestore()
    })
    window.subscribe('profile', 'left-out.other', change)

    await maintenance.deleteAllData()
    await window.settled()

    expect(change).toHaveBeenCalledOnce()
    expect(await settings.get('left-out.row')).toBeUndefined()
    expect(window.getProfileValue('left-out.row')).toBeUndefined()
  })

  it('keep a row written after the deletion when a busy window held a newer one that no registration names', async () => {
    const maintenance = await mountLeader()
    const { settings } = profileDatabase(getBootProfileId())
    const now = Date.now()
    const row = { key: 'left-out.row', namespace: 'left-out', value: 1000, revision: 0, dirty: 1, syncGroup: 'preferences', secret: false, updatedAt: now + 24 * 60 * 60 * 1000, deletedAt: null } as const
    await settings.put(row)
    const { window, handleMessages } = await openBusyWindow()
    expect(window.getProfileValue(row.key)).toBe(1000)

    await maintenance.deleteAllData()
    await settings.put({ ...row, value: 2000, updatedAt: now })
    await handleMessages()
    await window.settled()

    expect(await settings.get(row.key)).toMatchObject({ value: 2000 })
  })
})

// ROOT CAUSE:
// The sweep flushed only the window that ran it. A change that still waited in another window was stored after the sweep,
// and until then that window kept its copy of the deleted row. Rows of another profile went without telling its windows.
it.each(['deleteAllData', 'resetModulesSettings'] as const)('stores no change after %s that still waited in another window', async (action) => {
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => Response.json({ voices: [], models: [] })))
  const { runtime, maintenance } = mountMaintenance(`maintenance:${crypto.randomUUID()}`, 'leader-only')
  await vi.waitFor(() => expect(runtime.isLeader()).toBe(true))
  const profileIds = [getBootProfileId(), (await createLocalProfile({ name: 'Other' })).id]
  const windows = profileIds.map(() => new SettingsRuntime())
  await Promise.all(windows.map((window, index) => window.hydrate(profileIds[index])))
  for (const window of windows) {
    window.setProfileValue('hearing.auto-send-delay', 1000)
    await window.flush()
    cleanups.push(await answerFlushRequests(() => window.settled()), () => window.reset())
  }
  // Both windows are in the middle of a task, so their writes wait for its end.
  const endOfTask: VoidFunction[] = []
  const queue = vi.spyOn(globalThis, 'queueMicrotask').mockImplementation(callback => void endOfTask.push(callback))
  windows.forEach(window => window.setProfileValue('hearing.auto-send-delay', 1234))
  queue.mockRestore()
  expect(endOfTask).toHaveLength(2)

  await maintenance[action]()
  endOfTask.forEach(callback => callback())

  for (const [index, window] of windows.entries()) {
    await window.flush()
    await vi.waitFor(() => expect(window.getProfileValue('hearing.auto-send-delay')).toBeUndefined())
    await window.settled()
    expect(await profileDatabase(profileIds[index]).settings.get('hearing.auto-send-delay')).toBeUndefined()
  }
})

// ROOT CAUSE:
// The deletion swept once after the windows had answered. A change that a window made after its answer was still in memory
// at that sweep, and the second request for the windows' writes then stored it.
it.each(['deleteAllData', 'resetModulesSettings'] as const)('stores no change after %s that another window made after its first answer', async (action) => {
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => Response.json({ voices: [], models: [] })))
  const { runtime, maintenance } = mountMaintenance(`maintenance:${crypto.randomUUID()}`, 'leader-only')
  await vi.waitFor(() => expect(runtime.isLeader()).toBe(true))
  const window = new SettingsRuntime()
  await window.hydrate(getBootProfileId())
  let answers = 0
  cleanups.push(await answerFlushRequests(async () => {
    await window.settled()
    answers += 1
    if (answers > 1)
      return
    // The window is in the middle of a task, so its write waits until the next request.
    const queue = vi.spyOn(globalThis, 'queueMicrotask').mockImplementation(() => {})
    window.setProfileValue('hearing.auto-send-delay', 1234)
    queue.mockRestore()
  }), () => window.reset())

  await maintenance[action]()
  await window.settled()

  expect(answers).toBeGreaterThan(1)
  expect(await profileDatabase(getBootProfileId()).settings.get('hearing.auto-send-delay')).toBeUndefined()
  expect(window.getProfileValue('hearing.auto-send-delay')).toBeUndefined()
})

/** Opens another window that handles its messages in order, but only when a request or the test makes it run. */
async function openBusyWindow() {
  const messages: VoidFunction[] = []
  const handleAll = () => messages.splice(0).forEach(handle => handle())
  const subscribe = Dexie.on.storagemutated.subscribe
  const subscribed = vi.spyOn(Dexie.on.storagemutated, 'subscribe').mockImplementation(listener =>
    subscribe(parts => void messages.push(() => listener(parts))))
  const window = new SettingsRuntime()
  await window.hydrate(getBootProfileId())
  subscribed.mockRestore()
  cleanups.push(await answerFlushRequests(async () => {
    handleAll()
    await window.settled()
  }), () => window.reset())
  const handleMessages = async () => {
    await vi.waitFor(() => expect(messages).not.toHaveLength(0))
    handleAll()
  }
  return { window, handleMessages }
}

// ROOT CAUSE:
// After the device clock moved back, a window can hold a row that is newer than now. When it read the deletion only after
// a new row was written, it took the new row for an older version of its own, and stored the deleted one again.
it.each(['deleteAllData', 'resetModulesSettings'] as const)('keeps a row written after %s when a busy window held a newer deleted one', async (action) => {
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => Response.json({ voices: [], models: [] })))
  const { runtime, maintenance } = mountMaintenance(`maintenance:${crypto.randomUUID()}`, 'leader-only')
  await vi.waitFor(() => expect(runtime.isLeader()).toBe(true))
  const { settings } = profileDatabase(getBootProfileId())
  const now = Date.now()
  const row = { key: 'hearing.auto-send-delay', namespace: 'hearing', value: 1000, revision: 0, dirty: 1, syncGroup: 'preferences', secret: false, updatedAt: now + 24 * 60 * 60 * 1000, deletedAt: null } as const
  await settings.put(row)
  const { window, handleMessages } = await openBusyWindow()
  expect(window.getProfileValue(row.key)).toBe(1000)
  // Its next change waits for the end of a task, so it is stored between the two sweeps and deleted by the second one.
  const queue = vi.spyOn(globalThis, 'queueMicrotask').mockImplementation(() => {})
  window.setProfileValue(row.key, 1234)
  queue.mockRestore()

  await maintenance[action]()
  await settings.put({ ...row, value: 2000, updatedAt: now })
  await handleMessages()
  await window.settled()

  expect(await settings.get(row.key)).toMatchObject({ value: 2000 })
  expect(window.getProfileValue(row.key)).toBe(2000)
})

it.each(['deleteAllData', 'resetModulesSettings'] as const)('reports that a window did not answer %s, and still deletes the rows', async (action) => {
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => Response.json({ voices: [], models: [] })))
  const { runtime, maintenance } = mountMaintenance(`maintenance:${crypto.randomUUID()}`, 'leader-only')
  await vi.waitFor(() => expect(runtime.isLeader()).toBe(true))
  settingsRuntime.setProfileValue('hearing.auto-send-delay', 1000)
  await settingsRuntime.flush()
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true })
  cleanups.push(() => void vi.useRealTimers(), await answerFlushRequests(() => {
    vi.advanceTimersByTime(5_000)
    return new Promise(() => {})
  }))

  await expect(maintenance[action]()).rejects.toThrow('did not answer in time')

  expect(await profileDatabase(getBootProfileId()).settings.get('hearing.auto-send-delay')).toBeUndefined()
})

// ROOT CAUSE:
// Removing a localStorage key fires no `storage` event in the window that removes it. Owners without a reset kept their
// old values in that window, the server channel token among them, and a later write saved them back.
it('forgets the values that owners keep in memory in the window that deletes all data', async () => {
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => Response.json({ voices: [], models: [] })))
  const { pinia, runtime, maintenance } = mountMaintenance(`maintenance:${crypto.randomUUID()}`, 'leader-only')
  await vi.waitFor(() => expect(runtime.isLeader()).toBe(true))
  const channel = useModsServerChannelStore(pinia)
  channel.websocketUrl = 'ws://192.0.2.1:6121/ws'
  channel.websocketAuthToken = 'channel-token'
  const speech = useSpeechOutputControlStore(pinia)
  speech.setSpeechVolume(0)
  const theme = useTheme()
  theme.themeMode.value = 'dark'

  await maintenance.deleteAllData()

  expect(channel.websocketAuthToken).toBe('')
  expect(channel.websocketUrl).not.toBe('ws://192.0.2.1:6121/ws')
  expect(speech.speechMuted).toBe(false)
  expect(speech.speechVolume).toBe(1)
  expect(theme.themeMode.value).toBe('auto')
})

// ROOT CAUSE:
// The chat sessions' reset saves a new empty session and the chat index, and the sweep after it removed both, so the
// session existed only in memory.
it('keeps the new empty chat session in storage after all chat sessions are deleted', async () => {
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => Response.json({ voices: [], models: [] })))
  const { pinia, runtime, maintenance } = mountMaintenance(`maintenance:${crypto.randomUUID()}`, 'leader-only')
  await vi.waitFor(() => expect(runtime.isLeader()).toBe(true))

  await useAiriCardStore(pinia).initialize()
  const sessions = useChatSessionStore(pinia)
  await sessions.initialize()

  // The tasks of a chat that is gone already. No chat names them any more.
  const oldTasks = 'airi.experimental.task-context.v1:gone'
  localStorage.setItem(oldTasks, marker)

  await maintenance.deleteAllChatSessions()

  expect(localStorage.getItem(oldTasks)).toBeNull()
  expect(sessions.activeSessionId).not.toBe('')
  expect(await chatSessionsRepo.getSession(sessions.activeSessionId)).not.toBeNull()
  expect(Object.values((await chatSessionsRepo.getIndex(PROFILE_CHAT_SCOPE_ID))?.characters ?? {}).flatMap(character => Object.keys(character.sessions))).toContain(sessions.activeSessionId)
})

// The cards reset before the chat sessions. In the other order, the chat reset saves a session for a character that the
// next step deletes.
it('keeps no character and no chat session in storage after all data is deleted', async () => {
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => Response.json({ voices: [], models: [] })))
  const { pinia, runtime, maintenance } = mountMaintenance(`maintenance:${crypto.randomUUID()}`, 'leader-only')
  await vi.waitFor(() => expect(runtime.isLeader()).toBe(true))
  const cards = useAiriCardStore(pinia)
  await cards.initialize()
  const sessions = useChatSessionStore(pinia)
  await sessions.initialize()
  expect(cards.activeCardId).not.toBe('')
  const sessionId = sessions.activeSessionId
  expect(await chatSessionsRepo.getSession(sessionId)).not.toBeNull()
  const deletedCard = await cards.addCard({ name: 'Luna', version: '1.0.0' }, 'scratch')
  await cards.removeCard(deletedCard)
  await flushAllClientStorage()
  const { characters } = profileDatabase(getBootProfileId())
  // The recycle bin holds the content of a deleted card. Its row stays without it, so no older copy comes back.
  expect(await characters.get(deletedCard)).toMatchObject({ card: null, deletedAt: expect.any(Number) })
  // An older build kept the content. The next write of the cards takes it out.
  await characters.update(deletedCard, { card: { name: 'Luna' }, updatedAt: Date.now() + 1 })
  await vi.waitFor(async () => {
    await cards.addCard({ name: 'Nova', version: '1.0.0' }, 'scratch')
    await flushAllClientStorage()
    expect(await characters.get(deletedCard)).toMatchObject({ card: null, deletedAt: expect.any(Number) })
  })

  await maintenance.deleteAllData()

  expect(await characters.count()).toBe(0)
  expect(cards.cards.size).toBe(0)
  expect(cards.activeCardId).toBe('')
  expect(sessions.activeSessionId).toBe('')
  expect((await storage.getKeys('local:chat')).filter(key => key.includes('session'))).toEqual([])
  expect(Object.keys((await chatSessionsRepo.getIndex(PROFILE_CHAT_SCOPE_ID))?.characters ?? {})).toEqual([])
})

it('empties the recycle bin and the list of imports in every open window when another window deletes all data', async () => {
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => Response.json({ voices: [], models: [] })))
  const namespace = `maintenance:${crypto.randomUUID()}`
  const stage = mountMaintenance(namespace, 'leader-only')
  useHostNoticeSettings(stage.pinia)
  await vi.waitFor(() => expect(stage.runtime.isLeader()).toBe(true))
  const cards = useAiriCardStore(stage.pinia)
  await cards.initialize()
  const cardId = await cards.addCard({ name: 'Luna', version: '1.0.0' }, 'scratch')
  await cards.removeCard(cardId)
  const trash = useTrashStore(stage.pinia)
  await trash.load()
  expect(trash.items).toHaveLength(1)
  const migration = useChatMigrationStore(stage.pinia)
  await migration.run({ characters: [], chats: [], memories: [] }, { source: 'paste' })
  expect(migration.batches).toHaveLength(1)
  const settings = mountMaintenance(namespace, 'follower-only')
  await vi.waitFor(() => expect(settings.runtime.getLeaderId()).toBe(stage.runtime.participantId))

  await settings.maintenance.deleteAllData()

  await vi.waitFor(() => expect(trash.items).toEqual([]))
  await vi.waitFor(() => expect(migration.batches).toEqual([]))
  expect(await trash.restore({ kind: 'character', itemId: cardId })).toBe(false)
  expect(cards.cards.size).toBe(0)
  expect(await trashRepo.list()).toEqual([])
  expect(await profileDatabase(getBootProfileId()).settings.get('chat-migration.batches')).toBeUndefined()
})

// ROOT CAUSE:
// An import that still ran in any window finished its write after the sweep, or cleaned up after it, and left characters,
// chats, or records of deleted memories on the device.
it('deletes nothing, on the host neither, while an import runs in another window', async () => {
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => Response.json({ voices: [], models: [] })))
  const namespace = `maintenance:${crypto.randomUUID()}`
  const stage = mountMaintenance(namespace, 'leader-only')
  useHostNoticeSettings(stage.pinia)
  await vi.waitFor(() => expect(stage.runtime.isLeader()).toBe(true))
  const cards = useAiriCardStore(stage.pinia)
  await cards.initialize()
  const sessions = useChatSessionStore(stage.pinia)
  await sessions.initialize()
  const settings = mountMaintenance(namespace, 'follower-only')
  await vi.waitFor(() => expect(settings.runtime.getLeaderId()).toBe(stage.runtime.participantId))
  const migration = useChatMigrationStore(stage.pinia)
  const host = { endAccess: vi.fn(async () => {}), all: vi.fn(async () => {}) }
  const writing = Promise.withResolvers<void>()
  const finishWrite = Promise.withResolvers<void>()
  cleanups.push(() => {
    finishWrite.resolve()
    return memoryRepo.clear()
  })
  const add = memoryRepo.add
  vi.spyOn(memoryRepo, 'add').mockImplementationOnce(async (entries) => {
    writing.resolve()
    await finishWrite.promise
    await add(entries)
  })
  const run = migration.run({
    characters: [{ key: 'main', name: 'Imported' }],
    chats: [{ character: 'main', chat: { id: 'old', title: 'Old chat', messages: [{ role: 'user', text: 'Hi' }] } }],
    memories: [{ character: 'main', description: 'Name', body: 'Imported fact.' }],
  }, { source: 'chatgpt' })
  await writing.promise

  await expect(settings.maintenance.deleteAllDataWithHost(host)).rejects.toBeInstanceOf(DataChangeRunningError)

  finishWrite.resolve()
  const batch = await run
  expect(host.endAccess).not.toHaveBeenCalled()
  expect(host.all).not.toHaveBeenCalled()
  expect([...cards.cards.keys()]).toEqual(expect.arrayContaining(batch.characterIds))
  expect(migration.sessionCounts[batch.id]).toBe(1)
  expect((await memoryRepo.list()).map(entry => entry.body)).toEqual(['Imported fact.'])
  expect(migration.batches.map(item => item.id)).toEqual([batch.id])

  await settings.maintenance.deleteAllDataWithHost(host)

  expect(host.endAccess).toHaveBeenCalledOnce()
  expect(host.all).toHaveBeenCalledOnce()
  expect(await memoryRepo.list()).toEqual([])
  expect(cards.cards.size).toBe(0)
  expect(Object.keys(sessions.sessionMetas)).toEqual([])
  expect((await storage.getKeys('local:chat')).filter(key => key.includes('session'))).toEqual([])
  expect(await trashRepo.list()).toEqual([])
  await vi.waitFor(() => expect(migration.batches).toEqual([]))
})

// ROOT CAUSE:
// A restore in the middle of the sweep put the card back after the cards were gone and before the recycle bin was empty.
it('brings no character back that another window restores while all data is deleted', async () => {
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => Response.json({ voices: [], models: [] })))
  const namespace = `maintenance:${crypto.randomUUID()}`
  const stage = mountMaintenance(namespace, 'leader-only')
  await vi.waitFor(() => expect(stage.runtime.isLeader()).toBe(true))
  const cards = useAiriCardStore(stage.pinia)
  await cards.initialize()
  const cardId = await cards.addCard({ name: 'Luna', version: '1.0.0' }, 'scratch')
  await cards.removeCard(cardId)
  const settings = mountMaintenance(namespace, 'follower-only')
  await vi.waitFor(() => expect(settings.runtime.getLeaderId()).toBe(stage.runtime.participantId))
  let restore: Promise<boolean> | undefined
  const clear = trashRepo.clear
  vi.spyOn(trashRepo, 'clear').mockImplementationOnce(async () => {
    restore = useTrashStore(settings.pinia).restore({ kind: 'character', itemId: cardId })
    // Without the lock, the restore ends here, after the cards were swept.
    await Promise.race([restore, vi.waitFor(async () => expect((await navigator.locks.query()).pending?.some(lock => lock.name === 'airi:data-change')).toBe(true))])
    await clear()
  })

  await stage.maintenance.deleteAllData()

  expect(await restore).toBe(false)
  expect(cards.cards.size).toBe(0)
  expect(await trashRepo.list()).toEqual([])
})

// ROOT CAUSE:
// The undo of an import and the deletion of a character read their data, and then waited for the sweep. They wrote it
// back into the empty storage: records of the deleted memories, and the character in the recycle bin.
it('writes nothing back for an undo and a deletion of a character that wait while all data is deleted', async () => {
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => Response.json({ voices: [], models: [] })))
  const { pinia, runtime, maintenance } = mountMaintenance(`maintenance:${crypto.randomUUID()}`, 'leader-only')
  await vi.waitFor(() => expect(runtime.isLeader()).toBe(true))
  const cards = useAiriCardStore(pinia)
  await cards.initialize()
  await useChatSessionStore(pinia).initialize()
  const cardId = await cards.addCard({ name: 'Luna', version: '1.0.0' }, 'scratch')
  const migration = useChatMigrationStore(pinia)
  const batch = await migration.run({ characters: [], chats: [], memories: [{ description: 'Name', body: 'Imported fact.' }] }, { source: 'chatgpt' })
  const removeMemories = vi.spyOn(memoryRepo, 'remove')
  const waiting: Promise<unknown>[] = []
  const pendingChanges = async () => (await navigator.locks.query()).pending?.filter(lock => lock.name === 'airi:data-change').length
  const clear = memoryRepo.clear
  vi.spyOn(memoryRepo, 'clear').mockImplementationOnce(async () => {
    waiting.push(migration.remove(batch.id), cards.removeCard(cardId))
    // Without the lock, both end here, before the sweep does.
    await Promise.race([Promise.all(waiting), vi.waitFor(async () => expect(await pendingChanges()).toBe(2))])
    await clear()
  })

  await maintenance.deleteAllData()
  await Promise.all(waiting)

  expect(removeMemories).not.toHaveBeenCalled()
  expect(await trashRepo.list()).toEqual([])
  expect(cards.cards.size).toBe(0)
  expect(migration.batches).toEqual([])
})

// ROOT CAUSE:
// The deletion swept without the lock. An import that started during the sweep lost a part of what it had written.
it('lets an import that starts while all data is deleted write only after the last deletion', async () => {
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => Response.json({ voices: [], models: [] })))
  const { pinia, runtime, maintenance } = mountMaintenance(`maintenance:${crypto.randomUUID()}`, 'leader-only')
  await vi.waitFor(() => expect(runtime.isLeader()).toBe(true))
  await useAiriCardStore(pinia).initialize()
  await useChatSessionStore(pinia).initialize()
  const migration = useChatMigrationStore(pinia)
  let run: ReturnType<typeof migration.run> | undefined
  // The memories go in the middle of the sweep, before the characters and the chats.
  const clear = memoryRepo.clear
  vi.spyOn(memoryRepo, 'clear').mockImplementationOnce(async () => {
    await clear()
    run = migration.run({
      characters: [{ key: 'main', name: 'Imported' }],
      chats: [{ character: 'main', chat: { id: 'old', title: 'Old chat', messages: [{ role: 'user', text: 'Hi' }] } }],
      memories: [{ character: 'main', description: 'Name', body: 'Imported fact.' }],
    }, { source: 'chatgpt' })
    // Without the lock, the import ends in the middle of the sweep.
    await Promise.race([run, vi.waitFor(async () => expect((await navigator.locks.query()).pending?.some(lock => lock.name === 'airi:data-change')).toBe(true))])
  })

  cleanups.push(() => memoryRepo.clear())

  await maintenance.deleteAllData()
  const batch = await run!

  expect([...useAiriCardStore(pinia).cards.keys()]).toEqual(batch.characterIds)
  expect(migration.sessionCounts[batch.id]).toBe(1)
  expect((await memoryRepo.list()).map(entry => entry.body)).toEqual(['Imported fact.'])
  expect(migration.batches.map(item => item.id)).toEqual([batch.id])
})

/** A card that stores a value, sets a timer, and asks the model, each time it gets an event. */
const cardModule = `
export const storage = { version: 1 }
export const cards = {
  timer: {
    view: () => ({ type: 'text', text: 'Timer' }),
    on: () => ({ update: { state: 1, text: 'started' }, store: { runs: 1 }, wake: { after: 600000, name: 'tick' }, ask: 'Cheer' }),
  },
}
`

// ROOT CAUSE:
// The window that runs the cards kept its list of card timers in memory. The deletion only emptied the stored list, so
// the next card that changed a timer saved the others back. The runtimes, their timers, and their questions lived on too.
it('stops the cards of the stage window when another window deletes all data, and nothing they kept comes back', async () => {
  // The card scripts load their WebAssembly runtime with `fetch`.
  const load = globalThis.fetch
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (input, init) => String(input).includes('.wasm') ? load(input, init) : Response.json({ voices: [], models: [] })))
  const namespace = `maintenance:${crypto.randomUUID()}`
  const stage = mountMaintenance(namespace, 'leader-only')
  cleanups.push(stage.runtime.addRole(syncedRoles.speechPlayer))
  // The stage window creates this store at its start. A routed reset fails when the leader has not.
  useHostNoticeSettings(stage.pinia)
  await vi.waitFor(() => expect(stage.runtime.isLeader()).toBe(true))
  await useAiriCardStore(stage.pinia).initialize()
  const sessions = useChatSessionStore(stage.pinia)
  await sessions.initialize()
  const recipes = useRecipesStore(stage.pinia)
  await recipes.add({ name: 'Timer', description: '', instructions: '', keywords: [], enabled: true, module: cardModule, cards: [{ name: 'timer', example: { data: {}, text: 'Timer' } }], permissions: [{ kind: 'model', purpose: 'To cheer' }] })
  const kind = `recipe/${recipes.recipes.find(recipe => recipe.name === 'Timer')!.id}/timer`
  const sessionId = sessions.activeSessionId
  await sessions.storeMessage(sessionId, {
    id: 'reply',
    role: 'assistant',
    content: '',
    slices: ['one', 'two'].map(id => ({ type: 'part' as const, id, kind, data: {}, text: '' })),
    tool_results: [],
    createdAt: 1,
  })
  const cardRuntime = useCardRuntimeStore(stage.pinia)
  const places = ['one', 'two'].map(partId => ({ sessionId, messageId: 'reply', partId, kind }))
  for (const place of places)
    expect(await cardRuntime.dispatch(place, { name: 'press' }, 'hand')).toMatchObject({ status: 'done' })
  expect(Object.keys(cardRuntime.held)).toHaveLength(2)
  expect(await storage.getItem('local:card-wakes/profile')).toMatchObject({ entries: [{ partId: 'one' }, { partId: 'two' }] })
  expect(await storage.getKeys('recipe-storage')).toHaveLength(1)
  const settings = mountMaintenance(namespace, 'follower-only')
  await vi.waitFor(() => expect(settings.runtime.getLeaderId()).toBe(stage.runtime.participantId))

  await settings.maintenance.deleteAllData()

  expect(cardRuntime.held).toEqual({})
  // A view that still shows a card can send it one more event.
  expect(await cardRuntime.dispatch(places[0], { name: 'press' }, 'hand')).toMatchObject({ status: 'problem' })
  expect(await storage.getItem('local:card-wakes/profile')).toBeNull()
  expect(await storage.getKeys('recipe-storage')).toEqual([])
})

// ROOT CAUSE:
// The chats were deleted one by one while the cards still ran and the chats stayed in memory. A card that wrote meanwhile
// saved a chat that was already deleted, with all of its messages.
it('brings no deleted chat back when a card writes while the chats are deleted', async () => {
  const load = globalThis.fetch
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (input, init) => String(input).includes('.wasm') ? load(input, init) : Response.json({ voices: [], models: [] })))
  const { pinia, runtime, maintenance } = mountMaintenance(`maintenance:${crypto.randomUUID()}`, 'leader-only')
  cleanups.push(runtime.addRole(syncedRoles.speechPlayer))
  useHostNoticeSettings(pinia)
  await vi.waitFor(() => expect(runtime.isLeader()).toBe(true))
  await useAiriCardStore(pinia).initialize()
  const sessions = useChatSessionStore(pinia)
  await sessions.initialize()
  const recipes = useRecipesStore(pinia)
  await recipes.add({ name: 'Timer', description: '', instructions: '', keywords: [], enabled: true, module: cardModule, cards: [{ name: 'timer', example: { data: {}, text: 'Timer' } }], permissions: [{ kind: 'model', purpose: 'To cheer' }] })
  const kind = `recipe/${recipes.recipes.find(recipe => recipe.name === 'Timer')!.id}/timer`
  const sessionId = sessions.activeSessionId
  // The deletion goes on with this chat after it deleted the chat of the card.
  await sessions.createSession(useAiriCardStore(pinia).activeCardId, { setActive: false })
  await sessions.storeMessage(sessionId, { id: 'reply', role: 'assistant', content: '', slices: [{ type: 'part', id: 'one', kind, data: {}, text: '' }], tool_results: [], createdAt: 1 })
  const cardRuntime = useCardRuntimeStore(pinia)
  const place = { sessionId, messageId: 'reply', partId: 'one', kind }
  await cardRuntime.dispatch(place, { name: 'press' }, 'hand')
  expect(Object.keys(cardRuntime.held)).toHaveLength(1)
  const deleteSession = chatSessionsRepo.deleteSession
  let heldAtDeletion: unknown
  let lateWrites: Promise<unknown>[] = []
  vi.spyOn(chatSessionsRepo, 'deleteSession').mockImplementationOnce(async (id, owner) => {
    heldAtDeletion = { ...cardRuntime.held }
    await deleteSession(id, owner)
    // What a card wrote and what the owner changed at the last moment. Both wait in the queue of the deletions.
    lateWrites = [sessions.storePartState(sessionId, 'reply', 'one', 2, 'late'), sessions.setSessionPinned(sessionId, true)]
  })

  await maintenance.deleteAllData()
  await Promise.all(lateWrites)

  expect(lateWrites).toHaveLength(2)
  expect(heldAtDeletion).toEqual({})
  expect(await chatSessionsRepo.getSession(sessionId)).toBeNull()
  expect(JSON.stringify(await chatSessionsRepo.getIndex(PROFILE_CHAT_SCOPE_ID))).not.toContain(sessionId)
  expect(await storage.getItem('local:card-wakes/profile')).toBeNull()
})

/** One window that runs the cards, with a chat whose reply shows a timer card. */
async function openTimerChat(module = cardModule) {
  const load = globalThis.fetch
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (input, init) => String(input).includes('.wasm') ? load(input, init) : Response.json({ voices: [], models: [] })))
  const { pinia, runtime } = mountMaintenance(`maintenance:${crypto.randomUUID()}`, 'leader-only')
  cleanups.push(runtime.addRole(syncedRoles.speechPlayer))
  await vi.waitFor(() => expect(runtime.isLeader()).toBe(true))
  await useAiriCardStore(pinia).initialize()
  const sessions = useChatSessionStore(pinia)
  await sessions.initialize()
  const recipes = useRecipesStore(pinia)
  await recipes.add({ name: 'Timer', description: '', instructions: '', keywords: [], enabled: true, module, cards: [{ name: 'timer', example: { data: {}, text: 'Timer' } }], permissions: [{ kind: 'model', purpose: 'To cheer' }] })
  const kind = `recipe/${recipes.recipes.find(recipe => recipe.name === 'Timer')!.id}/timer`
  const sessionId = sessions.activeSessionId
  await sessions.storeMessage(sessionId, { id: 'reply', role: 'assistant', content: '', slices: [{ type: 'part', id: 'one', kind, data: {}, text: '' }], tool_results: [], createdAt: 1 })
  const cardRuntime = useCardRuntimeStore(pinia)
  await vi.waitFor(() => expect(cardRuntime.timersReady).toBe(true))
  const ledger = async () => {
    const { entries, questions = [], work = [], parts = [] } = await new CardLedgerRepo().read()
    return [entries, questions, work, parts]
  }
  return { pinia, sessions, sessionId, recipes, cardRuntime, ledger, place: { sessionId, messageId: 'reply', partId: 'one', kind } }
}

// ROOT CAUSE:
// A card reads its chat before it writes its timer. A chat that was deleted in between left the new timer, with the text
// of the card, and the timer showed a new part of the card in another chat.
it('keeps no timer that a card sets while its chat is deleted', async () => {
  const { sessions, sessionId, cardRuntime, ledger, place } = await openTimerChat()
  const transact = CardLedgerRepo.prototype.transact
  // The write of the event waits until the chat is gone. The deletion writes the ledger itself.
  vi.spyOn(CardLedgerRepo.prototype, 'transact').mockImplementationOnce(async function (this: CardLedgerRepo, ...change) {
    await sessions.deleteSession(sessionId)
    return transact.apply(this, change)
  })

  await cardRuntime.dispatch(place, { name: 'press' }, 'hand')

  expect(await chatSessionsRepo.getSession(sessionId)).toBeNull()
  expect(await ledger()).toEqual([[], [], [], []])
  expect(cardRuntime.held).toEqual({})
})

// ROOT CAUSE:
// A card reads the storage of its recipe again after its change is kept. A chat that was deleted during that read still
// let the character say the line and play the emotion of the card.
it.each([0, 1, 2])('plays what a press led to only while its chat is there (chats in the deletion: %s)', async (count) => {
  const { sessions, sessionId, cardRuntime, place } = await openTimerChat(`
export const storage = { version: 1 }
export const cards = { timer: { view: () => ({ type: 'text', text: 'Timer' }), on: () => ({ end: true, store: { runs: 1 }, act: { emotion: 'happy' } }) } }
`)
  const played = vi.fn()
  cardRuntime.onAct(played)
  const batch = count > 1 ? [sessionId, await sessions.createSession(useAiriCardStore().activeCardId)] : [sessionId]
  // The deletion of the other chat waits, so the batch is not over when the card plays.
  const done = Promise.withResolvers<void>()
  const other = Promise.withResolvers<void>()
  const deleteSession = chatSessionsRepo.deleteSession
  let deletion: Promise<void> | undefined
  const get = recipeStorageRepo.get
  // The first read gives the event its value, and the second one follows the change.
  vi.spyOn(recipeStorageRepo, 'get').mockImplementationOnce(get).mockImplementationOnce(async (...key) => {
    if (count > 1) {
      vi.spyOn(chatSessionsRepo, 'deleteSession').mockImplementationOnce(deleteSession).mockImplementationOnce(async (...args) => {
        other.resolve()
        await done.promise
        return deleteSession.apply(chatSessionsRepo, args)
      })
    }
    if (count)
      deletion = sessions.deleteSessions(batch)
    await (count > 1 ? other.promise : deletion)
    return get(...key)
  })

  expect(await cardRuntime.dispatch(place, { name: 'press' }, 'hand')).toMatchObject({ status: 'done' })

  done.resolve()
  await deletion
  expect(played.mock.calls).toEqual(count ? [] : [[{ sessionId, emotion: 'happy' }]])
})

// ROOT CAUSE:
// The removal of a recipe takes its storage before every window knows that the recipe is gone. The value of a card event
// that landed after it came back for good.
it('stores no value of a card whose recipe is removed while its event runs', async () => {
  const { recipes, cardRuntime, place } = await openTimerChat()
  const transact = CardLedgerRepo.prototype.transact
  vi.spyOn(CardLedgerRepo.prototype, 'transact').mockImplementationOnce(async function (this: CardLedgerRepo, ...change) {
    // The removal as another window makes it. This window reads its recipes again only later.
    await recipesRepo.remove([recipes.recipes[0]!.id], Date.now())
    return transact.apply(this, change)
  })

  expect(await cardRuntime.dispatch(place, { name: 'press' }, 'hand')).toMatchObject({ status: 'problem' })

  expect(await storage.getKeys('recipe-storage')).toEqual([])
})

// ROOT CAUSE:
// The removal of a message left the timers, the question, and the work of its cards. The next timer found its part gone,
// so it showed a new part of the card, with the text that the owner removed.
it.each(['deletes the message', 'clears the chat'] as const)('keeps nothing of a card when the owner %s, and leaves the cards of another chat', async (action) => {
  const { pinia, sessions, sessionId, cardRuntime, ledger, place } = await openTimerChat()
  const chat = useChatStore(pinia)
  cleanups.push(() => chat.dispose())
  const other = { ...place, sessionId: await sessions.createSession(useAiriCardStore(pinia).activeCardId, { setActive: false }) }
  await sessions.storeMessage(other.sessionId, { ...structuredClone(toRaw(sessions.getSessionMessages(sessionId)[0]!)), id: 'reply' })
  await cardRuntime.dispatch(place, { name: 'press' }, 'hand')
  await cardRuntime.dispatch(other, { name: 'press' }, 'hand')
  expect(Object.keys(cardRuntime.held)).toHaveLength(2)

  if (action === 'deletes the message') {
    // Another message goes first, so the index of the reply names no message when the deletion reaches it.
    await sessions.replaceSessionHistory(sessionId, [{ id: 'hello', role: 'user', content: 'Hello', createdAt: 0 }, ...sessions.getSessionMessages(sessionId).map(message => toRaw(message))])
    const transact = CardLedgerRepo.prototype.transact
    vi.spyOn(CardLedgerRepo.prototype, 'transact').mockImplementationOnce(async function (this: CardLedgerRepo, ...change) {
      await sessions.deleteMessage({ sessionId, messageId: 'hello' })
      return transact.apply(this, change)
    })
    await chat.deleteMessage({ sessionId, index: 1 })
    expect(sessions.getSessionMessages(sessionId)).toEqual([])
  }
  else {
    await chat.cleanup(sessionId)
  }

  expect((await ledger()).flat().map(record => record.sessionId)).toEqual([other.sessionId, other.sessionId])
  expect(cardRuntime.timers.map(timer => timer.sessionId)).toEqual([other.sessionId])
  expect(Object.keys(cardRuntime.held)).toEqual([`${other.sessionId}/reply/one`])
})

// ROOT CAUSE:
// A question of an archived chat moves to a new part in another chat. The records and the message moved in two writes, so
// a deletion of the archived chat in between left the text of the card in the other chat, and a failed save of the list
// of chats sent the records back and left a copy.
it.each(['the archived chat is deleted', 'the list of chats does not save'] as const)('moves the question of an archived chat with its card, or neither, when %s', async (event) => {
  const { pinia, sessions, sessionId, cardRuntime, ledger, place } = await openTimerChat()
  await cardRuntime.dispatch(place, { name: 'press' }, 'hand')
  expect(Object.keys(cardRuntime.held)).toHaveLength(1)
  // The character goes on in another chat, so the question moves there.
  const target = await sessions.createSession(useAiriCardStore(pinia).activeCardId)
  const ensureCharacterSession = sessions.ensureCharacterSession
  const settled = Promise.withResolvers<void>()
  sessions.$onAction(({ name, after, onError }) => {
    if (name !== 'receiveCard')
      return
    after(() => settled.resolve())
    onError(() => settled.resolve())
  })
  let archived: Promise<unknown> | undefined
  let pinned: Promise<unknown> | undefined
  vi.spyOn(sessions, 'ensureCharacterSession').mockImplementationOnce(async (characterId) => {
    const found = await ensureCharacterSession(characterId)
    await archived
    if (event === 'the archived chat is deleted') {
      await sessions.deleteSession(sessionId)
      return found
    }
    // A pin that comes while the move is written stays. It saves the list first, and then the save of the move fails.
    const saveIndex = chatSessionsRepo.saveIndex
    vi.spyOn(chatSessionsRepo, 'saveIndex').mockImplementationOnce(saveIndex).mockRejectedValueOnce(new Error('The storage failed'))
    const saveMovedCard = chatSessionsRepo.saveMovedCard
    vi.spyOn(chatSessionsRepo, 'saveMovedCard').mockImplementationOnce(async (...args) => {
      const result = await saveMovedCard(...args)
      pinned = sessions.setSessionPinned(target, true)
      await vi.waitFor(() => expect(sessions.sessionMetas[target]?.pinnedAt).toBeDefined())
      return result
    })
    return found
  })

  archived = sessions.setSessionsArchived([sessionId], true)
  await settled.promise

  await pinned
  const moved = event === 'the list of chats does not save'
  expect(sessions.sessionMetas[target]?.pinnedAt !== undefined).toBe(moved)
  await vi.waitFor(() => expect(Object.keys(cardRuntime.held).map(key => key.split('/')[0])).toEqual(moved ? [target] : []))
  const messages = (await chatSessionsRepo.getSession(target))?.messages ?? []
  expect(messages.map(message => message.id)).toEqual(Object.keys(cardRuntime.held).map(key => key.split('/')[1]))
  expect(sessions.getSessionMessages(target).map(message => message.id)).toEqual(messages.map(message => message.id))
  expect((await ledger()).flat().map(record => record.sessionId)).toEqual(moved ? [target, target] : [])
})

// ROOT CAUSE:
// The deletion of all chats dropped every save that waited for it. A new chat got an id and no record, and a backup that
// was imported at that moment came back without its list of chats.
it('opens a new chat and imports a backup that wait for the deletion of all chats, and copies no deleted chat', async () => {
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => Response.json({ voices: [], models: [] })))
  const { pinia, runtime, maintenance } = mountMaintenance(`maintenance:${crypto.randomUUID()}`, 'leader-only')
  await vi.waitFor(() => expect(runtime.isLeader()).toBe(true))
  const cards = useAiriCardStore(pinia)
  await cards.initialize()
  const sessions = useChatSessionStore(pinia)
  await sessions.initialize()
  const oldId = sessions.activeSessionId
  await sessions.commitUserMessage(oldId, { id: 'hello', role: 'user', content: 'Hello', createdAt: 1 })
  const backup = await sessions.exportSessions()
  const deleteSession = chatSessionsRepo.deleteSession
  /** Deletes all chats, and starts `change` while the first chat is deleted. */
  async function deleteDuring<T>(change: () => Promise<T>) {
    let changed: Promise<T> | undefined
    vi.spyOn(chatSessionsRepo, 'deleteSession').mockImplementationOnce(async (id, owner) => {
      changed = change()
      changed.catch(() => {})
      await deleteSession(id, owner)
    })
    await maintenance.deleteAllChatSessions()
    return await changed!
  }
  const storedIds = async () => Object.values((await chatSessionsRepo.getIndex(PROFILE_CHAT_SCOPE_ID))!.characters).flatMap(character => Object.keys(character.sessions))

  const newId = await deleteDuring(() => sessions.createSession(cards.activeCardId))
  expect(await storedIds()).toContain(newId)
  expect(await storedIds()).not.toContain(oldId)
  expect(await chatSessionsRepo.getSession(newId)).not.toBeNull()

  await expect(deleteDuring(() => sessions.createSession(cards.activeCardId, { parentSessionId: newId }))).rejects.toThrow('All chats were deleted')
  await expect(deleteDuring(() => sessions.createSession(cards.activeCardId, { messages: [{ id: 'hello', role: 'user', content: 'Hello', createdAt: 1 }] }))).rejects.toThrow('All chats were deleted')

  await deleteDuring(() => sessions.importSessions(backup))
  expect(await storedIds()).toContain(oldId)
  expect((await chatSessionsRepo.getSession(oldId))?.messages).toMatchObject([{ content: 'Hello' }])

  const saveIndex = chatSessionsRepo.saveIndex
  let deletion: unknown
  vi.spyOn(chatSessionsRepo, 'saveIndex').mockImplementationOnce(async (index) => {
    deletion = await maintenance.deleteAllChatSessions().catch(error => error)
    await saveIndex(index)
  })
  await sessions.importSessions(backup)
  expect(deletion).toBeInstanceOf(DataChangeRunningError)
  expect((await chatSessionsRepo.getSession(oldId))?.messages).toMatchObject([{ content: 'Hello' }])
})

// ROOT CAUSE:
// A backup from before the profile databases names the owner `local`. The restore saved the list of chats under that
// name, and the next start reads the list of the profile, so it showed none of the restored chats.
it('lists the chats of a backup from an older release after the app starts again', async () => {
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => Response.json({ voices: [], models: [] })))
  const start = async () => {
    const { pinia, runtime } = mountMaintenance(`maintenance:${crypto.randomUUID()}`, 'leader-only')
    await vi.waitFor(() => expect(runtime.isLeader()).toBe(true))
    await useAiriCardStore(pinia).initialize()
    const sessions = useChatSessionStore(pinia)
    await sessions.initialize()
    return { sessions, characterId: useAiriCardStore(pinia).activeCardId }
  }
  const { sessions, characterId } = await start()
  const meta = { sessionId: 'old-chat', userId: 'local', characterId, title: 'Old chat', createdAt: 1, updatedAt: 1 }
  await sessions.importSessions({
    format: 'chat-sessions-index:v1',
    index: { userId: 'local', characters: { [characterId]: { activeSessionId: meta.sessionId, sessions: { [meta.sessionId]: meta } } } },
    sessions: { [meta.sessionId]: { meta, messages: [{ id: 'hello', role: 'user', content: 'Hello', createdAt: 1 }] } },
  })
  for (const cleanup of cleanups.splice(0).reverse())
    await cleanup()

  const restarted = (await start()).sessions

  expect(restarted.sessionMetas[meta.sessionId]).toMatchObject({ title: 'Old chat', userId: PROFILE_CHAT_SCOPE_ID })
  expect(await restarted.loadSession(meta.sessionId)).toBe(true)
  expect(restarted.getSessionMessages(meta.sessionId)).toMatchObject([{ content: 'Hello' }])
  expect((await chatSessionsRepo.getSession(meta.sessionId))?.meta.userId).toBe(PROFILE_CHAT_SCOPE_ID)
})

// ROOT CAUSE:
// The sweep emptied the sticker library, the copy's marker included, before it deleted the old sticker database, whose
// deletion an open connection delayed. The next read ran the copy again and waited behind that deletion, holding the
// sticker write lock.
it('reads the sticker library at once after all data is deleted while a connection delays the old database\'s deletion', async () => {
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => Response.json({ voices: [], models: [] })))
  // The copy runs while no old database exists, and writes its marker.
  await stickersRepo.read()
  await withStore('airi-stickers', 'entries', 'readwrite', target => target.put({ id: 'old-sticker' }, 'old-sticker'))
  // Another window that copied from the old database keeps its connection open.
  const copyConnection = await requestResult(indexedDB.open('airi-stickers'))
  const { runtime, maintenance } = mountMaintenance(`maintenance:${crypto.randomUUID()}`, 'leader-only')
  await vi.waitFor(() => expect(runtime.isLeader()).toBe(true))
  try {
    await maintenance.deleteAllData()

    expect((await stickersRepo.read()).records).toEqual([])
  }
  finally {
    copyConnection.close()
  }
})

// ROOT CAUSE:
// Current voice values defined the schema. Fixed optional fields let backups cross different selections.
it.each([true, false])('restores speech voices independently of the destination selection (selected: %s)', async (selected) => {
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => Response.json({ voices: [], models: [] })))
  const { pinia, runtime, maintenance } = mountMaintenance(`maintenance:${crypto.randomUUID()}`, 'leader-only')
  await vi.waitFor(() => expect(runtime.isLeader()).toBe(true))
  const speech = useSpeechStore(pinia)
  const voice = { id: 'backup-voice', name: 'Backup voice', provider: 'speech-noop', languages: [{ code: 'en', title: 'English' }], previewURL: '' }
  speech.activeSpeechVoice = selected ? voice : undefined
  const adapter = maintenance.createModuleSettingsExportAdapter()
  const file = new File([await adapter.encode(await adapter.read())], 'modules.json')
  speech.activeSpeechVoice = selected ? undefined : voice
  const importer = maintenance.createModuleSettingsImportAdapter()

  await importer.apply(await importer.validate(await importer.decode(file)))

  expect(speech.activeSpeechVoice).toEqual(selected ? voice : undefined)
})

// ROOT CAUSE:
// Pinia state omitted the computed exposure mode. The backup contract now captures it and restores its persisted setter.
it.each(['allow', 'deny'] as const)('preserves the Home Assistant %s policy through a backup', async (mode) => {
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => Response.json({ voices: [], models: [] })))
  const { pinia, runtime, maintenance } = mountMaintenance(`maintenance:${crypto.randomUUID()}`, 'leader-only')
  await vi.waitFor(() => expect(runtime.isLeader()).toBe(true))
  const homeAssistant = useHomeAssistantStore(pinia)
  homeAssistant.enabled = true
  homeAssistant.exposureMode = mode
  homeAssistant.allowedEntities = ['light.living_room']
  homeAssistant.deniedEntities = ['lock.front_door']
  const adapter = maintenance.createModuleSettingsExportAdapter()
  const file = new File([await adapter.encode(await adapter.read())], 'modules.json')
  homeAssistant.resetState()
  const importer = maintenance.createModuleSettingsImportAdapter()

  await importer.apply(await importer.validate(await importer.decode(file)))

  expect(homeAssistant.exposureMode).toBe(mode)
  expect(homeAssistant.exposure).toEqual({ mode, entityIds: mode === 'allow' ? ['light.living_room'] : ['lock.front_door'] })
  expect(getDeviceSettingValue('home-assistant.exposure-mode')).toBe(mode)
  expect(homeAssistant.enabled).toBe(true)
})

it('persists restored consciousness policies', async () => {
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => Response.json({ voices: [], models: [] })))
  const { pinia, runtime, maintenance } = mountMaintenance(`maintenance:${crypto.randomUUID()}`, 'leader-only')
  await vi.waitFor(() => expect(runtime.isLeader()).toBe(true))
  const settings = useConsciousnessSettingsStore(pinia)
  await settings.setReasoning(true)
  await settings.setTemperatureEnabled(true)
  await settings.setTopPEnabled(true)
  const exporter = maintenance.createModuleSettingsExportAdapter()
  const file = new File([await exporter.encode(await exporter.read())], 'modules.json')
  await settings.resetState()
  const importer = maintenance.createModuleSettingsImportAdapter()

  await importer.apply(await importer.validate(await importer.decode(file)))

  const reopened = useConsciousnessSettingsStore(createPinia())
  expect(reopened.reasoning).toBe(true)
  expect(reopened.temperatureEnabled).toBe(true)
  expect(reopened.topPEnabled).toBe(true)
})

it('restores previous module settings when applying an import fails', async () => {
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => Response.json({ voices: [], models: [] })))
  const { pinia, runtime, maintenance } = mountMaintenance(`maintenance:${crypto.randomUUID()}`, 'leader-only')
  await vi.waitFor(() => expect(runtime.isLeader()).toBe(true))
  const settings = useConsciousnessSettingsStore(pinia)
  await settings.setReasoning(true)
  await settings.setTemperatureEnabled(true)
  await settings.setTopPEnabled(true)

  const exporter = maintenance.createModuleSettingsExportAdapter()
  const target = await exporter.read()
  target.consciousnessSettings.reasoning = false
  target.consciousnessSettings.temperatureEnabled = false
  target.consciousnessSettings.topPEnabled = false
  const file = new File([await exporter.encode(target)], 'modules.json')
  const importer = maintenance.createModuleSettingsImportAdapter()
  vi.spyOn(settings, 'setTopPEnabled').mockRejectedValueOnce(new Error('Module setting apply failed'))

  await expect(importData(importer, file)).rejects.toThrow('Module setting apply failed')

  expect(settings.reasoning).toBe(true)
  expect(settings.temperatureEnabled).toBe(true)
  expect(settings.topPEnabled).toBe(true)
})

it('uses the same fixed contract for export and import validation', async () => {
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => Response.json({ voices: [], models: [] })))
  const { pinia, runtime, maintenance } = mountMaintenance(`maintenance:${crypto.randomUUID()}`, 'leader-only')
  await vi.waitFor(() => expect(runtime.isLeader()).toBe(true))
  const exporter = maintenance.createModuleSettingsExportAdapter()
  const importer = maintenance.createModuleSettingsImportAdapter()
  const data = await exporter.read()
  delete data.homeAssistant.exposureMode

  await expect(exporter.encode(data)).rejects.toThrow()
  await expect(importer.validate({ format: 'airi-module-settings', version: 1, data })).rejects.toThrow()

  useSpeechStore(pinia).pitch = Number.NaN

  await expect(exporter.encode(await exporter.read())).rejects.toThrow()
})
