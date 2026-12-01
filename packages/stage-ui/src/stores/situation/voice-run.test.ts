import type { VoiceView } from '@proj-airi/character-mind'

import type { VoiceStimulus } from '../../composables/performance/mind-voice'

import { initialSituationState, initialUrgeMemory, userGateMemoryOf } from '@proj-airi/stage-shared/situation'
import { describe, expect, it } from 'vitest'

import { VoiceRunLink } from './voice-run'

/** The link never reads the view; it only builds it when a mind receives the tick. */
function viewOf(link: VoiceRunLink): () => VoiceView {
  return () => ({
    run: link.run,
    situation: initialSituationState,
    threads: { threads: { threads: [] } },
    local: { dayKey: '1970-01-01', minuteOfDay: 0 },
    sessionId: 'chat-a',
    signals: { userSpeaking: false, userTyping: false, characterSpeaking: false, generating: false, queued: 0, desktopFresh: true, foregroundFresh: true, stageVisible: true },
    settings: { enabled: true, chattiness: 0.5, dontDisturb: false, quietApps: [], speakDuringGames: true },
    moodFactor: 1,
    unpromptedPending: false,
  })
}

function connectMind(link: VoiceRunLink) {
  const received: VoiceStimulus[] = []
  const disconnect = link.connect(stimulus => received.push(stimulus))
  return { received, disconnect, kinds: () => received.map(stimulus => stimulus.kind) }
}

const spoken = (turnId: string) => ({ kind: 'voice-outcome', turnId, outcome: 'spoken' }) as const

describe('voiceRunLink', () => {
  it('holds reports until a connected mind ticks in the run, then sends the newest of each kind after the tick', () => {
    const link = new VoiceRunLink()
    link.start(null)
    link.report(spoken('a'))
    link.report({ kind: 'user-turn' })
    link.report(spoken('b'))
    const mind = connectMind(link)
    expect(mind.received).toEqual([])

    expect(link.tick(false, viewOf(link))).toBe(true)
    link.report({ kind: 'user-turn' })

    expect(mind.received.slice(1)).toEqual([{ kind: 'user-turn' }, spoken('b'), { kind: 'user-turn' }])
  })

  it('holds reports again in a new run until the mind ticks in it', () => {
    const link = new VoiceRunLink()
    link.start(null)
    const mind = connectMind(link)
    link.tick(false, viewOf(link))

    link.stop()
    link.start(null)
    link.report({ kind: 'user-turn' })
    expect(mind.kinds()).toEqual(['voice-tick'])

    link.tick(false, viewOf(link))
    expect(mind.kinds()).toEqual(['voice-tick', 'voice-tick', 'user-turn'])
  })

  it('drops the reports held before "Delete all data"', () => {
    const link = new VoiceRunLink()
    link.start(null)
    link.report({ kind: 'user-turn' })
    link.report(spoken('a'))

    link.forget()
    const mind = connectMind(link)
    link.tick(false, viewOf(link))

    expect(mind.kinds()).toEqual(['voice-tick'])
  })

  it('ticks no mind while the run is stopped, and keeps the newest connection when an older one disconnects', () => {
    const link = new VoiceRunLink()
    const old = connectMind(link)
    expect(link.tick(false, viewOf(link))).toBe(false)
    expect(link.mind).toBeUndefined()

    link.start(null)
    const next = connectMind(link)
    expect(old.disconnect()).toBe(false)
    link.tick(false, viewOf(link))

    expect(old.received).toEqual([])
    expect(next.kinds()).toEqual(['voice-tick'])
    expect(next.disconnect()).toBe(true)
    expect(link.tick(false, viewOf(link))).toBe(false)
  })

  it('replays held reports to a mind that replaced the ticked one during its tick, after its own tick', () => {
    const link = new VoiceRunLink()
    link.start(null)
    link.report({ kind: 'user-turn' })
    const replacement: VoiceStimulus[] = []
    const first: VoiceStimulus[] = []
    link.connect((stimulus) => {
      first.push(stimulus)
      if (first.length === 1)
        link.connect(stimulus => replacement.push(stimulus))
    })

    link.tick(false, viewOf(link))
    expect(first.map(stimulus => stimulus.kind)).toEqual(['voice-tick'])
    expect(replacement).toEqual([])

    link.tick(false, viewOf(link))
    expect(replacement.map(stimulus => stimulus.kind)).toEqual(['voice-tick', 'user-turn'])
  })

  it('seeds the run with the saved slice without fires, follows each publish of the run, and drops the rest', () => {
    const link = new VoiceRunLink()
    link.start({ lastFireAtMs: 1_000, day: null })
    expect(link.run).toEqual({ id: 1, user: { lastFireAtMs: 1_000, fires: [], day: null } })
    expect(link.saved).toBeUndefined()

    const memory = { ...initialUrgeMemory, lastFireAtMs: 2_000, fires: [2_000] }
    expect(link.accept({ runId: 0, memory })).toBe(false)
    expect(link.accept({ runId: 1, memory })).toBe(true)
    expect(link.run.user).toEqual(userGateMemoryOf(memory))
    expect(link.saved).toEqual({ lastFireAtMs: 2_000, day: initialUrgeMemory.day })

    link.stop()
    expect(link.accept({ runId: 1, memory })).toBe(false)
    expect(link.run).toEqual({ id: 1, user: null })
    expect(link.memory).toBeNull()
  })
})
