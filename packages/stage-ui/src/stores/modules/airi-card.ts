import type { Card, ccv3 } from '@proj-airi/ccc'
import type {
  Live2DExpressionControl,
  Live2DModelControls,
  Live2DMotionControl,
} from '@proj-airi/stage-ui-live2d/controls/manifest'
import type { Live2DControlPolicy } from '@proj-airi/stage-ui-live2d/types/avatar-model'
import type { InferOutput } from 'valibot'

import type { CardModuleDefaults, CardProviderModule } from '../../services/airi-card-modules'
import type { AiriCard, AiriExtension } from '../../types/airiCard'
import type { CharacterAvatarModelReference } from '../../types/avatar-model'

import { errorMessageFrom } from '@moeru/std'
import { PerformanceProfileSchema } from '@proj-airi/stage-shared/expression-performance'
import { defineProfileSetting, getProfileSettingValue, PROFILE_CHAT_SCOPE_ID, setProfileSettingValue, softDeleteProfileSetting, useProfileCharactersRef, useProfileSetting } from '@proj-airi/stage-shared/storage'
import { inspectLive2DModelControls } from '@proj-airi/stage-ui-live2d/controls/manifest'
import { isLive2DControlEnabled } from '@proj-airi/stage-ui-live2d/controls/policy'
import { isEqual } from 'es-toolkit'
import { nanoid } from 'nanoid'
import { defineStore, getActivePinia } from 'pinia'
import { array, object, parse, parseJson, pipe, record, safeParse, string, unknown } from 'valibot'
import { computed, shallowReactive, shallowRef, toRaw } from 'vue'
import { useI18n } from 'vue-i18n'

import { useAnalytics } from '../../composables/use-analytics'
import { DEFAULT_ARTISTRY_WIDGET_SPAWNING_PROMPT } from '../../constants/prompts/character-defaults'
import { formatLive2DActPrompt } from '../../constants/prompts/live2d-act'
import { withDataChange } from '../../database/lock'
import { chatSessionsRepo } from '../../database/repos/chat-sessions.repo'
import { memoryRepo } from '../../database/repos/memory.repo'
import { trashRepo, withTrashItemLock } from '../../database/repos/trash.repo'
import { captureAnalyticsEvent } from '../../libs/product-signals'
import { wakeWordSchema } from '../../libs/voice/wake-words'
import { clearModuleSelections, normalizeCardSpeech, resolveModuleSelection } from '../../services/airi-card-modules'
import { createAvatarModelReference } from '../../services/avatar-model'
import { normalizeContextWindow, normalizeTemperature } from '../../types/airiCard'
import { useDisplayModelsStore } from '../display-models'
import { useProviderConfigStore } from '../providers/config'
import { useProviderStore } from '../providers/provider'
import { useSettingsStageModel } from '../settings/stage-model'
import { useArtistryStore } from './artistry'
import { useConsciousnessStore } from './consciousness'
import { initialize as initializeModules, retiredProviderIds } from './default'
import { useSpeechStore } from './speech'
import { useVisionStore } from './vision'

export type { AiriCard, AiriExtension } from '../../types/airiCard'

/** The id of the built-in character that versions before the starter template created on every device. */
const LEGACY_BUILT_IN_CARD_ID = 'default'

/** The profile setting key of the card that this device created from the starter template, with its parts at that time. */
const STARTER_SEED_SETTING_KEY = defineProfileSetting('card', 'starter-seed', { syncGroup: 'none' })
/** The profile setting key that records that this device created its starter card once. */
const STARTER_CREATED_SETTING_KEY = defineProfileSetting('card', 'starter-created', { syncGroup: 'none' })
/** The card that this device created from the starter template. A card whose parts still equal `fields` has no edit by the user. */
const starterSeedSchema = object({ cardId: string(), fields: record(string(), unknown()) })
type StarterSeed = InferOutput<typeof starterSeedSchema>
const starterSeedJsonSchema = pipe(string(), parseJson(), starterSeedSchema)

/**
 * The content of a card as the storage keeps it, to compare a stored card with its starter template. A property without
 * a value is absent in the storage, so the comparison drops it here too.
 */
function storedFieldsOf(card: AiriCard): StarterSeed['fields'] {
  return parse(record(string(), unknown()), JSON.parse(JSON.stringify(card)))
}

/**
 * SHA-256 of the built-in description in each language before the built-in character changed from ReLU to Iru.
 * A stored `default` card with one of these descriptions has no description edit, so `initialize` gives it the current text.
 * Each hash is of the text that `t('base.prompt.prefix')` returned. It differs from the raw message where the message has
 * literal interpolations such as `{'|'}`.
 */
const preIruBuiltInDescriptionHashes = new Set([
  '2a371f367e4330f4cec6b615ea6ea5e7d910d98dd5a14800a805f1c5d84d2ea5', // en
  '47db7cdf33e9e15f9f90f3343ee74207e840a772a7fabe4257d885f7496a7617', // es
  '1013da06f671c9e87fe5e68fbe196d53c30d3b2fcd50d8c7e90548482b9c5ae1', // fr
  '616be7ae1d5355326964f2b80bbade01b75c74738a0db1ef134e084bf93a4bf3', // ja
  '62487a8739eddca4d52e3c5be4aed3915040e49cb0c10a60905e9db4ace5d9e9', // ko
  'bf1bc35154aabe38048ad356485c451bf55d6964e7ec022c321a3d6a9244306e', // ru
  '8247a1cb7013a289a578f5e18e037f0d9bd9a38f607ddec838224769b5671aaa', // th
  '229ca59d6e5c49af637c8b870024de987645f56d02969bacb9d0b66e2267acdb', // vi
  '9df316e297f4cbac131c42eb79ab2177cd31232cb8f3229f47d9888ca80476a9', // zh-Hans
  '97cbaec5ee5ad2589a16499385ca61044c6e9f69d17adf435b14d73be6299e85', // zh-Hant
])

async function sha256Hex(text: string) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')
}

const legacyModuleSelectionSchema = object({ provider: string(), model: string() })
const legacyModuleDefaultsJsonSchema = pipe(string(), parseJson(), object({
  consciousness: legacyModuleSelectionSchema,
  vision: legacyModuleSelectionSchema,
  speech: object({ provider: string(), model: string(), voice_id: string() }),
}))
/** Every device can load this Display Model, because it is bundled and not stored. */
const BUILT_IN_DISPLAY_MODEL_ID = 'preset-live2d-1'
/** Global Stage model choice that versions before PR #2458 stored outside any card. */
const LEGACY_STAGE_MODEL_SETTING_KEY = defineProfileSetting('stage', 'legacy-model', { syncGroup: 'none' })
const ACTIVE_CARD_ID_SETTING_KEY = defineProfileSetting('card', 'active-id', { syncGroup: 'none' })
/** Snapshot of the module defaults that versions before the module stores held the defaults kept apart from them. */
const LEGACY_MODULE_DEFAULTS_SETTING_KEY = defineProfileSetting('card', 'legacy-module-defaults', { syncGroup: 'none' })
const emptyAvatarModels: readonly CharacterAvatarModelReference[] = Object.freeze([])
const emptyLive2DExpressions: readonly Live2DExpressionControl[] = Object.freeze([])
const emptyLive2DMotions: readonly Live2DMotionControl[] = Object.freeze([])
const emptyLive2DModelControls: Live2DModelControls = { expressions: [], motions: [] }

/**
 * Returns the Display Model ID that a card stored before Avatar Models existed.
 *
 * Use it before `newAiriCard` normalizes the card, because normalization deletes
 * the old `modules.displayModelId` field.
 */
function legacyDisplayModelIdOf(card: AiriCard): string | undefined {
  const extension = card.extensions?.airi
  if (!extension?.modules || extension.avatarModels?.length)
    return undefined

  const value: unknown = Reflect.get(extension.modules, 'displayModelId')
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

function resolveSystemPrompt(
  card: AiriCard | undefined,
  expressions: readonly Live2DExpressionControl[],
  motions: readonly Live2DMotionControl[],
): string {
  if (!card)
    return ''

  return joinPromptParts([
    resolvePersona(card),
    card.extensions.airi.modules.artistry?.widgetInstruction,
    formatLive2DActPrompt(expressions, motions),
  ])
}

/** Who the character is, without the instructions for widgets and stage controls. */
function resolvePersona(card: AiriCard): string {
  // Position-sensitive CCv3 fields are deliberately excluded until provider
  // message assembly owns their ordering and role semantics.
  return joinPromptParts([
    card.systemPrompt,
    card.description,
    card.personality,
    card.scenario,
  ])
}

function joinPromptParts(parts: readonly (string | undefined)[]): string {
  return parts.filter((part): part is string => typeof part === 'string' && part.trim().length > 0).join('\n\n')
}

function readPersistedActiveCardId(): string {
  const stored = getProfileSettingValue<string>(ACTIVE_CARD_ID_SETTING_KEY)
  return typeof stored === 'string' ? stored : ''
}

/** Reads the stored starter seed. A value that another version wrote in another shape gives no seed. */
function deserializeStarterSeed(raw: unknown): StarterSeed | null {
  if (typeof raw === 'string') {
    const parsed = safeParse(starterSeedJsonSchema, raw)
    return parsed.success ? parsed.output : null
  }
  const parsed = safeParse(starterSeedSchema, raw)
  return parsed.success ? parsed.output : null
}

function persistActiveCardId(id: string): boolean {
  setProfileSettingValue(ACTIVE_CARD_ID_SETTING_KEY, id)
  return true
}

function clearPersistedActiveCardId(): boolean {
  softDeleteProfileSetting(ACTIVE_CARD_ID_SETTING_KEY)
  return true
}

export const useAiriCardStore = defineStore('airi-card', () => {
  // A watcher or an await runs outside the setup of this store. The active
  // Pinia can then be another one, so keep the Pinia that owns this store.
  const pinia = getActivePinia()
  const { t } = useI18n()
  const { trackCharacterCreated } = useAnalytics()
  const displayModels = useDisplayModelsStore()

  const cards = useProfileCharactersRef<AiriCard>({ listenToChanges: false })
  // Only the synchronization leader writes it, so the store does not return it.
  // Another window reads its broadcast updates, so it has the record when it becomes the leader.
  const starterSeed = useProfileSetting<StarterSeed | null>(STARTER_SEED_SETTING_KEY, null, { deserialize: deserializeStarterSeed })
  /** Whether this profile created a starter card once. A data reset clears it, so a fresh start creates one again. */
  const starterCreated = useProfileSetting<boolean>(STARTER_CREATED_SETTING_KEY, false)
  const activeCardId = shallowRef(readPersistedActiveCardId())
  // The active Avatar Model is runtime state. Pinia replicates it between
  // windows, but the Character configuration remains its only durable owner.
  const selectedAvatarModelId = shallowRef<string>()
  const activeLive2DModelControls = shallowRef<Live2DModelControls>(emptyLive2DModelControls)
  // Cached Live2D controls by displayModelId so background/non-stage characters
  // still receive their ACT expression and motion instructions in system prompts.
  const live2DControlsByDisplayModelId = shallowReactive(new Map<string, Live2DModelControls>())
  const pendingLive2DControlLoads = new Map<string, Promise<Live2DModelControls>>()
  let live2DControlLoadGeneration = 0
  let initialized = false
  /** True after `initialize` applied the active card. Before that, no card owns the Stage. */
  const ready = shallowRef(false)

  /** Run before a card is deleted for good; see {@link onCardRemoval}. */
  const cardRemovalListeners = new Set<(cardId: string) => Promise<void> | void>()

  const activeCard = computed(() => cards.value.get(activeCardId.value))
  const activeAvatarModels = computed(() => activeCard.value?.extensions.airi.avatarModels ?? emptyAvatarModels)
  const selectedAvatarModel = computed(() => activeAvatarModels.value.find(model => model.id === selectedAvatarModelId.value))
  const enabledLive2DExpressions = computed<readonly Live2DExpressionControl[]>(() => {
    const avatarModel = selectedAvatarModel.value
    if (avatarModel?.type !== 'live2d')
      return emptyLive2DExpressions

    return activeLive2DModelControls.value.expressions.filter(expression => isLive2DControlEnabled(
      avatarModel.config.controls,
      { kind: 'expression', id: expression.name },
    ))
  })
  const enabledLive2DMotions = computed<readonly Live2DMotionControl[]>(() => {
    const avatarModel = selectedAvatarModel.value
    if (avatarModel?.type !== 'live2d')
      return emptyLive2DMotions

    return activeLive2DModelControls.value.motions.filter(motion => isLive2DControlEnabled(
      avatarModel.config.controls,
      { kind: 'motion', id: motion.fileName },
    ))
  })

  function resolveDefaultAvatarModelId(card = activeCard.value) {
    const defaultAvatarModelId = card?.extensions.airi.defaultAvatarModelId
    if (!defaultAvatarModelId)
      return

    return card.extensions.airi.avatarModels.some(model => model.id === defaultAvatarModelId)
      ? defaultAvatarModelId
      : undefined
  }

  function resolveDefaultAvatarModel(card: AiriCard | undefined) {
    const defaultAvatarModelId = resolveDefaultAvatarModelId(card)
    if (!defaultAvatarModelId || !card)
      return undefined

    return card.extensions.airi.avatarModels.find(model => model.id === defaultAvatarModelId)
  }

  function useRuntimeModuleStores() {
    return {
      artistry: useArtistryStore(pinia),
      consciousness: useConsciousnessStore(pinia),
      speech: useSpeechStore(pinia),
      vision: useVisionStore(pinia),
    }
  }

  /**
   * Reads the global defaults of the modules.
   *
   * The module stores hold the defaults and nothing else. A character holds its own values on its card,
   * and {@link getModules} resolves the two. The activation of a character does not write the module stores.
   */
  function readModuleDefaults(): CardModuleDefaults {
    const { consciousness, vision, speech } = useRuntimeModuleStores()
    return {
      consciousness: { provider: consciousness.activeProvider, model: consciousness.activeModel },
      vision: { provider: vision.activeProvider, model: vision.activeModel },
      speech: { provider: speech.activeSpeechProvider, model: speech.activeSpeechModel, voice_id: speech.activeSpeechVoiceId },
    }
  }

  /** Writes the defaults. Speech goes through the leader command, so catalog invalidation precedes its saved voice. */
  async function writeModuleDefaults(modules: CardModuleDefaults) {
    const { consciousness, vision, speech } = useRuntimeModuleStores()
    // Provider changes synchronously clear dependent selections. Assign the
    // resolved model and voice afterwards, including empty values.
    consciousness.activeProvider = modules.consciousness.provider
    consciousness.activeModel = modules.consciousness.model
    // The vision store keeps a custom model name per selection. It does not clear that name when the provider changes.
    if (vision.activeProvider !== modules.vision.provider)
      vision.resetModelSelection()
    vision.activeProvider = modules.vision.provider
    vision.activeModel = modules.vision.model
    await speech.selectProviderModel(modules.speech.provider, modules.speech.model, modules.speech.voice_id)
  }

  /**
   * Moves the defaults of an earlier version into the module stores, one time.
   *
   * Call it in the synchronization leader before any read or write of the defaults.
   */
  async function migrateLegacyModuleDefaults() {
    // NOTICE:
    // Versions before this change kept the defaults in a `localStorage` snapshot. The module stores then held
    // the resolved selection of the active character, which can be a value of that character.
    // Without this step, the value of the active character becomes the default of every character.
    // See docs/ai/adr/2026-11-11-module-defaults-and-character-values.md, "Data of existing installations".
    // Remove this function when no supported version writes `airi-card-module-defaults`.
    //
    // Read the key at each call and keep no copy. Another window can complete the migration and remove the key.
    // A window with a copy from its start repeats the migration when it becomes the leader, and replaces
    // the defaults that the user changed after the first migration.
    // A runtime without `localStorage` has no data of an earlier version.
    const stored = getProfileSettingValue(LEGACY_MODULE_DEFAULTS_SETTING_KEY)
    if (stored == null)
      return
    // Remove the key before the write yields, so a second call in this window finds nothing.
    softDeleteProfileSetting(LEGACY_MODULE_DEFAULTS_SETTING_KEY)
    const serialized = typeof stored === 'string' ? stored : JSON.stringify(stored)
    const defaults = safeParse(legacyModuleDefaultsJsonSchema, serialized)
    // An unreadable snapshot gives no defaults to move. The module stores keep their values.
    if (defaults.success)
      await writeModuleDefaults(defaults.output)
  }

  /**
   * `source` feeds the `character_created` analytics event: `scratch` = built in
   * the creation dialog, `import` = ccv3 JSON upload, `duplicate` = cloned
   * from an existing card (profile switcher), `template` = created from the
   * character template on a device without characters, `migration` = created
   * by an import from another AI app. Required so a new call site
   * can't silently degrade creation attribution.
   *
   * A caller that must find the card also when its window closes before the answer gives the new id itself.
   */
  const addCard = async (card: AiriCard | Card | ccv3.CharacterCardV3, source: 'scratch' | 'import' | 'duplicate' | 'template' | 'migration', displayModelId?: string, newCardId = nanoid()) => {
    const newCard = newAiriCard(toRaw(card))
    cards.value.set(newCardId, newCard)

    if (displayModelId)
      await setCharacterDefaultAvatarModelFromDisplayModel(newCardId, displayModelId)

    // The first character of a device without characters becomes the active one, so the chat and the Stage can use it.
    if (!cards.value.has(activeCardId.value))
      await activateCard(newCardId)

    trackCharacterCreated({
      character_id: newCardId,
      character_type: 'card',
      source,
    })
    return newCardId
  }

  /**
   * Deletes a card. The card goes to the recycle bin of this device, and its chats, memories, and character state stay
   * hidden until the owner restores it or the recycle bin purges it. While all data is deleted, it waits, and then finds
   * no card.
   */
  const removeCard = (id: string) => withDataChange(async () => {
    const card = toRaw(cards.value.get(id))
    if (!card)
      return false
    // Keep the card before it leaves the map, so a failed write deletes nothing. A purge of an older record ends first.
    await withTrashItemLock('character', id, () =>
      trashRepo.put({ kind: 'character', itemId: id, name: card.name, deletedAt: Date.now(), payload: card }))
    // A device can have no character. The chat and the Stage then show that no character exists yet.
    const removed = cards.value.delete(id)
    if (!removed)
      return false
    if (starterSeed.value?.cardId === id)
      starterSeed.value = null

    // The active id is persisted independently from the card map. Reset it
    // before consumers observe a dangling runtime profile after deletion.
    if (activeCardId.value === id) {
      activeCardId.value = firstCardId()
      persistActiveCardId(activeCardId.value)
      selectedAvatarModelId.value = resolveDefaultAvatarModelId()
      await applyActiveCardSettings()
    }

    captureAnalyticsEvent('character_deleted', { character_id: id })
    return true
  })

  const updateCard = async (id: string, updates: AiriCard | Card | ccv3.CharacterCardV3, displayModelId?: string) => {
    const existingCard = toRaw(cards.value.get(id))
    if (!existingCard)
      return false

    const updatedCard = {
      ...existingCard,
      ...updates,
    }

    const card = newAiriCard(updatedCard)
    cards.value.set(id, card)
    let editedAvatarModelId: string | undefined
    if (displayModelId !== undefined)
      editedAvatarModelId = await setCharacterDefaultAvatarModelFromDisplayModel(id, displayModelId)

    if (id === activeCardId.value) {
      if (displayModelId !== undefined)
        selectedAvatarModelId.value = editedAvatarModelId
      await applyActiveCardSettings()
    }

    return true
  }

  /**
   * Calls `listener` with the id of a card that is about to go for good, so a store that keeps data per card drops it
   * with the card. The card store knows none of those stores; they depend on it, never the reverse.
   *
   * A card in the recycle bin keeps that data, so {@link removeCard} calls no listener. The purge of the recycle bin
   * awaits every listener. It runs in the synchronization leader, so only the listeners of the leader window are called.
   * The listeners are this window's memory and never replicate.
   *
   * @returns A function that removes the listener.
   */
  function onCardRemoval(listener: (cardId: string) => Promise<void> | void): () => void {
    cardRemovalListeners.add(listener)
    return () => cardRemovalListeners.delete(listener)
  }

  /** Runs the listeners of {@link onCardRemoval} for a card that goes for good. Leader-routed. */
  async function notifyCardRemoval(id: string) {
    await Promise.all(Array.from(cardRemovalListeners, listener => listener(id)))
  }

  const getCard = (id: string) => {
    return cards.value.get(id)
  }

  async function ensureAvatarModel(characterId: string, displayModelId: string) {
    const card = toRaw(cards.value.get(characterId))
    if (!card)
      return

    const existing = card.extensions.airi.avatarModels.find(model => model.displayModelId === displayModelId)
    if (existing)
      return existing.id

    const displayModel = await displayModels.getDisplayModel(displayModelId)
    if (!displayModel)
      return

    const avatarModel = createAvatarModelReference(displayModelId, displayModel.format)
    cards.value.set(characterId, {
      ...card,
      extensions: {
        ...card.extensions,
        airi: {
          ...card.extensions.airi,
          avatarModels: [...card.extensions.airi.avatarModels, avatarModel],
        },
      },
    })

    return avatarModel.id
  }

  function setCharacterDefaultAvatarModel(characterId: string, avatarModelId: string | undefined) {
    const card = toRaw(cards.value.get(characterId))
    if (!card)
      return false

    const avatarModel = avatarModelId
      ? card.extensions.airi.avatarModels.find(model => model.id === avatarModelId)
      : undefined
    if (avatarModelId && !avatarModel)
      return false

    cards.value.set(characterId, {
      ...card,
      extensions: {
        ...card.extensions,
        airi: {
          ...card.extensions.airi,
          defaultAvatarModelId: avatarModelId,
        },
      },
    })

    return true
  }

  async function setCharacterDefaultAvatarModelFromDisplayModel(characterId: string, displayModelId: string) {
    const avatarModelId = displayModelId
      ? await ensureAvatarModel(characterId, displayModelId)
      : undefined
    if (displayModelId && !avatarModelId)
      return

    setCharacterDefaultAvatarModel(characterId, avatarModelId)
    return avatarModelId
  }

  async function updateLive2DControlPolicy(characterId: string, avatarModelId: string, policy: Live2DControlPolicy) {
    const card = toRaw(cards.value.get(characterId))
    if (!card)
      return false

    const avatarModelIndex = card.extensions.airi.avatarModels.findIndex(model => model.id === avatarModelId)
    const avatarModel = card.extensions.airi.avatarModels[avatarModelIndex]
    if (!avatarModel || avatarModel.type !== 'live2d')
      return false

    const avatarModels = [...card.extensions.airi.avatarModels]
    avatarModels[avatarModelIndex] = {
      ...avatarModel,
      config: {
        ...avatarModel.config,
        controls: {
          disabledExpressions: [...policy.disabledExpressions],
          disabledMotions: [...policy.disabledMotions],
        },
      },
    }
    cards.value.set(characterId, {
      ...card,
      extensions: {
        ...card.extensions,
        airi: {
          ...card.extensions.airi,
          avatarModels,
        },
      },
    })

    return true
  }

  async function setActiveCardDefaultAvatarModel(displayModelId: string | undefined) {
    // A model belongs to a character. Without one, a picked model would show and then be lost.
    if (!activeCard.value)
      return false
    const avatarModelId = await setCharacterDefaultAvatarModelFromDisplayModel(activeCardId.value, displayModelId ?? '')
    if (displayModelId && !avatarModelId)
      return false

    return selectAvatarModel(avatarModelId)
  }

  /**
   * Removes the references to deleted Display Models from every Character and
   * selects an available default.
   *
   * Only the deleted IDs are removed. A synchronized card can reference a
   * Display Model that only another device stores. That reference must stay,
   * or the removal syncs to that device and deletes its link to the model.
   */
  async function removeDeletedAvatarModels(deletedDisplayModelIds: readonly string[], availableDisplayModelIds: readonly string[]) {
    const deleted = new Set(deletedDisplayModelIds)
    for (const [characterId, storedCard] of cards.value) {
      const card = toRaw(storedCard)
      const extension = card.extensions.airi
      const avatarModels = extension.avatarModels.filter(model => !deleted.has(model.displayModelId))
      if (avatarModels.length === extension.avatarModels.length)
        continue

      let defaultAvatarModelId = extension.defaultAvatarModelId
      if (defaultAvatarModelId && !avatarModels.some(model => model.id === defaultAvatarModelId)) {
        let fallback = avatarModels.find(model => model.displayModelId === BUILT_IN_DISPLAY_MODEL_ID) ?? avatarModels[0]
        if (!fallback) {
          for (const displayModelId of availableDisplayModelIds) {
            const displayModel = await displayModels.getDisplayModel(displayModelId)
            if (!displayModel)
              continue

            fallback = createAvatarModelReference(displayModel.id, displayModel.format)
            avatarModels.push(fallback)
            break
          }
        }
        defaultAvatarModelId = fallback?.id
      }

      cards.value.set(characterId, {
        ...card,
        extensions: {
          ...card.extensions,
          airi: { ...extension, avatarModels, defaultAvatarModelId },
        },
      })
    }

    if (!activeAvatarModels.value.some(model => model.id === selectedAvatarModelId.value)) {
      selectedAvatarModelId.value = resolveDefaultAvatarModelId()
      await applyActiveAvatarModel()
    }
  }

  // The display model store of each window reports the deletions that the window makes.
  // Call through the store, so the synchronized action runs in the leader.
  displayModels.onDisplayModelsDeleted(async (ids) => {
    await useAiriCardStore(pinia).removeDeletedAvatarModels(ids, displayModels.displayModels.map(model => model.id))
  })

  /** Clears matching selections from the defaults and from every card. */
  async function clearModuleProviders(modules: readonly CardProviderModule[], shouldClear: (providerId: string) => boolean) {
    await migrateLegacyModuleDefaults()
    const defaults = readModuleDefaults()
    for (const [id, storedCard] of cards.value) {
      const card = toRaw(storedCard)
      const extension = card.extensions.airi
      const next = clearModuleSelections(extension.modules, modules, shouldClear, defaults)
      if (next === extension.modules)
        continue
      cards.value.set(id, { ...card, extensions: { ...card.extensions, airi: { ...extension, modules: next } } })
    }

    const nextDefaults = clearModuleSelections(defaults, modules, shouldClear)
    if (nextDefaults !== defaults)
      await writeModuleDefaults(nextDefaults)
  }

  /** Clears a deleted provider from defaults and every card. */
  async function clearProviderSelections(providerId: string) {
    await clearModuleProviders(['consciousness', 'vision', 'speech'], id => id === providerId)
  }

  /** Clears vision and speech selections whose provider lost its settings in a reset. Consciousness stays unchanged. */
  async function clearUnavailableProviderSelections() {
    const providers = useProviderStore(pinia)
    await clearModuleProviders(['vision', 'speech'], id => !providers.isProviderAvailableWithoutConfiguration(id))
  }

  function resolveAiriExtension(card: Card | ccv3.CharacterCardV3): AiriExtension {
    // Get existing extension if available
    const existingExtension = ('data' in card
      ? card.data?.extensions?.airi
      : card.extensions?.airi) as AiriExtension

    // Create default modules config
    const defaultModules = {
      consciousness: { provider: '', model: '' },
      vision: { provider: '', model: '' },
      speech: { provider: '', model: '', voice_id: '' },
      artistry: {
        enabled: false,
        provider: '',
        model: '',
        promptPrefix: '',
        widgetInstruction: DEFAULT_ARTISTRY_WIDGET_SPAWNING_PROMPT,
        spawnMode: 'bg_widget' as const,
        options: undefined,
        autonomousEnabled: false,
        autonomousThreshold: 70,
        autonomousTarget: 'assistant' as const,
      },
    } as const

    // Return default if no extension exists
    if (!existingExtension) {
      return {
        contextWindow: -1,
        avatarModels: [],
        modules: defaultModules,
        agents: {},
      }
    }

    const avatarModels = existingExtension.avatarModels
      ? [...existingExtension.avatarModels]
      : []
    const defaultAvatarModelId = existingExtension.defaultAvatarModelId
    const hasDefaultAvatarModel = avatarModels.some(model => model.id === defaultAvatarModelId)
    const existingModules = { ...existingExtension.modules }
    Reflect.deleteProperty(existingModules, 'displayModelId')

    // Fill known fields without discarding settings owned by imported extensions.
    const { temperature: storedTemperature, ...extension } = existingExtension
    const temperature = normalizeTemperature(storedTemperature)
    return {
      ...extension,
      contextWindow: normalizeContextWindow(existingExtension.contextWindow),
      ...(temperature === undefined ? {} : { temperature }),
      ...(existingExtension.wakeWords === undefined ? {} : { wakeWords: parse(array(wakeWordSchema), existingExtension.wakeWords) }),
      avatarModels,
      defaultAvatarModelId: hasDefaultAvatarModel ? defaultAvatarModelId : undefined,
      modules: {
        ...existingModules,
        ...(existingExtension.modules?.performance === undefined ? {} : { performance: parse(PerformanceProfileSchema, existingExtension.modules.performance) }),
        consciousness: {
          ...existingExtension.modules?.consciousness,
          provider: existingExtension.modules?.consciousness?.provider ?? defaultModules.consciousness.provider,
          model: existingExtension.modules?.consciousness?.model ?? defaultModules.consciousness.model,
        },
        vision: {
          ...existingExtension.modules?.vision,
          provider: existingExtension.modules?.vision?.provider ?? defaultModules.vision.provider,
          model: existingExtension.modules?.vision?.model ?? defaultModules.vision.model,
        },
        speech: normalizeCardSpeech({
          ...existingExtension.modules?.speech,
          provider: existingExtension.modules?.speech?.provider ?? defaultModules.speech.provider,
          model: existingExtension.modules?.speech?.model ?? defaultModules.speech.model,
          voice_id: existingExtension.modules?.speech?.voice_id ?? defaultModules.speech.voice_id,
          pitch: existingExtension.modules?.speech?.pitch,
          rate: existingExtension.modules?.speech?.rate,
          ssml: existingExtension.modules?.speech?.ssml,
          language: existingExtension.modules?.speech?.language,
        }),
        vrm: existingExtension.modules?.vrm,
        live2d: existingExtension.modules?.live2d,
        activeBackgroundId: existingExtension.modules?.activeBackgroundId,
        artistry: {
          ...existingExtension.modules?.artistry,
          enabled: existingExtension.modules?.artistry?.enabled ?? (existingExtension as any).artistry?.enabled ?? defaultModules.artistry.enabled,
          provider: existingExtension.modules?.artistry?.provider ?? (existingExtension as any).artistry?.provider ?? defaultModules.artistry.provider,
          model: existingExtension.modules?.artistry?.model ?? (existingExtension as any).artistry?.model ?? defaultModules.artistry.model,
          promptPrefix: existingExtension.modules?.artistry?.promptPrefix ?? (existingExtension as any).artistry?.promptPrefix ?? (existingExtension as any).artistry?.prompt_prefix ?? defaultModules.artistry.promptPrefix,
          workflowId: existingExtension.modules?.artistry?.workflowId ?? (existingExtension as any).artistry?.workflowId ?? (existingExtension as any).artistry?.remixId,
          widgetInstruction: existingExtension.modules?.artistry?.widgetInstruction ?? (existingExtension as any).artistry?.widgetInstruction ?? defaultModules.artistry.widgetInstruction,
          spawnMode: existingExtension.modules?.artistry?.spawnMode ?? (existingExtension as any).artistry?.spawnMode ?? defaultModules.artistry.spawnMode,
          options: existingExtension.modules?.artistry?.options ?? (existingExtension as any).artistry?.options ?? defaultModules.artistry.options,
          autonomousEnabled: existingExtension.modules?.artistry?.autonomousEnabled ?? (existingExtension as any).artistry?.autonomousEnabled ?? defaultModules.artistry.autonomousEnabled,
          autonomousThreshold: existingExtension.modules?.artistry?.autonomousThreshold ?? (existingExtension as any).artistry?.autonomousThreshold ?? defaultModules.artistry.autonomousThreshold,
          autonomousTarget: existingExtension.modules?.artistry?.autonomousTarget ?? (existingExtension as any).artistry?.autonomousTarget ?? defaultModules.artistry.autonomousTarget,
        },
      },
      agents: existingExtension.agents ?? {},
    }
  }

  function newAiriCard(card: Card | ccv3.CharacterCardV3): AiriCard {
    // Handle ccv3 format if needed
    if ('data' in card) {
      const ccv3Card = card as ccv3.CharacterCardV3
      return {
        name: ccv3Card.data.name,
        version: ccv3Card.data.character_version ?? '1.0.0',
        description: ccv3Card.data.description ?? '',
        creator: ccv3Card.data.creator ?? '',
        notes: ccv3Card.data.creator_notes ?? '',
        notesMultilingual: ccv3Card.data.creator_notes_multilingual,
        personality: ccv3Card.data.personality ?? '',
        scenario: ccv3Card.data.scenario ?? '',
        greetings: [
          ccv3Card.data.first_mes,
          ...(ccv3Card.data.alternate_greetings ?? []),
        ],
        greetingsGroupOnly: ccv3Card.data.group_only_greetings ?? [],
        systemPrompt: ccv3Card.data.system_prompt ?? '',
        postHistoryInstructions: ccv3Card.data.post_history_instructions ?? '',
        messageExample: ccv3Card.data.mes_example
          ? ccv3Card.data.mes_example
              .split('<START>\n')
              .filter(Boolean)
              .map(example => example.split('\n')
                .map((line) => {
                  if (line.startsWith('{{char}}:') || line.startsWith('{{user}}:'))
                    return line as `{{char}}: ${string}` | `{{user}}: ${string}`
                  throw new Error(`Invalid message example format: ${line}`)
                }))
          : [],
        tags: ccv3Card.data.tags ?? [],
        extensions: {
          ...ccv3Card.data.extensions,
          airi: resolveAiriExtension(ccv3Card),
        },
      }
    }

    return {
      ...card,
      extensions: {
        ...card.extensions,
        airi: resolveAiriExtension(card),
      },
    }
  }

  /**
   * The starter template in the current language, bundled with the app. A device
   * without cards creates its first card from it.
   */
  const builtInCard = computed(() => newAiriCard({
    name: 'Iru',
    version: '1.0.0',
    description: t('base.prompt.prefix'),
    extensions: {
      airi: {
        // Every device ships the preset model, so this reference is part of the
        // built-in content. An unedited legacy built-in card then sends no avatar fields.
        defaultAvatarModelId: 'default-live2d-avatar-model',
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
        }],
        modules: {
          consciousness: { provider: '', model: '' },
          speech: { provider: '', model: '', voice_id: '' },
          vision: { provider: '', model: '' },
        },
        agents: {},
      },
    },
  }))

  /** The card that a missing or deleted selection falls back to. */
  function firstCardId() {
    return cards.value.keys().next().value ?? ''
  }

  /**
   * Creates a card from the bundled starter template and selects it. The caller
   * applies the settings of the card. Only the synchronization leader calls it.
   */
  function seedStarterCard() {
    const cardId = nanoid()
    const card = structuredClone(toRaw(builtInCard.value))
    cards.value.set(cardId, card)
    starterSeed.value = { cardId, fields: storedFieldsOf(card) }
    starterCreated.value = true
    activeCardId.value = cardId
    persistActiveCardId(cardId)
    return cardId
  }

  /** The starter card of this device while the user has not edited it. */
  function uneditedStarterSeed() {
    const seed = starterSeed.value
    if (!seed)
      return
    const card = cards.value.get(seed.cardId)
    if (card && isEqual(storedFieldsOf(card), seed.fields))
      return seed

    // An edited or deleted starter card is an ordinary card. The record has no further use.
    starterSeed.value = null
  }

  /**
   * Whether the user talked to the card or it remembers anything. The stores of chats and memory import this store, so
   * read their records directly.
   */
  async function isCardUsed(cardId: string) {
    if ((await memoryRepo.list()).some(entry => entry.persona === cardId))
      return true
    const sessions = (await chatSessionsRepo.getIndex(PROFILE_CHAT_SCOPE_ID))?.characters[cardId]?.sessions ?? {}
    for (const sessionId of Object.keys(sessions)) {
      if ((await chatSessionsRepo.getSessionMessages(sessionId))?.some(message => message.role === 'user'))
        return true
    }
    return false
  }

  /**
   * Replaces the starter card with the starter template in the current language, while the user has not edited it or
   * talked to it. Then the card never changes under a user who already uses it.
   *
   * Onboarding calls it at the first start and when the user selects a language.
   *
   * @returns `true` when the content of the starter card changed.
   */
  async function refreshStarterCard() {
    const seed = uneditedStarterSeed()
    if (!seed || await isCardUsed(seed.cardId))
      return false
    // The user can edit or delete the card while its records load.
    if (uneditedStarterSeed()?.cardId !== seed.cardId)
      return false

    const template = structuredClone(toRaw(builtInCard.value))
    const fields = storedFieldsOf(template)
    if (isEqual(fields, seed.fields))
      return false

    cards.value.set(seed.cardId, template)
    starterSeed.value = { cardId: seed.cardId, fields }
    if (activeCardId.value === seed.cardId)
      await activateCard(seed.cardId)
    return true
  }

  /**
   * Creates a character from the starter template in the current language and activates it when the device has no
   * active character. A device without characters offers it, for example after the user deleted every character.
   *
   * @returns The id of the new card.
   */
  async function createCharacterFromTemplate() {
    return addCard(structuredClone(toRaw(builtInCard.value)), 'template')
  }

  /**
   * Brings back a card from the recycle bin of this device, with the same id. Its chats and memories show again,
   * because they stayed in their stores.
   *
   * @returns `false` when the recycle bin has no such card.
   */
  async function restoreCardFromTrash(id: string) {
    const item = await trashRepo.get('character', id)
    if (!item)
      return false

    if (!cards.value.has(id))
      cards.value.set(id, newAiriCard(item.payload))
    await trashRepo.remove('character', id)
    // A device without characters takes the restored card as its active character, with its settings.
    if (!cards.value.has(activeCardId.value))
      await activateCard(id)
    return true
  }

  // NOTICE:
  // The stored legacy built-in card is a copy of the built-in ReLU card.
  // Give it the name and the description of Iru, except the parts that the user edited.
  // Source: https://github.com/moeru-ai/airi/pull/3287
  // Removal condition: two stable releases after the release in which every locale names Iru.
  /**
   * Runs in the leader at the end of `initialize`. A second call changes nothing.
   */
  async function migratePreIruCard() {
    const description = cards.value.get(LEGACY_BUILT_IN_CARD_ID)?.description ?? ''
    const builtInDescription = preIruBuiltInDescriptionHashes.has(await sha256Hex(description))
    // The card can change during the digest. Read it again, so the write keeps that change.
    const card = toRaw(cards.value.get(LEGACY_BUILT_IN_CARD_ID))
    if (!card)
      return

    const renamed = card.name === 'ReLU'
    const describedBuiltIn = builtInDescription && (card.description ?? '') === description
    if (!renamed && !describedBuiltIn)
      return

    cards.value.set(LEGACY_BUILT_IN_CARD_ID, {
      ...card,
      name: renamed ? builtInCard.value.name : card.name,
      description: describedBuiltIn ? builtInCard.value.description : card.description,
    })
  }
  /** Applies local defaults and the initial card in the synchronization leader. */
  async function initialize() {
    // This synchronized action executes in the leader. Each window calls it,
    // but only the first call migrates stored data and applies the active card.
    if (initialized)
      return

    initialized = true
    // The leader must hold the module stores. A follower window sends its selections and
    // action requests to the leader, and a request for a store that the leader lacks fails.
    useRuntimeModuleStores()
    await migrateLegacyModuleDefaults()
    // NOTICE:
    // Cards saved before Avatar Models store their model in `modules.displayModelId`.
    // Normalization deletes it, so move it into an Avatar Model reference first.
    // Source: PR #2458 replaced `modules.displayModelId` with `avatarModels`.
    // Removal condition: one stable release after the first stable release with PR #2458.
    const legacyDisplayModelIds = new Map<string, string>()
    for (const [id, card] of cards.value) {
      const legacyDisplayModelId = legacyDisplayModelIdOf(toRaw(card))
      // The built-in card keeps its built-in reference for the bundled preset.
      // The backfill below adds it, so an unedited built-in card syncs no fields.
      if (legacyDisplayModelId && (id !== LEGACY_BUILT_IN_CARD_ID || legacyDisplayModelId !== BUILT_IN_DISPLAY_MODEL_ID))
        legacyDisplayModelIds.set(id, legacyDisplayModelId)

      const normalizedCard = newAiriCard(toRaw(card))
      cards.value.set(id, normalizedCard)
    }
    // A model that this device does not store gives no reference. The Stage then
    // asks the user to select a model.
    for (const [id, displayModelId] of legacyDisplayModelIds)
      await setCharacterDefaultAvatarModelFromDisplayModel(id, displayModelId)

    const retiredSelections = new Set(retiredProviderIds)
    for (const provider of Object.values(useProviderConfigStore().providers)) {
      if (retiredProviderIds.has(provider.definitionId))
        retiredSelections.add(provider.id)
    }
    // Clear retired instance references before their records disappear. Other card fields remain device-local.
    for (const card of cards.value.values()) {
      for (const module of ['consciousness', 'vision', 'speech'] as const) {
        const selection = card.extensions.airi.modules[module]
        if (!retiredSelections.has(selection.provider))
          continue
        selection.provider = ''
        selection.model = ''
        if (module === 'speech')
          card.extensions.airi.modules.speech.voice_id = ''
      }
    }
    // The module stores hold the defaults, so this also clears a retired provider that the migration above moved in.
    await initializeModules()

    // A new device, or a device after a data reset, has no cards and never created a starter card.
    // A user who deleted every card keeps a device without characters.
    // Onboarding then gives the card the text of the user's language. See `refreshStarterCard`.
    if (cards.value.size === 0 && !starterCreated.value)
      seedStarterCard()
    else if (cards.value.size > 0)
      starterCreated.value = true

    // The active id and card map are persisted separately. Older versions
    // could delete the selected card without repairing its stored id.
    if (!cards.value.has(activeCardId.value))
      activeCardId.value = firstCardId()
    persistActiveCardId(activeCardId.value)

    // NOTICE:
    // The built-in card stored before PR #2458 has no Avatar Model. Give it the
    // bundled preset when the migration above found no model for it.
    // Removal condition: the same as the migration above.
    const defaultCard = toRaw(cards.value.get(LEGACY_BUILT_IN_CARD_ID))
    if (defaultCard && defaultCard.extensions.airi.avatarModels.length === 0) {
      cards.value.set(LEGACY_BUILT_IN_CARD_ID, {
        ...defaultCard,
        extensions: {
          ...defaultCard.extensions,
          airi: {
            ...defaultCard.extensions.airi,
            defaultAvatarModelId: builtInCard.value.extensions.airi.defaultAvatarModelId,
            avatarModels: structuredClone(toRaw(builtInCard.value.extensions.airi.avatarModels)),
          },
        },
      })
    }

    // NOTICE:
    // Up to v0.12.0-beta.5 the Stage model was also stored in `settings/stage/model`.
    // PR #2458 stopped reading it, so an upgrade showed the bundled preset.
    // Move it once, only into a card that shows the bundled preset.
    // Removal condition: the same as the migration above.
    const legacyStageModelId = getProfileSettingValue<string>(LEGACY_STAGE_MODEL_SETTING_KEY)
    if (legacyStageModelId) {
      const card = toRaw(cards.value.get(activeCardId.value))
      const cardDefaultAvatarModelId = card?.extensions.airi.defaultAvatarModelId
      const cardDisplayModelId = card?.extensions.airi.avatarModels.find(model => model.id === cardDefaultAvatarModelId)?.displayModelId
      if (legacyStageModelId !== BUILT_IN_DISPLAY_MODEL_ID && (!cardDisplayModelId || cardDisplayModelId === BUILT_IN_DISPLAY_MODEL_ID))
        await setCharacterDefaultAvatarModelFromDisplayModel(activeCardId.value, legacyStageModelId)
      // A model that this device does not store gives no reference, as above.
      // Remove the key in all cases, so that the migration runs only once.
      softDeleteProfileSetting(LEGACY_STAGE_MODEL_SETTING_KEY)
    }

    if (!activeAvatarModels.value.some(model => model.id === selectedAvatarModelId.value))
      selectedAvatarModelId.value = resolveDefaultAvatarModelId()

    await applyActiveCardSettings()

    await migratePreIruCard()

    ready.value = true
  }

  /**
   * Selects a card and applies its module settings in the synchronization
   * leader. Replicated state snapshots never invoke this command.
   */
  async function activateCard(id: string) {
    if (!cards.value.has(id))
      return false

    activeCardId.value = id
    persistActiveCardId(id)
    selectedAvatarModelId.value = resolveDefaultAvatarModelId()
    await applyActiveCardSettings()
    return true
  }

  async function selectAvatarModel(id: string | undefined) {
    if (id && !activeAvatarModels.value.some(model => model.id === id))
      return false

    selectedAvatarModelId.value = id
    await applyActiveAvatarModel()
    return true
  }

  async function applyActiveAvatarModel() {
    // The stage model store loads the model, downloads it from the account when needed, and
    // reports a model that this device cannot load. The card keeps its reference in every case,
    // so a synchronized card still shows its model on the device that stores it.
    useSettingsStageModel(pinia).stageModelSelected = selectedAvatarModel.value?.displayModelId ?? ''
    await loadActiveLive2DModelControls()
  }

  async function inspectAndCacheLive2DControls(displayModelId: string): Promise<Live2DModelControls> {
    const cached = live2DControlsByDisplayModelId.get(displayModelId)
    if (cached)
      return cached

    const inFlight = pendingLive2DControlLoads.get(displayModelId)
    if (inFlight)
      return inFlight

    const task = (async () => {
      try {
        const displayModel = await displayModels.getDisplayModel(displayModelId)
        if (!displayModel)
          return emptyLive2DModelControls

        let archive: Blob
        if (displayModel.type === 'file') {
          archive = displayModel.file
        }
        else {
          const response = await fetch(displayModel.url)
          if (!response.ok)
            throw new Error(`Failed to load the Live2D archive (${response.status} ${response.statusText}).`)
          archive = await response.blob()
        }

        const controls = await inspectLive2DModelControls(archive)
        live2DControlsByDisplayModelId.set(displayModelId, controls)
        return controls
      }
      catch (error) {
        console.warn('[AiriCard] Failed to inspect Live2D controls.', errorMessageFrom(error))
        return emptyLive2DModelControls
      }
      finally {
        pendingLive2DControlLoads.delete(displayModelId)
      }
    })()

    pendingLive2DControlLoads.set(displayModelId, task)
    return task
  }

  async function loadActiveLive2DModelControls() {
    const generation = ++live2DControlLoadGeneration
    activeLive2DModelControls.value = emptyLive2DModelControls

    const avatarModel = selectedAvatarModel.value
    if (avatarModel?.type !== 'live2d')
      return

    const controls = await inspectAndCacheLive2DControls(avatarModel.displayModelId)
    if (generation === live2DControlLoadGeneration)
      activeLive2DModelControls.value = controls
  }

  /**
   * Ensures Live2D controls are inspected and cached for the named character's
   * avatar model so non-stage turns (for example wake word, Discord, or another
   * window) still receive ACT expression and motion instructions.
   */
  async function ensureLive2DModelControlsForCharacter(characterId: string) {
    const card = cards.value.get(characterId)
    const avatarModel = characterId === activeCardId.value
      ? selectedAvatarModel.value
      : resolveDefaultAvatarModel(card)
    if (avatarModel?.type !== 'live2d')
      return

    const controls = await inspectAndCacheLive2DControls(avatarModel.displayModelId)
    if (characterId === activeCardId.value && selectedAvatarModel.value?.id === avatarModel.id)
      activeLive2DModelControls.value = controls
  }

  /**
   * Resolves the modules of the named character without changing the character selected by any window.
   *
   * Each module resolves when the caller reads it, and reads only its own module store.
   * A chat turn reads `consciousness` in a window that has no speech store, and the speech store needs a component setup to start.
   */
  function getModules(characterId: string): CardModuleDefaults & Pick<AiriExtension['modules'], 'performance'> {
    const card = cards.value.get(characterId)
    if (!card)
      throw new Error('The session character is unavailable')
    const modules = card.extensions.airi.modules
    return {
      get consciousness() {
        const store = useConsciousnessStore(pinia)
        return resolveChatModule(modules.consciousness, { provider: store.activeProvider, model: store.activeModel })
      },
      get vision() {
        const store = useVisionStore(pinia)
        return resolveChatModule(modules.vision, { provider: store.activeProvider, model: store.activeModel })
      },
      get speech() {
        const store = useSpeechStore(pinia)
        return resolveSpeechModule(modules.speech, { provider: store.activeSpeechProvider, model: store.activeSpeechModel, voice_id: store.activeSpeechVoiceId })
      },
      performance: modules.performance,
    }
  }

  function resolveChatModule(own: CardModuleDefaults['consciousness'], fallback: CardModuleDefaults['consciousness']): CardModuleDefaults['consciousness'] {
    const selection = resolveModuleSelection(own, fallback)
    // Retired hosted selections never instantiate a removed provider. Other card overrides stay intact.
    return retiredProviderIds.has(selection.provider) ? { ...fallback } : selection
  }

  function resolveSpeechModule(own: AiriExtension['modules']['speech'], fallback: CardModuleDefaults['speech']): CardModuleDefaults['speech'] {
    const selection = resolveModuleSelection(own, fallback)
    if (retiredProviderIds.has(selection.provider))
      return { ...fallback }

    // A voice belongs to one provider and model, so the default voice applies only to the default provider and model.
    const inheritsVoice = selection.provider === fallback.provider && selection.model === fallback.model
    return { ...selection, voice_id: own.voice_id || (inheritsVoice ? fallback.voice_id : '') }
  }

  function resolveModules(modules: AiriExtension['modules'], defaults: CardModuleDefaults): CardModuleDefaults {
    return {
      consciousness: resolveChatModule(modules.consciousness, defaults.consciousness),
      vision: resolveChatModule(modules.vision, defaults.vision),
      speech: resolveSpeechModule(modules.speech, defaults.speech),
    }
  }

  /**
   * The module selections of every character, resolved against the defaults, by character id.
   * A chat session resolves its own character through `getModules`, so a provider can be in use without the active card.
   * The settings home reads it to find the providers in use, and the characters that cannot speak.
   */
  const characterModules = computed<ReadonlyMap<string, CardModuleDefaults>>(() => {
    const defaults = readModuleDefaults()
    return new Map([...cards.value].map(([id, card]) => [id, resolveModules(card.extensions.airi.modules, defaults)]))
  })

  /** The persona of a character, for a reply that can neither show a widget nor move the stage. */
  function getPersona(characterId: string) {
    const card = cards.value.get(characterId)
    return card ? resolvePersona(card) : ''
  }

  function getSystemPrompt(characterId: string) {
    const card = cards.value.get(characterId)
    if (!card)
      return resolveSystemPrompt(undefined, emptyLive2DExpressions, emptyLive2DMotions)

    if (characterId === activeCardId.value)
      return resolveSystemPrompt(card, enabledLive2DExpressions.value, enabledLive2DMotions.value)

    const avatarModel = resolveDefaultAvatarModel(card)
    if (avatarModel?.type !== 'live2d')
      return resolveSystemPrompt(card, emptyLive2DExpressions, emptyLive2DMotions)

    const controls = live2DControlsByDisplayModelId.get(avatarModel.displayModelId)
    if (!controls)
      return resolveSystemPrompt(card, emptyLive2DExpressions, emptyLive2DMotions)

    const expressions = controls.expressions.filter(expression => isLive2DControlEnabled(
      avatarModel.config.controls,
      { kind: 'expression', id: expression.name },
    ))
    const motions = controls.motions.filter(motion => isLive2DControlEnabled(
      avatarModel.config.controls,
      { kind: 'motion', id: motion.fileName },
    ))
    return resolveSystemPrompt(card, expressions, motions)
  }

  /**
   * Applies the parts of the active card that a window-wide store still holds: the display model and artistry.
   * It does not write the consciousness, vision, and speech stores. They hold the global defaults.
   */
  async function applyActiveCardSettings(newCard = activeCard.value) {
    const artistry = useArtistryStore(pinia)

    artistry.resetToGlobal()

    // Without a character, the Stage shows no model. A model from a deleted character must not stay.
    if (!newCard) {
      selectedAvatarModelId.value = undefined
      await applyActiveAvatarModel()
      return
    }

    // TODO: Minecraft Agent, etc
    const extension = resolveAiriExtension(newCard)
    if (!extension)
      return

    await applyActiveAvatarModel()

    if (extension.modules?.artistry) {
      const selection = resolveModuleSelection({
        provider: extension.modules.artistry.provider ?? '',
        model: extension.modules.artistry.model ?? '',
      }, { provider: artistry.globalProvider, model: artistry.globalModel })
      artistry.activeProvider = selection.provider
      artistry.activeModel = selection.model
      if (selection.provider !== artistry.globalProvider)
        artistry.providerOptions = undefined
      if (extension.modules.artistry.promptPrefix)
        artistry.defaultPromptPrefix = extension.modules.artistry.promptPrefix
      if (extension.modules.artistry.options)
        artistry.providerOptions = extension.modules.artistry.options
    }
  }

  function resetState() {
    initialized = false
    ready.value = false
    softDeleteProfileSetting(LEGACY_MODULE_DEFAULTS_SETTING_KEY)
    cards.reset()
    activeCardId.value = ''
    selectedAvatarModelId.value = undefined
    activeLive2DModelControls.value = emptyLive2DModelControls
    live2DControlsByDisplayModelId.clear()
    pendingLive2DControlLoads.clear()
    clearPersistedActiveCardId()
    starterSeed.value = null
    // A data reset starts the profile over, so the next start creates the first character again.
    starterCreated.value = false
  }

  return {
    cards,
    /** The global defaults of the modules, read from the module stores. */
    moduleDefaults: computed(readModuleDefaults),
    characterModules,
    activeCard,
    activeCardId,
    builtInCard,
    ready,
    selectedAvatarModel,
    selectedAvatarModelId,
    activeLive2DModelControls,
    addCard,
    removeCard,
    onCardRemoval,
    notifyCardRemoval,
    updateCard,
    restoreCardFromTrash,
    refreshStarterCard,
    createCharacterFromTemplate,
    setActiveCardDefaultAvatarModel,
    removeDeletedAvatarModels,
    getCard,
    getModules,
    getPersona,
    getSystemPrompt,
    ensureLive2DModelControlsForCharacter,
    resetState,
    selectAvatarModel,
    updateLive2DControlPolicy,
    initialize,
    activateCard,
    clearProviderSelections,
    clearUnavailableProviderSelections,

    systemPrompt: computed(() => resolveSystemPrompt(
      activeCard.value,
      enabledLive2DExpressions.value,
      enabledLive2DMotions.value,
    )),
  }
}, {
  synced: {
    actions: [
      'activateCard',
      'addCard',
      'initialize',
      'clearProviderSelections',
      'clearUnavailableProviderSelections',
      'removeCard',
      // The listeners live in the leader.
      'notifyCardRemoval',
      'selectAvatarModel',
      'setActiveCardDefaultAvatarModel',
      'removeDeletedAvatarModels',
      'updateCard',
      'restoreCardFromTrash',
      'refreshStarterCard',
      'createCharacterFromTemplate',
      'updateLive2DControlPolicy',
    ],
    state: true,
  },
})
