import type { TurnRef } from '@proj-airi/core-agent'

import type { VoiceStopTarget } from '../../services/speech/bus'

import { defineInvoke } from '@moeru/eventa'
import { createContext } from '@moeru/eventa/adapters/broadcast-channel'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { shallowRef } from 'vue'

import { voiceInterrupt } from '../../services/speech/bus'
import { hostSpeechStop } from './speech-stop'

const cleanups: (() => void)[] = []

afterEach(() => {
  cleanups.splice(0).forEach(cleanup => cleanup())
})

/** A gate port as the worker holds it, and the messages it posts to the gate. */
function gatePort() {
  const channel = new MessageChannel()
  const received: unknown[] = []
  channel.port1.onmessage = event => received.push(event.data)
  cleanups.push(() => channel.port1.close())
  return { port: channel.port2, received }
}

/** Sends a stop from another window, as the chat window does. */
function stopFromChat(target: VoiceStopTarget) {
  const channel = new BroadcastChannel('proj-airi:pipelines:outputs:speech')
  cleanups.push(() => channel.close())
  return defineInvoke(createContext(channel).context, voiceInterrupt)({ ...target, requestId: crypto.randomUUID() })
}

function host(turns: readonly TurnRef[]) {
  const listed = shallowRef(turns)
  const interrupt = vi.fn(async (_turns: readonly TurnRef[], _cause: string, _userStop: boolean) => ({ status: 'recorded' as const }))
  const speechStop = hostSpeechStop({ turns: listed, interrupt })
  cleanups.push(speechStop.stop)
  return { listed, interrupt, speechStop }
}

describe('speech stop host', () => {
  it('withdraws the gates of the session it names and interrupts exactly the turns listed when the stop arrives', async () => {
    const alice = { sessionId: 'alice', turnId: 'a1' }
    const bob = { sessionId: 'bob', turnId: 'b1' }
    const { listed, interrupt, speechStop } = host([alice, bob])
    const aliceGate = gatePort()
    const bobGate = gatePort()
    speechStop.openGate(alice, aliceGate.port)
    speechStop.openGate(bob, bobGate.port)

    expect(await stopFromChat({ reason: 'manual-chat', sessionId: 'alice', userStop: true })).toEqual({ status: 'recorded' })
    expect(interrupt).toHaveBeenCalledExactlyOnceWith([alice], 'manual-chat', true)
    await expect.poll(() => aliceGate.received).toEqual([{ type: 'withdraw' }])

    // A turn that opens after the stop answered is not touched by it.
    const next = { sessionId: 'alice', turnId: 'a2' }
    const nextGate = gatePort()
    listed.value = [bob, next]
    speechStop.openGate(next, nextGate.port)
    expect(await stopFromChat({ reason: 'manual-chat', sessionId: 'bob' })).toEqual({ status: 'recorded' })
    expect(interrupt).toHaveBeenLastCalledWith([bob], 'manual-chat', false)
    await expect.poll(() => bobGate.received).toEqual([{ type: 'withdraw' }])
    expect(nextGate.received).toEqual([])
    expect(aliceGate.received).toEqual([{ type: 'withdraw' }])
  })

  it('interrupts the turns chosen when the stop first arrived, though a turn opens before the page takes it', async () => {
    const first = { sessionId: 'alice', turnId: 'a1' }
    const { listed, interrupt, speechStop } = host([first])
    // A stop that names no listed turn, answered once the worker runs.
    await stopFromChat({ reason: 'manual-chat', sessionId: 'nobody' })
    interrupt.mockClear()
    const firstGate = gatePort()
    speechStop.openGate(first, firstGate.port)

    const stopped = stopFromChat({ reason: 'manual-chat', sessionId: 'alice' })
    // Hold the page, as a render frame does, while the worker hears the stop and withdraws the first turn's gate.
    // Microtasks only: the request is posted, and no task of the page runs, so the page has not taken the stop.
    for (let step = 0; step < 20; step++)
      await Promise.resolve()
    const until = performance.now() + 150
    while (performance.now() < until) {
      // The worker and the audio thread run on.
    }
    const next = { sessionId: 'alice', turnId: 'a2' }
    const nextGate = gatePort()
    listed.value = [first, next]
    speechStop.openGate(next, nextGate.port)

    expect(await stopped).toEqual({ status: 'recorded' })
    expect(interrupt).toHaveBeenCalledExactlyOnceWith([first], 'manual-chat', false)
    expect(firstGate.received).toEqual([{ type: 'withdraw' }])
    expect(nextGate.received).toEqual([])
  })

  it('answers a stop sent while the worker still loads', async () => {
    const alice = { sessionId: 'alice', turnId: 'a1' }
    const interrupt = vi.fn(async (_turns: readonly TurnRef[], _cause: string, _userStop: boolean) => ({ status: 'recorded' as const }))
    const speechStop = hostSpeechStop({ turns: shallowRef([alice]), interrupt })
    cleanups.push(speechStop.stop)

    expect(await stopFromChat({ reason: 'manual-chat', sessionId: 'alice' })).toEqual({ status: 'recorded' })
    expect(interrupt).toHaveBeenCalledWith([alice], 'manual-chat', false)
  })

  it('stops every listed turn for an all-sessions command', async () => {
    const turns = [{ sessionId: 'alice', turnId: 'a1' }, { sessionId: 'bob', turnId: 'b1' }]
    const { interrupt } = host(turns)

    expect(await stopFromChat({ reason: 'manual-all' })).toEqual({ status: 'recorded' })
    expect(interrupt).toHaveBeenCalledWith(turns, 'manual-all', false)
  })
})
