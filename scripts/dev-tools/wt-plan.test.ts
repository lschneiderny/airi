import type { WorktreeState } from './wt-plan'

import { parseEnv } from 'node:util'

import { describe, expect, it } from 'vitest'

import { cherryMerged, defaultBranch, envQaLine, gcDecision, parseWtArgs, qaModelSource, qaStoreSource, rmBlocker, tempWorktreeRefusal, validName, worktreePath } from './wt-plan'

const now = Date.UTC(2026, 9, 20)
function daysAgo(days: number): number {
  return now - days * 24 * 60 * 60 * 1000
}

function state(overrides: Partial<WorktreeState>): WorktreeState {
  return {
    name: 'feature',
    path: 'C:/repo-wt/feature',
    branch: 'user/feat/feature',
    main: false,
    locked: false,
    prunable: false,
    dirtyFiles: 0,
    merged: false,
    lastCommitAt: daysAgo(1),
    liveProcesses: 0,
    ...overrides,
  }
}

describe('gcDecision', () => {
  it('never removes the main, locked, busy, or dirty worktree', () => {
    expect(gcDecision(state({ main: true, merged: true }), 14, now, 'origin/main').remove).toBe(false)
    expect(gcDecision(state({ locked: true, merged: true }), 14, now, 'origin/main').remove).toBe(false)
    expect(gcDecision(state({ liveProcesses: 2, merged: true }), 14, now, 'origin/main')).toEqual({ remove: false, reason: '2 live process(es)' })
    expect(gcDecision(state({ dirtyFiles: 3, merged: true }), 14, now, 'origin/main')).toEqual({ remove: false, reason: '3 uncommitted file(s)' })
  })

  it('removes merged, gone, and idle clean branch worktrees', () => {
    expect(gcDecision(state({ merged: true }), 14, now, 'origin/main')).toEqual({ remove: true, reason: 'merged into origin/main' })
    expect(gcDecision(state({ prunable: true, dirtyFiles: 0 }), 14, now, 'origin/main').remove).toBe(true)
    expect(gcDecision(state({ lastCommitAt: daysAgo(20) }), 14, now, 'origin/main')).toEqual({ remove: true, reason: 'no commit for 20 days; branch user/feat/feature keeps its commits' })
  })

  it('keeps an active branch and a detached HEAD with commits main lacks', () => {
    expect(gcDecision(state({ lastCommitAt: daysAgo(3) }), 14, now, 'origin/main').remove).toBe(false)
    expect(gcDecision(state({ branch: null, lastCommitAt: daysAgo(90) }), 14, now, 'origin/main')).toEqual({ remove: false, reason: 'detached with commits origin/main does not contain' })
    expect(gcDecision(state({ branch: null, merged: true }), 14, now, 'origin/main')).toEqual({ remove: true, reason: 'detached with every commit in origin/main' })
  })
})

describe('cherryMerged', () => {
  it('counts a rebase-merged branch and an ancestor of main as merged', () => {
    expect(cherryMerged('- c632f583f162da16939e009bb0afa50a407c7ae2\n- 772a88851be15b9dd07356ee54227cf2d1576f4a\n')).toBe(true)
    expect(cherryMerged('')).toBe(true)
  })

  it('keeps a branch with any commit main lacks unmerged', () => {
    expect(cherryMerged('- 5513e9dd7bd13bce1e98400d743af04f9fa0d67e\n+ 5099f3b0ad0b488509fe6a493459f3d1cd641e8e\n')).toBe(false)
  })
})

describe('rmBlocker', () => {
  it('lets --force override only uncommitted files', () => {
    expect(rmBlocker(state({ dirtyFiles: 2 }), false)).toMatch(/uncommitted/)
    expect(rmBlocker(state({ dirtyFiles: 2 }), true)).toBeNull()
    expect(rmBlocker(state({ liveProcesses: 1 }), true)).toMatch(/pnpm dev:top kill feature/)
    expect(rmBlocker(state({ branch: null }), true)).toMatch(/detached HEAD/)
    expect(rmBlocker(state({ main: true }), true)).toMatch(/main worktree/)
  })
})

describe('naming', () => {
  it('builds the default branch and rejects path-like names', () => {
    expect(defaultBranch('user', 'dev-perf')).toBe('user/feat/dev-perf')
    expect(validName('dev-perf')).toBe(true)
    expect(validName('../escape')).toBe(false)
    expect(validName('a/b')).toBe(false)
  })
})

describe('parseWtArgs', () => {
  const nameError = 'A worktree name of letters, digits, \'.\', \'_\' or \'-\' is required.'
  const newX = { kind: 'new', name: 'x', qa: false, install: true }

  it.each([
    [['ls'], { kind: 'ls' }],
    [['ls', 'extra', '--flag'], { kind: 'ls' }],
    [['new', 'x'], newX],
    [['new', 'x', '--base', 'dev', '--branch', 'b'], { ...newX, base: 'dev', branch: 'b' }],
    [['new', 'x', '--base', 'dev', '--base', 'other', '--branch', 'b', '--branch', 'c'], { ...newX, base: 'dev', branch: 'b' }],
    [['new', 'x', '--base'], newX],
    [['new', 'x', '--branch'], newX],
    [['new', 'x', '--qa'], { ...newX, qa: true }],
    [['new', 'x', '--no-install'], { ...newX, install: false }],
    [['new', 'x', 'stray', '--unknown'], newX],
    [['rm'], { kind: 'rm', name: undefined, force: false, deleteBranch: false }],
    [['rm', 'x', '--delete-branch', '--force'], { kind: 'rm', name: 'x', force: true, deleteBranch: true }],
    [['rm', 'x', '--unknown'], { kind: 'rm', name: 'x', force: false, deleteBranch: false }],
    [['gc'], { kind: 'gc', days: 14, yes: false }],
    [['gc', '--yes', '--days', '3'], { kind: 'gc', days: 3, yes: true }],
    [['gc', '--days', '0'], { kind: 'gc', days: 0, yes: false }],
    [['gc', '--days', '1e3'], { kind: 'gc', days: 1000, yes: false }],
    [['gc', '--days', '0x10'], { kind: 'gc', days: 16, yes: false }],
    [['gc', '--days', '2', '--days', '5'], { kind: 'gc', days: 2, yes: false }],
    [['gc', '--unknown'], { kind: 'gc', days: 14, yes: false }],
  ])('parses %j', (argv, expected) => {
    expect(parseWtArgs(argv)).toEqual(expected)
  })

  it.each([
    [[], ''],
    [['bogus'], ''],
    [['new'], nameError],
    [['new', '--base', 'dev', 'x'], nameError],
    [['new', '../escape'], nameError],
    [['new', 'x', '--qa', '--no-install'], '--qa needs the install; drop --no-install.'],
    [['gc', '--days'], '--days needs a non-negative number'],
    [['gc', '--days', '-1'], '--days needs a non-negative number'],
    [['gc', '--days', 'Infinity'], '--days needs a non-negative number'],
    [['gc', '--days', 'ten'], '--days needs a non-negative number'],
  ])('refuses %j with the usage', (argv, error) => {
    expect(parseWtArgs(argv)).toEqual({ error, usage: true })
  })
})

describe('worktreePath', () => {
  it('puts a worktree in the -wt sibling of the main checkout', () => {
    expect(worktreePath('/home/user/repo', 'x')).toBe('/home/user/repo-wt/x')
    expect(worktreePath('/repo', 'x')).toBe('/repo-wt/x')
  })
})

describe('tempWorktreeRefusal', () => {
  it('refuses a path inside the temporary directory and allows a sibling with the same prefix', () => {
    expect(tempWorktreeRefusal('/tmp/repo-wt/probe', '/tmp')).toContain('inodes')
    expect(tempWorktreeRefusal('/tmpfs-repo-wt/probe', '/tmp')).toBeNull()
    expect(tempWorktreeRefusal('/srv/repo-wt/probe', '/tmp')).toBeNull()
  })
})

describe('qaModelSource', () => {
  it('prefers the environment, falls back to the source .env.qa, and names both when neither sets the model', () => {
    const file = '/repo/.env.qa'
    expect(qaModelSource({ AIRI_QA_MMD_MODEL: '/env.pmx' }, 'AIRI_QA_MMD_MODEL=/file.pmx\n', file)).toEqual({ model: '/env.pmx', from: 'the environment\'s AIRI_QA_MMD_MODEL' })
    expect(qaModelSource({}, 'AIRI_QA_MMD_MODEL=/file.pmx\n', file)).toEqual({ model: '/file.pmx', from: file })
    const missing = qaModelSource({}, undefined, file)
    expect('error' in missing && missing.error).toContain(file)
  })
})

describe('envQaLine', () => {
  it('writes a line that parseEnv reads back unchanged', () => {
    for (const model of ['/opt/random models/MMD/鸣潮_千咲1.02.pmx', 'C:\\models\\new #1\\a.pmx', '/models/it\'s.pmx'])
      expect(parseEnv(envQaLine(model)).AIRI_QA_MMD_MODEL).toBe(model)
  })
})

describe('qaStoreSource', () => {
  it('prefers the environment, falls back to the source .env.qa, and treats empty as unset', () => {
    const file = 'AIRI_QA_STORE=\'/mnt/store\'\n'
    expect(qaStoreSource({ AIRI_QA_STORE: '/env/store' }, file)).toBe('/env/store')
    expect(qaStoreSource({}, file)).toBe('/mnt/store')
    expect(qaStoreSource({ AIRI_QA_STORE: '' }, 'AIRI_QA_STORE=\n')).toBeUndefined()
    expect(qaStoreSource({}, undefined)).toBeUndefined()
  })
})
