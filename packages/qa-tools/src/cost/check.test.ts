import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { CostUsageError, measureAlternated, parseCostCommand, prepareBaseCheckout, waitForCostLock } from './check'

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

  /**
   * Fakes for git and pnpm that log each call as `<cwd>: <command>`, answering as a repository whose base checkout is
   * in `state`. `worktrees` lists the worktrees other than the main checkout, given the base checkout's path.
   */
  function fakeRepository(state: { head: string, status: string, worktrees: (base: string) => string }) {
    const main = join(root, 'repo')
    const base = join(root, 'repo-wt', 'perf-cost-base')
    const checkout = join(root, 'tip')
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
        return `worktree ${main}\nHEAD ${'f'.repeat(40)}\nbranch refs/heads/main\n\n${state.worktrees(base)}`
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
    return { main, base, checkout, marker, calls, git, pnpm, note }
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
    const repo = fakeRepository({ head: sha, status: '', worktrees: () => '' })

    expect(prepareBaseCheckout({ checkout: repo.checkout, sha, git: repo.git, pnpm: repo.pnpm, note: repo.note })).toBe(repo.base)

    expect(repo.calls).toEqual([
      `${repo.checkout}: git rev-parse --path-format=absolute --git-common-dir`,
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
    const repo = fakeRepository({ head: sha, status: '', worktrees: lockedEntry })
    existingBase(repo.base, sha)

    expect(prepareBaseCheckout({ checkout: repo.checkout, sha, git: repo.git, pnpm: repo.pnpm, note: repo.note })).toBe(repo.base)

    expect(repo.calls).toEqual([
      `${repo.checkout}: git rev-parse --path-format=absolute --git-common-dir`,
      `${repo.main}: git worktree list --porcelain`,
      `${repo.base}: git rev-parse HEAD`,
    ])
  })

  it('refuses a checkout at the base path that perf:cost did not lock', () => {
    const repo = fakeRepository({ head: sha, status: '', worktrees: base => `worktree ${base}\nHEAD ${sha}\ndetached\nlocked\n` })
    existingBase(repo.base, sha)

    expect(() => prepareBaseCheckout({ checkout: repo.checkout, sha, git: repo.git, pnpm: repo.pnpm, note: repo.note }))
      .toThrow(`${repo.base} is not the locked base checkout perf:cost creates; move it away so perf:cost can create its own`)

    expect(repo.calls).toEqual([
      `${repo.checkout}: git rev-parse --path-format=absolute --git-common-dir`,
      `${repo.main}: git worktree list --porcelain`,
    ])
  })

  it('refuses a base with uncommitted edits before it touches the marker or checks out', () => {
    const repo = fakeRepository({ head: sha, status: ' M package.json', worktrees: lockedEntry })
    existingBase(repo.base)

    expect(() => prepareBaseCheckout({ checkout: repo.checkout, sha, git: repo.git, pnpm: repo.pnpm, note: repo.note }))
      .toThrow(`the base checkout ${repo.base} has uncommitted changes to tracked files; it is managed by perf:cost, so remove or clean it`)

    expect(repo.calls).toEqual([
      `${repo.checkout}: git rev-parse --path-format=absolute --git-common-dir`,
      `${repo.main}: git worktree list --porcelain`,
      `${repo.base}: git rev-parse HEAD`,
      `${repo.base}: git status --porcelain --untracked-files=no`,
    ])
    expect(existsSync(repo.marker)).toBe(false)
  })
})

describe('measureAlternated', () => {
  const sides = { base: { checkout: '/home/user/base', sha: 'b'.repeat(40) }, tip: { checkout: '/home/user/tip', sha: 't'.repeat(40) } }
  const dir = '/home/user/tip/.temp/cost-check/attempt'

  /**
   * Fakes that log each call as `<cwd>: git <args>`, `note: <text>` or `measure <cwd> <scenario> <out>`. git answers
   * from `heads` and `status`, which a test may change between runs; `measure` returns its `out`.
   */
  function fakeRuns(state: { heads: Record<string, string>, status: Record<string, string> }, afterMeasure: (count: number) => void = () => {}) {
    const calls: string[] = []
    let measures = 0
    const git = (cwd: string, args: readonly string[]) => {
      calls.push(`${cwd}: git ${args.join(' ')}`)
      const command = args.join(' ')
      if (command === 'rev-parse HEAD')
        return state.heads[cwd]
      if (command === 'status --porcelain --untracked-files=no')
        return state.status[cwd] ?? ''
      throw new Error(`unexpected git ${command}`)
    }
    const measure = async (checkout: string, scenario: string, out: string) => {
      calls.push(`measure ${checkout} ${scenario} ${out}`)
      afterMeasure(++measures)
      return out
    }
    const note = (text: string) => {
      calls.push(`note: ${text}`)
    }
    return { calls, git, measure, note }
  }

  const atTheirCommits = (): { heads: Record<string, string>, status: Record<string, string> } =>
    ({ heads: { [sides.base.checkout]: sides.base.sha, [sides.tip.checkout]: sides.tip.sha }, status: {} })

  it('measures the scenario base, tip, tip, base, checking the side before each run', async () => {
    const fake = fakeRuns(atTheirCommits())

    const runs = await measureAlternated({ scenario: 'idle', sides, dir, git: fake.git, measure: fake.measure, note: fake.note })

    const runCalls = (n: number, side: 'base' | 'tip') => [
      `${sides[side].checkout}: git rev-parse HEAD`,
      `${sides[side].checkout}: git status --porcelain --untracked-files=no`,
      `note: idle: ${side} run ${n} of 4`,
      `measure ${sides[side].checkout} idle ${dir}/idle-${n}-${side}`,
    ]
    expect(fake.calls).toEqual([
      ...runCalls(1, 'base'),
      ...runCalls(2, 'tip'),
      ...runCalls(3, 'tip'),
      ...runCalls(4, 'base'),
    ])
    expect(runs).toEqual({ base: [`${dir}/idle-1-base`, `${dir}/idle-4-base`], tip: [`${dir}/idle-2-tip`, `${dir}/idle-3-tip`] })
  })

  it('stops before the run of a side whose checkout left its commit', async () => {
    const state = atTheirCommits()
    const fake = fakeRuns(state, (count) => {
      if (count === 1)
        state.heads[sides.tip.checkout] = 'c'.repeat(40)
    })

    await expect(measureAlternated({ scenario: 'idle', sides, dir, git: fake.git, measure: fake.measure, note: fake.note }))
      .rejects
      .toThrow(`the tip checkout ${sides.tip.checkout} left ${sides.tip.sha} or changed tracked files during the check`)

    expect(fake.calls.slice(4)).toEqual([`${sides.tip.checkout}: git rev-parse HEAD`])
  })

  it('stops before the run of a side whose tracked files changed', async () => {
    const state = atTheirCommits()
    const fake = fakeRuns(state, (count) => {
      if (count === 3)
        state.status[sides.base.checkout] = ' M package.json'
    })

    await expect(measureAlternated({ scenario: 'idle', sides, dir, git: fake.git, measure: fake.measure, note: fake.note }))
      .rejects
      .toThrow(`the base checkout ${sides.base.checkout} left ${sides.base.sha} or changed tracked files during the check`)

    expect(fake.calls.slice(12)).toEqual([
      `${sides.base.checkout}: git rev-parse HEAD`,
      `${sides.base.checkout}: git status --porcelain --untracked-files=no`,
    ])
  })
})
