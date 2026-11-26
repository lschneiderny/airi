import { lstatSync, mkdirSync, mkdtempSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { assertQaStoreReachable, linkQaStore, probeWritable, qaStoreTarget } from './store'

describe('qa store', () => {
  let root: string
  let repo: string
  let store: string

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'qa-store-'))
    repo = join(root, 'checkout')
    store = join(root, 'store')
    mkdirSync(repo)
    mkdirSync(store)
  })

  afterEach(() => {
    rmSync(root, { recursive: true, force: true })
  })

  it('files a checkout under a platform label and its directory name', () => {
    expect(qaStoreTarget('/store', 'darwin', '/work/airi-wt/fix')).toBe('/store/mac/fix')
    expect(qaStoreTarget('/store', 'linux', '/work/airi')).toBe('/store/linux/airi')
  })

  it('links a missing .temp/qa, keeps a correct link, and repairs a stale one', () => {
    const target = join(store, 'linux', 'checkout')
    expect(linkQaStore(repo, store, 'linux')).toBe(`.temp/qa links to ${target}`)
    expect(readlinkSync(join(repo, '.temp/qa'))).toBe(target)
    expect(lstatSync(target).isDirectory()).toBe(true)
    expect(linkQaStore(repo, store, 'linux')).toBe(`.temp/qa already links to ${target}`)

    rmSync(join(repo, '.temp/qa'))
    symlinkSync(join(root, 'old'), join(repo, '.temp/qa'))
    expect(linkQaStore(repo, store, 'linux')).toContain('relinked from')
    expect(readlinkSync(join(repo, '.temp/qa'))).toBe(target)
  })

  it('replaces an empty local folder but refuses one that holds runs', () => {
    mkdirSync(join(repo, '.temp/qa'), { recursive: true })
    linkQaStore(repo, store, 'linux')
    expect(lstatSync(join(repo, '.temp/qa')).isSymbolicLink()).toBe(true)

    rmSync(join(repo, '.temp/qa'))
    mkdirSync(join(repo, '.temp/qa/20261126-run'), { recursive: true })
    expect(() => linkQaStore(repo, store, 'linux')).toThrow('holds 1 entries')
    expect(lstatSync(join(repo, '.temp/qa')).isDirectory()).toBe(true)
  })

  it('refuses an unset or unwritable store before touching .temp/qa', () => {
    expect(() => linkQaStore(repo, undefined, 'linux')).toThrow('AIRI_QA_STORE is unset')
    expect(() => linkQaStore(repo, store, 'linux', () => 'did not answer within 5 s')).toThrow('did not answer within 5 s')
    expect(() => lstatSync(join(repo, '.temp/qa'))).toThrow()
  })

  it('probes a run directory only under a linked .temp/qa', () => {
    const dead = () => 'did not answer within 5 s'
    expect(() => assertQaStoreReachable(repo, join(repo, '.temp/qa/run'), dead)).not.toThrow()
    linkQaStore(repo, store, 'linux')
    expect(() => assertQaStoreReachable(repo, join(root, 'elsewhere'), dead)).not.toThrow()
    expect(() => assertQaStoreReachable(repo, join(repo, '.temp/qa/run'), dead)).toThrow('pnpm qa:setup store')
    expect(() => assertQaStoreReachable(repo, join(repo, '.temp/qa/run'))).not.toThrow()
  })

  it('reports a writable directory as null and names the error otherwise', () => {
    writeFileSync(join(root, 'file'), '')
    expect(probeWritable(store)).toBeNull()
    expect(probeWritable(join(root, 'missing'))).toBe('ENOENT')
    expect(probeWritable(join(root, 'file'))).toBe('ENOTDIR')
  })
})
