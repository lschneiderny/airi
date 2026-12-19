import type { TurnRef } from '@proj-airi/core-agent'

import type { VoiceStopRequest } from '../../services/speech/bus'

import { defineEventa, defineInvokeEventa } from '@moeru/eventa'

/**
 * The page sends the responses it holds on each change, so the worker knows what a stop names when it arrives. The list
 * travels inside an object: the worker adapter copies an object body field by field, which turns a bare array into a
 * plain object.
 */
export const speechStopTurnsChanged = defineEventa<{ turns: readonly TurnRef[] }>('eventa:speech-stop:turns-changed')

/** The page hands over the gate of a response's playback as the response opens it; the port withdraws that gate. */
export const speechStopGateOpened = defineEventa<{ turn: TurnRef, port: MessagePort }>('eventa:speech-stop:gate-opened')

/**
 * The page asks the worker which responses a stop names. The worker chose them when it first heard the stop, from the
 * bus or from this request, whichever came first, and answers every later ask for the same request with that choice.
 */
export const speechStopChoose = defineInvokeEventa<{ turns: readonly TurnRef[] }, VoiceStopRequest>('eventa:speech-stop:choose')
