import type { ChatPartWake } from '../../types/chat'
import type { CardPartHost } from './part-runtime'
import type { CardEffects, CardEvent, CardScript } from './script'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { CardPartRuntime } from './part-runtime'

/** A part in memory, whose script records each event and answers with `on`. */
function createPart(on: (event: CardEvent) => CardEffects) {
  const events: string[] = []
  const part: { data: unknown, text: string, wake?: ChatPartWake } = { data: {}, text: '' }
  const script = {
    explainOn: (event: CardEvent) => {
      events.push(event.name)
      return { effects: on(event) }
    },
    storage: () => undefined,
  } as unknown as CardScript
  const host: CardPartHost = {
    script: vi.fn(async () => ({ script })),
    read: () => ({ ...part }),
    write: async (change) => {
      if (change.wake !== undefined)
        part.wake = change.wake ?? undefined
    },
    capability: () => 'missing',
    purpose: () => '',
    stored: async () => undefined,
    store: async () => {},
    hold: () => {},
    allowAlways: async () => {},
    ask: async () => ({ error: '' }),
    fetch: async () => ({ error: '' }),
    report: () => {},
  }
  return { events, part, host, runtime: new CardPartRuntime(host) }
}

describe('the wake of a card', () => {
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
  it('fires once when the part resumes while its event still runs', async () => {
    const { events, host, runtime } = createPart(event => event.name === 'start' ? { wake: { after: 1000, name: 'due' } } : {})
    await runtime.dispatch({ name: 'start' }, 'hand')
    const script = await host.script(false)
    const loading = Promise.withResolvers<typeof script>()
    vi.mocked(host.script).mockReturnValueOnce(loading.promise)
    await vi.advanceTimersByTimeAsync(1000)

    await runtime.resume()
    await vi.advanceTimersByTimeAsync(0)
    loading.resolve(script)
    await vi.advanceTimersByTimeAsync(1000)

    expect(events).toEqual(['start', 'due'])
  })

  // ROOT CAUSE:
  // A wake whose timer had ended fired also when an event before it in the queue had set another one.
  it('does not fire a wake that an earlier event replaced', async () => {
    const { events, host, runtime } = createPart(event => event.name === 'due' ? {} : { wake: { after: 1000, name: 'due' } })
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
  it('does not take a wake with the same time that an earlier event set', async () => {
    const { events, host, runtime } = createPart(event => event.name === 'start'
      ? { wake: { after: 1000, name: 'due' } }
      : event.name === 'again' ? { wake: { after: 500, name: 'other' } } : {})
    await runtime.dispatch({ name: 'start' }, 'hand')
    await vi.advanceTimersByTimeAsync(500)
    const writing = Promise.withResolvers<void>()
    const { write } = host
    vi.spyOn(host, 'write').mockImplementationOnce(async (change) => {
      await write(change)
      await writing.promise
    })
    const again = runtime.dispatch({ name: 'again' }, 'hand')
    await vi.advanceTimersByTimeAsync(500)
    writing.resolve()
    await again
    await vi.advanceTimersByTimeAsync(0)

    expect(events).toEqual(['start', 'again', 'other'])
  })

  it('does not fire a wake that the part does not hold any more, as after the import of an older backup', async () => {
    const { events, part, runtime } = createPart(event => event.name === 'start' ? { wake: { after: 1000, name: 'due' } } : {})
    await runtime.dispatch({ name: 'start' }, 'hand')
    part.wake = undefined
    await vi.advanceTimersByTimeAsync(1000)
    expect(events).toEqual(['start'])
  })

  // ROOT CAUSE:
  // Nothing handled the failed event of a wake, so a full device ended in an unhandled rejection.
  it('reports an event that could not be stored, and fires again after a restart', async () => {
    const { events, host, runtime } = createPart(event => event.name === 'start' ? { wake: { after: 1000, name: 'due' } } : {})
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    await runtime.dispatch({ name: 'start' }, 'hand')
    vi.spyOn(host, 'write').mockRejectedValueOnce(new Error('The storage failed'))
    await vi.advanceTimersByTimeAsync(1000)
    expect(warn).toHaveBeenCalledOnce()

    await runtime.resume()
    await vi.advanceTimersByTimeAsync(0)
    expect(events).toEqual(['start', 'due', 'due'])
  })

  it('fires again after a restart of the part when its event could not run', async () => {
    const { events, host, runtime } = createPart(event => event.name === 'start' ? { wake: { after: 1000, name: 'due' } } : {})
    await runtime.dispatch({ name: 'start' }, 'hand')
    vi.mocked(host.script).mockResolvedValueOnce(undefined)
    await vi.advanceTimersByTimeAsync(1000)
    expect(events).toEqual(['start'])

    await runtime.resume()
    await vi.advanceTimersByTimeAsync(0)
    expect(events).toEqual(['start', 'due'])
  })
})
