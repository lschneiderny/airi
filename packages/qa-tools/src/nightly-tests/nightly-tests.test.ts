import process from 'node:process'

import { execFileSync, spawnSync } from 'node:child_process'
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

const SCRIPT = 'packages/qa-tools/src/nightly-tests/nightly-tests.ts'

// `run` ends with `git reset --hard` and `git clean -fd`. The unit starts the file with plain `node`, so this test does
// too, in a real repository that holds only the script.
describe.skipIf(process.platform === 'win32')('nightly tests run', () => {
  let root: string
  let repo: string

  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=test', '-c', 'user.email=user@example.com', '-c', 'core.hooksPath=/dev/null', ...args], { cwd: repo, encoding: 'utf8' })

  function stub(name: string, body: string): void {
    const path = join(root, 'bin', name)
    writeFileSync(path, `#!/bin/sh\n${body}\n`)
    chmodSync(path, 0o755)
  }

  const run = () => spawnSync(process.execPath, [join(repo, SCRIPT), 'run'], {
    env: { HOME: root, AIRI_NIGHTLY_TESTS_DIR: join(root, 'state'), PATH: [join(root, 'bin'), dirname(process.execPath), '/usr/bin', '/bin'].join(delimiter) },
  }).status

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'airi-nightly-tests-'))
    repo = join(root, 'repo')
    mkdirSync(join(root, 'bin'))
    mkdirSync(join(repo, dirname(SCRIPT)), { recursive: true })
    copyFileSync(join(import.meta.dirname, 'nightly-tests.ts'), join(repo, SCRIPT))
    git('init', '--quiet', '--initial-branch=work')
    git('add', '.')
    git('commit', '--quiet', '-m', 'test')
    stub('systemctl', 'echo Result=success')
    stub('pnpm', `touch ${join(root, 'suite-ran')}`)
  })

  afterEach(() => {
    rmSync(root, { recursive: true, force: true })
  })

  it('refuses a checkout where someone may have unsaved work', () => {
    expect(run()).toBe(1)
    expect(existsSync(join(root, 'suite-ran'))).toBe(false)

    git('checkout', '--quiet', '--detach')
    writeFileSync(join(repo, 'edit'), 'unsaved')
    expect(run()).toBe(1)
    expect(existsSync(join(repo, 'edit'))).toBe(true)

    // The same checkout runs once it is clean, so the refusals above came from the branch and the edit.
    rmSync(join(repo, 'edit'))
    expect(run()).toBe(0)
    expect(existsSync(join(root, 'suite-ran'))).toBe(true)
  })
})
