import type { ProcessInfo } from './processes'

import process from 'node:process'

import { spawnSync } from 'node:child_process'

import { describe, expect, it } from 'vitest'

import { ancestry, attribute, classifyTool, cpuPercentFromRaw, descendants, isOrphan, normalizePath, processAlive, rollup, withoutCommands } from './processes'

const proc = (pid: number, ppid: number, name: string, command: string, memoryMb = 100, cpuPercent = 0): ProcessInfo => ({ pid, ppid, name, command, memoryMb, cpuPercent, startedAt: null })

const main = 'C:\\Users\\user\\projects\\repo'
const t13 = 'C:\\Users\\user\\projects\\repo-wt\\qa-tooling-t13'

describe('normalizePath', () => {
  it('makes Windows, POSIX, and file-URL spellings comparable', () => {
    expect(normalizePath('C:\\Users\\user\\X\\')).toBe('c:/users/user/x')
    expect(normalizePath('file:///C:/Users/user/X')).toBe('c:/users/user/x')
  })
})

describe('classifyTool', () => {
  it('names the tool behind a node process', () => {
    expect(classifyTool({ name: 'node.exe', command: `node ${t13}\\node_modules\\vitest\\vitest.mjs run` })).toBe('vitest')
    expect(classifyTool({ name: 'node.exe', command: 'node "x\\vue-tsc\\bin\\vue-tsc.js" --noEmit' })).toBe('vue-tsc')
    expect(classifyTool({ name: 'node.exe', command: 'node C:/pnpm/bin/pnpm.mjs install --frozen-lockfile' })).toBe('pnpm install')
    expect(classifyTool({ name: 'node.exe', command: 'node C:/pnpm/bin/pnpm.mjs -F @proj-airi/qa-tools run motion gate' })).toBe('qa-tools')
    expect(classifyTool({ name: 'node', command: 'node --import tsx packages/lab-tools/bin/motion3d.ts gate run' })).toBe('lab-tools')
  })

  it('does not mistake an install-named test file for pnpm install', () => {
    expect(classifyTool({ name: 'node.exe', command: 'node C:/pnpm/bin/pnpm.mjs exec vitest run install.test.ts' })).toBe('vitest')
  })
})

describe('attribute', () => {
  const processes = [
    proc(1, 0, 'omo.exe', 'C:\\Users\\user\\.local\\bin\\omo.exe'),
    proc(10, 1, 'powershell.exe', 'powershell -Command "Set-Location repo-wt/qa-tooling-t13"'),
    proc(11, 10, 'node.exe', `node --import file:///${main.replaceAll('\\', '/')}/node_modules/tsx/dist/loader.mjs ${t13}\\packages\\qa-tools\\bin\\motion.ts`, 300, 50),
    proc(12, 11, 'node.exe', `node ${t13}\\node_modules\\vitest\\vitest.mjs run`, 250, 400),
    proc(13, 12, 'conhost.exe', '\\??\\C:\\WINDOWS\\system32\\conhost.exe'),
    proc(20, 999, 'node.exe', `node ${main}\\node_modules\\vitest\\vitest.mjs run`, 200, 0),
  ]
  const result = attribute(processes, [main, t13], 'win32')
  const byPid = new Map(result.map(info => [info.pid, info]))

  it('prefers the longest worktree path and stops at path boundaries', () => {
    expect(byPid.get(11)?.worktree).toBe(normalizePath(t13))
    expect(byPid.get(20)?.worktree).toBe(normalizePath(main))
  })

  it('inherits the worktree of the nearest attributed ancestor', () => {
    expect(byPid.get(13)?.worktree).toBe(normalizePath(t13))
    expect(byPid.get(10)?.worktree).toBeNull()
  })

  it('flags a dev runtime whose parent is gone as orphaned', () => {
    expect(isOrphan(byPid.get(20)!)).toBe(true)
    expect(isOrphan(byPid.get(12)!)).toBe(false)
  })

  it('rolls memory and CPU up per worktree and tool', () => {
    const t13Group = rollup(result).find(group => group.worktree === normalizePath(t13))
    expect(t13Group?.memoryMb).toBe(650)
    expect(t13Group?.cpuPercent).toBe(450)
    expect(t13Group?.tools.map(tool => tool.tool)).toEqual(['qa-tools', 'vitest', 'conhost'])
    expect(rollup(result).find(group => group.worktree === normalizePath(main))?.orphans).toBe(1)
  })
})

describe('orphans on macOS and Linux', () => {
  const repo = '/Users/user/projects/airi'
  const processes = [
    proc(1, 0, 'launchd', '/sbin/launchd'),
    proc(30, 1, 'node', `node ${repo}/node_modules/vite/bin/vite.js`),
    proc(31, 30, 'esbuild', `${repo}/node_modules/@esbuild/darwin-arm64/bin/esbuild --service`),
  ]

  it('treats a parent of PID 1 as gone, because the OS reparents orphans there', () => {
    const byPid = new Map(attribute(processes, [repo], 'darwin').map(info => [info.pid, info]))
    expect(isOrphan(byPid.get(30)!)).toBe(true)
    expect(isOrphan(byPid.get(31)!)).toBe(false)
  })

  it('keeps PID 1 a live parent on Windows', () => {
    expect(attribute(processes, [repo], 'win32').some(isOrphan)).toBe(false)
  })
})

describe('descendants', () => {
  it('lists the process and its descendants, parents first, and survives a parent cycle', () => {
    const tree = [proc(1, 0, 'a', ''), proc(2, 1, 'b', ''), proc(3, 2, 'c', ''), proc(4, 1, 'd', ''), proc(5, 9, 'e', '')]
    expect(descendants(tree, 1)).toEqual([1, 2, 4, 3])
    expect(descendants(tree, 3)).toEqual([3])
    expect(descendants([proc(1, 2, 'a', ''), proc(2, 1, 'b', '')], 1)).toEqual([1, 2])
  })
})

describe('ancestry', () => {
  it('returns the process and its live ancestors, and survives a parent cycle', () => {
    expect(ancestry([proc(1, 0, 'a', ''), proc(2, 1, 'b', ''), proc(3, 2, 'c', '')], 3)).toEqual(new Set([3, 2, 1]))
    expect(ancestry([proc(1, 2, 'a', ''), proc(2, 1, 'b', '')], 1)).toEqual(new Set([1, 2]))
  })
})

describe('cpuPercentFromRaw', () => {
  const sec = 10_000_000
  it('turns raw 100 ns deltas into percent of one core', () => {
    const first = [{ i: 0, c: 0, t: 100 }, { i: 10, c: 5 * sec, t: 1000 * sec }, { i: 11, c: 0, t: 1000 * sec }, { i: 12, c: 0, t: 1000 * sec }]
    const second = [{ i: 0, c: 99 * sec, t: 1001 * sec }, { i: 10, c: 9 * sec, t: 1001 * sec }, { i: 11, c: 0.5 * sec, t: 1002 * sec }, { i: 13, c: sec, t: 1001 * sec }]
    const result = cpuPercentFromRaw(first, second)
    expect(result.get(10)).toBeCloseTo(400)
    expect(result.get(11)).toBeCloseTo(25)
  })

  it('drops PID 0, processes seen once, and counters that went backwards', () => {
    const result = cpuPercentFromRaw(
      [{ i: 0, c: 0, t: 0 }, { i: 20, c: 100, t: 0 }, { i: 21, c: 5, t: 10 }],
      [{ i: 0, c: 50, t: 10 }, { i: 20, c: 50, t: 10 }, { i: 21, c: 5, t: 10 }, { i: 22, c: 5, t: 10 }],
    )
    expect([...result.keys()]).toEqual([])
  })
})

describe('withoutCommands', () => {
  // A caller asks about t13 from a shell whose command line names it; `cut` is that shell's pipeline sibling.
  const processes = [
    proc(1, 0, 'init', ''),
    proc(10, 1, 'bash', `bash -c "pnpm wt rm ${t13} | cut -c1-80"`),
    proc(11, 10, 'node', 'node scripts/dev-tools/wt.ts rm'),
    proc(12, 10, 'cut', 'cut -c1-80'),
    proc(20, 1, 'node', `node ${t13}\\node_modules\\vitest\\vitest.mjs run`),
  ]
  const worktreeByPid = (list: ProcessInfo[]) => new Map(attribute(list, [main, t13], 'win32').map(info => [info.pid, info.worktree]))

  it('stops the named processes matching a worktree or passing one down, and keeps real work counted', () => {
    expect(worktreeByPid(processes).get(12)).toBe(normalizePath(t13))
    const blanked = worktreeByPid(withoutCommands(processes, ancestry(processes, 11)))
    expect([blanked.get(10), blanked.get(11), blanked.get(12)]).toEqual([null, null, null])
    expect(blanked.get(20)).toBe(normalizePath(t13))
  })

  it('leaves the snapshot it was given unchanged', () => {
    withoutCommands(processes, new Set([10]))
    expect(processes[1].command).toContain('pnpm wt rm')
  })
})

describe('processAlive', () => {
  it('is true for this process and false for a child that has exited', () => {
    const child = spawnSync(process.execPath, ['-e', ''])

    expect(processAlive(process.pid)).toBe(true)
    expect(processAlive(child.pid!)).toBe(false)
  })
})
