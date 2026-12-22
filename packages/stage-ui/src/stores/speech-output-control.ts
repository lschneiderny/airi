import type { VoiceStopTarget } from '../services/speech/bus'
import type { VoiceRoomHost } from './voice-room'

import { defineInvoke } from '@moeru/eventa'
import { defineDeviceSetting, useDeviceSetting } from '@proj-airi/stage-shared/storage'
import { clamp } from 'es-toolkit'
import { nanoid } from 'nanoid'
import { defineStore } from 'pinia'
import { computed, onScopeDispose, watch } from 'vue'

import { getSpeechBusContext, voiceInterrupt } from '../services/speech/bus'
import { useVoiceRoomStore } from './voice-room'

// The settings that this module reads and writes.
defineDeviceSetting('audio', 'speech-output-muted')
defineDeviceSetting('audio', 'speech-output-volume')
defineDeviceSetting('audio', 'speech-output-volume-last-audible')

export type SpeechOutputStopReason = VoiceStopTarget['reason']
export type SpeechOutputStopRequest = VoiceStopTarget

/**
 * How long a stop request waits for an output host to connect again after the host disconnected.
 *
 * Tuning: a host window that reloads connects again within a few seconds; past this the request fails, so the caller
 * keeps what it wanted to send instead of waiting for a host that does not return.
 */
const HOST_RETURN_WAIT_MS = 10_000

/** Settings control future speech. External interruption targets identities supplied by the audio host. */
export const useSpeechOutputControlStore = defineStore('speech-output-control', () => {
  const speechMuted = useDeviceSetting('audio.speech-output-muted', false)
  const storedSpeechVolume = useDeviceSetting('audio.speech-output-volume', 1)
  const storedLastAudibleVolume = useDeviceSetting('audio.speech-output-volume-last-audible', 1)
  const room = useVoiceRoomStore()
  /**
   * Playback loudness the Stage applies to its speech gain node, from 0 (silent) to 1 (full).
   * Unlike `speechMuted`, a low volume still synthesizes speech.
   * Clamped on read: hydration and storage events bypass the setter.
   */
  const speechVolume = computed(() => clamp(storedSpeechVolume.value, 0, 1))
  /**
   * Last nonzero volume. Unmuting a zeroed slider restores this value, so an
   * unmute never leaves the gain at 0 while synthesis resumes.
   */
  const lastAudibleVolume = computed(() => clamp(storedLastAudibleVolume.value, 0, 1) || 1)
  /**
   * The responses that the output host still speaks or generates. A host that ends without reporting, for example
   * when its window crashes, leaves none.
   */
  const activeTurns = computed(() => room.speakingTurns)
  const lifetime = new AbortController()
  /** Aborts when no host has been connected for {@link HOST_RETURN_WAIT_MS}. */
  let connection = new AbortController()
  let hostReturnTimeout: ReturnType<typeof setTimeout> | undefined
  const context = getSpeechBusContext()
  // Synchronous, so a request that waits for the next host renews its give-up signal before that host replaces the
  // previous one. Immediate, so a store that starts after the room saw the host go also gives up in time.
  watch(() => room.hostConnected, (connected) => {
    if (!connected) {
      // Waits HOST_RETURN_WAIT_MS for a host to connect again; past that, requests fail.
      hostReturnTimeout ??= setTimeout(() => connection.abort('Speech host disconnected'), HOST_RETURN_WAIT_MS)
      return
    }
    clearTimeout(hostReturnTimeout)
    hostReturnTimeout = undefined
    if (connection.signal.aborted)
      connection = new AbortController()
  }, { flush: 'sync', immediate: true })
  onScopeDispose(() => {
    clearTimeout(hostReturnTimeout)
    lifetime.abort('Speech controls disposed')
  })

  /** Resolves once another host replaces `previous`, and rejects with `cause` when none connects in time. */
  function untilReplaced(previous: VoiceRoomHost, cause: unknown) {
    return new Promise<void>((resolve, reject) => {
      const giveUp = AbortSignal.any([lifetime.signal, connection.signal])
      if (previous.replaced.aborted)
        return resolve()
      if (giveUp.aborted)
        return reject(cause)
      // Settling either way removes both listeners.
      const settled = new AbortController()
      previous.replaced.addEventListener('abort', () => {
        settled.abort()
        resolve()
      }, { once: true, signal: settled.signal })
      giveUp.addEventListener('abort', () => {
        settled.abort()
        reject(cause)
      }, { once: true, signal: settled.signal })
    })
  }

  /**
   * Asks the output host to interrupt the turns that the request names and waits for the host's receipt.
   *
   * The host that takes a request can go away before it answers: its window reloads, or its scene unmounts. Its
   * responses stopped with it. A host that detaches rejects the requests it still holds, and one whose page unloads
   * may not answer at all. A host whose window crashed answers nothing, and the release of its lock ends the request.
   * Either way the request starts again with the next host, so a send that waits for the receipt
   * proceeds once that host connects. The request fails when no host connects within {@link HOST_RETURN_WAIT_MS}.
   */
  async function requestStopSpeaking(request: SpeechOutputStopRequest): Promise<{ status: 'recorded' | 'failed' }> {
    for (;;) {
      // One id per delivery, so a retry that reaches the same host never takes another delivery's choice of responses.
      const requestId = nanoid()
      const current = room.host
      const signal = AbortSignal.any([lifetime.signal, connection.signal, current.replaced, current.ended])
      try {
        // One message: the host picks the responses when it receives it. A lookup first would cost the stop a second
        // delivery through a render loop that holds the host's main thread for whole frames.
        return await defineInvoke(context, voiceInterrupt)({ ...request, requestId }, { signal })
      }
      catch (error) {
        if (lifetime.signal.aborted || connection.signal.aborted)
          throw error
        if (!current.replaced.aborted) {
          // An error from a host that is still connected is its answer.
          if (room.host === current && room.hostConnected)
            throw error
          await untilReplaced(current, error)
        }
      }
    }
  }

  function setSpeechMuted(muted: boolean) {
    speechMuted.value = muted
    if (!muted && speechVolume.value === 0)
      storedSpeechVolume.value = lastAudibleVolume.value
  }

  function toggleSpeechMuted() {
    setSpeechMuted(!speechMuted.value)
  }

  function setSpeechVolume(volume: number) {
    const clamped = clamp(volume, 0, 1)
    storedSpeechVolume.value = clamped
    // Zero volume and mute are the same user intent: setting 0 stops
    // synthesis, and raising the volume while muted restores the voice.
    if (clamped > 0) {
      storedLastAudibleVolume.value = clamped
      speechMuted.value = false
    }
    else {
      speechMuted.value = true
    }
  }

  return { speechMuted, speechVolume, activeTurns, requestStopSpeaking, setSpeechMuted, toggleSpeechMuted, setSpeechVolume }
})
