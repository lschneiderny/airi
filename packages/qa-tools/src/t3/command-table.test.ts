import type { MotionQaCommandInput, MotionQaCommandName, MotionQaResponse } from '@proj-airi/stage-shared/motion-scenario'

import { buildEmotionTrial, claimMotionQaHandlers, createMotionQaContext, createMotionQaDispatcher, motionQaCommands, MotionQaCommandSchema } from '@proj-airi/stage-shared/motion-scenario'
import { safeParse } from 'valibot'
import { describe, expect, it, onTestFinished } from 'vitest'

/** The wire tags the shipped handler and every built app use; a changed tag breaks the bridge between versions. */
const tags: Record<MotionQaCommandName, string> = {
  state: 'eventa:invoke:motion-qa:state',
  chatSend: 'eventa:invoke:motion-qa:chat-send',
  events: 'eventa:invoke:motion-qa:events',
  configure: 'eventa:invoke:motion-qa:configure',
  importModelFromInput: 'eventa:invoke:motion-qa:import-model-from-input',
  startCapture: 'eventa:invoke:motion-qa:start-capture',
  runScenario: 'eventa:invoke:motion-qa:run-scenario',
  awaitCapture: 'eventa:invoke:motion-qa:await-capture',
  voiceEvaluate: 'eventa:invoke:motion-qa:voice-evaluate',
  deleteAllData: 'eventa:invoke:motion-qa:delete-all-data',
  holdDesktopInput: 'eventa:invoke:motion-qa:hold-desktop-input',
}

const state = { modelId: 'm', modelLoaded: true, driver: 'natural', cursorAttention: false, chatAttention: true, idleActivities: true, touchReactions: true, expressionEnabled: true, heldEmotions: true, naturalActive: true, hold: null, captureActive: false, head: null, screen: { x: 0, y: 0, devicePixelRatio: 1 }, screenLean: true, placement: null, placementYawBias: 0, chat: null, host: null, foreground: null, desktopIdleSeconds: null, performanceMode: null, performance: null }
const scenario = { ...buildEmotionTrial({ emotion: 'angry', band: 'strong', variant: 'full', seed: 1 }), levels: ['t3' as const] }

/** One valid call per command: the input it sends and a result its handler may answer. */
const calls: { [N in MotionQaCommandName]: { input: MotionQaCommandInput<N>, result: unknown } } = {
  state: { input: undefined, result: state },
  chatSend: { input: { text: 'hello' }, result: { sent: true } },
  events: { input: { sinceSeq: 3 }, result: { events: [{ seq: 4, time: 123, kind: 'act', payload: { emotion: 'happy' } }], lastSeq: 4, dropped: 0 } },
  configure: { input: { driver: 'natural', chatAttention: false }, result: state },
  importModelFromInput: { input: { inputId: 'input-1', kind: 'mmd' }, result: { modelId: 'model-1' } },
  startCapture: { input: { durationSeconds: 5, label: 'idle' }, result: { captureId: 'capture-1' } },
  runScenario: { input: { scenario }, result: { dispatched: 2, rejected: [] } },
  awaitCapture: { input: { captureId: 'capture-1' }, result: { trace: { version: 2 } } },
  voiceEvaluate: { input: undefined, result: { status: 'skipped', reason: 'no leader' } },
  deleteAllData: { input: undefined, result: { ok: true } },
  holdDesktopInput: { input: { idleSeconds: 30 }, result: { held: true } },
}
const names = Object.keys(calls) as MotionQaCommandName[]

interface InvokeBody { invokeId: string, content: unknown }

/**
 * Answers every command on its own contract, as the stage's handlers do: listens on the contract's send event and
 * replies on its receive event for that invoke. Returns the inputs each command received.
 */
// NOTICE:
// The reply mirrors eventa's invoke protocol: the caller listens on `<receive id>-<invokeId>` for `{ invokeId, content }`.
// qa-tools does not depend on eventa, so this test cannot register a handler with `defineInvokeHandler`.
// Source: `defineInvokeHandler` and `defineInvoke` in node_modules/@moeru/eventa/dist (version 1.0.3).
// Remove when qa-tools depends on eventa or the motion-scenario entry offers a way to register a handler.
function answerAll(resultOf: (name: MotionQaCommandName) => unknown) {
  const release = claimMotionQaHandlers()
  if (!release)
    throw new Error('the handler claim must be free between tests')
  onTestFinished(release)
  const context = createMotionQaContext()
  const received: { name: MotionQaCommandName, input: unknown }[] = []
  for (const name of names) {
    const { eventa } = motionQaCommands[name]
    onTestFinished(context.on<InvokeBody>(eventa.sendEvent, async ({ body }) => {
      if (!body)
        return
      received.push({ name, input: body.content })
      await context.emit<InvokeBody>({ ...eventa.receiveEvent, id: `${eventa.receiveEvent.id}-${body.invokeId}` }, { invokeId: body.invokeId, content: resultOf(name) })
    }))
  }
  return received
}

function commandOf(name: MotionQaCommandName) {
  const { input } = calls[name]
  return input === undefined ? { name } : { name, input }
}

async function dispatch(command: unknown): Promise<MotionQaResponse> {
  return JSON.parse(await createMotionQaDispatcher()(JSON.stringify(command)))
}

describe('motionQaCommands', () => {
  it('names exactly the 11 commands', () => {
    expect(Object.keys(motionQaCommands)).toEqual(names)
  })

  it.each(names)('keeps %s on its wire tag', (name) => {
    expect(motionQaCommands[name].eventa.sendEvent.id).toBe(`${tags[name]}-send`)
  })

  it.each(names)('routes a valid %s command to its contract and returns the result its schema accepts', async (name) => {
    const command = commandOf(name)
    expect(safeParse(MotionQaCommandSchema, command).success).toBe(true)
    const received = answerAll(answered => calls[answered].result)
    expect(await dispatch(command)).toEqual({ ok: true, result: calls[name].result })
    expect(received).toEqual([{ name, input: calls[name].input }])
  })

  it.each(names)('refuses a %s result outside its result schema', async (name) => {
    const outside = { unexpected: true }
    const expected = safeParse(motionQaCommands[name].result, outside)
    expect(expected.success).toBe(false)
    answerAll(() => outside)
    const reply = await dispatch(commandOf(name))
    expect(reply).toMatchObject({ ok: false, error: expect.stringContaining(`The ${name} handler returned a result outside the contract`) })
    expect(reply.ok ? [] : reply.issues?.map(issue => issue.message)).toEqual(expected.issues?.map(issue => issue.message))
  })
})
