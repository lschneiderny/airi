import type { Pinia } from 'pinia'

import type { RowSelection } from './databases'

import { modelScopedStorageKey } from '@proj-airi/stage-shared/composables'
import { DEVICE_STORES, flushAllClientStorage, PROFILE_STORES, settingsRuntime } from '@proj-airi/stage-shared/storage'
import { useSettingsScreenAmbientLight } from '@proj-airi/stage-shared/stores/screen-ambient-light'
import { useLive2DNaturalSettings, useSettingsLive2d } from '@proj-airi/stage-ui-live2d/composables/live2d'
import { useLive2dParams } from '@proj-airi/stage-ui-live2d/stores/model-parameters'
import { useMMDPerformanceSettings } from '@proj-airi/stage-ui-mmd/stores'
import { useMMD } from '@proj-airi/stage-ui-mmd/stores/mmd'
import { useMMDNaturalSettings } from '@proj-airi/stage-ui-mmd/stores/natural-settings'
import { useSpine } from '@proj-airi/stage-ui-spine/stores/spine'
import { useTachie } from '@proj-airi/stage-ui-tachie/stores/tachie'
import { useModelStore } from '@proj-airi/stage-ui-three/stores/model-store'
import { useVRMMotionSettings } from '@proj-airi/stage-ui-three/stores/vrm-motion'
import { useTheme } from '@proj-airi/ui'

import { useCharacterBehaviorSettings } from '../features/character-behavior/settings'
import { useConversationSettings } from '../features/conversation/settings'
import { useHostNoticeSettings } from '../features/host-capabilities/notice-settings'
import { useLive2DMotionMagicSettings } from '../features/motions/live2d'
import { useExpressionPerformanceSettings } from '../features/performance/settings'
import { useSituationSettings } from '../features/situation/settings'
import { clearSherpawModelAssets } from '../libs/providers/providers/sherpaw/model-assets'
import { useCharacterStateStore } from '../stores/character-state'
import { useChatStore } from '../stores/chat'
import { useChatMigrationStore } from '../stores/chat-migration'
import { useCardRuntimeStore } from '../stores/chat/card-runtime'
import { useChatSessionStore } from '../stores/chat/session-store'
import { useDisplayModelsStore } from '../stores/display-models'
import { useFeatureFlagsStore } from '../stores/feature-flags'
import { useMcpStore } from '../stores/mcp'
import { useMemoryStore } from '../stores/memory'
import { useModsServerChannelStore } from '../stores/mods/api/channel-server'
import { useAiriCardStore } from '../stores/modules/airi-card'
import { useArtistryStore } from '../stores/modules/artistry'
import { useConsciousnessStore } from '../stores/modules/consciousness'
import { useConsciousnessSettingsStore } from '../stores/modules/consciousness-settings'
import { useDiscordStore } from '../stores/modules/discord'
import { useFactorioStore } from '../stores/modules/gaming-factorio'
import { useMinecraftStore } from '../stores/modules/gaming-minecraft'
import { useHearingStore } from '../stores/modules/hearing'
import { useHomeAssistantStore } from '../stores/modules/home-assistant'
import { useSpeechStore } from '../stores/modules/speech'
import { useVisionProcessingStore, useVisionStore } from '../stores/modules/vision'
import { useWebSearchStore } from '../stores/modules/web-search'
import { useOnboardingStore } from '../stores/onboarding'
import { useProviderStore } from '../stores/providers/provider'
import { useRecipesStore } from '../stores/recipes'
import {
  useSettingsAnalytics,
  useSettingsAudioDevice,
  useSettingsBeatSync,
  useSettingsControlsIsland,
  useSettingsDeveloper,
  useSettingsGeneral,
  useSettingsSpine,
  useSettingsStageModel,
  useSettingsTheme,
} from '../stores/settings'
import { useSituationStore } from '../stores/situation'
import { useSpeechOutputControlStore } from '../stores/speech-output-control'
import { useStageItemLibraryStore } from '../stores/stage-item-library'
import { useToolCardsStore } from '../stores/tool-cards'
import { useTrashStore } from '../stores/trash'
import { useVoiceprintStore } from '../stores/voiceprint'
import { clearAndDeleteDatabase, listDatabases, sweepObjectStores } from './databases'
import { runEvery } from './run-every'
import { sweepBetweenFlushes } from './window-flush'

/** The tiers of `docs/ai/context/state-persistence.md`, the closed plain-ref tier, and caches the app can rebuild. */
export type PersistenceTier = 1 | 2 | 3 | 4 | 'plain' | 'cache'

/**
 * A client database: `profile` is `profile-<id>` of any local profile, `device` holds what belongs to this device, and
 * `blobs` holds the binary files.
 */
export type ClientDatabase = 'profile' | 'device' | 'blobs'

interface LocationFlags {
  /**
   * Only an older release or a `// NOTICE:` move wrote it. The sweep removes it; a write to it fails the focused test.
   * State that moved keeps its old location with this flag, next to its new one, so a reset reaches both.
   */
  legacy?: true
  /**
   * The sweep leaves it. Only the voiceprint deletion time, which the owner reset writes and an enrollment started
   * before the deletion must still see, and the sticker copy's marker, which keeps the copy from reading the old sticker
   * database again while its deletion waits for a connection to close.
   */
  kept?: true
}

export type StorageLocation
  = | (LocationFlags & { area: 'localStorage', key: string })
    | (LocationFlags & { area: 'localStorage', prefix: string })
  /**
   * A per-model display setting, declared with its unscoped key such as `settings/live2d/scale`. It matches that key
   * and `modelScopedStorageKey(id, key)` of every model id, so the sweep reaches models that are not active.
   */
    | (LocationFlags & { area: 'localStorage', perModel: string })
    | { area: 'sessionStorage', key: string }
  /** Records of one IndexedDB object store, all of them or those whose key starts with `prefix`. */
    | (LocationFlags & { area: 'indexedDB', database: string, store: string, prefix?: string })
  /**
   * Rows of one store of a client database, by primary key: one key, the keys under a prefix, or the whole store. A
   * per-model setting is declared by its name in the renderer, such as `live2d.scale`. It matches the row of every
   * display model and the default that applies before a model is active.
   */
    | (LocationFlags & { area: 'client', database: ClientDatabase, store: string, key: string })
    | (LocationFlags & { area: 'client', database: ClientDatabase, store: string, prefix: string })
    | (LocationFlags & { area: 'client', database: 'profile', store: 'settings', perModel: string })
    | (LocationFlags & { area: 'client', database: ClientDatabase, store: string })
  /** A whole database that only an older release wrote. */
    | { area: 'indexedDB', database: string, legacy: true }
    | { area: 'opfs', directory: string }
  /** The OPFS root directories that the Live2D and MMD model caches name by display model id. */
    | { area: 'opfs', displayModelCaches: true }
    | { area: 'cacheStorage', cache: string }

export interface ResetContext {
  /** The Pinia instance of the window that runs the reset. Owner stores are taken from it, never from the active Pinia. */
  pinia: Pinia
}

export interface StateRegistration {
  /** Stable kebab-case id. Test failures and the partial resets name it. */
  readonly id: string
  /** The store, repository, composable, or component that owns the state. */
  readonly owner: string
  /** Repository paths of every file that writes a location. The static scan fails on a write from any other file. */
  readonly writers: readonly string[]
  readonly tier: PersistenceTier
  /** Adopted upstream revision for a plain-state exception. Its writers and exact keys define the exception. */
  readonly upstream?: string
  /** The heading of a named exception in `state-persistence.md`, when the state is one. */
  readonly exception?: string
  readonly locations: readonly StorageLocation[]
  /**
   * Resets the owner before the sweep: leader-routed actions, in-memory refs in this window, and side effects such as
   * cancelling a pending send. Without it the sweep alone resets the state.
   */
  readonly reset?: (context: ResetContext) => Promise<void> | void
  /**
   * Sweeps the locations before the owner reset instead of after it, for an owner whose reset saves a record that it
   * keeps using: the chat sessions, whose reset creates and saves a new empty session.
   */
  readonly sweepFirst?: true
}

/** Keeps the ids as literal types, so the partial resets name registrations that exist. */
export function defineStateRegistry<const T extends readonly StateRegistration[]>(registrations: T): T {
  return registrations
}

/**
 * Every piece of persisted renderer state, in reset order.
 *
 * - The voiceprints go first, so a failed step below cannot keep a voiceprint.
 * - The expression documents go before the display models: removing the models switches the stage to the default
 *   model, which must load without a stored catalog.
 * - The character cards go before the chat sessions, because the chat reset saves a new empty session for the active
 *   character, and a deleted character must keep no chat.
 * - The chat sessions and the card wakes go before the recipes, because a card that still runs saves into the storage
 *   of its recipe.
 * - The chat sessions go before the situation's inner state, because deleting the sessions forgets their threads.
 * - A store whose creation connects or loads (the sticker library, the background stores) has no owner reset; the
 *   sweep alone resets it. An owner that keeps its state in memory has one, because its refs must hold the defaults in
 *   this window. A setting without an owner reset follows the sweep, which tells every window which rows are gone.
 * - The stage item library loads on creation and still has an owner reset: it empties the library under its Web Lock
 *   and broadcasts the removed ids, so the stage window drops the items it shows.
 *
 * Not registered, and named in `docs/ai/context/state-persistence.md`: the main-process files that
 * `storedDataDeleteActivity` deletes (session logs, IO traces, the computer-use store), the perf records with their own
 * retention, and the storage that the analytics SDKs keep when a build loads them.
 */
export const stateRegistry = defineStateRegistry([
  {
    id: 'voiceprints',
    owner: 'useVoiceprintStore',
    writers: ['packages/stage-ui/src/stores/voiceprint.ts'],
    tier: 'plain',
    upstream: '7b174d15e',
    exception: 'Voiceprints',
    locations: [
      { area: 'client', database: 'device', store: 'device_settings', key: 'voiceprint.records' },
      { area: 'client', database: 'device', store: 'device_settings', key: 'voiceprint.deleted-at', kept: true },
      { area: 'client', database: 'device', store: 'device_settings', key: 'voiceprint.legacy-single', legacy: true },
      { area: 'localStorage', key: 'settings/voice/voiceprints', legacy: true },
      { area: 'localStorage', key: 'settings/voice/voiceprint-deleted-at', legacy: true },
      { area: 'localStorage', key: 'settings/voice/voiceprint', legacy: true },
    ],
    reset: ({ pinia }) => useVoiceprintStore(pinia).removeAll(),
  },
  {
    id: 'expression-documents',
    owner: 'ExpressionDocumentStore',
    writers: ['packages/stage-shared/src/expression-documents/storage.ts'],
    tier: 3,
    exception: 'Expression documents',
    locations: [
      { area: 'localStorage', prefix: 'expression-catalog:' },
      { area: 'localStorage', prefix: 'expression-rest:' },
    ],
  },
  {
    id: 'stage-item-library',
    owner: 'useStageItemLibraryStore',
    writers: ['packages/stage-ui/src/database/repos/stage-items.repo.ts'],
    tier: 4,
    exception: 'Stage item library',
    locations: [
      { area: 'indexedDB', database: 'airi-stage-item-library', store: 'records', prefix: 'entries:' },
      { area: 'indexedDB', database: 'airi-stage-item-library', store: 'records', prefix: 'files:' },
    ],
    // Empties the library under its Web Lock and tells every window, so no window keeps showing a deleted asset.
    reset: ({ pinia }) => useStageItemLibraryStore(pinia).resetState(),
  },
  {
    id: 'display-models',
    owner: 'useDisplayModelsStore',
    writers: ['packages/stage-ui/src/database/repos/display-models.repo.ts'],
    tier: 4,
    locations: [
      { area: 'client', database: 'blobs', store: 'files', prefix: 'device:display-model-' },
      { area: 'indexedDB', database: 'localforage', store: 'keyvaluepairs', prefix: 'display-model-', legacy: true },
      { area: 'client', database: 'blobs', store: 'files', prefix: 'device:transfer-task-' },
      { area: 'indexedDB', database: 'localforage', store: 'keyvaluepairs', prefix: 'transfer-task-', legacy: true },
    ],
    reset: async ({ pinia }) => {
      await useDisplayModelsStore(pinia).resetDisplayModels()
      // Clears the selection that only lives in memory, then loads the default model.
      await useSettingsStageModel(pinia).resetState()
    },
  },
  {
    id: 'provider-settings',
    owner: 'useProviderConfigStore',
    writers: [
      'packages/stage-ui/src/stores/providers/config.ts',
      'apps/stage-tamagotchi/src/renderer/bridges/opencode-go-migration.ts',
    ],
    tier: 'plain',
    upstream: '7b174d15e',
    locations: [
      { area: 'client', database: 'profile', store: 'settings', key: 'providers.configured' },
      { area: 'client', database: 'profile', store: 'settings', key: 'providers.added' },
      { area: 'client', database: 'profile', store: 'settings', key: 'providers.legacy-credentials' },
      // Not legacy: the desktop key transfer saves these two old copies again without the OpenCode Go key.
      { area: 'localStorage', key: 'settings/providers/configured' },
      { area: 'localStorage', key: 'settings/providers/added', legacy: true },
      { area: 'localStorage', key: 'settings/credentials/providers' },
    ],
    reset: async ({ pinia }) => {
      await useProviderStore(pinia).resetProviderSettings()
      await useAiriCardStore(pinia).clearUnavailableProviderSelections()
      await useHearingStore(pinia).clearUnavailableProviderSelection()
    },
  },
  {
    id: 'hearing',
    owner: 'useHearingStore',
    writers: ['packages/stage-ui/src/stores/modules/hearing.ts'],
    tier: 'plain',
    upstream: '7b174d15e',
    // Exact keys: the app owns the two push-to-talk keys under the same path.
    locations: [
      { area: 'client', database: 'profile', store: 'settings', key: 'hearing.enabled' },
      { area: 'client', database: 'profile', store: 'settings', key: 'hearing.active-provider' },
      { area: 'client', database: 'profile', store: 'settings', key: 'hearing.active-model' },
      { area: 'client', database: 'profile', store: 'settings', key: 'hearing.active-custom-model' },
      { area: 'client', database: 'profile', store: 'settings', key: 'hearing.input-mode' },
      { area: 'client', database: 'profile', store: 'settings', key: 'hearing.auto-send-enabled' },
      { area: 'client', database: 'profile', store: 'settings', key: 'hearing.auto-send-delay' },
      { area: 'client', database: 'profile', store: 'settings', key: 'hearing.confidence-threshold' },
      { area: 'client', database: 'profile', store: 'settings', key: 'hearing.rephrase-enabled' },
      { area: 'client', database: 'profile', store: 'settings', key: 'hearing.end-judge-enabled' },
      { area: 'client', database: 'profile', store: 'settings', key: 'hearing.speaker-recognition-enabled' },
      { area: 'client', database: 'profile', store: 'settings', key: 'hearing.rephrase-provider' },
      { area: 'client', database: 'profile', store: 'settings', key: 'hearing.rephrase-model' },
      { area: 'localStorage', key: 'settings/hearing/enabled', legacy: true },
      { area: 'localStorage', key: 'settings/hearing/active-provider', legacy: true },
      { area: 'localStorage', key: 'settings/hearing/active-model', legacy: true },
      { area: 'localStorage', key: 'settings/hearing/active-custom-model', legacy: true },
      { area: 'localStorage', key: 'settings/hearing/input-mode', legacy: true },
      { area: 'localStorage', key: 'settings/hearing/auto-send-enabled', legacy: true },
      { area: 'localStorage', key: 'settings/hearing/auto-send-delay', legacy: true },
      { area: 'localStorage', key: 'settings/hearing/confidence-threshold', legacy: true },
      { area: 'localStorage', key: 'settings/hearing/rephrase-enabled', legacy: true },
      { area: 'localStorage', key: 'settings/hearing/end-judge-enabled', legacy: true },
      { area: 'localStorage', key: 'settings/hearing/speaker-recognition-enabled', legacy: true },
      { area: 'localStorage', key: 'settings/hearing/rephrase-provider', legacy: true },
      { area: 'localStorage', key: 'settings/hearing/rephrase-model', legacy: true },
    ],
    reset: ({ pinia }) => useHearingStore(pinia).resetState(),
  },
  {
    id: 'home-assistant',
    owner: 'useHomeAssistantStore',
    writers: ['packages/stage-ui/src/stores/modules/home-assistant.ts'],
    tier: 'plain',
    upstream: '7b174d15e',
    locations: [
      { area: 'client', database: 'device', store: 'device_settings', key: 'home-assistant.enabled' },
      { area: 'client', database: 'device', store: 'device_settings', key: 'home-assistant.has-credentials' },
      { area: 'client', database: 'device', store: 'device_settings', key: 'home-assistant.exposure-mode' },
      { area: 'client', database: 'device', store: 'device_settings', key: 'home-assistant.allowed-entities' },
      { area: 'client', database: 'device', store: 'device_settings', key: 'home-assistant.denied-entities' },
      { area: 'localStorage', key: 'settings/home-assistant/enabled', legacy: true },
      { area: 'localStorage', key: 'settings/home-assistant/has-credentials', legacy: true },
      { area: 'localStorage', key: 'settings/home-assistant/exposure-mode', legacy: true },
      { area: 'localStorage', key: 'settings/home-assistant/allowed-entities', legacy: true },
      { area: 'localStorage', key: 'settings/home-assistant/denied-entities', legacy: true },
    ],
    reset: ({ pinia }) => useHomeAssistantStore(pinia).resetState(),
  },
  {
    id: 'speech',
    owner: 'useSpeechStore',
    writers: ['packages/stage-ui/src/stores/modules/speech.ts'],
    tier: 'plain',
    upstream: '7b174d15e',
    // Exact keys: `useSpeechOutputControlStore` owns `settings/speech/output-*`.
    locations: [
      { area: 'client', database: 'profile', store: 'settings', key: 'speech.active-provider' },
      { area: 'client', database: 'profile', store: 'settings', key: 'speech.active-model' },
      { area: 'client', database: 'profile', store: 'settings', key: 'speech.voice' },
      { area: 'client', database: 'profile', store: 'settings', key: 'speech.enabled' },
      { area: 'client', database: 'profile', store: 'settings', key: 'speech.ssml-enabled' },
      { area: 'client', database: 'profile', store: 'settings', key: 'speech.pitch' },
      { area: 'client', database: 'profile', store: 'settings', key: 'speech.rate' },
      { area: 'localStorage', key: 'settings/speech/active-provider', legacy: true },
      { area: 'localStorage', key: 'settings/speech/active-model', legacy: true },
      { area: 'localStorage', key: 'settings/speech/voice', legacy: true },
      { area: 'localStorage', key: 'settings/speech/enabled', legacy: true },
      { area: 'localStorage', key: 'settings/speech/ssml-enabled', legacy: true },
      { area: 'localStorage', key: 'settings/speech/pitch', legacy: true },
      { area: 'localStorage', key: 'settings/speech/rate', legacy: true },
    ],
    reset: ({ pinia }) => useSpeechStore(pinia).resetState(),
  },
  {
    id: 'character-state',
    owner: 'useCharacterStateStore',
    writers: ['packages/stage-ui/src/database/repos/character-state.repo.ts'],
    tier: 4,
    locations: [{ area: 'indexedDB', database: 'airi-character-state', store: 'cards' }],
    // Her mood, temperament, relationship with the owner, and pacing memory, for every card.
    reset: ({ pinia }) => useCharacterStateStore(pinia).resetState(),
  },
  {
    id: 'consciousness',
    owner: 'useConsciousnessStore',
    writers: ['packages/stage-ui/src/stores/modules/consciousness.ts'],
    tier: 'plain',
    upstream: '7b174d15e',
    locations: [
      { area: 'client', database: 'profile', store: 'settings', key: 'consciousness.active-provider' },
      { area: 'client', database: 'profile', store: 'settings', key: 'consciousness.active-model' },
      { area: 'client', database: 'profile', store: 'settings', key: 'consciousness.active-custom-model' },
      { area: 'client', database: 'profile', store: 'settings', key: 'consciousness.active-temperature' },
      { area: 'client', database: 'profile', store: 'settings', key: 'consciousness.active-top-p' },
      { area: 'localStorage', key: 'settings/consciousness/active-provider', legacy: true },
      { area: 'localStorage', key: 'settings/consciousness/active-model', legacy: true },
      { area: 'localStorage', key: 'settings/consciousness/active-custom-model', legacy: true },
      { area: 'localStorage', key: 'settings/consciousness/active-temperature', legacy: true },
      { area: 'localStorage', key: 'settings/consciousness/active-top-p', legacy: true },
    ],
    reset: ({ pinia }) => useConsciousnessStore(pinia).resetState(),
  },
  {
    id: 'consciousness-settings',
    owner: 'useConsciousnessSettingsStore',
    writers: ['packages/stage-ui/src/stores/modules/consciousness-settings.ts'],
    tier: 'plain',
    upstream: '7b174d15e',
    locations: [
      { area: 'client', database: 'profile', store: 'settings', key: 'consciousness.reasoning' },
      { area: 'client', database: 'profile', store: 'settings', key: 'consciousness.reasoning-levels' },
      { area: 'client', database: 'profile', store: 'settings', key: 'consciousness.temperature-enabled' },
      { area: 'client', database: 'profile', store: 'settings', key: 'consciousness.top-p-enabled' },
      { area: 'localStorage', key: 'settings/consciousness/reasoning', legacy: true },
      { area: 'localStorage', key: 'settings/consciousness/temperature-enabled', legacy: true },
      { area: 'localStorage', key: 'settings/consciousness/top-p-enabled', legacy: true },
    ],
    reset: ({ pinia }) => useConsciousnessSettingsStore(pinia).resetState(),
  },
  {
    id: 'web-search',
    owner: 'useWebSearchStore',
    writers: ['packages/stage-ui/src/stores/modules/web-search.ts'],
    tier: 'plain',
    upstream: '7b174d15e',
    locations: [
      { area: 'client', database: 'profile', store: 'settings', key: 'web-search.enabled' },
      { area: 'client', database: 'profile', store: 'settings', key: 'web-search.api-key' },
      { area: 'client', database: 'profile', store: 'settings', key: 'web-search.provider' },
      { area: 'client', database: 'profile', store: 'settings', key: 'web-search.deepseek-api-key' },
      { area: 'localStorage', key: 'settings/web-search/enabled', legacy: true },
      { area: 'localStorage', key: 'settings/web-search/api-key', legacy: true },
      { area: 'localStorage', key: 'settings/web-search/provider', legacy: true },
      { area: 'localStorage', key: 'settings/web-search/deepseek-api-key', legacy: true },
    ],
    reset: ({ pinia }) => useWebSearchStore(pinia).resetState(),
  },
  {
    id: 'discord',
    owner: 'useDiscordStore',
    writers: ['packages/stage-ui/src/stores/modules/discord.ts'],
    tier: 'plain',
    upstream: '7b174d15e',
    locations: [
      { area: 'client', database: 'profile', store: 'settings', key: 'discord.enabled' },
      { area: 'client', database: 'profile', store: 'settings', key: 'discord.token' },
      { area: 'localStorage', key: 'settings/discord/enabled', legacy: true },
      { area: 'localStorage', key: 'settings/discord/token', legacy: true },
    ],
    reset: ({ pinia }) => useDiscordStore(pinia).resetState(),
  },
  {
    id: 'factorio',
    owner: 'useFactorioStore',
    writers: ['packages/stage-ui/src/stores/modules/gaming-module-factory.ts'],
    tier: 'plain',
    upstream: '7b174d15e',
    locations: [
      { area: 'client', database: 'device', store: 'device_settings', key: 'factorio.enabled' },
      { area: 'client', database: 'device', store: 'device_settings', key: 'factorio.server-address' },
      { area: 'client', database: 'device', store: 'device_settings', key: 'factorio.server-port' },
      { area: 'client', database: 'device', store: 'device_settings', key: 'factorio.username' },
      { area: 'localStorage', key: 'settings/factorio/enabled', legacy: true },
      { area: 'localStorage', key: 'settings/factorio/server-address', legacy: true },
      { area: 'localStorage', key: 'settings/factorio/server-port', legacy: true },
      { area: 'localStorage', key: 'settings/factorio/username', legacy: true },
    ],
    reset: ({ pinia }) => useFactorioStore(pinia).resetState(),
  },
  {
    id: 'minecraft',
    owner: 'useMinecraftStore',
    writers: ['packages/stage-ui/src/stores/modules/gaming-minecraft.ts'],
    tier: 'plain',
    exception: 'Legacy sweep only',
    // The store keeps its runtime context in memory only. Releases that built it with `createGamingModuleStore` wrote
    // these keys.
    locations: [
      { area: 'client', database: 'device', store: 'device_settings', prefix: 'minecraft.', legacy: true },
      { area: 'localStorage', prefix: 'settings/minecraft/', legacy: true },
    ],
    reset: ({ pinia }) => useMinecraftStore(pinia).resetState(),
  },
  {
    id: 'memory',
    owner: 'useMemoryStore',
    writers: ['packages/stage-ui/src/database/repos/memory.repo.ts', 'packages/stage-ui/src/stores/memory.ts'],
    tier: 4,
    exception: 'Long-term memory',
    locations: [
      { area: 'client', database: 'profile', store: 'memories' },
      { area: 'indexedDB', database: 'airi-memory', legacy: true },
      { area: 'localStorage', key: 'memory/entries', legacy: true },
    ],
    reset: ({ pinia }) => useMemoryStore(pinia).resetState(),
  },

  {
    id: 'memory-settings',
    owner: 'useMemoryStore',
    writers: ['packages/stage-ui/src/stores/memory.ts'],
    tier: 'plain',
    upstream: '7b174d15e',
    // The preceding memory reset also resets this live toggle; do not run it twice.
    locations: [
      { area: 'client', database: 'profile', store: 'settings', key: 'memory.enabled' },
      { area: 'localStorage', key: 'memory/enabled', legacy: true },
    ],
  },
  {
    id: 'airi-cards',
    owner: 'useAiriCardStore',
    writers: ['packages/stage-ui/src/stores/modules/airi-card.ts'],
    tier: 'plain',
    upstream: '7b174d15e',
    locations: [
      { area: 'client', database: 'profile', store: 'characters' },
      { area: 'localStorage', key: 'airi-cards', legacy: true },
      { area: 'client', database: 'profile', store: 'settings', key: 'card.active-id' },
      // The starter card as the store created it, and whether this device ever created one. Upstream `d7349d28a` adds both.
      { area: 'client', database: 'profile', store: 'settings', key: 'card.starter-seed' },
      { area: 'client', database: 'profile', store: 'settings', key: 'card.starter-created' },
      // Not legacy: the store reads the migrated defaults once, and its deletion of them leaves a row.
      { area: 'client', database: 'profile', store: 'settings', key: 'card.legacy-module-defaults' },
      { area: 'client', database: 'profile', store: 'settings', key: 'stage.legacy-model', legacy: true },
      { area: 'localStorage', key: 'airi-card-active-id', legacy: true },
      { area: 'localStorage', key: 'airi-card-starter-seed', legacy: true },
      { area: 'localStorage', key: 'airi-card-starter-created', legacy: true },
      { area: 'localStorage', key: 'airi-card-module-defaults', legacy: true },
      { area: 'localStorage', key: 'settings/stage/model', legacy: true },
    ],
    reset: ({ pinia }) => useAiriCardStore(pinia).resetState(),
  },
  {
    id: 'chat-sessions',
    owner: 'useChatSessionStore',
    writers: ['packages/stage-ui/src/database/repos/chat-sessions.repo.ts'],
    tier: 4,
    // The `local` mount writes `sync_meta` under its `local:` prefix. An older release used idb-keyval's default database.
    locations: [
      { area: 'client', database: 'profile', store: 'sync_meta', prefix: 'local:chat:' },
      { area: 'indexedDB', database: 'keyval-store', store: 'keyval', prefix: 'airi-local:chat:', legacy: true },
    ],
    sweepFirst: true,
    reset: async ({ pinia }) => {
      await useChatStore(pinia).cancelPendingSends()
      // A card that still runs writes into its chat, so the cards stop before their chats go.
      await useCardRuntimeStore(pinia).resetState()
      await useChatSessionStore(pinia).resetAllSessions()
      // The threads extracted from the sessions are derived from their messages, so they go with them.
      useSituationStore(pinia).forget({ scope: 'threads' })
    },
  },
  {
    id: 'task-contexts',
    owner: 'createTaskContexts',
    writers: ['packages/stage-ui/src/stores/chat/task-contexts.ts'],
    tier: 4,
    upstream: 'f342d3130',
    exception: 'Task working sets',
    // The working sets of a chat: the names of its tasks and the ids of their messages. The chat reset removes them with
    // each chat, and the sweep takes those of a chat that is gone.
    locations: [
      { area: 'localStorage', prefix: 'airi.experimental.task-context.v1:' },
    ],
  },
  {
    id: 'card-wakes',
    owner: 'useCardRuntimeStore',
    writers: ['packages/stage-ui/src/database/repos/card-ledger.repo.ts'],
    upstream: 'f342d3130',
    tier: 4,
    exception: 'Card wakes',
    // The ledger of the cards: their timers, questions, work, and the parts they belong to, with their text. It took the
    // place of the index of the wakes under the same key.
    locations: [
      { area: 'client', database: 'profile', store: 'sync_meta', prefix: 'local:card-wakes:' },
      { area: 'indexedDB', database: 'keyval-store', store: 'keyval', prefix: 'airi-local:card-wakes:', legacy: true },
    ],
    // The chat reset already stopped the cards and emptied the ledger. A view that still showed one can have started it
    // again, and what it kept goes here.
    reset: ({ pinia }) => useCardRuntimeStore(pinia).resetState(),
  },
  {
    id: 'recipes',
    owner: 'useRecipesStore',
    writers: [
      'packages/stage-ui/src/database/repos/recipes.repo.ts',
      'packages/stage-ui/src/database/repos/recipe-storage.repo.ts',
      // An event of a card keeps its value in the transaction of its timers.
      'packages/stage-ui/src/database/repos/card-ledger.repo.ts',
      'packages/stage-ui/src/stores/recipes.ts',
    ],
    tier: 4,
    exception: 'Recipes',
    locations: [
      { area: 'client', database: 'profile', store: 'recipes' },
      { area: 'indexedDB', database: 'airi-recipes', legacy: true },
      // What the cards of the recipes keep. The recipe reset also clears it.
      { area: 'client', database: 'profile', store: 'recipe_state' },
      { area: 'indexedDB', database: 'airi-recipe-storage', legacy: true },
      { area: 'localStorage', key: 'recipes/custom', legacy: true },
      { area: 'localStorage', key: 'recipes/proposals-enabled', legacy: true },
    ],
    reset: ({ pinia }) => useRecipesStore(pinia).resetState(),
  },
  {
    id: 'chat-assets',
    owner: 'chatAssetsRepo',
    writers: ['packages/stage-ui/src/database/repos/chat-assets.repo.ts'],
    tier: 4,
    exception: 'Chat assets',
    locations: [
      { area: 'client', database: 'blobs', store: 'files', prefix: 'chat-assets:' },
      { area: 'indexedDB', database: 'airi-chat-assets', legacy: true },
    ],
  },
  {
    id: 'settings-general',
    owner: 'useSettingsGeneral',
    writers: ['packages/stage-ui/src/stores/settings/general.ts'],
    tier: 'plain',
    upstream: '7b174d15e',
    locations: [
      { area: 'client', database: 'profile', store: 'settings', key: 'app.language' },
      { area: 'client', database: 'device', store: 'device_settings', key: 'render.streamer-mode' },
      { area: 'client', database: 'device', store: 'device_settings', key: 'render.disable-transitions' },
      { area: 'client', database: 'device', store: 'device_settings', key: 'render.use-page-specific-transitions' },
      { area: 'client', database: 'device', store: 'device_settings', key: 'websocket.secure-enabled' },
      { area: 'localStorage', key: 'settings/language' },
      { area: 'localStorage', key: 'settings/streamer-mode', legacy: true },
      { area: 'localStorage', key: 'settings/disable-transitions', legacy: true },
      { area: 'localStorage', key: 'settings/use-page-specific-transitions', legacy: true },
      { area: 'localStorage', key: 'settings/websocket/secure-enabled', legacy: true },
    ],
    reset: ({ pinia }) => useSettingsGeneral(pinia).resetState(),
  },
  {
    id: 'settings-analytics',
    owner: 'useSettingsAnalytics',
    writers: ['packages/stage-ui/src/stores/settings/analytics.ts'],
    tier: 1,
    locations: [
      { area: 'localStorage', key: 'settings/analytics' },
      { area: 'localStorage', key: 'settings/analytics/opted-in', legacy: true },
      { area: 'client', database: 'device', store: 'device_settings', key: 'telemetry.analytics-enabled', legacy: true },
      { area: 'localStorage', key: 'settings/analytics/enabled', legacy: true },
    ],
    reset: ({ pinia }) => useSettingsAnalytics(pinia).reset(),
  },
  {
    id: 'analytics-companion-session',
    owner: 'startCompanionSessionTracker',
    writers: ['packages/stage-ui/src/libs/product-signals/companion-session.ts'],
    tier: 'plain',
    upstream: '15ccd04a7',
    // Written only after the user turns analytics on, in a build that has it. The reset of that setting stops the writer.
    locations: [{ area: 'localStorage', key: 'airi:analytics:companion-session' }],
  },
  {
    id: 'settings-spine',
    owner: 'useSettingsSpine',
    writers: ['packages/stage-ui/src/stores/settings/spine.ts'],
    tier: 'plain',
    upstream: '7b174d15e',
    locations: [
      { area: 'client', database: 'profile', store: 'settings', perModel: 'spine.premultiplied-alpha' },
      { area: 'client', database: 'profile', store: 'settings', perModel: 'spine.default-mix' },
      { area: 'client', database: 'profile', store: 'settings', perModel: 'spine.idle-enabled' },
      { area: 'client', database: 'device', store: 'device_settings', key: 'spine.max-fps' },
      { area: 'client', database: 'device', store: 'device_settings', key: 'spine.render-scale' },
      { area: 'localStorage', perModel: 'settings/spine/premultiplied-alpha', legacy: true },
      { area: 'localStorage', perModel: 'settings/spine/default-mix', legacy: true },
      { area: 'localStorage', perModel: 'settings/spine/idle-enabled', legacy: true },
      { area: 'localStorage', key: 'settings/spine/max-fps', legacy: true },
      { area: 'localStorage', key: 'settings/spine/render-scale', legacy: true },
    ],
    reset: ({ pinia }) => useSettingsSpine(pinia).resetState(),
  },
  {
    id: 'tachie',
    owner: 'useTachie',
    writers: ['packages/stage-ui-tachie/src/stores/tachie.ts'],
    tier: 'plain',
    upstream: '7b174d15e',
    locations: [
      { area: 'client', database: 'profile', store: 'settings', perModel: 'tachie.position' },
      { area: 'client', database: 'profile', store: 'settings', perModel: 'tachie.scale' },
      { area: 'client', database: 'profile', store: 'settings', perModel: 'tachie.shadow-enabled' },
      { area: 'client', database: 'device', store: 'device_settings', key: 'tachie.render-scale' },
      { area: 'localStorage', perModel: 'settings/tachie/position', legacy: true },
      { area: 'localStorage', perModel: 'settings/tachie/scale', legacy: true },
      { area: 'localStorage', perModel: 'settings/tachie/shadow-enabled', legacy: true },
      { area: 'localStorage', key: 'settings/tachie/render-scale', legacy: true },
    ],
    reset: ({ pinia }) => useTachie(pinia).resetState(),
  },
  {
    id: 'settings-theme',
    owner: 'useSettingsTheme',
    writers: ['packages/stage-ui/src/stores/settings/theme.ts'],
    tier: 'plain',
    upstream: '7b174d15e',
    locations: [
      { area: 'client', database: 'profile', store: 'settings', key: 'theme.hue' },
      { area: 'client', database: 'profile', store: 'settings', key: 'theme.hue-dynamic' },
      { area: 'localStorage', key: 'settings/theme/colors/hue' },
      { area: 'localStorage', key: 'settings/theme/colors/hue-dynamic', legacy: true },
    ],
    reset: ({ pinia }) => useSettingsTheme(pinia).resetState(),
  },
  {
    id: 'settings-controls-island',
    owner: 'useSettingsControlsIsland',
    writers: ['packages/stage-ui/src/stores/settings/controls-island.ts'],
    tier: 'plain',
    upstream: '7b174d15e',
    locations: [
      { area: 'client', database: 'device', store: 'device_settings', key: 'window.allow-visible-on-all-workspaces' },
      { area: 'client', database: 'device', store: 'device_settings', key: 'window.always-on-top' },
      { area: 'client', database: 'device', store: 'device_settings', key: 'controls-island.icon-size' },
      { area: 'localStorage', key: 'settings/allow-visible-on-all-workspaces', legacy: true },
      { area: 'localStorage', key: 'settings/always-on-top', legacy: true },
      { area: 'localStorage', key: 'settings/controls-island/icon-size', legacy: true },
    ],
    reset: ({ pinia }) => useSettingsControlsIsland(pinia).resetState(),
  },
  {
    id: 'settings-developer',
    owner: 'useSettingsDeveloper',
    writers: ['packages/stage-ui/src/stores/settings/developer.ts'],
    tier: 'plain',
    upstream: '7b174d15e',
    locations: [
      { area: 'client', database: 'device', store: 'device_settings', key: 'developer.inspect-updater-diagnostics' },
      { area: 'client', database: 'device', store: 'device_settings', key: 'developer.show-tool-payloads-as-json' },
      { area: 'localStorage', key: 'settings/developer/inspect-updater-diagnostics', legacy: true },
      { area: 'localStorage', key: 'settings/developer/show-tool-payloads-as-json', legacy: true },
    ],
    reset: ({ pinia }) => useSettingsDeveloper(pinia).resetState(),
  },
  {
    id: 'audio-device',
    owner: 'useSettingsAudioDevice',
    writers: ['packages/stage-ui/src/stores/settings/audio-device.ts'],
    tier: 'plain',
    upstream: '7b174d15e',
    locations: [
      { area: 'client', database: 'device', store: 'device_settings', key: 'audio.input' },
      { area: 'client', database: 'device', store: 'device_settings', key: 'audio.input-enabled' },
      { area: 'client', database: 'device', store: 'device_settings', key: 'audio.input-off' },
      { area: 'localStorage', key: 'settings/audio/input', legacy: true },
      { area: 'localStorage', key: 'settings/audio/input/enabled', legacy: true },
      { area: 'localStorage', key: 'settings/audio/input/off', legacy: true },
    ],
    reset: ({ pinia }) => useSettingsAudioDevice(pinia).resetState(),
  },
  {
    id: 'live2d-params',
    owner: 'useLive2dParams, useL2dViewControl',
    writers: [
      'packages/stage-ui-live2d/src/stores/model-parameters.ts',
      'packages/stage-ui-live2d/src/stores/view-control.ts',
    ],
    tier: 'plain',
    upstream: '7b174d15e',
    locations: [
      { area: 'client', database: 'profile', store: 'settings', perModel: 'live2d.current-motion' },
      { area: 'client', database: 'profile', store: 'settings', perModel: 'live2d.available-motions' },
      { area: 'client', database: 'profile', store: 'settings', perModel: 'live2d.motion-map' },
      { area: 'client', database: 'profile', store: 'settings', perModel: 'live2d.parameters' },
      { area: 'client', database: 'profile', store: 'settings', perModel: 'live2d.position' },
      { area: 'client', database: 'profile', store: 'settings', perModel: 'live2d.scale' },
      { area: 'localStorage', perModel: 'settings/live2d/current-motion', legacy: true },
      { area: 'localStorage', perModel: 'settings/live2d/available-motions', legacy: true },
      { area: 'localStorage', perModel: 'settings/live2d/motion-map', legacy: true },
      { area: 'localStorage', perModel: 'settings/live2d/parameters', legacy: true },
      { area: 'localStorage', perModel: 'settings/live2d/position', legacy: true },
      { area: 'localStorage', perModel: 'settings/live2d/scale', legacy: true },
    ],
    reset: ({ pinia }) => useLive2dParams(pinia).resetState(),
  },
  {
    id: 'live2d-settings',
    owner: 'useSettingsLive2d',
    writers: [
      'packages/stage-ui-live2d/src/composables/live2d/live2d.ts',
      // Moves the old unscoped value of every per-model setting, also those of the other renderers.
      'packages/stage-ui/src/persistence/unscoped-model-settings.ts',
    ],
    tier: 'plain',
    upstream: '7b174d15e',
    locations: [
      { area: 'client', database: 'profile', store: 'settings', perModel: 'live2d.motion-driver' },
      { area: 'client', database: 'profile', store: 'settings', perModel: 'live2d.eye-tracking' },
      { area: 'client', database: 'profile', store: 'settings', perModel: 'live2d.model-eye-offset' },
      { area: 'client', database: 'profile', store: 'settings', perModel: 'live2d.idle-animation-enabled' },
      { area: 'client', database: 'profile', store: 'settings', perModel: 'live2d.idle-eye-animation-enabled' },
      { area: 'client', database: 'profile', store: 'settings', perModel: 'live2d.expression-enabled' },
      { area: 'client', database: 'profile', store: 'settings', perModel: 'live2d.shadow-enabled' },
      { area: 'client', database: 'device', store: 'device_settings', key: 'live2d.auto-blink-enabled' },
      { area: 'client', database: 'device', store: 'device_settings', key: 'live2d.force-auto-blink-enabled' },
      { area: 'client', database: 'device', store: 'device_settings', key: 'live2d.max-fps' },
      { area: 'client', database: 'device', store: 'device_settings', key: 'live2d.render-scale' },
      { area: 'localStorage', perModel: 'settings/live2d/motion-driver', legacy: true },
      { area: 'localStorage', perModel: 'settings/live2d/eye-tracking', legacy: true },
      { area: 'localStorage', perModel: 'settings/live2d/model-eye-offset', legacy: true },
      { area: 'localStorage', perModel: 'settings/live2d/idle-animation-enabled', legacy: true },
      { area: 'localStorage', perModel: 'settings/live2d/idle-eye-animation-enabled', legacy: true },
      { area: 'localStorage', perModel: 'settings/live2d/expression-enabled', legacy: true },
      { area: 'localStorage', perModel: 'settings/live2d/shadow-enabled', legacy: true },
      { area: 'localStorage', key: 'settings/live2d/auto-blink-enabled', legacy: true },
      { area: 'localStorage', key: 'settings/live2d/force-auto-blink-enabled', legacy: true },
      { area: 'localStorage', key: 'settings/live2d/max-fps', legacy: true },
      { area: 'localStorage', key: 'settings/live2d/render-scale', legacy: true },
    ],
    reset: ({ pinia }) => useSettingsLive2d(pinia).resetState(),
  },
  {
    id: 'live2d-motion-magic',
    owner: 'useLive2DMotionMagicSettings',
    writers: ['packages/stage-ui/src/features/motions/live2d/settings.ts'],
    tier: 'plain',
    upstream: '7b174d15e',
    locations: [
      { area: 'client', database: 'profile', store: 'settings', perModel: 'live2d.magic.idle-profile' },
      { area: 'client', database: 'profile', store: 'settings', perModel: 'live2d.magic.speaking-profile' },
      { area: 'client', database: 'profile', store: 'settings', perModel: 'live2d.magic.follow-speech' },
      { area: 'client', database: 'profile', store: 'settings', perModel: 'live2d.magic.skip-mouth-open' },
      { area: 'client', database: 'profile', store: 'settings', perModel: 'live2d.magic.force-view-target' },
      // The one profile of releases before the idle and speaking profiles. No migration reads it.
      { area: 'localStorage', key: 'settings/live2d/magic/profile', legacy: true },
      { area: 'localStorage', perModel: 'settings/live2d/magic/idle-profile', legacy: true },
      { area: 'localStorage', perModel: 'settings/live2d/magic/speaking-profile', legacy: true },
      { area: 'localStorage', perModel: 'settings/live2d/magic/follow-speech', legacy: true },
      { area: 'localStorage', perModel: 'settings/live2d/magic/skip-mouth-open', legacy: true },
      { area: 'localStorage', perModel: 'settings/live2d/magic/force-view-target', legacy: true },
    ],
    reset: ({ pinia }) => useLive2DMotionMagicSettings(pinia).resetState(),
  },
  {
    id: 'screen-ambient-light',
    owner: 'useSettingsScreenAmbientLight',
    writers: ['packages/stage-shared/src/stores/screen-ambient-light.ts'],
    tier: 'plain',
    upstream: '7b174d15e',
    locations: [
      { area: 'client', database: 'device', store: 'device_settings', key: 'ambient-light.enabled' },
      { area: 'client', database: 'device', store: 'device_settings', key: 'ambient-light.source' },
      { area: 'client', database: 'device', store: 'device_settings', key: 'ambient-light.forced-color' },
      { area: 'client', database: 'device', store: 'device_settings', key: 'ambient-light.mode' },
      { area: 'client', database: 'device', store: 'device_settings', key: 'ambient-light.strength' },
      { area: 'client', database: 'device', store: 'device_settings', key: 'ambient-light.squint' },
      { area: 'client', database: 'device', store: 'device_settings', key: 'ambient-light.capture-interval-ms' },
      { area: 'client', database: 'device', store: 'device_settings', key: 'ambient-light.sample-width' },
      { area: 'client', database: 'device', store: 'device_settings', key: 'ambient-light.response-ms' },
      { area: 'client', database: 'device', store: 'device_settings', key: 'ambient-light.neutral-color-weight' },
      { area: 'client', database: 'device', store: 'device_settings', key: 'ambient-light.dark-base' },
      { area: 'client', database: 'device', store: 'device_settings', key: 'ambient-light.base-curve' },
      { area: 'client', database: 'device', store: 'device_settings', key: 'ambient-light.local-share' },
      { area: 'client', database: 'device', store: 'device_settings', key: 'ambient-light.tint' },
      { area: 'client', database: 'device', store: 'device_settings', key: 'ambient-light.color-boost' },
      { area: 'client', database: 'device', store: 'device_settings', key: 'ambient-light.wrap-intensity' },
      { area: 'client', database: 'device', store: 'device_settings', key: 'ambient-light.wrap-saturation' },
      { area: 'client', database: 'device', store: 'device_settings', key: 'ambient-light.wrap-diffuse' },
      { area: 'client', database: 'device', store: 'device_settings', key: 'ambient-light.backlight' },
      { area: 'client', database: 'device', store: 'device_settings', key: 'ambient-light.translucent-wrap' },
      { area: 'localStorage', key: 'settings/screen-ambient-light/enabled', legacy: true },
      { area: 'localStorage', key: 'settings/screen-ambient-light/source', legacy: true },
      { area: 'localStorage', key: 'settings/screen-ambient-light/forced-color', legacy: true },
      { area: 'localStorage', key: 'settings/screen-ambient-light/mode', legacy: true },
      { area: 'localStorage', key: 'settings/screen-ambient-light/strength', legacy: true },
      { area: 'localStorage', key: 'settings/screen-ambient-light/squint', legacy: true },
      { area: 'localStorage', key: 'settings/screen-ambient-light/capture-interval-ms', legacy: true },
      { area: 'localStorage', key: 'settings/screen-ambient-light/sample-width', legacy: true },
      { area: 'localStorage', key: 'settings/screen-ambient-light/response-ms', legacy: true },
      { area: 'localStorage', key: 'settings/screen-ambient-light/neutral-color-weight', legacy: true },
      { area: 'localStorage', key: 'settings/screen-ambient-light/dark-base', legacy: true },
      { area: 'localStorage', key: 'settings/screen-ambient-light/base-curve', legacy: true },
      { area: 'localStorage', key: 'settings/screen-ambient-light/local-share', legacy: true },
      { area: 'localStorage', key: 'settings/screen-ambient-light/tint', legacy: true },
      { area: 'localStorage', key: 'settings/screen-ambient-light/color-boost', legacy: true },
      { area: 'localStorage', key: 'settings/screen-ambient-light/wrap-intensity', legacy: true },
      { area: 'localStorage', key: 'settings/screen-ambient-light/wrap-saturation', legacy: true },
      { area: 'localStorage', key: 'settings/screen-ambient-light/wrap-diffuse', legacy: true },
      { area: 'localStorage', key: 'settings/screen-ambient-light/backlight', legacy: true },
      { area: 'localStorage', key: 'settings/screen-ambient-light/translucent-wrap', legacy: true },
    ],
    reset: ({ pinia }) => useSettingsScreenAmbientLight(pinia).resetState(),
  },
  {
    id: 'three',
    owner: 'useModelStore, useThreeViewControl, useThreeCamera',
    writers: [
      'packages/stage-ui-three/src/stores/model-store.ts',
      'packages/stage-ui-three/src/stores/view-control.ts',
      'packages/stage-ui-three/src/stores/camera.ts',
    ],
    tier: 'plain',
    upstream: '7b174d15e',
    locations: [
      { area: 'client', database: 'profile', store: 'settings', perModel: 'stage-ui-three.modelRotationY' },
      { area: 'client', database: 'profile', store: 'settings', perModel: 'stage-ui-three.trackingMode' },
      { area: 'client', database: 'profile', store: 'settings', perModel: 'stage-ui-three.lastModelId' },
      { area: 'client', database: 'profile', store: 'settings', perModel: 'stage-ui-three.modelSize' },
      { area: 'client', database: 'profile', store: 'settings', perModel: 'stage-ui-three.modelOrigin' },
      { area: 'client', database: 'profile', store: 'settings', perModel: 'stage-ui-three.eyeHeight' },
      { area: 'client', database: 'profile', store: 'settings', perModel: 'stage-ui-three.lookAtTarget' },
      { area: 'client', database: 'profile', store: 'settings', perModel: 'stage-ui-three.scenes.scene.directional-light.position' },
      { area: 'client', database: 'profile', store: 'settings', perModel: 'stage-ui-three.scenes.scene.directional-light.target' },
      { area: 'client', database: 'profile', store: 'settings', perModel: 'stage-ui-three.scenes.scene.directional-light.rotation' },
      { area: 'client', database: 'profile', store: 'settings', perModel: 'stage-ui-three.scenes.scene.directional-light.intensity' },
      { area: 'client', database: 'profile', store: 'settings', perModel: 'stage-ui-three.scenes.scene.directional-light.color' },
      { area: 'client', database: 'profile', store: 'settings', perModel: 'stage-ui-three.scenes.scene.hemisphere-light.sky-color' },
      { area: 'client', database: 'profile', store: 'settings', perModel: 'stage-ui-three.scenes.scene.hemisphere-light.ground-color' },
      { area: 'client', database: 'profile', store: 'settings', perModel: 'stage-ui-three.scenes.scene.hemisphere-light.intensity' },
      { area: 'client', database: 'profile', store: 'settings', perModel: 'stage-ui-three.scenes.scene.ambient-light.color' },
      { area: 'client', database: 'profile', store: 'settings', perModel: 'stage-ui-three.scenes.scene.ambient-light.intensity' },
      { area: 'client', database: 'profile', store: 'settings', perModel: 'stage-ui-three.envEnabled' },
      { area: 'client', database: 'profile', store: 'settings', perModel: 'stage-ui-three.skyBoxUrl' },
      { area: 'client', database: 'profile', store: 'settings', perModel: 'stage-ui-three.skyBoxIntensity' },
      { area: 'client', database: 'profile', store: 'settings', perModel: 'stage-ui-three.modelOffset' },
      { area: 'client', database: 'profile', store: 'settings', perModel: 'stage-ui-three.cameraFOV' },
      { area: 'client', database: 'profile', store: 'settings', perModel: 'stage-ui-three.cameraDistance' },
      { area: 'client', database: 'profile', store: 'settings', perModel: 'stage-ui-three.camera-position' },
      { area: 'client', database: 'device', store: 'device_settings', key: 'three.max-fps' },
      { area: 'client', database: 'device', store: 'device_settings', key: 'three.last-committed-model-id' },
      { area: 'client', database: 'device', store: 'device_settings', key: 'three.render-scale' },
      { area: 'client', database: 'device', store: 'device_settings', key: 'three.multisampling' },
      { area: 'client', database: 'device', store: 'device_settings', key: 'three.legacy-last-model-src', legacy: true },
      { area: 'localStorage', perModel: 'settings/stage-ui-three/modelRotationY', legacy: true },
      { area: 'localStorage', perModel: 'settings/stage-ui-three/trackingMode', legacy: true },
      { area: 'localStorage', perModel: 'settings/stage-ui-three/lastModelId', legacy: true },
      { area: 'localStorage', perModel: 'settings/stage-ui-three/modelSize', legacy: true },
      { area: 'localStorage', perModel: 'settings/stage-ui-three/modelOrigin', legacy: true },
      { area: 'localStorage', perModel: 'settings/stage-ui-three/eyeHeight', legacy: true },
      { area: 'localStorage', perModel: 'settings/stage-ui-three/lookAtTarget', legacy: true },
      { area: 'localStorage', perModel: 'settings/stage-ui-three/scenes/scene/directional-light/position', legacy: true },
      { area: 'localStorage', perModel: 'settings/stage-ui-three/scenes/scene/directional-light/target', legacy: true },
      { area: 'localStorage', perModel: 'settings/stage-ui-three/scenes/scene/directional-light/rotation', legacy: true },
      { area: 'localStorage', perModel: 'settings/stage-ui-three/scenes/scene/directional-light/intensity', legacy: true },
      { area: 'localStorage', perModel: 'settings/stage-ui-three/scenes/scene/directional-light/color', legacy: true },
      { area: 'localStorage', perModel: 'settings/stage-ui-three/scenes/scene/hemisphere-light/sky-color', legacy: true },
      { area: 'localStorage', perModel: 'settings/stage-ui-three/scenes/scene/hemisphere-light/ground-color', legacy: true },
      { area: 'localStorage', perModel: 'settings/stage-ui-three/scenes/scene/hemisphere-light/intensity', legacy: true },
      { area: 'localStorage', perModel: 'settings/stage-ui-three/scenes/scene/ambient-light/color', legacy: true },
      { area: 'localStorage', perModel: 'settings/stage-ui-three/scenes/scene/ambient-light/intensity', legacy: true },
      { area: 'localStorage', perModel: 'settings/stage-ui-three/envEnabled', legacy: true },
      { area: 'localStorage', perModel: 'settings/stage-ui-three/skyBoxUrl', legacy: true },
      { area: 'localStorage', perModel: 'settings/stage-ui-three/skyBoxIntensity', legacy: true },
      { area: 'localStorage', perModel: 'settings/stage-ui-three/modelOffset', legacy: true },
      { area: 'localStorage', perModel: 'settings/stage-ui-three/cameraFOV', legacy: true },
      { area: 'localStorage', perModel: 'settings/stage-ui-three/cameraDistance', legacy: true },
      { area: 'localStorage', perModel: 'settings/stage-ui-three/camera-position', legacy: true },
      { area: 'localStorage', key: 'settings/stage-ui-three/max-fps', legacy: true },
      { area: 'localStorage', key: 'settings/stage-ui-three/last-committed-model-id', legacy: true },
      { area: 'localStorage', key: 'settings/stage-ui-three/renderScale', legacy: true },
      { area: 'localStorage', key: 'settings/stage-ui-three/multisampling', legacy: true },
      { area: 'localStorage', key: 'settings/stage-ui-three/lastModelSrc', legacy: true },
    ],
    reset: ({ pinia }) => useModelStore(pinia).resetModelStore(),
  },
  {
    id: 'mmd',
    owner: 'useMMD, useMMDViewControl',
    writers: ['packages/stage-ui-mmd/src/stores/mmd.ts', 'packages/stage-ui-mmd/src/stores/view-control.ts'],
    tier: 'plain',
    upstream: '7b174d15e',
    // Exact keys: `useMMDNaturalSettings` owns `settings/mmd/natural`.
    locations: [
      { area: 'client', database: 'profile', store: 'settings', perModel: 'mmd.physics-enabled' },
      { area: 'client', database: 'profile', store: 'settings', perModel: 'mmd.ik-enabled' },
      { area: 'client', database: 'profile', store: 'settings', perModel: 'mmd.grant-enabled' },
      { area: 'client', database: 'profile', store: 'settings', perModel: 'mmd.physics-gravity' },
      { area: 'client', database: 'profile', store: 'settings', perModel: 'mmd.gaze-mode' },
      { area: 'client', database: 'profile', store: 'settings', perModel: 'mmd.camera-fov' },
      { area: 'client', database: 'profile', store: 'settings', perModel: 'mmd.ambient-color' },
      { area: 'client', database: 'profile', store: 'settings', perModel: 'mmd.ambient-intensity' },
      { area: 'client', database: 'profile', store: 'settings', perModel: 'mmd.directional-color' },
      { area: 'client', database: 'profile', store: 'settings', perModel: 'mmd.directional-intensity' },
      { area: 'client', database: 'profile', store: 'settings', perModel: 'mmd.directional-position' },
      { area: 'client', database: 'profile', store: 'settings', perModel: 'mmd.albedo-glow' },
      { area: 'client', database: 'profile', store: 'settings', perModel: 'mmd.idle-motion' },
      { area: 'client', database: 'profile', store: 'settings', perModel: 'mmd.motions' },
      { area: 'client', database: 'profile', store: 'settings', perModel: 'mmd.emotion-action-map' },
      { area: 'client', database: 'profile', store: 'settings', perModel: 'mmd.morph-overrides' },
      { area: 'client', database: 'profile', store: 'settings', perModel: 'mmd.available-morphs' },
      { area: 'client', database: 'profile', store: 'settings', perModel: 'mmd.available-materials' },
      { area: 'client', database: 'profile', store: 'settings', perModel: 'mmd.material-opacity' },
      { area: 'client', database: 'profile', store: 'settings', perModel: 'mmd.position' },
      { area: 'client', database: 'profile', store: 'settings', perModel: 'mmd.scale' },
      { area: 'client', database: 'profile', store: 'settings', perModel: 'mmd.rotationY' },
      { area: 'client', database: 'device', store: 'device_settings', key: 'mmd.render-scale' },
      { area: 'localStorage', perModel: 'settings/mmd/physics-enabled', legacy: true },
      { area: 'localStorage', perModel: 'settings/mmd/ik-enabled', legacy: true },
      { area: 'localStorage', perModel: 'settings/mmd/grant-enabled', legacy: true },
      { area: 'localStorage', perModel: 'settings/mmd/physics-gravity', legacy: true },
      { area: 'localStorage', perModel: 'settings/mmd/gaze-mode', legacy: true },
      { area: 'localStorage', perModel: 'settings/mmd/camera-fov', legacy: true },
      { area: 'localStorage', perModel: 'settings/mmd/ambient-color', legacy: true },
      { area: 'localStorage', perModel: 'settings/mmd/ambient-intensity', legacy: true },
      { area: 'localStorage', perModel: 'settings/mmd/directional-color', legacy: true },
      { area: 'localStorage', perModel: 'settings/mmd/directional-intensity', legacy: true },
      { area: 'localStorage', perModel: 'settings/mmd/directional-position', legacy: true },
      { area: 'localStorage', perModel: 'settings/mmd/albedo-glow', legacy: true },
      { area: 'localStorage', perModel: 'settings/mmd/idle-motion', legacy: true },
      { area: 'localStorage', perModel: 'settings/mmd/motions', legacy: true },
      { area: 'localStorage', perModel: 'settings/mmd/emotion-action-map', legacy: true },
      { area: 'localStorage', perModel: 'settings/mmd/morph-overrides', legacy: true },
      { area: 'localStorage', perModel: 'settings/mmd/available-morphs', legacy: true },
      { area: 'localStorage', perModel: 'settings/mmd/available-materials', legacy: true },
      { area: 'localStorage', perModel: 'settings/mmd/material-opacity', legacy: true },
      { area: 'localStorage', perModel: 'settings/mmd/position', legacy: true },
      { area: 'localStorage', perModel: 'settings/mmd/scale', legacy: true },
      { area: 'localStorage', perModel: 'settings/mmd/rotationY', legacy: true },
      { area: 'localStorage', key: 'settings/mmd/render-scale', legacy: true },
    ],
    reset: ({ pinia }) => useMMD(pinia).resetState(),
  },

  {
    id: 'mmd-motion-files',
    owner: 'useMMD',
    writers: ['packages/stage-ui-mmd/src/stores/mmd.ts'],
    tier: 4,
    // The mmd reset owns the live state and runs once before this sweep.
    locations: [
      { area: 'client', database: 'blobs', store: 'files', prefix: 'device:mmd-motion-' },
      { area: 'indexedDB', database: 'localforage', store: 'keyvaluepairs', prefix: 'mmd-motion-', legacy: true },
    ],
  },
  {
    id: 'mmd-clip-metadata-legacy',
    owner: 'Retired MMD clip metadata',
    writers: ['packages/stage-ui-mmd/src/stores/clip-metadata.ts'],
    tier: 'plain',
    exception: 'Legacy sweep only',
    locations: [
      { area: 'client', database: 'profile', store: 'settings', perModel: 'mmd.available-clip-meta', legacy: true },
      { area: 'localStorage', perModel: 'settings/mmd/available-clip-meta', legacy: true },
    ],
  },
  {
    id: 'mmd-performance-settings',
    owner: 'useMMDPerformanceSettings',
    writers: ['packages/stage-ui-mmd/src/stores/performance-settings.ts'],
    tier: 1,
    locations: [
      { area: 'localStorage', key: 'settings/mmd/performance' },
      { area: 'client', database: 'profile', store: 'settings', perModel: 'mmd.motion-driver', legacy: true },
      { area: 'localStorage', key: 'settings/mmd/stage-character-height', legacy: true },
      { area: 'localStorage', key: 'settings/mmd/roam-mode', legacy: true },
      { area: 'localStorage', key: 'settings/mmd/stance-slots', legacy: true },
      { area: 'localStorage', key: 'settings/mmd/clip-curation', legacy: true },
      { area: 'localStorage', perModel: 'settings/mmd/motion-driver', legacy: true },
    ],
    reset: ({ pinia }) => useMMDPerformanceSettings(pinia).reset(),
  },
  {
    id: 'vrm-motion-settings',
    owner: 'useVRMMotionSettings',
    writers: ['packages/stage-ui-three/src/stores/vrm-motion.ts'],
    tier: 1,
    locations: [
      { area: 'localStorage', key: 'settings/vrm/motion' },
    ],
    reset: ({ pinia }) => useVRMMotionSettings(pinia).reset(),
  },
  {
    id: 'character-behavior-settings',
    owner: 'useCharacterBehaviorSettings',
    writers: ['packages/stage-ui/src/features/character-behavior/settings.ts'],
    tier: 1,
    locations: [{ area: 'localStorage', key: 'settings/character-behavior' }],
    reset: ({ pinia }) => useCharacterBehaviorSettings(pinia).reset(),
  },
  {
    id: 'situation-settings',
    owner: 'useSituationSettings',
    writers: ['packages/stage-ui/src/features/situation/settings.ts'],
    tier: 1,
    locations: [{ area: 'localStorage', key: 'settings/situation' }],
    reset: ({ pinia }) => useSituationSettings(pinia).reset(),
  },
  {
    id: 'expression-performance-settings',
    owner: 'useExpressionPerformanceSettings',
    writers: ['packages/stage-ui/src/features/performance/settings.ts'],
    tier: 1,
    locations: [{ area: 'localStorage', key: 'settings/expression-performance' }],
    reset: ({ pinia }) => useExpressionPerformanceSettings(pinia).reset(),
  },
  {
    id: 'host-notice-settings',
    owner: 'useHostNoticeSettings',
    writers: ['packages/stage-ui/src/features/host-capabilities/notice-settings.ts'],
    tier: 1,
    locations: [{ area: 'localStorage', key: 'settings/host-notice' }],
    reset: ({ pinia }) => useHostNoticeSettings(pinia).reset(),
  },
  {
    id: 'live2d-natural-settings',
    owner: 'useLive2DNaturalSettings',
    writers: ['packages/stage-ui-live2d/src/composables/live2d/natural-settings.ts'],
    tier: 1,
    locations: [
      { area: 'localStorage', key: 'settings/live2d/natural' },
      { area: 'localStorage', prefix: 'settings/live2d/natural-', legacy: true },
    ],
    reset: ({ pinia }) => useLive2DNaturalSettings(pinia).reset(),
  },
  {
    id: 'mmd-natural-settings',
    owner: 'useMMDNaturalSettings',
    writers: ['packages/stage-ui-mmd/src/stores/natural-settings.ts'],
    tier: 1,
    locations: [
      { area: 'localStorage', key: 'settings/mmd/natural' },
      { area: 'localStorage', prefix: 'settings/mmd/natural-', legacy: true },
    ],
    reset: ({ pinia }) => useMMDNaturalSettings(pinia).reset(),
  },
  {
    id: 'mcp',
    owner: 'useMcpStore',
    writers: ['packages/stage-ui/src/stores/mcp.ts'],
    tier: 'plain',
    upstream: '7b174d15e',
    locations: [
      { area: 'client', database: 'device', store: 'device_settings', key: 'mcp.server-cmd' },
      { area: 'client', database: 'device', store: 'device_settings', key: 'mcp.server-args' },
      { area: 'client', database: 'device', store: 'device_settings', key: 'mcp.connected' },
      { area: 'localStorage', key: 'settings/mcp/server-cmd', legacy: true },
      { area: 'localStorage', key: 'settings/mcp/server-args', legacy: true },
      { area: 'localStorage', key: 'mcp/connected', legacy: true },
    ],
    reset: ({ pinia }) => useMcpStore(pinia).resetState(),
  },
  {
    id: 'onboarding',
    owner: 'useOnboardingStore',
    writers: ['packages/stage-ui/src/stores/onboarding.ts'],
    tier: 'plain',
    upstream: '7b174d15e',
    locations: [
      { area: 'client', database: 'profile', store: 'settings', key: 'onboarding.steps' },
      { area: 'client', database: 'profile', store: 'settings', key: 'onboarding.legacy-completed', legacy: true },
      { area: 'client', database: 'profile', store: 'settings', key: 'onboarding.legacy-skipped', legacy: true },
      { area: 'localStorage', key: 'onboarding/steps', legacy: true },
      { area: 'localStorage', key: 'onboarding/completed', legacy: true },
      { area: 'localStorage', key: 'onboarding/skipped', legacy: true },
    ],
    // A follower routes this synced action to the leader; await it so the reset commits before the sweep.
    reset: ({ pinia }) => useOnboardingStore(pinia).resetSetupState(),
  },
  {
    id: 'trash',
    owner: 'useTrashStore',
    writers: ['packages/stage-ui/src/database/repos/trash.repo.ts'],
    tier: 4,
    exception: 'Recycle bin',
    locations: [
      { area: 'client', database: 'profile', store: 'trash' },
      { area: 'indexedDB', database: 'airi-trash', legacy: true },
    ],
    reset: ({ pinia }) => useTrashStore(pinia).resetState(),
  },
  {
    id: 'chat-migration',
    owner: 'useChatMigrationStore',
    writers: ['packages/stage-ui/src/stores/chat-migration.ts'],
    tier: 'plain',
    upstream: '7b174d15e',
    exception: 'Chat imports',
    locations: [
      { area: 'client', database: 'profile', store: 'settings', key: 'chat-migration.batches' },
      { area: 'localStorage', key: 'chat-migration/batches', legacy: true },
    ],
    reset: ({ pinia }) => useChatMigrationStore(pinia).resetState(),
  },
  {
    id: 'situation-inner-state',
    owner: 'useSituationStore',
    writers: ['packages/stage-ui/src/features/situation/inner-state.ts'],
    tier: 2,
    exception: 'The gate\'s inner state',
    locations: [{ area: 'localStorage', key: 'settings/situation-inner' }],
    // The user's floor and ritual day of the gate, the open threads, and the extraction read positions. Her pacing is
    // in the character-state record.
    reset: ({ pinia }) => useSituationStore(pinia).forget({ scope: 'everything' }),
  },

  // Registrations that "Delete all data" did not reach before the state registry.

  {
    id: 'conversation-settings',
    owner: 'useConversationSettings',
    writers: ['packages/stage-ui/src/features/conversation/settings.ts'],
    tier: 1,
    locations: [{ area: 'localStorage', key: 'settings/conversation' }],
    reset: ({ pinia }) => useConversationSettings(pinia).reset(),
  },
  {
    id: 'vision',
    owner: 'useVisionStore',
    writers: ['packages/stage-ui/src/stores/modules/vision/store.ts'],
    tier: 'plain',
    upstream: '7b174d15e',
    // Exact keys: `useVisionProcessingStore` owns `settings/vision/capture-interval-ms`.
    locations: [
      { area: 'client', database: 'profile', store: 'settings', key: 'vision.enabled' },
      { area: 'client', database: 'profile', store: 'settings', key: 'vision.active-provider' },
      { area: 'client', database: 'profile', store: 'settings', key: 'vision.active-model' },
      { area: 'client', database: 'profile', store: 'settings', key: 'vision.active-custom-model' },
      { area: 'client', database: 'profile', store: 'settings', key: 'vision.ollama-thinking-enabled' },
      { area: 'client', database: 'profile', store: 'settings', key: 'vision.use-for-chat' },
      { area: 'client', database: 'profile', store: 'settings', key: 'vision.use-for-tool-images' },
      { area: 'localStorage', key: 'settings/vision/enabled', legacy: true },
      { area: 'localStorage', key: 'settings/vision/active-provider', legacy: true },
      { area: 'localStorage', key: 'settings/vision/active-model', legacy: true },
      { area: 'localStorage', key: 'settings/vision/active-custom-model', legacy: true },
      { area: 'localStorage', key: 'settings/vision/ollama-thinking-enabled', legacy: true },
      { area: 'localStorage', key: 'settings/vision/use-for-chat', legacy: true },
      { area: 'localStorage', key: 'settings/vision/use-for-tool-images', legacy: true },
    ],
    reset: ({ pinia }) => useVisionStore(pinia).resetState(),
  },
  {
    id: 'vision-processing',
    owner: 'useVisionProcessingStore',
    writers: ['packages/stage-ui/src/stores/modules/vision/processing-store.ts'],
    tier: 'plain',
    upstream: '7b174d15e',
    locations: [
      { area: 'client', database: 'profile', store: 'settings', key: 'vision.capture-interval-ms' },
      { area: 'localStorage', key: 'settings/vision/capture-interval-ms', legacy: true },
    ],
    reset: ({ pinia }) => useVisionProcessingStore(pinia).resetState(),
  },
  {
    id: 'artistry',
    owner: 'useArtistryStore',
    writers: ['packages/stage-ui/src/stores/modules/artistry.ts'],
    tier: 'plain',
    upstream: '7b174d15e',
    // Holds the Replicate and Nano Banana API keys.
    locations: [
      { area: 'client', database: 'profile', store: 'settings', key: 'artistry.provider' },
      { area: 'client', database: 'profile', store: 'settings', key: 'artistry.model' },
      { area: 'client', database: 'profile', store: 'settings', key: 'artistry.prompt-prefix' },
      { area: 'client', database: 'profile', store: 'settings', key: 'artistry.provider-options' },
      { area: 'client', database: 'device', store: 'device_settings', key: 'comfyui.server-url' },
      { area: 'client', database: 'profile', store: 'settings', key: 'artistry.comfyui-saved-workflows' },
      { area: 'client', database: 'profile', store: 'settings', key: 'artistry.comfyui-active-workflow' },
      { area: 'client', database: 'profile', store: 'settings', key: 'artistry.replicate-api-key' },
      { area: 'client', database: 'profile', store: 'settings', key: 'artistry.replicate-default-model' },
      { area: 'client', database: 'profile', store: 'settings', key: 'artistry.replicate-aspect-ratio' },
      { area: 'client', database: 'profile', store: 'settings', key: 'artistry.replicate-inference-steps' },
      { area: 'client', database: 'profile', store: 'settings', key: 'artistry.nanobanana-api-key' },
      { area: 'client', database: 'profile', store: 'settings', key: 'artistry.nanobanana-model' },
      { area: 'client', database: 'profile', store: 'settings', key: 'artistry.nanobanana-resolution' },
      { area: 'localStorage', key: 'artistry-provider', legacy: true },
      { area: 'localStorage', key: 'artistry-model', legacy: true },
      { area: 'localStorage', key: 'artistry-prompt-prefix', legacy: true },
      { area: 'localStorage', key: 'artistry-provider-options', legacy: true },
      { area: 'localStorage', key: 'artistry-comfyui-server-url', legacy: true },
      { area: 'localStorage', key: 'artistry-comfyui-saved-workflows', legacy: true },
      { area: 'localStorage', key: 'artistry-comfyui-active-workflow', legacy: true },
      { area: 'localStorage', key: 'artistry-replicate-api-key', legacy: true },
      { area: 'localStorage', key: 'artistry-replicate-default-model', legacy: true },
      { area: 'localStorage', key: 'artistry-replicate-aspect-ratio', legacy: true },
      { area: 'localStorage', key: 'artistry-replicate-inference-steps', legacy: true },
      { area: 'localStorage', key: 'artistry-nanobanana-api-key', legacy: true },
      { area: 'localStorage', key: 'artistry-nanobanana-model', legacy: true },
      { area: 'localStorage', key: 'artistry-nanobanana-resolution', legacy: true },
    ],
    reset: ({ pinia }) => useArtistryStore(pinia).resetState(),
  },
  {
    id: 'tool-cards',
    owner: 'useToolCardsStore',
    writers: ['packages/stage-ui/src/stores/tool-cards.ts'],
    tier: 'plain',
    upstream: '7b174d15e',
    locations: [
      { area: 'client', database: 'profile', store: 'tool_cards' },
      { area: 'localStorage', key: 'tool-cards/cards', legacy: true },
    ],
    // Each removal is leader-routed and also forgets the saved result of the card.
    reset: async ({ pinia }) => {
      const toolCards = useToolCardsStore(pinia)
      for (const card of toolCards.cards)
        await toolCards.remove(card.key)
    },
  },
  {
    id: 'tool-card-data',
    owner: 'toolCardDataRepo',
    writers: ['packages/stage-ui/src/database/repos/tool-card-data.repo.ts'],
    tier: 4,
    locations: [
      { area: 'client', database: 'profile', store: 'sync_meta', prefix: 'local:tool-cards:' },
      { area: 'indexedDB', database: 'keyval-store', store: 'keyval', prefix: 'airi-local:tool-cards:', legacy: true },
    ],
  },
  {
    id: 'tool-card-settings',
    owner: 'useToolCardsStore',
    writers: ['packages/stage-ui/src/stores/tool-cards.ts'],
    tier: 'plain',
    upstream: '7b174d15e',
    locations: [
      { area: 'client', database: 'profile', store: 'settings', key: 'tool-cards.enabled' },
      { area: 'client', database: 'profile', store: 'settings', key: 'tool-cards.reply-cards' },
      // Upstream `d7349d28a` adds both.
      { area: 'client', database: 'profile', store: 'settings', key: 'tool-cards.reply-card-frequency' },
      { area: 'client', database: 'profile', store: 'settings', key: 'tool-cards.ask-questions' },
      { area: 'localStorage', key: 'settings/tool-cards/enabled', legacy: true },
      { area: 'localStorage', key: 'settings/tool-cards/reply-cards', legacy: true },
      { area: 'localStorage', key: 'settings/tool-cards/reply-card-frequency', legacy: true },
      { area: 'localStorage', key: 'settings/tool-cards/ask-questions', legacy: true },
    ],
  },
  {
    id: 'characters',
    owner: 'useCharacterStore (the character library, stores/characters.ts)',
    writers: ['packages/stage-ui/src/models/characters.ts'],
    tier: 4,
    locations: [
      { area: 'client', database: 'profile', store: 'sync_meta', prefix: 'local:characters' },
      { area: 'indexedDB', database: 'keyval-store', store: 'keyval', prefix: 'airi-local:characters', legacy: true },
    ],
  },
  {
    id: 'outbox',
    owner: 'storage (the `outbox` mount)',
    writers: ['packages/stage-ui/src/database/storage.ts'],
    tier: 4,
    // Upstream's mount; nothing in the client reads or writes it.
    locations: [
      { area: 'client', database: 'profile', store: 'sync_meta', prefix: 'outbox:' },
      { area: 'indexedDB', database: 'keyval-store', store: 'keyval', prefix: 'airi-sync-queue:', legacy: true },
    ],
  },
  {
    id: 'backgrounds',
    owner: 'useBackgroundStore (stage-ui)',
    writers: ['packages/stage-ui/src/stores/background.ts'],
    tier: 4,
    locations: [
      { area: 'client', database: 'blobs', store: 'files', prefix: 'device:bg-' },
      { area: 'indexedDB', database: 'localforage', store: 'keyvaluepairs', prefix: 'bg-', legacy: true },
      // The built-in backgrounds, which the store seeds on its first load.
      { area: 'client', database: 'blobs', store: 'files', prefix: 'device:builtin:' },
      { area: 'indexedDB', database: 'localforage', store: 'keyvaluepairs', prefix: 'builtin:', legacy: true },
      { area: 'client', database: 'blobs', store: 'files', prefix: 'device:image-journal-', legacy: true },
      { area: 'indexedDB', database: 'localforage', store: 'keyvaluepairs', prefix: 'image-journal-', legacy: true },
    ],
  },
  {
    id: 'layout-backgrounds',
    owner: 'useBackgroundStore (stage-layouts)',
    writers: ['packages/stage-layouts/src/stores/background.ts'],
    tier: 4,
    locations: [
      { area: 'client', database: 'blobs', store: 'files', prefix: 'device:background-' },
      { area: 'indexedDB', database: 'localforage', store: 'keyvaluepairs', prefix: 'background-', legacy: true },
    ],
  },

  {
    id: 'layout-background-settings',
    owner: 'useBackgroundStore (stage-layouts)',
    writers: ['packages/stage-layouts/src/stores/background.ts'],
    tier: 'plain',
    upstream: '7b174d15e',
    // Sweep only: constructing this owner loads the background library.
    locations: [
      { area: 'client', database: 'profile', store: 'settings', key: 'theme.background.gallery-active' },
      { area: 'client', database: 'profile', store: 'settings', key: 'theme.background.gallery-options' },
      { area: 'client', database: 'profile', store: 'settings', key: 'theme.background.sampled-color' },
      { area: 'localStorage', key: 'settings/theme/background/gallery-active', legacy: true },
      { area: 'localStorage', key: 'settings/theme/background/gallery-options', legacy: true },
      { area: 'localStorage', key: 'settings/theme/background/sampled-color', legacy: true },
    ],
  },
  {
    id: 'stickers',
    owner: 'useStickersStore',
    writers: ['packages/stage-ui/src/database/repos/stickers.repo.ts', 'packages/stage-ui/src/stores/modules/stickers.ts'],
    tier: 4,
    locations: [
      // Deleted before the library is emptied. A connection that an earlier copy left open delays the deletion, and the
      // kept marker stops the next read from copying the old stickers back or waiting behind the deletion meanwhile.
      { area: 'indexedDB', database: 'airi-stickers', legacy: true },
      { area: 'client', database: 'profile', store: 'assets_index', prefix: 'stickers:entries:' },
      { area: 'client', database: 'blobs', store: 'files', prefix: 'stickers-images:' },
      { area: 'client', database: 'profile', store: 'assets_index', prefix: 'stickers:migrated-from:', kept: true },
      { area: 'indexedDB', database: 'airi-sticker-library', legacy: true },
    ],
  },

  {
    id: 'sticker-settings',
    owner: 'useStickersStore',
    writers: ['packages/stage-ui/src/stores/modules/stickers.ts'],
    tier: 'plain',
    upstream: '7b174d15e',
    // Sweep only: constructing this owner loads the sticker library.
    locations: [
      { area: 'client', database: 'profile', store: 'settings', key: 'stickers.enabled' },
      { area: 'client', database: 'profile', store: 'settings', key: 'stickers.frequency' },
      { area: 'localStorage', key: 'settings/stickers/enabled', legacy: true },
      { area: 'localStorage', key: 'settings/stickers/frequency', legacy: true },
    ],
  },
  {
    id: 'settings-beat-sync',
    owner: 'useSettingsBeatSync',
    writers: ['packages/stage-ui/src/stores/settings/beat-sync.ts'],
    tier: 'plain',
    upstream: '7b174d15e',
    locations: [
      { area: 'client', database: 'device', store: 'device_settings', key: 'beat-sync.parameters' },
      { area: 'client', database: 'device', store: 'device_settings', key: 'beat-sync.spectrum-scale' },
      { area: 'localStorage', key: 'settings/beat-sync/parameters', legacy: true },
      { area: 'localStorage', key: 'settings/beat-sync/spectrum-scale', legacy: true },
    ],
    reset: ({ pinia }) => useSettingsBeatSync(pinia).resetState(),
  },
  {
    id: 'spine',
    owner: 'useSpine, useSpineViewControl',
    writers: ['packages/stage-ui-spine/src/stores/spine.ts', 'packages/stage-ui-spine/src/stores/view-control.ts'],
    tier: 'plain',
    upstream: '7b174d15e',
    locations: [
      { area: 'client', database: 'profile', store: 'settings', perModel: 'spine.current-animation' },
      { area: 'client', database: 'profile', store: 'settings', perModel: 'spine.available-animations' },
      { area: 'client', database: 'profile', store: 'settings', perModel: 'spine.available-skins' },
      { area: 'client', database: 'profile', store: 'settings', perModel: 'spine.current-skin' },
      { area: 'client', database: 'profile', store: 'settings', perModel: 'spine.available-variants' },
      { area: 'client', database: 'profile', store: 'settings', perModel: 'spine.current-variant' },
      { area: 'client', database: 'profile', store: 'settings', perModel: 'spine.animation-speed' },
      { area: 'client', database: 'profile', store: 'settings', perModel: 'spine.position' },
      { area: 'client', database: 'profile', store: 'settings', perModel: 'spine.scale' },
      { area: 'localStorage', perModel: 'settings/spine/current-animation', legacy: true },
      { area: 'localStorage', perModel: 'settings/spine/available-animations', legacy: true },
      { area: 'localStorage', perModel: 'settings/spine/available-skins', legacy: true },
      { area: 'localStorage', perModel: 'settings/spine/current-skin', legacy: true },
      { area: 'localStorage', perModel: 'settings/spine/available-variants', legacy: true },
      { area: 'localStorage', perModel: 'settings/spine/current-variant', legacy: true },
      { area: 'localStorage', perModel: 'settings/spine/animation-speed', legacy: true },
      { area: 'localStorage', perModel: 'settings/spine/position', legacy: true },
      { area: 'localStorage', perModel: 'settings/spine/scale', legacy: true },
    ],
    reset: ({ pinia }) => useSpine(pinia).resetState(),
  },
  {
    id: 'mods-server-channel',
    owner: 'useModsServerChannelStore',
    writers: ['packages/stage-ui/src/stores/mods/api/channel-server.ts'],
    tier: 'plain',
    upstream: '7b174d15e',
    locations: [
      { area: 'client', database: 'device', store: 'device_settings', key: 'connection.websocket-url' },
      { area: 'client', database: 'device', store: 'device_settings', key: 'connection.websocket-auth-token' },
      { area: 'localStorage', key: 'settings/connection/websocket-url', legacy: true },
      { area: 'localStorage', key: 'settings/connection/websocket-auth-token', legacy: true },
    ],
    reset: ({ pinia }) => useModsServerChannelStore(pinia).resetState(),
  },
  {
    id: 'speech-output-control',
    owner: 'useSpeechOutputControlStore',
    writers: ['packages/stage-ui/src/stores/speech-output-control.ts'],
    tier: 'plain',
    upstream: '7b174d15e',
    locations: [
      { area: 'client', database: 'device', store: 'device_settings', key: 'audio.speech-output-muted' },
      { area: 'client', database: 'device', store: 'device_settings', key: 'audio.speech-output-volume' },
      { area: 'client', database: 'device', store: 'device_settings', key: 'audio.speech-output-volume-last-audible' },
      { area: 'localStorage', key: 'settings/speech/output-muted', legacy: true },
      { area: 'localStorage', key: 'settings/speech/output-volume', legacy: true },
      { area: 'localStorage', key: 'settings/speech/output-volume-last-audible', legacy: true },
    ],
    // Full volume also makes full volume the last audible one and unmutes, which are the three defaults.
    reset: ({ pinia }) => useSpeechOutputControlStore(pinia).setSpeechVolume(1),
  },
  {
    id: 'wake-words',
    owner: 'useWakeWordsStore',
    writers: ['packages/stage-ui/src/stores/wake-words.ts'],
    tier: 'plain',
    upstream: '7b174d15e',
    locations: [
      { area: 'client', database: 'profile', store: 'settings', key: 'wake-words.pronunciation-owners' },
      { area: 'localStorage', key: 'settings/voice/pronunciation-owners', legacy: true },
    ],
  },
  {
    id: 'feature-flags',
    owner: 'useFeatureFlagsStore',
    writers: ['packages/stage-ui/src/stores/feature-flags.ts'],
    tier: 'plain',
    upstream: '7b174d15e',
    locations: [
      { area: 'client', database: 'device', store: 'device_settings', key: 'telemetry.feature-flags' },
      { area: 'client', database: 'device', store: 'device_settings', key: 'telemetry.feature-flag-variants' },
      { area: 'localStorage', key: 'settings/feature-flags', legacy: true },
      { area: 'localStorage', key: 'settings/feature-flag-variants', legacy: true },
    ],
    reset: ({ pinia }) => useFeatureFlagsStore(pinia).resetState(),
  },
  {
    id: 'color-scheme',
    owner: 'useTheme',
    // The theme store keeps the setting and the control of `@proj-airi/ui` equal. The engine mirrors the setting to the
    // localStorage key, which paints the first frame, so that key is not a legacy one.
    writers: ['packages/ui/src/composables/use-theme.ts', 'packages/stage-ui/src/stores/settings/theme.ts'],
    tier: 'plain',
    upstream: '7b174d15e',
    locations: [
      { area: 'client', database: 'profile', store: 'settings', key: 'theme.color-scheme' },
      { area: 'localStorage', key: 'vueuse-color-scheme' },
    ],
    // `auto`, the system scheme, is the color mode's default.
    reset: () => {
      useTheme().themeMode.value = 'auto'
    },
  },
  {
    id: 'danmaku-feed',
    owner: 'useDanmakuFeedSettings, chat-floating.vue',
    writers: [
      'packages/stage-ui/src/composables/use-danmaku-feed-settings.ts',
      'apps/stage-tamagotchi/src/renderer/pages/chat-floating.vue',
    ],
    tier: 'plain',
    upstream: '7b174d15e',
    locations: [
      { area: 'client', database: 'device', store: 'device_settings', key: 'chat-window.danmaku-hide-read' },
      { area: 'client', database: 'device', store: 'device_settings', key: 'chat-window.danmaku-characters-per-second' },
      { area: 'client', database: 'device', store: 'device_settings', key: 'chat-window.danmaku-minimum-seconds' },
      { area: 'client', database: 'device', store: 'device_settings', key: 'chat-window.danmaku-composer-folded' },
      { area: 'localStorage', key: 'chat-window/danmaku/hide-read-messages', legacy: true },
      { area: 'localStorage', key: 'chat-window/danmaku/characters-per-second', legacy: true },
      { area: 'localStorage', key: 'chat-window/danmaku/minimum-seconds', legacy: true },
      { area: 'localStorage', key: 'chat-window/danmaku/composer-folded', legacy: true },
    ],
  },
  {
    id: 'settings-needs-attention',
    owner: 'useSettingsNeedsAttention',
    writers: ['packages/stage-ui/src/composables/use-settings-needs-attention.ts'],
    tier: 'plain',
    upstream: '7b174d15e',
    locations: [
      { area: 'client', database: 'device', store: 'device_settings', key: 'settings.needs-attention-dismissed' },
      { area: 'localStorage', key: 'settings/needs-attention/dismissed', legacy: true },
    ],
  },
  {
    id: 'live2d-runtime-motion',
    owner: 'useLive2dModelSettings',
    writers: ['packages/stage-ui/src/components/scenarios/settings/model-settings/use-live2d-model-settings.ts'],
    tier: 'plain',
    upstream: '7b174d15e',
    locations: [
      { area: 'client', database: 'profile', store: 'settings', key: 'avatar.selected-runtime-motion' },
      { area: 'client', database: 'profile', store: 'settings', key: 'avatar.selected-runtime-motion-group' },
      { area: 'client', database: 'profile', store: 'settings', key: 'avatar.selected-runtime-motion-index' },
      { area: 'localStorage', key: 'selected-runtime-motion', legacy: true },
      { area: 'localStorage', key: 'selected-runtime-motion-group', legacy: true },
      { area: 'localStorage', key: 'selected-runtime-motion-index', legacy: true },
    ],
  },
  {
    id: 'chat-voice-mode',
    owner: 'voice-input-button.vue',
    writers: ['packages/stage-ui/src/components/scenarios/chat/components/voice-input-button.vue'],
    tier: 'plain',
    upstream: '7b174d15e',
    locations: [
      { area: 'client', database: 'profile', store: 'settings', key: 'chat.voice-mode' },
      { area: 'localStorage', key: 'ui/chat/voice-mode', legacy: true },
    ],
  },
  {
    id: 'chat-composer-voice-mode',
    owner: 'composer-voice-input.vue',
    writers: ['packages/stage-ui/src/components/scenarios/chat/components/composer-voice-input.vue'],
    tier: 'plain',
    upstream: '7b174d15e',
    locations: [
      { area: 'client', database: 'profile', store: 'settings', key: 'chat.composer-voice-mode' },
      { area: 'localStorage', key: 'ui/chat/composer-voice-mode', legacy: true },
    ],
  },
  {
    id: 'chat-send-mode',
    owner: 'InteractiveArea.vue, ChatArea.vue, ChatActionButtons.vue',
    writers: [
      'apps/stage-tamagotchi/src/renderer/components/InteractiveArea.vue',
      'packages/stage-layouts/src/components/Widgets/ChatArea.vue',
      'packages/stage-layouts/src/components/Widgets/ChatActionButtons.vue',
    ],
    tier: 'plain',
    upstream: '7b174d15e',
    locations: [
      { area: 'client', database: 'profile', store: 'settings', key: 'chat.send-mode' },
      { area: 'localStorage', key: 'ui/chat/settings/send-mode', legacy: true },
    ],
  },
  {
    id: 'approval-consents',
    owner: 'useRememberedApprovalConsents',
    writers: ['apps/stage-tamagotchi/src/renderer/composables/use-session-approval.ts'],
    tier: 'plain',
    upstream: '7b174d15e',
    locations: [
      { area: 'client', database: 'device', store: 'device_settings', key: 'chat.approval-consents' },
      { area: 'localStorage', key: 'ui/chat/settings/approval-consents', legacy: true },
    ],
  },
  {
    id: 'pinia-tracing',
    owner: 'piniaPluginTracing',
    writers: ['packages/stage-ui/src/libs/pinia/pinia-plugin-tracing.ts'],
    tier: 'plain',
    upstream: '7b174d15e',
    // A development switch that the plugin only reads. A developer sets it by hand.
    locations: [
      { area: 'client', database: 'device', store: 'device_settings', key: 'developer.pinia-tracing' },
      { area: 'localStorage', key: 'airi:debug:pinia-tracing', legacy: true },
    ],
  },
  {
    id: 'io-tracer-label-width',
    owner: 'trace-timeline.vue',
    writers: ['packages/ui-trace/src/components/timeline/trace-timeline.vue'],
    tier: 'plain',
    upstream: '7b174d15e',
    locations: [
      { area: 'client', database: 'device', store: 'device_settings', key: 'io-tracer.label-width', legacy: true },
      { area: 'localStorage', key: 'ui/devtools/io-tracer/label-width' },
    ],
  },
  {
    id: 'controls-island',
    owner: 'useControlsIslandStore',
    writers: ['apps/stage-tamagotchi/src/renderer/stores/controls-island.ts'],
    tier: 'plain',
    upstream: '7b174d15e',
    locations: [
      { area: 'client', database: 'device', store: 'device_settings', key: 'controls-island.fade-on-hover-enabled' },
      { area: 'client', database: 'device', store: 'device_settings', key: 'controls-island.dont-show-fade-notice' },
      { area: 'localStorage', key: 'controls-island/fade-on-hover-enabled', legacy: true },
      { area: 'localStorage', key: 'preferences/dont-show-it-again/notice/fade-on-hover', legacy: true },
    ],
  },
  {
    id: 'server-channel',
    owner: 'useServerChannelSettingsStore',
    writers: ['apps/stage-tamagotchi/src/renderer/stores/settings/server-channel.ts'],
    tier: 'plain',
    upstream: '7b174d15e',
    // Holds the renderer's copy of the desktop server channel token. The app's host step replaces the token in the main
    // process and has this window read the new one.
    locations: [
      { area: 'client', database: 'device', store: 'device_settings', key: 'server-channel.websocket-tls-config' },
      { area: 'client', database: 'device', store: 'device_settings', key: 'server-channel.hostname' },
      { area: 'client', database: 'device', store: 'device_settings', key: 'server-channel.auth-token' },
      { area: 'localStorage', key: 'settings/server-channel/websocket-tls-config', legacy: true },
      { area: 'localStorage', key: 'settings/server-channel/hostname', legacy: true },
      { area: 'localStorage', key: 'settings/server-channel/auth-token', legacy: true },
    ],
  },
  {
    id: 'push-to-talk-shortcut',
    owner: 'usePushToTalkShortcutSettings',
    writers: ['apps/stage-tamagotchi/src/renderer/composables/use-push-to-talk-shortcut.ts'],
    tier: 'plain',
    upstream: '7b174d15e',
    locations: [
      { area: 'client', database: 'device', store: 'device_settings', key: 'hearing.push-to-talk-shortcut' },
      { area: 'client', database: 'device', store: 'device_settings', key: 'hearing.push-to-talk-shortcut-error' },
      { area: 'localStorage', key: 'settings/hearing/push-to-talk-shortcut', legacy: true },
      { area: 'localStorage', key: 'settings/hearing/push-to-talk-shortcut-error', legacy: true },
    ],
  },
  {
    id: 'fullscreen-layout',
    owner: 'useFullscreenLayout',
    writers: ['apps/stage-tamagotchi/src/renderer/composables/use-fullscreen-layout.ts'],
    tier: 'plain',
    upstream: '7b174d15e',
    locations: [
      { area: 'client', database: 'device', store: 'device_settings', key: 'fullscreen.surface-width' },
      { area: 'localStorage', key: 'fullscreen/surface-width', legacy: true },
    ],
  },
  {
    id: 'chat-window-sessions',
    owner: 'the desktop chat window',
    writers: ['apps/stage-tamagotchi/src/renderer/pages/chat.vue'],
    tier: 'plain',
    upstream: '7b174d15e',
    locations: [
      { area: 'client', database: 'device', store: 'device_settings', key: 'chat-window.legacy-sessions-collapsed' },
      { area: 'localStorage', key: 'chat-window/legacy/sessions-collapsed', legacy: true },
    ],
  },
  {
    id: 'chat-panel-width',
    owner: 'useChatPanelWidth',
    writers: ['packages/stage-layouts/src/composables/use-chat-panel-width.ts'],
    tier: 'plain',
    upstream: '7b174d15e',
    locations: [
      { area: 'client', database: 'device', store: 'device_settings', key: 'stage.chat-panel-width' },
      { area: 'localStorage', key: 'ui/stage/chat-panel-width', legacy: true },
    ],
  },
  {
    id: 'openpanel-device',
    owner: 'the OpenPanel client',
    writers: ['packages/stage-ui/src/libs/product-signals/openpanel.ts'],
    tier: 'plain',
    exception: 'Legacy sweep only',
    // The client went with upstream `d7349d28a`. Profiles that used an older analytics build still hold the key.
    locations: [{ area: 'localStorage', key: 'airi:openpanel-device', legacy: true }],
  },
  {
    id: 'trace-source-id',
    owner: 'the IO trace bridge',
    writers: ['apps/stage-tamagotchi/src/renderer/bridges/io-trace-hub.ts'],
    tier: 'plain',
    exception: 'Session diagnostics',
    locations: [{ area: 'sessionStorage', key: 'airi:trace-source-id' }],
  },
  {
    id: 'retired-account-credentials',
    owner: 'removeRetiredAccountCredentials',
    writers: ['packages/stage-ui/src/libs/retired-account.ts'],
    tier: 'plain',
    exception: 'Legacy sweep only',
    // Tokens of the retired AIRI account service, which releases before the account-free fork wrote.
    locations: [
      { area: 'localStorage', key: 'auth/v1/token', legacy: true },
      { area: 'localStorage', key: 'auth/v1/refresh-token', legacy: true },
      { area: 'localStorage', key: 'auth/v1/oidc-id-token', legacy: true },
      { area: 'localStorage', key: 'auth/v1/oidc-client-id', legacy: true },
      { area: 'localStorage', key: 'auth/v1/oidc-token-expiry', legacy: true },
      { area: 'localStorage', key: 'auth/v1/oidc-flow-state', legacy: true },
      { area: 'localStorage', key: 'auth/v1/oidc-flow-params', legacy: true },
    ],
  },

  // Caches go last.

  {
    id: 'sherpaw-model-assets',
    owner: 'sherpawModelAssets',
    writers: [
      'packages/stage-ui/src/libs/providers/providers/sherpaw/model-assets.ts',
      'packages/stage-ui/src/libs/inference/model-assets-opfs.ts',
    ],
    tier: 'cache',
    locations: [{ area: 'opfs', directory: 'airi-model-assets' }],
    // In the desktop app the main process keeps the assets, and only this call reaches them.
    reset: () => clearSherpawModelAssets(),
  },
  {
    id: 'display-model-caches',
    owner: 'OPFSCache (Live2D and MMD)',
    writers: ['packages/stage-ui-live2d/src/utils/opfs-loader.ts', 'packages/stage-ui-mmd/src/utils/opfs-loader.ts'],
    tier: 'cache',
    // Copies of the imported model files, one directory per display model id.
    locations: [{ area: 'opfs', displayModelCaches: true }],
  },
  {
    id: 'transformers-cache',
    owner: 'Transformers.js in the Kokoro, VAD, and background-removal workers',
    writers: [
      'packages/stage-ui/src/workers/kokoro/worker.ts',
      'packages/stage-ui/src/workers/vad/silero-vad-model.ts',
      'packages/stage-ui/src/workers/background-removal/worker.ts',
      // `caches.open` creates the cache when it measures or checks it.
      'packages/stage-ui/src/libs/inference/transformers-cache.ts',
    ],
    tier: 'cache',
    locations: [{ area: 'cacheStorage', cache: 'transformers-cache' }],
  },
])

export type StateRegistrationId = (typeof stateRegistry)[number]['id']

/** One write, as the browser test observes it and as the sweep enumerates storage. A row of a client database is an `indexedDB` entry. */
export type StorageEntry
  = | { area: 'localStorage' | 'sessionStorage', key: string }
    | { area: 'indexedDB', database: string, store: string, key: string }

/** Whether `key` is `modelScopedStorageKey(id, unscopedKey)` of some model id. */
function isModelScopedKey(key: string, unscopedKey: string): boolean {
  const [head, tail] = modelScopedStorageKey('\0', unscopedKey).split('\0')
  if (!key.startsWith(head) || !key.endsWith(tail))
    return false
  const modelId = key.slice(head.length, key.length - tail.length)
  return modelId.length > 0 && !modelId.includes('/')
}

/** Whether `key` is `avatar-default.<name>`, or `avatar-model.<id>.<name>` of some model id. */
function isModelSettingKey(key: string, name: string): boolean {
  const head = 'avatar-model.'
  const tail = `.${name}`
  if (key === `avatar-default${tail}`)
    return true
  if (!key.startsWith(head) || !key.endsWith(tail))
    return false
  const modelId = key.slice(head.length, -tail.length)
  return modelId.length > 0 && !modelId.includes('.')
}

function isClientDatabase(name: string, database: ClientDatabase): boolean {
  return database === 'profile' ? /^profile-./.test(name) : name === database
}

type ClientLocation = Extract<StorageLocation, { area: 'client' }>

function clientKeyMatches(location: ClientLocation, key: string): boolean {
  if ('key' in location)
    return key === location.key
  if ('prefix' in location)
    return key.startsWith(location.prefix)
  return !('perModel' in location) || isModelSettingKey(key, location.perModel)
}

export function locationMatches(location: StorageLocation, entry: StorageEntry): boolean {
  if (location.area === 'localStorage') {
    if (entry.area !== 'localStorage')
      return false
    if ('key' in location)
      return entry.key === location.key
    if ('prefix' in location)
      return entry.key.startsWith(location.prefix)
    return entry.key === location.perModel || isModelScopedKey(entry.key, location.perModel)
  }
  if (location.area === 'sessionStorage')
    return entry.area === 'sessionStorage' && entry.key === location.key
  if (location.area === 'indexedDB') {
    if (entry.area !== 'indexedDB' || entry.database !== location.database)
      return false
    if (!('store' in location))
      return true
    return entry.store === location.store && entry.key.startsWith(location.prefix ?? '')
  }
  if (location.area === 'client') {
    return entry.area === 'indexedDB' && isClientDatabase(entry.database, location.database)
      && entry.store === location.store && clientKeyMatches(location, entry.key)
  }
  // OPFS directories and caches are not keyed entries.
  return false
}

function isKept(location: StorageLocation): boolean {
  return 'kept' in location && location.kept === true
}

function sweepWebStorage(area: 'localStorage' | 'sessionStorage', locations: readonly StorageLocation[]) {
  const store = area === 'localStorage' ? localStorage : sessionStorage
  const swept = locations.filter(location => location.area === area && !isKept(location))
  if (swept.length === 0)
    return
  for (const key of Object.keys(store)) {
    if (swept.some(location => locationMatches(location, { area, key })))
      store.removeItem(key)
  }
}

/** The stores that every window keeps a copy of, and whose writes wait in memory until the end of a task. */
const cachedStores = new Set<string>([PROFILE_STORES.settings, PROFILE_STORES.characters, PROFILE_STORES.toolCards, DEVICE_STORES.deviceSettings])

/** The rows that the locations name in each store. A store that one of them covers whole has no selection. */
function selectRows(locations: readonly ClientLocation[]): Map<string, RowSelection | undefined> {
  const byStore = Map.groupBy(locations, location => location.store)
  return new Map([...byStore].map(([store, owned]) => {
    if (owned.some(location => !('key' in location) && !('prefix' in location) && !('perModel' in location)))
      return [store, undefined]
    const families = owned.filter(location => !('key' in location))
    return [store, {
      keys: owned.flatMap(location => 'key' in location ? [location.key] : []),
      ...(families.length > 0 ? { matches: (key: string) => families.some(location => clientKeyMatches(location, key)) } : {}),
    }]
  }))
}

/** Deletes the rows that the locations name from every existing database, so from every local profile. Returns how many. */
async function sweepClientRows(locations: readonly ClientLocation[]): Promise<number> {
  if (locations.length === 0)
    return 0
  let count = 0
  // A write that still waits in this window would bring its row back.
  await flushAllClientStorage()
  const steps = (await listDatabases()).flatMap((name) => {
    const rows = selectRows(locations.filter(location => isClientDatabase(name, location.database)))
    return rows.size > 0 ? [async () => void (count += await sweepObjectStores(name, rows))] : []
  })
  // The copies of this window follow before the reset ends.
  await runEvery([...steps, () => settingsRuntime.settled()])
  return count
}

function isMissing(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'NotFoundError'
}

async function removeOpfsDirectory(root: FileSystemDirectoryHandle, name: string) {
  try {
    await root.removeEntry(name, { recursive: true })
  }
  catch (error) {
    if (!isMissing(error))
      throw error
  }
}

/** OPFS directories that a registration names. Every other root entry is a display model cache. */
const namedOpfsDirectories = new Set<string>(stateRegistry.flatMap(registration => registration.locations.flatMap(
  location => location.area === 'opfs' && 'directory' in location ? [location.directory] : [],
)))

async function sweepLocation(location: Exclude<StorageLocation, ClientLocation>) {
  if (location.area === 'indexedDB') {
    if ('store' in location) {
      const { prefix } = location
      await sweepObjectStores(location.database, new Map([[location.store, prefix === undefined ? undefined : { matches: key => key.startsWith(prefix) }]]))
    }
    else {
      await clearAndDeleteDatabase(location.database)
    }
    return
  }
  if (location.area === 'opfs') {
    const root = await navigator.storage.getDirectory()
    if ('directory' in location) {
      await removeOpfsDirectory(root, location.directory)
      return
    }
    // Collected first: removing entries while the iterator walks them can skip one.
    for (const name of await Array.fromAsync(root.keys())) {
      if (namedOpfsDirectories.has(name))
        continue
      // The Live2D and MMD caches each hold their lock while they save into the directory.
      await navigator.locks.request(`airi:live2d-opfs:${name}`, () =>
        navigator.locks.request(`airi:mmd-opfs:${name}`, () => removeOpfsDirectory(root, name)))
    }
    return
  }
  if (location.area === 'cacheStorage')
    await caches.delete(location.cache)
}

/** Removes everything that the locations match, except a location marked `kept`. A failure does not stop the rest. */
export async function sweepLocations(locations: readonly StorageLocation[]) {
  sweepWebStorage('localStorage', locations)
  sweepWebStorage('sessionStorage', locations)
  const swept = locations.filter(location => !isKept(location))
  await runEvery([
    ...swept.flatMap(location => location.area === 'client' ? [] : [() => sweepLocation(location)]),
    // After the old databases: the sticker library must not copy the old stickers back.
    async () => void await sweepClientRows(swept.filter(location => location.area === 'client')),
  ])
}

/**
 * Runs the owner reset of each registration in registry order, then sweeps its locations, or sweeps first for a
 * registration marked `sweepFirst`. At the end it waits for the writes of every window, sweeps the cached rows until no
 * late write comes back, and waits until every window has read the deletion. A failure does not stop the rest; after every
 * step ran, the first failure is thrown. Without `ids` it runs every registration.
 */
export async function resetRegisteredState(context: ResetContext, ids?: readonly StateRegistrationId[]): Promise<void> {
  const selected = ids && new Set<string>(ids)
  const registrations: readonly StateRegistration[] = stateRegistry.filter(registration => !selected || selected.has(registration.id))
  const cachedRows = registrations.filter(registration => !registration.sweepFirst)
    .flatMap(registration => registration.locations.filter((location): location is ClientLocation => location.area === 'client' && !isKept(location) && cachedStores.has(location.store)))
  await runEvery([
    ...registrations.flatMap((registration) => {
      const reset = () => registration.reset?.(context)
      const sweep = () => sweepLocations(registration.locations)
      return registration.sweepFirst ? [sweep, reset] : [reset, sweep]
    }),
    // A write of a cached row can wait in another window until after its sweep, which then brings the row back. One wait
    // for all registrations is enough: every row that such a write brought back is stored before the late sweeps.
    () => sweepBetweenFlushes(() => sweepClientRows(cachedRows)),
  ])
}
