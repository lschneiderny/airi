import type { AffectSignal, AffectTrace, CatalogEntry, ExpressionPerformanceSettings, TimingEvent } from '@proj-airi/stage-shared/expression-performance'

import { createDecider, createPickerDecider, defaultExpressionPerformanceSettings, parseAffectTrace, parseExpressionPerformanceSettings, replayAffectTrace } from '@proj-airi/stage-shared/expression-performance'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { maxAffectTraceEntries, StageDecider } from './stage-decider'

// `createDecider` stays the real factory, wrapped in a spy so the timing tests can replace the
// next decider with one that reports deadlines, which the picker never does (`mockReturnValueOnce`).
vi.mock('@proj-airi/stage-shared/expression-performance', async (importOriginal) => {
  const original = await importOriginal<typeof import('@proj-airi/stage-shared/expression-performance')>()
  return { ...original, createDecider: vi.fn(original.createDecider) }
})

/** Exact replay of an exported trace after a JSON round trip, as the replay CLI reads it. */
function replaySlots(trace: AffectTrace) {
  const parsed = parseAffectTrace(JSON.parse(JSON.stringify(trace)))
  return replayAffectTrace(parsed, { ...createPickerDecider(), kind: 'picker' }, { mode: 'exact' }).flatMap(({ decision }) => decision.slots)
}

const catalog: CatalogEntry[] = [
  { id: 'joy', label: 'joy', kind: 'face', group: null, confirmed: true, exposedToLlm: false, mappings: [{ emotion: 'happy', weight: 1, minBand: 'clear' }], fileName: 'joy.exp3.json', parameterIds: ['joy'] },
]

/** A stage decider on the epoch clock in seconds and the global timers. */
function createStageDecider(options: { settings?: ExpressionPerformanceSettings } = {}) {
  return new StageDecider({
    seed: 7,
    settings: () => options.settings ?? defaultExpressionPerformanceSettings,
    catalog: () => catalog,
    profile: () => undefined,
    modelId: () => 'rig',
    clock: () => Date.now() / 1000,
    timers: { setTimeout: (callback, ms) => setTimeout(callback, ms), clearTimeout: handle => clearTimeout(handle) },
    apply: () => {},
    refuse: () => {},
  })
}

describe('stage decider', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('marks the recording truncated once it would exceed the entry limit and refuses to replay it', () => {
    const decider = createStageDecider()

    decider.startRecording()
    for (let i = 0; i < maxAffectTraceEntries; i++)
      decider.setMuted(i % 2 === 0, Date.now() / 1000)
    expect(decider.exportTrace()).toMatchObject({ truncated: false, entries: { length: maxAffectTraceEntries } })

    decider.setMuted(true, Date.now() / 1000)
    const trace = decider.exportTrace()!

    expect(trace).toMatchObject({ truncated: true, entries: { length: maxAffectTraceEntries } })
    expect(() => replaySlots(trace)).toThrow('Cannot replay a truncated affect trace')
  })

  describe('timing events', () => {
    /** Frames of the stage's lipsync loop, in milliseconds. */
    const frameMs = 16

    /**
     * A picker that records every signal and reports `deadline` until a deadline signal reaches it.
     * `onSignal` may return a new deadline (or null) after a signal, as a planner does when
     * playback takes or cancels a plan. The decider runs on fake timers, with the fake epoch
     * clock as its monotonic clock.
     */
    function createTimingDecider(options: { deadline?: number, settings?: ExpressionPerformanceSettings, onSignal?: (signal: AffectSignal) => number | null | undefined } = {}) {
      vi.useFakeTimers({ now: 10_000, toFake: ['setTimeout', 'clearTimeout', 'Date'] })
      const picker = createPickerDecider()
      const signals: AffectSignal[] = []
      let pending = options.deadline ?? null
      vi.mocked(createDecider).mockReturnValueOnce({
        ...picker,
        nextDeadline: () => pending,
        decide: (signal, ctx, state) => {
          signals.push(signal)
          if (signal.kind === 'deadline' && pending !== null && signal.at >= pending)
            pending = null
          const next = options.onSignal?.(signal)
          if (next !== undefined)
            pending = next
          return picker.decide(signal, ctx, state)
        },
      })
      const decider = createStageDecider({ settings: options.settings })
      const now = () => Date.now() / 1000
      /** A decided happy episode of `turnId`, as the mind hands it to the face path. */
      function react(turnId: string) {
        decider.decide({ kind: 'reaction', intentId: 'emotion', episode: { id: 'episode', emotion: 'happy', nominal: 0.6, intensity: 0.6, band: 'clear', escalation: false }, turnId, at: now() })
      }
      const clipStart = (turnId: string, clipId: string, sentenceStart?: boolean) => decider.clipStart(turnId, clipId, now(), sentenceStart)
      const clipEnd = (turnId: string, clipId: string, status: 'ended' | 'stopped' | 'failed') => decider.clipEnd(turnId, clipId, status, now())
      const turnEnd = (turnId: string) => decider.turnEnd(turnId, now())
      function timing(kind?: TimingEvent['kind']) {
        return signals.flatMap(signal => signal.kind === 'timing' && (!kind || signal.event.kind === kind) ? [signal.event] : [])
      }
      function advance(seconds: number) {
        vi.advanceTimersByTime(seconds * 1000)
      }
      /** Feeds one lipsync level per frame, as the stage's animation-frame loop does. */
      function voice(level: number, frames: number) {
        for (let frame = 0; frame < frames; frame++) {
          vi.advanceTimersByTime(frameMs)
          decider.sampleVoiceLevel(level)
        }
      }
      /** Signal kinds the decider received from `at` on, in order, with timing events by their event kind. */
      function kindsFrom(at: number) {
        return signals.filter(signal => signal.at >= at).map(signal => signal.kind === 'timing' ? signal.event.kind : signal.kind)
      }
      return { decider, react, clipStart, clipEnd, turnEnd, signals, timing, advance, voice, kindsFrom }
    }

    it('sends exactly one deadline signal at the decider\'s next deadline when no other input arrives', () => {
      const { react, signals, advance } = createTimingDecider({ deadline: 12.5 })

      react('turn-a')
      advance(10)

      expect(signals.filter(signal => signal.kind === 'deadline')).toEqual([{ kind: 'deadline', at: 12.5 }])
    })

    it('cancels the pending deadline on dispose', () => {
      const { decider, react, signals, advance } = createTimingDecider({ deadline: 12.5 })

      react('turn-a')
      decider.dispose()
      advance(10)

      expect(signals.filter(signal => signal.kind === 'deadline')).toEqual([])
    })

    it('sends one sentence_start per sentence across chunked sentences', () => {
      const { clipStart, clipEnd, timing, advance } = createTimingDecider()

      // Two sentences of two chunks each, then a streaming-provider clip without sentence data.
      const clips: [string, boolean | undefined][] = [['c1', true], ['c2', false], ['c3', true], ['c4', false], ['c5', undefined]]
      for (const [clipId, sentenceStart] of clips) {
        clipStart('turn-a', clipId, sentenceStart)
        advance(1)
        clipEnd('turn-a', clipId, 'ended')
        advance(0.05)
      }

      expect(timing('sentence_start').map(event => [event.turnId, event.at])).toEqual([['turn-a', 10], ['turn-a', 12.1]])
    })

    it('sends no pause for a 0.1 s gap and one pause for a 0.3 s gap', () => {
      const { clipStart, clipEnd, timing, advance } = createTimingDecider()

      clipStart('turn-a', 'c1', true)
      advance(1)
      clipEnd('turn-a', 'c1', 'ended')
      advance(0.1)
      clipStart('turn-a', 'c2', false)
      advance(1)
      clipEnd('turn-a', 'c2', 'ended')
      advance(0.3)
      clipStart('turn-a', 'c3', true)
      advance(1)

      expect(timing('pause').map(event => [event.turnId, event.at])).toEqual([['turn-a', 12.28]])
    })

    it('sends no pause after the turn ends', () => {
      const { clipStart, clipEnd, turnEnd, timing, advance } = createTimingDecider()

      clipStart('turn-a', 'c1', true)
      advance(1)
      clipEnd('turn-a', 'c1', 'ended')
      advance(0.05)
      turnEnd('turn-a')
      advance(5)

      expect(timing('pause')).toEqual([])
    })

    it('sends a pause due with a deadline before the deadline', () => {
      const settings = parseExpressionPerformanceSettings({ timing: { pauseSeconds: 0.25 } }).value
      const { clipStart, clipEnd, signals, advance } = createTimingDecider({ deadline: 11.25, settings })

      clipStart('turn-a', 'c1', true)
      advance(1)
      clipEnd('turn-a', 'c1', 'ended')
      advance(1)

      expect(signals.slice(-2)).toEqual([
        { kind: 'timing', event: expect.objectContaining({ kind: 'pause', turnId: 'turn-a', at: 11.25 }), at: 11.25 },
        { kind: 'deadline', at: 11.25 },
      ])
    })

    // Gate review probe B1. Fake timers delay a zero-delay timer created mid-tick by 1 ms, so the
    // test advances past the deadline's same-instant yield; the signal still carries 12.5.
    it('processes same-time clip playback before a deadline', () => {
      const { react, clipStart, signals, kindsFrom, advance } = createTimingDecider({ deadline: 12.5 })

      react('turn-a')
      setTimeout(clipStart, 2500, 'turn-a', 'clip-a', true)
      advance(3)

      expect(kindsFrom(12.5)).toEqual(['speech', 'sentence_start', 'deadline'])
      expect(signals.filter(signal => signal.kind === 'deadline')).toEqual([{ kind: 'deadline', at: 12.5 }])
    })

    // The same-time pause makes the decider drop its
    // deadline, so the obsolete deadline must not be sent.
    it('sends no deadline that a same-time pause cancelled', () => {
      const settings = parseExpressionPerformanceSettings({ timing: { pauseSeconds: 0.25 } }).value
      const { clipStart, clipEnd, signals, advance } = createTimingDecider({
        deadline: 11.25,
        settings,
        onSignal: signal => signal.kind === 'timing' && signal.event.kind === 'pause' ? null : undefined,
      })

      clipStart('turn-a', 'c1', true)
      advance(1)
      clipEnd('turn-a', 'c1', 'ended')
      advance(1)

      expect(signals.filter(signal => signal.kind === 'deadline')).toEqual([])
    })

    it('sends a deadline that same-time playback replaced at its new time only', () => {
      const { react, clipStart, signals, advance } = createTimingDecider({
        deadline: 12.5,
        onSignal: signal => signal.kind === 'timing' && signal.event.kind === 'sentence_start' ? 14 : undefined,
      })

      react('turn-a')
      setTimeout(clipStart, 2500, 'turn-a', 'clip-a', true)
      advance(5)

      expect(signals.filter(signal => signal.kind === 'deadline')).toEqual([{ kind: 'deadline', at: 14 }])
    })

    // A zero-length pause armed by a same-time clip end is due with the deadline but queued after
    // it; it is sent first, and the deadline it cancels is not sent.
    it('sends no deadline that a same-time zero-length pause cancelled', () => {
      const settings = parseExpressionPerformanceSettings({ timing: { pauseSeconds: 0 } }).value
      const { clipStart, clipEnd, kindsFrom, advance } = createTimingDecider({
        deadline: 12.5,
        settings,
        onSignal: signal => signal.kind === 'timing' && signal.event.kind === 'pause' ? null : undefined,
      })

      clipStart('turn-a', 'c1', true)
      setTimeout(clipEnd, 2500, 'turn-a', 'c1', 'ended')
      advance(5)

      expect(kindsFrom(12.5)).toEqual(['speech', 'pause'])
    })

    // One turn's clip never cancels another turn's pause, and
    // dispose cancels a pending pause.
    it('isolates pauses by turn and cancels them on dispose', () => {
      const { decider, clipStart, clipEnd, timing, advance } = createTimingDecider()

      clipStart('turn-a', 'a', true)
      clipEnd('turn-a', 'a', 'ended')
      clipStart('turn-b', 'b', true)
      advance(0.3)

      expect(timing('pause').map(event => event.turnId)).toEqual(['turn-a'])

      clipEnd('turn-b', 'b', 'ended')
      decider.dispose()
      advance(1)

      expect(timing('pause').map(event => event.turnId)).toEqual(['turn-a'])
    })

    it('sends utterance_end once when the turn end repeats', () => {
      const { turnEnd, timing } = createTimingDecider()

      turnEnd('turn-a')
      turnEnd('turn-a')
      turnEnd('turn-a')

      expect(timing('utterance_end').map(event => event.turnId)).toEqual(['turn-a'])
    })

    it('sends one emphasis per onset: a dip that does not fall below the rearm level is not a new onset', () => {
      const settings = parseExpressionPerformanceSettings({ timing: { emphasisRefractory: 0 } }).value
      const { clipStart, timing, voice } = createTimingDecider({ settings })

      clipStart('turn-a', 'c1', true)
      voice(0, 30)
      voice(0.8, 6)
      // This dip ends with the onset at 0.09: below the trigger level (0.10) but above the rearm
      // level (0.04), so the detector stays disarmed and the second rise is the same onset.
      voice(0.25, 4)
      voice(0.8, 6)
      // Silence lets the detector rearm; the next rise is a new onset.
      voice(0, 30)
      voice(0.8, 6)

      expect(timing('emphasis').map(event => event.turnId)).toEqual(['turn-a', 'turn-a'])
    })

    it('sends no emphasis inside the refractory period or while no clip plays', () => {
      const { clipStart, clipEnd, timing, voice } = createTimingDecider()

      // Onsets 0.5 s apart; the default refractory period is 1.2 s.
      clipStart('turn-a', 'c1', true)
      const burst = () => {
        voice(0.8, 6)
        voice(0, 25)
      }
      burst()
      burst()
      burst()
      burst()
      clipEnd('turn-a', 'c1', 'ended')
      burst()

      expect(timing('emphasis').map(event => Math.round((event.at - 10) * 1000))).toEqual([32, 1504])
    })
  })
})
