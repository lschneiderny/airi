import type { TurnRef } from '@proj-airi/core-agent'
import type { NotifyObservation } from '@proj-airi/stage-shared/situation'

import type { VoiceMessageSnapshot } from '../../libs/voice/voice-message'
import type { WakeWordPreparation } from '../../libs/voice/wake-word-detector'
import type { ChatToolReference } from '../../types/chat'

import { defineEventa, defineInvokeEventa } from '@moeru/eventa'
import { createContext as createBroadcastChannelContext } from '@moeru/eventa/adapters/broadcast-channel'

/** Snapshot served by the renderer that owns active speech playback. */
export interface SpeechOutputPlaybackState {
  /** Whether the output host is currently playing assistant speech. It turns false in the pause between two sentences. */
  speaking: boolean
  /**
   * Whether an open voice response already played audio. It stays true in the
   * pauses between sentences, and turns false when no response is open. Muted
   * speech, or a speech provider that returns no audio, keeps it false. The danmaku chat window keeps a spoken reply on screen until it
   * turns false.
   */
  voicing: boolean
}

/** Cross-renderer request for the active speech output host's playback state. */
export const speechOutputGetPlaybackState = defineInvokeEventa<SpeechOutputPlaybackState>('eventa:audio:speech:output:get-playback-state')
/** The output host sends its new playback state after `speaking` or `voicing` changes. */
export const speechOutputPlaybackStateChangedEvent = defineEventa<SpeechOutputPlaybackState>('eventa:audio:speech:output:playback-state-changed')

/**
 * The voice input host sends it when the user starts or stops speaking: `speaking` is true while
 * voice input is capturing. An unsent voice draft does not count. The voice room of each window
 * (`useVoiceRoomStore`) mirrors it for the urge gate. Only changes are sent, so a window that never hosts voice input
 * never emits, and a room that starts later reads `false` until the next change.
 */
export const speechInputUserSpeakingChangedEvent = defineEventa<{ speaking: boolean }>('eventa:audio:speech:input:user-speaking-changed')

/**
 * A chat composer reports that the user is writing. `sourceId` identifies one composer, so the leader can combine
 * every window. `hasDraft` is true while the draft holds text, and `lastInputAtMs` is the time of the last draft
 * change. A composer sends it on draft changes (at most once per second), again every 5 s while a draft exists, and
 * `hasDraft: false` when it closes. `sessionId` is the chat that the composer writes to; a composer with a draft reports
 * again when it changes. The leader's situation gate stays quiet while any composer reports writing, whatever its chat,
 * but her body follows only the composers of a stage session.
 */
export const chatComposerActivityChangedEvent = defineEventa<{ sourceId: string, sessionId: string, hasDraft: boolean, lastInputAtMs: number }>('eventa:chat:composer-activity-changed')

/** A typed message started sending to `sessionId`; this carries no text, only the message's word count. */
export const chatComposerSentEvent = defineEventa<{ sourceId: string, sessionId: string, words: number }>('eventa:chat:composer-sent')

/**
 * A `spark:notify` observation that a follower window received, for example from the devtools context-flow simulator.
 * Only the leader folds notifies into the situation, so followers forward theirs here. A server notify reaches every
 * window, so the leader also receives forwarded copies of notifies it ingested itself; it drops them by topic key.
 */
export const situationNotifyObservedEvent = defineEventa<NotifyObservation>('eventa:situation:notify-observed')

/**
 * What the character must forget of what she derived from conversations and the desktop.
 *
 * - `sessions`: the open threads and extraction read positions of chat sessions the user deleted.
 * - `threads`: every open thread and extraction read position, after the user deleted every chat session.
 * - `everything`: also the gate's social memory and ritual day, the observed situation, the inspector's records of
 *   rendered blocks and extractions, and the stored inner state, after the user deleted all data.
 */
export type SituationForgetRequest
  = | { scope: 'sessions', sessionIds: readonly string[] }
    | { scope: 'threads' }
    | { scope: 'everything' }

/**
 * A follower window asks the leader to forget; see {@link SituationForgetRequest}. Only the leader holds the gate's
 * state, and it would write a forgotten thread back at its next save, so the request must reach it.
 */
export const situationForgetRequestedEvent = defineEventa<SituationForgetRequest>('eventa:situation:forget-requested')

/**
 * Level of the assistant speech that plays now, from 0 (silence) to 1 (full scale), with the scale of `voiceInputLevel`.
 * The output host publishes it every 50 ms while a voice response plays audio, then one 0 when the response stops voicing.
 * The host reads it before the user volume, so a low volume does not change it.
 */
export const speechOutputLevel = defineEventa<{ level: number }>('eventa:audio:speech:output:level')

const BUS_CHANNEL_NAME = 'proj-airi:pipelines:outputs:speech'

let context: ReturnType<typeof createBroadcastChannelContext>['context'] | undefined
let channel: BroadcastChannel | undefined

function getChannel() {
  if (!channel)
    channel = new BroadcastChannel(BUS_CHANNEL_NAME)
  return channel
}

export function getSpeechBusContext() {
  if (!context)
    context = createBroadcastChannelContext(getChannel()).context
  return context
}

/** A newly mounted control requests a snapshot. The host also publishes each turn ownership change. */
export const voiceRequestTurns = defineEventa('eventa:voice:request-turns')
export const voiceTurnsChanged = defineEventa<readonly TurnRef[]>('eventa:voice:turns-changed')
/** Generation completion closes downstream speech even when a provider fails before the normal text-end hooks. */
export const voiceGenerationEnded = defineEventa<TurnRef & { status: 'finished' | 'cancelled' | 'failed' }>('eventa:voice:generation-ended')

/**
 * Which responses a stop names: those of one chat session, or every response. The host resolves it against the
 * responses it holds when the request arrives, in the same message, so a stop reaches the playback in one delivery.
 */
export type VoiceStopTarget = { reason: 'manual-chat', sessionId: string } | { reason: 'manual-all' }

/** A stop on the bus. `requestId` lets a helper of the host that hears it first commit the responses it names. */
export type VoiceStopRequest = VoiceStopTarget & { requestId: string }

/** External interruption stops the responses that the request names and waits for durable control receipts. */
export const voiceInterrupt = defineInvokeEventa<{ status: 'recorded' | 'failed' }, VoiceStopRequest>('eventa:voice:interrupt')

/** Editable presentation data crosses windows. Plugin context and audio resources stay in the host. */
export interface VoiceDraft {
  readonly id: string
  readonly sessionId: string
  readonly rawText: string
  text: string
  /** The host is sending the draft. A failed send clears this flag and keeps the draft. */
  readonly sending?: boolean
}

/** A snapshot replaces earlier presentation state. Commands still target the original request or draft identity. */
export interface VoiceHostSnapshot {
  readonly connected: boolean
  /**
   * Identifies one connection of the output host. A new value means that the host window reloaded or another window
   * took over, so a request that the earlier host received gets no answer. A disconnected snapshot has none.
   */
  readonly hostId?: string
  /**
   * The Web Lock that this host connection holds until it detaches; see {@link voiceHostLockName}. The browser releases
   * a lock with the page that holds it, also when its renderer crashes or its window is killed without reporting, so
   * the voice room of each window (`useVoiceRoomStore`) learns that the host is gone. A snapshot sent before the host
   * holds its lock has none.
   */
  readonly lock?: string
  readonly microphone?: { readonly enabled: boolean, readonly ready: boolean, readonly error?: string }
  /** Preparation of the host's wake word detector. Settings in other windows read it from here. */
  readonly wakeWords?: { readonly preparation: WakeWordPreparation, readonly error?: string }
  readonly input?: {
    readonly requestId: string
    readonly sessionId: string
    readonly phase: 'pending' | 'capturing' | 'finalizing' | 'settled'
    readonly text: string
    /** Corrected transcript segments in spoken order. A segment that is not final can still change. */
    readonly segments: readonly { readonly id: string, readonly text: string, readonly final: boolean }[]
  }
  readonly drafts: readonly VoiceDraft[]
  readonly frontDraftId?: string
  readonly error?: string
}

/** A request ID identifies one recording control. Draft commands use a separate draft ID. */
export type VoiceInputCommand
  = {
    type: 'begin'
    requestId: string
    sessionId: string
    /**
     * Where the final transcript goes.
     * `draft` creates a voice draft, or sends it when Auto send is on.
     * `composer` creates no draft. The `end` result returns the text to the control that began the input.
     * @default 'draft'
     */
    target?: 'draft' | 'composer'
  }
  | { type: 'end' | 'cancel', requestId: string }
  /**
   * Cancels the input that the snapshot presents, also one that VAD or a wake word began.
   * A dismiss control, such as Escape in the desktop inlay, sends the `requestId` that it shows.
   * The host ignores the command when another input is presented now, so a stale control cannot cancel newer speech.
   */
  | { type: 'cancel-presented', requestId: string }
  | { type: 'edit-draft', draftId: string, text: string }
  | { type: 'send-draft' | 'discard-draft' | 'select-draft', draftId: string }

/**
 * The input host owns attempts and drafts. A follower cannot end another control's recording.
 * `text` is present only for `end` of a `composer` input that produced a transcript.
 */
export const voiceInputCommand = defineInvokeEventa<{ status: 'accepted' | 'closed', text?: string }, VoiceInputCommand>('eventa:voice:input-command')
export const voiceRequestSnapshot = defineEventa('eventa:voice:request-snapshot')

/** Names the Web Lock that one output host connection holds while it is connected; see {@link VoiceHostSnapshot.lock}. */
export function voiceHostLockName(hostId: string) {
  return `proj-airi:voice-host:${hostId}`
}

export const voiceSnapshotChanged = defineEventa<VoiceHostSnapshot>('eventa:voice:snapshot-changed')

/**
 * Microphone level while a control records or dictates, from 0 (silence) to 1 (full scale).
 * The host publishes it at the observation hop rate and stops when no control captures audio.
 */
export const voiceInputLevel = defineEventa<{ level: number }>('eventa:voice:input-level')

/**
 * A control asks the host to publish `voiceInputLevel` without recording, for example for a level meter in a menu.
 * The request lasts until `until`, a Unix time in milliseconds. The control renews it while the meter is visible,
 * so a closed window cannot keep the microphone open.
 */
export const voiceLevelMonitor = defineEventa<{ until: number }>('eventa:voice:level-monitor')

/** Recording commands address one session-owned voice message draft. */
export type VoiceMessageCommand
  = {
    type: 'record'
    id: string
    sessionId: string
    /** Message that the voice message replies to. The host captures it when recording starts. */
    replyToMessageId?: string
    /** Request tools of the window that started the recording. */
    tools?: ChatToolReference[]
  }
  | {
    type: 'finish'
    id: string
    /**
     * Sends the recording after encoding. A failed send keeps the recording `ready` with an error for retry.
     * @default false
     */
    send?: boolean
  }
  | {
    type: 'send'
    id: string
    /** Composer text that goes into the same user message as the recording. */
    text?: string
    /** The recipe that the owner picked in the `/` menu for the code word of `text`, for `ChatSendPayload.recipeId`. */
    recipeId?: string
  }
  | { type: 'transcribe', id: string }
  | { type: 'discard', id: string }

/** Completed media uses structured cloning. Live PCM stays on the audio host's source channel. */
export const voiceMessageCommand = defineInvokeEventa<{ status: 'accepted' | 'closed', text?: string }, VoiceMessageCommand>('eventa:voice:message-command')
export const voiceMessagesChanged = defineEventa<readonly VoiceMessageSnapshot[]>('eventa:voice:messages-changed')
export const voiceRequestMessages = defineEventa('eventa:voice:request-messages')
/**
 * A voice message left the chat after its submit, because the transcriber recognized no speech in it.
 * The control that recorded it reports `error`.
 */
export const voiceMessageDropped = defineEventa<{ id: string, sessionId: string, error: string }>('eventa:voice:message-dropped')

/**
 * A window that needs the microphone alone, for example for a voiceprint enrollment, holds a capture lease.
 * While any lease holds, the voice host begins no input and records no voice message, and it ends the ones that run.
 * The holder renews the lease before `until`, a Unix time in milliseconds, and sends `until: 0` to release it.
 * A lease that nobody renews ends at `until`, so a closed window cannot keep the voice host paused.
 */
export const voiceCaptureLease = defineEventa<{ id: string, until: number }>('eventa:voice:capture-lease')
