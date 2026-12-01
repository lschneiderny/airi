import type { TurnRef } from '@proj-airi/core-agent'

import { defineStore } from 'pinia'
import { onScopeDispose, shallowRef } from 'vue'

import { getSpeechBusContext, speechInputUserSpeakingChangedEvent, voiceRequestSnapshot, voiceRequestTurns, voiceSnapshotChanged, voiceTurnsChanged, watchVoiceHostEnd } from '../services/speech/bus'

/**
 * One connection of the voice host, as its snapshots report it. `replaced` and `ended` exist for callers that must give
 * up on a request that this connection holds.
 */
export interface VoiceRoomHost {
  /** The connection's `hostId`, or `undefined` before a snapshot named one. */
  readonly id: string | undefined
  /** Aborts when another connection replaces this one. */
  readonly replaced: AbortSignal
  /** Aborts when the host ends without reporting, for example when its window crashes. Its requests get no answer. */
  readonly ended: AbortSignal
}

/** A host connection with the controllers of its signals, and the lock whose release ends it once the room watches it. */
interface TrackedHost {
  readonly host: VoiceRoomHost
  readonly replaced: AbortController
  readonly ended: AbortController
  watchedLock?: string
}

function trackHost(id: string | undefined): TrackedHost {
  const replaced = new AbortController()
  const ended = new AbortController()
  return { host: { id, replaced: replaced.signal, ended: ended.signal }, replaced, ended }
}

/**
 * Follows the voice host from this window: one subscription to the speech bus, and one watch of the host's lock.
 *
 * The host reports its speaking turns, its snapshot, and the user's speech on the speech bus while it lives. A host
 * whose window crashes or is killed reports nothing more, so the room also watches the lock that the host holds while
 * connected; when the lock ends, the room drops what that host reported. In the Electron app the leader is the host's
 * own window, so only follower windows (chat, caption) outlive a crash.
 *
 * The room asks the host for its turns and its snapshot when it starts, so a window that opens after the host
 * connected still learns them and the lock.
 */
export const useVoiceRoomStore = defineStore('voice-room', () => {
  /** The responses that the host still speaks or generates. */
  const speakingTurns = shallowRef<readonly TurnRef[]>([])
  /** Whether the user speaks into the microphone of the host: true while its voice input captures. */
  const userSpeaking = shallowRef(false)
  /**
   * Whether the host presents an input that it still captures or transcribes. The user may have stopped speaking, but
   * speech-to-text has not submitted their message yet.
   */
  const userInputInFlight = shallowRef(false)
  /**
   * False once the host reported that it disconnected, or ended without reporting. It starts true, so a request sent
   * before the first snapshot goes out at once.
   */
  const hostConnected = shallowRef(true)
  let tracked = trackHost(undefined)
  /** The host connection that the latest snapshot named. */
  const host = shallowRef<VoiceRoomHost>(tracked.host)
  const lifetime = new AbortController()
  const context = getSpeechBusContext()

  const stops = [
    context.on(voiceTurnsChanged, ({ body }) => {
      if (body)
        speakingTurns.value = body
    }),
    context.on(speechInputUserSpeakingChangedEvent, ({ body }) => {
      if (body)
        userSpeaking.value = body.speaking
    }),
    context.on(voiceSnapshotChanged, ({ body }) => {
      if (!body)
        return
      if (!body.connected) {
        // Turns and speech follow their own events, which the host sends when it detaches.
        hostConnected.value = false
        userInputInFlight.value = false
        return
      }
      // Each connection has its own id and lock, so an ended connection never returns. Its snapshot can still arrive
      // after its lock was released, and is stale.
      if (body.hostId === tracked.host.id && tracked.ended.signal.aborted)
        return
      const phase = body.input?.phase
      userInputInFlight.value = phase === 'capturing' || phase === 'finalizing'
      // Callers that waited for a host renew their requests when it connects, before the previous host's
      // `replaced` aborts.
      hostConnected.value = true
      if (body.hostId !== tracked.host.id) {
        // A new connection reports its turns before its first snapshot, and turns carry no host, so nothing clears here.
        const previous = tracked
        tracked = trackHost(body.hostId)
        host.value = tracked.host
        previous.replaced.abort('Voice host replaced')
      }
      const current = tracked
      if (body.lock && !current.watchedLock) {
        current.watchedLock = body.lock
        watchVoiceHostEnd(body.lock, AbortSignal.any([lifetime.signal, current.replaced.signal]), () => {
          if (tracked !== current || !hostConnected.value)
            return
          // The host's window crashed or was killed: it answers nothing it still holds and reports nothing more.
          speakingTurns.value = []
          userSpeaking.value = false
          userInputInFlight.value = false
          hostConnected.value = false
          current.ended.abort('Voice host ended')
        })
      }
    }),
  ]
  context.emit(voiceRequestTurns, undefined)
  context.emit(voiceRequestSnapshot, undefined)
  onScopeDispose(() => {
    stops.forEach(stop => stop())
    lifetime.abort('Voice room disposed')
  })

  return { speakingTurns, userSpeaking, userInputInFlight, hostConnected, host }
})
