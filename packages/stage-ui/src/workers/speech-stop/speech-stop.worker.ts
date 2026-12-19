import type { TurnRef } from '@proj-airi/core-agent'

import type { VoiceStopRequest } from '../../services/speech/bus'

import { defineInvokeHandler } from '@moeru/eventa'
import { createContext } from '@moeru/eventa/adapters/webworkers/worker'

import { getSpeechBusContext, voiceInterrupt } from '../../services/speech/bus'
import { speechStopChoose, speechStopGateOpened, speechStopTurnsChanged } from './speech-stop-events'

/**
 * How many stops' choices are kept. A choice stays until this many newer stops arrived, long after the page asked for
 * it, so a late copy of a stop from the bus never chooses again; stops come from a person's clicks.
 */
const CHOICES_KEPT = 256

const { context } = createContext()

const key = (turn: TurnRef) => JSON.stringify([turn.sessionId, turn.turnId])
let turns: readonly TurnRef[] = []
/** The gate of each response's playback, by turn; dropped once the response leaves the page's list. */
const gates = new Map<string, MessagePort>()
/** Turns the page listed: a gate opens before its turn appears in the list, so only a listed turn that left drops it. */
const listed = new Set<string>()
/** Each stop's responses, by request, fixed when the worker first heard it. */
const choices = new Map<string, readonly TurnRef[]>()
let hearing = false

/**
 * The only place a stop's responses are chosen while the worker runs, off a main thread that a render loop can hold for
 * a frame: the responses listed when the stop first arrives, their gates withdrawn at once.
 */
function choose(request: VoiceStopRequest) {
  let chosen = choices.get(request.requestId)
  if (!chosen) {
    const picked = request.reason === 'manual-all' ? turns : turns.filter(turn => turn.sessionId === request.sessionId)
    chosen = picked
    choices.set(request.requestId, picked)
    if (choices.size > CHOICES_KEPT)
      choices.delete(choices.keys().next().value!)
    for (const turn of picked)
      gates.get(key(turn))?.postMessage({ type: 'withdraw' })
  }
  return chosen
}

context.on(speechStopTurnsChanged, ({ body }) => {
  turns = body?.turns ?? []
  const now = new Set(turns.map(key))
  for (const turn of listed) {
    if (now.has(turn))
      continue
    gates.get(turn)?.close()
    gates.delete(turn)
    listed.delete(turn)
  }
  now.forEach(turn => listed.add(turn))
  // The bus is heard only once the page's list arrived, so no stop is chosen from an empty list. A stop sent earlier is
  // chosen when the page asks, which comes after the list on the same port.
  if (!hearing) {
    hearing = true
    getSpeechBusContext().on(voiceInterrupt.sendEvent, ({ body }) => {
      if (body?.content)
        choose(body.content)
    })
  }
})

context.on(speechStopGateOpened, ({ body }) => {
  if (body)
    gates.set(key(body.turn), body.port)
})

defineInvokeHandler(context, speechStopChoose, request => ({ turns: choose(request).map(turn => ({ ...turn })) }))
