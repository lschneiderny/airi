import type { PcmBlock } from '@proj-airi/pipelines-audio'
import type { SpeechProvider } from '@proj-airi/provider-inference'

import { createOpenAICompatibleProvider } from '@proj-airi/provider-inference'
import { speech as speechModel } from '@xsai/audio'
import { cloneDeep } from 'es-toolkit'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick, watch } from 'vue'

import { useProviderConfigStore } from '../providers/config'
import { useProviderStore } from '../providers/provider'
import { speechFieldsKeyOf, speechFieldStatus, toSignedPercent, useSpeechStore } from './speech'

const i18nState = vi.hoisted(() => ({
  locale: { value: 'en-US' },
}))

vi.mock('vue-i18n', () => ({
  useI18n: () => ({
    locale: i18nState.locale,
    t: (_key: string, fallback?: string) => fallback ?? _key,
  }),
}))

describe('speech store helpers', () => {
  beforeEach(() => {
    i18nState.locale.value = 'en-US'
    setActivePinia(createPinia())
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('formats positive percentages with a plus sign', () => {
    expect(toSignedPercent(25)).toBe('+25%')
  })

  it('formats negative percentages without a double minus', () => {
    expect(toSignedPercent(-20)).toBe('-20%')
    expect(toSignedPercent(-20)).not.toContain('--')
  })

  it('formats zero as 0%', () => {
    expect(toSignedPercent(0)).toBe('0%')
  })

  it('synthesizes with plain providers and forwards typed extra provider options', async () => {
    const audio = new Uint8Array([1, 2, 3])
    const fetch = vi.fn(async () => new Response(audio))
    vi.stubGlobal('fetch', fetch)
    const plain: SpeechProvider = {
      speech: model => speechModel({ baseURL: 'https://speech.example.test/v1/', model }),
    }
    const withOptions = {
      speech: vi.fn((model: string, options?: Record<string, unknown>) => speechModel({
        baseURL: 'https://speech.example.test/v1/',
        extraBody: options,
        model,
      })),
    }
    const speech = useSpeechStore()

    expect(new Uint8Array(await speech.speech(plain, 'model', 'Hello', 'voice'))).toEqual(audio)
    expect(new Uint8Array(await speech.speech(withOptions, 'model', 'Hello', 'voice', { region: 'eastasia' }))).toEqual(audio)
    expect(withOptions.speech).toHaveBeenCalledWith('model', { region: 'eastasia' })
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  // ROOT CAUSE:
  //
  // The speech store watched its model-list projection even when no UI used
  // that projection. Each synced provider snapshot invalidated the projection.
  // The watcher then called getModelsForProvider twice when the cache was empty.
  //
  // We fixed this by keeping model selection behind explicit operations. A UI
  // consumer can still read providerModels when it needs the cached catalog.
  it('does not query the model cache when only provider state changes', async () => {
    const providersStore = useProviderStore()
    vi.spyOn(providersStore, 'listProviderVoices').mockResolvedValue([])
    const speechStore = useSpeechStore()
    speechStore.activeSpeechProvider = 'microsoft-speech'
    await nextTick()

    let modelQueries = 0
    providersStore.$onAction(({ name }) => {
      if (name === 'getModelsForProvider')
        modelQueries += 1
    })

    providersStore.providerRuntimeState = {}
    await nextTick()

    expect(modelQueries).toBe(0)
  })

  // ROOT CAUSE:
  //
  // A synced snapshot replaced the empty voice catalog with another empty
  // object. The voice watcher then assigned undefined to an undefined ref.
  // refManualReset reported that no-op assignment as another Pinia mutation.
  //
  // Catalog refreshes now stay outside the speech settings snapshot. They
  // must not publish settings when no selected voice needs an update.
  it('does not publish a second mutation for an unresolved voice', async () => {
    const providersStore = useProviderStore()
    vi.spyOn(providersStore, 'listProviderVoices').mockResolvedValue([])
    const speechStore = useSpeechStore()
    speechStore.activeSpeechProvider = 'microsoft-speech'
    speechStore.activeSpeechVoiceId = 'missing-voice'
    speechStore.activeSpeechVoice = undefined
    await speechStore.loadVoicesForProvider('microsoft-speech')
    await nextTick()
    // The startup watcher now enters through the deferred public action.
    await vi.waitFor(() => expect(speechStore.isLoadingSpeechProviderVoices).toBe(false))

    let mutations = 0
    speechStore.$subscribe(() => mutations += 1, { flush: 'sync' })

    await speechStore.loadVoicesForProvider('microsoft-speech')
    await nextTick()

    expect(mutations).toBe(0)
  })

  // ROOT CAUSE:
  //
  // Synced stores arrive in separate snapshots. The speech store can receive
  // its selected provider before the matching provider configuration snapshot.
  // A metadata watcher treated this temporary state as provider deletion and
  // replaced the synchronized selection with speech-noop.
  //
  // We fixed this by keeping provider selection command-driven. A provider
  // configuration snapshot no longer edits the speech module selection.
  it('keeps the selected provider while provider snapshots are incomplete', async () => {
    const providersStore = useProviderStore()
    const providerConfigStore = useProviderConfigStore()
    vi.spyOn(providersStore, 'listProviderVoices').mockResolvedValue([])
    const speechStore = useSpeechStore()
    const providerId = 'openai-compatible-audio-speech'
    const listed = new Promise<void>((resolve) => {
      const stop = watch(() => providersStore.configuredSpeechProvidersMetadata, (providers) => {
        if (providers.some(provider => provider.id === providerId)) {
          stop()
          resolve()
        }
      })
    })
    await providersStore.initializeProvider(providerId)
    await providersStore.forceProviderConfigured(providerId)
    await listed
    speechStore.activeSpeechProvider = providerId
    speechStore.activeSpeechModel = 'tts-1'
    expect(providersStore.configuredSpeechProvidersMetadata.map(provider => provider.id)).toContain(providerId)

    providersStore.providerRuntimeState = {}
    providerConfigStore.providers = {}
    expect(providersStore.configuredSpeechProvidersMetadata.map(provider => provider.id)).not.toContain(providerId)

    expect(speechStore.activeSpeechProvider).toBe(providerId)
    expect(speechStore.activeSpeechModel).toBe('tts-1')
  })

  /**
   * @example
   * speechStore.resolveSpeechInput({ text, voice, providerConfig: { voice: 'plain' } })
   */
  it('leaves speech input unchanged by default', () => {
    const speechStore = useSpeechStore()
    const voice = {
      id: 'plain-voice',
      name: 'Plain Voice',
      provider: 'openai-compatible-audio-speech',
      languages: [{ code: 'en-US', title: 'English' }],
    }

    const request = speechStore.resolveSpeechInput({
      text: 'hello',
      voice,
      providerConfig: { voice: 'plain-voice' },
    })

    expect(request.input).toBe('hello')
    expect(request.providerConfig).toEqual({ voice: 'plain-voice' })
  })

  it('applies configured pitch through SSML when supported', () => {
    const speechStore = useSpeechStore()
    const voice = {
      id: 'voice-1',
      name: 'Voice 1',
      provider: 'microsoft-speech',
      languages: [{ code: 'en-US', title: 'English' }],
      gender: 'neutral',
    }

    const request = speechStore.resolveSpeechInput({
      text: 'hello',
      voice,
      providerConfig: { pitch: 20 },
      forceSSML: true,
      supportsSSML: true,
    })

    expect(request.input).toContain('<prosody')
    expect(request.input).toContain('pitch="+20%"')
  })

  /**
   * @example
   * speechStore.resolveSpeechInput({ text, voice, forceSSML: true, supportsSSML: false })
   */
  it('keeps speech input plain when its provider does not support SSML', () => {
    const speechStore = useSpeechStore()
    const voice = {
      id: 'voice-1',
      name: 'Voice 1',
      provider: 'microsoft-speech',
      languages: [{ code: 'en-US', title: 'English' }],
      gender: 'neutral',
    }

    const request = speechStore.resolveSpeechInput({
      text: 'hello',
      voice,
      providerConfig: { pitch: 0 },
      forceSSML: true,
      supportsSSML: false,
    })

    expect(request.input).toBe('hello')
    expect(request.input).not.toContain('<speak')
  })
})

describe('single model speech providers', () => {
  // Selecting a provider makes the speech store load its voices. Without a stub
  // the VOICEVOX entries reach for a real engine on localhost. The rejection
  // then logs after the file finishes, and the run fails on a teardown race.
  beforeEach(() => {
    setActivePinia(createPinia())
    vi.stubGlobal('fetch', async () => Response.json([]))
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  // https://github.com/moeru-ai/airi/issues/2166
  it('selects the only published model, so the provider is not left unconfigured — Issue #2166', async () => {
    // `settings/modules/speech.vue` clears `activeSpeechModel` on every provider
    // switch. Without the seeding below, a provider that publishes one model
    // keeps an empty model, `configured` stays false, and the stage never
    // speaks until the user opens the dropdown and picks that one entry.
    const providersStore = useProviderStore()
    const speechStore = useSpeechStore()
    speechStore.activeSpeechProvider = 'voicevox'
    speechStore.activeSpeechModel = ''
    await providersStore.initializeProvider('voicevox')
    providersStore.providerRuntimeState.voicevox.models = [
      { id: 'default', name: 'VOICEVOX', provider: 'voicevox' },
    ]

    speechStore.ensureActiveSpeechModel()

    expect(speechStore.activeSpeechModel).toBe('default')
  })

  // https://github.com/moeru-ai/airi/pull/2490#discussion_r3967236129
  // ROOT CAUSE: Single-model defaults overwrote explicit names from the manual field.
  it('preserves a manually entered model through selection and catalog loading', async () => {
    const providers = useProviderStore()
    await providers.initializeProvider('openai-compatible-audio-speech')
    providers.providerRuntimeState['openai-compatible-audio-speech'].models = [
      { id: 'discovered', name: 'Discovered', provider: 'openai-compatible-audio-speech' },
    ]
    const speech = useSpeechStore()
    await speech.selectProviderModel('openai-compatible-audio-speech', 'manual-model')
    await speech.loadVoicesForProvider('openai-compatible-audio-speech', 'manual-model')
    expect(speech.activeSpeechModel).toBe('manual-model')
  })

  it('keeps the voice when it seeds the model, because voices belong to the provider', async () => {
    const providersStore = useProviderStore()
    const speechStore = useSpeechStore()
    speechStore.activeSpeechProvider = 'voicevox'
    speechStore.activeSpeechModel = ''
    speechStore.activeSpeechVoiceId = '3'
    await providersStore.initializeProvider('voicevox')
    providersStore.providerRuntimeState.voicevox.models = [
      { id: 'default', name: 'VOICEVOX', provider: 'voicevox' },
    ]

    speechStore.ensureActiveSpeechModel()

    expect(speechStore.activeSpeechVoiceId).toBe('3')
  })

  it('does not guess when a provider publishes several models', async () => {
    const providersStore = useProviderStore()
    const speechStore = useSpeechStore()
    speechStore.activeSpeechProvider = 'elevenlabs'
    speechStore.activeSpeechModel = ''
    await providersStore.initializeProvider('elevenlabs')
    providersStore.providerRuntimeState.elevenlabs.models = [
      { id: 'eleven_v3', name: 'v3', provider: 'elevenlabs' },
      { id: 'eleven_flash_v2_5', name: 'flash', provider: 'elevenlabs' },
    ]

    speechStore.ensureActiveSpeechModel()

    expect(speechStore.activeSpeechModel).toBe('')
  })
})

describe('vOICEVOX provider defaults', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
  })

  // https://github.com/moeru-ai/airi/issues/2166
  it('persists the neutral volume default, so a new provider is not silent — Issue #2166', async () => {
    // The settings form seeds `{ pitch: 0, speed: 1, volume: 0 }` when the
    // stored configuration carries no voice settings, and a `volumeScale` of
    // zero is silence. Provider metadata resolves asynchronously, so this pins
    // that `initializeProvider` waits for it before it writes the schema
    // defaults into the stored configuration.
    const providersStore = useProviderStore()
    const providerConfigStore = useProviderConfigStore()

    await providersStore.initializeProvider('voicevox')

    expect(providerConfigStore.getProviderConfig('voicevox')?.voiceSettings)
      .toEqual({ speed: 1, pitch: 0, intonation: 1, volume: 1 })
  })
  // ROOT CAUSE: Model reloads lived in the settings page, so card changes bypassed them.
  // https://github.com/moeru-ai/airi/actions/runs/39113696560/job/117634993202
  // Catalog hashing is asynchronous. Wait for each request instead of assuming it finishes within 20 ms.
  it('refreshes voices when only the active model changes outside settings', async () => {
    const providers = useProviderStore()
    const loads = vi.spyOn(providers, 'listProviderVoices').mockResolvedValue([])
    const speech = useSpeechStore()
    speech.activeSpeechProvider = 'microsoft-speech'
    speech.activeSpeechModel = 'model-a'
    // The watcher reloads asynchronously, so wait for each reload instead of a fixed delay.
    await vi.waitFor(() => expect(loads).toHaveBeenCalledWith('microsoft-speech', 'model-a', expect.anything()), { timeout: 5000 })
    loads.mockClear()
    speech.activeSpeechModel = 'model-b'
    await vi.waitFor(() => expect(loads).toHaveBeenCalledWith('microsoft-speech', 'model-b', expect.anything()), { timeout: 5000 })
  })

  // https://github.com/moeru-ai/airi/pull/2490#discussion_r3964660980
  // ROOT CAUSE: Every refresh cleared the catalog, even when its identity did
  // not change. A temporary failure then removed valid cached choices.
  it('retains the same catalog on refresh failure but clears it for a different model', async () => {
    const providers = useProviderStore()
    const voices = [{ id: 'cached', name: 'Cached', languages: [], provider: 'microsoft-speech' }]
    const loads = vi.spyOn(providers, 'listProviderVoices').mockResolvedValue(voices)
    const speech = useSpeechStore()
    await speech.loadVoicesForProvider('microsoft-speech', 'model-a')
    loads.mockRejectedValue(new Error('temporary outage'))
    await speech.loadVoicesForProvider('microsoft-speech', 'model-a')
    expect(speech.availableVoices['microsoft-speech']).toEqual(voices)
    expect(speech.voiceCatalogStatus['microsoft-speech']?.error).toBe('temporary outage')
    await speech.loadVoicesForProvider('microsoft-speech', 'model-b')
    expect(speech.availableVoices['microsoft-speech']).toEqual([])
  })

  // https://github.com/moeru-ai/airi/pull/3487#discussion_r4537737568
  // ROOT CAUSE: The store keeps one catalog for each provider. A load for the selected provider with the model of
  // a character discarded that catalog and cleared the selected voice.
  it('reads the voice of a character with another model of the selected provider and keeps the selected voice', async () => {
    const providers = useProviderStore()
    const voices = [{ id: 'selected', name: 'Selected', languages: [{ code: 'en-US', title: 'English' }], provider: 'microsoft-speech' }]
    const loads = vi.spyOn(providers, 'listProviderVoices').mockResolvedValue(voices)
    // The output resolves its client only when it synthesizes. This test reads the language and never synthesizes.
    vi.spyOn(providers, 'getProviderInstance').mockResolvedValue({} as unknown as Awaited<ReturnType<typeof providers.getProviderInstance>>)
    const speech = useSpeechStore()
    await speech.selectProviderModel('microsoft-speech', 'model-a')
    await vi.waitFor(() => expect(speech.isLoadingSpeechProviderVoices).toBe(false))
    speech.activeSpeechVoiceId = 'selected'
    await speech.ensureActiveSpeechVoice()
    loads.mockResolvedValue([{ id: 'character', name: 'Character', languages: [{ code: 'ja-JP', title: 'Japanese' }], provider: 'microsoft-speech' }])

    await speech.loadVoicesForCharacter('microsoft-speech', 'model-b')

    expect(loads).toHaveBeenLastCalledWith('microsoft-speech', 'model-b', expect.anything())
    expect(speech.activeSpeechVoiceId).toBe('selected')
    expect(speech.availableVoices['microsoft-speech']).toEqual(voices)
    const output = speech.createOutput({ sessionId: 'session-1', turnId: 'turn-1' }, { provider: 'microsoft-speech', model: 'model-b', voice_id: 'character' }, { playback: {} as never }, {} as AudioContext)
    expect(output.language).toBe('ja-JP')
  })

  // https://github.com/moeru-ai/airi/pull/3491#discussion_r4538636428
  // ROOT CAUSE: The voices that a character load stored stayed first after the same provider and model became the
  // selection of the store. A later catalog of the store, for example after a settings change, did not replace them.
  it('reads the catalog of the store when the selection of a character becomes the selection of the store', async () => {
    const providers = useProviderStore()
    const loads = vi.spyOn(providers, 'listProviderVoices').mockResolvedValue([{ id: 'voice', name: 'Voice', languages: [{ code: 'ja-JP', title: 'Japanese' }], provider: 'microsoft-speech' }])
    vi.spyOn(providers, 'getProviderInstance').mockResolvedValue({} as unknown as Awaited<ReturnType<typeof providers.getProviderInstance>>)
    const speech = useSpeechStore()
    await speech.loadVoicesForCharacter('microsoft-speech', 'model-b')
    loads.mockResolvedValue([{ id: 'voice', name: 'Voice', languages: [{ code: 'en-US', title: 'English' }], provider: 'microsoft-speech' }])

    await speech.selectProviderModel('microsoft-speech', 'model-b', 'voice')
    await vi.waitFor(() => expect(speech.availableVoices['microsoft-speech']?.[0]?.languages[0]?.code).toBe('en-US'))

    const output = speech.createOutput({ sessionId: 'session-1', turnId: 'turn-1' }, { provider: 'microsoft-speech', model: 'model-b', voice_id: 'voice' }, { playback: {} as never }, {} as AudioContext)
    expect(output.language).toBe('en-US')
  })

  it('does not load for a character whose speech selection is the selection of the store', async () => {
    const loads = vi.spyOn(useProviderStore(), 'listProviderVoices').mockResolvedValue([])
    const speech = useSpeechStore()
    await speech.selectProviderModel('microsoft-speech', 'model-a')
    await vi.waitFor(() => expect(speech.isLoadingSpeechProviderVoices).toBe(false))
    loads.mockClear()

    await speech.loadVoicesForCharacter('microsoft-speech', 'model-a')

    expect(loads).not.toHaveBeenCalled()
  })

  it('keeps the catalog of a provider apart from the voices of a character that uses it', async () => {
    const loads = vi.spyOn(useProviderStore(), 'listProviderVoices').mockResolvedValue([{ id: 'character', name: 'Character', languages: [], provider: 'elevenlabs' }])
    const speech = useSpeechStore()

    await speech.loadVoicesForCharacter('elevenlabs', 'model-c')

    expect(loads).toHaveBeenCalledWith('elevenlabs', 'model-c', expect.anything())
    expect(speech.availableVoices.elevenlabs ?? []).toEqual([])
  })

  // https://github.com/moeru-ai/airi/pull/2490#discussion_r3966034981
  // ROOT CAUSE: Synthesis settings changed the catalog fingerprint and cleared
  // a valid selection. Each adapter must identify its discovery inputs.
  it.each(['elevenlabs', 'voicevox', 'microsoft-speech'])('retains %s selection after synthesis settings change', async (provider) => {
    const voices = [{ id: 'selected', name: 'Selected', languages: [], provider }]
    vi.spyOn(useProviderStore(), 'listProviderVoices').mockResolvedValue(voices)
    const speech = useSpeechStore()
    await speech.selectProviderModel(provider, 'model')
    await vi.waitFor(() => expect(speech.isLoadingSpeechProviderVoices).toBe(false))
    const config = { apiKey: 'key', baseUrl: 'https://voices.invalid/', region: 'eastasia' }
    await speech.loadVoiceCatalog(provider, 'model', { definitionId: provider, config })
    speech.activeSpeechVoiceId = 'selected'
    await speech.ensureActiveSpeechVoice()
    await speech.loadVoiceCatalog(provider, 'model', {
      definitionId: provider,
      config: { ...config, pitch: 1, speed: 1.2, volume: 0.8, style: 'happy', voiceSettings: { stability: 0.7 } },
    })
    expect(speech.activeSpeechVoiceId).toBe('selected')
    expect(speech.activeSpeechVoice?.id).toBe('selected')
    expect(speech.configured).toBe(true)
  })

  it('invalidates cached voices when configuration changes', async () => {
    const providers = useProviderStore()
    const voices = [{ id: 'cached', name: 'Cached', languages: [], provider: 'microsoft-speech' }]
    const loads = vi.spyOn(providers, 'listProviderVoices').mockResolvedValue(voices)
    const speech = useSpeechStore()
    const original = { definitionId: 'microsoft-speech', config: { baseUrl: 'https://old.invalid/' } }
    const changed = { definitionId: 'microsoft-speech', config: { baseUrl: 'https://new.invalid/' } }
    await speech.loadVoiceCatalog('microsoft-speech', 'model-a', original)
    loads.mockRejectedValue(new Error('configuration unavailable'))
    await expect(speech.loadVoiceCatalog('microsoft-speech', 'model-a', changed)).rejects.toThrow('configuration unavailable')
    expect(speech.availableVoices['microsoft-speech']).toEqual([])
    loads.mockResolvedValue(voices)
    await speech.loadVoiceCatalog('microsoft-speech', 'model-a', changed)
  })

  it('discards a request reset while its configuration fingerprint is pending', async () => {
    const providers = useProviderStore()
    const original = providers.getVoiceCatalogIdentity.bind(providers)
    let finish!: () => void
    const barrier = new Promise<void>((resolve) => {
      finish = resolve
    })
    vi.spyOn(providers, 'getVoiceCatalogIdentity').mockImplementation(async (model, configuration) => {
      const identity = await original(model, configuration)
      if (model === 'delayed')
        await barrier
      return identity
    })
    const requests = vi.spyOn(providers, 'listProviderVoices').mockResolvedValue([])
    const speech = useSpeechStore()
    const pending = speech.loadVoiceCatalog('microsoft-speech', 'delayed', { definitionId: 'microsoft-speech', config: {} })
    await speech.resetState()
    finish()
    await expect(pending).resolves.toEqual([])
    expect(requests.mock.calls.some(([, model]) => model === 'delayed')).toBe(false)
    expect(speech.availableVoices['microsoft-speech']).toBeUndefined()
  })

  // https://github.com/moeru-ai/airi/pull/2490#discussion_r3964866488
  it('keeps large provider samples out of replicated speech state', async () => {
    vi.spyOn(useProviderStore(), 'listProviderVoices').mockResolvedValue([])
    const speech = useSpeechStore()
    await speech.loadVoiceCatalog('microsoft-speech', 'model-a', {
      definitionId: 'microsoft-speech',
      config: { voiceSample: 'private-sample'.repeat(100000) },
    })
    const state = JSON.stringify({ settings: speech.$state, identities: speech.voiceCatalogIdentities })
    expect(state.length).toBeLessThan(2000)
    expect(state).not.toContain('private-sample')
  })

  // https://github.com/moeru-ai/airi/pull/2490#discussion_r3963756330
  // ROOT CAUSE: A background provider's newer request hid the active provider's pending state and error.
  it('keeps active provider status when another provider finishes first', async () => {
    const providers = useProviderStore()
    const loads = vi.spyOn(providers, 'listProviderVoices').mockResolvedValue([])
    const speech = useSpeechStore()
    await speech.selectProviderModel('microsoft-speech', '')
    await speech.loadVoicesForProvider('microsoft-speech')
    let rejectActive!: (error: Error) => void
    loads.mockImplementation(async (provider) => {
      if (provider === 'microsoft-speech') {
        return new Promise((_resolve, reject) => {
          rejectActive = reject
        })
      }
      return []
    })
    const active = speech.loadVoicesForProvider('microsoft-speech')
    try {
      await vi.waitFor(() => expect(rejectActive).toBeDefined())
      await speech.loadVoicesForProvider('speech-noop')
      expect(speech.isLoadingSpeechProviderVoices).toBe(true)
      rejectActive(new Error('active provider failed'))
      await active
      expect(speech.speechProviderError).toBe('active provider failed')
      expect(speech.isLoadingSpeechProviderVoices).toBe(false)
    }
    finally {
      rejectActive?.(new Error('test cleanup'))
      await active
    }
  })
})

describe('speech requests and the stored selection', () => {
  const compatible = 'openai-compatible-audio-speech'
  const segment = { sentenceIndex: 0, sentenceStart: true, streamId: 'stream-1', intentId: 'intent-1', segmentId: 'segment-1', sequence: 0, text: 'Hello', special: null, reason: 'flush', priority: 0, createdAt: 0 } as const
  const requests: unknown[] = []
  /** A new object for each call, so a change to the store's voice cannot reach an expected one. */
  const activeVoice = (provider: string) => ({ id: 'active-voice', name: 'Active', languages: [{ code: 'en', title: 'English' }], provider })

  beforeEach(() => {
    requests.length = 0
    setActivePinia(createPinia())
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      requests.push(await new Request(input, init).json())
      return new Response(new Uint8Array([1, 2, 3]))
    })
    vi.spyOn(useProviderStore(), 'listProviderVoices').mockImplementation(async provider => [activeVoice(provider)])
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  function selection() {
    const { activeSpeechProvider, activeSpeechModel, activeSpeechVoiceId, activeSpeechVoice } = useSpeechStore()
    return { provider: activeSpeechProvider, model: activeSpeechModel, voiceId: activeSpeechVoiceId, voice: cloneDeep(activeSpeechVoice) }
  }

  /** Selects a provider and waits for its catalog, so that nothing changes the selection later. */
  async function select(provider: string, model: string, voice: string) {
    const speech = useSpeechStore()
    await speech.selectProviderModel(provider, model, voice)
    await vi.waitFor(() => expect(speech.availableVoices[provider]).toHaveLength(1))
    await speech.ensureActiveSpeechVoice()
    return speech
  }

  it('previews with the given model and voice and keeps the selection', async () => {
    const speech = await select('elevenlabs', 'active-model', 'active-voice')
    const provider = createOpenAICompatibleProvider({ apiKey: 'key', baseURL: 'https://speech.example.com/v1/' })

    await speech.speech(provider, 'preview-model', 'Hello', 'preview-voice')

    expect(requests).toEqual([expect.objectContaining({ input: 'Hello', model: 'preview-model', voice: 'preview-voice' })])
    expect(selection()).toEqual({ provider: 'elevenlabs', model: 'active-model', voiceId: 'active-voice', voice: activeVoice('elevenlabs') })
  })

  const other = { provider: 'elevenlabs', model: 'active-model', voiceId: 'active-voice', voice: activeVoice('elevenlabs') }
  const unset = { provider: compatible, model: '', voiceId: '', voice: undefined }

  it.each([
    ['an explicit model and voice', { model: 'reply-model', voice: 'reply-voice', sent: { model: 'reply-model', voice: 'reply-voice' }, stored: other }],
    ['the configured model', { model: '', voice: 'reply-voice', sent: { model: 'saved-model', voice: 'reply-voice' }, stored: other }],
    ['the configured voice', { model: 'reply-model', voice: '', sent: { model: 'reply-model', voice: 'saved-voice' }, stored: other }],
    ['the configured model and voice', { model: '', voice: '', sent: { model: 'saved-model', voice: 'saved-voice' }, stored: other }],
    ['the configured model and voice of the selected provider', { model: '', voice: '', sent: { model: 'saved-model', voice: 'saved-voice' }, stored: unset }],
  ])('creates and speaks a reply with %s and keeps the selection', async (_, { model, voice, sent, stored }) => {
    await useProviderConfigStore().ensureProvider(compatible, compatible, { apiKey: 'key', baseUrl: 'https://speech.example.com/v1/', model: 'saved-model', voice: 'saved-voice' })
    const speech = await select(stored.provider, stored.model, stored.voiceId)
    expect(selection()).toEqual(stored)

    const output = speech.createOutput({ sessionId: 'session-1', turnId: 'turn-1' }, { provider: compatible, model, voice_id: voice }, { playback: {} as never }, {} as AudioContext)

    expect(selection()).toEqual(stored)
    expect(requests).toEqual([])
    if (!('synthesize' in output))
      throw new Error('OpenAI-compatible speech must synthesize each segment')

    await output.synthesize(segment, new AbortController().signal)

    expect(requests).toEqual([expect.objectContaining({ input: 'Hello', ...sent })])
    expect(selection()).toEqual(stored)
  })
})

describe('openAI-compatible PCM speech', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
  })

  /** Creates the output of an OpenAI-compatible selection whose requests go to `fetch`. */
  function createOpenAICompatibleOutput(config: Record<string, unknown>, fetch: (request: Request) => Promise<Response>) {
    const providers = useProviderStore()
    vi.spyOn(useProviderConfigStore(), 'getProviderConfig').mockReturnValue(config)
    vi.spyOn(providers, 'getProviderInstance').mockResolvedValue(createOpenAICompatibleProvider({ apiKey: 'key', baseURL: 'https://example.com/v1/', fetch: input => fetch(input as Request) }))
    const output = useSpeechStore().createOutput(
      { sessionId: 'session-1', turnId: 'turn-1' },
      { provider: 'openai-compatible-audio-speech', model: 'tts-1', voice_id: 'alloy' },
      { playback: {} as never },
      {} as AudioContext,
    )
    if (!('synthesize' in output))
      throw new Error('OpenAI-compatible speech must synthesize each segment')
    return output
  }

  const request = { sentenceIndex: 0, sentenceStart: true, streamId: 'stream-1', intentId: 'intent-1', segmentId: 'segment-1', sequence: 0, text: 'Hello', special: null, reason: 'flush', priority: 0, createdAt: 0 } as const

  it('requests pcm and returns PCM blocks before the response ends when PCM streaming is on', async () => {
    const bodies: unknown[] = []
    const body = new ReadableStream<Uint8Array>({
      start(output) {
        // 0x4000 is 0.5. The stream stays open, so the block must arrive before the complete file.
        output.enqueue(new Uint8Array([0x00, 0x40, 0x00, 0x40]))
      },
    })
    const output = createOpenAICompatibleOutput({ streamPcm: true }, async (request) => {
      bodies.push(await request.json())
      return new Response(body, { headers: { 'content-type': 'application/octet-stream' } })
    })

    const audio = await output.synthesize(request, new AbortController().signal)

    expect(bodies).toEqual([expect.objectContaining({ input: 'Hello', model: 'tts-1', response_format: 'pcm', voice: 'alloy' })])
    expect(audio).toBeInstanceOf(ReadableStream)
    const block = await (audio as ReadableStream<PcmBlock>).getReader().read()
    expect(block.value?.sampleRate).toBe(24000)
    expect(Array.from(block.value!.channels[0])).toEqual([0.5, 0.5])
  })

  it('streams PCM whose first samples look like an MPEG frame header', async () => {
    // -1 then -32 is quiet speech. Its bytes also form a valid MPEG layer I frame header.
    const output = createOpenAICompatibleOutput({ streamPcm: true }, async () => new Response(new Uint8Array([0xFF, 0xFF, 0xE0, 0xFF]), { headers: { 'content-type': 'application/octet-stream' } }))

    const audio = await output.synthesize(request, new AbortController().signal)

    expect(audio).toBeInstanceOf(ReadableStream)
    const block = await (audio as ReadableStream<PcmBlock>).getReader().read()
    expect(block.value!.channels[0].length).toBe(2)
  })

  it('keeps the complete audio file when the server ignores pcm and sends MP3', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const output = createOpenAICompatibleOutput({ streamPcm: true }, async () => new Response(new ReadableStream<Uint8Array>({
      start(output) {
        // An ID3 tag starts this MP3 file. The tag arrives in two chunks.
        output.enqueue(new Uint8Array([0x49, 0x44]))
        output.enqueue(new Uint8Array([0x33, 0x04, 0x00]))
        output.enqueue(new Uint8Array([0xFF, 0xFB]))
        output.close()
      },
    })))

    const audio = await output.synthesize(request, new AbortController().signal)

    expect(audio).toBeInstanceOf(Blob)
    expect(new Uint8Array(await (audio as Blob).arrayBuffer())).toEqual(new Uint8Array([0x49, 0x44, 0x33, 0x04, 0x00, 0xFF, 0xFB]))
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('sent mp3'))
  })

  it('requests the default format when the server labels its response as another format', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    warn.mockClear()
    const formats: unknown[] = []
    const output = createOpenAICompatibleOutput({ streamPcm: true }, async (request) => {
      const { response_format: format } = await request.json() as { response_format: string }
      formats.push(format)
      return new Response(new Uint8Array([0x49, 0x44, 0x33]), { headers: { 'content-type': 'audio/mpeg' } })
    })

    const first = await output.synthesize(request, new AbortController().signal)
    const second = await output.synthesize({ ...request, segmentId: 'segment-2', sequence: 1 }, new AbortController().signal)

    expect(first).toBeInstanceOf(Blob)
    expect(second).toBeInstanceOf(Blob)
    expect(formats).toEqual(['pcm', 'mp3', 'mp3'])
    expect(warn).toHaveBeenCalledTimes(1)
  })

  it('keeps the complete audio file when PCM streaming is off', async () => {
    const bodies: unknown[] = []
    const output = createOpenAICompatibleOutput({}, async (request) => {
      bodies.push(await request.json())
      return new Response(new Uint8Array([73, 68, 51]))
    })

    const audio = await output.synthesize(request, new AbortController().signal)

    expect(bodies).toEqual([expect.objectContaining({ response_format: 'mp3' })])
    expect(audio).toBeInstanceOf(Blob)
    expect(new Uint8Array(await (audio as Blob).arrayBuffer())).toEqual(new Uint8Array([73, 68, 51]))
  })
})

describe('speechFieldStatus', () => {
  it('reports a missing voice', () => {
    expect(speechFieldStatus({ provider: 'minimax-speech', model: 'speech-02-hd', voice_id: '' }, {}, () => undefined)).toEqual({ missing: ['voice'], pending: [] })
  })

  it('takes the model and the voice from the provider config', () => {
    expect(speechFieldStatus({ provider: 'openai-compatible-audio-speech', model: '', voice_id: '' }, { model: 'tts-1', voice: 'alloy' }, () => null)).toEqual({ missing: [], pending: [] })
  })

  it('reports nothing when speech is off', () => {
    expect(speechFieldStatus({ provider: 'speech-noop', model: '', voice_id: '' }, {}, () => null)).toEqual({ missing: [], pending: [] })
  })
})

describe('speechFieldsKeyOf', () => {
  it('names each set of fields with one key', () => {
    expect(speechFieldsKeyOf(['model'])).toBe('model')
    expect(speechFieldsKeyOf(['voice'])).toBe('voice')
    expect(speechFieldsKeyOf(['model', 'voice'])).toBe('model-voice')
    expect(speechFieldsKeyOf([])).toBeUndefined()
  })
})
