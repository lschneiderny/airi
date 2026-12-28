import type {
  ParentToWorkerMessage,
  SandboxWorkerRequest,
  SandboxWorkerResult,
  WorkerToParentMessage,
} from './js-planner-sandbox-protocol'

import { fork } from 'node:child_process'
import { realpathSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

import { errorMessageFromValue } from '../../utils/error-message'
import {
  createWorkerError,
  serializeWorkerError,
} from './js-planner-sandbox-protocol'

const require = createRequire(import.meta.url)

const SANDBOX_WORKER_ENTRY_PATH = realpathSync(fileURLToPath(new URL('./js-planner-worker.ts', import.meta.url)))
const ISOLATED_VM_ENTRY_PATH = realpathSync(require.resolve('isolated-vm'))
const SANDBOX_SOURCE_DIRECTORY = realpathSync(dirname(SANDBOX_WORKER_ENTRY_PATH))

function ancestorPath(path: string, levels: number): string {
  let current = path
  for (let index = 0; index < levels; index++)
    current = dirname(current)
  return current
}

const PNPM_MODULE_STORE_PATH = realpathSync(ancestorPath(ISOLATED_VM_ENTRY_PATH, 4))

function cloneStructured<T>(value: T): T {
  if (typeof value === 'undefined')
    return value

  try {
    return structuredClone(value)
  }
  catch {
    return JSON.parse(JSON.stringify(value)) as T
  }
}

interface SandboxRunnerOptions {
  bridgeTimeoutMs: number
  maxBridgeCalls: number
  /** `deadline` aborts when this request times out. The script then has its rejection, so a later outcome is too late. */
  onBridgeRequest: (method: string, args: unknown[], deadline: AbortSignal) => Promise<unknown>
  /** Kills the worker when it aborts, also while a bridge request is still pending. The evaluation then rejects. */
  signal?: AbortSignal
}

/**
 * Runs one planner script in a restricted child process.
 *
 * Call stack:
 *
 * JavaScriptPlanner (./js-planner)
 *   -> {@link executeSandboxWorker}
 *     -> runEvaluation (./js-planner-worker, child process)
 *       -> {@link SandboxRunnerOptions.onBridgeRequest} (parent process, over IPC)
 *     -> {@link SandboxWorkerResult}
 */
export async function executeSandboxWorker(
  request: SandboxWorkerRequest,
  options: SandboxRunnerOptions,
): Promise<SandboxWorkerResult> {
  const hardTimeoutMs = Math.max(request.timeoutMs + 2_000, options.bridgeTimeoutMs + 2_000)

  return await new Promise<SandboxWorkerResult>((resolve, reject) => {
    const stderrChunks: string[] = []
    let bridgeCallCount = 0
    let hardTimeout: ReturnType<typeof setTimeout> | undefined
    let settled = false
    let outcome: (() => void) | undefined
    const bridgeTimeouts = new Set<ReturnType<typeof setTimeout>>()

    const child = fork(SANDBOX_WORKER_ENTRY_PATH, [ISOLATED_VM_ENTRY_PATH, String(hardTimeoutMs)], {
      cwd: SANDBOX_SOURCE_DIRECTORY,
      env: {},
      execArgv: [
        '--permission',
        '--allow-addons',
        `--allow-fs-read=${SANDBOX_SOURCE_DIRECTORY}`,
        `--allow-fs-read=${PNPM_MODULE_STORE_PATH}`,
        // NOTICE:
        // The worker cannot load isolated-vm without read access to this path.
        // node-gyp-build calls existsSync('/etc/alpine-release'). Node 26 throws ERR_ACCESS_DENIED under --permission.
        // Source: node_modules/node-gyp-build/node-gyp-build.js, isAlpine().
        // When node-gyp-build stops this check, or existsSync returns false here, remove this path.
        '--allow-fs-read=/etc/alpine-release',
        '--disable-proto=throw',
        '--frozen-intrinsics',
        '--no-warnings',
      ],
      serialization: 'advanced',
      signal: options.signal,
      killSignal: 'SIGKILL',
      stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
    })

    const finalize = (handler: () => void) => {
      if (settled)
        return

      settled = true
      if (hardTimeout)
        clearTimeout(hardTimeout)
      for (const timeout of bridgeTimeouts)
        clearTimeout(timeout)
      bridgeTimeouts.clear()
      child.removeAllListeners()
      child.stderr?.removeAllListeners()
      handler()
    }

    const withCapturedStderr = (message: string): string => {
      const stderr = stderrChunks.join('').trim()
      return stderr.length > 0 ? `${message}\n${stderr}` : message
    }

    const fail = (error: unknown) => {
      outcome = () => reject(createWorkerError(withCapturedStderr(errorMessageFromValue(error)), undefined, error))
      if (child.pid)
        void child.kill('SIGKILL')
      else
        finalize(outcome)
    }

    /** Without the callback, Node emits a refused write as `error`, which replaces an abort or has no listener left. */
    const send = (message: ParentToWorkerMessage) => {
      child.send(message, (error) => {
        if (error && !outcome)
          fail(error)
      })
    }

    const respondToBridgeRequest = async (
      message: Extract<WorkerToParentMessage, { type: 'bridge-request' }>,
    ): Promise<void> => {
      let response: ParentToWorkerMessage
      let bridgeTimeout: ReturnType<typeof setTimeout> | undefined
      const deadline = new AbortController()

      try {
        bridgeCallCount++
        if (bridgeCallCount > options.maxBridgeCalls) {
          throw new Error(`Sandbox bridge call limit exceeded: max ${options.maxBridgeCalls} per evaluation`)
        }

        const result = await Promise.race([
          options.onBridgeRequest(message.method, message.args, deadline.signal),
          new Promise<never>((_, reject) => {
            bridgeTimeout = setTimeout(() => {
              deadline.abort()
              reject(new Error(`Sandbox bridge timed out after ${options.bridgeTimeoutMs}ms for ${message.method}`))
            }, options.bridgeTimeoutMs)
            bridgeTimeouts.add(bridgeTimeout)
          }),
        ])

        response = {
          type: 'bridge-response',
          requestId: message.requestId,
          ok: true,
          result: cloneStructured(result),
        }
      }
      catch (error) {
        response = {
          type: 'bridge-response',
          requestId: message.requestId,
          ok: false,
          error: serializeWorkerError(error),
        }
      }
      finally {
        if (bridgeTimeout) {
          clearTimeout(bridgeTimeout)
          bridgeTimeouts.delete(bridgeTimeout)
        }
      }

      // The host action can outlive the evaluation. `connected` stays true until Node sees the pipe of a killed worker close.
      if (!outcome && child.connected)
        send(response)
    }

    hardTimeout = setTimeout(() => {
      const timeoutError = createWorkerError(
        withCapturedStderr(`Sandbox worker timed out after ${hardTimeoutMs}ms`),
      )
      outcome = () => reject(timeoutError)
      void child.kill('SIGKILL')
    }, hardTimeoutMs)

    child.stderr?.on('data', chunk => stderrChunks.push(String(chunk)))

    child.on('error', fail)

    child.on('exit', (code, signal) => {
      if (settled)
        return

      const reason = signal
        ? `Sandbox worker exited via signal ${signal}`
        : code === 124
          ? `Sandbox worker timed out after ${hardTimeoutMs}ms`
          : `Sandbox worker exited with code ${code ?? 'unknown'}`

      outcome ??= () => reject(createWorkerError(withCapturedStderr(reason)))
      finalize(outcome)
    })

    child.on('message', (message: WorkerToParentMessage) => {
      if (outcome)
        return
      if (!message || typeof message !== 'object')
        return

      if (message.type === 'ready') {
        send({ type: 'evaluate', payload: request })
        return
      }

      if (message.type === 'bridge-request') {
        void respondToBridgeRequest(message)
        return
      }

      if (message.type === 'result') {
        // A response alone does not prove the native isolate or process stopped.
        // Keep the hard deadline armed and settle only after the child's exit.
        outcome = () => resolve(message.result)
        return
      }

      if (message.type === 'error') {
        outcome = () => reject(createWorkerError(withCapturedStderr(message.error.message), message.state, message.error))
        return
      }

      if (message.type === 'catastrophic-error') {
        outcome = () => reject(createWorkerError(withCapturedStderr(message.error.message), undefined, message.error))
        void child.kill('SIGKILL')
      }
    })
  })
}
