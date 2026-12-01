import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { listLiveProcesses } from '../env/processes'
import { AppSession } from './session'

// The session starts its own `qa:display` session only on Linux outside one.
vi.mock('node:process', async (importOriginal) => {
  const actual = (await importOriginal<{ default: NodeJS.Process }>()).default
  const env = { ...actual.env, AIRI_QA_DISPLAY: undefined }
  return { default: new Proxy(actual, { get: (target, key) => key === 'platform' ? 'linux' : key === 'env' ? env : Reflect.get(target, key) }) }
})
vi.mock('node:child_process', async importOriginal => ({
  ...await importOriginal<typeof import('node:child_process')>(),
  execFileSync: vi.fn((_command: string, args: readonly string[]) => args.includes('run') ? '{"AIRI_QA_DISPLAY_SESSION":"mcp"}\n' : ''),
}))
vi.mock('../env/processes', async importOriginal => ({
  ...await importOriginal<typeof import('../env/processes')>(),
  listLiveProcesses: vi.fn(async () => []),
}))

let repoRoot: string

beforeEach(() => {
  repoRoot = mkdtempSync(join(tmpdir(), 'qa-mcp-session-'))
})

afterEach(() => {
  vi.clearAllMocks()
  rmSync(repoRoot, { recursive: true, force: true })
})

/** The `qa:display` subcommands the session ran, in order. */
function displayCalls(): string[] {
  return vi.mocked(execFileSync).mock.calls.map(([, args]) => (args ?? []).find(arg => arg === 'run' || arg === 'down') ?? 'other')
}

describe('appSession start on Linux', () => {
  it('takes its display session down when the replay script cannot be read', async () => {
    const session = new AppSession(repoRoot)

    await expect(session.start({ script: join(repoRoot, 'missing.json') })).rejects.toThrow('ENOENT')
    expect(displayCalls()).toEqual(['run', 'down'])
    expect(session.running).toBe(false)
  })

  it('takes its display session down when the worktree already runs an Electron session', async () => {
    vi.mocked(listLiveProcesses).mockResolvedValueOnce([{ pid: 900, parentPid: 1, created: 1, commandLine: `${repoRoot}/node_modules/electron/dist/electron .` }])
    const session = new AppSession(repoRoot)

    await expect(session.start({})).rejects.toThrow('already has an Electron session')
    expect(displayCalls()).toEqual(['run', 'down'])
  })
})
