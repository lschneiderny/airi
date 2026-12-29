import type { Writable } from 'node:stream'

/** Enough text for one write, so a long history does not wait for the terminal on every line. */
const CHUNK_CHARACTERS = 64 * 1024

/** Nothing more can be written, so not even the reason can be printed. */
export class OutputFailure extends Error {
  /** `closed` tells that the reader of the output left, as `head` does. */
  constructor(readonly closed: boolean) {
    super('The output cannot be written.')
  }
}

/** Text for a stream that waits until the reader took each chunk, so a slow pipe never fills the memory. */
export class Output {
  #pending = ''

  constructor(private readonly stream: Writable) {
    // The write callback reports the failure. Without a listener the same failure would also end the process.
    stream.on('error', () => {})
  }

  async write(text: string): Promise<void> {
    this.#pending += text
    if (this.#pending.length >= CHUNK_CHARACTERS)
      await this.flush()
  }

  async flush(): Promise<void> {
    if (!this.#pending)
      return
    const chunk = this.#pending
    this.#pending = ''
    await new Promise<void>((resolve, reject) => {
      this.stream.write(chunk, error => error ? reject(new OutputFailure('code' in error && error.code === 'EPIPE')) : resolve())
    })
  }
}
