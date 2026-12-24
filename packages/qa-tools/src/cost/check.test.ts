import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { CostUsageError, parseCostCommand, prepareBaseCheckout, waitForCostLock } from './check'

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

describe('prepareBaseCheckout', () => {
  const sha = '0123456789abcdef0123456789abcdef01234567'
  const lockedEntry = (base: string) => `worktree ${base}\nHEAD ${sha}\ndetached\nlocked perf cost check base\n`

  /** Fakes for git and pnpm that log each call as `<cwd>: <command>`, answering as a repository whose base checkout is in `state`. */
  function fakeRepository(state: { head: string, status: string, worktrees: string }) {
    const main = join(root, 'repo')
    const base = join(root, 'repo-wt', 'perf-cost-base')
    const marker = join(base, '.temp', 'perf-cost-prepared')
    const calls: string[] = []
    const git = (cwd: string, args: readonly string[]) => {
      calls.push(`${cwd}: git ${args.join(' ')}`)
      if (args[0] === 'checkout')
        calls.push(`marker before checkout: '${readFileSync(marker, 'utf8')}'`)
      const command = args.join(' ')
      if (command === 'rev-parse --path-format=absolute --git-common-dir')
        return join(main, '.git')
      if (command === 'worktree list --porcelain')
        return `worktree ${main}\nHEAD ${'f'.repeat(40)}\nbranch refs/heads/main\n\n${state.worktrees}`
      if (command === 'rev-parse HEAD')
        return state.head
      if (command === 'status --porcelain --untracked-files=no')
        return state.status
      return ''
    }
    const pnpm = (cwd: string, args: readonly string[]) => {
      calls.push(`${cwd}: pnpm ${args.join(' ')}`)
    }
    const note = (text: string) => {
      calls.push(`note: ${text}`)
    }
    return { main, base, marker, calls, git, pnpm, note }
  }

  /** A base checkout perf:cost made earlier: its `.git` file, and the marker when `prepared` names a commit. */
  function existingBase(base: string, prepared?: string) {
    mkdirSync(join(base, '.temp'), { recursive: true })
    writeFileSync(join(base, '.git'), 'gitdir: elsewhere\n')
    if (prepared)
      writeFileSync(join(base, '.temp', 'perf-cost-prepared'), `${prepared}\n`)
  }

  it('creates, locks, checks out, installs and builds a missing base, then marks it prepared', () => {
    // A fresh `git worktree add --detach <base> <sha>` is at `sha` and clean.
    const repo = fakeRepository({ head: sha, status: '', worktrees: '' })
    const checkout = join(root, 'tip')

    expect(prepareBaseCheckout({ checkout, sha, git: repo.git, pnpm: repo.pnpm, note: repo.note })).toBe(repo.base)

    expect(repo.calls).toEqual([
      `${checkout}: git rev-parse --path-format=absolute --git-common-dir`,
      `${repo.main}: git worktree add --detach ${repo.base} ${sha}`,
      `${repo.main}: git worktree lock --reason perf cost check base ${repo.base}`,
      `${repo.base}: git rev-parse HEAD`,
      `${repo.base}: git status --porcelain --untracked-files=no`,
      'note: preparing the base checkout at 012345678',
      `${repo.base}: git checkout --quiet --force --detach ${sha}`,
      `marker before checkout: ''`,
      `${repo.base}: pnpm install --frozen-lockfile`,
      `${repo.base}: pnpm run build:packages`,
    ])
    expect(readFileSync(repo.marker, 'utf8')).toBe(`${sha}\n`)
  })

  it('reuses a base already prepared at the commit without checking it out', () => {
    const repo = fakeRepository({ head: sha, status: '', worktrees: lockedEntry(join(root, 'repo-wt', 'perf-cost-base')) })
    existingBase(repo.base, sha)
    const checkout = join(root, 'tip')

    expect(prepareBaseCheckout({ checkout, sha, git: repo.git, pnpm: repo.pnpm, note: repo.note })).toBe(repo.base)

    expect(repo.calls).toEqual([
      `${checkout}: git rev-parse --path-format=absolute --git-common-dir`,
      `${repo.main}: git worktree list --porcelain`,
      `${repo.base}: git rev-parse HEAD`,
    ])
  })

  it('refuses a checkout at the base path that perf:cost did not lock', () => {
    const base = join(root, 'repo-wt', 'perf-cost-base')
    const repo = fakeRepository({ head: sha, status: '', worktrees: `worktree ${base}\nHEAD ${sha}\ndetached\nlocked\n` })
    existingBase(repo.base, sha)
    const checkout = join(root, 'tip')

    expect(() => prepareBaseCheckout({ checkout, sha, git: repo.git, pnpm: repo.pnpm, note: repo.note }))
      .toThrow(`${base} is not the locked base checkout perf:cost creates; move it away so perf:cost can create its own`)

    expect(repo.calls).toEqual([
      `${checkout}: git rev-parse --path-format=absolute --git-common-dir`,
      `${repo.main}: git worktree list --porcelain`,
    ])
  })

  it('refuses a base with uncommitted edits before it touches the marker or checks out', () => {
    const repo = fakeRepository({ head: 'f'.repeat(40), status: ' M package.json', worktrees: lockedEntry(join(root, 'repo-wt', 'perf-cost-base')) })
    existingBase(repo.base)
    const checkout = join(root, 'tip')

    expect(() => prepareBaseCheckout({ checkout, sha, git: repo.git, pnpm: repo.pnpm, note: repo.note }))
      .toThrow(`the base checkout ${repo.base} has uncommitted changes to tracked files; it is managed by perf:cost, so remove or clean it`)

    expect(repo.calls).toEqual([
      `${checkout}: git rev-parse --path-format=absolute --git-common-dir`,
      `${repo.main}: git worktree list --porcelain`,
      `${repo.base}: git rev-parse HEAD`,
      `${repo.base}: git status --porcelain --untracked-files=no`,
    ])
    expect(existsSync(repo.marker)).toBe(false)
  })
})
