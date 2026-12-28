import type { ChildProcess } from 'node:child_process'

import type { ActionInstruction } from '../action/types'

import { fork, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { clearTimeout, setTimeout } from 'node:timers'

import { afterEach, beforeEach, expect, vi } from 'vitest'

export async function bounded<T>(promise: Promise<T>, timeoutMs = 5_000): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`Worker event did not arrive within ${timeoutMs}ms`)), timeoutMs)
      }),
    ])
  }
  finally {
    clearTimeout(timer)
  }
}

/** Whether the operating system has no process left for this worker. */
export function isGone(worker: ChildProcess | undefined): boolean {
  if (!worker?.pid)
    throw new Error('Runner did not fork a worker')
  return spawnSync('kill', ['-0', String(worker.pid)]).status === 1
}

interface ActionRun {
  action: ActionInstruction
  succeed: (result: unknown) => void
  fail: (error: Error) => void
}

/**
 * Takes the place of the action executor and records each action that starts. A script only sees what the planner
 * answers, so `runs` is the count to trust.
 *
 * With `respond`, an action settles with what it returns or throws. Without it, an action stays held until the test
 * calls `succeed` or `fail` on its run.
 */
export function createActionControl(respond?: (action: ActionInstruction) => unknown) {
  const runs: ActionRun[] = []
  let waiting: { count: number, resolve: () => void }[] = []

  return {
    runs,
    async execute(action: ActionInstruction): Promise<unknown> {
      const outcome = Promise.withResolvers<unknown>()
      runs.push({ action, succeed: outcome.resolve, fail: outcome.reject })
      for (const waiter of waiting.filter(({ count }) => count <= runs.length))
        waiter.resolve()
      waiting = waiting.filter(({ count }) => count > runs.length)
      return respond ? respond(action) : await outcome.promise
    },
    /** Resolves once `count` actions have started. */
    async started(count: number): Promise<void> {
      if (runs.length >= count)
        return
      const { promise, resolve } = Promise.withResolvers<void>()
      waiting.push({ count, resolve })
      await bounded(promise)
    },
  }
}

export function trackSandboxWorkers(): () => ChildProcess[] {
  const workers = () => vi.mocked(fork).mock.results.flatMap((result, index) =>
    result.type === 'return' && String(vi.mocked(fork).mock.calls[index]?.[0]).endsWith('/js-planner-worker.ts')
      ? [result.value]
      : [],
  )

  beforeEach(() => {
    vi.mocked(fork).mockClear()
  })
  afterEach(async () => {
    try {
      const results = await Promise.allSettled(workers().map(async (child) => {
        const pid = child.pid
        expect(pid).toBeTypeOf('number')
        console.info(`planner-worker PID=${pid}`)
        try {
          if (child.exitCode === null && child.signalCode === null)
            await bounded(once(child, 'exit'))
        }
        finally {
          if (child.exitCode === null && child.signalCode === null) {
            const exited = once(child, 'exit')
            child.kill('SIGKILL')
            await bounded(exited)
          }
          const probe = spawnSync('kill', ['-0', String(pid)])
          expect(probe.error).toBeUndefined()
          expect(probe.status, `Worker ${pid} must be gone`).toBe(1)
          console.info(`planner-worker PID=${pid} kill -0=${probe.status}`)
        }
      }))
      const failures = results.flatMap(result => result.status === 'rejected' ? [result.reason] : [])
      if (failures.length > 0)
        throw new AggregateError(failures, 'Sandbox worker cleanup failed')
    }
    finally {
      vi.useRealTimers()
    }
  }, 15_000)

  return workers
}
