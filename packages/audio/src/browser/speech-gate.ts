/// <reference types="vite/client" />

import type { PlaybackGate, PlaybackGateVerdict } from '@proj-airi/pipelines-audio'

import SpeechGateWorkletURL from './speech-gate.worklet?worker&url'

const modules = new WeakMap<BaseAudioContext, { ready: boolean, loading: Promise<void> }>()

/**
 * Loads the gate's worklet module into `context` once. A gate can open only after it loaded, so a playback loads it
 * when it is created, long before its first group.
 */
export function loadSpeechGate(context: BaseAudioContext): Promise<void> {
  let entry = modules.get(context)
  if (!entry) {
    const loading = context.audioWorklet.addModule(SpeechGateWorkletURL)
    const created = { ready: false, loading }
    entry = created
    modules.set(context, created)
    void loading.then(() => {
      created.ready = true
    }, () => modules.delete(context))
  }
  return entry.loading
}

/** Whether `loadSpeechGate` finished for `context`, so a gate can open without waiting. */
export function speechGateReady(context: BaseAudioContext): boolean {
  return modules.get(context)?.ready ?? false
}

interface StateMessage {
  type: 'state'
  id?: number
  state: PlaybackGateVerdict | 'open'
}

/**
 * The main-thread side of one group's gate: an `airi-speech-gate` worklet node that the group's clips play into, connected
 * to `destination`. See {@link PlaybackGate}. `remote` hands another thread, such as a worker that hears a stop sooner
 * than a busy page, a port it can withdraw the same gate through.
 */
export class SpeechGate implements PlaybackGate<AudioNode> {
  readonly node: AudioWorkletNode
  private readonly decision = Promise.withResolvers<PlaybackGateVerdict>()
  private readonly replies = new Map<number, (state: PlaybackGateVerdict | 'open') => void>()
  private known: PlaybackGateVerdict | undefined
  private nextId = 0
  readonly decided = this.decision.promise

  get verdict(): PlaybackGateVerdict | undefined {
    return this.known
  }

  constructor(context: BaseAudioContext, destination: AudioNode) {
    // One input and one output: the output follows the input's channel count.
    this.node = new AudioWorkletNode(context, 'airi-speech-gate', { numberOfInputs: 1, numberOfOutputs: 1 })
    this.node.connect(destination)
    this.node.port.onmessage = (event: MessageEvent<StateMessage>) => {
      const { id, state } = event.data
      if (state !== 'open' && !this.known) {
        this.known = state
        this.decision.resolve(state)
      }
      if (id !== undefined) {
        this.replies.get(id)?.(state)
        this.replies.delete(id)
      }
    }
  }

  private ask(type: 'withdraw' | 'check') {
    const id = this.nextId++
    return new Promise<PlaybackGateVerdict | 'open'>((resolve) => {
      this.replies.set(id, resolve)
      this.node.port.postMessage({ type, id })
    })
  }

  async withdraw(): Promise<PlaybackGateVerdict> {
    if (this.known)
      return this.known
    const state = await this.ask('withdraw')
    // A withdrawal always decides; `open` cannot come back.
    return state === 'open' ? 'withdrawn' : state
  }

  check(): Promise<PlaybackGateVerdict | 'open'> {
    return this.known ? Promise.resolve(this.known) : this.ask('check')
  }

  /** A port another thread posts `{ type: 'withdraw' }` on; the gate answers there with its state. */
  remote(): MessagePort {
    const channel = new MessageChannel()
    this.node.port.postMessage({ type: 'remote', port: channel.port2 }, [channel.port2])
    return channel.port1
  }

  /** Releases the node once its group settled. Pending questions resolve as the gate stood. */
  close() {
    for (const reply of this.replies.values())
      reply(this.known ?? 'open')
    this.replies.clear()
    this.node.port.postMessage({ type: 'close' })
    // The processor closes the port when it takes the message; closing it here could drop the message.
    this.node.port.onmessage = null
    this.node.disconnect()
  }
}
