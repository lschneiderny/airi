import type { KillReceipt, LiveProcess } from '../env/processes'
import type { RunOwnership } from './teardown'

import { describe, expect, it } from 'vitest'

import { findRunProcesses, findWorktreeAppProcesses, teardownRun } from './teardown'

const repoRoot = 'C:/wt/qa-tooling-t11'
const profileDir = 'C:/wt/qa-tooling-t11/.temp/qa/run-1/profile'

const root: LiveProcess = { pid: 100, parentPid: 1, created: 1000, commandLine: 'node pnpm.mjs --dir C:\\wt\\qa-tooling-t11 -F @proj-airi/stage-tamagotchi dev' }
const vite: LiveProcess = { pid: 101, parentPid: 100, created: 1001, commandLine: 'node C:\\wt\\qa-tooling-t11\\node_modules\\electron-vite\\bin\\electron-vite.js dev' }
const electron: LiveProcess = { pid: 102, parentPid: 101, created: 1002, commandLine: 'C:\\wt\\qa-tooling-t11\\node_modules\\electron\\dist\\electron.exe .' }
const renderer: LiveProcess = { pid: 103, parentPid: 102, created: 1003, commandLine: 'electron.exe --type=renderer --user-data-dir=C:\\wt\\qa-tooling-t11\\.temp\\qa\\run-1\\profile' }
const esbuild: LiveProcess = { pid: 104, parentPid: 101, created: 1004, commandLine: 'C:\\wt\\qa-tooling-t11\\node_modules\\@esbuild\\esbuild.exe --service' }
const self: LiveProcess = { ...vite, pid: 7, parentPid: 6, created: 10 }
const foreignElectron: LiveProcess = { pid: 200, parentPid: 1, created: 900, commandLine: 'C:\\wt\\situational-presence\\node_modules\\electron\\dist\\electron.exe .' }
const foreignGodot: LiveProcess = { pid: 201, parentPid: 200, created: 901, commandLine: 'godot.exe --path C:\\wt\\situational-presence\\engines\\stage-tamagotchi-godot' }
const siblingWorktree: LiveProcess = { pid: 202, parentPid: 1, created: 902, commandLine: 'C:\\wt\\qa-tooling\\node_modules\\electron\\dist\\electron.exe .' }

const ownership: RunOwnership = { repoRoot, profileDir, root, tracked: [esbuild], selfPids: [7, 6] }

describe('findRunProcesses', () => {
  it('matches the tracked tree, the profile and this worktree\'s electron, never other worktrees or this CLI', () => {
    const found = findRunProcesses([root, vite, electron, renderer, esbuild, self, foreignElectron, foreignGodot, siblingWorktree], ownership)
    expect(found.map(entry => entry.pid)).toEqual([100, 101, 102, 103, 104])
  })

  it('does not treat a reused PID of a tracked process as the run\'s', () => {
    const reused: LiveProcess = { ...esbuild, created: 5000, commandLine: 'notepad.exe' }
    expect(findRunProcesses([reused], ownership)).toEqual([])
  })
})

describe('findWorktreeAppProcesses', () => {
  it('reports only this worktree\'s app processes', () => {
    expect(findWorktreeAppProcesses([root, vite, electron, esbuild, foreignElectron, foreignGodot, siblingWorktree, self], repoRoot, [7]).map(entry => entry.pid)).toEqual([100, 101, 102])
  })

  const wt = '/home/user/airi-wt/electron-fix'
  const app = `${wt}/apps/stage-tamagotchi`
  const electronDist = `${wt}/node_modules/.pnpm/electron@43.0.0/node_modules/electron/dist`

  it.each([
    ['the Linux Electron binary', `${electronDist}/electron .`],
    ['a Linux Electron helper', `${electronDist}/electron --type=zygote`],
    ['the macOS Electron binary', `${electronDist}/Electron.app/Contents/MacOS/Electron .`],
    ['a macOS Electron helper', `${electronDist}/Electron.app/Contents/Frameworks/Electron Helper (Renderer).app/Contents/MacOS/Electron Helper (Renderer) --type=renderer`],
    ['an orphaned Linux helper with its profile in the worktree', `/proc/self/exe --type=utility --user-data-dir=${wt}/.temp/qa-profiles/run-1`],
    ['an orphaned Linux helper with its app in the worktree', `/proc/self/exe --type=renderer --user-data-dir=/home/user/.config/app --app-path=${app}`],
    ['electron-vite dev', `node ${app}/node_modules/.bin/../electron-vite/bin/electron-vite.js dev -- --ozone-platform=x11`],
    ['electron-vite dev behind a Node option with a separate value', `node --require node:path ${wt}/node_modules/electron-vite/bin/electron-vite.js dev`],
    ['electron-vite preview', `node ${app}/node_modules/electron-vite/bin/electron-vite.js preview`],
    ['the pnpm launcher', `node /opt/pnpm/dist/pnpm.mjs --dir ${wt} -F @proj-airi/stage-tamagotchi dev:xwayland --lang=en`],
  ])('matches %s', (_, commandLine) => {
    expect(findWorktreeAppProcesses([{ pid: 500, parentPid: 1, commandLine }], wt, [])).toHaveLength(1)
  })

  // The words `electron` and `stage-tamagotchi` in a path or an argument once made each of these an app session.
  it.each([
    ['a typecheck', `node ${wt}/node_modules/vue-tsc/bin/vue-tsc.js --noEmit -p ${app}/tsconfig.json`],
    ['a test run', `node ${app}/node_modules/vitest/vitest.mjs run`],
    ['a pnpm typecheck', `node /opt/pnpm/dist/pnpm.mjs --dir ${wt} -F @proj-airi/stage-tamagotchi typecheck`],
    ['a log tail', `tail -f ${wt}/.temp/dev/proj-airi-stage-tamagotchi-dev.log`],
    ['a tail of the electron-vite script', `tail -f ${wt}/node_modules/electron-vite/bin/electron-vite.js dev`],
    ['a process search for the pnpm launcher', `pgrep -f pnpm --dir ${wt} -F @proj-airi/stage-tamagotchi dev`],
    ['the esbuild service', `${wt}/node_modules/@esbuild/linux-x64/bin/esbuild --service`],
    ['an app build', `node ${app}/node_modules/electron-vite/bin/electron-vite.js build`],
    ['a command that reads the Electron folder', `ls ${electronDist}/electron`],
    ['the Electron of a worktree whose name only starts the same', `${wt}-2/node_modules/electron/dist/electron .`],
    ['a Linux helper of another worktree', `/proc/self/exe --type=utility --user-data-dir=${wt}-2/.temp/qa-profiles/run-1`],
    ['a helper with its profile outside every worktree', '/proc/self/exe --type=utility --user-data-dir=/home/user/.config/app'],
    ['a search that takes a --type argument', `rg --type=ts electron ${app}`],
    ['the pnpm launcher of another worktree', `node /opt/pnpm/dist/pnpm.mjs --dir ${wt}-2 -F @proj-airi/stage-tamagotchi dev`],
  ])('ignores %s', (_, commandLine) => {
    const entry: LiveProcess = { pid: 500, parentPid: 1, commandLine }
    expect(findWorktreeAppProcesses([entry], wt, [])).toEqual([])
    expect(findRunProcesses([entry], { repoRoot: wt, profileDir: `${wt}/.temp/qa-profiles/run-1`, tracked: [], selfPids: [] })).toEqual([])
  })
})

function fakeSystem(initial: LiveProcess[], options: { survivors?: number[] } = {}) {
  let listing = [...initial]
  let clock = 0
  const kills: number[] = []
  const removed: string[] = []
  return {
    kills,
    removed,
    deps: {
      list: async () => [...listing],
      kill: async (pid: number): Promise<Omit<KillReceipt, 'commandLine'>> => {
        kills.push(pid)
        const doomed = new Set<number>([pid])
        for (let grew = true; grew;) {
          grew = false
          for (const entry of listing) {
            if (!doomed.has(entry.pid) && doomed.has(entry.parentPid)) {
              doomed.add(entry.pid)
              grew = true
            }
          }
        }
        listing = listing.filter(entry => !doomed.has(entry.pid) || options.survivors?.includes(entry.pid))
        return { pid, invocation: `taskkill /PID ${pid} /T /F`, exitCode: 0, output: 'SUCCESS' }
      },
      removeDir: (path: string) => {
        removed.push(path)
      },
      sleep: async (ms: number) => {
        clock += ms
      },
      now: () => clock,
    },
  }
}

describe('teardownRun', () => {
  it('kills the root tree after Browser.close, leaves foreign processes alone, and removes the profile', async () => {
    const system = fakeSystem([root, vite, electron, renderer, esbuild, foreignElectron, foreignGodot, self])
    const closes: string[] = []
    const report = await teardownRun(ownership, { ...system.deps, closeBrowser: async () => {
      closes.push('Browser.close')
    }, waitRootExit: async () => false }, { extraPaths: ['C:/wt/qa-tooling-t11/.temp/qa/run-1/rig.zip'] })

    expect(closes).toEqual(['Browser.close'])
    expect(system.kills).toEqual([100])
    expect(report.leftovers).toEqual([])
    expect(report.ok).toBe(true)
    expect(system.removed).toEqual([profileDir, 'C:/wt/qa-tooling-t11/.temp/qa/run-1/rig.zip'])
    expect((await system.deps.list()).map(entry => entry.pid)).toEqual([200, 201, 7])
  })

  it('kills an orphan that lost its parent link individually', async () => {
    const orphan: LiveProcess = { ...renderer, parentPid: 999 }
    const system = fakeSystem([root, vite, orphan])
    const report = await teardownRun(ownership, system.deps)

    expect(system.kills).toEqual([100, 103])
    expect(report.ok).toBe(true)
  })

  it('reports leftovers and keeps the profile when a process survives', async () => {
    const system = fakeSystem([root, electron], { survivors: [102] })
    const report = await teardownRun({ ...ownership, tracked: [] }, system.deps)

    expect(report.ok).toBe(false)
    expect(report.leftovers.map(entry => entry.pid)).toEqual([102])
    expect(system.removed).toEqual([])
  })

  it('tears down without a root when the launch never happened', async () => {
    const system = fakeSystem([foreignElectron])
    const report = await teardownRun({ ...ownership, root: undefined, tracked: [] }, system.deps)

    expect(system.kills).toEqual([])
    expect(report.ok).toBe(true)
    expect(report.browserClose).toEqual({ attempted: false, ok: false, detail: 'no CDP connection' })
  })
})
