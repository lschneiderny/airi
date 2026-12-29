import type { MindStep } from '@proj-airi/character-mind'
import type { NaturalEpisode } from '@proj-airi/motion-driver-natural/mood'
import type { NaturalOrders } from '@proj-airi/motion-driver-natural/natural-motion'
import type { GenerationProvider } from '@proj-airi/provider-inference'
import type { CharacterReading } from '@proj-airi/stage-shared/character-state'
import type { ExpressionPerformanceSettings, MoodDose } from '@proj-airi/stage-shared/expression-performance'
import type { MockInstance } from 'vitest'
import type { Component, ComponentInternalInstance, VNode } from 'vue'

import type { StagePerformanceScene } from '../../composables/performance/use-stage-performance-conductor'
import type { ChatTurnControls } from '../../test/chat-controls'

import { loadSpeechGate } from '@proj-airi/audio/browser'
import { turnKey } from '@proj-airi/core-agent'
import { NaturalMotion } from '@proj-airi/motion-driver-natural'
import { naturalEmotions } from '@proj-airi/motion-driver-natural/emotions'
import { Playback } from '@proj-airi/pipelines-audio'
import { presenceBubbleIdle, presenceBubbleThinking } from '@proj-airi/stage-shared'
import { DEFAULT_CHARACTER_PROFILE, faceBaselineOf, initialCharacterState, NEUTRAL_FACE_BASELINE, readCharacter } from '@proj-airi/stage-shared/character-state'
import { defaultExpressionPerformanceSettings } from '@proj-airi/stage-shared/expression-performance'
import { useDesktopActivityStore } from '@proj-airi/stage-shared/stores/desktop-activity'
import { useExpressionStore } from '@proj-airi/stage-ui-live2d/stores/expression-store'
import { MMDScene } from '@proj-airi/stage-ui-mmd'
import { MMD_NATURAL_CAPABILITIES } from '@proj-airi/stage-ui-mmd/composables/mmd/natural/adapter'
import { useMMDExpressionStore, useMMDPerformanceSettings } from '@proj-airi/stage-ui-mmd/stores'
import { chat } from '@xsai/text-chat'
import { createPinia, disposePinia, getActivePinia, setActivePinia } from 'pinia'
import { afterEach, beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest'
import { cleanup, render } from 'vitest-browser-vue'
import { defineComponent, getCurrentInstance, h, isVNode, nextTick, shallowRef, toRaw, watch } from 'vue'
import { createI18n } from 'vue-i18n'

import { SpeechActing } from '../../composables/performance/speech-acting'
import { StagePerformanceConductor, useStagePerformanceConductor } from '../../composables/performance/use-stage-performance-conductor'
import { Emotion, EMOTION_EmotionMotionName_value, EmotionThinkMotionName } from '../../constants/emotions'
import { useCharacterBehaviorSettings } from '../../features/character-behavior/settings'
import { useLive2DExpressionBackend } from '../../features/performance/expression-backend'
import { avatarTouchSettleMs } from '../../libs/avatar-touch/notify'
import { chatComposerActivityChangedEvent, chatComposerSentEvent, getSpeechBusContext } from '../../services/speech/bus'
import { useLLM } from '../../stores/ai/chat-llm/llm'
import { useLlmStreamingControlStore } from '../../stores/ai/chat-llm/streaming-control'
import { useLlmToolsStore } from '../../stores/ai/chat-llm/tools'
import { useAudioContext, useSpeakingStore } from '../../stores/audio'
import { useCharacterMindStore } from '../../stores/character-mind'
import { characterStateContext, useCharacterStateStore } from '../../stores/character-state'
import { useAvatarTouchStore } from '../../stores/character/avatar-touch'
import { useChatStore } from '../../stores/chat'
import { useCardRuntimeStore } from '../../stores/chat/card-runtime'
import { useChatSessionStore } from '../../stores/chat/session-store'
import { useChatStreamStore } from '../../stores/chat/stream-store'
import { useAiriCardStore } from '../../stores/modules/airi-card'
import { useConsciousnessStore } from '../../stores/modules/consciousness'
import { useSpeechStore } from '../../stores/modules/speech'
import { useNaturalPerformanceOverride } from '../../stores/natural-performance-override'
import { useSettingsStageModel } from '../../stores/settings/stage-model'
import { useSituationStore } from '../../stores/situation'
import { useSpeechOutputControlStore } from '../../stores/speech-output-control'
import { useVoiceStore } from '../../stores/voice'
import { captureChatControls } from '../../test/chat-controls'
import { naturalMind } from '../../test/natural-mind'
import { createSyncedContextPlugin } from '../../test/synced-context'
import { ChatHistory } from '../scenarios/chat'

/** Walks the rendered tree under `vnode` for the first instance of `type`, through child components, fragments and slots. */
function findInstance(vnode: VNode | null | undefined, type: Component): ComponentInternalInstance | undefined {
  if (!vnode)
    return undefined
  if (vnode.component) {
    if (vnode.component.type === type)
      return vnode.component
    return findInstance(vnode.component.subTree, type)
  }
  if (!Array.isArray(vnode.children))
    return undefined
  for (const child of vnode.children) {
    const found = isVNode(child) ? findInstance(child, type) : undefined
    if (found)
      return found
  }
  return undefined
}

/**
 * Creates the Pinia of one test, makes it the active one, and ends it with the test.
 *
 * Stores outlive the components that use them. The stores of an ended test otherwise keep reacting to the tests after
 * it, and one of their store lookups makes their Pinia the active one again. A later test then reads its stores from
 * that Pinia after an await, so its events never reach the stage that it mounted.
 */
function createTestPinia() {
  const pinia = createPinia()
  setActivePinia(pinia)
  onTestFinished(() => disposePinia(pinia))
  return pinia
}

/** Resolves once `source` satisfies `predicate`. Register it before the action under test; it rejects after 5 s. */
function until<T>(source: () => T, predicate: (value: T) => boolean): Promise<T> {
  if (predicate(source()))
    return Promise.resolve(source())
  return new Promise((resolve, reject) => {
    const signal = AbortSignal.timeout(5000)
    const stop = watch(source, (value) => {
      if (!predicate(value))
        return
      stop()
      resolve(value)
    }, { flush: 'sync' })
    signal.addEventListener('abort', () => {
      stop()
      reject(new Error('The stage did not reach the expected state'))
    })
  })
}

// pixi-live2d-display reads the Cubism core global when it is imported, so the
// Live2D scene and the stage load after the global exists.
let Stage: Component
let PreviewStage: Component
let live2d: typeof import('@proj-airi/stage-ui-live2d')

beforeAll(async () => {
  Object.assign(window, { Live2DCubismCore: {} })
  live2d = await import('@proj-airi/stage-ui-live2d')
  Stage = (await import('./Stage.vue')).default
  PreviewStage = (await import('../scenarios/settings/model-settings/preview-stage.vue')).default
})

/** A mono 16-bit PCM WAV file, as a speech provider returns it. `sample` gives the value at each sample index. */
function pcmWav(sampleRate: number, samples: number, sample: (index: number) => number): ArrayBuffer {
  const pcm = new ArrayBuffer(44 + samples * 2)
  const view = new DataView(pcm)
  const tag = (at: number, value: string) => [...value].forEach((char, index) => view.setUint8(at + index, char.charCodeAt(0)))
  tag(0, 'RIFF')
  view.setUint32(4, pcm.byteLength - 8, true)
  tag(8, 'WAVE')
  tag(12, 'fmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, 1, true)
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * 2, true)
  view.setUint16(32, 2, true)
  view.setUint16(34, 16, true)
  tag(36, 'data')
  view.setUint32(40, pcm.byteLength - 44, true)
  for (let index = 0; index < samples; index++)
    view.setInt16(44 + index * 2, sample(index), true)
  return pcm
}

/** Records a channel of the stage. `flush` resolves to its messages since the last flush. */
function recordChannel(name: string) {
  const receiver = new BroadcastChannel(name)
  const sentinel = new BroadcastChannel(name)
  onTestFinished(() => {
    receiver.close()
    sentinel.close()
  })
  const messages = shallowRef<Array<{ type: string, text?: string, turnKey?: string }>>([])
  receiver.onmessage = (event: MessageEvent<{ type: string }>) => {
    messages.value = [...messages.value, event.data]
  }
  return {
    messages,
    // The sentinel is delivered after everything the stage posted before it.
    flush: async () => {
      const delivered = until(() => messages.value, all => all.at(-1)?.type === 'sentinel')
      sentinel.postMessage({ type: 'sentinel' })
      const received = (await delivered).slice(0, -1)
      messages.value = []
      return received
    },
  }
}

/** The loader the chat history shows for an assistant reply that has no text yet. */
const streamingPlaceholder = '.i-eos-icons\\:three-dots-loading'

/**
 * Lets the real chat store send through a fake provider. Each request stays open until it is aborted or released.
 * Call it after `renderStage`, then wait on `requests` to see a request reach the provider.
 */
async function holdProviderRequests() {
  const cards = useAiriCardStore()
  await cards.initialize()
  // Raw, because a stored card holds no proxies, and a delete copies the card to the trash.
  const card = toRaw(cards.getCard(cards.activeCardId)!)
  await cards.updateCard(cards.activeCardId, {
    ...card,
    extensions: { ...card.extensions, airi: { ...card.extensions.airi, modules: { ...card.extensions.airi.modules, consciousness: { provider: 'openai', model: 'test-model' } } } },
  })
  const sessions = useChatSessionStore()
  await sessions.initialize()
  const sessionId = sessions.activeSessionId
  onTestFinished(() => sessions.deleteSession(sessionId))
  const consciousness = useConsciousnessStore()
  consciousness.activeProvider = 'openai'
  consciousness.activeModel = 'test-model'
  const provider: GenerationProvider = {
    generation: model => ({ protocol: 'chat-completions', model: chat({ model, baseURL: 'https://example.com/' }), config: { model, baseURL: 'https://example.com/' } }),
  }
  vi.spyOn(consciousness, 'getChatProviderInstance').mockResolvedValue(provider)
  const requests = shallowRef<Array<{ signal: AbortSignal, release: () => void }>>([])
  vi.spyOn(useLLM(), 'stream').mockImplementation(async (_model, _provider, _messages, options) => {
    const signal = options!.abortSignal!
    const released = Promise.withResolvers<void>()
    requests.value = [...requests.value, { signal, release: released.resolve }]
    signal.addEventListener('abort', () => released.resolve(), { once: true })
    await released.promise
    if (signal.aborted)
      return
    await options?.onStreamEvent?.({ type: 'text-delta', text: 'Sure.' })
    await options?.onStreamEvent?.({ type: 'finish' })
  })
  // Releases any request a test leaves open.
  onTestFinished(() => requests.value.forEach(request => request.release()))
  return { sessionId, requests }
}

/** Creates a second character, who is not on stage, with one conversation. Call it after the stores are initialized. */
async function openGuestSession() {
  const cards = useAiriCardStore()
  const sessions = useChatSessionStore()
  const guestId = await cards.addCard({ name: 'Guest', version: '1.0.0' }, 'scratch')
  onTestFinished(async () => {
    await cards.removeCard(guestId)
  })
  const sessionId = await sessions.createSession(guestId, { setActive: false })
  return { guestId, sessionId }
}

/** Mounts the chat history with the bindings of the stage-layouts `InteractiveArea`. */
function renderHistory() {
  const chat = useChatStore()
  const sessions = useChatSessionStore()
  const stream = useChatStreamStore()
  return render(defineComponent({
    setup() {
      return () => h(ChatHistory, {
        messages: sessions.messages,
        sending: chat.activeTurns.some(turn => turn.sessionId === sessions.activeSessionId),
        streamingMessage: stream.streamingMessage,
        style: 'height: 400px; width: 360px;',
      })
    },
  }), {
    global: { plugins: [getActivePinia()!, createI18n({ legacy: false, locale: 'en', missingWarn: false, fallbackWarn: false, messages: { en: {} } })] },
  })
}

/** Records each Live2D motion group the stage requests, synchronously, so a repeated group is still counted. */
function recordMotionGroups() {
  const params = live2d.useLive2dParams()
  const motionGroups = shallowRef<string[]>([])
  watch(() => params.currentMotion, (motion) => {
    motionGroups.value = [...motionGroups.value, motion.group]
  }, { flush: 'sync' })
  return { params, motionGroups }
}

async function renderStage(driver: 'natural' | 'universal' | 'magic') {
  const pinia = createTestPinia()
  // The stage creates the chat store, which hands its controls to the situation store as it is created.
  const chatControls = captureChatControls()
  useSettingsStageModel().setStageModelRenderer('live2d')
  live2d.useSettingsLive2d().live2dMotionDriver = driver
  const params = live2d.useLive2dParams()
  params.currentMotion = { group: 'Idle', index: 0 }

  // Assigned in the host setup below; the cast keeps TypeScript from narrowing it to `null`.
  let host = null as ComponentInternalInstance | null
  // The runtime of the cards calls the listener of the stage for what a press on a card led to.
  let onAct!: MockInstance<ReturnType<typeof useCardRuntimeStore>['onAct']>
  const mount = () => render(defineComponent({
    setup() {
      host = getCurrentInstance()
      onAct = vi.spyOn(useCardRuntimeStore(), 'onAct')
      return () => h('div', { style: 'width:640px;height:480px' }, [h(Stage)])
    },
  }), {
    global: { plugins: [pinia, createSyncedContextPlugin(), createI18n({ legacy: false, locale: 'en', missingWarn: false, fallbackWarn: false, messages: { en: {} } })] },
  })
  const mounted = mount()

  await nextTick()
  const scene = findInstance(host?.subTree, live2d.Live2DScene)!
  // Stage calls the scene through its template ref, which reads the exposed object,
  // so the recorder sees exactly the call the stage makes and still forwards it.
  const exposed = scene.exposed as {
    setEmotion: (episode: NaturalEpisode) => void
    applyHolds: StagePerformanceScene['applyHolds']
    natural: () => NaturalOrders | undefined
  }
  const forward = exposed.setEmotion
  const episodes = shallowRef<NaturalEpisode[]>([])
  exposed.setEmotion = (episode) => {
    episodes.value = [...episodes.value, episode]
    forward(episode)
  }
  const forwardHolds = exposed.applyHolds
  const holds = shallowRef<Array<Parameters<StagePerformanceScene['applyHolds']>[0]>>([])
  exposed.applyHolds = (commands, now) => {
    holds.value = [...holds.value, commands]
    forwardHolds(commands, now)
  }
  const { gestures, moods, baselines } = recordNaturalOrders(exposed)
  const idleExposed = scene.exposed as { setIdleDrive: NonNullable<StagePerformanceScene['setIdleDrive']> }
  const forwardIdleDrive = idleExposed.setIdleDrive
  const idleDrives = shallowRef<Array<Parameters<typeof forwardIdleDrive>[0]>>([])
  idleExposed.setIdleDrive = (drive) => {
    idleDrives.value = [...idleDrives.value, drive]
    forwardIdleDrive(drive)
  }
  const { motionGroups } = recordMotionGroups()

  return { mount, unmount: () => mounted.unmount(), params, scene, episodes, holds, gestures, moods, baselines, idleDrives, motionGroups, chatControls, playCard: onAct.mock.calls[0][0], override: useNaturalPerformanceOverride() }
}

/**
 * Wraps a scene's exposed `natural`, which the stage calls through its template ref, so each gesture, mood dose, and
 * face baseline the stage hands the scene's Natural performer is recorded, and reaches the performer when one runs.
 * The test rig may load no model, so the recorder answers even while the scene has no Natural performer.
 */
function recordNaturalOrders(exposed: { natural: () => NaturalOrders | undefined }) {
  const forward = exposed.natural
  const gestures = shallowRef<Array<Parameters<NaturalOrders['gesture']>>>([])
  const moods = shallowRef<MoodDose[]>([])
  const baselines = shallowRef<Array<Parameters<NaturalOrders['setFaceBaseline']>[0]>>([])
  const recorder: NaturalOrders = {
    gesture: (kind, count) => {
      gestures.value = [...gestures.value, [kind, count]]
      forward()?.gesture(kind, count)
    },
    addMood: (dose) => {
      moods.value = [...moods.value, dose]
      forward()?.addMood(dose)
    },
    setFaceBaseline: (baseline) => {
      baselines.value = [...baselines.value, baseline]
      forward()?.setFaceBaseline(baseline)
    },
    idleCue: (kind, intentId) => forward()?.idleCue(kind, intentId),
    wake: () => forward()?.wake(),
    react: reaction => forward()?.react(reaction),
    chatRead: read => forward()?.chatRead(read),
    beat: intervalSeconds => forward()?.beat(intervalSeconds),
    idle: order => forward()?.idle(order),
    cursorEpisode: order => forward()?.cursorEpisode(order),
  }
  exposed.natural = () => recorder
  return { gestures, moods, baselines }
}

describe('stage emotion routing on Live2D', () => {
  afterEach(() => {
    cleanup()
    localStorage.clear()
    vi.restoreAllMocks()
  })

  it('hands a lab emotion to the Natural scene as a banded episode and leaves the motion group alone', async () => {
    const emotion = vi.spyOn(StagePerformanceConductor.prototype, 'emotion')
    const { params, episodes, override } = await renderStage('natural')

    const delivered = until(() => episodes.value.length, count => count === 1)
    override.pulseEmotion('happy', 0.7)

    await delivered
    expect(emotion).toHaveBeenCalledWith(Emotion.Happy, 0.7, 'devtools', undefined)
    expect(episodes.value).toEqual([{
      id: expect.any(String),
      emotion: Emotion.Happy,
      nominal: 0.7,
      // Jitter moves the intensity by at most 0.04 inside the clear band.
      intensity: expect.closeTo(0.7, 1),
      band: 'clear',
      escalation: false,
      // The mind's emotion gesture for the episode.
      gesture: 'laugh',
    }])
    expect(params.currentMotion).toEqual({ group: 'Idle', index: 0 })
  })

  it('plays the ACT motion and its emotion as one cue, with the emotion episode and its hold under Natural', async () => {
    const { params, episodes, holds } = await renderStage('natural')

    const delivered = until(() => episodes.value.length, count => count === 1)
    await useLlmStreamingControlStore().dispatchWith('<|ACT {"emotion":{"name":"happy","intensity":0.7},"motion":"Nod"}|>')
    await delivered

    expect(params.currentMotion).toEqual({ group: 'Nod' })
    expect(episodes.value.map(episode => [episode.emotion, episode.band])).toEqual([[Emotion.Happy, 'clear']])
    expect(holds.value).toHaveLength(1)
  })

  it.each(['universal', 'magic'] as const)('requests only the ACT motion group under %s, without entering the conductor', async (driver) => {
    const emotion = vi.spyOn(StagePerformanceConductor.prototype, 'emotion')
    const { params, motionGroups } = await renderStage(driver)
    const delivered = until(() => motionGroups.value.length, count => count === 1)
    await useLlmStreamingControlStore().dispatchWith('<|ACT {"emotion":{"name":"happy","intensity":0.7},"motion":"Nod"}|>')
    await delivered
    expect(emotion).not.toHaveBeenCalled()
    expect(params.currentMotion).toEqual({ group: 'Nod' })
    expect(motionGroups.value).toEqual(['Nod'])
  })

  it.each(['universal', 'magic'] as const)('plays upstream emotion groups under %s without a mind emotion or fork lease', async (driver) => {
    const { motionGroups } = await renderStage(driver)
    const mind = useCharacterMindStore().mind
    const steps: MindStep[] = []
    const stop = mind.onStep(step => steps.push(step))
    onTestFinished(stop)
    const applied = vi.spyOn(useExpressionStore(), 'applySlots')
    const played = until(() => motionGroups.value.length, count => count === 3)
    for (const name of ['happy', 'happy', 'neutral'])
      await useLlmStreamingControlStore().dispatchWith(`<|ACT ${JSON.stringify({ emotion: name })}|>`)
    await played
    expect(motionGroups.value).toEqual(['Happy', 'Happy', 'Idle'])
    expect(steps.flatMap(step => step.stimuli).filter(stimulus => stimulus.kind === 'emotion')).toEqual([])
    expect(applied).not.toHaveBeenCalled()
    expect(useExpressionStore().leases).toEqual({ face: null, effect: null, prop: null })
  })

  it.each(['universal', 'magic'] as const)('sends an ACT expression to the upstream context under %s', async (driver) => {
    const { scene } = await renderStage(driver)
    const context = scene.props.context as ReturnType<typeof live2d.createLive2D>
    const execute = vi.spyOn(context.expressions, 'execute').mockResolvedValue(true)
    const expression = vi.spyOn(StagePerformanceConductor.prototype, 'expression')
    await useLlmStreamingControlStore().dispatchWith('<|ACT {"expression":"smile"}|>')
    expect(execute).toHaveBeenCalledWith({ name: 'smile' })
    expect(expression).not.toHaveBeenCalled()
  })

  // The T2 scenario sink answers the same two markers in `packages/qa-tools/src/t2/scenario-sink.test.ts`.
  it('sends the mind each part of two ACT cues in marker order, with their strength, source and turn', async () => {
    await renderStage('natural')
    const mind = useCharacterMindStore().mind
    const heard = shallowRef<unknown[][]>([])
    onTestFinished(mind.onStep((step) => {
      for (const stimulus of step.stimuli) {
        if (stimulus.kind === 'cue-gesture')
          heard.value = [...heard.value, [stimulus.gesture, stimulus.count, stimulus.source, stimulus.turnId]]
        else if (stimulus.kind === 'emotion')
          heard.value = [...heard.value, [stimulus.emotion, stimulus.nominal, stimulus.source, stimulus.turnId]]
      }
    }))

    const both = until(() => heard.value.length, count => count === 3)
    const control = useLlmStreamingControlStore()
    await Promise.all([
      control.dispatchWith('<|ACT {"emotion":{"name":" Happy ","intensity":0.7},"look":"away","gesture":"nod","action":"wave"}|>', { turnId: 'first' }),
      control.dispatchWith('<|ACT sad strong|>', { turnId: 'second' }),
    ])
    await both

    expect(heard.value).toEqual([
      ['nod', 2, 'act', 'first'],
      ['happy', 0.7, 'act', 'first'],
      ['sad', 0.9, 'act', 'second'],
    ])
  })

  it('reports a Live2D shrug refusal and plays a declared nod', async () => {
    const { gestures } = await renderStage('natural')
    const mind = useCharacterMindStore().mind
    const answered = new Promise<MindStep>((resolve) => {
      const stop = mind.onStep((step) => {
        if (step.stimuli.some(stimulus => stimulus.kind === 'cue-gesture' && stimulus.gesture === 'shrug')) {
          stop()
          resolve(step)
        }
      })
    })
    await useLlmStreamingControlStore().dispatchWith('<|ACT {"gesture":"shrug"}|>')
    const step = await answered
    expect(step.intents).toEqual([])
    expect(step.refusals).toEqual([{ cause: step.state.seq, kind: 'gesture', reason: 'undeclared' }])
    expect(gestures.value).toEqual([])
    const played = until(() => gestures.value.length, count => count === 1)
    await useLlmStreamingControlStore().dispatchWith('<|ACT {"gesture":{"kind":"nod","count":1}}|>')
    await played
    expect(gestures.value).toEqual([['nod', 1]])
  })

  it('plays a gesture-only ACT cue on the Natural scene', async () => {
    const { gestures, episodes } = await renderStage('natural')

    const played = until(() => gestures.value.length, count => count === 1)
    await useLlmStreamingControlStore().dispatchWith('<|ACT {"gesture":{"kind":"shake","count":3}}|>')
    await played

    expect(gestures.value).toEqual([['shake', 3]])
    expect(episodes.value).toEqual([])
  })

  it.each(['universal', 'magic'] as const)('hands no ACT cue gesture to the scene under %s', async (driver) => {
    // The spy wraps the real method, and a reactive counter lets `until` observe the call the stage makes.
    const original = StagePerformanceConductor.prototype.gesture
    const calls = shallowRef(0)
    vi.spyOn(StagePerformanceConductor.prototype, 'gesture').mockImplementation(function (this: StagePerformanceConductor, ...args: Parameters<StagePerformanceConductor['gesture']>) {
      calls.value++
      return original.apply(this, args)
    })
    const { gestures } = await renderStage(driver)

    const routed = until(() => calls.value, count => count === 1)
    await useLlmStreamingControlStore().dispatchWith('<|ACT {"gesture":"nod"}|>')
    await routed

    expect(gestures.value).toEqual([])
  })

  it('plays a lab gesture request on the Natural scene', async () => {
    const { gestures, override } = await renderStage('natural')

    const played = until(() => gestures.value.length, count => count === 1)
    override.requestGesture('nod', 2)
    await played

    expect(gestures.value).toEqual([['nod', 2]])
  })

  it.each(['universal', 'magic'] as const)('hands no lab gesture request to the scene under %s', async (driver) => {
    // The spy wraps the real method, and a reactive counter lets `until` observe the call the stage makes.
    const original = StagePerformanceConductor.prototype.gesture
    const calls = shallowRef(0)
    vi.spyOn(StagePerformanceConductor.prototype, 'gesture').mockImplementation(function (this: StagePerformanceConductor, ...args: Parameters<StagePerformanceConductor['gesture']>) {
      calls.value++
      return original.apply(this, args)
    })
    const { gestures, override } = await renderStage(driver)

    const routed = until(() => calls.value, count => count === 1)
    override.requestGesture('nod', 2)
    await routed

    expect(gestures.value).toEqual([])
  })

  it('hands no ACT action label to the conductor under Live2D', async () => {
    const action = vi.spyOn(StagePerformanceConductor.prototype, 'action')
    const { episodes } = await renderStage('natural')

    const decided = until(() => episodes.value.length, count => count > 0)
    await useLlmStreamingControlStore().dispatchWith('<|ACT {"emotion":"happy","action":"wave"}|>')
    await decided

    expect(action).not.toHaveBeenCalled()
  })

  it('answers a scene touch under Natural once: the scene reacts, mood is dosed, and the situation records the poke', async () => {
    const { scene, moods } = await renderStage('natural')
    const observeTouch = vi.spyOn(useSituationStore(), 'observeTouch')
    const reactToTouch = vi.fn<NonNullable<StagePerformanceScene['reactToTouch']>>()
    const exposed = scene.exposed as { reactToTouch: NonNullable<StagePerformanceScene['reactToTouch']> }
    exposed.reactToTouch = reactToTouch

    // The mind answers in the call stack of the scene's event.
    scene.emit('naturalTouch', { gesture: 'poke', region: 'head', point: { x: 0.5, y: -0.5 } })

    expect(reactToTouch.mock.calls).toEqual([[expect.objectContaining({ kind: 'touch-reaction', gesture: 'poke', region: 'head', point: { x: 0.5, y: -0.5 } })]])
    expect(moods.value).toEqual([expect.objectContaining({ id: 'touch-1-poke', valence: 0, tension: 0 })])
    expect(moods.value[0].arousal).toBeGreaterThan(0)
    expect(observeTouch.mock.calls).toEqual([[{ kind: 'touch', gesture: 'poke', region: 'head', atMs: expect.any(Number) }]])
  })

  /**
   * Prepares the mounted Live2D scene for one press on the character. No model file loads in this test, so the
   * model reports a head hit and records the calls of the touch module. The timers of the touch burst are controlled.
   */
  async function prepareTouch(scene: ComponentInternalInstance) {
    const sceneExposed = scene.exposed as { canvasElement: () => HTMLCanvasElement | undefined }
    await expect.poll(() => sceneExposed.canvasElement()).toBeInstanceOf(HTMLCanvasElement)
    const canvas = sceneExposed.canvasElement()!
    const model = findInstance(scene.subTree, live2d.Live2DModel)!.exposed as {
      touchAt: () => { region: 'head', side: number }
      react: (touch: unknown) => void
      playTouchMotion: (region: string) => void
    }
    model.touchAt = () => ({ region: 'head', side: 0 })
    const react = vi.fn()
    model.react = react
    const playTouchMotion = vi.fn()
    model.playTouchMotion = playTouchMotion
    // A synthetic pointer has no active pointer to capture, so the real call would throw.
    const capture = vi.spyOn(canvas, 'setPointerCapture').mockImplementation(() => {})
    const notifyTouch = vi.spyOn(useAvatarTouchStore(), 'notifyTouch').mockResolvedValue('sent')
    const naturalTouch = vi.spyOn(StagePerformanceConductor.prototype, 'touch')
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    onTestFinished(() => {
      vi.useRealTimers()
    })
    return { canvas, react, playTouchMotion, capture, notifyTouch, naturalTouch }
  }

  /** Presses and releases the primary pointer on the canvas. Returns whether the press held the page from scrolling. */
  function tapCanvas(canvas: HTMLCanvasElement) {
    const pointer = { pointerId: 1, isPrimary: true, button: 0, clientX: 10, clientY: 10, bubbles: true }
    canvas.dispatchEvent(new PointerEvent('pointerdown', { ...pointer, buttons: 1 }))
    const touchStart = new TouchEvent('touchstart', { bubbles: true, cancelable: true })
    canvas.dispatchEvent(touchStart)
    canvas.dispatchEvent(new PointerEvent('pointerup', { ...pointer, buttons: 0 }))
    return touchStart.defaultPrevented
  }

  // Upstream's touch module (moeru-ai/airi#3292) and the Natural touch layer listen on the same canvas.
  // One driver has one decider: under Natural, only the Natural pokes and pets react to a touch.
  it('leaves a press on the character to the Natural touch layer under Natural', async () => {
    const { scene } = await renderStage('natural')
    const { canvas, react, playTouchMotion, capture, notifyTouch, naturalTouch } = await prepareTouch(scene)

    const heldPage = tapCanvas(canvas)
    // The Natural layer of the model reports its gesture with this event.
    scene.emit('naturalTouch', { gesture: 'poke', region: 'head', point: { x: 0, y: 0 } })
    // A touch event of the touch module must not reach the character either.
    scene.emit('touch', { region: 'head', gesture: 'tap', side: 0 })
    vi.advanceTimersByTime(avatarTouchSettleMs)

    expect(capture).not.toHaveBeenCalled()
    expect(heldPage).toBe(false)
    expect(react).not.toHaveBeenCalled()
    expect(playTouchMotion).not.toHaveBeenCalled()
    expect(notifyTouch).not.toHaveBeenCalled()
    expect(naturalTouch).toHaveBeenCalledTimes(1)
    expect(naturalTouch.mock.calls[0][0]).toEqual({ gesture: 'poke', region: 'head', point: { x: 0, y: 0 } })
  })

  it.each(['magic', 'universal'] as const)('gives a press on the character to the touch module under %s', async (driver) => {
    const { scene } = await renderStage(driver)
    const { canvas, react, playTouchMotion, capture, notifyTouch, naturalTouch } = await prepareTouch(scene)

    const heldPage = tapCanvas(canvas)
    vi.advanceTimersByTime(avatarTouchSettleMs)

    expect(capture).toHaveBeenCalledTimes(1)
    expect(heldPage).toBe(true)
    expect(react).toHaveBeenCalledWith({ region: 'head', side: 0, gesture: 'tap' })
    expect(playTouchMotion).toHaveBeenCalledWith('head')
    expect(notifyTouch).toHaveBeenCalledTimes(1)
    expect(notifyTouch).toHaveBeenCalledWith({ region: 'head', taps: 1, pats: 0 })
    expect(naturalTouch).not.toHaveBeenCalled()
  })

  type TurnStart = (chat: ReturnType<typeof useChatStore>, controls: ChatTurnControls, sessionId: string) => Promise<unknown>
  const clearGain = defaultExpressionPerformanceSettings.moodDynamics.clearGain
  it.each<[string, string, number, TurnStart]>([
    ['a touch reaction turn at zero', 'reaction:touch-1', 0, (_chat, controls) => controls.submitReaction({ kind: 'pet-soft', topicText: 'petted your head', eventId: 'touch-1' })],
    ['an unprompted turn at its band gain', 'unprompted-1', clearGain, (_chat, controls) => controls.submitUnprompted({ topicKey: 'qa', topicText: 'QA topic', messageId: 'unprompted-1' })],
    ['a user turn at its band gain', 'user-1', clearGain, (chat, _controls, sessionId) => chat.send({ sessionId, messageId: 'user-1', text: 'hello' })],
  ])('doses the ACT emotion of %s', async (_name, turnId, moodGain, start) => {
    const { episodes, moods, chatControls } = await renderStage('natural')
    const { sessionId, requests } = await holdProviderRequests()

    const started = until(() => requests.value.length, count => count === 1)
    const turn = start(useChatStore(), chatControls, sessionId)
    await started
    const delivered = until(() => episodes.value.length, count => count === 1)
    await useLlmStreamingControlStore().dispatchWith('<|ACT {"emotion":{"name":"happy","intensity":0.6}}|>', { turnId })
    await delivered

    expect(episodes.value.map(episode => [episode.emotion, episode.band])).toEqual([[Emotion.Happy, 'clear']])
    // The mind sends the episode's dose beside it, none for a turn a touch already dosed.
    const [episode] = episodes.value
    const doses = moods.value.filter(dose => dose.id.startsWith(`${episode.id}@`))
    expect(doses).toHaveLength(moodGain === 0 ? 0 : 1)
    if (moodGain > 0)
      expect(doses[0].valence).toBeCloseTo(moodGain * episode.intensity * naturalEmotions.happy.mood[0], 12)
    requests.value[0].release()
    await turn
  })

  it.each(['universal', 'magic'] as const)('plays a motion group for every emotion under %s, repeats and neutral included', async (driver) => {
    const { episodes, motionGroups, override } = await renderStage(driver)

    // The stage watches the pulse sequence, so each pulse waits for the previous one to land.
    // The repeat arrives well inside the 2 s window in which the reaction tracker drops it.
    for (const [index, name] of ['happy', 'happy', 'neutral'].entries()) {
      const played = until(() => motionGroups.value.length, count => count === index + 1)
      override.pulseEmotion(name, 0.7)
      await played
    }

    expect(motionGroups.value).toEqual([
      EMOTION_EmotionMotionName_value[Emotion.Happy],
      EMOTION_EmotionMotionName_value[Emotion.Happy],
      EMOTION_EmotionMotionName_value[Emotion.Neutral],
    ])
    expect(episodes.value).toEqual([])
  })

  it('takes an owner turn as the owner being here, and a notice turn as no sign of the owner', async () => {
    const { scene } = await renderStage('universal')
    const away = () => (scene.props.performance as { away: boolean }).away
    // The desktop has had no input for ten minutes, so only a turn of the owner's own shows that the owner is here.
    const left = until(away, value => value)
    useDesktopActivityStore().setSnapshot({ idleSeconds: 600, locked: false, suspendedAtMs: null, resumedAtMs: null, unlockedAtMs: null, systemAudioLevel: null, screenChange: null, sampledAtMs: Date.now() })
    await left
    const chat = useChatStore()
    const turn = { sessionId: 'session-1', contexts: {}, composedMessage: [], speaks: true }

    // A finished background task reports into the conversation. The owner did not write it.
    await chat.emitBeforeSendHooks('The task finished.', { ...turn, turnId: 'notice-1', message: { role: 'user', content: 'The task finished.', notice: { source: 'recipe:Research' } } })
    await nextTick()
    expect(away()).toBe(true)

    const returned = until(away, value => !value)
    await chat.emitBeforeSendHooks('hello', { ...turn, turnId: 'user-1', message: { role: 'user', content: 'hello' } })
    expect(await returned).toBe(false)
  })

  it('keeps presence idle, plays no Think motion, and shows no placeholder while an unprompted request is undecided', async () => {
    const { scene, motionGroups, chatControls } = await renderStage('universal')
    const { sessionId, requests } = await holdProviderRequests()
    const chat = useChatStore()
    const history = renderHistory()

    const unpromptedStarted = until(() => requests.value.length, count => count === 1)
    const unprompted = chatControls.submitUnprompted({ topicKey: 'qa', topicText: 'QA topic', messageId: 'unprompted-1' })
    await unpromptedStarted
    await nextTick()

    // The request is at the provider, and the model has not decided yet.
    expect(chat.sending).toBe(true)
    expect(scene.props.presence).toEqual(presenceBubbleIdle)
    expect(motionGroups.value).not.toContain(EmotionThinkMotionName)
    expect(history.container.querySelector('[data-chat-message-role="assistant"]')).toBeNull()
    expect(history.container.querySelector(streamingPlaceholder)).toBeNull()

    // A user request in flight shows all three, so the checks above can fail.
    const thinking = until(() => scene.props.presence, presence => presence === presenceBubbleThinking)
    const userStarted = until(() => requests.value.length, count => count === 2)
    const user = chat.send({ sessionId, messageId: 'user-1', text: 'hello' })
    await Promise.all([thinking, userStarted])
    expect(await unprompted).toEqual({ status: 'cancelled' })
    expect(motionGroups.value).toContain(EmotionThinkMotionName)
    await vi.waitFor(() => expect(history.container.querySelector(streamingPlaceholder)).not.toBeNull())

    requests.value[1].release()
    await user
  })

  it('keeps presence idle and plays no Think motion while another character answers', async () => {
    const { scene, motionGroups } = await renderStage('universal')
    const { requests } = await holdProviderRequests()
    const guest = await openGuestSession()
    const chat = useChatStore()

    const started = until(() => requests.value.length, count => count === 1)
    const turn = chat.send({ sessionId: guest.sessionId, messageId: 'guest-1', text: 'hello' })
    await started
    await nextTick()

    expect(chat.sending).toBe(true)
    expect(scene.props.presence).toEqual(presenceBubbleIdle)
    expect((scene.props.performance as { mode: string }).mode).not.toBe('thinking')
    expect(motionGroups.value).not.toContain(EmotionThinkMotionName)

    // The answer moves the guest to the stage, and then the same request is hers.
    const thinking = until(() => scene.props.presence, presence => presence === presenceBubbleThinking)
    await useAiriCardStore().activateCard(guest.guestId)
    await thinking
    requests.value[0].release()
    await turn
  })

  it('follows the typing and the sends of a stage session only', async () => {
    const { scene } = await renderStage('natural')
    const { sessionId } = await holdProviderRequests()
    const guest = await openGuestSession()
    const activity = () => scene.props.chatActivity as { typing: boolean, sentSeq: number }
    const sent: number[] = []
    onTestFinished(useCharacterMindStore().mind.onStep(({ stimuli }) => {
      for (const stimulus of stimuli) {
        if (stimulus.kind === 'chat' && stimulus.cue === 'sent')
          sent.push(stimulus.words)
      }
    }))
    const bus = getSpeechBusContext()
    const type = (session: string) => bus.emit(chatComposerActivityChangedEvent, { sourceId: 'chat-window', sessionId: session, hasDraft: true, lastInputAtMs: Date.now() })
    const before = activity().sentSeq

    type(guest.sessionId)
    bus.emit(chatComposerSentEvent, { sourceId: 'chat-window', sessionId: guest.sessionId, words: 3 })
    await nextTick()
    expect(activity()).toEqual({ typing: false, sentSeq: before })
    expect(sent).toEqual([])

    type(sessionId)
    bus.emit(chatComposerSentEvent, { sourceId: 'chat-window', sessionId, words: 2 })
    await nextTick()
    expect(activity()).toEqual({ typing: true, sentSeq: before + 1 })
    expect(sent).toEqual([2])

    // The composer moves to the other chat with its draft.
    type(guest.sessionId)
    await nextTick()
    expect(activity().typing).toBe(false)
  })

  it.each([true, false])('plays an ACT cue of a stage session only, with speech muted: %s', async (muted) => {
    const { gestures } = await renderStage('natural')
    const { sessionId } = await holdProviderRequests()
    const guest = await openGuestSession()
    useSpeechOutputControlStore().speechMuted = muted
    vi.spyOn(useSpeechStore(), 'createOutput').mockImplementation((_turn, _selection, output) => ({ ...output, synthesize: async () => null }))
    const chat = useChatStore()
    const dispatchWith = vi.spyOn(useLlmStreamingControlStore(), 'dispatchWith')
    const say = async (session: string, turnId: string, kind: string) => {
      const context = { sessionId: session, turnId, message: { role: 'user' as const, content: 'hello' }, contexts: {}, composedMessage: [], speaks: true }
      await chat.emitBeforeMessageComposedHooks('hello', context)
      await chat.emitTokenSpecialHooks(`<|ACT {"gesture":{"kind":"${kind}","count":1}}|>`, context)
      await chat.emitTokenLiteralHooks('Hi.', context)
      await chat.emitStreamEndHooks(context)
    }

    await say(guest.sessionId, 'guest-act', 'shake')
    await vi.waitFor(() => expect(dispatchWith).toHaveBeenCalledOnce())
    const played = until(() => gestures.value.length, count => count > 0)
    await say(sessionId, 'stage-act', 'nod')
    await played

    expect(gestures.value).toEqual([['nod', 1]])
  })

  it('stops the look and the acting of a line that still plays when its character leaves the stage', async () => {
    const { scene } = await renderStage('natural')
    const { sessionId } = await holdProviderRequests()
    const guest = await openGuestSession()
    await loadSpeechGate(useAudioContext().audioContext)
    const exposed = scene.exposed as { onSpeech: StagePerformanceScene['onSpeech'] }
    const forward = exposed.onSpeech
    const heard = shallowRef<string[]>([])
    exposed.onSpeech = (event, turnId, now) => {
      heard.value = [...heard.value, event]
      forward(event, turnId, now)
    }
    // Long enough that the clip still plays when the other character is on stage.
    const audio = pcmWav(48_000, 96_000, index => Math.sin(2 * Math.PI * 220 * index / 48_000) * 10000)
    vi.spyOn(useSpeechStore(), 'createOutput').mockImplementation((_turn, _selection, output) => ({ ...output, synthesize: async () => new Blob([audio], { type: 'audio/wav' }) }))
    const chat = useChatStore()
    const voice = useVoiceStore()
    const context = { sessionId, turnId: 'left-turn', message: { role: 'user' as const, content: 'hello' }, contexts: {}, composedMessage: [], speaks: true }
    const attention = () => (scene.props.performance as { attention: string }).attention

    const started = until(() => heard.value, events => events.includes('clip-start'))
    await chat.emitBeforeMessageComposedHooks('hello', context)
    await chat.emitTokenSpecialHooks('<|ACT {"look":"away"}|>', context)
    await chat.emitTokenLiteralHooks('That was fun!', context)
    await chat.emitStreamEndHooks(context)
    await started
    await vi.waitFor(() => expect(attention()).toBe('aside'))

    const looksBack = until(attention, value => value !== 'aside')
    await useAiriCardStore().activateCard(guest.guestId)
    await looksBack
    // Her voice goes on.
    expect(voice.activeTurns.map(turn => turn.turnId)).toEqual(['left-turn'])
    await until(() => voice.activeTurns, turns => turns.length === 0)
    expect(heard.value).toEqual(['clip-start', 'turn-end'])
  })

  it('plays what a press on a card led to in its own chat, and moves only the character on stage', async () => {
    const { episodes, playCard } = await renderStage('natural')
    const { sessionId } = await holdProviderRequests()
    const guest = await openGuestSession()
    await loadSpeechGate(useAudioContext().audioContext)
    const audio = pcmWav(48_000, 96_000, index => Math.sin(2 * Math.PI * 220 * index / 48_000) * 10000)
    const said: Array<{ text: string, sessionId: string, voice: unknown }> = []
    vi.spyOn(useSpeechStore(), 'createOutput').mockImplementation((turn, voice, output) => ({
      ...output,
      synthesize: async ({ text }) => {
        said.push({ text, sessionId: turn.sessionId, voice })
        return new Blob([audio], { type: 'audio/wav' })
      },
    }))
    const cards = useAiriCardStore()
    const guestVoice = { ...cards.getModules(guest.guestId).speech, voice_id: 'guest-voice' }
    const { getModules } = cards
    vi.spyOn(cards, 'getModules').mockImplementation((id) => {
      const modules = getModules(id)
      return id === guest.guestId ? { ...modules, speech: guestVoice } : modules
    })
    const chat = useChatStore()
    const voice = useVoiceStore()
    const cancelTurn = vi.spyOn(chat, 'cancelTurn')

    // The character of this chat is not on stage, so she speaks with her own voice, and the one on stage does not move.
    playCard({ sessionId: guest.sessionId, emotion: Emotion.Sad, line: 'From a guest.' })
    playCard({ sessionId: guest.sessionId, line: 'And one more.' })
    await until(() => useSpeakingStore().nowSpeaking, speaking => speaking)
    expect(said).toContainEqual({ text: 'From a guest.', sessionId: guest.sessionId, voice: guestVoice })
    expect(voice.activeTurns).toHaveLength(2)
    // The line that plays and the line that waits stop with their chat.
    await chat.deleteSession(guest.sessionId)
    await vi.waitFor(() => expect(voice.activeTurns).toEqual([]))
    expect(episodes.value).toEqual([])

    const moved = until(() => episodes.value.length, count => count > 0)
    playCard({ sessionId, emotion: Emotion.Happy, line: 'Your move.' })
    await moved
    expect(episodes.value.map(episode => episode.emotion)).toEqual([Emotion.Happy])
    await vi.waitFor(() => expect(said.at(-1)).toMatchObject({ text: 'Your move.', sessionId }))
    const [line] = voice.activeTurns
    expect(voice.activeTurns).toEqual([{ sessionId, turnId: expect.any(String) }])

    // The owner writes to another character. The line stops, and the chat holds no turn of it to cancel.
    const other = await useChatSessionStore().createSession(guest.guestId, { setActive: false })
    voice.startResponse({ sessionId: other, turnId: 'reply' })
    await vi.waitFor(() => expect(voice.activeTurns).not.toContainEqual(line))
    expect(cancelTurn).not.toHaveBeenCalled()
    await voice.finishResponse({ sessionId: other, turnId: 'reply' })
  })

  it('consumes a MOOD cue before the streaming-control controller, so it is never dispatched or rejected', async () => {
    await renderStage('universal')
    useSpeechOutputControlStore().speechMuted = true
    const control = useLlmStreamingControlStore()
    const dispatchWith = vi.spyOn(control, 'dispatchWith')
    const rejected: string[] = []
    onTestFinished(control.onRejected(({ special }) => {
      rejected.push(special)
    }))
    const context = { sessionId: 'session-1', turnId: 'mood-1', message: { role: 'user' as const, content: 'hello' }, contexts: {}, composedMessage: [], speaks: true }

    await useChatStore().emitTokenSpecialHooks('<|MOOD brighter: you came back|>', context)
    await useChatStore().emitTokenSpecialHooks('<|MOOD happy|>', context)
    // A stage cue of the same turn still reaches the controller, so the checks below can fail.
    await useChatStore().emitTokenSpecialHooks('<|ACT {"emotion":{"name":"happy","intensity":0.7}}|>', context)

    expect(dispatchWith.mock.calls.map(([special]) => special)).toEqual(['<|ACT {"emotion":{"name":"happy","intensity":0.7}}|>'])
    expect(rejected).toEqual([])
  })

  // ROOT CAUSE:
  // A delete drops the card first and moves the selection after it. The switch was noticed at the first step, when the
  // selection still made her session a stage session, and nothing ran at the second, so her line stayed queued.
  it('ends the queued line of the last character when she is deleted', async () => {
    const { chatControls } = await renderStage('universal')
    const { sessionId, requests } = await holdProviderRequests()
    const chat = useChatStore()
    const cards = useAiriCardStore()

    const started = until(() => requests.value.length, count => count === 1)
    const user = chat.send({ sessionId, messageId: 'user-1', text: 'hello' })
    await started
    const queued = chatControls.submitUnprompted({ topicKey: 'qa', topicText: 'QA topic', messageId: 'queued-1' })
    expect([...cards.cards.keys()]).toEqual([cards.activeCardId])
    await cards.removeCard(cards.activeCardId)

    expect(await queued).toEqual({ status: 'cancelled' })
    requests.value[0].release()
    await user.catch(() => {})
    expect(requests.value).toHaveLength(1)
  })

  it('drops the deferred caption reset of a held unprompted turn that is cancelled', async () => {
    const { chatControls } = await renderStage('universal')
    const { sessionId, requests } = await holdProviderRequests()
    const chat = useChatStore()
    const present = new BroadcastChannel('airi-chat-present')
    const sentinel = new BroadcastChannel('airi-chat-present')
    onTestFinished(() => {
      present.close()
      sentinel.close()
    })
    const received = shallowRef<string[]>([])
    present.onmessage = (event: MessageEvent<{ type: string }>) => {
      received.value = [...received.value, event.data.type]
    }

    const started = until(() => requests.value.length, count => count === 1)
    const unprompted = chatControls.submitUnprompted({ topicKey: 'qa', topicText: 'QA topic', messageId: 'held-1' })
    await started
    await chat.cancelTurn({ sessionId, turnId: 'held-1' })
    expect(await unprompted).toEqual({ status: 'cancelled' })

    // A later literal with the same turn id resets nothing. The sentinel is delivered after any reset it posts.
    await chat.emitTokenLiteralHooks('Hi', {
      sessionId,
      turnId: 'held-1',
      message: { role: 'user', content: 'hello' },
      contexts: {},
      composedMessage: [],
    })
    const delivered = until(() => received.value, types => types.includes('sentinel'))
    sentinel.postMessage({ type: 'sentinel' })
    expect(await delivered).toEqual(['sentinel'])
  })

  it('keeps the caption through a declined unprompted turn, and resets it at the first literal of one that speaks', async () => {
    await renderStage('universal')
    const { sessionId } = await holdProviderRequests()
    useSpeechOutputControlStore().speechMuted = true
    const chat = useChatStore()
    const captions = recordChannel('airi-caption-overlay')
    const turn = (turnId: string) => ({ sessionId, turnId, origin: 'unprompted' as const, message: { role: 'user' as const, content: 'topic' }, contexts: {}, composedMessage: [], speaks: true })

    await chat.emitBeforeMessageComposedHooks('topic', turn('declined'))
    await chat.emitStreamEndHooks(turn('declined'))
    expect(await captions.flush()).toEqual([])

    await chat.emitBeforeMessageComposedHooks('topic', turn('speaks'))
    expect(await captions.flush()).toEqual([])
    await chat.emitTokenLiteralHooks('Hello', turn('speaks'))
    await chat.emitTokenLiteralHooks(' there.', turn('speaks'))
    await chat.emitStreamEndHooks(turn('speaks'))
    expect(await captions.flush()).toEqual([{ type: 'caption-assistant', text: '' }])
  })

  it.each([true, false])('holds the cues after a DELAY and dispatches no MOOD cue, with speech muted: %s', async (muted) => {
    const { gestures } = await renderStage('natural')
    const { sessionId } = await holdProviderRequests()
    useSpeechOutputControlStore().speechMuted = muted
    vi.spyOn(useSpeechStore(), 'createOutput').mockImplementation((_turn, _selection, output) => ({ ...output, synthesize: async () => null }))
    const chat = useChatStore()
    const dispatchWith = vi.spyOn(useLlmStreamingControlStore(), 'dispatchWith')
    const context = { sessionId, turnId: 'paced', message: { role: 'user' as const, content: 'hello' }, contexts: {}, composedMessage: [], speaks: true }
    const times: number[] = []
    onTestFinished(watch(gestures, () => times.push(performance.now()), { flush: 'sync' }))
    const played = until(() => gestures.value.length, count => count === 2)

    await chat.emitBeforeMessageComposedHooks('hello', context)
    for (const special of ['<|ACT {"gesture":{"kind":"nod","count":1}}|>', '<|MOOD brighter: hello|>', '<|DELAY 0.2|>', '<|ACT {"gesture":{"kind":"shake","count":1}}|>'])
      await chat.emitTokenSpecialHooks(special, context)
    await chat.emitStreamEndHooks(context)
    await played

    expect(gestures.value).toEqual([['nod', 1], ['shake', 1]])
    // A timer can fire up to a millisecond early on this clock.
    expect(times[1] - times[0]).toBeGreaterThanOrEqual(199)
    expect(dispatchWith.mock.calls.some(([special]) => special.includes('MOOD'))).toBe(false)
  })

  it('stops the voice of a stage that unmounts while she speaks, and speaks the next reply once after a remount', async () => {
    const { mount, unmount } = await renderStage('natural')
    const { sessionId } = await holdProviderRequests()
    await loadSpeechGate(useAudioContext().audioContext)
    const clip = (samples: number) => new Blob([pcmWav(48_000, samples, index => Math.sin(2 * Math.PI * 220 * index / 48_000) * 10000)], { type: 'audio/wav' })
    vi.spyOn(useSpeechStore(), 'createOutput').mockImplementation((_turn, _selection, output) => ({ ...output, synthesize: async ({ text }) => clip(text === 'Long line.' ? 480_000 : 4800) }))
    const clipStart = vi.spyOn(StagePerformanceConductor.prototype, 'clipStart')
    const clipEnd = vi.spyOn(StagePerformanceConductor.prototype, 'clipEnd')
    const captions = recordChannel('airi-caption-overlay')
    const chat = useChatStore()
    const voice = useVoiceStore()
    const speaking = useSpeakingStore()
    const say = async (turnId: string, text: string) => {
      const context = { sessionId, turnId, message: { role: 'user' as const, content: 'hello' }, contexts: {}, composedMessage: [], speaks: true }
      const shown = until(() => captions.messages.value, all => all.some(message => message.text === text))
      await chat.emitBeforeMessageComposedHooks('hello', context)
      await chat.emitTokenLiteralHooks(text, context)
      await chat.emitStreamEndHooks(context)
      await shown
    }

    await say('left', 'Long line.')
    const quiet = until(() => speaking.nowSpeaking, value => !value)
    await unmount()
    expect(voice.activeTurns).toEqual([])
    await quiet
    expect(clipEnd.mock.calls.map(([turnId, , status]) => [turnId, status])).toEqual([['left', 'stopped']])
    await captions.flush()

    await mount()
    await nextTick()
    await say('next', 'Next line.')
    await until(() => voice.activeTurns, turns => turns.length === 0)
    expect((await captions.flush()).map(message => message.text)).toEqual(['', 'Next line.'])
    expect(clipStart.mock.calls.map(([turnId]) => turnId)).toEqual(['left', 'next'])
    expect(clipEnd.mock.calls.map(([turnId, , status]) => [turnId, status])).toEqual([['left', 'stopped'], ['next', 'ended']])
  })

  // ROOT CAUSE:
  //
  // The caption is fed by the text of each played clip. A face alone in a segment is never synthesized,
  // so no clip carried it, and the caption lost a face that the chat bubble kept.
  it('captions an ASCII face that forms its own segment after the clip before it, without synthesizing it', async () => {
    await renderStage('universal')
    await loadSpeechGate(useAudioContext().audioContext)
    const cards = useAiriCardStore()
    await cards.initialize()
    const sessions = useChatSessionStore()
    await sessions.initialize()
    const sessionId = sessions.activeSessionId
    onTestFinished(() => sessions.deleteSession(sessionId))
    const synthesized: string[] = []
    // The playback gate announces a clip only once a nonzero sample passed it, so the clip must be audible.
    const audio = pcmWav(48_000, 4800, index => Math.sin(2 * Math.PI * 220 * index / 48_000) * 10000)
    vi.spyOn(useSpeechStore(), 'createOutput').mockImplementation((_turn, _selection, output) => ({ ...output, synthesize: async (request) => {
      synthesized.push(request.text)
      return new Blob([audio], { type: 'audio/wav' })
    } }))
    const captions = new BroadcastChannel('airi-caption-overlay')
    onTestFinished(() => captions.close())
    const captioned = shallowRef<string[]>([])
    captions.onmessage = (event: MessageEvent<{ type: string, text: string }>) => {
      // The stage also posts an empty caption to reset the overlay for a new reply.
      if (event.data.type === 'caption-assistant' && event.data.text)
        captioned.value = [...captioned.value, event.data.text]
    }
    const chat = useChatStore()
    const context = { sessionId, turnId: 'face-caption', message: { role: 'user' as const, content: 'hello' }, contexts: {}, composedMessage: [], speaks: true }

    const faceCaptioned = until(() => captioned.value, texts => texts.includes(':3'))
    await chat.emitBeforeMessageComposedHooks('hello', context)
    await chat.emitTokenLiteralHooks('That was fun! :3', context)
    await chat.emitStreamEndHooks(context)

    expect(await faceCaptioned).toEqual(['That was fun!', ':3'])
    expect(synthesized).toEqual(['That was fun!'])
  })

  // Issue #644: the caption stayed until its own 10 s expiry after a Stop.
  it('clears the caption of a turn that the user stops, and leaves a turn that ends or makes way as it is', async () => {
    await renderStage('universal')
    const { sessionId } = await holdProviderRequests()
    await loadSpeechGate(useAudioContext().audioContext)
    const clip = (samples: number) => new Blob([pcmWav(48_000, samples, index => Math.sin(2 * Math.PI * 220 * index / 48_000) * 10000)], { type: 'audio/wav' })
    // The short line ends by itself. The long ones still play when they are interrupted.
    vi.spyOn(useSpeechStore(), 'createOutput').mockImplementation((_turn, _selection, output) => ({ ...output, synthesize: async ({ text }) => clip(text === 'Short line.' ? 4800 : 480_000) }))
    const captions = recordChannel('airi-caption-overlay')
    const present = recordChannel('airi-chat-present')
    const chat = useChatStore()
    const voice = useVoiceStore()
    const speech = useSpeechOutputControlStore()
    const key = (turnId: string) => turnKey({ sessionId, turnId })
    async function say(turnId: string, text: string) {
      const context = { sessionId, turnId, message: { role: 'user' as const, content: 'hello' }, contexts: {}, composedMessage: [], speaks: true }
      const shown = until(() => captions.messages.value, all => all.some(message => message.text === text))
      await chat.emitBeforeMessageComposedHooks('hello', context)
      await chat.emitTokenLiteralHooks(text, context)
      await chat.emitStreamEndHooks(context)
      await shown
    }
    const reset = { type: 'caption-assistant', text: '' }

    await say('ends', 'Short line.')
    await until(() => voice.activeTurns, turns => turns.length === 0)
    expect(await captions.flush()).toEqual([reset, { type: 'caption-assistant', text: 'Short line.', turnKey: key('ends') }])

    await say('makes-way', 'Replaced line.')
    await speech.requestStopSpeaking({ reason: 'manual-chat', sessionId })
    expect(await captions.flush()).toEqual([reset, { type: 'caption-assistant', text: 'Replaced line.', turnKey: key('makes-way') }])

    await say('stopped', 'Stopped line.')
    await present.flush()
    await speech.requestStopSpeaking({ reason: 'manual-chat', sessionId, userStop: true })
    expect(await captions.flush()).toEqual([
      reset,
      { type: 'caption-assistant', text: 'Stopped line.', turnKey: key('stopped') },
      { type: 'caption-assistant', text: '', turnKey: key('stopped') },
    ])
    // The Stop resets nothing else that another chat could still use.
    expect(await present.flush()).toEqual([])
  })

  // A clip whose first sample was already audible announces its start while it stops. When another clip of the turn fails
  // to stop, the playback reports the turn as failed before that announcement.
  it.each([
    ['its only clip', ['Late line.']],
    ['a clip after one that failed to stop', ['Failing line.', 'Late line.']],
  ])('keeps the caption clear after a Stop when %s announces its start late', async (_name, lines) => {
    await renderStage('universal')
    const { sessionId } = await holdProviderRequests()
    const captions = recordChannel('airi-caption-overlay')
    const chat = useChatStore()
    const speaking = useSpeakingStore()
    const playing = shallowRef<string[]>([])
    const stops = Promise.withResolvers<void>()
    onTestFinished(() => stops.resolve())
    vi.spyOn(useSpeechStore(), 'createOutput').mockImplementation((_turn, _selection, output) => ({
      ...output,
      synthesize: async ({ text }) => new Blob([text]),
      playback: new Playback({ nowMs: () => 0, play: (clip) => {
        const text = (clip.audio as Blob).text()
        void text.then((line) => {
          if (line !== 'Late line.')
            clip.onStart?.(0)
          playing.value = [...playing.value, line]
        })
        return {
          done: new Promise<{ throughMs: number }>(() => {}),
          scheduled: Promise.resolve(1000),
          stop: async () => {
            const line = await text
            if (line === 'Failing line.')
              throw new Error('The device is gone')
            await stops.promise
            if (line === 'Late line.')
              clip.onStart?.(0)
            return { throughMs: 10 }
          },
        }
      } }),
    }))
    async function say(turnId: string, texts: string[]) {
      const context = { sessionId, turnId, message: { role: 'user' as const, content: 'hello' }, contexts: {}, composedMessage: [], speaks: true }
      const played = until(() => playing.value, all => texts.every(text => all.includes(text)))
      await chat.emitBeforeMessageComposedHooks('hello', context)
      await chat.emitTokenLiteralHooks(texts.join(' '), context)
      await chat.emitStreamEndHooks(context)
      await played
    }
    await say('stopped', lines)
    await captions.flush()

    const cleared = until(() => captions.messages.value, all => all.length > 0)
    const stopped = useSpeechOutputControlStore().requestStopSpeaking({ reason: 'manual-chat', sessionId, userStop: true })
    // The clear does not wait for the playback, which has not stopped yet.
    const clear = { type: 'caption-assistant', text: '', turnKey: turnKey({ sessionId, turnId: 'stopped' }) }
    expect(await cleared).toEqual([clear])

    // The late clip still moves the mouth, from its start to its end.
    await until(() => speaking.nowSpeaking, value => !value)
    const started = until(() => speaking.nowSpeaking, value => value)
    stops.resolve()
    await started
    await until(() => speaking.nowSpeaking, value => !value)
    await stopped
    expect(await captions.flush()).toEqual([clear])

    await say('next', ['Next line.'])
    expect((await captions.flush()).map(message => message.text)).toEqual(['', 'Next line.'])
  })

  it('uses global performance settings without warnings before cards initialize', async () => {
    const warn = vi.spyOn(console, 'warn')
    const { scene } = await renderStage('natural')

    expect(scene.props.performanceSettings).toMatchObject({
      moodDynamics: defaultExpressionPerformanceSettings.moodDynamics,
    })
    expect(warn).not.toHaveBeenCalledWith(
      expect.stringContaining('[Stage] The performance profile is unavailable'),
      expect.anything(),
    )
  })

  it('passes the performance settings document to the Live2D scene', async () => {
    const { scene } = await renderStage('natural')

    expect(scene.props.performanceSettings).toMatchObject({ bands: true })
    expect(scene.props.cursorAttention).toBe(true)
    expect(scene.props.chatAttention).toBe(true)
    const received = until(() => (scene.props.performanceSettings as { bands: boolean }).bands, bands => !bands)
    await useCharacterBehaviorSettings().update({ emotion: { bands: false }, cursorAttention: false, chatAttention: false })

    expect(await received).toBe(false)
    expect(scene.props.cursorAttention).toBe(false)
    expect(scene.props.chatAttention).toBe(false)
  })

  it('applies the active card\'s mood multipliers to the Natural scene without changing the shared document', async () => {
    const { scene, episodes, override } = await renderStage('natural')
    const cards = useAiriCardStore()
    await cards.initialize()
    const defaults = defaultExpressionPerformanceSettings.moodDynamics
    const sceneMood = () => (scene.props.performanceSettings as ExpressionPerformanceSettings).moodDynamics

    const applied = until(() => sceneMood().valenceTau, tau => tau === 2 * defaults.valenceTau)
    const card = cards.getCard(cards.activeCardId)!
    await cards.updateCard(cards.activeCardId, {
      ...card,
      extensions: { ...card.extensions, airi: { ...card.extensions.airi, modules: { ...card.extensions.airi.modules, performance: { moodGainScale: 0, moodDecayScale: 2 } } } },
    })
    await applied

    expect(sceneMood()).toEqual({
      ...defaults,
      slightGain: 0,
      clearGain: 0,
      strongGain: 0,
      valenceTau: 2 * defaults.valenceTau,
      arousalTau: 2 * defaults.arousalTau,
      tensionTau: 2 * defaults.tensionTau,
    })
    expect(useCharacterBehaviorSettings().document.emotion.moodDynamics).toEqual(defaults)

    // A lab pulse is decided under the same profile, and the scene keeps the scaled mood.
    const delivered = until(() => episodes.value.length, count => count === 1)
    override.pulseEmotion('happy', 0.6)
    await delivered
    expect(sceneMood()).toMatchObject({ clearGain: 0, valenceTau: 2 * defaults.valenceTau })
  })
})

describe('per-signal character profiles at the Natural consumer', () => {
  afterEach(() => {
    cleanup()
    localStorage.clear()
    vi.restoreAllMocks()
  })

  it('consumes a zero-gain turn episode at zero mood when a turnless signal is decided before the Natural frame', async () => {
    const motion = new NaturalMotion({ seed: 41 })
    motion.advance(0)
    // Model.vue queues episodes until its next frame; this queue stands in for it.
    const pending: NaturalEpisode[] = []
    const pinia = createTestPinia()
    let api: ReturnType<typeof useStagePerformanceConductor> | undefined
    render(defineComponent({
      setup() {
        api = useStagePerformanceConductor({
          renderer: () => 'live2d',
          expressionBackend: () => useLive2DExpressionBackend(),
          scene: () => ({ setEmotion: episode => pending.push(episode), applySlots: () => {}, applyHolds: () => {}, onSpeech: () => {}, setMuted: () => {} }),
          capabilities: () => MMD_NATURAL_CAPABILITIES,
          mind: naturalMind({ seed: 7 }),
          mood: () => motion.moodState,
          profile: turnId => turnId === 'turn-a' ? { moodGainScale: 0, moodDecayScale: 2 } : undefined,
        })
        // The scene settings reach Natural through a deferred watch, as through Model.vue.
        watch(api.settings, settings => motion.setPerformanceSettings(settings), { immediate: true })
        return () => h('div')
      },
    }), {
      global: { plugins: [pinia, createSyncedContextPlugin(), createI18n({ legacy: false, locale: 'en', missingWarn: false, fallbackWarn: false, messages: { en: {} } })] },
    })
    const { conductor } = api!

    conductor.startRecording()
    conductor.emotion('happy', 0.6, 'act', 'turn-a')
    conductor.setMuted(true)
    await nextTick()

    // The mind's decision is unchanged: the trace records exactly the dispatched episodes.
    const recorded = conductor.exportTrace()!.entries.flatMap(entry => entry.type === 'signal' && entry.signal.kind === 'reaction' ? [entry.signal.episode] : [])
    expect(pending.map(({ gesture: _gesture, ...episode }) => episode)).toEqual(recorded)
    expect(pending).toHaveLength(1)

    for (const episode of pending)
      motion.impulse(episode)
    motion.advance(0)
    // Two 120 Hz grid steps, so Natural consumes the queued impulse.
    motion.advance(2 / 120)

    expect(motion.moodState.valence).toBe(0)
  })
})

describe('resting face from the replicated character reading', () => {
  const nowMs = Date.UTC(2026, 10, 3, 18)

  afterEach(() => {
    cleanup()
    localStorage.clear()
    vi.restoreAllMocks()
    vi.useRealTimers()
  })

  /** A reading of `cardId` at `nowMs` with `mood`, just after an interaction, so the face is undamped. */
  function readingWith(cardId: string, mood: (resting: CharacterReading['resting']) => CharacterReading['mood']): CharacterReading {
    const context = characterStateContext(nowMs)
    const reading = readCharacter(initialCharacterState(cardId, DEFAULT_CHARACTER_PROFILE, context), DEFAULT_CHARACTER_PROFILE, null, context)
    return { ...reading, mood: mood(reading.resting), lastInteractionAtMs: nowMs }
  }

  const lowMood = (resting: CharacterReading['resting']) => ({ ...resting, valence: -0.6, energy: -0.6 })

  /**
   * Mounts the stage conductor over a scene that hands its face baseline to `motion` and reads `reading`. Fake timers
   * drive the 1 s cadence and the wall clock.
   */
  function mountConductor(motion: NaturalMotion, reading: CharacterReading | null) {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'], now: nowMs })
    const pinia = createTestPinia()
    render(defineComponent({
      setup() {
        useStagePerformanceConductor({
          renderer: () => 'live2d',
          expressionBackend: () => useLive2DExpressionBackend(),
          scene: () => ({ setEmotion: () => {}, applySlots: () => {}, applyHolds: () => {}, onSpeech: () => {}, setMuted: () => {}, natural: () => motion }),
          capabilities: () => MMD_NATURAL_CAPABILITIES,
          mind: naturalMind({ seed: 7 }),
          mood: () => motion.moodState,
          characterReading: () => reading,
        })
        return () => h('div')
      },
    }), {
      global: { plugins: [pinia, createSyncedContextPlugin(), createI18n({ legacy: false, locale: 'en', missingWarn: false, fallbackWarn: false, messages: { en: {} } })] },
    })
  }

  /** Runs ten seconds of fake time: each second the cadence fires, then both controllers take that second's 120 Hz steps. */
  function runTenSeconds(motion: NaturalMotion, control: NaturalMotion, onStep?: (frame: ReturnType<NaturalMotion['advance']>, controlFrame: ReturnType<NaturalMotion['advance']>) => void) {
    let last = { frame: motion.advance(0), control: control.advance(0) }
    for (let second = 1; second <= 10; second++) {
      vi.advanceTimersByTime(1000)
      for (let step = (second - 1) * 120 + 1; step <= second * 120; step++) {
        last = { frame: motion.advance(step / 120), control: control.advance(step / 120) }
        onStep?.(last.frame, last.control)
      }
    }
    return last
  }

  it('lowers the Natural mouth form and changes the blink interval for a low-valence, low-energy reading', () => {
    const motion = new NaturalMotion({ seed: 41 })
    const control = new NaturalMotion({ seed: 41 })
    mountConductor(motion, readingWith('card', lowMood))

    const last = runTenSeconds(motion, control)

    expect(last.frame.face.mouthForm).toBeLessThan(last.control.face.mouthForm - 0.1)
    expect(control.blinkIntervalScale).toBe(1)
    expect(motion.blinkIntervalScale).not.toBe(control.blinkIntervalScale)
  })

  it('leaves the blink interval equal to the no-baseline control for a resting reading', () => {
    const motion = new NaturalMotion({ seed: 41 })
    const control = new NaturalMotion({ seed: 41 })
    mountConductor(motion, readingWith('card', resting => resting))

    const last = runTenSeconds(motion, control)

    expect(motion.blinkIntervalScale).toBe(control.blinkIntervalScale)
    expect(last.frame).toEqual(last.control)
  })

  it('keeps every frame deep-equal to the no-baseline control with no reading', () => {
    const motion = new NaturalMotion({ seed: 41 })
    const control = new NaturalMotion({ seed: 41 })
    mountConductor(motion, null)

    let steps = 0
    runTenSeconds(motion, control, (frame, controlFrame) => {
      steps++
      expect(frame).toEqual(controlFrame)
    })

    expect(steps).toBe(1200)
    expect(motion.blinkIntervalScale).toBe(control.blinkIntervalScale)
  })

  it('sends the stage scene the active card\'s replicated reading each second, and the neutral baseline for another card\'s', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'], now: nowMs })
    const { baselines } = await renderStage('natural')
    // Both stores already exist in the stage's Pinia, so these calls only look them up.
    const characterState = useCharacterStateStore()
    const activeCardId = useAiriCardStore().activeCardId
    const reading = readingWith(activeCardId, lowMood)

    characterState.replicated = { cardId: activeCardId, reading, revision: 1, updatedAtMs: nowMs }
    vi.advanceTimersByTime(1000)
    const sent = baselines.value.at(-1)
    expect(sent).toEqual(faceBaselineOf(reading, nowMs + 1000))
    expect(sent?.mouthForm).toBeLessThan(0)

    // A card switch leaves the previous card's reading replicated until the leader publishes the new card's.
    characterState.replicated = { cardId: `${activeCardId}-previous`, reading, revision: 2, updatedAtMs: nowMs }
    const count = baselines.value.length
    vi.advanceTimersByTime(1000)
    expect(baselines.value).toHaveLength(count + 1)
    expect(baselines.value.at(-1)).toEqual(NEUTRAL_FACE_BASELINE)
  })

  it('sends the active card\'s idle habits with the idle drive each second, and none for a card without them', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'], now: nowMs })
    const { idleDrives } = await renderStage('natural')
    const cards = useAiriCardStore()
    await cards.initialize()
    const card = cards.cards.get(cards.activeCardId)!
    const withProfile = (character: object) => ({ ...card, extensions: { ...card.extensions, airi: { ...card.extensions.airi, modules: { ...card.extensions.airi.modules, character } } } })
    const habits = { families: { postures: 2 }, signature: ['hands-behind'] }

    await cards.updateCard(cards.activeCardId, withProfile({ ...DEFAULT_CHARACTER_PROFILE, habits }))
    vi.advanceTimersByTime(1000)
    expect(idleDrives.value.at(-1)?.habits).toEqual(habits)

    await cards.updateCard(cards.activeCardId, withProfile(DEFAULT_CHARACTER_PROFILE))
    vi.advanceTimersByTime(1000)
    expect(idleDrives.value.at(-1)).not.toHaveProperty('habits')
  })
})

describe('stage emotion routing on Tachie', () => {
  afterEach(() => {
    cleanup()
    localStorage.clear()
    vi.restoreAllMocks()
  })

  it('hands the Tachie scene an archive emotion for love, flustered, and sleepy and leaves the original emotions as they are', async () => {
    const pinia = createTestPinia()
    useSettingsStageModel().setStageModelRenderer('tachie')
    const tachie = await import('@proj-airi/stage-ui-tachie')

    let host = null as ComponentInternalInstance | null
    render(defineComponent({
      setup() {
        host = getCurrentInstance()
        return () => h('div', { style: 'width:640px;height:480px' }, [h(Stage)])
      },
    }), {
      global: { plugins: [pinia, createSyncedContextPlugin(), createI18n({ legacy: false, locale: 'en', missingWarn: false, fallbackWarn: false, messages: { en: {} } })] },
    })
    await nextTick()

    // The recorder replaces the exposed call the stage makes; no archive is loaded, so nothing is forwarded.
    const exposed = findInstance(host?.subTree, tachie.TachieScene)!.exposed as { setEmotion: (emotion: string, intensity?: number) => void }
    const calls = shallowRef<Array<[string, number | undefined]>>([])
    exposed.setEmotion = (emotion, intensity) => {
      calls.value = [...calls.value, [emotion, intensity]]
    }

    // The stage watches the pulse sequence, so each pulse waits for the previous one to land.
    const override = useNaturalPerformanceOverride()
    for (const [index, name] of ['love', 'flustered', 'sleepy', 'sad'].entries()) {
      const delivered = until(() => calls.value.length, count => count === index + 1)
      override.pulseEmotion(name, 0.7)
      await delivered
    }

    expect(calls.value).toEqual([['happy', 0.7], ['awkward', 0.7], ['neutral', 0.7], ['sad', 0.7]])
  })
})

describe('stage performance routing on MMD', () => {
  afterEach(() => {
    cleanup()
    localStorage.clear()
    vi.restoreAllMocks()
  })

  /** The host of the last {@link renderMMD} call. */
  let mmdHost = null as ComponentInternalInstance | null

  /**
   * Selects a display-model id that no Live2D test loads, then shows the MMD renderer.
   *
   * The Live2D and MMD OPFS caches keep one top-level directory per display-model id, and the MMD cache
   * removes a directory whose metadata it did not write. With a Live2D preset id selected, the MMD scene
   * would remove the Live2D cache directory while a Live2D load of an earlier test still reads its textures,
   * which fails that load with unhandled "Texture loading error" rejections.
   */
  async function showMMDRenderer() {
    const stageModel = useSettingsStageModel()
    stageModel.stageModelSelected = 'mmd-routing-test'
    // The load publishes the renderer of the selected model, so it finishes before the test sets MMD.
    await stageModel.updateStageModel()
    stageModel.setStageModelRenderer('mmd')
  }

  async function renderMMD(component: Component = Stage, props: Record<string, unknown> = {}) {
    const pinia = createTestPinia()
    await showMMDRenderer()
    await useMMDPerformanceSettings().setMotionDriver('mmd-routing-test', 'natural')
    mmdHost = null
    render(defineComponent({
      setup() {
        mmdHost = getCurrentInstance()
        return () => h('div', { style: 'width:640px;height:480px' }, [h(component, props)])
      },
    }), {
      global: { plugins: [pinia, createSyncedContextPlugin(), createI18n({ legacy: false, locale: 'en', missingWarn: false, fallbackWarn: false, messages: { en: {} } })] },
    })
    return mountedMMDScene()
  }

  /** The MMD scene that the stage shows now. Stage and PreviewStage load MMDScene on demand, so it appears once its import resolves. */
  async function mountedMMDScene() {
    await expect.poll(() => findInstance(mmdHost?.subTree, MMDScene)).toBeDefined()
    return findInstance(mmdHost?.subTree, MMDScene)!
  }

  /** Records the gestures and mood doses the stage hands the MMD scene, through the exposed object it calls. */
  function recordMMDScene(scene: ComponentInternalInstance) {
    const { gestures, moods } = recordNaturalOrders(scene.exposed as { natural: () => NaturalOrders | undefined })
    return { gestures, moods }
  }

  it('plays a gesture-only ACT cue on the MMD Natural scene', async () => {
    const { gestures } = recordMMDScene(await renderMMD())

    const played = until(() => gestures.value.length, count => count === 1)
    await useLlmStreamingControlStore().dispatchWith('<|ACT {"gesture":{"kind":"shake","count":3}}|>')
    await played

    expect(gestures.value).toEqual([['shake', 3]])
  })

  it('answers an MMD scene touch once: mood is dosed and the situation records the poke', async () => {
    const scene = await renderMMD()
    const { moods } = recordMMDScene(scene)
    const observeTouch = vi.spyOn(useSituationStore(), 'observeTouch')

    scene.emit('touch', { gesture: 'poke', region: 'head', point: { x: 0, y: 0 } })

    expect(moods.value).toEqual([expect.objectContaining({ id: 'touch-1-poke' })])
    expect(observeTouch.mock.calls).toEqual([[{ kind: 'touch', gesture: 'poke', region: 'head', atMs: expect.any(Number) }]])
  })

  it('dispatches an ACT happy expression and Natural episode through the MMD scene', async () => {
    const scene = await renderMMD()
    const expressions = useMMDExpressionStore()
    expressions.registerMorphs('mmd-test', [{ index: 0, name: 'smile', category: 2, type: 1 }])
    expressions.updateEntry('mmd:0:smile', { confirmed: true, exposedToLlm: true, kind: 'face', mappings: [{ emotion: 'happy', weight: 1, minBand: 'clear' }] })
    const exposed = scene.exposed as StagePerformanceScene
    const episodes = shallowRef<NaturalEpisode[]>([])
    const slots = shallowRef<Parameters<StagePerformanceScene['applySlots']>[0]>([])
    const forwardSlots = exposed.applySlots
    exposed.setEmotion = (episode) => {
      episodes.value = [...episodes.value, episode]
    }
    exposed.applySlots = (commands, now) => {
      slots.value = [...slots.value, ...commands]
      forwardSlots(commands, now)
    }
    const delivered = until(() => slots.value, commands => commands.some(command => command.expressionId === 'mmd:0:smile'))
    await useLlmStreamingControlStore().dispatchWith('<|ACT {"emotion":{"name":"happy","intensity":0.7},"expression":"smile"}|>')
    await delivered
    expect(episodes.value).toContainEqual(expect.objectContaining({ emotion: 'happy', band: 'clear' }))
    expect(expressions.leases.face?.expressionId).toBe('mmd:0:smile')
  })

  it('hands an ACT action label and its cue gesture to the MMD scene', async () => {
    const scene = await renderMMD()
    const exposed = scene.exposed as StagePerformanceScene
    const actions = shallowRef<Array<Parameters<NonNullable<StagePerformanceScene['action']>>>>([])
    exposed.action = (label, gesture) => {
      actions.value = [...actions.value, [label, gesture]]
    }

    const delivered = until(() => actions.value.length, count => count === 1)
    await useLlmStreamingControlStore().dispatchWith('<|ACT {"emotion":"happy","action":" Wave ","gesture":{"kind":"nod","count":2}}|>')
    await delivered

    expect(actions.value).toEqual([['wave', { kind: 'nod', count: 2 }]])
  })

  it('routes the rest of an ACT cue to the renderer that is selected when each part plays', async () => {
    await renderMMD()
    const { params, motionGroups } = recordMotionGroups()
    const original = StagePerformanceConductor.prototype.gesture
    vi.spyOn(StagePerformanceConductor.prototype, 'gesture').mockImplementation(function (this: StagePerformanceConductor, ...args: Parameters<StagePerformanceConductor['gesture']>) {
      original.apply(this, args)
      useSettingsStageModel().setStageModelRenderer('live2d')
    })
    const action = vi.spyOn(StagePerformanceConductor.prototype, 'action')

    await useLlmStreamingControlStore().dispatchWith('<|ACT {"emotion":"happy","motion":"Nod","gesture":"nod","action":"wave"}|>')

    // MMD plays no motion group, so the Live2D emotion that follows still picks its own group.
    expect(action).not.toHaveBeenCalled()
    expect(motionGroups.value).toEqual(['Happy'])
    expect(params.currentMotion).toEqual({ group: 'Happy' })
  })

  it('requests an exposed MMD action once when the action itself selects a VRM that has no viewer yet', async () => {
    await renderMMD()
    const action = vi.spyOn(StagePerformanceConductor.prototype, 'action').mockImplementation(() => {
      useSettingsStageModel().setStageModelRenderer('vrm')
    })
    const parsed = await useLlmStreamingControlStore().dispatchWith('<|ACT {"action":"wave"}|>')

    expect(parsed).toBe(true)
    expect(action.mock.calls).toEqual([['wave', undefined]])
  })

  it('offers no body port and registers no body tools in the classic window mode', async () => {
    const scene = await renderMMD()

    expect((scene.exposed as { bodyPort: { value: unknown } }).bodyPort.value).toBeNull()
    expect(useLlmToolsStore().tools.filter(tool => tool.id.startsWith('body:'))).toEqual([])
  })

  it('keeps preview-stage usable without performance inputs', async () => {
    // The settings page owns the Live2D context of its preview and hands it over.
    const live2dContext = live2d.createLive2D()
    onTestFinished(() => live2dContext.dispose())
    const scene = await renderMMD(PreviewStage, { live2dContext })
    expect(scene.props.performance).toEqual({ mode: 'idle', attention: 'camera', away: false })
    expect(scene.props.mouthOpenSize).toBe(0)
    expect(scene.props.nowSpeaking).toBe(false)
    expect((scene.exposed as { canvasElement: () => HTMLCanvasElement }).canvasElement()).toBeInstanceOf(HTMLCanvasElement)
  })

  it('sends synthesized speech level to MMD and the conductor, then stops sampling on VRM', async () => {
    await renderMMD()
    const cards = useAiriCardStore()
    await cards.initialize()
    const sessions = useChatSessionStore()
    await sessions.initialize()
    // The card store shows the avatar model of the active card when it initializes, so the stage returns to MMD here.
    await showMMDRenderer()
    const scene = await mountedMMDScene()
    const sessionId = sessions.activeSessionId
    onTestFinished(() => sessions.deleteSession(sessionId))
    const samples = shallowRef<number[]>([])
    const original = StagePerformanceConductor.prototype.sampleVoiceLevel
    vi.spyOn(StagePerformanceConductor.prototype, 'sampleVoiceLevel').mockImplementation(function (this: StagePerformanceConductor, level: number) {
      samples.value = [...samples.value, level]
      return original.call(this, level)
    })
    // A provider boundary supplies PCM WAV; stage playback and both analysers stay real.
    const sampleRate = 48_000
    const pcm = pcmWav(sampleRate, sampleRate / 2, index => Math.sin(2 * Math.PI * 220 * index / sampleRate) * 10000)
    vi.spyOn(useSpeechStore(), 'createOutput').mockImplementation((_turn, _selection, output) => ({ ...output, synthesize: async () => new Blob([pcm], { type: 'audio/wav' }) }))
    const chat = useChatStore()
    const context = { sessionId, turnId: 'mmd-tone', message: { role: 'user' as const, content: 'tone' }, contexts: {}, composedMessage: [], speaks: true }
    const clipStart = vi.spyOn(StagePerformanceConductor.prototype, 'clipStart')
    const clipEnd = vi.spyOn(StagePerformanceConductor.prototype, 'clipEnd')
    const acted = vi.spyOn(SpeechActing.prototype, 'ready')
    const mouthOpened = until(() => scene.props.mouthOpenSize as number, level => level > 0)
    const sampled = until(() => samples.value, levels => levels.some(level => level > 0))
    await chat.emitBeforeMessageComposedHooks('tone', context)
    await chat.emitTokenLiteralHooks('A tone.', context)
    await chat.emitStreamEndHooks(context)
    const [mouth, levels] = await Promise.all([mouthOpened, sampled])
    expect(mouth).toBeGreaterThan(0)
    expect(levels.some(level => level > 0)).toBe(true)

    // A reply of a character who is not on stage has the same voice and lip sync, and her body does not act to it.
    const guest = await openGuestSession()
    await until(() => scene.props.nowSpeaking as boolean, speaking => !speaking)
    // Her own reply reached all three, so the check below can fail.
    expect([clipStart.mock.calls.length, clipEnd.mock.calls.length]).toEqual([1, 1])
    expect(acted).toHaveBeenCalled()
    clipStart.mockClear()
    clipEnd.mockClear()
    acted.mockClear()
    const guestMouth = until(() => scene.props.mouthOpenSize as number, level => level > 0)
    const guestContext = { ...context, sessionId: guest.sessionId, turnId: 'guest-tone' }
    await chat.emitBeforeMessageComposedHooks('tone', guestContext)
    await chat.emitTokenLiteralHooks('A tone.', guestContext)
    await chat.emitStreamEndHooks(guestContext)
    expect(await guestMouth).toBeGreaterThan(0)
    await until(() => scene.props.nowSpeaking as boolean, speaking => !speaking)
    expect([clipStart.mock.calls, clipEnd.mock.calls, acted.mock.calls]).toEqual([[], [], []])

    useSettingsStageModel().setStageModelRenderer('vrm')
    await nextTick()
    const count = samples.value.length
    // Two frame signals prove the canceled RAF does not sample again; no timer sleeps.
    await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
    expect(samples.value).toHaveLength(count)
  })
})
