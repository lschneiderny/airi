import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { tryGit } from './try-git'

const made: string[] = []

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'lab-try-git-'))
  made.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of made.splice(0))
    rmSync(dir, { recursive: true, force: true })
})

describe('tryGit', () => {
  it('returns trimmed stdout inside a repository', () => {
    const repo = tempDir()
    execFileSync('git', ['init', '--quiet'], { cwd: repo })
    expect(tryGit(repo, ['rev-parse', '--is-inside-work-tree'])).toBe('true')
  })

  it('returns null outside a repository', () => {
    expect(tryGit(tempDir(), ['rev-parse', 'HEAD'])).toBeNull()
  })
})
