import process from 'node:process'

import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { isQaDisplaySessionName } from '../../../../scripts/dev-tools/qa-display-guard'
import { listLiveProcesses } from '../env/processes'
import { AppSession, mcpDisplayName } from './session'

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

/** The `qa:display` subcommands the session ran, in order, each with the display it named. */
function displayCalls(): string[] {
  return vi.mocked(execFileSync).mock.calls.map(([, args = []]) => `${args.find(arg => arg === 'run' || arg === 'down') ?? 'other'} ${args[args.indexOf('--name') + 1]}`)
}

describe('appSession start on Linux', () => {
  it('takes no display session when the replay script cannot be read', async () => {
    const session = new AppSession(repoRoot)

    await expect(session.start({ script: join(repoRoot, 'missing.json') })).rejects.toThrow('ENOENT')
    expect(displayCalls()).toEqual([])
    expect(session.running).toBe(false)
  })

  it('takes its display session down when the worktree already runs an Electron session', async () => {
    vi.mocked(listLiveProcesses).mockResolvedValueOnce([{ pid: 900, parentPid: 1, created: 1, commandLine: `${repoRoot}/node_modules/electron/dist/electron .` }])
    const session = new AppSession(repoRoot)

    await expect(session.start({})).rejects.toThrow('already has an Electron session')
    expect(displayCalls()).toEqual([`run mcp-${process.pid}`, `down mcp-${process.pid}`])
  })

  it('stops the displays of dead servers, and only those, before it starts its own', async () => {
    const runtimeDir = join(repoRoot, 'runtime')
    // 4194304 is the Linux pid_max ceiling, so no process holds it; the parent of this test process is alive.
    for (const name of ['mcp-4194304', `mcp-${process.ppid}`, `mcp-${process.pid}`, 'qa', 'mcp-other'])
      mkdirSync(join(runtimeDir, 'airi-qa-display', name), { recursive: true })
    process.env.XDG_RUNTIME_DIR = runtimeDir
    vi.mocked(listLiveProcesses).mockResolvedValueOnce([{ pid: 900, parentPid: 1, created: 1, commandLine: `${repoRoot}/node_modules/electron/dist/electron .` }])
    const session = new AppSession(repoRoot)

    try {
      await expect(session.start({})).rejects.toThrow('already has an Electron session')
    }
    finally {
      delete process.env.XDG_RUNTIME_DIR
    }
    expect(displayCalls()).toEqual(['down mcp-4194304', `run mcp-${process.pid}`, `down mcp-${process.pid}`])
  })

  it('takes its display session down when the display starts but its environment probe fails', async () => {
    vi.mocked(execFileSync).mockImplementationOnce(() => {
      throw new Error('probe failed')
    })
    const session = new AppSession(repoRoot)

    await expect(session.start({})).rejects.toThrow('probe failed')
    expect(displayCalls()).toEqual([`run mcp-${process.pid}`, `down mcp-${process.pid}`])
  })
})

describe('mcpDisplayName', () => {
  it('names a display per server process that qa:display accepts, up to the largest Linux pid', () => {
    expect(mcpDisplayName(1234)).not.toBe(mcpDisplayName(5678))
    // 4194304 is the Linux pid_max ceiling.
    for (const pid of [1, 1234, 4_194_304])
      expect(isQaDisplaySessionName(mcpDisplayName(pid))).toBe(true)
  })
})
