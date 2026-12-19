/// <reference types="@types/audioworklet" />

type GateState = 'open' | 'audible' | 'withdrawn'

/** A message to the gate, on its own port or on a port handed to another thread. */
type GateMessage
  = | { type: 'withdraw', id?: number }
    | { type: 'check', id?: number }
    | { type: 'remote', port: MessagePort }
    | { type: 'close' }

/**
 * Passes one playback group's audio and decides, on the render thread, whether any of it was heard.
 *
 * Until a nonzero sample passes, a withdrawal silences the gate for good. Once one has passed, the gate stays open and
 * a withdrawal changes nothing: samples already rendered are committed to the output and cannot be taken back.
 */
class SpeechGateProcessor extends AudioWorkletProcessor {
  private state: GateState = 'open'
  private closed = false
  private readonly remotes: MessagePort[] = []

  constructor() {
    super()
    this.listen(this.port)
  }

  private listen(port: MessagePort) {
    port.onmessage = (event: MessageEvent<GateMessage>) => this.receive(event.data, port)
  }

  private receive(message: GateMessage, port: MessagePort) {
    switch (message.type) {
      case 'remote':
        this.remotes.push(message.port)
        this.listen(message.port)
        return
      case 'close':
        // The processor retires: its ports close, so neither side keeps the other alive.
        this.closed = true
        this.remotes.splice(0).forEach(remote => remote.close())
        this.port.close()
        return
      case 'withdraw':
        if (this.state === 'open') {
          this.state = 'withdrawn'
          // The thread that plays the clips learns it too, so it never announces what the gate kept silent.
          if (port !== this.port)
            this.port.postMessage({ type: 'state', state: this.state, at: currentTime })
        }
        port.postMessage({ type: 'state', id: message.id, state: this.state, at: currentTime })
        return
      case 'check':
        port.postMessage({ type: 'state', id: message.id, state: this.state, at: currentTime })
    }
  }

  /** Triggering workflow: browser render quantum → group samples → output, and the first audible sample → state message. */
  process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    if (this.closed)
      return false
    // A withdrawn gate leaves its output at zero.
    if (this.state === 'withdrawn')
      return true
    const input = inputs[0]
    const output = outputs[0]
    for (let channel = 0; channel < output.length; channel++) {
      const samples = input[channel]
      if (!samples)
        continue
      output[channel].set(samples)
      if (this.state === 'open' && samples.some(sample => sample !== 0)) {
        this.state = 'audible'
        this.port.postMessage({ type: 'state', state: this.state, at: currentTime })
      }
    }
    return true
  }
}

registerProcessor('airi-speech-gate', SpeechGateProcessor)
