import type { LinuxDesktopFacts } from '@proj-airi/stage-shared/host-capabilities'
import type { MockInstance } from 'vitest'

import type { FileLog } from '../../app/file-logger'
import type { LinuxDesktopBridge, LinuxDesktopBridgeState } from './index'

import process from 'node:process'

import { execFile } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { unlinkSync, writeFileSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { format, promisify } from 'node:util'

import { setGlobalHookPostLog, useLogg } from '@guiiai/logg'
import { createContext, defineInvoke } from '@moeru/eventa'
import { electron } from '@proj-airi/electron-eventa'
// Loaded before the first resetModules, so the mocked module outlives it.
import { app } from 'electron'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { FakeKwin, FakeSockets } from './backends/compositor.test-helper'
import { encodeFrame } from './backends/sway/ipc'
import { recordFileWrites } from './file-writes.test-helper'
import { PrivateBus } from './session/private-bus.test-helper'

vi.mock('electron', async () => (await import('../../libs/electron/testing/electron-host')).createElectronHost())
vi.mock('std-env', async importOriginal => ({
  ...await importOriginal<typeof import('std-env')>(),
  isLinux: true,
  isMacOS: false,
  isWindows: false,
}))
// The fact store accepts bridge reports only on Linux.
vi.mock('node:process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:process')>()
  return { ...actual, platform: 'linux', default: Object.create(actual, { platform: { value: 'linux' } }) }
})

/** Every synthetic title holds this text, so one search finds any of them. */
const TITLE = 'violet heron ledger'

/** Above the 64-bit kernel's pid_max, so `/proc/<pid>/exe` can never resolve on the test host. */
const FOREIGN_PID = 4194305

/** Every fact the bridge reports. The ready and failed log lines name only the backend, its API and a fixed reason. */
const factNames = Object.keys({
  backend: true,
  bridge: true,
  bridgeFailure: true,
  foregroundVerified: true,
  cursorVerified: true,
  geometryVerified: true,
  keepAboveVerified: true,
  lockSource: true,
  portalShortcuts: true,
  clickThroughToggle: true,
  systemAudioVerified: true,
} satisfies Record<keyof LinuxDesktopFacts, true>).filter(name => name !== 'backend' && name !== 'bridge')

const consoleMethods = ['debug', 'log', 'info', 'warn', 'error'] as const

/** One compositor as the privacy cases drive it. */
interface Compositor {
  env: Record<string, string>
  /** Makes a window active and resolves once the compositor has sent it. */
  focus: (window: { pid: number, title: string }) => Promise<unknown>
  /** Sends a reading that no parser accepts, with `title` in it. */
  sendMalformed: (title: string) => Promise<unknown>
  exit: () => unknown
}

describe('linux desktop privacy', () => {
  /** Holds every folder the app could write to: the profile, the runtime folder, home and the XDG data folders. */
  let root: string
  let bus: PrivateBus
  let sockets: FakeSockets
  let bridge: LinuxDesktopBridge
  let store: typeof import('../electron/host-capabilities')
  let recorder: ReturnType<typeof recordFileWrites>
  let fileLog: FileLog
  let appendLog: MockInstance<FileLog['handle']['appendLog']>
  const consoleLines: string[] = []

  beforeEach(async () => {
    // Fact stores are module state, so each test loads its own.
    vi.resetModules()
    root = await mkdtemp(join(tmpdir(), 'airi-privacy-'))
    bus = new PrivateBus()
    await bus.start()
    sockets = new FakeSockets()
    vi.mocked(app.getPath).mockImplementation(name => join(root, name))
    for (const [name, folder] of Object.entries({ HOME: 'home', XDG_DATA_HOME: 'data', XDG_DATA_DIRS: 'data', XDG_CONFIG_HOME: 'config', XDG_RUNTIME_DIR: 'run' })) {
      await mkdir(join(root, folder), { recursive: true })
      vi.stubEnv(name, join(root, folder))
    }
    vi.stubEnv('WAYLAND_DISPLAY', 'wayland-0')
    vi.stubEnv('XDG_SESSION_TYPE', 'wayland')

    recorder = recordFileWrites(root)
    consoleLines.length = 0
    for (const method of consoleMethods)
      vi.spyOn(console, method).mockImplementation((...args) => consoleLines.push(format(...args)))
    // The setup of `src/main/index.ts`.
    const logging = await import('../../app/file-logger')
    logging.setupGlobalLog()
    fileLog = new logging.FileLog()
    await fileLog.start()
    appendLog = vi.spyOn(fileLog.handle, 'appendLog')
    store = await import('../electron/host-capabilities')
  })

  afterEach(async () => {
    await bridge?.stop()
    await (await import('../../libs/bootkit/lifecycle')).emitAppBeforeQuit()
    await fileLog.close()
    setGlobalHookPostLog(undefined)
    await sockets.close()
    await bus.close()
    recorder.restore()
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
    await rm(root, { recursive: true, force: true })
  })

  /** Starts the real bridge, fact store and foreground window service on `compositor`. */
  async function connect(compositor: Compositor) {
    const { createLinuxDesktopBridge } = await import('./index')
    const { createForegroundWindowService } = await import('../electron/foreground-window')
    bridge = createLinuxDesktopBridge({
      env: { XDG_RUNTIME_DIR: join(root, 'run'), ...compositor.env },
      tempDir: join(root, 'run'),
      sessionBus: bus.client,
      systemBus: bus.client,
    })
    const context = createContext()
    const window = new EventEmitter()
    createForegroundWindowService({ context: context as never, window: window as never, bridge })
    const read = defineInvoke(context, electron.foregroundWindow.sample)
    return {
      read: (includeTitle: boolean, blockedApps: readonly string[] = []) => read({ blockedApps, includeTitle }),
      /** Focuses an AIRI window that the compositor also reports, which is what verifies foreground readings. */
      async verify() {
        await focused(compositor, { pid: process.pid, title: 'AIRI' })
        window.emit('focus')
      },
    }
  }

  async function focused(compositor: Compositor, active: { pid: number, title: string }) {
    const reached = reading(caption => caption === active.title)
    await compositor.focus(active)
    await reached
  }

  function reading(matches: (caption: string | undefined) => boolean) {
    return settled(done => bridge.onActive(active => matches(active?.caption) && done()))
  }

  function state(expected: LinuxDesktopBridgeState) {
    return settled(done => bridge.onState(next => next === expected && done()))
  }

  function settled(subscribe: (done: () => void) => () => void) {
    const { promise, resolve, reject } = Promise.withResolvers<void>()
    const off = subscribe(resolve)
    const timeout = setTimeout(() => reject(new Error('The bridge did not reach the expected state')), 3000)
    return promise.finally(() => {
      clearTimeout(timeout)
      off()
    })
  }

  async function sessionLog() {
    await appended()
    return readFile(fileLog.handle.logFilePath ?? '', 'utf8')
  }

  async function appended() {
    await Promise.all(appendLog.mock.results.map(result => result.value))
  }

  /**
   * Every title or fact that a log, the console, a file or an earlier write to a file holds, and every file that no part
   * of the bridge owns.
   */
  async function leaks(): Promise<string[]> {
    await appended()
    const found = new Set<string>()
    const inspect = (source: string, text: string) => {
      if (text.includes(TITLE))
        found.add(`${source}: title`)
      for (const name of factNames.filter(name => text.includes(name)))
        found.add(`${source}: ${name}`)
    }
    const inspectFile = (path: string, text: string | undefined) => {
      if (path === fileLog.handle.logFilePath)
        return inspect('log', text ?? '')
      const name = relative(root, path)
      if (!name.startsWith(join('run', 'airi-kwin', 'airi-desktop-bridge-')))
        found.add(`${name}: unexpected file`)
      else if (text === undefined)
        found.add(`${name}: unread write`)
      inspect(name, text ?? '')
    }
    inspect('console', consoleLines.join('\n'))
    for (const entry of await readdir(root, { recursive: true, withFileTypes: true })) {
      if (entry.isFile()) {
        const path = join(entry.parentPath, entry.name)
        // A file can go between the listing and the read. Its name still counts.
        inspectFile(path, await readFile(path, 'utf8').catch(() => undefined))
      }
    }
    for (const { path, text } of recorder.writes())
      inspectFile(path, text)
    return [...found]
  }

  async function kwin(): Promise<Compositor> {
    const compositor = new FakeKwin(bus)
    await compositor.start()
    const window = { windowId: 'w1', resourceClass: 'example-editor', desktopFileName: 'org.example.editor', fullScreen: false }
    return {
      env: { XDG_CURRENT_DESKTOP: 'KDE' },
      focus: ({ pid, title }) => compositor.push('Active', { ...window, pid, caption: title }),
      sendMalformed: title => expect(compositor.push('Active', { ...window, pid: 'not a pid', caption: title })).rejects.toThrow('Invalid KWin payload'),
      exit: () => compositor.exit(),
    }
  }

  /** `malformedTitle` is the title of an unreadable tree that Sway answers from the start. */
  async function sway(malformedTitle?: string): Promise<Compositor> {
    const rect = { x: 0, y: 0, width: 800, height: 600 }
    const tree = (pid: unknown, title: string) => ({ id: 1, type: 'root', rect, nodes: [{ id: 9, type: 'con', pid, name: title, app_id: 'org.example.editor', rect, focused: true }] })
    const reply = { tree: malformedTitle === undefined ? tree(process.pid, 'AIRI') : tree('not a pid', malformedTitle), outputs: [{ name: 'HEADLESS-1', active: true, rect, scale: 1 }] }
    const path = join(root, 'run', 'sway.sock')
    await sockets.sway(path, reply)
    const send = (next: typeof reply.tree) => {
      reply.tree = next
      for (const socket of sockets.open)
        socket.write(encodeFrame(0x80000003, { change: 'title' }))
      return Promise.resolve()
    }
    return {
      env: { SWAYSOCK: path },
      focus: ({ pid, title }) => send(tree(pid, title)),
      // Sway answers after the event, and an unreadable tree ends the backend.
      async sendMalformed(title) {
        const failed = state('failed')
        await send(tree('not a pid', title))
        await failed
      },
      exit: () => sockets.disconnect(),
    }
  }

  async function hyprland(): Promise<Compositor> {
    const window = (pid: unknown, title: string) => ({ address: '0xabc', at: [0, 0], size: [800, 600], class: 'org.example.editor', title, pid, fullscreen: 0 })
    const replies: Record<string, unknown> = {
      'j/activewindow': window(process.pid, 'AIRI'),
      'j/clients': [],
      'j/monitors': [{ name: 'HEADLESS-1', x: 0, y: 0, width: 1920, height: 1080, scale: 1, transform: 0 }],
    }
    const { events } = await sockets.hyprland(join(root, 'run'), 'instance', replies)
    const send = (next: ReturnType<typeof window>) => {
      replies['j/activewindow'] = next
      // The event names the window too, and its title is as private as the reply's.
      events[0].write(`windowtitlev2>>abc,${next.title}\n`)
      return Promise.resolve()
    }
    return {
      env: { HYPRLAND_INSTANCE_SIGNATURE: 'instance' },
      focus: ({ pid, title }) => send(window(pid, title)),
      async sendMalformed(title) {
        const cleared = reading(caption => caption === undefined)
        await send(window('not a pid', title))
        await cleared
      },
      exit: () => events[0].destroy(),
    }
  }

  it.each([
    ['kwin', kwin],
    ['sway', () => sway()],
    ['hyprland', hyprland],
  ])('gives a %s title to an authorized read and to no log or file, through a malformed reading, a failure and a stop', async (backend, start) => {
    const compositor = await start()
    const presence = await connect(compositor)
    await bridge.start()
    await presence.verify()
    await focused(compositor, { pid: FOREIGN_PID, title: `${TITLE} live` })

    await expect(presence.read(true)).resolves.toMatchObject({ title: `${TITLE} live` })
    await expect(presence.read(false)).resolves.toMatchObject({ title: '' })
    await expect(presence.read(true, ['org.example.editor'])).resolves.toBeNull()
    expect(await leaks()).toEqual([])

    const failed = state('failed')
    await compositor.sendMalformed(`${TITLE} malformed`)
    await compositor.exit()
    await failed
    await expect(presence.read(true)).resolves.toBeNull()
    await bridge.stop()

    expect(await sessionLog()).toContain(`linux-desktop: backend ${backend} ready`)
    expect(await sessionLog()).toContain(`linux-desktop: backend ${backend} failed (`)
    expect(await leaks()).toEqual([])
  })

  it('logs a failed start with its error and without the title that broke it', async () => {
    await connect(await sway(`${TITLE} malformed`))
    await bridge.start()
    await bridge.stop()

    expect(await sessionLog()).toContain('linux-desktop: startup failed')
    expect(await sessionLog()).toContain('Sway bridge failed: protocol-failed')
    expect(await leaks()).toEqual([])
  })

  it('keeps verified facts and a held title in memory only, so a restarted fact store is unverified', async () => {
    await bus.name('org.freedesktop.ScreenSaver')
    bus.method('/org/freedesktop/ScreenSaver', 'org.freedesktop.ScreenSaver', 'GetActive', '', 'b', () => false)
    const compositor = await kwin()
    const presence = await connect(compositor)
    const facts = (from: typeof store) => {
      const { foregroundWindow, screenLock } = from.getCurrentHostCapabilities().signals
      return { foregroundWindow, screenLock }
    }
    const unverified = {
      foregroundWindow: { kind: 'unavailable', reason: 'platform-no-foreground-binding' },
      screenLock: { kind: 'degraded', reason: 'linux-lock-events-undocumented' },
    }
    expect(facts(store)).toEqual(unverified)

    const locked = settled(done => store.onHostCapabilitiesChange(({ signals }) => signals.screenLock.kind === 'live' && done()))
    await bridge.start()
    await locked
    await presence.verify()
    await focused(compositor, { pid: FOREIGN_PID, title: `${TITLE} held` })
    expect(facts(store)).toEqual({ foregroundWindow: { kind: 'live' }, screenLock: { kind: 'live' } })

    // A crash runs no teardown, so the restarted store finds whatever the live one left on disk.
    vi.resetModules()
    expect(facts(await import('../electron/host-capabilities'))).toEqual(unverified)
    expect(await leaks()).toEqual([])

    await bridge.stop()
    expect(await sessionLog()).toContain('linux-desktop: backend kwin ready')
    expect(await leaks()).toEqual([])
  })

  it('finds a title that a logged error carries', async () => {
    useLogg('privacy-control').useGlobalConfig().withError(new Error(`${TITLE} error`)).warn('known message')

    expect(await sessionLog()).toContain('known message')
    expect(await leaks()).toEqual(['console: title', 'log: title'])
  })

  it.each<[string, (path: string, text: string) => unknown]>([
    // The recorder sees no other process, so only the search of the disk finds this one.
    ['another process leaves in a file', (path, text) => promisify(execFile)(process.execPath, ['-e', 'require("node:fs").writeFileSync(process.argv[1], process.argv[2])', path, text])],
    ['a synchronous write leaves and removes at once', (path, text) => {
      writeFileSync(path, text)
      unlinkSync(path)
    }],
    ['an asynchronous write leaves and removes at once', async (path, text) => {
      await writeFile(path, text)
      await rm(path)
    }],
  ])('finds a fact that %s', async (_, write) => {
    const patch: Partial<LinuxDesktopFacts> = { foregroundVerified: true }
    await write(join(app.getPath('userData'), 'desktop.json'), JSON.stringify(patch))

    expect(await leaks()).toEqual(['userData/desktop.json: unexpected file', 'userData/desktop.json: foregroundVerified'])
  })
})
