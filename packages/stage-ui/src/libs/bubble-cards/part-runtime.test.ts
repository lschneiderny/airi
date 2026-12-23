import type { CardLedger, CardPlace } from './card-ledger'
import type { CardLedgerStore } from './card-timer-scheduler'
import type { CardPartHost } from './part-runtime'
import type { CardEffects, CardEvent, CardScript } from './script'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { Emotion } from '../../constants/emotions'
import { placeOf } from './card-ledger'
import { CardTimerScheduler } from './card-timer-scheduler'
import { CardPartRuntime } from './part-runtime'

const place: CardPlace = { sessionId: 'chat', messageId: 'reply', partId: 'part', kind: 'recipe/timer/timer' }

/** A part in memory whose timers run from a ledger in memory. Its script records each event and answers with `on`. */
async function createPart(on: (event: CardEvent) => CardEffects) {
  const events: string[] = []
  const book: { ledger: CardLedger } = { ledger: { entries: [] } }
  const script = {
    explainOn: (event: CardEvent) => {
      events.push(event.name)
      return { effects: on(event) }
    },
    storage: () => undefined,
  } as unknown as CardScript
  const store: CardLedgerStore = {
    read: async () => structuredClone(book.ledger),
    transact: async (run) => {
      const next = structuredClone(book.ledger)
      const result = run(next)
      book.ledger = next
      return { result, ledger: structuredClone(next) }
    },
  }
  function unless<T>(result: T | 'stale') {
    return result === 'stale' ? undefined : result
  }
  const host: CardPartHost = {
    script: vi.fn(async () => ({ script })),
    read: () => ({ data: {}, text: '' }),
    apply: async (change, work) => unless(await schedulerOf().apply(place, change, {}, work, { context: 'test', shows: { model: { purpose: '', module: '' } } })),
    capability: () => 'missing',
    purpose: () => '',
    withStored: async use => (await use(undefined)).result,
    allowAlways: async () => false,
    end: async (work) => {
      await schedulerOf().end(work)
    },
    take: async (budget, call) => unless(await schedulerOf().take(budget, call)) ?? false,
    ask: async () => ({ error: '' }),
    fetch: async () => ({ error: '' }),
    report: () => {},
    act: () => {},
  }
  const runtime = new CardPartRuntime(host)
  const scheduler: CardTimerScheduler = new CardTimerScheduler(store, {
    context: 'test',
    runtime: () => runtime,
    firable: () => 'fire',
    placeOf: async record => placeOf(record),
    endFire: async (fire, outcome) => {
      await scheduler.endFire(fire, outcome)
    },
    publish: () => {},
  })
  // The host reaches the scheduler through this function, because the scheduler needs the runtime of the host.
  function schedulerOf() {
    return scheduler
  }
  await scheduler.start()
  return { events, book, host, runtime, scheduler }
}

describe('the timer of a card', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  // ROOT CAUSE:
  // The timer forgot its wake before the event of the wake was stored. A look for wakes at that moment, for example when
  // a character came back from the recycle bin, found the wake in the part and armed it again, so it fired twice.
  it('fires once when the ledger is armed again while its event still runs', async () => {
    const { events, host, runtime, scheduler } = await createPart(event => event.name === 'start' ? { wake: { after: 1000, name: 'due' } } : {})
    await runtime.dispatch({ name: 'start' }, 'hand')
    const script = await host.script(false)
    const loading = Promise.withResolvers<typeof script>()
    vi.mocked(host.script).mockReturnValueOnce(loading.promise)
    await vi.advanceTimersByTimeAsync(1000)

    await scheduler.start()
    await vi.advanceTimersByTimeAsync(0)
    loading.resolve(script)
    await vi.advanceTimersByTimeAsync(1000)

    expect(events).toEqual(['start', 'due'])
  })

  // ROOT CAUSE:
  // A wake whose timer had ended fired also when an event before it in the queue had set another one.
  it('does not fire a time that an earlier event replaced', async () => {
    const { events, host, runtime } = await createPart(event => event.name === 'due' ? {} : { wake: { after: 1000, name: 'due' } })
    await runtime.dispatch({ name: 'start' }, 'hand')
    const script = await host.script(false)
    const loading = Promise.withResolvers<typeof script>()
    vi.mocked(host.script).mockReturnValueOnce(loading.promise)
    const again = runtime.dispatch({ name: 'again' }, 'hand')
    await vi.advanceTimersByTimeAsync(1000)
    loading.resolve(script)
    await again
    await vi.advanceTimersByTimeAsync(999)
    expect(events).toEqual(['start', 'again'])
    await vi.advanceTimersByTimeAsync(1)
    expect(events).toEqual(['start', 'again', 'due'])
  })

  // ROOT CAUSE:
  // The event of a wake was told from another one by its time alone, so the old event also took a wake with the same time.
  it('fires a timer once when an earlier event set it again to the same time', async () => {
    const values: unknown[] = []
    const { host, runtime } = await createPart((event) => {
      if (event.name === 'due')
        values.push(event.value)
      return event.name === 'start'
        ? { wake: { after: 2000, name: 'due', value: 'old' } }
        : event.name === 'again' ? { wake: { after: 1000, name: 'due', value: 'new' } } : {}
    })
    await runtime.dispatch({ name: 'start' }, 'hand')
    await vi.advanceTimersByTimeAsync(1000)
    const writing = Promise.withResolvers<void>()
    const { apply } = host
    vi.spyOn(host, 'apply').mockImplementationOnce(async (change, work) => {
      await writing.promise
      return apply(change, work)
    })
    const again = runtime.dispatch({ name: 'again' }, 'hand')
    await vi.advanceTimersByTimeAsync(1000)
    writing.resolve()
    await again
    await vi.advanceTimersByTimeAsync(0)

    expect(values).toEqual(['new'])
  })

  it('does not fire a timer that the ledger does not hold any more', async () => {
    const { events, book, runtime } = await createPart(event => event.name === 'start' ? { wake: { after: 1000, name: 'due' } } : {})
    await runtime.dispatch({ name: 'start' }, 'hand')
    book.ledger = { entries: [] }
    await vi.advanceTimersByTimeAsync(1000)
    expect(events).toEqual(['start'])
  })

  // ROOT CAUSE:
  // Nothing handled the failed event of a wake, so a full device ended in an unhandled rejection.
  it('reports an event that could not be stored, and keeps its timer until it is recovered', async () => {
    const { events, book, host, runtime, scheduler } = await createPart(event => event.name === 'start' ? { wake: { after: 1000, name: 'due' } } : { update: { state: 'rang' } })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    await runtime.dispatch({ name: 'start' }, 'hand')
    vi.spyOn(host, 'apply').mockRejectedValueOnce(new Error('The storage failed'))
    await vi.advanceTimersByTimeAsync(1000)
    expect(warn).toHaveBeenCalledOnce()
    expect(book.ledger.entries).toMatchObject([{ name: 'due', stalled: 'failed' }])

    await scheduler.recover(timer => timer.stalled === 'failed')
    expect(events).toEqual(['start', 'due', 'due'])
  })

  it('keeps its timer when its event could not run, and fires it once it is recovered', async () => {
    const { events, book, host, runtime, scheduler } = await createPart(event => event.name === 'start' ? { wake: { after: 1000, name: 'due' } } : {})
    await runtime.dispatch({ name: 'start' }, 'hand')
    vi.mocked(host.script).mockResolvedValueOnce(undefined)
    await vi.advanceTimersByTimeAsync(1000)
    expect(events).toEqual(['start'])
    expect(book.ledger.entries).toMatchObject([{ name: 'due', stalled: 'failed' }])

    await scheduler.recover(timer => timer.stalled === 'failed')
    expect(events).toEqual(['start', 'due'])
  })

  // A line or an emotion that no press led to would play without her mind, also in do-not-disturb.
  it.each([
    { by: 'a press', start: 'ask', plays: true },
    { by: 'a press whose ask waited for the owner', start: 'ask', waits: true, plays: true },
    { by: 'a press whose answer asked again', start: 'ask', again: true, plays: true },
    { by: 'a timer that a press set', start: 'set', plays: false },
    { by: 'an event of the model', start: 'ask', origin: 'model' as const, plays: false },
  ])('plays what follows from $by: $plays', async ({ start, origin = 'hand' as const, waits, again, plays }) => {
    let asked = 0
    const { book, host, runtime, scheduler } = await createPart((event) => {
      if (event.name === 'set')
        return { wake: { after: 1000, name: 'due' } }
      const ask = { prompt: 'Your move?' }
      return event.name === 'answer' ? { act: { emotion: Emotion.Happy }, ...(again && asked === 1 ? { ask } : {}) } : { act: { emotion: Emotion.Think }, ask }
    })
    vi.spyOn(host, 'capability').mockReturnValue(waits ? 'ask' : 'allowed')
    vi.spyOn(host, 'ask').mockImplementation(async () => {
      asked += 1
      return { value: { line: 'Your move.' } }
    })
    const act = vi.spyOn(host, 'act')
    const report = vi.spyOn(host, 'report')
    await runtime.dispatch({ name: start }, origin, origin === 'model' ? { afterReply: true } : {})
    if (waits)
      await scheduler.decide('once', book.ledger.questions![0].id, async () => true)
    await vi.advanceTimersByTimeAsync(1000)

    const line = { emotion: 'happy', line: 'Your move.' }
    expect(act.mock.calls.map(([played]) => played)).toEqual(plays ? [{ emotion: 'think' }, line, ...(again ? [line] : [])] : [])
    expect(report.mock.calls).toEqual(plays ? [] : [['Your move.', false]])
  })

  // ROOT CAUSE:
  // An answer with nothing but a line changed nothing, so nothing checked whether its chat or its timer was still there.
  // The line then played, or became a notice, after the owner deleted the chat or stopped the timer.
  it.each([
    { gone: 'its chat', start: 'ask' },
    { gone: 'its chat', start: 'set' },
    { gone: 'its timer', start: 'set' },
    { gone: 'nothing, and the answer ends the card', start: 'ask', says: true },
  ])('says the line of an answer to $start only while its card is there, without $gone', async ({ gone, start, says }) => {
    const { book, host, runtime } = await createPart((event) => {
      if (event.name === 'answer')
        return says ? { end: true } : {}
      return event.name === 'set' ? { wake: { after: 1000, name: 'due' } } : { ask: { prompt: 'Your move?' } }
    })
    vi.spyOn(host, 'capability').mockReturnValue('allowed')
    const answer = Promise.withResolvers<{ value: unknown }>()
    const ask = vi.spyOn(host, 'ask').mockReturnValue(answer.promise)
    const act = vi.spyOn(host, 'act')
    const report = vi.spyOn(host, 'report')
    await runtime.dispatch({ name: start }, 'hand')
    await vi.advanceTimersByTimeAsync(1000)
    expect(ask).toHaveBeenCalledOnce()

    if (gone === 'its chat')
      vi.spyOn(host, 'apply').mockResolvedValue(undefined)
    if (gone === 'its timer')
      book.ledger = { entries: [] }
    answer.resolve({ value: { line: 'Your move.' } })
    await vi.advanceTimersByTimeAsync(0)

    expect(act.mock.calls).toEqual(says ? [[{ line: 'Your move.' }]] : [])
    expect(report).not.toHaveBeenCalled()
  })
})
