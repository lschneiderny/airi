import type { Client } from '@proj-airi/server-sdk'
import type { Bot } from 'mineflayer'

import type { ClientCommand, DebugMessage, ServerEvent } from '../debug/types'

import http from 'node:http'

import { EventEmitter, once } from 'node:events'
import { setImmediate } from 'node:timers/promises'

import minecraftData from 'minecraft-data'
import mineflayer from 'mineflayer'

import { Vec3 } from 'vec3'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { WebSocket } from 'ws'

import { StageRegistrations } from '../airi/stage-registrations'
import { config } from '../composables/config'
import { DebugService } from '../debug'
import { DebugServer } from '../debug/server'
import { Mineflayer } from '../libs/mineflayer'
import { TaskExecutor } from './action/task-executor'
import { Brain } from './conscious/brain'
import { JavaScriptPlanner } from './conscious/js-planner'
import { bounded, createActionControl, isGone, trackSandboxWorkers } from './conscious/js-planner-worker-test-support'
import { LLMAgent } from './conscious/llm-agent'
import { CognitiveEngine } from './index'

vi.mock('node:child_process', async (importOriginal) => {
  const original = await importOriginal<typeof import('node:child_process')>()
  return { ...original, fork: vi.fn(original.fork) }
})

const workers = trackSandboxWorkers()
const cleanups: (() => unknown)[] = []
let trials = 0

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse())
    await cleanup()
  vi.restoreAllMocks()
})

const walk = `await goToPlayer({ player_name: 'Alex', closeness: 2 })`

/** The bot of the production engine, with a synthetic connection and a model that answers when the test says so. */
async function createTrial({ reconnect = false } = {}) {
  // A brain keeps the address it started with, so a request of an earlier trial cannot count in this one.
  const baseUrl = `https://example.com/${++trials}/`
  config.openai = { apiKey: 'synthetic', baseUrl, model: 'synthetic', reasoningModel: 'synthetic' }

  /** Requests to the model, walks, which an interrupt ends, and bot methods that go on until the test releases them. */
  const model = createActionControl()
  const walks = createActionControl()
  const held = createActionControl()
  /** The connections on which the engine is ready. */
  const connections = createActionControl(() => undefined)
  vi.stubGlobal('fetch', async ({ url, signal }: Request) => {
    if (!url.startsWith(baseUrl))
      throw new Error('This request belongs to an earlier trial')
    const aborted = once(signal, 'abort').then(() => Promise.reject(signal.reason))
    return Promise.race([model.execute({ tool: 'model', params: { signal } }), aborted])
  })

  const events = new EventEmitter()
  const player = (id: number, username: string) => ({ username, entity: { id, username, position: new Vec3(id, 64, 0) } })
  const bot = Object.assign(events, {
    username: 'airi-bot',
    registry: minecraftData('1.20'),
    entity: player(0, 'airi-bot').entity,
    entities: {},
    players: { Alex: player(9, 'Alex') },
    inventory: { items: () => [{ name: 'stick', count: 1 }], slots: [] },
    health: 20,
    food: 20,
    time: { timeOfDay: 1000 },
    game: { gameMode: 'survival' },
    chat: vi.fn(),
    quit: vi.fn(),
    lookAt: async () => {},
    blockAt: () => null,
    findBlocks: () => [],
    clearControlStates: () => {},
    equip: () => held.execute({ tool: 'equip', params: {} }),
    waitForChunksToLoad: () => held.execute({ tool: 'waitForChunksToLoad', params: {} }),
    pathfinder: {
      setMovements: () => {},
      isMining: () => false,
      isBuilding: () => false,
      setGoal: () => void walks.execute({ tool: 'setGoal', params: {} }),
      stop: () => events.emit('path_stop'),
    },
  }) as unknown as Bot
  vi.spyOn(mineflayer, 'createBot').mockReturnValue(bot)
  const init = vi.spyOn(Brain.prototype, 'init')
  const execute = vi.spyOn(TaskExecutor.prototype, 'executeActionWithResult')
  const broadcast = vi.spyOn(DebugServer.prototype, 'broadcast')

  const airiClient = Object.assign({} as Client, { isReady: false, onEvent: () => {}, offEvent: () => {}, onConnectionStateChange: () => {}, send: () => {} })
  const runtime = await Mineflayer.asyncBuild({
    botConfig: { username: 'airi-bot' },
    plugins: [
      CognitiveEngine({ airiClient, stageRegistrations: new StageRegistrations(airiClient) }),
      { created: async () => void await connections.execute({ tool: 'connect', params: {} }) },
    ],
    reconnect: { enabled: reconnect },
  })
  const brain = init.mock.contexts[0] as Brain
  const interrupt = vi.spyOn(runtime, 'interrupt')
  cleanups.push(async () => {
    // A reply to a worker that is still dying would fail on its pipe.
    await Promise.all(workers().filter(worker => worker.killed && worker.signalCode === null).map(worker => bounded(once(worker, 'exit'))))
    for (const { succeed } of held.runs)
      succeed('released')
    for (const { fail } of model.runs)
      fail(new Error('The trial is over'))
    await runtime.stop()
  })

  return {
    brain,
    runtime,
    model,
    walks,
    held,
    connections,
    disconnect: () => bot.emit('end', 'synthetic'),
    execute,
    interrupt,
    /** What a turn leaves behind: the records of the brain, and the events for the debug dashboard, with the state they show. */
    traces() {
      const { conversationHistory, llmLogEntries } = brain.getDebugSnapshot()
      const events = broadcast.mock.calls.map(([event]) => {
        if (event.type === 'brain_state')
          return `brain ${event.payload.status}`
        if (event.type === 'conversation_update')
          return `conversation ${event.payload.isProcessing ? 'processing' : 'idle'}`
        return event.type
      }).filter(name => !['log', 'reflex'].includes(name))
      return { conversationHistory, llmLogEntries, events }
    },
    say: (message: string) => bot.emit('chat', 'Alex', message, null, null as never, null),
    /** Resolves when the brain is done with the message, or has dropped it. */
    ask: (message: string) => brain.injectDebugEvent({
      type: 'perception',
      payload: { type: 'chat_message', description: message, sourceId: 'Alex', confidence: 1, timestamp: 0, metadata: { username: 'Alex', message } },
      source: { type: 'minecraft', id: 'Alex' },
      timestamp: 0,
    }),
    /** Answers model request number `index` with `script`. */
    answer(index: number, script: string) {
      const chunk = { choices: [{ index: 0, delta: { content: script }, finish_reason: 'stop' }] }
      model.runs[index]?.succeed(new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, { headers: { 'content-type': 'text/event-stream' } }))
    },
  }
}

describe('brain stop', () => {
  it('goes on after a script stops the running and the queued action', async () => {
    const trial = await createTrial()
    trial.say('come here')
    await trial.model.started(1)
    trial.answer(0, `${walk}\n${walk}`)
    await trial.walks.started(1)

    const stop = trial.ask('stop')
    await trial.model.started(2)
    trial.answer(1, 'await stop()')
    await bounded(stop)
    expect(trial.traces().events.at(-1)).toBe('brain idle')
    expect(workers().map(worker => worker.signalCode)).toEqual([null, null])
    expect(trial.brain.getDebugSnapshot().actionQueue).toMatchObject({ counts: { total: 0 }, recent: [{ id: 2, state: 'cancelled' }, { id: 1, state: 'cancelled' }] })
    await expect(trial.execute.mock.results[0]?.value).resolves.toMatchObject({ reason: 'interrupted' })
    expect(trial.walks.runs).toHaveLength(1)

    // The feedback of the stop starts the next turn.
    await trial.model.started(3)
    trial.answer(2, walk)
    await trial.walks.started(2)
  }, 15_000)
})

/** Long enough for a brain that goes on to take the next event and ask the model: both only wait for the event loop. */
async function nextTurn() {
  for (let count = 0; count < 5; count++)
    await setImmediate()
}

/** An answer after which the brain asks again, 150 ms later. */
const overloaded = () => new Response('synthetic', { status: 503 })

type Trial = Awaited<ReturnType<typeof createTrial>>

/** What the debug dashboard gets when a turn starts, and when a teardown ends it. */
const turnStart = ['brain processing', 'conversation processing']
const turnEnd = ['conversation idle', 'brain idle']

/** Starts a turn whose second model request failed too. The brain then waits 150 ms, on fake timers, for the last one. */
async function waitForLastAttempt(trial: Trial) {
  const active = trial.ask('wait')
  await trial.model.started(1)
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  trial.model.runs[0]?.succeed(overloaded())
  await nextTurn()
  await vi.advanceTimersByTimeAsync(150)
  expect(trial.model.runs).toHaveLength(2)
  trial.model.runs[1]?.succeed(overloaded())
  await nextTurn()
  return { active }
}

describe('brain retry', () => {
  it('asks again after the backoff, and is idle after the turn', async () => {
    const trial = await createTrial()
    const { active } = await waitForLastAttempt(trial)

    await vi.advanceTimersByTimeAsync(150)
    await trial.model.started(3)
    trial.answer(2, 'await skip()')
    await bounded(active)

    expect(trial.brain.getLlmLogs().at(-1)).toMatchObject({ kind: 'repl_result' })
    expect(trial.traces().events.at(-1)).toBe('brain idle')
  }, 15_000)

  it('ends the turn after the backoff while paused, and takes the next message once resumed', async () => {
    const trial = await createTrial()
    const { active } = await waitForLastAttempt(trial)

    trial.brain.setPaused(true)
    await vi.advanceTimersByTimeAsync(150)
    await bounded(active)
    expect(trial.model.runs).toHaveLength(2)
    expect(trial.brain.getLlmLogs().at(-1)).toMatchObject({ text: 'Interrupted after retry backoff (attempt 2/3) while paused' })
    expect(trial.traces().events.at(-1)).toBe('brain idle')

    trial.brain.setPaused(false)
    const next = trial.ask('come here')
    await trial.model.started(3)
    trial.answer(2, 'await skip()')
    await bounded(next)
    expect(trial.traces().events.at(-1)).toBe('brain idle')
  }, 15_000)
})

/** `destroy` alone leaves the executor and the event bus running. The bot ends in the order of the production engine. */
describe.each<[string, (trial: Trial) => void | Promise<void>]>([
  ['the brain alone', ({ brain }) => brain.destroy()],
  ['the whole bot', ({ runtime }) => runtime.stop()],
])('teardown of %s', (_, tearDown) => {
  it('ends the sandbox worker while its bot call is still held', async () => {
    const trial = await createTrial()
    trial.say('wait')
    await trial.model.started(1)
    trial.answer(0, `await botCall('waitForChunksToLoad')`)
    await trial.held.started(1)
    const [worker] = workers()

    await tearDown(trial)

    expect(worker?.killed).toBe(true)
    expect(await bounded(once(worker!, 'exit'))).toEqual([null, 'SIGKILL'])
    expect(isGone(worker)).toBe(true)
  }, 15_000)

  it('ends a debug script whose action is still held by the executor', async () => {
    const trial = await createTrial()
    const script = trial.brain.executeDebugRepl(`await equip({ item_name: 'stick' })`)
    await trial.held.started(1)

    await tearDown(trial)

    expect(workers()[0]?.killed).toBe(true)
    await expect(bounded(script)).resolves.toMatchObject({ actions: [], error: 'The operation was aborted' })
    expect(isGone(workers()[0])).toBe(true)
  }, 15_000)

  it.each(['succeeds', 'fails'])('keeps the history of the last script when a held action %s while the worker ends', async (outcome) => {
    const trial = await createTrial()
    const history = () => trial.brain.getReplState().variables.filter(({ name }) => ['prevRun', 'lastAction', 'mem'].includes(name))
    await bounded(trial.brain.executeDebugRepl(`mem.place = 'home'; await chat({ message: 'earlier' })`))
    const earlier = history()
    const script = trial.brain.executeDebugRepl(`mem.place = 'away'; await equip({ item_name: 'stick' })`)
    await trial.held.started(1)

    await tearDown(trial)
    expect(workers()[1]?.killed).toBe(true)
    if (outcome === 'succeeds')
      trial.held.runs[0]?.succeed('late result')
    else
      trial.held.runs[0]?.fail(new Error('late failure'))
    await bounded(script)

    expect(earlier).toMatchObject([{ preview: expect.stringContaining(`tool: 'chat'`) }, { preview: `{ place: 'home' }` }, { preview: expect.stringContaining('actions: [') }])
    expect(history()).toEqual(earlier)
  }, 15_000)

  it('refuses new work', async () => {
    const trial = await createTrial()
    await tearDown(trial)

    await expect(trial.brain.executeDebugRepl('return 1')).resolves.toMatchObject({ error: 'The planner was destroyed' })
    expect(workers()).toHaveLength(0)
    await expect(trial.ask('come here')).rejects.toThrow('Brain runtime is not initialized yet')
    trial.say('come here')
    await nextTurn()

    expect(trial.model.runs).toHaveLength(0)
    expect(trial.traces()).toEqual({ conversationHistory: [], llmLogEntries: [], events: [] })
  }, 15_000)

  it('asks the model nothing more after it ends a script with another message queued', async () => {
    const trial = await createTrial()
    const active = trial.ask('wait')
    await trial.model.started(1)
    trial.answer(0, `await botCall('waitForChunksToLoad')`)
    await trial.held.started(1)
    const queued = trial.ask('come here')

    await tearDown(trial)
    const ended = trial.traces()
    expect(workers()[0]?.killed).toBe(true)
    await bounded(active)
    await nextTurn()

    expect(trial.model.runs).toHaveLength(1)
    await bounded(queued)
    expect(trial.brain.getDebugSnapshot()).toMatchObject({ isProcessing: false, queueLength: 0, turnCounter: 1 })
    expect(trial.traces()).toEqual(ended)
  }, 15_000)

  it('aborts the running model request and asks nothing more', async () => {
    const trial = await createTrial()
    const active = trial.ask('wait')
    await trial.model.started(1)
    const queued = trial.ask('come here')

    await tearDown(trial)
    const ended = trial.traces()
    expect(trial.model.runs[0]?.action.params.signal).toMatchObject({ aborted: true })
    await bounded(active)
    await nextTurn()

    expect(trial.model.runs).toHaveLength(1)
    await bounded(queued)
    expect(trial.brain.getDebugSnapshot()).toMatchObject({ isProcessing: false, queueLength: 0, turnCounter: 1 })
    expect(trial.traces()).toEqual(ended)
    expect(ended.events).toEqual([...turnStart, ...turnEnd])
  }, 15_000)

  // The model and the planner can settle just before the teardown, while the brain still waits to hear of it.
  it.each<[string, (trial: Trial) => void]>([
    ['reply of the model', trial => trial.answer(0, `await chat({ message: 'too late' })`)],
    ['refusal of the model', trial => trial.model.runs[0]?.succeed(new Response('synthetic', { status: 401 }))],
    ['result of the script', trial => trial.answer(0, `await chat({ message: 'in time' })`)],
    ['error of the script', trial => trial.answer(0, `throw new Error('synthetic')`)],
  ])('drops the %s that it overtakes', async (what, settle) => {
    const trial = await createTrial()
    let ended: ReturnType<typeof trial.traces> | undefined
    const overtake = async <T>(outcome: Promise<T>): Promise<T> => {
      await Promise.allSettled([outcome])
      await tearDown(trial)
      ended = trial.traces()
      return outcome
    }
    const { callLLM } = LLMAgent.prototype
    const { evaluate } = JavaScriptPlanner.prototype
    if (what.endsWith('model')) {
      vi.spyOn(LLMAgent.prototype, 'callLLM').mockImplementationOnce(function (this: LLMAgent, ...args) {
        return overtake(callLLM.apply(this, args))
      })
    }
    else {
      vi.spyOn(JavaScriptPlanner.prototype, 'evaluate').mockImplementationOnce(function (this: JavaScriptPlanner, ...args) {
        return overtake(evaluate.apply(this, args))
      })
    }
    const active = trial.ask('wait')
    await trial.model.started(1)
    settle(trial)

    await expect(bounded(active)).resolves.toBeUndefined()
    await nextTurn()

    expect(trial.traces()).toEqual(ended)
    expect(ended?.events.slice(0, 2)).toEqual(turnStart)
    expect(ended?.events.slice(-2)).toEqual(turnEnd)
    expect(trial.brain.getDebugSnapshot()).toMatchObject({ isProcessing: false, queueLength: 0, turnCounter: 1 })
    expect(workers()).toHaveLength(what.endsWith('model') ? 0 : 1)
  }, 15_000)

  it.each([['', false], [' while paused', true]])('does not repeat a model request that failed before the teardown%s', async (_when, paused) => {
    const trial = await createTrial()
    const { active } = await waitForLastAttempt(trial)
    if (paused)
      trial.brain.setPaused(true)

    await tearDown(trial)
    const ended = trial.traces()
    // The turn still waits for its backoff, so a repeated teardown meets it too.
    await tearDown(trial)
    await vi.advanceTimersByTimeAsync(150)
    await nextTurn()

    expect(trial.model.runs).toHaveLength(2)
    await bounded(active)
    expect(trial.traces()).toEqual(ended)
    expect(ended.events).toEqual([...turnStart, ...turnEnd])
  }, 15_000)

  it('interrupts the running action, cancels the queued one, and is safe to repeat', async () => {
    const trial = await createTrial()
    const active = trial.ask('come here')
    await trial.model.started(1)
    trial.answer(0, `${walk}\n${walk}\nawait botCall('waitForChunksToLoad')`)
    await trial.walks.started(1)
    await trial.held.started(1)

    await tearDown(trial)

    expect(trial.interrupt).toHaveBeenCalledTimes(1)
    await expect(trial.execute.mock.results[0]?.value).resolves.toMatchObject({ reason: 'interrupted' })
    expect(workers()[0]?.killed).toBe(true)
    await bounded(active)
    await nextTurn()
    expect(trial.model.runs).toHaveLength(1)
    const ended = trial.brain.getDebugSnapshot()
    const { events } = trial.traces()
    expect(ended.turnCounter).toBe(1)
    expect(ended.actionQueue).toMatchObject({ counts: { total: 0 }, recent: [{ id: 1, state: 'cancelled' }, { id: 2, state: 'cancelled' }] })
    expect(trial.walks.runs).toHaveLength(1)

    trial.brain.destroy()
    await trial.runtime.stop()

    expect(trial.interrupt).toHaveBeenCalledTimes(1)
    expect(trial.brain.getDebugSnapshot()).toEqual(ended)
    expect(trial.traces().events).toEqual(events)
  }, 15_000)

  it.each([
    ['succeeds', 'while the worker ends'],
    ['fails', 'while the worker ends'],
    ['succeeds', 'after the worker ended'],
    ['fails', 'after the worker ended'],
  ])('ignores an action that %s %s', async (outcome, when) => {
    const trial = await createTrial()
    const active = trial.ask('take the stick')
    await trial.model.started(1)
    trial.answer(0, `await equip({ item_name: 'stick' })\n${walk}\nawait botCall('waitForChunksToLoad')`)
    await trial.held.started(2)
    const release = async (moment: typeof when) => {
      if (moment !== when)
        return
      for (const { succeed, fail } of trial.held.runs) {
        if (outcome === 'succeeds')
          succeed('late result')
        else
          fail(new Error('late failure'))
      }
      await Promise.allSettled([trial.execute.mock.results[0]?.value])
    }

    await tearDown(trial)
    expect(workers()[0]?.killed).toBe(true)
    const { actionQueue } = trial.brain.getDebugSnapshot()
    await release('while the worker ends')
    await bounded(active)
    await nextTurn()
    const ended = trial.brain.getDebugSnapshot()
    await release('after the worker ended')
    await nextTurn()

    expect(trial.model.runs).toHaveLength(1)
    expect(trial.walks.runs).toHaveLength(0)
    expect(ended.turnCounter).toBe(1)
    expect(trial.brain.getDebugSnapshot()).toEqual({ ...ended, actionQueue })
  }, 15_000)
})

/** A client of the debug server. It keeps the answers to the three commands of the engine, in order. */
async function connectDebugClient() {
  const createServer = vi.spyOn(http, 'createServer')
  const service = DebugService.getInstance()
  service.start(0)
  cleanups.push(() => service.stop())
  const [server] = createServer.mock.results.map(result => result.value as http.Server)
  await bounded(once(server!, 'listening'))
  const address = server!.address()
  if (!address || typeof address === 'string')
    throw new Error('The debug server has no port')
  const client = new WebSocket(`ws://127.0.0.1:${address.port}`)
  await bounded(once(client, 'open'))

  const answers: string[] = []
  const received = new EventEmitter()
  client.on('message', (message) => {
    const { data }: DebugMessage<ServerEvent> = JSON.parse(String(message))
    if (data.type === 'debug:repl_result')
      answers.push(data.payload.returnValue ?? `error: ${data.payload.error}`)
    else if (data.type === 'debug:repl_state' || data.type === 'conversation_update')
      answers.push(data.type)
    received.emit(data.type)
  })
  return {
    answers,
    /** Sends `command`, and resolves when an event of type `answer` arrives. */
    async send(command: ClientCommand, answer?: ServerEvent['type']) {
      const answered = answer && once(received, answer)
      client.send(JSON.stringify({ id: 'synthetic', data: command, timestamp: 0 }))
      if (answered)
        await bounded(answered)
    },
  }
}

describe('debug commands', () => {
  it('get one answer after a reconnect, and none from the connection before it', async () => {
    const client = await connectDebugClient()
    const trial = await createTrial({ reconnect: true })
    const execute = vi.spyOn(trial.brain, 'executeDebugRepl')
    await client.send({ type: 'execute_repl', payload: { code: `await equip({ item_name: 'stick' })` } })
    await trial.held.started(1)

    trial.disconnect()
    await trial.connections.started(2)
    expect(workers()[0]?.killed).toBe(true)
    await expect(bounded(execute.mock.results[0]?.value)).resolves.toMatchObject({ error: 'The operation was aborted' })
    await client.send({ type: 'request_repl_state' }, 'debug:repl_state')
    await client.send({ type: 'request_conversation' }, 'conversation_update')
    await client.send({ type: 'execute_repl', payload: { code: 'return 6 * 7' } }, 'debug:repl_result')
    // The server answers a ping at once, so every earlier answer is in.
    await client.send({ type: 'ping', payload: { timestamp: 0 } }, 'pong')

    expect(client.answers).toEqual(['debug:repl_state', 'conversation_update', '42'])
  }, 15_000)
})
