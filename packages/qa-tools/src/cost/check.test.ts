import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { CostUsageError, parseCostCommand, waitForCostLock } from './check'

let root: string

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'qa-cost-check-'))
})

afterEach(() => rmSync(root, { recursive: true, force: true }))

/** A clock that only moves when the code under test sleeps. */
function fakeClock(onSleep: (count: number) => void = () => {}) {
  let now = 0
  const sleeps: number[] = []
  return {
    now: () => now,
    sleep: async (ms: number) => {
      sleeps.push(ms)
      now += ms
      onSleep(sleeps.length)
    },
    sleeps,
  }
}

describe('parseCostCommand', () => {
  it.each([
    { argv: ['--help'], command: { kind: 'help' } },
    { argv: [], command: { kind: 'usage' } },
    { argv: ['profile'], command: { kind: 'profile' } },
    { argv: ['check'], command: { kind: 'check', base: 'origin/main' } },
    { argv: ['check', '--base', 'x'], command: { kind: 'check', base: 'x' } },
  ])('reads $argv', ({ argv, command }) => {
    expect(parseCostCommand(argv)).toEqual(command)
  })

  it.each([
    { argv: ['profile', '--base', 'x'], message: 'unexpected arguments: --base x' },
    { argv: ['bogus'], message: 'unknown command bogus' },
    { argv: ['check', '--frob'], message: /^Unknown option '--frob'/ },
  ])('refuses $argv', ({ argv, message }) => {
    expect(() => parseCostCommand(argv)).toThrow(CostUsageError)
    expect(() => parseCostCommand(argv)).toThrow(message)
  })
})

describe('waitForCostLock', () => {
  it('takes a free lock without waiting', async () => {
    const path = join(root, 'base.lock')
    const clock = fakeClock()
    const notes: string[] = []

    await waitForCostLock({ path, pid: 42, pidAlive: () => true, now: clock.now, sleep: clock.sleep, note: text => notes.push(text) })

    expect(readFileSync(path, 'utf8')).toBe('42\n')
    expect(clock.sleeps).toEqual([])
    expect(notes).toEqual([])
  })

  it('waits for a live holder in 5 s steps and says so once', async () => {
    const path = join(root, 'base.lock')
    writeFileSync(path, '10\n')
    const clock = fakeClock(count => count === 2 && rmSync(path))
    const notes: string[] = []

    await waitForCostLock({ path, pid: 42, pidAlive: () => true, now: clock.now, sleep: clock.sleep, note: text => notes.push(text) })

    expect(readFileSync(path, 'utf8')).toBe('42\n')
    expect(clock.sleeps).toEqual([5000, 5000])
    expect(notes).toEqual([`waiting for another cost check to finish (${path})`])
  })

  it('refuses at once when a dead pid holds the lock', async () => {
    const path = join(root, 'base.lock')
    writeFileSync(path, '10\n')
    const clock = fakeClock()

    await expect(waitForCostLock({ path, pid: 42, pidAlive: () => false, now: clock.now, sleep: clock.sleep, note: () => {} }))
      .rejects
      .toThrow(`the cost check lock is held by pid 10, which is no longer running; remove ${path} if no check is running`)
    expect(clock.sleeps).toEqual([])
    expect(readFileSync(path, 'utf8')).toBe('10\n')
  })

  it('gives up once a live holder has kept the lock past 15 minutes', async () => {
    const path = join(root, 'base.lock')
    writeFileSync(path, '10\n')
    const clock = fakeClock()

    await expect(waitForCostLock({ path, pid: 42, pidAlive: () => true, now: clock.now, sleep: clock.sleep, note: () => {} }))
      .rejects
      .toThrow(`another cost check held ${path} for 15 minutes; try again later`)
    // The deadline passes on the first check after 900 s, which follows the 181st 5 s sleep.
    expect(clock.now()).toBe(905_000)
  })
})
