import { defineInvokeHandler } from '@moeru/eventa'
import { createPinia, disposePinia, setActivePinia } from 'pinia'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { getSpeechBusContext, voiceInputCommand, voiceMessagesChanged, voiceSnapshotChanged } from '../services/speech/bus'
import { useVoiceControlsStore } from './voice-controls'

const cleanups: (() => void)[] = []

function createControls() {
  const pinia = createPinia()
  setActivePinia(pinia)
  cleanups.push(() => disposePinia(pinia))
  return useVoiceControlsStore()
}

/** Holds a lock as a voice host connection does while connected. `crash` releases it as a crashed renderer does. */
async function holdHostLock() {
  const lock = `voice-controls-test-host:${crypto.randomUUID()}`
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

describe('voice controls', () => {
  it('stops showing the capture and fails the pending command when the host ends without reporting', async () => {
    const bus = getSpeechBusContext()
    const host = await holdHostLock()
    // The host takes the command and, crashing, never answers it.
    cleanups.push(defineInvokeHandler(bus, voiceInputCommand, () => new Promise(() => {})))
    const controls = createControls()
    const snapshot = { connected: true, hostId: 'host-1', lock: host.lock, drafts: [], input: { requestId: 'mic', sessionId: 'session-1', phase: 'capturing' as const, text: '', segments: [] } }
    bus.emit(voiceSnapshotChanged, snapshot)
    await vi.waitFor(() => expect(controls.snapshot.input?.phase).toBe('capturing'))
    const pending = controls.command({ type: 'end', requestId: 'mic' })

    await host.crash()

    await expect(pending).rejects.toThrow()
    expect(controls.snapshot.connected).toBe(false)
    expect(controls.snapshot.input).toBeUndefined()

    // A snapshot that the host sent before it ended arrives late.
    await bus.emit(voiceSnapshotChanged, snapshot)
    expect(controls.snapshot.connected).toBe(false)
    await expect(controls.command({ type: 'end', requestId: 'mic' })).rejects.toThrow('Voice host is unavailable')
  })

  it('drops the voice messages of a host that ends without reporting, so a recording no longer shows as capturing', async () => {
    const bus = getSpeechBusContext()
    const host = await holdHostLock()
    const controls = createControls()
    bus.emit(voiceSnapshotChanged, { connected: true, hostId: 'host-1', lock: host.lock, drafts: [] })
    await bus.emit(voiceMessagesChanged, [{ id: 'recording', sessionId: 'session-1', phase: 'capturing' }])
    expect(controls.messages.map(message => message.phase)).toEqual(['capturing'])

    await host.crash()

    expect(controls.messages).toEqual([])
  })

  it('fails the pending command when a new host connection reports before the previous one ends', async () => {
    const bus = getSpeechBusContext()
    cleanups.push(defineInvokeHandler(bus, voiceInputCommand, () => new Promise(() => {})))
    const controls = createControls()
    await bus.emit(voiceSnapshotChanged, { connected: true, hostId: 'host-1', drafts: [] })
    const pending = controls.command({ type: 'end', requestId: 'mic' })

    // The host window reloads, and the new connection's snapshot comes first.
    await bus.emit(voiceSnapshotChanged, { connected: true, hostId: 'host-2', drafts: [] })

    await expect(pending).rejects.toThrow()
    expect(controls.snapshot.hostId).toBe('host-2')
    expect(controls.error).toBeUndefined()
  })
})
