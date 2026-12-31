import { once } from 'node:events'
import { pid } from 'node:process'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { LockSource, lockState } from './lock'
import { PrivateBus } from './private-bus.test-helper'

describe('lock state mapping', () => {
  it.each([
    [true, true],
    [false, false],
    [null, null],
    [undefined, null],
    ['true', null],
    [1, null],
    [[], null],
    [{ locked: true }, null],
  ])('accepts only a boolean from %s', (value, expected) => {
    expect(lockState(value)).toBe(expected)
  })
})

describe('lock source on a private daemon', () => {
  let bus: PrivateBus
  let system: PrivateBus
  let source: LockSource
  let transitions: boolean[]
  let states: (boolean | null)[]
  let events: EventTarget
  const saver = 'org.freedesktop.ScreenSaver'
  const saverPath = '/org/freedesktop/ScreenSaver'
  const login = 'org.freedesktop.login1'
  const sessionPath = '/org/freedesktop/login1/session/test'

  beforeEach(async () => {
    bus = new PrivateBus()
    system = new PrivateBus()
    await bus.start()
    await system.start()
    transitions = []
    states = []
    events = new EventTarget()
    source = sourceOn(system)
  })

  afterEach(async () => {
    source?.stop()
    await Promise.all([bus.close(), system.close()])
  })

  function sourceOn(systemBus: PrivateBus): LockSource {
    return new LockSource({
      sessionBus: bus.client,
      systemBus: systemBus.client,
      onLock: (locked) => {
        transitions.push(locked)
        events.dispatchEvent(new Event('lock'))
      },
      onState: state => states.push(state),
    })
  }

  async function logind(on: PrivateBus, read: () => unknown, signature = 'b'): Promise<void> {
    on.method('/org/freedesktop/login1', `${login}.Manager`, 'GetSessionByPID', 'u', 'o', () => sessionPath)
    on.property(sessionPath, `${login}.Session`, 'LockedHint', signature, read)
    await on.name(login)
  }

  /** Holds the next answer about `LockedHint` on its way to the source. */
  function holdLockedHint() {
    const arrived = Promise.withResolvers<void>()
    const held = Promise.withResolvers<void>()
    const getProperty = system.client.getProperty.bind(system.client)
    vi.spyOn(system.client, 'getProperty').mockImplementationOnce(async (...args) => {
      const answer = await getProperty(...args)
      arrived.resolve()
      await held.promise
      return answer
    })
    return { arrived: arrived.promise, release: () => held.resolve() }
  }

  async function screenSaver(read: () => unknown = () => false, signature = 'b'): Promise<void> {
    await bus.name(saver)
    bus.method(saverPath, saver, 'GetActive', '', signature, read)
  }

  async function flip(locked: boolean): Promise<void> {
    const changed = once(events, 'lock', { signal: AbortSignal.timeout(2000) })
    bus.service.emitSignal(saverPath, saver, 'ActiveChanged', 'b', [locked])
    await changed
  }

  it('screensaver false -> true -> false emits exactly two transitions despite duplicate signals', async () => {
    await screenSaver()
    expect(await source.start()).toBe('screensaver')
    expect(await source.start()).toBe('screensaver')
    await flip(true)
    bus.service.emitSignal(saverPath, saver, 'ActiveChanged', 'b', [true])
    await bus.drain()
    await flip(false)
    bus.service.emitSignal(saverPath, saver, 'ActiveChanged', 'b', [false])
    await bus.drain()
    expect(transitions).toEqual([true, false])
  })

  it('resolves null without throwing when neither logind nor ScreenSaver exists', async () => {
    await expect(source.start()).resolves.toBeNull()
    expect(transitions).toEqual([])
  })

  it('prefers read-only logind LockedHint and deduplicates both sources', async () => {
    let locked = false
    await screenSaver()
    await system.name(login)
    system.method('/org/freedesktop/login1', `${login}.Manager`, 'GetSessionByPID', 'u', 'o', (requestedPid) => {
      expect(requestedPid).toBe(pid)
      return sessionPath
    })
    system.property(sessionPath, `${login}.Session`, 'LockedHint', 'b', () => locked)
    expect(await source.start()).toBe('logind')
    for (const value of [true, false]) {
      locked = value
      const changed = once(events, 'lock', { signal: AbortSignal.timeout(2000) })
      system.changed(sessionPath, `${login}.Session`, 'LockedHint', 'b', value)
      await changed
      bus.service.emitSignal(saverPath, saver, 'ActiveChanged', 'b', [value])
      system.changed(sessionPath, `${login}.Session`, 'LockedHint', 'b', value)
      await Promise.all([bus.drain(), system.drain()])
    }
    expect(transitions).toEqual([true, false])
  })

  it('keeps a locked logind reading while the unused ScreenSaver service comes and goes, and while the session bus ends', async () => {
    await logind(system, () => true)
    expect(await source.start()).toBe('logind')
    await screenSaver()
    await bus.release(saver)
    await bus.drain()
    expect(states).toEqual([true])

    await bus.close()
    expect(states).toEqual([true])
    system.changed(sessionPath, `${login}.Session`, 'LockedHint', 'b', false)
    await system.drain()
    expect(states).toEqual([true, false])
  })

  it('switches to a returning logind once it is read, and lets ScreenSaver tell the state until then', async () => {
    let locked = false
    await screenSaver()
    expect(await source.start()).toBe('screensaver')
    const answer = holdLockedHint()
    await logind(system, () => locked)
    await answer.arrived
    await flip(true)
    await flip(false)
    expect(states).toEqual([false, true, false])
    // The answer on its way is older than what ScreenSaver told since.
    locked = true
    answer.release()
    expect(await source.start()).toBe('logind')
    // A new source gives a new baseline, which is no transition.
    expect(states).toEqual([false, true, false, true])
    expect(transitions).toEqual([true, false])

    bus.service.emitSignal(saverPath, saver, 'ActiveChanged', 'b', [false])
    await bus.drain()
    expect(states).toEqual([false, true, false, true])
    system.changed(sessionPath, `${login}.Session`, 'LockedHint', 'b', false)
    await system.drain()
    expect(transitions).toEqual([true, false, false])
    await system.release(login)
    await system.drain()
    expect(states).toEqual([false, true, false, true, false, null])
    expect(await source.start()).toBe('screensaver')
  })

  it.each([
    { name: 'answers with a wrong type', signature: 's', end: async () => {} },
    { name: 'leaves before its answer arrives', signature: 'b', end: () => system.release(login) },
    { name: 'loses its bus before its answer arrives', signature: 'b', end: () => system.close() },
  ])('keeps the ScreenSaver reading and its pushes when a returning logind $name', async ({ signature, end }) => {
    await screenSaver(() => true)
    expect(await source.start()).toBe('screensaver')
    const answer = holdLockedHint()
    await logind(system, () => signature === 'b' ? false : 'false', signature)
    await answer.arrived
    await end()
    await bus.drain()
    answer.release()
    expect(await source.start()).toBe('screensaver')
    expect(states).toEqual([true])
    await flip(false)
    expect(states).toEqual([true, false])
  })

  it('ignores a returning logind after a stop', async () => {
    await screenSaver()
    await source.start()
    const answer = holdLockedHint()
    await logind(system, () => true)
    await answer.arrived
    source.stop()
    answer.release()
    system.changed(sessionPath, `${login}.Session`, 'LockedHint', 'b', true)
    await system.drain()
    expect(states).toEqual([false, null])
  })

  it('ends a logind reading with a bus that both services share, but not with the other service', async () => {
    source = sourceOn(bus)
    await logind(bus, () => true)
    await screenSaver()
    expect(await source.start()).toBe('logind')
    await bus.release(saver)
    await bus.drain()
    expect(states).toEqual([true])
    await bus.close()
    expect(states).toEqual([true, null])
  })

  it('falls back when logind returns a wrong-typed LockedHint', async () => {
    await screenSaver()
    await system.name(login)
    system.method('/org/freedesktop/login1', `${login}.Manager`, 'GetSessionByPID', 'u', 'o', () => sessionPath)
    system.property(sessionPath, `${login}.Session`, 'LockedHint', 's', () => 'true')
    expect(await source.start()).toBe('screensaver')
    await flip(true)
    expect(transitions).toEqual([true])
  })

  it('preserves consecutive logind payload transitions without rereading the final state', async () => {
    await system.name(login)
    system.method('/org/freedesktop/login1', `${login}.Manager`, 'GetSessionByPID', 'u', 'o', () => sessionPath)
    system.property(sessionPath, `${login}.Session`, 'LockedHint', 'b', () => false)
    expect(await source.start()).toBe('logind')
    system.changed(sessionPath, `${login}.Session`, 'LockedHint', 'b', true)
    system.changed(sessionPath, `${login}.Session`, 'LockedHint', 'b', true)
    system.changed(sessionPath, `${login}.Session`, 'LockedHint', 's', 'true')
    system.changed(sessionPath, `${login}.Session`, 'LockedHint', 'b', false)
    system.changed(sessionPath, `${login}.Session`, 'LockedHint', 'b', false)
    await system.drain()
    expect(transitions).toEqual([true, false])
  })

  it('rereads logind state when LockedHint is invalidated without a value', async () => {
    let locked = false
    await system.name(login)
    system.method('/org/freedesktop/login1', `${login}.Manager`, 'GetSessionByPID', 'u', 'o', () => sessionPath)
    system.property(sessionPath, `${login}.Session`, 'LockedHint', 'b', () => locked)
    expect(await source.start()).toBe('logind')
    locked = true
    const changed = once(events, 'lock', { signal: AbortSignal.timeout(2000) })
    system.service.emitSignal(sessionPath, 'org.freedesktop.DBus.Properties', 'PropertiesChanged', 'sa{sv}as', [
      `${login}.Session`,
      {},
      ['LockedHint'],
    ])
    await changed
    expect(transitions).toEqual([true])
  })

  it('rejects wrong-typed ScreenSaver state and ignores malformed pushes', async () => {
    await screenSaver(() => 'true', 's')
    expect(await source.start()).toBeNull()
    expect(transitions).toEqual([])
    source.stop()
    // The fake switches to a boolean reply on restart.
    bus.method(saverPath, saver, 'GetActive', '', 'b', () => false)
    expect(await source.start()).toBe('screensaver')
    bus.service.emitSignal(saverPath, saver, 'ActiveChanged', 's', ['true'])
    await bus.drain()
    await flip(true)
    expect(transitions).toEqual([true])
  })

  it('stops receiving transitions when disposed', async () => {
    await screenSaver()
    await source.start()
    source.stop()
    bus.service.emitSignal(saverPath, saver, 'ActiveChanged', 'b', [true])
    await bus.drain()
    expect(transitions).toEqual([])
  })

  it('discards a late snapshot after stop and restart', async () => {
    const pending = Promise.withResolvers<boolean>()
    let reads = 0
    await screenSaver(() => {
      reads++
      if (reads === 1) {
        events.dispatchEvent(new Event('snapshot'))
        return pending.promise
      }
      return false
    })
    const entered = once(events, 'snapshot', { signal: AbortSignal.timeout(2000) })
    const oldStart = source.start()
    await entered
    source.stop()
    expect(await source.start()).toBe('screensaver')
    pending.resolve(true)
    expect(await oldStart).toBeNull()
    bus.service.emitSignal(saverPath, saver, 'ActiveChanged', 'b', [false])
    await bus.drain()
    expect(transitions).toEqual([])
  })

  describe('while a push starts a second read during the first', () => {
    let locked: boolean
    beforeEach(() => {
      locked = false
    })
    const only = {
      logind: {
        member: 'Get',
        serve: () => logind(system, () => locked),
        push: (locked: boolean) => system.changed(sessionPath, `${login}.Session`, 'LockedHint', 'b', locked),
      },
      screensaver: {
        member: 'GetActive',
        serve: () => screenSaver(() => locked),
        push: (locked: boolean) => bus.service.emitSignal(saverPath, saver, 'ActiveChanged', 'b', [locked]),
      },
    }
    const lost = new Error('The answer was lost')

    /** Holds each answer of `name` about the lock state on its way to the source. */
    function hold(name: keyof typeof only) {
      const { member } = only[name]
      const client = name === 'logind' ? system.client : bus.client
      const call = client.call.bind(client)
      const answers: PromiseWithResolvers<void>[] = []
      vi.spyOn(client, 'call').mockImplementation(async (message) => {
        const answer = await call(message)
        if (message.member === member) {
          const held = Promise.withResolvers<void>()
          answers.push(held)
          events.dispatchEvent(new Event('held'))
          await held.promise
        }
        return answer
      })
      /** Sends what makes the source read again, and waits until that answer is held. */
      const pushed = async (send: () => unknown = () => only[name].push(false)) => {
        const held = once(events, 'held', { signal: AbortSignal.timeout(2000) })
        send()
        await held
      }
      return { answers, pushed }
    }

    /** Starts `name` as the only service, with two reads on their way. */
    async function startHeld(name: keyof typeof only, push?: () => void) {
      const { answers, pushed } = hold(name)
      await only[name].serve()
      await pushed(() => source.start())
      await pushed(push)
      return { answers, pushed, started: source.start() }
    }

    /** Brings logind back while ScreenSaver tells that the session is locked, with one read on its way. */
    async function returnHeld() {
      await screenSaver(() => true)
      expect(await source.start()).toBe('screensaver')
      const { answers, pushed } = hold('logind')
      await pushed(only.logind.serve)
      return { answers, pushed, started: source.start() }
    }

    /** Every answer still on its way is too late, and ScreenSaver goes on telling the state. */
    async function expectScreenSaverKept(answers: PromiseWithResolvers<void>[]): Promise<void> {
      for (const answer of answers) {
        answer.resolve()
        await drain()
      }
      only.logind.push(false)
      await drain()
      expect(await source.start()).toBe('screensaver')
      expect(states).toEqual([true])
      await flip(false)
      expect(states).toEqual([true, false])
    }

    async function drain(): Promise<void> {
      await Promise.all([bus.drain(), system.drain()])
    }

    it.each([
      { name: 'logind', order: ['first', 'second'] },
      { name: 'logind', order: ['second', 'first'] },
      { name: 'screensaver', order: ['first', 'second'] },
      { name: 'screensaver', order: ['second', 'first'] },
    ] as const)('keeps listening to $name when the first read fails and the second succeeds, settled in the order $order', async ({ name, order }) => {
      const { answers, started } = await startHeld(name)
      for (const read of order) {
        if (read === 'first')
          answers[0].reject(lost)
        else
          answers[1].resolve()
        await drain()
      }
      expect(await started).toBe(name)
      expect(states).toEqual([false])
      only[name].push(true)
      await drain()
      expect(states).toEqual([false, true])
      expect(transitions).toEqual([true])
    })

    it.each(['logind', 'screensaver'] as const)('reports no source when only the superseded read of %s succeeds', async (name) => {
      const { answers, started } = await startHeld(name)
      answers[0].resolve()
      await drain()
      answers[1].reject(lost)
      expect(await started).toBeNull()
      expect(states).toEqual([])
    })

    it.each([
      { service: 'logind', name: 'logind', begin: () => startHeld('logind') },
      { service: 'screensaver', name: 'screensaver', begin: () => startHeld('screensaver') },
      {
        service: 'a returning logind',
        name: 'logind',
        begin: async () => {
          const held = await returnHeld()
          await held.pushed()
          return held
        },
      },
    ] as const)('waits for the newest read of $service when pushes start more after the second fails and before the first ends', async ({ name, begin }) => {
      const { answers, pushed, started } = await begin()
      answers[1].reject(lost)
      await drain()
      locked = true
      await pushed(() => only[name].push(true))
      answers[0].resolve()
      await drain()
      await pushed(() => only[name].push(true))
      answers[2].resolve()
      await drain()
      answers[3].resolve()
      expect(await started).toBe(name)
      expect(states).toEqual([true])
      only[name].push(false)
      await drain()
      expect(states).toEqual([true, false])
      expect(transitions).toEqual([false])
    })

    it('ends a returning logind whose newest read outlasts the wait', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      try {
        const { answers, pushed, started } = await returnHeld()
        await pushed()
        answers[0].reject(lost)
        await drain()
        await vi.advanceTimersByTimeAsync(400)
        await pushed()
        await vi.advanceTimersByTimeAsync(600)
        expect(await started).toBe('screensaver')
        await expectScreenSaverKept(answers)
      }
      finally {
        vi.useRealTimers()
      }
    })

    it('bounds the reads of a returning logind while ScreenSaver goes on pushing', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      try {
        const { answers, pushed, started } = await returnHeld()
        for (const read of [0, 1]) {
          only.screensaver.push(true)
          await drain()
          await vi.advanceTimersByTimeAsync(500)
          // This answer is older than the push, so the source reads again.
          await pushed(() => answers[read].resolve())
        }
        await vi.advanceTimersByTimeAsync(500)
        expect(await started).toBe('screensaver')
        await expectScreenSaverKept(answers)
      }
      finally {
        vi.useRealTimers()
      }
    })

    it('reads ScreenSaver again after a malformed push', async () => {
      const { answers, started } = await startHeld('screensaver', () => bus.service.emitSignal(saverPath, saver, 'ActiveChanged', 's', ['true']))
      answers[0].resolve()
      answers[1].resolve()
      expect(await started).toBe('screensaver')
      expect(states).toEqual([false])
    })

    it.each(['logind', 'screensaver'] as const)('gives up on %s in time while pushes go on, and ignores the answer still on its way', async (name) => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      try {
        const { answers, pushed, started } = await startHeld(name)
        answers[0].reject(lost)
        await drain()
        await vi.advanceTimersByTimeAsync(500)
        await pushed()
        await vi.advanceTimersByTimeAsync(500)
        expect(await started).toBeNull()
        // An answer that still counted could start another read, which joins the list.
        for (const answer of answers) {
          answer.resolve()
          await drain()
        }
        expect(states).toEqual([])
      }
      finally {
        vi.useRealTimers()
      }
    })
  })

  it('bounds startup when owned services never reply', async () => {
    await system.name(login)
    system.method('/org/freedesktop/login1', `${login}.Manager`, 'GetSessionByPID', 'u', 'o', () => new Promise(() => {}))
    await screenSaver(() => new Promise(() => {}))
    await expect(source.start()).resolves.toBeNull()
    expect(transitions).toEqual([])
  }, 3500)
})
