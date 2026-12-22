import { defineEventa } from '@moeru/eventa'
import { createContext as createBroadcastChannelContext } from '@moeru/eventa/adapters/broadcast-channel'
import { flushAllClientStorage, flushEntityCacheWrites, getBootProfileId, profileDatabase, settingsRuntime } from '@proj-airi/stage-shared/storage'

import { runEvery } from './run-every'

const flushRequested = defineEventa<{ request: string }>('eventa:client-storage:flush-requested')
const flushed = defineEventa<{ request: string, window: string }>('eventa:client-storage:flushed')
const channelName = 'proj-airi:client-storage-flush'
/** Each window holds the lock with its own id, so another window knows whom to wait for and learns when one closes. */
const windowLockPrefix = 'airi:client-storage-window:'
/** How often a deletion sweeps, so that a window that never stops writing cannot hold it. */
const SWEEP_ROUNDS = 3
/** How long a deletion waits for the other windows. One that does not answer can still bring a deleted row back. */
const ANSWER_TIMEOUT_MS = 5_000

/**
 * Commits what this window still has to write. A window that finds an older row than its own copy stores its copy again,
 * so after the writes it also reads what changed, and then commits once more.
 */
export async function settleClientStorage(): Promise<void> {
  await flushAllClientStorage()
  await settingsRuntime.settled()
  const { characters, tool_cards: toolCards } = profileDatabase(getBootProfileId())
  // The copies of the cards have no call that waits for their reads. The first request lets a read start that the last
  // commit asked for, and the write transaction then starts only after that read has ended.
  await characters.count()
  await characters.db.transaction('rw', characters, toolCards, () => characters.count())
  await flushEntityCacheWrites()
}

/**
 * Runs `settle` when another window is about to delete rows, and tells that window. Resolves with the way to stop, once
 * every deletion that starts later waits for this window. A window awaits it before it reads the client databases.
 */
export async function answerFlushRequests(settle: () => Promise<void>): Promise<() => void> {
  const id = crypto.randomUUID()
  const channel = new BroadcastChannel(channelName)
  const { context } = createBroadcastChannelContext(channel)
  const open = Promise.withResolvers<void>()
  let stopped = false
  context.on(flushRequested, async ({ body }) => {
    if (!body)
      return
    await settle()
    if (!stopped)
      context.emit(flushed, { request: body.request, window: id })
  })
  // The lock ends with the window, also when the window crashes.
  await new Promise<void>((resolve, reject) => {
    navigator.locks.request(`${windowLockPrefix}${id}`, () => {
      resolve()
      return open.promise
    }).catch(reject)
  })
  return () => {
    stopped = true
    open.resolve()
    channel.close()
  }
}

/**
 * Waits until this window and every other one has committed its writes and read every change made before the call.
 * A deletion calls it before its last sweep, because a write that waits longer than the sweep would bring its row back.
 * It calls it again after that sweep, because a window that still holds a deleted row stores it again when it is newer
 * than the row that replaced it, as after the device clock moved back. The request reaches a window after the news of
 * the deletion: one window sent both, in that order. Rejects when a window does not answer.
 */
export async function flushEveryWindow(): Promise<void> {
  await settleClientStorage()
  const locks = (await navigator.locks.query()).held ?? []
  const windows = new Set(locks.flatMap(({ name }) => name?.startsWith(windowLockPrefix) ? [name] : []))
  if (windows.size === 0)
    return

  const request = crypto.randomUUID()
  const channel = new BroadcastChannel(channelName)
  const { context } = createBroadcastChannelContext(channel)
  const waiting = new AbortController()
  try {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Another window did not answer in time, so it can bring deleted data back.')), ANSWER_TIMEOUT_MS)
      waiting.signal.addEventListener('abort', () => clearTimeout(timer))
      const done = (window: string) => {
        windows.delete(window)
        if (windows.size === 0)
          resolve()
      }
      context.on(flushed, ({ body }) => {
        if (body?.request === request)
          done(`${windowLockPrefix}${body.window}`)
      })
      // The lock of a window that closes meanwhile becomes free, so nothing waits for its answer.
      for (const window of windows)
        navigator.locks.request(window, { signal: waiting.signal }, () => done(window)).catch(() => {})
      context.emit(flushRequested, { request })
    })
  }
  finally {
    waiting.abort()
    channel.close()
  }
}

/**
 * Ends a deletion: runs `sweep`, which returns how many rows it deleted, between two waits for every window, until a
 * sweep finds nothing. Every step runs even when an earlier one failed.
 *
 * A window can change a row between its answer and the sweep. The request after the sweep then stores the change, and the
 * next sweep finds it. The second sweep always runs, because the first one cannot see such a change.
 *
 * No request follows a sweep that found nothing. A window answers only after it has read every deletion made before the
 * request, so a write that it makes after its last answer comes from an edit made after it saw the reset. That write
 * holds a new value, not an old one.
 */
export async function sweepBetweenFlushes(sweep: () => Promise<number>): Promise<void> {
  let done = false
  await runEvery([
    flushEveryWindow,
    ...Array.from({ length: SWEEP_ROUNDS }, (_, round) => [
      async () => {
        if (!done)
          done = await sweep() === 0 && round > 0
      },
      // No window may keep a deleted row: it would store the row again over an older one that is written afterwards.
      async () => {
        if (!done)
          await flushEveryWindow()
      },
    ]).flat(),
  ])
}
