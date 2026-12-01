import { createPinia, disposePinia, setActivePinia } from 'pinia'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { getSpeechBusContext, speechInputUserSpeakingChangedEvent, voiceRequestSnapshot, voiceRequestTurns, voiceSnapshotChanged, voiceTurnsChanged } from '../services/speech/bus'
import { useVoiceRoomStore } from './voice-room'

const cleanups: (() => void)[] = []

function createRoom() {
  const pinia = createPinia()
  setActivePinia(pinia)
  cleanups.push(() => disposePinia(pinia))
  return useVoiceRoomStore()
}

/** Holds a lock as a voice host connection does while connected. `crash` releases it as a crashed renderer does. */
async function holdHostLock() {
  const lock = `voice-room-test-host:${crypto.randomUUID()}`
  const held = Promise.withResolvers<void>()
  const crashed = Promise.withResolvers<void>()
  void navigator.locks.request(lock, () => {
    held.resolve()
    return crashed.promise
  })
  await held.promise
  return {
    lock,
    async crash() {
      crashed.resolve()
      // Lock requests are granted in order, so this one runs after every window that waited for the host to end.
      await navigator.locks.request(lock, () => {})
    },
  }
}

afterEach(() => {
  cleanups.splice(0).forEach(cleanup => cleanup())
})

describe('voice room', () => {
  it('mirrors the host\'s speaking turns, the user\'s speech, and the input that speech-to-text still finishes', async () => {
    const bus = getSpeechBusContext()
    const room = createRoom()

    bus.emit(voiceTurnsChanged, [{ sessionId: 'session-1', turnId: 'reply-1' }])
    bus.emit(speechInputUserSpeakingChangedEvent, { speaking: true })
    await vi.waitFor(() => expect(room.userSpeaking).toBe(true))
    expect(room.speakingTurns).toEqual([{ sessionId: 'session-1', turnId: 'reply-1' }])

    bus.emit(speechInputUserSpeakingChangedEvent, { speaking: false })
    bus.emit(voiceSnapshotChanged, { connected: true, hostId: 'host-1', drafts: [], input: { requestId: 'mic', sessionId: 'session-1', phase: 'finalizing', text: 'hello', segments: [] } })
    await vi.waitFor(() => expect(room.userInputInFlight).toBe(true))
    expect(room.userSpeaking).toBe(false)

    bus.emit(voiceSnapshotChanged, { connected: true, hostId: 'host-1', drafts: [], input: { requestId: 'mic', sessionId: 'session-1', phase: 'settled', text: 'hello', segments: [] } })
    await vi.waitFor(() => expect(room.userInputInFlight).toBe(false))
  })

  it('drops what a host reported once it ends without reporting, in a window that opened after it connected', async () => {
    const bus = getSpeechBusContext()
    const host = await holdHostLock()
    // The host connected and is capturing the user mid-reply before this window opened, as a chat window opens late.
    cleanups.push(
      bus.on(voiceRequestTurns, () => bus.emit(voiceTurnsChanged, [{ sessionId: 'session-1', turnId: 'reply-1' }])),
      bus.on(voiceRequestSnapshot, () => {
        bus.emit(voiceSnapshotChanged, { connected: true, hostId: 'host-1', lock: host.lock, drafts: [], input: { requestId: 'mic', sessionId: 'session-1', phase: 'capturing', text: '', segments: [] } })
        bus.emit(speechInputUserSpeakingChangedEvent, { speaking: true })
      }),
    )
    const room = createRoom()
    await vi.waitFor(() => expect(room.host.id).toBe('host-1'))
    expect(room.speakingTurns).toEqual([{ sessionId: 'session-1', turnId: 'reply-1' }])
    expect(room.userSpeaking).toBe(true)
    expect(room.userInputInFlight).toBe(true)
    const ended = room.host.ended

    // The host's renderer crashes: no snapshot, turns change, or speaking change arrives, only the lock is released.
    await host.crash()

    expect(room.speakingTurns).toEqual([])
    expect(room.userSpeaking).toBe(false)
    expect(room.userInputInFlight).toBe(false)
    expect(room.hostConnected).toBe(false)
    expect(ended.aborted).toBe(true)
  })

  it('stays disconnected when a snapshot that the crashed host sent before it ended arrives late', async () => {
    const bus = getSpeechBusContext()
    const host = await holdHostLock()
    const room = createRoom()
    const snapshot = { connected: true, hostId: 'host-1', lock: host.lock, drafts: [], input: { requestId: 'mic', sessionId: 'session-1', phase: 'capturing' as const, text: '', segments: [] } }
    bus.emit(voiceSnapshotChanged, snapshot)
    await vi.waitFor(() => expect(room.userInputInFlight).toBe(true))
    await host.crash()
    expect(room.hostConnected).toBe(false)

    // The lock release overtook a snapshot still queued on the bus.
    bus.emit(voiceSnapshotChanged, snapshot)
    // A later event on the same bus, so the late snapshot has been delivered once it shows.
    bus.emit(voiceTurnsChanged, [{ sessionId: 'session-1', turnId: 'marker' }])
    await vi.waitFor(() => expect(room.speakingTurns).toEqual([{ sessionId: 'session-1', turnId: 'marker' }]))

    expect(room.hostConnected).toBe(false)
    expect(room.userInputInFlight).toBe(false)
  })

  it('keeps the turns of a new host connection that reported them before its first snapshot', async () => {
    const bus = getSpeechBusContext()
    const room = createRoom()
    bus.emit(voiceSnapshotChanged, { connected: true, hostId: 'host-1', drafts: [] })
    await vi.waitFor(() => expect(room.host.id).toBe('host-1'))
    const previous = room.host

    // The host window reloads: the new connection reports its turns, then its snapshot.
    bus.emit(voiceTurnsChanged, [{ sessionId: 'session-1', turnId: 'reply-2' }])
    bus.emit(voiceSnapshotChanged, { connected: true, hostId: 'host-2', drafts: [] })
    await vi.waitFor(() => expect(room.host.id).toBe('host-2'))

    expect(previous.replaced.aborted).toBe(true)
    expect(previous.ended.aborted).toBe(false)
    expect(room.speakingTurns).toEqual([{ sessionId: 'session-1', turnId: 'reply-2' }])
    expect(room.hostConnected).toBe(true)
  })

  it('counts a host that reported its disconnect as gone, and the release of its lock afterwards ends nothing', async () => {
    const bus = getSpeechBusContext()
    const host = await holdHostLock()
    const room = createRoom()
    bus.emit(voiceSnapshotChanged, { connected: true, hostId: 'host-1', lock: host.lock, drafts: [], input: { requestId: 'mic', sessionId: 'session-1', phase: 'capturing', text: '', segments: [] } })
    await vi.waitFor(() => expect(room.userInputInFlight).toBe(true))
    const detached = room.host

    bus.emit(voiceSnapshotChanged, { connected: false, drafts: [] })
    await vi.waitFor(() => expect(room.hostConnected).toBe(false))
    expect(room.userInputInFlight).toBe(false)

    await host.crash()
    expect(detached.ended.aborted).toBe(false)
  })
})
