/** How long a signal leaves for the teardown, whose own waits can add up to about 70 s, so the exit stays within a minute. */
const ORDERLY_EXIT_MS = 45_000

/** Settles as `work` does, or rejects with the signal's reason as soon as it aborts. The abandoned work runs on unobserved. */
export async function abortable<T>(work: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (!signal)
    return await work
  // The work can still reject after the abort, when nobody waits for it any more.
  work.catch(() => {})
  signal.throwIfAborted()
  let onAbort = () => {}
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => reject(signal.reason)
    signal.addEventListener('abort', onAbort, { once: true })
  })
  try {
    return await Promise.race([work, aborted])
  }
  finally {
    signal.removeEventListener('abort', onAbort)
  }
}

/** The end of the orderly exit that a signal starts. */
export interface ExitDeadline {
  /** Resolves 45 s after the signal aborted; never without an abort. */
  passed: Promise<void>
  /** Drops the timer, so a finished command does not wait for it. */
  dispose: () => void
}

export function exitDeadline(signal: AbortSignal | undefined, sleep: (ms: number, signal?: AbortSignal) => Promise<void>): ExitDeadline {
  const disposed = new AbortController()
  const passed = new Promise<void>((resolve) => {
    const start = () => {
      void sleep(ORDERLY_EXIT_MS, disposed.signal).then(resolve, () => {})
    }
    if (signal?.aborted)
      start()
    else
      signal?.addEventListener('abort', start, { once: true, signal: disposed.signal })
  })
  return { passed, dispose: () => disposed.abort() }
}
