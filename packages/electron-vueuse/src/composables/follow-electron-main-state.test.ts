import { createContext, defineEventa, defineInvoke, defineInvokeEventa, defineInvokeHandler } from '@moeru/eventa'
import { describe, expect, it, onTestFinished } from 'vitest'

import { followElectronMainState } from './follow-electron-main-state'

const changed = defineEventa<number>('test:main-state:changed')
const get = defineInvokeEventa<number>('test:main-state:get')

/** A main process whose answer to `get` waits until the test settles it. */
function setup() {
  const context = createContext()
  const answer = Promise.withResolvers<number>()
  onTestFinished(defineInvokeHandler(context, get, () => answer.promise))
  const applied: number[] = []
  const state = followElectronMainState(context, changed, value => applied.push(value))
  return { context, answer, applied, state, getState: defineInvoke(context, get) }
}

describe('followElectronMainState', () => {
  it('keeps an event that arrives before the answer', async () => {
    const { context, answer, applied, state, getState } = setup()
    const read = state.read(getState)

    context.emit(changed, 2)
    answer.resolve(1)
    await read

    expect(applied).toEqual([2])
  })

  it('keeps an event that arrives after the subscription and before the read starts', async () => {
    const { context, answer, applied, state, getState } = setup()

    context.emit(changed, 2)
    answer.resolve(1)
    await state.read(getState)

    expect(applied).toEqual([2])
  })

  it('applies an answer that arrives before any event, then each later event', async () => {
    const { context, answer, applied, state, getState } = setup()

    answer.resolve(1)
    await state.read(getState)
    context.emit(changed, 3)

    expect(applied).toEqual([1, 3])
  })

  it('applies nothing after stop, neither the pending answer nor a later event', async () => {
    const { context, answer, applied, state, getState } = setup()
    const read = state.read(getState)

    state.stop()
    answer.resolve(1)
    await read
    context.emit(changed, 3)

    expect(applied).toEqual([])
  })

  it('rejects as the read rejects and applies nothing', async () => {
    const { answer, applied, state, getState } = setup()
    const read = state.read(getState)

    answer.reject(new Error('main is gone'))

    await expect(read).rejects.toThrow('main is gone')
    expect(applied).toEqual([])
  })
})
