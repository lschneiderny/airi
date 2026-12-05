import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { releaseCostLock, tryCostLock } from './lock'

let root: string
let lock: string

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'qa-cost-lock-'))
  lock = join(root, 'cost', 'base.lock')
})

afterEach(() => rmSync(root, { recursive: true, force: true }))

describe('tryCostLock', () => {
  it('refuses a second take while a live pid holds it', () => {
    expect(tryCostLock(lock, 10, () => true)).toEqual({ taken: true })
    expect(tryCostLock(lock, 11, () => true)).toEqual({ taken: false, holder: 'alive' })
  })

  it('reports a dead holder and leaves its lock in place', () => {
    tryCostLock(lock, 10, () => true)
    expect(tryCostLock(lock, 11, () => false)).toEqual({ taken: false, holder: 'dead', pid: 10 })
    expect(existsSync(lock)).toBe(true)
  })

  it('counts an empty lock file as held', () => {
    tryCostLock(lock, 10, () => true)
    writeFileSync(lock, '')
    expect(tryCostLock(lock, 11, () => false)).toEqual({ taken: false, holder: 'alive' })
  })
})

describe('releaseCostLock', () => {
  it('leaves a lock another pid holds', () => {
    tryCostLock(lock, 10, () => true)
    releaseCostLock(lock, 11)
    expect(existsSync(lock)).toBe(true)
    releaseCostLock(lock, 10)
    expect(existsSync(lock)).toBe(false)
  })
})
