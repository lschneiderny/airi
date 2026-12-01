import type { TurnRef } from '@proj-airi/core-agent'

import { defineInvokeHandler } from '@moeru/eventa'
import { createPinia, disposePinia, setActivePinia } from 'pinia'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'

import { getSpeechBusContext, voiceGetTurns, voiceInterrupt, voiceRequestSnapshot, voiceRequestTurns, voiceSnapshotChanged, voiceTurnsChanged } from '../services/speech/bus'
import { useSpeechOutputControlStore } from './speech-output-control'
import { useVoiceRoomStore } from './voice-room'

const cleanups: (() => void)[] = []

function createStore() {
  const pinia = createPinia()
  setActivePinia(pinia)
  cleanups.push(() => disposePinia(pinia))
  return useSpeechOutputControlStore()
}

afterEach(() => {
  cleanups.splice(0).forEach(cleanup => cleanup())
  localStorage.clear()
})

describe('speech output control', () => {
  it('waits for the output host receipt and targets only the selected session', async () => {
    const context = getSpeechBusContext()
    const stored = Promise.withResolvers<{ status: 'recorded' }>()
    const interrupt = vi.fn(() => stored.promise)
    cleanups.push(defineInvokeHandler(context, voiceGetTurns, () => [
      { sessionId: 'alice', turnId: 'reply-a' },
      { sessionId: 'bob', turnId: 'reply-b' },
    ]))
    cleanups.push(defineInvokeHandler(context, voiceInterrupt, interrupt))
    const sender = createStore()
    let received = false
    const request = sender.requestStopSpeaking({ reason: 'manual-chat', sessionId: 'alice' }).then((receipt) => {
      received = true
      return receipt
    })
    await vi.waitFor(() => expect(interrupt).toHaveBeenCalledWith({ turns: [{ sessionId: 'alice', turnId: 'reply-a' }], cause: 'manual-chat' }, expect.anything()))
    expect(received).toBe(false)
    stored.resolve({ status: 'recorded' })
    expect(await request).toEqual({ status: 'recorded' })
  })

  it('targets all known responses only for an explicit all-sessions command', async () => {
    const context = getSpeechBusContext()
    const turns = [{ sessionId: 'alice', turnId: 'reply-a' }, { sessionId: 'bob', turnId: 'reply-b' }]
    cleanups.push(defineInvokeHandler(context, voiceGetTurns, () => turns))
    const interrupt = vi.fn(async (_request: { turns: readonly TurnRef[], cause: string }) => ({ status: 'recorded' as const }))
    cleanups.push(defineInvokeHandler(context, voiceInterrupt, interrupt))
    expect(await createStore().requestStopSpeaking({ reason: 'manual-all' })).toEqual({ status: 'recorded' })
    expect(interrupt.mock.calls[0]?.[0]).toEqual({ turns, cause: 'manual-all' })
  })

  it('asks the next output host when the host that holds the request reloads before it answers', async () => {
    const context = getSpeechBusContext()
    const sender = createStore()
    context.emit(voiceSnapshotChanged, { connected: true, hostId: 'host-1', drafts: [] })
    // The first host takes the request, then its window reloads, so its receipt never comes.
    const received = Promise.withResolvers<void>()
    const stopFirstHost = [
      defineInvokeHandler(context, voiceGetTurns, () => [{ sessionId: 'alice', turnId: 'reply-a' }]),
      defineInvokeHandler(context, voiceInterrupt, () => {
        received.resolve()
        return new Promise<{ status: 'recorded' }>(() => {})
      }),
    ]
    const request = sender.requestStopSpeaking({ reason: 'manual-chat', sessionId: 'alice' })
    await received.promise
    stopFirstHost.forEach(stop => stop())

    // The reloaded page connects as a new host, without the responses of the old page.
    const interrupt = vi.fn(async (_request: { turns: readonly TurnRef[], cause: string }) => ({ status: 'recorded' as const }))
    cleanups.push(defineInvokeHandler(context, voiceGetTurns, () => []))
    cleanups.push(defineInvokeHandler(context, voiceInterrupt, interrupt))
    context.emit(voiceSnapshotChanged, { connected: true, hostId: 'host-2', drafts: [] })

    expect(await request).toEqual({ status: 'recorded' })
    expect(interrupt.mock.calls[0]?.[0]).toEqual({ turns: [], cause: 'manual-chat' })
  })

  it('asks the next output host when the host detaches and rejects the request, as a remounting scene does', async () => {
    const context = getSpeechBusContext()
    const sender = createStore()
    context.emit(voiceSnapshotChanged, { connected: true, hostId: 'host-1', drafts: [] })
    const detached = Promise.withResolvers<void>()
    const stopFirstHost = [
      defineInvokeHandler(context, voiceGetTurns, () => [{ sessionId: 'alice', turnId: 'reply-a' }]),
      defineInvokeHandler(context, voiceInterrupt, async () => {
        // The scene unmounts while the host records the interruption: the host disconnects first, then rejects.
        context.emit(voiceSnapshotChanged, { connected: false, drafts: [] })
        detached.resolve()
        throw new Error('Voice output host detached')
      }),
    ]
    const request = sender.requestStopSpeaking({ reason: 'manual-chat', sessionId: 'alice' })
    await detached.promise
    stopFirstHost.forEach(stop => stop())

    // The remounted scene connects as a new host. No timer runs, so only its connection can settle the request.
    cleanups.push(defineInvokeHandler(context, voiceGetTurns, () => []))
    cleanups.push(defineInvokeHandler(context, voiceInterrupt, async () => ({ status: 'recorded' as const })))
    context.emit(voiceSnapshotChanged, { connected: true, hostId: 'host-2', drafts: [] })

    expect(await request).toEqual({ status: 'recorded' })
  })

  it('fails at once when a connected host rejects the request', async () => {
    const context = getSpeechBusContext()
    const sender = createStore()
    context.emit(voiceSnapshotChanged, { connected: true, hostId: 'host-1', drafts: [] })
    cleanups.push(defineInvokeHandler(context, voiceGetTurns, () => []))
    cleanups.push(defineInvokeHandler(context, voiceInterrupt, async () => {
      throw new Error('Interruption failed')
    }))

    await expect(sender.requestStopSpeaking({ reason: 'manual-all' })).rejects.toThrow('Interruption failed')
  })

  it('waits for the next output host while the previous one is disconnected, and fails when none returns', async () => {
    const context = getSpeechBusContext()
    const sender = createStore()
    context.emit(voiceSnapshotChanged, { connected: true, hostId: 'host-1', drafts: [] })
    // The host detaches as its page hides, before it answers.
    context.emit(voiceSnapshotChanged, { connected: false, drafts: [] })
    const request = sender.requestStopSpeaking({ reason: 'manual-chat', sessionId: 'alice' })

    cleanups.push(defineInvokeHandler(context, voiceGetTurns, () => []))
    cleanups.push(defineInvokeHandler(context, voiceInterrupt, async () => ({ status: 'recorded' as const })))
    context.emit(voiceSnapshotChanged, { connected: true, hostId: 'host-2', drafts: [] })
    expect(await request).toEqual({ status: 'recorded' })

    vi.useFakeTimers()
    try {
      context.emit(voiceSnapshotChanged, { connected: false, drafts: [] })
      cleanups.splice(-2).forEach(cleanup => cleanup())
      const unanswered = expect(sender.requestStopSpeaking({ reason: 'manual-all' })).rejects.toThrow()
      await vi.advanceTimersByTimeAsync(10_000)
      await unanswered
    }
    finally {
      vi.useRealTimers()
    }
  })

  it('fails a request that a host which ends without reporting holds, once no host returns, as after a crash', async () => {
    const context = getSpeechBusContext()
    const sender = createStore()
    // The host holds this lock while it is connected. The browser releases it with the page, also on a crash.
    const lock = `speech-output-test-host:${crypto.randomUUID()}`
    const held = Promise.withResolvers<void>()
    const crashed = Promise.withResolvers<void>()
    void navigator.locks.request(lock, () => {
      held.resolve()
      return crashed.promise
    })
    await held.promise
    context.emit(voiceSnapshotChanged, { connected: true, hostId: 'host-1', lock, drafts: [] })
    const received = Promise.withResolvers<void>()
    const stopHost = [
      defineInvokeHandler(context, voiceGetTurns, () => [{ sessionId: 'alice', turnId: 'reply-a' }]),
      defineInvokeHandler(context, voiceInterrupt, () => {
        received.resolve()
        return new Promise<{ status: 'recorded' }>(() => {})
      }),
    ]
    const request = sender.requestStopSpeaking({ reason: 'manual-chat', sessionId: 'alice' })
    await received.promise

    // The host's renderer crashes before it answers: no snapshot arrives, only the lock is released.
    stopHost.forEach(stop => stop())
    vi.useFakeTimers()
    try {
      const failed = expect(request).rejects.toThrow()
      crashed.resolve()
      // Lock requests are granted in order, so this one runs after the store saw the host end.
      await navigator.locks.request(lock, () => {})
      await vi.advanceTimersByTimeAsync(10_000)
      await failed
    }
    finally {
      vi.useRealTimers()
    }
  })

  it('fails a request sent after the host ended without reporting, once no host returns, when the store starts after the crash', async () => {
    const context = getSpeechBusContext()
    const pinia = createPinia()
    setActivePinia(pinia)
    cleanups.push(() => disposePinia(pinia))
    // The window's voice room already follows the host, as the situation store starts it before speech output control.
    const room = useVoiceRoomStore()
    const lock = `speech-output-test-host:${crypto.randomUUID()}`
    const held = Promise.withResolvers<void>()
    const crashed = Promise.withResolvers<void>()
    void navigator.locks.request(lock, () => {
      held.resolve()
      return crashed.promise
    })
    await held.promise
    context.emit(voiceSnapshotChanged, { connected: true, hostId: 'host-1', lock, drafts: [] })
    await vi.waitFor(() => expect(room.host.id).toBe('host-1'))
    crashed.resolve()
    // Lock requests are granted in order, so this one runs after the room saw the host end.
    await navigator.locks.request(lock, () => {})
    expect(room.hostConnected).toBe(false)

    vi.useFakeTimers()
    try {
      const sender = useSpeechOutputControlStore()
      const failed = expect(sender.requestStopSpeaking({ reason: 'manual-chat', sessionId: 'alice' })).rejects.toThrow()
      await vi.advanceTimersByTimeAsync(10_000)
      await failed
    }
    finally {
      vi.useRealTimers()
    }
  })

  it('drops the speaking turns of a host that ends without reporting, as after a crash', async () => {
    const context = getSpeechBusContext()
    const sender = createStore()
    const lock = `speech-output-test-host:${crypto.randomUUID()}`
    const held = Promise.withResolvers<void>()
    const crashed = Promise.withResolvers<void>()
    void navigator.locks.request(lock, () => {
      held.resolve()
      return crashed.promise
    })
    await held.promise
    context.emit(voiceSnapshotChanged, { connected: true, hostId: 'host-1', lock, drafts: [] })
    context.emit(voiceTurnsChanged, [{ sessionId: 'alice', turnId: 'reply-a' }])
    await vi.waitFor(() => expect(sender.activeTurns).toEqual([{ sessionId: 'alice', turnId: 'reply-a' }]))

    // The host's renderer crashes mid-speech: no turns change arrives, only the lock is released.
    crashed.resolve()
    // Lock requests are granted in order, so this one runs after the store saw the host end.
    await navigator.locks.request(lock, () => {})
    expect(sender.activeTurns).toEqual([])
  })

  it('learns the lock of a host that connected before the store, so its turns clear once that host ends', async () => {
    const context = getSpeechBusContext()
    const lock = `speech-output-test-host:${crypto.randomUUID()}`
    const held = Promise.withResolvers<void>()
    const crashed = Promise.withResolvers<void>()
    void navigator.locks.request(lock, () => {
      held.resolve()
      return crashed.promise
    })
    await held.promise
    // The host connected and spoke before this window opened. It reports its lock only in a snapshot.
    cleanups.push(
      context.on(voiceRequestTurns, () => context.emit(voiceTurnsChanged, [{ sessionId: 'alice', turnId: 'reply-a' }])),
      context.on(voiceRequestSnapshot, () => context.emit(voiceSnapshotChanged, { connected: true, hostId: 'host-1', lock, drafts: [] })),
    )
    const sender = createStore()
    await vi.waitFor(() => expect(sender.activeTurns).toEqual([{ sessionId: 'alice', turnId: 'reply-a' }]))

    // The host's renderer crashes mid-speech: no snapshot and no turns change arrives, only the lock is released.
    crashed.resolve()
    // Lock requests are granted in order, so this one runs after the store saw the host end.
    await navigator.locks.request(lock, () => {})
    expect(sender.activeTurns).toEqual([])
  })

  it('clamps the persisted speech volume to the 0..1 gain range', async () => {
    const store = createStore()
    expect(store.speechVolume).toBe(1)
    store.setSpeechVolume(0.42)
    expect(store.speechVolume).toBe(0.42)
    // useLocalStorage persists on the next tick.
    await nextTick()
    expect(localStorage.getItem('settings/speech/output-volume')).toBe('0.42')
    store.setSpeechVolume(7)
    expect(store.speechVolume).toBe(1)
    store.setSpeechVolume(-1)
    expect(store.speechVolume).toBe(0)
  })

  it('couples zero volume with mute and restores the last audible volume on unmute', () => {
    const store = createStore()
    store.setSpeechVolume(0.42)
    expect(store.speechMuted).toBe(false)
    store.setSpeechVolume(0)
    expect(store.speechMuted).toBe(true)
    // Unmuting a zeroed slider restores audible playback instead of silent synthesis.
    store.setSpeechMuted(false)
    expect(store.speechVolume).toBe(0.42)
    // Raising the volume while muted restores the voice.
    store.setSpeechMuted(true)
    store.setSpeechVolume(0.8)
    expect(store.speechMuted).toBe(false)
  })

  it('clamps out-of-range persisted values on hydration, before the setter runs', () => {
    localStorage.setItem('settings/speech/output-volume', '7')
    expect(createStore().speechVolume).toBe(1)

    localStorage.setItem('settings/speech/output-volume', '0')
    localStorage.setItem('settings/speech/output-volume-last-audible', '-2')
    const store = createStore()
    store.setSpeechMuted(false)
    expect(store.speechVolume).toBe(1)
  })
})
