import type { SpeechAudio, SpeechOutput } from '@proj-airi/core-agent'

import type { VoiceHostSnapshot } from '../services/speech/bus'

import { defineInvoke } from '@moeru/eventa'
import { Playback } from '@proj-airi/pipelines-audio'
import { createPinia, disposePinia } from 'pinia'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createApp, defineComponent, h, nextTick } from 'vue'
import { createI18n } from 'vue-i18n'

import { getSpeechBusContext, speechInputUserSpeakingChangedEvent, voiceGenerationEnded, voiceInputLevel, voiceInterrupt, voiceLevelMonitor, voiceSnapshotChanged } from '../services/speech/bus'
import { useLlmStreamingControlStore } from './ai/chat-llm/streaming-control'
import { useChatStore } from './chat'
import { useHearingStore } from './modules/hearing'
import { useSpeechStore } from './modules/speech'
import { useSettingsAudioDevice } from './settings/audio-device'
import { useVoiceStore } from './voice'

const cleanups: (() => void)[] = []

afterEach(() => {
  cleanups.splice(0).reverse().forEach(cleanup => cleanup())
  vi.restoreAllMocks()
  localStorage.clear()
})

/** Mounts the voice store on the browser microphone adapter and records the user speech changes it sends on the speech bus. */
function mountVoice() {
  const pinia = createPinia()
  let voice!: ReturnType<typeof useVoiceStore>
  let devices!: ReturnType<typeof useSettingsAudioDevice>
  const app = createApp(defineComponent({ setup() {
    // A capture needs a transcriber; Web Speech needs no credentials, and the input is cancelled before it would send.
    useHearingStore().activeTranscriptionProvider = 'browser-web-speech-api'
    voice = useVoiceStore()
    devices = useSettingsAudioDevice()
    return () => h('div')
  } }))
  // The Hearing store loads provider metadata, which reads translations that this test does not need.
  app.use(pinia).use(createI18n({ legacy: false, locale: 'en', messages: { en: {} }, missingWarn: false, fallbackWarn: false }))
  const element = document.body.appendChild(document.createElement('div'))
  app.mount(element)
  const changes: boolean[] = []
  const stopChanges = getSpeechBusContext().on(speechInputUserSpeakingChangedEvent, ({ body }) => {
    if (body)
      changes.push(body.speaking)
  })
  cleanups.push(() => {
    stopChanges()
    app.unmount()
    disposePinia(pinia)
    element.remove()
  })
  return { voice, devices, changes }
}

describe('voice store user speech', () => {
  it('stays false while voice input is off', async () => {
    const { voice, changes } = mountVoice()

    expect(voice.userSpeaking).toBe(false)
    expect(changes).toEqual([])
  })

  it('reports a capturing input until it ends and sends each change on the speech bus', async () => {
    const { voice, devices, changes } = mountVoice()
    // The device list decides which microphone the system default opens. A later choice would replace the input's audio.
    expect(await devices.askPermission()).toBe(true)
    await expect.poll(() => devices.selectedAudioInput).not.toBe('')

    const attempt = voice.beginManual('alice')
    if (!attempt)
      throw new Error('The voice store refused a manual input while the microphone is on')
    await expect.poll(() => attempt.state.phase, { timeout: 10_000 }).toBe('capturing')
    expect(voice.userSpeaking).toBe(true)

    voice.cancelInput()
    expect((await attempt.done).status).toBe('cancelled')
    expect(voice.userSpeaking).toBe(false)
    await expect.poll(() => changes).toEqual([true, false])
  })

  it('does not count an unsent voice draft as user speech while nothing is capturing', async () => {
    const { voice, changes } = mountVoice()

    voice.$patch({ drafts: [{ id: 'draft', sessionId: 'alice', rawText: 'hello', text: 'hello', sending: false }] })
    expect(voice.state).toBeUndefined()
    expect(voice.userSpeaking).toBe(false)

    // The speech bus delivers events in order, so a marker sent after the patch arrives after any change the patch caused.
    await nextTick()
    getSpeechBusContext().emit(speechInputUserSpeakingChangedEvent, { speaking: false })
    await expect.poll(() => changes).toEqual([false])
  })
})

describe('voice store output host', () => {
  it('names each output connection, and detaches when its page hides', () => {
    const { voice } = mountVoice()
    const snapshots: VoiceHostSnapshot[] = []
    const stop = getSpeechBusContext().on(voiceSnapshotChanged, ({ body }) => {
      if (body)
        snapshots.push(body)
    })
    cleanups.push(stop)
    const failOutput = () => {
      throw new Error('This test opens no response')
    }

    const disconnect = voice.connectOutput(failOutput)
    const first = snapshots.at(-1)
    expect(first).toMatchObject({ connected: true, hostId: expect.any(String) })

    // A reload hides the page first. The host leaves the bus then, so no window waits for its answers.
    window.dispatchEvent(new Event('pagehide'))
    expect(snapshots.at(-1)).toEqual({ connected: false, drafts: [] })
    disconnect()
    expect(snapshots.filter(snapshot => !snapshot.connected)).toHaveLength(1)

    cleanups.push(voice.connectOutput(failOutput))
    expect(snapshots.at(-1)).toMatchObject({ connected: true, hostId: expect.any(String) })
    expect(snapshots.at(-1)?.hostId).not.toBe(first?.hostId)
  })
})

describe('voice store microphone switch', () => {
  // The microphone switch ends every input, also dictation in a composer, and the input is cancelled, not submitted.
  it('cancels a capturing input and refuses a new one while the microphone is off', async () => {
    const { voice, devices } = mountVoice()
    // The output host owns the watchers that end inputs and publish levels, as the Stage connects it in the app.
    cleanups.push(voice.connectOutput(() => {
      throw new Error('This test opens no response')
    }))
    expect(await devices.askPermission()).toBe(true)
    await expect.poll(() => devices.selectedAudioInput).not.toBe('')
    const attempt = voice.beginManual('alice')
    if (!attempt)
      throw new Error('The voice store refused a manual input while the microphone is on')
    await expect.poll(() => attempt.state.phase, { timeout: 10_000 }).toBe('capturing')

    devices.off = true

    expect((await attempt.done).status).toBe('cancelled')
    expect(voice.beginManual('alice')).toBeUndefined()
    // Browser test files run in parallel and share storage. Turn the persisted switch back at once.
    devices.off = false
  })

  // A level meter in a menu asks for the level when a hover opens the menu. The host must read it only from the input
  // that the listening preference already holds open, and turning listening off closes the microphone.
  it('publishes a requested level while listening holds the microphone open, and closes it when listening turns off', async () => {
    const { voice, devices } = mountVoice()
    // The output host owns the watchers that end inputs and publish levels, as the Stage connects it in the app.
    cleanups.push(voice.connectOutput(() => {
      throw new Error('This test opens no response')
    }))
    devices.initialize()
    expect(await devices.askPermission()).toBe(true)
    await expect.poll(() => devices.selectedAudioInput).not.toBe('')
    const context = getSpeechBusContext()
    const levels: number[] = []
    cleanups.push(context.on(voiceInputLevel, ({ body }) => body && levels.push(body.level)))

    devices.enabled = true
    expect(devices.heldOpen).toBe(true)
    context.emit(voiceLevelMonitor, { until: Date.now() + 10_000 })

    // The first level waits for the device and the capture worklet, which is slow while other test files run.
    await expect.poll(() => levels.length, { timeout: 10_000 }).toBeGreaterThan(0)
    const track = devices.stream!.getAudioTracks()[0]

    devices.enabled = false
    expect(devices.heldOpen).toBe(false)

    await expect.poll(() => track.readyState).toBe('ended')
  })
})

describe('voice store optional modules', () => {
  it('refuses a manual input while Hearing is off', () => {
    const { voice } = mountVoice()
    useHearingStore().enabled = false

    expect(voice.beginManual('alice')).toBeUndefined()
  })

  it.each([
    { reply: 'an answer to the owner', notice: false, playing: [] },
    { reply: 'another notice', notice: true, playing: ['alice'] },
  ])('lets $reply in another session decide whether an unprompted line plays on', async ({ notice, playing }) => {
    const { voice } = mountVoice()
    useSpeechStore().enabled = true
    const stopped = vi.fn(async () => ({ throughMs: 10 }))
    const played = vi.fn(() => ({ done: new Promise<{ throughMs: number }>(() => {}), stop: stopped }))
    cleanups.push(voice.connectOutput(() => ({
      playback: new Playback({ nowMs: () => 0, play: played }),
      stream: async () => new ReadableStream({ start(controller) {
        controller.enqueue({ audio: new Blob(['speech']), text: 'Hello.' })
      } }),
    })))
    // The generation of her line ends while its playback goes on.
    const line = { sessionId: 'alice', turnId: 'line' }
    voice.startResponse(line, { notice: true })
    await voice.getSpeech(line)!.write('Hello.')
    await expect.poll(() => played.mock.calls.length).toBe(1)
    void voice.finishResponse(line)

    voice.startResponse({ sessionId: 'bob', turnId: 'reply' }, { notice })

    expect(voice.activeTurns.map(turn => turn.sessionId).filter(sessionId => sessionId !== 'bob')).toEqual(playing)
    await expect.poll(() => stopped.mock.calls.length).toBe(notice ? 0 : 1)
  })

  // https://github.com/moeru-ai/airi/issues/3153
  // Disabling Speech stops its synthesis and playback. The response stays open, so the chat turn can finish.
  it('stops speech playback and keeps the turn open when Speech is disabled', async () => {
    const { voice } = mountVoice()
    const settings = useSpeechStore()
    settings.enabled = true
    const turn = { sessionId: 'alice', turnId: 'speech-disabled' }
    const stopped = vi.fn(async () => ({ throughMs: 10 }))
    const played = vi.fn(() => ({ done: new Promise<{ throughMs: number }>(() => {}), stop: stopped }))
    let synthesisSignal: AbortSignal | undefined
    const output: SpeechOutput = {
      playback: new Playback({ nowMs: () => 0, play: played }),
      stream: async (_text, signal) => {
        synthesisSignal = signal
        return new ReadableStream({ start(controller) {
          controller.enqueue({ audio: new Blob(['speech']), text: 'Hello.' })
        } })
      },
    }
    cleanups.push(voice.connectOutput(() => output))
    voice.startResponse(turn)
    await voice.getSpeech(turn)!.write('Hello.')
    await expect.poll(() => played.mock.calls.length).toBe(1)

    settings.enabled = false

    expect(voice.activeTurns).toEqual([turn])
    await expect.poll(() => synthesisSignal?.aborted).toBe(true)
    await expect.poll(() => stopped.mock.calls.length).toBe(1)
    expect(await voice.getSpeech(turn)!.write('Later text.')).toEqual({ status: 'closed' })
    expect(await voice.finishResponse(turn)).toBe('finished')
    expect(voice.activeTurns).toEqual([])
  })
})

// https://github.com/moeru-ai/airi/issues/3153
// ROOT CAUSE:
// Cancelling a response also cancels chat generation and tool handlers. Disabling speech now cancels only its producers and playback.
it('issue #3153: disabling speech preserves the chat turn and its tool handlers', async () => {
  const pinia = createPinia()
  let voice!: ReturnType<typeof useVoiceStore>
  const app = createApp({ setup() {
    voice = useVoiceStore()
    return () => null
  } }).use(pinia).use(createI18n({ legacy: false, locale: 'en', messages: { en: {} }, missingWarn: false, fallbackWarn: false }))
  const container = document.createElement('div')
  app.mount(container)
  cleanups.push(() => {
    app.unmount()
    disposePinia(pinia)
  })

  const settings = useSpeechStore(pinia)
  settings.enabled = true
  const cancelChat = vi.spyOn(useChatStore(pinia), 'cancelTurn')
  const control = useLlmStreamingControlStore(pinia)
  const turn = { sessionId: 'alice', turnId: 'speech-disabled' }
  const generation = control.beginTurn({ turnId: turn.turnId })
  const tool = vi.fn()
  generation.on({ name: 'test.continue', prompt: 'Continue the task.' }, tool)

  const stopped = vi.fn(async () => ({ throughMs: 10 }))
  const played = vi.fn(() => ({ done: new Promise<{ throughMs: number }>(() => {}), stop: stopped }))
  let synthesisSignal: AbortSignal | undefined
  const output: SpeechOutput = {
    playback: new Playback({ nowMs: () => 0, play: played }),
    stream: async (_text, signal) => {
      synthesisSignal = signal
      return new ReadableStream({ start(controller) {
        controller.enqueue({ audio: new Blob(['speech']), text: 'Hello.' })
      } })
    },
  }
  cleanups.push(voice.connectOutput(() => output))
  voice.startResponse(turn)
  await voice.getSpeech(turn)!.write('Hello.')
  await expect.poll(() => played.mock.calls.length).toBe(1)

  settings.enabled = false

  expect(cancelChat).not.toHaveBeenCalled()
  expect(voice.activeTurns).toEqual([turn])
  await expect.poll(() => synthesisSignal?.aborted).toBe(true)
  await expect.poll(() => stopped.mock.calls.length).toBe(1)
  await control.dispatchWith('<|CALL ["test.continue"]|>', { turnId: turn.turnId })
  expect(tool).toHaveBeenCalledOnce()
  expect(await voice.getSpeech(turn)!.write('Later text.')).toEqual({ status: 'closed' })
  expect(await voice.finishResponse(turn)).toBe('finished')
  expect(voice.activeTurns).toEqual([])
  expect(cancelChat).not.toHaveBeenCalled()
  await expect(generation.done).resolves.toEqual({ type: 'completed' })
})

// Several speech inputs can end before the first reply starts. Each input starts its own turn.
// The reply to an older input kept speaking when a newer reply started, so the two replies played at once.
it('stops an older reply of the session when a newer turn starts, and keeps replies of other sessions', async () => {
  const pinia = createPinia()
  let voice!: ReturnType<typeof useVoiceStore>
  const app = createApp({ setup() {
    voice = useVoiceStore()
    return () => null
  } }).use(pinia).use(createI18n({ legacy: false, locale: 'en', messages: { en: {} }, missingWarn: false, fallbackWarn: false }))
  const container = document.createElement('div')
  app.mount(container)
  cleanups.push(() => {
    app.unmount()
    disposePinia(pinia)
  })

  useSpeechStore(pinia).enabled = true
  const chat = useChatStore(pinia)
  const cancelChat = vi.spyOn(chat, 'cancelTurn').mockResolvedValue(undefined)
  // The test has no chat session to store the interruption in.
  const recordInterruption = vi.spyOn(chat, 'receiveInterruption').mockResolvedValue({ status: 'acknowledged' })
  const output: SpeechOutput = {
    playback: new Playback({ nowMs: () => 0, play: () => ({ done: new Promise<{ throughMs: number }>(() => {}), stop: async () => ({ throughMs: 0 }) }) }),
    stream: async () => new ReadableStream({ start(controller) {
      controller.enqueue({ audio: new Blob(['speech']), text: 'Hello.' })
    } }),
  }
  cleanups.push(voice.connectOutput(() => output))

  const older = { sessionId: 'alice', turnId: 'older' }
  const otherSession = { sessionId: 'bob', turnId: 'other' }
  const newer = { sessionId: 'alice', turnId: 'newer' }
  voice.startResponse(older)
  voice.startResponse(otherSession)
  await voice.getSpeech(older)!.write('First answer.')

  voice.startResponse(newer)

  await expect.poll(() => voice.activeTurns).toEqual([otherSession, newer])
  expect(cancelChat).toHaveBeenCalledWith(older)
  expect(recordInterruption).toHaveBeenCalledWith(expect.objectContaining({ turn: older, cause: 'newer-turn' }))
  expect(cancelChat).not.toHaveBeenCalledWith(otherSession)
  expect(cancelChat).not.toHaveBeenCalledWith(newer)
})

// The stop worker chooses the turns of a Stop before the page applies it, so a chosen turn can end in between.
it('reports only the turns that a Stop ended, and records a Stop and a sent message alike', async () => {
  const { voice } = mountVoice()
  const context = getSpeechBusContext()
  // The test has no chat session to cancel a turn or store an interruption in.
  const chat = useChatStore()
  vi.spyOn(chat, 'cancelTurn').mockResolvedValue(undefined)
  const recordInterruption = vi.spyOn(chat, 'receiveInterruption').mockResolvedValue({ status: 'acknowledged' })
  const output: SpeechOutput = {
    playback: new Playback({ nowMs: () => 0, play: () => ({ done: new Promise<{ throughMs: number }>(() => {}), stop: async () => ({ throughMs: 0 }) }) }),
    stream: async () => new ReadableStream(),
  }
  const userStopped: string[] = []
  cleanups.push(voice.connectOutput((turn, userStop) => {
    userStop.addEventListener('abort', () => userStopped.push(turn.turnId))
    return output
  }))
  const ended = { sessionId: 'alice', turnId: 'ended' }
  const stopped = { sessionId: 'bob', turnId: 'stopped' }
  const replaced = { sessionId: 'carol', turnId: 'replaced' }
  voice.startResponse(ended)
  voice.startResponse(stopped)

  // Runs after the host took the request and before it applies the choice.
  let listed: typeof voice.activeTurns = []
  const stopListening = context.on(voiceInterrupt.sendEvent, () => {
    listed = voice.activeTurns
    context.emit(voiceGenerationEnded, { ...ended, status: 'cancelled' })
  })
  await defineInvoke(context, voiceInterrupt)({ reason: 'manual-all', requestId: 'stop', userStop: true })
  stopListening()
  expect(listed).toEqual([ended, stopped])
  expect(recordInterruption.mock.calls).toEqual([[{ eventId: expect.any(String), turn: stopped, cause: 'manual-all', playback: expect.any(Object) }]])
  expect(userStopped).toEqual(['stopped'])

  voice.startResponse(replaced)
  await defineInvoke(context, voiceInterrupt)({ reason: 'manual-chat', sessionId: 'carol', requestId: 'send' })
  expect(userStopped).toEqual(['stopped'])
  expect(recordInterruption).toHaveBeenLastCalledWith({ eventId: expect.any(String), turn: replaced, cause: 'manual-chat', playback: expect.any(Object) })
})

// A notice of finished background work starts a reply in the owner's conversation. It does not answer the owner,
// so it must not cut off the reply that the owner hears. The next message of the owner still stops both.
it('plays a notice reply after the older reply of the session, and a newer turn stops both', async () => {
  const pinia = createPinia()
  let voice!: ReturnType<typeof useVoiceStore>
  const app = createApp({ setup() {
    voice = useVoiceStore()
    return () => null
  } }).use(pinia).use(createI18n({ legacy: false, locale: 'en', messages: { en: {} }, missingWarn: false, fallbackWarn: false }))
  app.mount(document.createElement('div'))
  cleanups.push(() => {
    app.unmount()
    disposePinia(pinia)
  })

  useSpeechStore(pinia).enabled = true
  const chat = useChatStore(pinia)
  const cancelChat = vi.spyOn(chat, 'cancelTurn').mockResolvedValue(undefined)
  // The test has no chat session to store the interruption in.
  const recordInterruption = vi.spyOn(chat, 'receiveInterruption').mockResolvedValue({ status: 'acknowledged' })
  const played: string[] = []
  const playback = new Playback({ nowMs: () => 0, play: (clip) => {
    void (clip.audio as Blob).text().then(text => played.push(text))
    return { done: new Promise<{ throughMs: number }>(() => {}), stop: async () => ({ throughMs: 0 }) }
  } })
  // Each reply plays one clip named after its turn.
  cleanups.push(voice.connectOutput(turn => ({
    playback,
    stream: async () => new ReadableStream<SpeechAudio>({ start(controller) {
      controller.enqueue({ audio: new Blob([turn.turnId]), text: turn.turnId })
    } }),
  })))

  const answer = { sessionId: 'alice', turnId: 'answer' }
  const notice = { sessionId: 'alice', turnId: 'notice' }
  const newer = { sessionId: 'alice', turnId: 'newer' }
  voice.startResponse(answer)
  await voice.getSpeech(answer)!.write('First answer.')
  await expect.poll(() => played).toEqual(['answer'])

  voice.startResponse(notice, { notice: true })
  await voice.getSpeech(notice)!.write('Your task finished.')
  await new Promise(resolve => setTimeout(resolve, 50))
  expect(voice.activeTurns).toEqual([answer, notice])
  expect(played).toEqual(['answer'])
  expect(cancelChat).not.toHaveBeenCalled()
  expect(recordInterruption).not.toHaveBeenCalled()

  voice.startResponse(newer)

  await expect.poll(() => voice.activeTurns).toEqual([newer])
  expect(cancelChat).toHaveBeenCalledWith(answer)
  expect(cancelChat).toHaveBeenCalledWith(notice)
  expect(cancelChat).not.toHaveBeenCalledWith(newer)
})

// A level meter in a menu asks for the level when a hover opens the menu. Users saw the system microphone indicator
// turn on although microphone input was off, because the host opened the microphone for the meter.
it('publishes a requested level only while microphone input holds the microphone open', async () => {
  const pinia = createPinia()
  let voice!: ReturnType<typeof useVoiceStore>
  let devices!: ReturnType<typeof useSettingsAudioDevice>
  const app = createApp({ setup() {
    voice = useVoiceStore()
    devices = useSettingsAudioDevice()
    return () => null
  } }).use(pinia).use(createI18n({ legacy: false, locale: 'en', messages: { en: {} }, missingWarn: false, fallbackWarn: false }))
  app.mount(document.createElement('div'))
  cleanups.push(() => {
    app.unmount()
    disposePinia(pinia)
  })
  const output: SpeechOutput = {
    playback: new Playback({ nowMs: () => 0, play: () => ({ done: new Promise<{ throughMs: number }>(() => {}), stop: async () => ({ throughMs: 0 }) }) }),
    stream: async () => new ReadableStream(),
  }
  cleanups.push(voice.connectOutput(() => output))
  devices.initialize()
  // The device list decides which device the system default opens. A later list change replaces the input.
  expect(await devices.askPermission()).toBe(true)
  await expect.poll(() => devices.selectedAudioInput).not.toBe('')
  await expect.poll(() => devices.stream).toBeUndefined()
  const context = getSpeechBusContext()
  const levels: number[] = []
  cleanups.push(context.on(voiceInputLevel, ({ body }) => body && levels.push(body.level)))
  const openMicrophone = vi.spyOn(navigator.mediaDevices, 'getUserMedia')

  context.emit(voiceLevelMonitor, { until: Date.now() + 5000 })
  await new Promise(resolve => setTimeout(resolve, 200))

  expect(openMicrophone).not.toHaveBeenCalled()
  expect(levels).toEqual([])

  devices.enabled = true
  context.emit(voiceLevelMonitor, { until: Date.now() + 10_000 })

  // The first level waits for the device and the capture worklet, which is slow while other test files run.
  await expect.poll(() => levels.length, { timeout: 10_000 }).toBeGreaterThan(0)
  expect(openMicrophone).toHaveBeenCalledOnce()
  const track = devices.stream!.getAudioTracks()[0]

  // The menu still asks for the level. Turning microphone input off must close the microphone anyway.
  devices.enabled = false

  await expect.poll(() => track.readyState).toBe('ended')
})
