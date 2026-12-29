import type { TurnRef } from '@proj-airi/core-agent'
import type { PlaybackClip } from '@proj-airi/pipelines-audio'

import type { SpeechOutputStage } from './speech-output-host'

import { defineInvoke } from '@moeru/eventa'
import { loadSpeechGate } from '@proj-airi/audio/browser'
import { Playback } from '@proj-airi/pipelines-audio'
import { createPinia, disposePinia } from 'pinia'
import { expect, it, onTestFinished, vi } from 'vitest'
import { createApp } from 'vue'
import { createI18n } from 'vue-i18n'

import { getSpeechBusContext, voiceInterrupt } from '../../services/speech/bus'
import { useAudioContext } from '../../stores/audio'
import { useChatStore } from '../../stores/chat'
import { useSpeechStore } from '../../stores/modules/speech'
import { useVoiceStore } from '../../stores/voice'
import { SpeechOutputHost } from './speech-output-host'

const turn: TurnRef = { sessionId: 'stage', turnId: 'turn' }

interface PlayedClip {
  text: string
  clip: PlaybackClip
  end: () => void
}

/** Runs the real voice store and records, in order, what the host tells the body, the conductor and the stage. */
function mountVoice() {
  const pinia = createPinia()
  let voice!: ReturnType<typeof useVoiceStore>
  const app = createApp({ setup() {
    voice = useVoiceStore()
    return () => null
  } }).use(pinia).use(createI18n({ legacy: false, locale: 'en', messages: { en: {} }, missingWarn: false, fallbackWarn: false }))
  app.mount(document.createElement('div'))
  onTestFinished(() => {
    app.unmount()
    disposePinia(pinia)
    vi.restoreAllMocks()
    localStorage.clear()
  })
  useSpeechStore(pinia).enabled = true
  // The test has no chat session to cancel a turn or store an interruption in.
  vi.spyOn(useChatStore(pinia), 'cancelTurn').mockResolvedValue(undefined)
  vi.spyOn(useChatStore(pinia), 'receiveInterruption').mockResolvedValue({ status: 'acknowledged' })

  const { audioContext } = useAudioContext(pinia)
  const log: unknown[][] = []
  const plays: PlayedClip[] = []
  /** Holds each clip until the test starts and ends it. A stopped clip reports a start that was already audible. */
  const held = { lateStart: false }
  const playback = new Playback<AudioNode>({
    nowMs: () => 0,
    play: (clip) => {
      const done = Promise.withResolvers<{ throughMs: number }>()
      void (clip.audio as Blob).text().then(text => plays.push({ text, clip, end: () => done.resolve({ throughMs: 1 }) }))
      return {
        done: done.promise,
        stop: async () => {
          if (held.lateStart)
            clip.onStart?.(0)
          return { throughMs: 0 }
        },
      }
    },
  })

  function createHost(stage: Partial<SpeechOutputStage> = {}) {
    const host = new SpeechOutputHost({
      audioContext,
      destination: audioContext.destination,
      voice,
      conductor: {
        clipStart: turnId => log.push(['conductor start', turnId]),
        clipEnd: (turnId, _clipId, status) => log.push(['conductor end', turnId, status]),
      },
      body: () => ({
        speechLead: () => 0,
        speak: stresses => log.push(['body speaks', stresses !== null]),
        cancelSpeech: () => log.push(['body cancels']),
      }),
      onActingReport: () => {},
    })
    host.trackActedClips()
    const disconnect = host.connect({
      movesStage: sessionId => sessionId === 'stage',
      playSpecial: (special, { turnId }) => log.push(['special', special, turnId]),
      showText: ({ turnId }, text) => log.push(['text', text, turnId]),
      clearText: ({ turnId }) => log.push(['clear', turnId]),
      clipStarted: (showText, text) => {
        log.push(['count'])
        showText(text)
      },
      clipEnded: () => log.push(['uncount']),
      selectProvider: (_turn, output) => ({ ...output, playback, synthesize: async ({ text }) => new Blob([text]) }),
      ...stage,
    })
    onTestFinished(disconnect)
    return { host, disconnect }
  }

  /** The clip that plays `text`, once the playback received it. */
  const played = (text: string) => vi.waitFor(() => {
    const play = plays.find(play => play.text === text)
    if (!play)
      throw new Error(`No clip plays ${text}`)
    return play
  })
  const ready = ({ clip }: PlayedClip) => clip.onReady?.({ samples: new Float32Array(480), sampleRate: 48_000, offsetMs: 0, playableAtMs: 0, first: true })
  const userStop = () => defineInvoke(getSpeechBusContext(), voiceInterrupt)({ reason: 'manual-all', requestId: 'stop', userStop: true })
  return { voice, audioContext, log, held, createHost, played, ready, userStop }
}

it('tells the body and the conductor of a clip before the stage counts it, and plays a special before the next clip', async () => {
  const { voice, log, createHost, played, ready } = mountVoice()
  createHost()
  voice.startResponse(turn)
  const speech = voice.getSpeech(turn)!
  await speech.write('First line. ')
  speech.special('<|ACT {}|>')
  await speech.write('Second line.')
  const finished = voice.finishResponse(turn)

  for (const text of ['First line.', 'Second line.']) {
    const play = await played(text)
    ready(play)
    play.clip.onStart?.(0)
    play.end()
  }
  await finished

  const clip = (text: string) => [
    ['body speaks', true],
    ['conductor start', 'turn'],
    ['count'],
    ['text', text, 'turn'],
    ['body speaks', false],
    ['conductor end', 'turn', 'ended'],
    ['uncount'],
  ]
  expect(log).toEqual([...clip('First line.'), ['special', '<|ACT {}|>', 'turn'], ...clip('Second line.')])
})

it('counts and captions the clip of another character without the body or the conductor', async () => {
  const { voice, log, createHost, played, ready } = mountVoice()
  createHost()
  const guest = { sessionId: 'guest', turnId: 'guest-turn' }
  voice.startResponse(guest)
  await voice.getSpeech(guest)!.write('A guest line.')
  const finished = voice.finishResponse(guest)
  const play = await played('A guest line.')
  ready(play)
  play.clip.onStart?.(0)
  play.end()
  await finished

  expect(log).toEqual([['count'], ['text', 'A guest line.', 'guest-turn'], ['uncount']])
})

it('reports no end of a clip that still plays when another character takes the stage, and still counts it', async () => {
  const { voice, log, createHost, played, ready } = mountVoice()
  const { host } = createHost()
  voice.startResponse(turn)
  await voice.getSpeech(turn)!.write('Her line.')
  const finished = voice.finishResponse(turn)
  const play = await played('Her line.')
  ready(play)
  play.clip.onStart?.(0)
  log.length = 0

  host.releaseActing()
  play.end()
  await finished

  expect(log).toEqual([['body cancels'], ['uncount']])
})

it('reports the end of a clip whose acting was cleared because no turn is active', async () => {
  const { voice, log, createHost, played, ready } = mountVoice()
  const { host } = createHost()
  voice.startResponse(turn)
  await voice.getSpeech(turn)!.write('Her line.')
  const finished = voice.finishResponse(turn)
  const play = await played('Her line.')
  ready(play)
  play.clip.onStart?.(0)
  log.length = 0

  host.clearActing()
  play.end()
  await finished

  expect(log).toEqual([['body cancels'], ['conductor end', 'turn', 'ended'], ['uncount']])
})

it('clears the caption once when the user stops a turn, and counts a clip that starts late without its text', async () => {
  const { voice, log, held, createHost, played, userStop } = mountVoice()
  createHost()
  held.lateStart = true
  voice.startResponse(turn)
  await voice.getSpeech(turn)!.write('A late line.')
  void voice.finishResponse(turn)
  await played('A late line.')

  await userStop()
  await vi.waitFor(() => expect(log.at(-1)).toEqual(['uncount']))

  expect(log).toEqual([['clear', 'turn'], ['conductor start', 'turn'], ['count'], ['conductor end', 'turn', 'stopped'], ['uncount']])
})

it('ends only the prepared acting of a clip that stops before it is heard', async () => {
  const { voice, log, createHost, played, ready, userStop } = mountVoice()
  createHost()
  voice.startResponse(turn)
  await voice.getSpeech(turn)!.write('Never heard.')
  void voice.finishResponse(turn)
  ready(await played('Never heard.'))

  await userStop()
  await vi.waitFor(() => expect(log.at(-1)).toEqual(['body speaks', false]))

  expect(log).toEqual([['clear', 'turn'], ['body cancels'], ['body speaks', false]])
})

it('stops its own playback when it disconnects while she speaks, and the next host speaks each clip once', async () => {
  const { voice, audioContext, log, createHost } = mountVoice()
  await loadSpeechGate(audioContext)
  const openGate = vi.spyOn(voice, 'openSpeechGate')
  // A 16-bit mono WAV at 8 kHz whose samples all are 0x4040, so that the gate hears it from its first sample.
  const tone = (seconds: number) => {
    const bytes = new Uint8Array(44 + seconds * 16_000).fill(0x40)
    const view = new DataView(bytes.buffer)
    bytes.set(new TextEncoder().encode('RIFF    WAVEfmt '))
    view.setUint32(4, bytes.length - 8, true)
    view.setUint32(16, 16, true)
    view.setUint16(20, 1, true)
    view.setUint16(22, 1, true)
    view.setUint32(24, 8000, true)
    view.setUint32(28, 16_000, true)
    view.setUint16(32, 2, true)
    view.setUint16(34, 16, true)
    bytes.set(new TextEncoder().encode('data'), 36)
    view.setUint32(40, bytes.length - 44, true)
    return new Blob([bytes], { type: 'audio/wav' })
  }
  const ownPlayback: Partial<SpeechOutputStage> = {
    selectProvider: (_turn, output) => ({ ...output, synthesize: async ({ text }) => tone(text === 'Long line.' ? 30 : 0.2) }),
  }
  const events = (name: string) => log.filter(([event]) => event === name)
  const first = createHost(ownPlayback)
  expect(() => createHost(ownPlayback)).toThrow('Voice output host is already connected')

  voice.startResponse(turn)
  await voice.getSpeech(turn)!.write('Long line.')
  void voice.finishResponse(turn)
  await vi.waitFor(() => expect(events('text')).toEqual([['text', 'Long line.', 'turn']]), { timeout: 5000 })
  expect(openGate.mock.calls.map(([opened]) => opened)).toEqual([turn])
  first.disconnect()
  await vi.waitFor(() => expect(events('uncount')).toHaveLength(1), { timeout: 5000 })
  expect(events('conductor end')).toEqual([['conductor end', 'turn', 'stopped']])
  expect(events('clear')).toEqual([])

  log.length = 0
  createHost(ownPlayback)
  const next = { sessionId: 'stage', turnId: 'next' }
  voice.startResponse(next)
  await voice.getSpeech(next)!.write('Next line.')
  await voice.finishResponse(next)
  expect(log.filter(([event]) => event !== 'body speaks')).toEqual([
    ['conductor start', 'next'],
    ['count'],
    ['text', 'Next line.', 'next'],
    ['conductor end', 'next', 'ended'],
    ['uncount'],
  ])
})
