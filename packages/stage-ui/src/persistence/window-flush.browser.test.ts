import { afterEach, expect, it, vi } from 'vitest'

import { answerFlushRequests, flushEveryWindow } from './window-flush'

const stops: Array<() => void> = []

afterEach(() => {
  stops.splice(0).forEach(stop => stop())
  vi.useRealTimers()
})

/** Starts to answer as another window, and waits until a deletion can see that window. */
async function openWindow(flush: () => Promise<void>) {
  const locks = async () => (await navigator.locks.query()).held?.flatMap(({ name }) => name?.startsWith('airi:client-storage-window:') ? [name] : []) ?? []
  const before = await locks()
  const stop = answerFlushRequests(flush)
  stops.push(stop)
  await vi.waitFor(async () => expect((await locks()).some(name => !before.includes(name))).toBe(true))
  return stop
}

it('waits until every window has written its changes', async () => {
  const writes = [Promise.withResolvers<void>(), Promise.withResolvers<void>()]
  const started = writes.map(() => Promise.withResolvers<void>())
  for (const [index, write] of writes.entries()) {
    await openWindow(() => {
      started[index].resolve()
      return write.promise
    })
  }
  let done = false
  const flush = flushEveryWindow().then(() => {
    done = true
  })
  await Promise.all(started.map(({ promise }) => promise))
  writes[0].resolve()
  await navigator.locks.query()
  expect(done).toBe(false)

  writes[1].resolve()
  await flush
})

it('does not wait for a window that closes before it answers', async () => {
  const started = Promise.withResolvers<void>()
  const close = await openWindow(() => {
    started.resolve()
    return new Promise(() => {})
  })
  const flush = flushEveryWindow()
  await started.promise

  close()

  await expect(flush).resolves.toBeUndefined()
})

it('fails when an open window does not answer', async () => {
  const started = Promise.withResolvers<void>()
  await openWindow(() => {
    started.resolve()
    return new Promise(() => {})
  })
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const flush = flushEveryWindow()
  const failure = expect(flush).rejects.toThrow('did not answer in time')
  await started.promise

  await vi.advanceTimersByTimeAsync(5_000)

  await failure
})
