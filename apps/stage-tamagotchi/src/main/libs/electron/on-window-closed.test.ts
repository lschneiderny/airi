import { EventEmitter } from 'node:events'

import { describe, expect, it, vi } from 'vitest'

import { emitAppBeforeQuit } from '../bootkit/lifecycle'
import { onWindowClosed, onWindowClosedOrAppQuit } from './on-window-closed'

describe('onWindowClosed', () => {
  it('runs the callbacks of a window in registration order through one closed listener', () => {
    const window = new EventEmitter()
    const other = new EventEmitter()
    const calls: string[] = []
    onWindowClosed(window, () => calls.push('first'))
    onWindowClosed(window, () => calls.push('second'))
    onWindowClosed(other, () => calls.push('other'))
    onWindowClosed(window, () => calls.push('third'))

    expect(window.listenerCount('closed')).toBe(1)
    window.emit('closed')

    expect(calls).toEqual(['first', 'second', 'third'])
    expect(window.listenerCount('closed')).toBe(0)
  })

  it('does not run a cancelled callback, and cancels one registration at a time', () => {
    const window = new EventEmitter()
    const cancelled = vi.fn()
    const twice = vi.fn()
    onWindowClosed(window, cancelled)()
    const cancelOne = onWindowClosed(window, twice)
    onWindowClosed(window, twice)
    cancelOne()
    cancelOne()

    window.emit('closed')

    expect(cancelled).not.toHaveBeenCalled()
    expect(twice).toHaveBeenCalledTimes(1)
  })

  it('runs every callback when one throws, then throws that error', () => {
    const window = new EventEmitter()
    const failure = new Error('cleanup failed')
    const after = vi.fn()
    onWindowClosed(window, () => {
      throw failure
    })
    onWindowClosed(window, after)

    expect(() => window.emit('closed')).toThrow(failure)
    expect(after).toHaveBeenCalledTimes(1)
  })

  it('throws several failures as one AggregateError', () => {
    const window = new EventEmitter()
    const failures = [new Error('first'), new Error('second')]
    for (const failure of failures) {
      onWindowClosed(window, () => {
        throw failure
      })
    }

    let thrown: unknown
    try {
      window.emit('closed')
    }
    catch (error) {
      thrown = error
    }

    expect(thrown).toBeInstanceOf(AggregateError)
    expect((thrown as AggregateError).errors).toEqual(failures)
  })
})

describe('onWindowClosedOrAppQuit', () => {
  it('runs dispose at quit and again at close, and drops the quit hook at close', async () => {
    const quitFirst = new EventEmitter()
    const disposeQuitFirst = vi.fn()
    onWindowClosedOrAppQuit(quitFirst, disposeQuitFirst)
    await emitAppBeforeQuit()
    expect(disposeQuitFirst).toHaveBeenCalledTimes(1)
    quitFirst.emit('closed')
    expect(disposeQuitFirst).toHaveBeenCalledTimes(2)

    const closeFirst = new EventEmitter()
    const disposeCloseFirst = vi.fn()
    onWindowClosedOrAppQuit(closeFirst, disposeCloseFirst)
    closeFirst.emit('closed')
    expect(disposeCloseFirst).toHaveBeenCalledTimes(1)

    // A second quit reaches neither closed window: both hooks left the quit list at close.
    await emitAppBeforeQuit()
    expect(disposeQuitFirst).toHaveBeenCalledTimes(2)
    expect(disposeCloseFirst).toHaveBeenCalledTimes(1)
  })
})
