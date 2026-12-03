import type { VoiceMessageSnapshot } from '../libs/voice/voice-message'
import type { VoiceHostSnapshot, VoiceInputCommand, VoiceMessageCommand } from '../services/speech/bus'

import { defineInvoke } from '@moeru/eventa'
import { errorMessageFrom } from '@moeru/std'
import { defineStore } from 'pinia'
import { onScopeDispose, shallowRef, watch } from 'vue'

import { getSpeechBusContext, voiceInputCommand, voiceInputLevel, voiceLevelMonitor, voiceMessageCommand, voiceMessagesChanged, voiceRequestMessages, voiceRequestSnapshot, voiceSnapshotChanged } from '../services/speech/bus'
import { useVoiceRoomStore } from './voice-room'

const DISCONNECTED: VoiceHostSnapshot = { connected: false, drafts: [] }

/**
 * Windows render host snapshots and send named commands. They do not acquire audio resources.
 *
 * A host whose window crashes sends no disconnected snapshot; the voice room (`useVoiceRoomStore`) sees its lock end, and
 * these controls then drop its snapshot and its voice messages, and abort the commands it would never answer.
 */
export const useVoiceControlsStore = defineStore('voice-controls', () => {
  const room = useVoiceRoomStore()
  const snapshot = shallowRef<VoiceHostSnapshot>(DISCONNECTED)
  const error = shallowRef<string>()
  const messages = shallowRef<readonly VoiceMessageSnapshot[]>([])
  /** The latest microphone level from the host. It keeps its last value after capture ends, so controls reset their own display. */
  const level = shallowRef(0)
  const context = getSpeechBusContext()
  let connection = new AbortController()
  const stop = context.on(voiceSnapshotChanged, ({ body }) => {
    if (!body)
      return
    // A snapshot that a crashed host sent before its lock ended can arrive after it; the room ignores it as well.
    if (body.hostId !== undefined && body.hostId === room.host.id && room.host.ended.aborted)
      return
    // A new connection never answers what the previous one was asked. Its snapshot can arrive before the previous
    // connection's lock ends, and then the room reports that connection as replaced, not ended.
    if (body.hostId !== snapshot.value.hostId)
      connection.abort('Voice host replaced')
    snapshot.value = body
    error.value = body.error
    if (!body.connected)
      connection.abort('Voice host detached')
    else if (connection.signal.aborted)
      connection = new AbortController()
  })
  // The room also reports a disconnected snapshot here, before this store's own listener stores that snapshot.
  // Synchronous, so a command sent right after a crash already sees the host as gone.
  // The host's messages go with it: a recording it captured must not keep showing as capturing. A host that connects
  // again publishes the messages it still holds.
  watch(() => room.hostConnected, (connected) => {
    if (connected)
      return
    snapshot.value = DISCONNECTED
    messages.value = []
    connection.abort('Voice host detached')
  }, { flush: 'sync' })
  context.emit(voiceRequestSnapshot, undefined)
  const stopMessages = context.on(voiceMessagesChanged, ({ body }) => {
    messages.value = body ?? []
  })
  context.emit(voiceRequestMessages, undefined)
  const stopLevel = context.on(voiceInputLevel, ({ body }) => {
    if (body)
      level.value = body.level
  })

  async function messageCommand(command: VoiceMessageCommand) {
    if (!snapshot.value.connected)
      throw new Error('Voice host is unavailable')
    error.value = undefined
    const sent = connection
    try {
      return await defineInvoke(context, voiceMessageCommand)(command, { signal: sent.signal })
    }
    catch (cause) {
      // A command lost with a replaced host connection leaves the error of the connection that replaced it.
      if (sent === connection)
        error.value = errorMessageFrom(cause) ?? 'Voice message command failed'
      throw cause
    }
  }

  async function command(command: VoiceInputCommand) {
    if (!snapshot.value.connected)
      throw new Error('Voice host is unavailable')
    error.value = undefined
    const sent = connection
    try {
      return await defineInvoke(context, voiceInputCommand)(command, { signal: sent.signal })
    }
    catch (cause) {
      // A command lost with a replaced host connection leaves the error of the connection that replaced it.
      if (sent === connection)
        error.value = errorMessageFrom(cause) ?? 'Voice command failed'
      throw cause
    }
  }

  /** Asks the host to publish the level for `durationMs`. Call it again before that ends to keep the meter live. */
  function monitorLevel(durationMs: number) {
    context.emit(voiceLevelMonitor, { until: Date.now() + durationMs })
  }

  onScopeDispose(() => {
    stop()
    stopMessages()
    stopLevel()
    connection.abort('Voice controls disposed')
  })
  return { snapshot, messages, level, error, command, messageCommand, monitorLevel }
})
