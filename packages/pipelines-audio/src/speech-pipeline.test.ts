import type { SpeechPipelineOptions } from './speech-pipeline'
import type { TimelineClock } from './timeline'
import type { IntentHandle, LoggerLike, PlaybackItem, TextSegment, TextToken, TtsRequest } from './types'

import { describe, expect, it, vi } from 'vitest'

import { createSpeechPipeline } from './speech-pipeline'

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  let reject!: (reason?: unknown) => void

  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise
    reject = rejectPromise
  })

  return {
    promise,
    resolve,
    reject,
  }
}

function createSegmenter(texts: string[]) {
  return (_tokens: ReadableStream<TextToken>, meta: { streamId: string, intentId: string }) => {
    let index = 0

    return new ReadableStream<TextSegment>({
      pull(controller) {
        const text = texts[index]
        if (text == null) {
          controller.close()
          return
        }

        controller.enqueue({
          streamId: meta.streamId,
          intentId: meta.intentId,
          segmentId: `${meta.streamId}:${index}`,
          text,
          sentenceIndex: index,
          sentenceStart: true,
          special: null,
          reason: 'flush',
          createdAt: Date.now(),
        })
        index += 1
      },
    })
  }
}

/**
 * A playback that plays the clips it is handed one after another, as the real one does: each starts once the one before
 * it ended and its `pauseBeforeMs` passed on `clock`. Records clip boundaries in `log` when given. With `autoEnd`, a
 * started clip ends on the next microtask. A stopped intent's clips that have not started never start.
 */
function createPlaybackSpy(options?: { autoEnd?: boolean, log?: string[], clock?: TimelineClock }) {
  const now = options?.clock?.now ?? Date.now
  const sleep = options?.clock?.sleep ?? (ms => new Promise<void>(resolve => setTimeout(resolve, ms)))
  const scheduled: Array<PlaybackItem<string>> = []
  const queue: Array<PlaybackItem<string>> = []
  let playing: PlaybackItem<string> | null = null
  const startListeners: Array<(event: { item: PlaybackItem<string>, startedAt: number }) => void> = []
  const endListeners: Array<(event: { item: PlaybackItem<string>, endedAt: number }) => void> = []
  const interruptListeners: Array<(event: { item: PlaybackItem<string>, reason: string, interruptedAt: number }) => void> = []
  const autoEnd = options?.autoEnd ?? true

  function begin(item: PlaybackItem<string>) {
    if (playing !== item)
      return
    // The pipeline hears the start before the stage does, as through the voice response.
    startListeners.forEach(listener => listener({ item, startedAt: now() }))
    options?.log?.push(`start:${item.text}`)
    if (autoEnd)
      queueMicrotask(() => end(item))
  }

  function startNext() {
    if (playing)
      return
    const item = queue.shift()
    if (!item)
      return
    playing = item
    if (item.pauseBeforeMs)
      void sleep(item.pauseBeforeMs).then(() => begin(item))
    else
      begin(item)
  }

  function end(item: PlaybackItem<string>) {
    options?.log?.push(`end:${item.text}`)
    for (const listener of endListeners)
      listener({ item, endedAt: now() })
    if (playing === item) {
      playing = null
      startNext()
    }
  }

  return {
    scheduled,
    end,
    playback: {
      schedule(item: PlaybackItem<string>) {
        scheduled.push(item)
        queue.push(item)
        startNext()
      },
      stopAll: vi.fn(),
      stopByIntent: vi.fn((intentId: string, reason: string) => {
        const stopped = [...playing ? [playing] : [], ...queue].filter(item => item.intentId === intentId)
        for (const item of stopped) {
          if (item === playing)
            playing = null
          else
            queue.splice(queue.indexOf(item), 1)
          interruptListeners.forEach(listener => listener({ item, reason, interruptedAt: now() }))
        }
        startNext()
      }),
      stopByOwner: vi.fn(),
      onStart(listener: (event: { item: PlaybackItem<string>, startedAt: number }) => void) {
        startListeners.push(listener)
      },
      onEnd(listener: (event: { item: PlaybackItem<string>, endedAt: number }) => void) {
        endListeners.push(listener)
      },
      onInterrupt(listener: (event: { item: PlaybackItem<string>, reason: string, interruptedAt: number }) => void) {
        interruptListeners.push(listener)
      },
      onReject: vi.fn(),
    },
  }
}

describe('createSpeechPipeline', () => {
  it('carries sentence identity through requests, results, playback, and ordered specials per intent', async () => {
    const { scheduled, playback } = createPlaybackSpy()
    const requests: TtsRequest[] = []
    const results: Array<{ sentenceIndex: number, sentenceStart: boolean }> = []
    const order: string[] = []
    const pipeline = createSpeechPipeline<string>({
      playback,
      async tts(request) {
        requests.push(request)
        return request.text
      },
    })
    pipeline.on('onTtsResult', result => results.push(result))
    pipeline.on('onSpecial', segment => order.push(segment.special!))
    pipeline.on('onPlaybackEnd', event => order.push(event.item.text))
    for (const turnId of ['first', 'second']) {
      const finished = new Promise<void>((resolve) => {
        pipeline.on('onIntentEnd', () => resolve())
      })
      const intent = pipeline.openIntent({ turnId })
      intent.writeLiteral('Hello there.')
      intent.writeSpecial('<|ACT {"emotion":"happy"}|>')
      intent.writeLiteral('This is a test, with a pause! And a third sentence?')
      intent.end()
      await finished
    }
    const identity = (item: { sentenceIndex: number, sentenceStart: boolean }) => [item.sentenceIndex, item.sentenceStart]
    const expected = [[0, true], [1, true], [2, true]]
    expect(requests.map(identity)).toEqual([...expected, ...expected])
    expect(results.map(identity)).toEqual([...expected, ...expected])
    expect(scheduled.map(identity)).toEqual([...expected, ...expected])
    expect(order.slice(0, 4)).toEqual(['Hello there.', '<|ACT {"emotion":"happy"}|>', 'This is a test, with a pause!', 'And a third sentence?'])
  })

  it('preserves playback order when TTS completes out of order', async () => {
    const { scheduled, playback } = createPlaybackSpy()
    const pendingRequests = [
      deferred<string>(),
      deferred<string>(),
      deferred<string>(),
    ]
    const completed: number[] = []

    const pipeline = createSpeechPipeline<string>({
      ttsMaxConcurrent: 2,
      segmenter: createSegmenter(['first', 'second', 'third']),
      playback,
      async tts(request) {
        const text = await pendingRequests[request.sequence]!.promise
        completed.push(request.sequence)
        return text
      },
    })

    // Synthesis completes in the order 1, 2, 0: the second request finishes while the first is
    // still pending, which frees a slot for the third, which also finishes before the first.
    pipeline.on('onTtsRequest', (request) => {
      if (request.sequence === 1) {
        pendingRequests[1]!.resolve('second')
      }
      else if (request.sequence === 2) {
        pendingRequests[2]!.resolve('third')
        void pendingRequests[2]!.promise.then(() => pendingRequests[0]!.resolve('first'))
      }
    })

    const intentFinished = new Promise<void>((resolve) => {
      pipeline.on('onIntentEnd', () => resolve())
    })

    const intent = pipeline.openIntent()
    intent.end()

    await intentFinished

    expect(completed).toEqual([1, 2, 0])
    expect(scheduled.map(item => item.sequence)).toEqual([0, 1, 2])
    expect(scheduled.map(item => item.text)).toEqual(['first', 'second', 'third'])
  })

  it('prefetches TTS requests up to the configured concurrency', async () => {
    const { playback } = createPlaybackSpy()
    const startedRequests: number[] = []
    const pendingRequests = [
      deferred<string>(),
      deferred<string>(),
      deferred<string>(),
    ]
    const requestStarted = [
      deferred<void>(),
      deferred<void>(),
      deferred<void>(),
    ]
    let inFlight = 0
    let maxInFlight = 0

    const pipeline = createSpeechPipeline<string>({
      ttsMaxConcurrent: 2,
      segmenter: createSegmenter(['alpha', 'beta', 'gamma']),
      playback,
      async tts(request: TtsRequest) {
        startedRequests.push(request.sequence)
        inFlight += 1
        maxInFlight = Math.max(maxInFlight, inFlight)
        requestStarted[request.sequence]!.resolve()

        try {
          return await pendingRequests[request.sequence]!.promise
        }
        finally {
          inFlight -= 1
        }
      },
    })

    const intentFinished = new Promise<void>((resolve) => {
      pipeline.on('onIntentEnd', () => resolve())
    })

    const intent = pipeline.openIntent()
    intent.end()

    await requestStarted[1]!.promise

    expect(startedRequests).toEqual([0, 1])
    expect(maxInFlight).toBe(2)

    pendingRequests[0]!.resolve('alpha')
    pendingRequests[1]!.resolve('beta')
    await requestStarted[2]!.promise

    expect(startedRequests).toEqual([0, 1, 2])

    pendingRequests[2]!.resolve('gamma')
    await intentFinished

    expect(maxInFlight).toBe(2)
  })

  it('cancels in-flight TTS work without scheduling stale playback', async () => {
    const { scheduled, playback } = createPlaybackSpy()
    const abortedRequests: number[] = []
    const bothRequestsStarted = deferred<void>()
    let startedRequests = 0

    const pipeline = createSpeechPipeline<string>({
      ttsMaxConcurrent: 2,
      segmenter: createSegmenter(['left', 'right']),
      playback,
      tts(request, signal) {
        return new Promise<string | null>((resolve) => {
          signal.addEventListener('abort', () => {
            abortedRequests.push(request.sequence)
            resolve(null)
          }, { once: true })
          startedRequests += 1
          if (startedRequests === 2)
            bothRequestsStarted.resolve()
        })
      },
    })

    const intentCanceled = new Promise<void>((resolve) => {
      pipeline.on('onIntentCancel', () => resolve())
    })

    const intent = pipeline.openIntent()
    intent.end()

    await bothRequestsStarted.promise
    intent.cancel('test-cancel')
    await intentCanceled

    expect(abortedRequests.sort()).toEqual([0, 1])
    expect(scheduled).toEqual([])
  })

  it('dispatches special controls only after the preceding playback item ends', async () => {
    const { scheduled, playback, end } = createPlaybackSpy({ autoEnd: false })
    const events: string[] = []

    const pipeline = createSpeechPipeline<string>({
      ttsMaxConcurrent: 2,
      segmenter: (_tokens, meta) => {
        return new ReadableStream<TextSegment>({
          start(controller) {
            controller.enqueue({
              turnId: meta.turnId,
              streamId: meta.streamId,
              intentId: meta.intentId,
              segmentId: 'segment:0',
              text: 'before',
              sentenceIndex: 0,
              sentenceStart: true,
              special: null,
              reason: 'flush',
              createdAt: Date.now(),
            })
            controller.enqueue({
              turnId: meta.turnId,
              streamId: meta.streamId,
              intentId: meta.intentId,
              segmentId: 'segment:1',
              text: '',
              sentenceIndex: 1,
              sentenceStart: false,
              special: '<|CALL ["plugin.action"]|>',
              reason: 'special',
              createdAt: Date.now(),
            })
            controller.close()
          },
        })
      },
      playback,
      async tts(request) {
        events.push(`tts:${request.text}`)
        return request.text
      },
    })

    pipeline.on('onSpecial', (segment) => {
      events.push(`special:${segment.special}`)
      events.push(`turn:${segment.turnId}`)
    })
    pipeline.on('onPlaybackEnd', event => events.push(`end:${event.item.text}`))
    const playbackStarted = new Promise<void>(resolve => pipeline.on('onPlaybackStart', () => resolve()))
    const intentFinished = new Promise<void>(resolve => pipeline.on('onIntentEnd', () => resolve()))

    const intent = pipeline.openIntent({ turnId: 'turn-1' })
    intent.end()

    await playbackStarted
    expect(scheduled.map(item => item.text)).toEqual(['before'])
    expect(events).toEqual(['tts:before'])

    end(scheduled[0]!)
    await intentFinished

    expect(events).toEqual([
      'tts:before',
      'end:before',
      'special:<|CALL ["plugin.action"]|>',
      'turn:turn-1',
    ])
  })

  // Waiting for the first clip's end callback before handing over the next one added 80-140 ms between sentences on a
  // busy MMD stage (#443): the playback can place the next clip right after the first only if it has it in time.
  it('hands each ready clip to the playback while the clip ahead of it still plays', async () => {
    const { scheduled, playback, end } = createPlaybackSpy({ autoEnd: false })
    const pipeline = createSpeechPipeline<string>({ playback, segmenter: createSegmenter(['one', 'two', 'three']), tts: async request => request.text })
    const intentFinished = new Promise<void>(resolve => pipeline.on('onIntentEnd', () => resolve()))
    let finished = false
    void intentFinished.then(() => finished = true)

    pipeline.openIntent().end()

    await vi.waitFor(() => expect(scheduled.map(item => item.text)).toEqual(['one', 'two', 'three']))
    expect(finished).toBe(false)
    scheduled.forEach(item => end(item))
    await intentFinished
  })

  it('does not schedule queued timeline playback after the owning intent is cancelled', async () => {
    const { scheduled, playback, end } = createPlaybackSpy({ autoEnd: false })

    const pipeline = createSpeechPipeline<string>({
      ttsMaxConcurrent: 2,
      segmenter: (_tokens, meta) => {
        return new ReadableStream<TextSegment>({
          start(controller) {
            controller.enqueue({
              turnId: meta.turnId,
              streamId: meta.streamId,
              intentId: meta.intentId,
              segmentId: 'segment:0',
              text: 'first',
              sentenceIndex: 0,
              sentenceStart: true,
              special: null,
              reason: 'flush',
              createdAt: Date.now(),
            })
            controller.enqueue({
              turnId: meta.turnId,
              streamId: meta.streamId,
              intentId: meta.intentId,
              segmentId: 'segment:1',
              text: 'second',
              sentenceIndex: 1,
              sentenceStart: true,
              special: null,
              reason: 'flush',
              createdAt: Date.now(),
            })
            controller.close()
          },
        })
      },
      playback,
      async tts(request) {
        return request.text
      },
    })

    const playbackStarted = new Promise<void>(resolve => pipeline.on('onPlaybackStart', () => resolve()))
    const intentCanceled = new Promise<void>(resolve => pipeline.on('onIntentCancel', () => resolve()))

    const intent = pipeline.openIntent({ intentId: 'intent-1', turnId: 'turn-1' })
    intent.end()

    await playbackStarted
    expect(scheduled.map(item => item.text)).toEqual(['first'])

    intent.cancel('newer-intent')
    end(scheduled[0]!)
    await intentCanceled

    expect(scheduled.map(item => item.text)).toEqual(['first'])
  })
})

const angry = '<|ACT {"emotion":{"name":"angry","intensity":"clear"}}|>'
const neutral = '<|ACT {"emotion":{"name":"neutral"}}|>'
const happy = '<|ACT {"emotion":{"name":"happy"}}|>'

type Part = { literal: string } | { special: string }

const quietLogger: LoggerLike = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }

/**
 * Holds every synthesis until `count` requests are pending, then releases them in request order.
 * A marker therefore arrives while the text ahead of it is still synthesizing, as with a slow TTS.
 */
function createHeldSynthesis(count: number, outcome: (request: TtsRequest) => Promise<string | null> = async request => request.text) {
  const held: Array<() => void> = []

  async function tts(request: TtsRequest) {
    const gate = deferred<void>()
    held.push(gate.resolve)
    if (held.length === count)
      held.forEach(release => release())
    await gate.promise
    return outcome(request)
  }

  return tts
}

/** Runs one turn through the real chunker and records clip boundaries and markers in one ordered log. */
function createOrderedPipeline(tts: SpeechPipelineOptions<string>['tts'], options?: { autoEnd?: boolean, clock?: TimelineClock }) {
  const log: string[] = []
  const spy = createPlaybackSpy({ autoEnd: options?.autoEnd, log, clock: options?.clock })
  const pipeline = createSpeechPipeline<string>({ playback: spy.playback, tts, logger: quietLogger, clock: options?.clock })
  pipeline.on('onSpecial', segment => log.push(`special:${segment.special}`))
  pipeline.on('onDisplayText', segment => log.push(`display:${segment.displayText}`))
  const turnEnded = new Promise<void>(resolve => pipeline.on('onTurnEnd', () => resolve()))

  function speak(parts: Part[]) {
    const intent = pipeline.openIntent({ turnId: 'turn-1' })
    for (const part of parts) {
      if ('literal' in part)
        intent.writeLiteral(part.literal)
      else
        intent.writeSpecial(part.special)
    }
    intent.end()
    return intent
  }

  return { ...spy, log, pipeline, speak, turnEnded }
}

describe('special marker playback order', () => {
  it('fires a marker after the preceding clip ends and before the next clip starts', async () => {
    const { log, speak, turnEnded } = createOrderedPipeline(createHeldSynthesis(2))

    speak([{ literal: 'I am annoyed now. ' }, { special: neutral }, { literal: ' Okay, better.' }])
    await turnEnded

    expect(log).toEqual([
      'start:I am annoyed now.',
      'end:I am annoyed now.',
      `special:${neutral}`,
      'start:Okay, better.',
      'end:Okay, better.',
    ])
  })

  it('fires a leading marker before the first clip starts', async () => {
    const { log, speak, turnEnded } = createOrderedPipeline(createHeldSynthesis(2))

    speak([{ special: angry }, { literal: ' I am annoyed now. ' }, { special: neutral }, { literal: ' Okay, better.' }])
    await turnEnded

    expect(log).toEqual([
      `special:${angry}`,
      'start:I am annoyed now.',
      'end:I am annoyed now.',
      `special:${neutral}`,
      'start:Okay, better.',
      'end:Okay, better.',
    ])
  })

  it.each([
    ['fails', async () => { throw new Error('synthesis failed') }],
    ['returns no audio', async () => null],
  ])('fires a marker after a sentence whose synthesis %s before the next clip starts', async (_label, silentSynthesis) => {
    const { log, speak, turnEnded } = createOrderedPipeline(createHeldSynthesis(3, async (request) => {
      if (request.text !== 'I am annoyed now.')
        return request.text

      return silentSynthesis()
    }))

    speak([{ literal: 'Hello there. ' }, { literal: 'I am annoyed now. ' }, { special: neutral }, { literal: ' Okay, better.' }])
    await turnEnded

    expect(log).toEqual([
      'start:Hello there.',
      'end:Hello there.',
      `special:${neutral}`,
      'start:Okay, better.',
      'end:Okay, better.',
    ])
  })

  it('fires a marker attached to a chunk without audio before the next clip starts', async () => {
    const { log, speak, turnEnded } = createOrderedPipeline(createHeldSynthesis(2, async (request) => {
      return request.text === 'I am annoyed now' ? null : request.text
    }))

    // Without a period, the chunker attaches the marker to the text before it.
    speak([{ literal: 'I am annoyed now' }, { special: neutral }, { literal: ' Okay, better.' }])
    await turnEnded

    expect(log).toEqual([
      `special:${neutral}`,
      'start:Okay, better.',
      'end:Okay, better.',
    ])
  })

  it('fires every marker in arrival order when speech is muted', async () => {
    const { log, scheduled, speak, turnEnded } = createOrderedPipeline(async () => null)

    speak([
      { special: angry },
      { literal: ' I am annoyed now. ' },
      { special: neutral },
      { literal: ' Okay' },
      { special: happy },
      { literal: ' better.' },
    ])
    await turnEnded

    expect(log).toEqual([`special:${angry}`, `special:${neutral}`, `special:${happy}`])
    expect(scheduled).toEqual([])
  })

  it.each([
    ['cancel', (intent: IntentHandle) => intent.cancel('test-cancel')],
    ['interrupt', (_intent: IntentHandle, pipeline: ReturnType<typeof createSpeechPipeline<string>>) => pipeline.interrupt('test-interrupt')],
  ])('drops pending markers of a turn on %s', async (_label, stop) => {
    const { end, log, pipeline, scheduled, speak } = createOrderedPipeline(createHeldSynthesis(2), { autoEnd: false })
    const arrivedSpecials: string[] = []
    pipeline.on('onSegment', segment => segment.special && arrivedSpecials.push(segment.special))
    const firstClipStarted = new Promise<void>(resolve => pipeline.on('onPlaybackStart', () => resolve()))
    const turnCanceled = new Promise<void>(resolve => pipeline.on('onTurnCancel', () => resolve()))

    const intent = speak([{ literal: 'I am annoyed now. ' }, { special: neutral }, { literal: ' Okay, better.' }])
    await firstClipStarted

    expect(arrivedSpecials).toEqual([neutral])
    expect(log).toEqual(['start:I am annoyed now.'])

    stop(intent, pipeline)
    end(scheduled[0]!)
    await turnCanceled

    expect(log).toEqual(['start:I am annoyed now.', 'end:I am annoyed now.'])
  })
})

/** A driver clock that only moves when something sleeps on it. Sleeps that start together end together. */
function createFakeClock(): TimelineClock {
  let nowMs = 0
  return {
    now: () => nowMs,
    sleep: async (ms) => {
      const until = nowMs + ms
      await new Promise(resolve => setTimeout(resolve, 0))
      nowMs = Math.max(nowMs, until)
    },
  }
}

describe('speech pause at BREAK and DELAY', () => {
  it.each([
    ['a break after a finished sentence', 'Hi there.', '<|BREAK 0.5|>', 500],
    ['a break carried by the clip before it', 'Hi there', '<|BREAK 0.5|>', 500],
    ['a break without a duration', 'Hi there.', '<|BREAK|>', 1000],
    ['a malformed break', 'Hi there.', '<|BREAK x|>', 0],
    ['a delay after a finished sentence', 'Hi there.', '<|DELAY 0.5|>', 500],
    ['a delay carried by the clip before it', 'Hi there', '<|DELAY 2|>', 2000],
    // A BREAK is clamped to 3 s. A DELAY holds the track for the duration the stage waits, as written.
    ['a delay longer than a break can be', 'Hi there.', '<|DELAY 4.5|>', 4500],
    ['a malformed delay', 'Hi there.', '<|DELAY soon|>', 0],
    ['another special', 'Hi there.', neutral, 0],
  ])('starts the next clip after %s only once its pause passed on the driver clock', async (_label, before, special, pauseMs) => {
    const clock = createFakeClock()
    const { log, pipeline, speak, turnEnded } = createOrderedPipeline(createHeldSynthesis(2), { clock })
    const startedAt: number[] = []
    pipeline.on('onPlaybackStart', event => startedAt.push(event.startedAt))

    speak([{ literal: before }, { special }, { literal: ' Okay.' }])
    await turnEnded

    expect(log).toEqual([`start:${before}`, `end:${before}`, `special:${special}`, 'start:Okay.', 'end:Okay.'])
    expect(startedAt[1]! - startedAt[0]!).toBe(pauseMs)
  })

  it('runs a leading delay while the first clip is synthesized, not again after it', async () => {
    const clock = createFakeClock()
    const { pipeline, speak, turnEnded } = createOrderedPipeline(async (request) => {
      await clock.sleep(1200)
      return request.text
    }, { clock })
    const startedAt: number[] = []
    pipeline.on('onPlaybackStart', () => startedAt.push(clock.now()))

    speak([{ special: '<|DELAY 1|>' }, { literal: 'Hi there.' }])
    await turnEnded

    expect(startedAt).toEqual([1200])
  })

  it('holds a marker that follows a delay until the delay passed, so the stage stays in step with the voice', async () => {
    const clock = createFakeClock()
    const { pipeline, speak, turnEnded } = createOrderedPipeline(createHeldSynthesis(2), { clock })
    const firedAt: Record<string, number> = {}
    pipeline.on('onSpecial', (segment) => {
      firedAt[segment.special!] = clock.now()
    })

    speak([{ literal: 'Hi there.' }, { special: '<|DELAY 1.5|>' }, { special: neutral }, { literal: ' Okay.' }])
    await turnEnded

    expect(firedAt).toEqual({ '<|DELAY 1.5|>': 0, [neutral]: 1500 })
  })

  it.each([
    ['<|BREAK 2|>'],
    ['<|DELAY 2|>'],
  ])('keeps the pause of %s between markers when no text produces audio', async (pause) => {
    const clock = createFakeClock()
    const { log, speak, turnEnded } = createOrderedPipeline(async () => null, { clock })

    speak([{ literal: 'Hi there.' }, { special: pause }, { literal: ' Okay' }, { special: neutral }])
    await turnEnded

    expect(log).toEqual([`special:${pause}`, `special:${neutral}`])
    expect(clock.now()).toBe(2000)
  })

  it.each([
    ['<|BREAK 3|>'],
    ['<|DELAY 30|>'],
  ])('ends the pause of %s at once when its turn is cancelled and never starts the clip after it', async (pause) => {
    const { log, pipeline, scheduled, speak } = createOrderedPipeline(createHeldSynthesis(2), {
      clock: { now: () => 0, sleep: () => new Promise<void>(() => {}) },
    })
    const pauseFired = new Promise<void>(resolve => pipeline.on('onSpecial', () => resolve()))
    const turnCanceled = new Promise<void>(resolve => pipeline.on('onTurnCancel', () => resolve()))

    const intent = speak([{ literal: 'Hi there.' }, { special: pause }, { literal: ' Okay.' }])
    await pauseFired
    intent.cancel('test-cancel')
    await turnCanceled

    expect(log).toEqual(['start:Hi there.', 'end:Hi there.', `special:${pause}`])
    // The clip after the pause waits in the playback, which drops it with the turn. A DELAY holds at most 5 s.
    expect(scheduled.map(item => [item.text, item.pauseBeforeMs])).toEqual([['Hi there.', undefined], ['Okay.', pause === '<|BREAK 3|>' ? 3000 : 5000]])
  })
})

describe('display text of a face-only segment', () => {
  /** Runs one turn and also records the text of every synthesis request. */
  function createFacePipeline(tts: SpeechPipelineOptions<string>['tts'] = async request => request.text) {
    // A fake clock, so a pause between the parts of a reply takes no test time.
    const ordered = createOrderedPipeline(tts, { clock: createFakeClock() })
    const synthesized: string[] = []
    ordered.pipeline.on('onTtsRequest', request => synthesized.push(request.text))
    return { ...ordered, synthesized }
  }

  it('shows a face that ends a reply after the clip before it and never synthesizes it', async () => {
    const { log, speak, synthesized, turnEnded } = createFacePipeline()

    speak([{ literal: 'That was fun! :3' }])
    await turnEnded

    expect(log).toEqual(['start:That was fun!', 'end:That was fun!', 'display::3'])
    expect(synthesized).toEqual(['That was fun!'])
  })

  it('shows a face before a pause, then fires the pause', async () => {
    const { log, speak, synthesized, turnEnded } = createFacePipeline()

    speak([{ literal: 'That was fun! :3' }, { special: '<|BREAK|>' }, { literal: 'Again?' }])
    await turnEnded

    expect(log).toEqual(['start:That was fun!', 'end:That was fun!', 'display::3', 'special:<|BREAK|>', 'start:Again?', 'end:Again?'])
    expect(synthesized).toEqual(['That was fun!', 'Again?'])
  })

  it('joins a face before the first clip to that clip\'s display text', async () => {
    const { log, speak, synthesized, turnEnded } = createFacePipeline()

    speak([{ literal: ':3' }, { special: '<|BREAK|>' }, { literal: 'Hello there.' }])
    await turnEnded

    expect(log).toEqual(['special:<|BREAK|>', 'start::3 Hello there.', 'end::3 Hello there.'])
    expect(synthesized).toEqual(['Hello there.'])
  })

  it('shows no face when no text of the turn produces audio, as no other speech text is shown', async () => {
    const { log, speak, turnEnded } = createFacePipeline(async () => null)

    speak([{ literal: 'That was fun! :3' }, { special: neutral }])
    await turnEnded

    expect(log).toEqual([`special:${neutral}`])
  })
})

describe('speech without ASCII faces', () => {
  it.each([
    [[{ literal: 'hi :3' }, { special: '<|BREAK 0.5|>' }, { literal: 'ok ^^' }], ['hi', 'ok'], ['hi :3', 'ok ^^']],
    [[{ literal: 'Meet at 10:30 :3' }], ['Meet at 10:30'], ['Meet at 10:30 :3']],
    [[{ literal: 'Okay. :3' }], ['Okay.'], ['Okay.']],
    // The chat runtime releases a `<` that ends a reply as its own last delta.
    [[{ literal: 'ow, hey >_' }, { literal: '<' }], ['ow, hey'], ['ow, hey >_<']],
    [[{ literal: 'hello there! >_<' }], ['hello there!'], ['hello there!']],
  ] satisfies Array<[Part[], string[], string[]]>)('synthesizes %j without its faces and keeps them on the clips', async (parts, spoken, shown) => {
    const requests: string[] = []
    const { scheduled, speak, turnEnded } = createOrderedPipeline(async (request) => {
      requests.push(request.text)
      return request.text
    }, { clock: createFakeClock() })

    speak(parts)
    await turnEnded

    expect(requests).toEqual(spoken)
    expect(scheduled.map(item => item.text)).toEqual(shown)
  })
})
