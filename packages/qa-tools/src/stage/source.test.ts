import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { readCollectionSource, stageModelDigest, withMountedModel } from './source'

let dir: string

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'qa-stage-source-'))
})

afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

/** A model folder with a PMX and a texture, written in the given order. */
function modelFolder(name: string, files: Record<string, string>): string {
  const folder = join(dir, name)
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(join(folder, path, '..'), { recursive: true })
    writeFileSync(join(folder, path), content)
  }
  return folder
}

describe('stageModelDigest', () => {
  it('hashes a single model file as its content', () => {
    writeFileSync(join(dir, 'avatar.vrm'), 'abc')

    // The published SHA-256 test vector for "abc".
    expect(stageModelDigest(join(dir, 'avatar.vrm'))).toBe('sha256:ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
  })

  it('hashes a folder as its sorted relative paths and file digests, whether named by the folder or its .pmx', () => {
    const folder = modelFolder('a', { 'tex/skin.png': 'skin', 'avatar.pmx': 'abc' })
    const copy = modelFolder('b', { 'avatar.pmx': 'abc', 'tex/skin.png': 'skin' })
    // printf 'avatar.pmx\0<sha256 of abc>\ntex/skin.png\0<sha256 of skin>\n' | shasum -a 256
    const digest = 'sha256:9279e22cf7617b413030d5252ad6e032b832ca57c923151c2230a7f73b8ef7b6'

    expect(stageModelDigest(folder)).toBe(digest)
    expect(stageModelDigest(join(folder, 'avatar.pmx'))).toBe(digest)
    expect(stageModelDigest(copy)).toBe(digest)
  })

  it('differs for another texture or another file name', () => {
    const digest = stageModelDigest(modelFolder('a', { 'avatar.pmx': 'abc', 'skin.png': 'skin' }))

    expect(stageModelDigest(modelFolder('b', { 'avatar.pmx': 'abc', 'skin.png': 'other' }))).not.toBe(digest)
    expect(stageModelDigest(modelFolder('c', { 'avatar.pmx': 'abc', 'face.png': 'skin' }))).not.toBe(digest)
  })
})

describe('readCollectionSource', () => {
  it('names the commit, and is dirty for a changed tracked file but not for an untracked one', () => {
    const git = (...args: string[]) => execFileSync('git', ['-C', dir, '-c', 'user.name=Example', '-c', 'user.email=user@example.com', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], { encoding: 'utf8' }).trim()
    git('init', '--quiet')
    writeFileSync(join(dir, 'tracked.ts'), 'one\n')
    git('add', 'tracked.ts')
    git('commit', '--quiet', '-m', 'one')
    writeFileSync(join(dir, 'pairs.json'), '{}\n')

    expect(readCollectionSource(dir, null)).toMatchObject({ gitSha: git('rev-parse', 'HEAD'), dirty: false, platform: process.platform, arch: process.arch, model: null })

    writeFileSync(join(dir, 'tracked.ts'), 'two\n')
    expect(readCollectionSource(dir, null).dirty).toBe(true)
  })
})

describe('withMountedModel', () => {
  const source = { gitSha: 'a', dirty: false, platform: 'linux', arch: 'x64', cores: 16 }

  it('keeps the digest of an imported model and names any other model by its loaded key', () => {
    expect(withMountedModel({ ...source, model: 'sha256:1' }, 'display-model-1').model).toBe('sha256:1')
    expect(withMountedModel({ ...source, model: null }, 'display-model-1').model).toBe('key:display-model-1')
  })
})
