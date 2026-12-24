import process from 'node:process'

import { Buffer } from 'node:buffer'

import { createContext, defineInvoke } from '@moeru/eventa'
import { electron } from '@proj-airi/electron-eventa'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { createForegroundWindowService } from './foreground-window'
import { createWin32Sampler, loadWin32Binding } from './foreground-window-win32'
import { presenceHides } from './presence-hides'

const host = vi.hoisted(() => ({
  isWindows: true,
  isMacOS: false,
  isLinux: false,
}))

const darwin = vi.hoisted(() => ({
  load: vi.fn(async () => ({})),
  createSampler: vi.fn(),
  sample: vi.fn(),
}))

vi.mock('./foreground-window-darwin', () => ({
  loadDarwinBinding: darwin.load,
  createDarwinSampler: darwin.createSampler,
  TITLE_MAX_UNITS: 1024,
}))

/** The process-wide foreground status; the real snapshot is covered in foreground-window.trust.test.ts. */
const snapshot = vi.hoisted(() => ({ foregroundUnavailable: false, reportLinuxDesktop: vi.fn() }))

vi.mock('./host-capabilities', () => ({
  getCurrentHostCapabilities: () => ({
    signals: { foregroundWindow: snapshot.foregroundUnavailable ? { kind: 'unavailable' } : { kind: 'live' } },
  }),
  reportForegroundBindingFailed: () => {
    snapshot.foregroundUnavailable = true
  },
  reportLinuxDesktop: snapshot.reportLinuxDesktop,
}))

// The host's own launcher files must not decide a test's app names.
vi.mock('./installed-apps', () => ({
  desktopIdsForClass: () => [],
  installedAppName: () => null,
  listInstalledApps: async () => [],
}))

/** The desktop the fake Win32 functions read. */
const desktop = vi.hoisted(() => ({
  hwnd: 1n as bigint | null,
  title: '',
  threadId: 7,
  pid: 4321,
  processHandle: 9n as bigint | null,
  exePath: null as string | null,
  quns: 5,
  qunsResult: 0,
}))

const win32 = vi.hoisted(() => ({
  GetForegroundWindow: vi.fn(() => desktop.hwnd),
  GetWindowTextLengthW: vi.fn((_hwnd: unknown) => desktop.title.length),
  GetWindowTextW: vi.fn((_hwnd: unknown, buffer: Buffer, maxCount: number) => {
    const units = Math.min(desktop.title.length, maxCount - 1)
    buffer.write(desktop.title.slice(0, units), 0, 'utf16le')
    return units
  }),
  GetWindowThreadProcessId: vi.fn((_hwnd: unknown, processId: [number]) => {
    processId[0] = desktop.threadId === 0 ? 0 : desktop.pid
    return desktop.threadId
  }),
  OpenProcess: vi.fn((_access: number, _inherit: number, _pid: number) => desktop.processHandle),
  QueryFullProcessImageNameW: vi.fn((_process: unknown, _flags: number, buffer: Buffer, size: [number]) => {
    if (desktop.exePath == null)
      return 0
    buffer.write(desktop.exePath, 0, 'utf16le')
    size[0] = desktop.exePath.length
    return 1
  }),
  CloseHandle: vi.fn((_handle: unknown) => 1),
  SHQueryUserNotificationState: vi.fn((state: [number]) => {
    state[0] = desktop.quns
    return desktop.qunsResult
  }),
}))

const koffiMock = vi.hoisted(() => ({
  loadError: null as Error | null,
  load: vi.fn(),
}))

const logMock = vi.hoisted(() => {
  const logger = {
    withError: vi.fn(),
    warn: vi.fn(),
    useGlobalConfig: vi.fn(),
  }
  logger.withError.mockReturnValue(logger)
  logger.useGlobalConfig.mockReturnValue(logger)
  return logger
})

vi.mock('@guiiai/logg', () => ({
  useLogg: () => logMock,
}))

vi.mock('koffi', () => ({
  load: koffiMock.load,
}))

vi.mock('electron', async () => {
  const host = (await import('../../libs/electron/testing/electron-host')).createElectronHost()
  host.app.getAppMetrics.mockReturnValue([{ pid: 1111 }, { pid: 2222 }])
  return host
})

vi.mock('std-env', () => ({
  get isWindows() {
    return host.isWindows
  },
  get isMacOS() {
    return host.isMacOS
  },
  get isLinux() {
    return host.isLinux
  },
}))

/** Above the 64-bit kernel's pid_max, so `/proc/<pid>/exe` can never resolve on the test host. */
const MISSING_PID = 4194305

function createBridge(backend: string, active: { windowId?: string, caption: string, resourceClass: string, desktopFileName: string, pid: number, fullScreen: boolean } | null) {
  return {
    backend,
    activeWindow: () => active,
    busyHint: () => null,
    onActive: () => () => {},
  }
}

describe('createForegroundWindowService', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    host.isWindows = true
    host.isMacOS = false
    host.isLinux = false
    snapshot.foregroundUnavailable = false
    darwin.load.mockResolvedValue({})
    darwin.createSampler.mockReturnValue(darwin.sample)
    darwin.sample.mockReturnValue({
      exePath: '/Applications/Safari.app',
      exeName: 'Safari.app',
      pid: 4321,
      ownProcess: false,
      busy: 'accepts',
      title: '',
      sampledAtMs: 123,
    })
    koffiMock.loadError = null
    koffiMock.load.mockImplementation(() => {
      if (koffiMock.loadError)
        throw koffiMock.loadError
      return {
        func: (definition: string) => {
          const name = /__stdcall (\w+)\(/.exec(definition)?.[1] as keyof typeof win32
          return win32[name]
        },
      }
    })
    Object.assign(desktop, {
      hwnd: 1n,
      title: 'notes.txt - Notepad',
      threadId: 7,
      pid: 4321,
      processHandle: 9n,
      exePath: 'C:\\Windows\\System32\\Notepad.exe',
      quns: 5,
      qunsResult: 0,
    })
  })

  function createReader(getSidecarPid?: () => number | null, bridge?: ReturnType<typeof createBridge>, window: object = { once: vi.fn(), on: vi.fn(), off: vi.fn() }) {
    const context = createContext()
    createForegroundWindowService({ context: context as never, window: window as never, getSidecarPid, bridge: bridge as never })
    const sample = defineInvoke(context, electron.foregroundWindow.sample)
    return (blockedApps: readonly string[] = [], includeTitle = true) => sample({ blockedApps, includeTitle })
  }

  describe('on Linux', () => {
    const konsole = { windowId: '{konsole}', caption: 'user@host:~', resourceClass: 'org.kde.konsole', desktopFileName: 'org.kde.konsole', pid: MISSING_PID, fullScreen: false }

    beforeEach(() => {
      host.isWindows = false
      host.isLinux = true
    })

    it.each(['kwin', 'x11-ewmh', 'sway', 'hyprland'])('samples the %s bridge without loading koffi', async (backend) => {
      await expect(createReader(undefined, createBridge(backend, konsole))()).resolves.toEqual({
        exePath: null,
        exeName: 'org.kde.konsole',
        title: 'user@host:~',
        pid: MISSING_PID,
        windowId: '{konsole}',
        ownProcess: false,
        busy: 'accepts',
        sampledAtMs: expect.any(Number),
      })
      expect(koffiMock.load).not.toHaveBeenCalled()
    })

    it('marks the main process window as its own', async () => {
      await expect(createReader(undefined, createBridge('kwin', { ...konsole, pid: process.pid }))()).resolves.toMatchObject({ pid: process.pid, ownProcess: true })
    })

    it.each(['gnome', 'none'])('resolves null for the %s backend', async (backend) => {
      await expect(createReader(undefined, createBridge(backend, konsole))()).resolves.toBeNull()
    })

    it('resolves null without a bridge', async () => {
      await expect(createReader()()).resolves.toBeNull()
    })

    it('resolves null while the snapshot holds the foreground signal unavailable', async () => {
      snapshot.foregroundUnavailable = true

      await expect(createReader(undefined, createBridge('kwin', konsole))()).resolves.toBeNull()
    })

    it.each([
      ['its window class', ['*bitwarden*']],
      ['its desktop file name', ['com.bitwarden.desktop']],
    ])('resolves null for an app blocked by %s', async (_name, blockedApps) => {
      const vault = { caption: 'Vault - secret-bank-login', resourceClass: 'Bitwarden', desktopFileName: 'com.bitwarden.desktop', pid: MISSING_PID, fullScreen: false }

      await expect(createReader(undefined, createBridge('kwin', vault))(blockedApps)).resolves.toBeNull()
      await expect(createReader(undefined, createBridge('kwin', vault))(['*keepass*'])).resolves.toMatchObject({ title: 'Vault - secret-bank-login' })
    })

    it('resolves null for a private browser window without a block list entry', async () => {
      const firefox = { ...konsole, caption: 'Online Banking \u2014 Mozilla Firefox Private Browsing', resourceClass: 'firefox', desktopFileName: 'firefox' }

      await expect(createReader(undefined, createBridge('kwin', firefox))()).resolves.toBeNull()
      await expect(createReader(undefined, createBridge('kwin', { ...firefox, caption: 'Online Banking \u2014 Mozilla Firefox' }))()).resolves.toMatchObject({ exeName: 'firefox' })
    })

    it('leaves the title out unless the read asks for it, and still hides a private window', async () => {
      const firefox = { ...konsole, caption: 'Online Banking \u2014 Mozilla Firefox Private Browsing', resourceClass: 'firefox', desktopFileName: 'firefox' }

      await expect(createReader(undefined, createBridge('kwin', konsole))([], false)).resolves.toMatchObject({ exeName: 'org.kde.konsole', title: '' })
      await expect(createReader(undefined, createBridge('kwin', firefox))([], false)).resolves.toBeNull()
    })

    it('resolves null for a caption as long as the bridge passes on', async () => {
      await expect(createReader(undefined, createBridge('kwin', { ...konsole, caption: 'a'.repeat(4096) }))()).resolves.toBeNull()
    })

    it('keeps an own window even when the block list matches everything', async () => {
      await expect(createReader(undefined, createBridge('kwin', { ...konsole, pid: process.pid }))(['*'])).resolves.toMatchObject({ ownProcess: true })
    })

    it('resolves null for an app under a presence hide, and offers the app it last read', async () => {
      const read = createReader(undefined, createBridge('kwin', konsole))

      await expect(read()).resolves.toMatchObject({ exeName: 'org.kde.konsole', windowId: '{konsole}' })
      expect(presenceHides.state().front).toMatchObject({ appKey: 'org.kde.konsole', canHideWindow: true })

      const [hide] = presenceHides.add('app', null).hides
      await expect(read()).resolves.toBeNull()
      expect(presenceHides.state().front).toBeNull()

      presenceHides.remove(hide!.id)
      await expect(read()).resolves.toMatchObject({ exeName: 'org.kde.konsole' })
    })

    it('verifies the foreground reading when an AIRI window gains focus and is active', () => {
      const listeners = new Map<string, () => void>()
      const window = {
        once: vi.fn((event: string, listener: () => void) => listeners.set(`once:${event}`, listener)),
        on: vi.fn((event: string, listener: () => void) => listeners.set(event, listener)),
        off: vi.fn(),
      }
      createReader(undefined, createBridge('kwin', { ...konsole, pid: process.pid }), window)

      listeners.get('focus')?.()
      expect(snapshot.reportLinuxDesktop).toHaveBeenCalledExactlyOnceWith({ foregroundVerified: true })

      listeners.get('once:closed')?.()
      expect(window.off).toHaveBeenCalledWith('focus', listeners.get('focus'))
    })

    it('does not listen for focus on a backend without a foreground reading', () => {
      const window = { once: vi.fn(), on: vi.fn(), off: vi.fn() }
      createReader(undefined, createBridge('gnome', konsole), window)

      expect(window.on).not.toHaveBeenCalled()
    })
  })

  it('reads the title, the executable, and busy, and closes the process handle', async () => {
    const sample = await createReader()()

    expect(sample).toEqual({
      exePath: 'C:\\Windows\\System32\\Notepad.exe',
      exeName: 'Notepad.exe',
      title: 'notes.txt - Notepad',
      pid: 4321,
      windowId: null,
      ownProcess: false,
      busy: 'accepts',
      sampledAtMs: expect.any(Number),
    })
    expect(win32.OpenProcess).toHaveBeenCalledWith(0x1000, 0, 4321)
    expect(win32.CloseHandle).toHaveBeenCalledExactlyOnceWith(9n)
  })

  it.each(['notepad.exe', 'NOTEPAD', 'note*'])('resolves null for an app blocked as %s', async (pattern) => {
    await expect(createReader()([pattern])).resolves.toBeNull()
    await expect(createReader()(['wordpad.exe'])).resolves.toMatchObject({ exeName: 'Notepad.exe' })
  })

  it('decodes non-ASCII titles intact', async () => {
    desktop.title = '\u65E5\u672C\u8A9E \u{1F3AE} caf\u00E9 \u2014 \u0645\u0631\u062D\u0628\u0627'

    await expect(createReader()()).resolves.toMatchObject({ title: desktop.title })
  })

  it('cuts a huge title at 1024 code units without leaving half a surrogate pair', async () => {
    // 1023 ASCII units put the emoji's high surrogate at the last readable unit.
    desktop.title = `${'a'.repeat(1023)}\u{1F3AE}${'b'.repeat(5000)}`

    const sample = createWin32Sampler(await loadWin32Binding(), () => false)()

    expect(win32.GetWindowTextW).toHaveBeenCalledWith(1n, expect.any(Buffer), 1025)
    expect(sample?.title).toBe('a'.repeat(1023))
  })

  it('resolves null for a title the read cap may have cut, because a private-window marker sits at its end', async () => {
    desktop.title = `${'a'.repeat(1100)} \u2014 Mozilla Firefox Private Browsing`
    await expect(createReader()()).resolves.toBeNull()

    desktop.title = 'a'.repeat(1000)
    await expect(createReader()()).resolves.toMatchObject({ title: desktop.title })
  })

  it('reports an empty title for an untitled window', async () => {
    desktop.title = ''

    await expect(createReader()()).resolves.toMatchObject({ title: '' })
    expect(win32.GetWindowTextW).not.toHaveBeenCalled()
  })

  it.each([null, 0n])('resolves null without touching any process when the foreground window is %s', async (hwnd) => {
    desktop.hwnd = hwnd

    await expect(createReader()()).resolves.toBeNull()
    expect(win32.GetWindowThreadProcessId).not.toHaveBeenCalled()
    expect(win32.OpenProcess).not.toHaveBeenCalled()
  })

  it('resolves null when the window closes between GetForegroundWindow and the thread lookup', async () => {
    desktop.threadId = 0

    await expect(createReader()()).resolves.toBeNull()
    expect(win32.OpenProcess).not.toHaveBeenCalled()
  })

  it('keeps the sample without an executable when Windows denies the process query', async () => {
    desktop.processHandle = null

    await expect(createReader()()).resolves.toMatchObject({ exePath: null, exeName: null, pid: 4321, title: 'notes.txt - Notepad' })
    expect(win32.CloseHandle).not.toHaveBeenCalled()
  })

  it('closes the process handle when the image name query fails', async () => {
    desktop.exePath = null

    await expect(createReader()()).resolves.toMatchObject({ exePath: null, exeName: null })
    expect(win32.CloseHandle).toHaveBeenCalledExactlyOnceWith(9n)
  })

  it('closes exactly one handle per read across many reads', async () => {
    const read = createReader()
    for (let i = 0; i < 200; i++)
      await read()

    expect(win32.OpenProcess).toHaveBeenCalledTimes(200)
    expect(win32.CloseHandle).toHaveBeenCalledTimes(200)
  })

  it.each([
    [1, null],
    [2, 'busy'],
    [3, 'fullscreen'],
    [4, 'presentation'],
    [5, 'accepts'],
    [6, 'quiet'],
    [7, 'busy'],
    [0, null],
    [8, null],
  ])('maps QUNS value %i to %s', async (quns, expected) => {
    desktop.quns = quns

    await expect(createReader()()).resolves.toMatchObject({ busy: expected })
  })

  it('reports null busy when the shell query fails', async () => {
    desktop.qunsResult = -2147467259 // E_FAIL

    await expect(createReader()()).resolves.toMatchObject({ busy: null })
  })

  it.each([
    ['an Electron process of the app', 2222],
    ['the main process', process.pid],
  ])('marks windows of %s as its own', async (_label, pid) => {
    desktop.pid = pid

    await expect(createReader()()).resolves.toMatchObject({ pid, ownProcess: true })
  })

  it('marks windows of the Godot stage sidecar as its own', async () => {
    await expect(createReader(() => 4321)()).resolves.toMatchObject({ pid: 4321, ownProcess: true })
  })

  it('reads the sidecar pid at every sample, so a restarted sidecar is its own and its old pid is not', async () => {
    let sidecarPid: number | null = 4321
    const read = createReader(() => sidecarPid)

    await expect(read()).resolves.toMatchObject({ pid: 4321, ownProcess: true })

    sidecarPid = 5555
    await expect(read()).resolves.toMatchObject({ pid: 4321, ownProcess: false })

    desktop.pid = 5555
    await expect(read()).resolves.toMatchObject({ pid: 5555, ownProcess: true })

    sidecarPid = null
    await expect(read()).resolves.toMatchObject({ pid: 5555, ownProcess: false })
  })

  it.each([
    ['a stopped sidecar', () => null],
    ['no sidecar source', undefined],
  ])('changes nothing for %s', async (_label, getSidecarPid) => {
    const read = createReader(getSidecarPid)

    await expect(read()).resolves.toMatchObject({ pid: 4321, ownProcess: false })

    desktop.pid = 2222
    await expect(read()).resolves.toMatchObject({ pid: 2222, ownProcess: true })
  })

  it('resolves null off Windows without loading koffi', async () => {
    host.isWindows = false

    await expect(createReader()()).resolves.toBeNull()
    expect(koffiMock.load).not.toHaveBeenCalled()
    expect(darwin.load).not.toHaveBeenCalled()
  })

  it('selects the macOS loader lazily and shares overlapping first reads', async () => {
    host.isWindows = false
    host.isMacOS = true
    const read = createReader()
    expect(darwin.load).not.toHaveBeenCalled()

    const samples = await Promise.all([read(), read(), read()])

    for (const sample of samples)
      expect(sample).toMatchObject({ exeName: 'Safari.app', busy: 'accepts', pid: 4321 })
    expect(darwin.load).toHaveBeenCalledOnce()
    expect(darwin.createSampler).toHaveBeenCalledOnce()
    expect(darwin.sample).toHaveBeenCalledTimes(3)
    expect(koffiMock.load).not.toHaveBeenCalled()

    darwin.sample.mockReturnValueOnce(null)
    await expect(read()).resolves.toBeNull()
    expect(darwin.load).toHaveBeenCalledOnce()
  })

  it('resolves null and warns once after a macOS loader failure without retrying', async () => {
    host.isWindows = false
    host.isMacOS = true
    const failure = new Error('AppKit failed to load')
    darwin.load.mockRejectedValue(failure)
    const read = createReader()

    await expect(read()).resolves.toBeNull()
    await expect(read()).resolves.toBeNull()

    expect(darwin.load).toHaveBeenCalledOnce()
    expect(darwin.sample).not.toHaveBeenCalled()
    expect(logMock.withError).toHaveBeenCalledExactlyOnceWith(failure)
    expect(logMock.warn).toHaveBeenCalledExactlyOnceWith('foreground window sampling is unavailable: AppKit failed to load')

    // The failure is process-wide: a fresh reader answers null from the snapshot without loading again.
    darwin.load.mockResolvedValue({})
    await expect(createReader()()).resolves.toBeNull()
    expect(darwin.load).toHaveBeenCalledOnce()
    expect(logMock.warn).toHaveBeenCalledOnce()
  })

  it('resolves null when koffi fails to load, and does not retry the load', async () => {
    koffiMock.loadError = new Error('The specified module could not be found.')
    const read = createReader()

    await expect(read()).resolves.toBeNull()
    await expect(read()).resolves.toBeNull()
    expect(koffiMock.load).toHaveBeenCalledOnce()
    expect(win32.GetForegroundWindow).not.toHaveBeenCalled()
  })

  it('resolves null and logs exactly one warning when koffi.load throws', async () => {
    const failure = new Error('user32.dll failed to load')
    koffiMock.load.mockImplementation(() => {
      throw failure
    })
    const read = createReader()

    await expect(read()).resolves.toBeNull()
    await expect(read()).resolves.toBeNull()

    expect(logMock.withError).toHaveBeenCalledExactlyOnceWith(failure)
    expect(logMock.warn).toHaveBeenCalledExactlyOnceWith('foreground window sampling is unavailable: user32.dll failed to load')
  })

  it('loads koffi only on the first read, once for overlapping reads', async () => {
    const read = createReader()
    expect(koffiMock.load).not.toHaveBeenCalled()

    const samples = await Promise.all([read(), read(), read()])

    expect(samples.map(sample => sample?.pid)).toEqual([4321, 4321, 4321])
    // user32, kernel32, and shell32, loaded once.
    expect(koffiMock.load).toHaveBeenCalledTimes(3)
  })
})
