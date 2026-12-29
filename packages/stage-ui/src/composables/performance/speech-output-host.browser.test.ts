import type { TurnRef } from '@proj-airi/core-agent'
import type { PlaybackClip } from '@proj-airi/pipelines-audio'

import type { SpeechOutputStage } from './speech-output-host'

import { defineInvoke } from '@moeru/eventa'
import { loadSpeechGate } from '@proj-airi/audio/browser'
import { toWavFromPCM16 } from '@proj-airi/audio/encoding'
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
  const listeners = new Map<string, () => void>()
  function record(entry: [event: string, ...details: unknown[]]) {
    log.push(entry)
    listeners.get(entry[0])?.()
  }
  /** Resolves at the next record of `event`. Call it before the action that causes the event. */
  const next = (event: string) => new Promise<void>(resolve => listeners.set(event, resolve))
  const plays = new Map<string, PromiseWithResolvers<PlayedClip>>()
  function playOf(text: string) {
    const play = plays.get(text) ?? Promise.withResolvers<PlayedClip>()
    plays.set(text, play)
    return play
  }
  /** Holds each clip until the test starts and ends it. A stopped clip reports a start that was already audible. */
  const held = { lateStart: false }
  const playback = new Playback<AudioNode>({
    nowMs: () => 0,
    play: (clip) => {
      const done = Promise.withResolvers<{ throughMs: number }>()
      void (clip.audio as Blob).text().then(text => playOf(text).resolve({ clip, end: () => done.resolve({ throughMs: 1 }) }))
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
        clipStart: turnId => record(['conductor start', turnId]),
        clipEnd: (turnId, _clipId, status) => record(['conductor end', turnId, status]),
      },
      body: () => ({
        speechLead: () => 0,
        speak: stresses => record(['body speaks', stresses !== null]),
        cancelSpeech: () => record(['body cancels']),
      }),
      onActingReport: () => {},
    })
    host.trackActedClips()
    const disconnect = host.connect({
      movesStage: sessionId => sessionId === 'stage',
      playSpecial: (special, { turnId }) => record(['special', special, turnId]),
      showText: ({ turnId }, text) => record(['text', text, turnId]),
      clearText: ({ turnId }) => record(['clear', turnId]),
      clipStarted: (showText, text) => {
        record(['count'])
        showText(text)
      },
      clipEnded: () => record(['uncount']),
      selectProvider: (_turn, output) => ({ ...output, playback, synthesize: async ({ text }) => new Blob([text]) }),
      ...stage,
    })
    onTestFinished(disconnect)
    return { host, disconnect }
  }

  /** The clip that plays `text`, once the playback received it. */
  const played = (text: string) => playOf(text).promise
  const ready = ({ clip }: PlayedClip) => clip.onReady?.({ samples: new Float32Array(480), sampleRate: 48_000, offsetMs: 0, playableAtMs: 0, first: true })
  const userStop = () => defineInvoke(getSpeechBusContext(), voiceInterrupt)({ reason: 'manual-all', requestId: 'stop', userStop: true })
  return { voice, audioContext, log, next, held, createHost, played, ready, userStop }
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
  const { voice, log, next, held, createHost, played, userStop } = mountVoice()
  createHost()
  held.lateStart = true
  voice.startResponse(turn)
  await voice.getSpeech(turn)!.write('A late line.')
  const finished = voice.finishResponse(turn)
  await played('A late line.')

  const ended = next('uncount')
  await userStop()
  await ended
  await finished

  expect(log).toEqual([['clear', 'turn'], ['conductor start', 'turn'], ['count'], ['conductor end', 'turn', 'stopped'], ['uncount']])
})

it('ends only the prepared acting of a clip that stops before it is heard', async () => {
  const { voice, log, next, createHost, played, ready, userStop } = mountVoice()
  createHost()
  voice.startResponse(turn)
  await voice.getSpeech(turn)!.write('Never heard.')
  const finished = voice.finishResponse(turn)
  ready(await played('Never heard.'))

  const released = next('body speaks')
  await userStop()
  await released
  await finished

  expect(log).toEqual([['clear', 'turn'], ['body cancels'], ['body speaks', false]])
})

it('stops its own playback when it disconnects while she speaks, and the next host speaks each clip once', async () => {
  const { voice, audioContext, log, next, createHost } = mountVoice()
  await loadSpeechGate(audioContext)
  const openGate = vi.spyOn(voice, 'openSpeechGate')
  // Every sample is 0x4040, so that the gate hears the clip from its first sample.
  const tone = (seconds: number) => new Blob([toWavFromPCM16(new Uint8Array(seconds * 16_000).fill(0x40), 8000)], { type: 'audio/wav' })
  const ownPlayback: Partial<SpeechOutputStage> = {
    selectProvider: (_turn, output) => ({ ...output, synthesize: async ({ text }) => tone(text === 'Long line.' ? 30 : 0.2) }),
  }
  const events = (name: string) => log.filter(([event]) => event === name)
  const first = createHost(ownPlayback)

  voice.startResponse(turn)
  const shown = next('text')
  await voice.getSpeech(turn)!.write('Long line.')
  const finished = voice.finishResponse(turn)
  await shown
  expect(events('text')).toEqual([['text', 'Long line.', 'turn']])
  expect(openGate.mock.calls.map(([opened]) => opened)).toEqual([turn])
  const ended = next('uncount')
  first.disconnect()
  await ended
  await finished
  expect(events('uncount')).toHaveLength(1)
  expect(events('conductor end')).toEqual([['conductor end', 'turn', 'stopped']])
  expect(events('clear')).toEqual([])

  log.length = 0
  createHost(ownPlayback)
  const nextTurn = { sessionId: 'stage', turnId: 'next' }
  voice.startResponse(nextTurn)
  await voice.getSpeech(nextTurn)!.write('Next line.')
  await voice.finishResponse(nextTurn)
  expect(log.filter(([event]) => event !== 'body speaks')).toEqual([
    ['conductor start', 'next'],
    ['count'],
    ['text', 'Next line.', 'next'],
    ['conductor end', 'next', 'ended'],
    ['uncount'],
  ])
})
