import type { TurnRef } from '@proj-airi/core-agent'
import type { Ref } from 'vue'

import type { VoiceStopRequest } from '../../services/speech/bus'

import { defineInvoke, defineInvokeHandler } from '@moeru/eventa'
import { createContext, workerErrorEvent } from '@moeru/eventa/adapters/webworkers'
import { watch } from 'vue'

import { getSpeechBusContext, voiceInterrupt } from '../../services/speech/bus'
import { speechStopChoose, speechStopGateOpened, speechStopTurnsChanged } from './speech-stop-events'

export interface SpeechStopHost {
  /** Hands the worker the gate of a response's playback, so a stop withdraws it without the page. */
  openGate: (turn: TurnRef, port: MessagePort) => void
  stop: () => void
}

/**
 * Answers the bus's stop requests for the speech output host; the page is the only responder. A worker chooses each
 * stop's responses, off a main thread that a render loop can hold for a whole frame: the responses that `turns` lists
 * when the stop first reaches it, with their playback gates withdrawn on the audio thread at once. The page interrupts
 * exactly that choice. Without a worker, or once it fails, the page chooses the responses listed when the stop reaches
 * it, and a stop waits for its main thread.
 */
export function hostSpeechStop(options: {
  turns: Readonly<Ref<readonly TurnRef[]>>
  /**
   * Interrupts the chosen responses and resolves the host's receipt. It rejects when the host can no longer record
   * the interruption, so the caller asks the next host. `userStop` is true when the user pressed Stop.
   */
  interrupt: (turns: readonly TurnRef[], cause: string, userStop: boolean) => Promise<{ status: 'recorded' | 'failed' }>
}): SpeechStopHost {
  const stops: (() => void)[] = []
  let worker: Worker | undefined
  let context: ReturnType<typeof createContext>['context'] | undefined
  /** Aborted when the worker fails, so a stop waiting for its choice takes the page's. */
  const workerLife = new AbortController()

  function stopWorker() {
    worker?.terminate()
    worker = undefined
    context = undefined
    workerLife.abort()
  }

  async function choose(request: VoiceStopRequest) {
    // The page's own choice is fixed as the stop reaches it, so a response that opens while the worker is asked is
    // never taken in its place.
    const listed = request.reason === 'manual-all' ? options.turns.value : options.turns.value.filter(turn => turn.sessionId === request.sessionId)
    if (context) {
      try {
        return (await defineInvoke(context, speechStopChoose)(request, { signal: workerLife.signal })).turns
      }
      catch {}
    }
    return listed
  }

  stops.push(defineInvokeHandler(getSpeechBusContext(), voiceInterrupt, async request => options.interrupt(await choose(request), request.reason, request.userStop ?? false)))

  try {
    worker = new Worker(new URL('./speech-stop.worker.ts', import.meta.url), { type: 'module' })
    context = createContext(worker).context
  }
  catch (error) {
    console.warn('[speech-stop] The stop worker could not start; stops wait for the page', error)
    stopWorker()
  }
  if (context) {
    const workerContext = context
    stops.push(
      workerContext.on(workerErrorEvent, ({ body }) => {
        console.warn('[speech-stop] The stop worker failed; stops wait for the page', body?.error)
        stopWorker()
      }),
      // Synchronous, so the worker's list changes in the same order as the responses do, ahead of any later ask.
      watch(options.turns, turns => void workerContext.emit(speechStopTurnsChanged, { turns: turns.map(turn => ({ ...turn })) }), { immediate: true, flush: 'sync' }),
    )
  }

  return {
    openGate(turn, port) {
      if (!context) {
        port.close()
        return
      }
      void context.emit(speechStopGateOpened, { turn: { ...turn }, port }, { raw: {}, transfer: [port] })
    },
    stop() {
      stops.splice(0).forEach(stop => stop())
      stopWorker()
    },
  }
}
