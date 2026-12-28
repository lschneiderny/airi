import type { Mineflayer } from '../../libs/mineflayer/core'
import type { RuntimeGlobals } from './js-planner'
import type { SandboxWorkerRequest } from './js-planner-sandbox-protocol'

import { fork } from 'node:child_process'
import { once } from 'node:events'
import { setImmediate } from 'node:timers/promises'

import { describe, expect, it, vi } from 'vitest'
import { z } from 'zod'

import { JavaScriptPlanner } from './js-planner'
import { executeSandboxWorker } from './js-planner-sandbox-runner'
import { bounded, createActionControl, isGone, trackSandboxWorkers } from './js-planner-worker-test-support'

vi.mock('node:child_process', async (importOriginal) => {
  const original = await importOriginal<typeof import('node:child_process')>()
  return { ...original, fork: vi.fn(original.fork) }
})

const workers = trackSandboxWorkers()
const yieldToParent = `await __plannerBridge.apply(undefined, ['resume', []], { arguments: { copy: true }, result: { promise: true, copy: true } });`

function request(script: string, timeoutMs: number): SandboxWorkerRequest {
  return {
    bootstrapScript: `globalThis.started = () => __plannerBridge.applyIgnored(undefined, ['started', []], { arguments: { copy: true } })`,
    script,
    timeoutMs,
    memoryLimitMb: 32,
    toolNames: [],
    bridgeAvailability: {
      botCall: false,
      forgetConversation: false,
      getNoActionBudget: false,
      notifyAiri: false,
      patternFind: false,
      patternGet: false,
      patternIds: false,
      patternList: false,
      queryBlockAt: false,
      queryMap: false,
      setNoActionBudget: false,
      updateAiriContext: false,
    },
    runtime: {
      actionQueue: null,
      currentInput: null,
      errorBurstGuard: null,
      event: { type: 'system_alert', payload: {}, source: { type: 'system', id: 'test' }, timestamp: 0 },
      historySeed: { conversationHistory: [], currentTurn: 0, llmLogEntries: [] },
      lastAction: null,
      llmInput: null,
      llmLogEntries: [],
      mem: {},
      noActionBudget: null,
      prevRun: null,
      querySeed: null,
      snapshot: {},
    },
  }
}

describe('planner worker lifecycle', () => {
  it('exits if IPC is already gone during startup', async () => {
    vi.useFakeTimers()
    const outcome = executeSandboxWorker(request('return 42', 100), {
      bridgeTimeoutMs: 100,
      maxBridgeCalls: 1,
      onBridgeRequest: async () => undefined,
    }).catch((error: unknown) => error)
    const [child] = workers()
    if (!child)
      throw new Error('Runner did not fork a worker')
    const exited = once(child, 'exit')

    child.disconnect()

    const exit = await bounded(exited, 2_000)
    const result = await bounded(outcome)
    expect(exit, String(result)).toEqual([0, null])
    expect(result).toBeInstanceOf(Error)
  })

  it.each([
    ['synchronous', 'started(); while (true) {}'],
    ['post-await', `${yieldToParent} started(); while (true) {}`],
  ])('exits when IPC disconnects during a %s loop', async (_, script) => {
    // Freeze only the parent timers: neither its SIGKILL nor a bridge timeout can rescue the worker.
    vi.useFakeTimers()
    const started = Promise.withResolvers<void>()
    const outcome = executeSandboxWorker(request(script, 30_000), {
      bridgeTimeoutMs: 30_000,
      maxBridgeCalls: 2,
      onBridgeRequest: async (method) => {
        if (method === 'started')
          started.resolve()
      },
    }).catch((error: unknown) => error)
    const [child] = workers()
    expect(child).toBeDefined()
    if (!child)
      throw new Error('Runner did not fork a worker')
    const exited = once(child, 'exit')

    await bounded(started.promise)
    child.disconnect()

    expect(await bounded(exited, 2_000)).toEqual([0, null])
    expect(await bounded(outcome)).toBeInstanceOf(Error)
  })

  it('stops a post-await loop with its own deadline while the parent timer is frozen', async () => {
    vi.useFakeTimers()
    const outcome = executeSandboxWorker(request(`${yieldToParent} while (true) {}`, 100), {
      bridgeTimeoutMs: 100,
      maxBridgeCalls: 1,
      onBridgeRequest: async () => undefined,
    }).catch((error: unknown) => error)
    const [child] = workers()
    expect(child).toBeDefined()
    if (!child)
      throw new Error('Runner did not fork a worker')

    const [code, signal] = await bounded(once(child, 'exit'), 5_000)

    expect(signal).toBeNull()
    expect(code).toBe(124)
    expect(await bounded(outcome)).toMatchObject({ message: 'Sandbox worker timed out after 2100ms' })
  }, 15_000)

  it('settles a successful result only after the worker is gone', async () => {
    const result = executeSandboxWorker(request('mem.answer = 42; return mem.answer', 100), {
      bridgeTimeoutMs: 100,
      maxBridgeCalls: 1,
      onBridgeRequest: async () => undefined,
    })
    const [child] = workers()

    expect(await bounded(result)).toMatchObject({ returnRaw: 42, mem: { answer: 42 } })
    expect(isGone(child)).toBe(true)
  })

  it('rejects malformed script input and still reaps the worker', async () => {
    await expect(executeSandboxWorker(request('while (', 100), {
      bridgeTimeoutMs: 100,
      maxBridgeCalls: 1,
      onBridgeRequest: async () => undefined,
    })).rejects.toThrow(/Unexpected token/)
  })

  it('accepts a fresh evaluation after repeated disconnects with late bridge replies', async () => {
    vi.useFakeTimers()
    for (let attempt = 0; attempt < 3; attempt++) {
      const started = Promise.withResolvers<void>()
      const reply = Promise.withResolvers<void>()
      const outcome = executeSandboxWorker(request(yieldToParent, 30_000), {
        bridgeTimeoutMs: 30_000,
        maxBridgeCalls: 1,
        onBridgeRequest: async () => {
          started.resolve()
          await reply.promise
        },
      }).catch((error: unknown) => error)
      const child = workers().at(-1)
      if (!child)
        throw new Error('Runner did not fork a worker')
      const exited = once(child, 'exit')

      try {
        await bounded(started.promise)
        child.disconnect()
        expect(await bounded(exited, 2_000)).toEqual([0, null])
        expect(await bounded(outcome)).toBeInstanceOf(Error)
      }
      finally {
        reply.resolve()
      }
    }

    await expect(bounded(executeSandboxWorker(request('return 42', 100), {
      bridgeTimeoutMs: 100,
      maxBridgeCalls: 1,
      onBridgeRequest: async () => undefined,
    }))).resolves.toMatchObject({ returnRaw: 42 })
  }, 15_000)
})

const deniedBotMethods = ['end', 'quit', 'on', 'once', 'off', 'addListener', 'removeListener', 'removeAllListeners', 'emit']
/** Lets a script go on after a rejection, and logs what the planner answered. */
const attempt = `const attempt = async (call) => { try { await call(); log('accepted') } catch (error) { log(error.message) } }`
const accepted = `'accepted'`

/** The planner with its own limits, as the brain creates it, a bot that only records calls, and one benign action. */
function createLimitTrial() {
  const botCalls: string[] = []
  const record = (method: string, result?: unknown) => [method, () => {
    botCalls.push(method)
    return result
  }]
  const bot = Object.fromEntries([
    ...deniedBotMethods.map(method => record(method)),
    record('lookAt'),
    record('blockAt', { name: 'stone' }),
  ])
  const globals: RuntimeGlobals = {
    event: { type: 'system_alert', payload: {}, source: { type: 'system', id: 'test' }, timestamp: 0 },
    snapshot: {},
    mineflayer: Object.assign({} as Mineflayer, { bot }),
  }
  const chat = {
    name: 'chat',
    description: 'Benign action',
    schema: z.object({ message: z.string() }),
    perform: () => () => undefined,
  }
  const planner = new JavaScriptPlanner()
  return {
    botCalls,
    evaluate: (script: string, control = createActionControl(() => 'sent')) =>
      planner.evaluate(`${attempt}\n${script}`, [chat], globals, control.execute),
  }
}

describe('planner limits', () => {
  it('keeps denied methods from the bot when a script catches each rejection', async () => {
    const { botCalls, evaluate } = createLimitTrial()

    const denied = await evaluate(`for (const method of ${JSON.stringify(deniedBotMethods)}) await attempt(() => botCall(method, []))`)

    expect(denied.logs).toEqual(deniedBotMethods.map(method => `'botCall: method "${method}" is not allowed'`))
    expect(botCalls).toEqual([])

    const permitted = await evaluate(`await botCall('lookAt', [{ x: 1, y: 2, z: 3 }]); return (await botCall('blockAt', [{ x: 1, y: 2, z: 3 }])).name`)

    expect(permitted.returnValue).toBe(`'stone'`)
    expect(botCalls).toEqual(['lookAt', 'blockAt'])
  })

  it('runs five actions per turn when a script asks for eight', async () => {
    const { evaluate } = createLimitTrial()
    const control = createActionControl(() => 'sent')
    const script = 'for (let message = 1; message <= 8; message++) await attempt(() => chat(String(message)))'

    const first = await evaluate(script, control)

    expect(control.runs.map(run => run.action.params.message)).toEqual(['1', '2', '3', '4', '5'])
    expect(first.logs).toEqual([...Array.from({ length: 5 }).fill(accepted), ...Array.from({ length: 3 }).fill(`'Action limit exceeded: max 5 actions per turn'`)])
    expect(isGone(workers().at(-1))).toBe(true)

    await evaluate(script, control)

    expect(control.runs).toHaveLength(10)
  })

  it('counts a failed and an invalid action against the turn', async () => {
    const { evaluate } = createLimitTrial()
    const control = createActionControl(({ params }) => {
      if (params.message === 'fail')
        throw new Error('synthetic failure')
    })

    const turn = await evaluate(`
      const answers = [await chat('fail'), await chat({ message: 1 })]
      for (const message of ['3', '4', '5', '6']) await attempt(() => chat(message))
      return answers.map(answer => answer.ok).join()
    `, control)

    expect(turn.returnValue).toBe(`'false,false'`)
    expect(control.runs.map(run => run.action.params.message)).toEqual(['fail', '3', '4', '5'])
    expect(turn.logs).toEqual([accepted, accepted, accepted, `'Action limit exceeded: max 5 actions per turn'`])
  })

  it('passes 64 bridge calls per evaluation when a script makes 70', async () => {
    const { botCalls, evaluate } = createLimitTrial()
    const script = `for (let call = 1; call <= 70; call++) await attempt(() => botCall('blockAt', []))`

    const first = await evaluate(script)

    expect(botCalls).toHaveLength(64)
    expect(first.logs.filter(line => line === accepted)).toHaveLength(64)
    expect(first.logs.filter(line => line === `'Sandbox bridge call limit exceeded: max 64 per evaluation'`)).toHaveLength(6)

    await evaluate(script)

    expect(botCalls).toHaveLength(128)
  })

  it('ends an evaluation that outgrows the isolate and accepts the next one', async () => {
    const { evaluate } = createLimitTrial()
    // isolated-vm treats its limit as a guideline: an isolate of 32 MB still holds 40 MB. 64 MB is past it on every run.
    const hold = (megabytes: number) => `
      const kept = []
      for (let index = 0; index < ${megabytes}; index++) kept.push(new Array(131072).fill(index + 0.5))
      return kept.length
    `

    await expect(evaluate(hold(16))).resolves.toMatchObject({ returnValue: '16' })
    await expect(evaluate(hold(64))).rejects.toThrow('Isolate was disposed during execution due to memory limit')
    expect(isGone(workers().at(-1))).toBe(true)
    await expect(evaluate(hold(16))).resolves.toMatchObject({ returnValue: '16' })
  })

  it('ends an evaluation whose action is still held after 30 seconds and accepts the next one', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const { evaluate } = createLimitTrial()
    const control = createActionControl()
    const outcome = evaluate(`await chat('held')`, control).catch((error: unknown) => error)
    await control.started(1)

    await vi.advanceTimersByTimeAsync(30_000)

    expect(await bounded(outcome)).toMatchObject({ message: 'Sandbox bridge timed out after 30000ms for tool' })
    expect(isGone(workers().at(-1))).toBe(true)
    await expect(bounded(evaluate('return 42'))).resolves.toMatchObject({ returnValue: '42' })
  }, 15_000)

  it('starts each evaluation in a new process without the globals of the last one', async () => {
    const { evaluate } = createLimitTrial()

    await evaluate('globalThis.left = 1; Array.prototype.left = 1; mem.kept = 1')
    const next = await evaluate('return [typeof left, typeof [].left, mem.kept].join()')

    expect(next.returnValue).toBe(`'undefined,undefined,1'`)
    expect(new Set(workers().map(worker => worker.pid)).size).toBe(2)
  })

  it('gives the worker process no host environment, files, processes or threads', async () => {
    vi.stubEnv('AIRI_SYNTHETIC_HOST_VALUE', 'synthetic')
    try {
      const { evaluate } = createLimitTrial()
      await evaluate('return 42')
      const options = vi.mocked(fork).mock.calls[0]?.[2]
      // The probe is a process of its own with the options of the worker, because no script can reach the process.
      const probe = fork(import.meta.filename, [], {
        ...options,
        execArgv: [...options?.execArgv ?? [], '--eval', `
          const attempt = (call) => { try { call(); return 'allowed' } catch (error) { return error.code } }
          process.send({
            value: process.env.AIRI_SYNTHETIC_HOST_VALUE ?? 'absent',
            ownSource: attempt(() => process.getBuiltinModule('fs').readFileSync('js-planner-worker.ts')),
            otherFile: attempt(() => process.getBuiltinModule('fs').readFileSync('../../../package.json')),
            write: attempt(() => process.getBuiltinModule('fs').mkdirSync('js-planner-worker.ts')),
            process: attempt(() => process.getBuiltinModule('child_process').spawnSync(process.execPath, ['--version'])),
            thread: attempt(() => new (process.getBuiltinModule('worker_threads').Worker)('', { eval: true })),
          }, () => process.disconnect())
        `],
      })
      const exited = once(probe, 'exit')
      const [report] = await bounded(once(probe, 'message'))
      await bounded(exited)

      expect(report).toEqual({
        value: 'absent',
        ownSource: 'allowed',
        otherFile: 'ERR_ACCESS_DENIED',
        write: 'ERR_ACCESS_DENIED',
        process: 'ERR_ACCESS_DENIED',
        thread: 'ERR_ACCESS_DENIED',
      })
    }
    finally {
      vi.unstubAllEnvs()
    }
  })
})

/** What a script sees of the run before it, as one line for each action. */
const previousActions = `prevRun.actions.map(({ action, ok, result, error }) => [action.params.message, ok, result ?? error].join())`

describe('planner evaluation ownership', () => {
  it.each((['succeeds', 'fails'] as const).flatMap(outcome => (['before', 'during', 'after'] as const).map(when => [outcome, when] as const)))('ignores a timed-out action that %s %s the next evaluation', async (outcome, when) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const { evaluate } = createLimitTrial()
    const control = createActionControl()
    const release = async (moment: typeof when) => {
      if (moment !== when)
        return
      if (outcome === 'succeeds')
        control.runs[0]?.succeed('late result')
      else
        control.runs[0]?.fail(new Error('late failure'))
      // The planner handles the outcome in microtasks, and all of them run before this resolves.
      await setImmediate()
    }

    const first = evaluate(`await attempt(() => chat('late'))`, control)
    await control.started(1)
    // The bridge timeout is the next timer. How long it takes is the concern of the limit tests.
    await vi.advanceTimersToNextTimerAsync()
    const timedOut = await bounded(first)

    await release('before')
    const next = evaluate(`log(${previousActions}, lastAction); await chat('own'); await chat('refused'); return 'next'`, control)
    await control.started(2)
    await release('during')
    control.runs[1]?.succeed('own result')
    await control.started(3)
    control.runs[2]?.fail(new Error('own failure'))
    const result = await bounded(next)
    await release('after')
    const history = await bounded(evaluate(`log(${previousActions}, prevRun.logs, prevRun.returnRaw, lastAction?.action.params.message)`))

    expect(timedOut).toEqual({ actions: [], logs: [expect.stringContaining('Sandbox bridge timed out')] })
    expect(result).toEqual({
      actions: [
        { action: { tool: 'chat', params: { message: 'own' } }, ok: true, result: 'own result' },
        { action: { tool: 'chat', params: { message: 'refused' } }, ok: false, error: 'own failure' },
      ],
      logs: ['[] null'],
      returnValue: `'next'`,
    })
    expect(history.logs).toEqual([`[ 'own,true,own result', 'refused,false,own failure' ] [ '[] null' ] 'next' 'refused'`])
    expect(control.runs.map(run => run.action.params.message)).toEqual(['late', 'own', 'refused'])
  }, 15_000)

  it.each(['succeeds', 'fails'] as const)('ignores a timed-out action that %s while its own script goes on', async (outcome) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const { evaluate } = createLimitTrial()
    const control = createActionControl()

    const running = evaluate(`await chat('timely'); await attempt(() => chat('late')); await chat('next')`, control)
    await control.started(1)
    control.runs[0]?.succeed('timely result')
    await control.started(2)
    await vi.advanceTimersToNextTimerAsync()
    await control.started(3)
    if (outcome === 'succeeds')
      control.runs[1]?.succeed('late result')
    else
      control.runs[1]?.fail(new Error('late failure'))
    await setImmediate()
    control.runs[2]?.succeed('next result')
    const result = await bounded(running)
    const history = await bounded(evaluate(`log(${previousActions}, lastAction?.action.params.message)`))

    expect(result).toEqual({
      actions: [
        { action: { tool: 'chat', params: { message: 'timely' } }, ok: true, result: 'timely result' },
        { action: { tool: 'chat', params: { message: 'next' } }, ok: true, result: 'next result' },
      ],
      logs: [expect.stringContaining('Sandbox bridge timed out')],
    })
    expect(history.logs).toEqual([`[ 'timely,true,timely result', 'next,true,next result' ] 'next'`])
  }, 15_000)

  // The debug REPL and a turn share a planner, and a turn can start while the REPL still evaluates.
  it('keeps the actions of two overlapping evaluations apart', async () => {
    const { evaluate } = createLimitTrial()
    const control = createActionControl()

    const first = evaluate(`await chat('first')`, control)
    await control.started(1)
    const second = evaluate(`await chat('second')`, control).catch((error: unknown) => error)
    await control.started(2)
    control.runs[0]?.succeed('first result')
    const firstResult = await bounded(first)
    control.runs[1]?.succeed('second result')

    expect(await bounded(second)).toMatchObject({ actions: [{ action: { params: { message: 'second' } }, result: 'second result' }] })
    expect(firstResult.actions).toMatchObject([{ action: { params: { message: 'first' } }, result: 'first result' }])
  })
})
