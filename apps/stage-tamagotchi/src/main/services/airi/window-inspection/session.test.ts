import type { Updater } from '@ergosphere-it/electron/main'
import type { ElectronMainContextExtensions, ElectronMainEmitOptions } from '@moeru/eventa/adapters/electron/main'
import type { HostDataDeletion } from '@proj-airi/stage-ui/composables/host-data-deletion'
import type { BrowserWindow } from 'electron'

import type { InspectionEnd } from '../../../../shared/eventa'
import type { InspectionReply } from '../../../../shared/window-inspection/protocol'
import type { createWindowHistoryConfig } from '../../../configs/window-history'
import type { ScreenLock } from '../../electron/screen-lock'

import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { createContext, defineInvoke } from '@moeru/eventa'
import { PiniaColada } from '@pinia/colada'
import { capabilitiesForHost } from '@proj-airi/stage-shared/host-capabilities'
import { useDataMaintenance } from '@proj-airi/stage-ui/composables/use-data-maintenance'
import { useVoiceprintStore } from '@proj-airi/stage-ui/stores/voiceprint'
import { app, powerMonitor } from 'electron'
import { createPinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createSSRApp } from 'vue'
import { createI18n } from 'vue-i18n'
import { renderToString } from 'vue/server-renderer'

import { createMainProcessDataDeletion } from '../../../../renderer/composables/main-process-data-deletion'
import { windowHistoryErase } from '../../../../shared/eventa'
import { AppExit } from '../../../app/exit'
import { connectInspection } from '../../../diagnostics/inspection/client'
import { FakeBrowserWindow, messageFrom } from '../../../libs/electron/testing/electron-host'
import { registerWindowRole } from '../../../windows/shared/identity'
import { setupAutoUpdater } from '../../electron/auto-updater'
import { createFakeUpdater, update } from '../../electron/auto-updater.test-helper'
import { startLauncherWithNewPages } from '../../electron/launcher.test-helper'
import { setupWindowHistory } from '../window-history'
import { arriveAt } from '../window-history/data-settings.test-helper'
import { InspectionSession } from './session'
import { makeSocketTestRoot } from './socket-root.test-helper'

vi.mock('electron', async () => (await import('../../../libs/electron/testing/electron-host')).createElectronHost())
vi.mock('@ergosphere-it/electron/main', () => ({ activeBundle: { version: '2026.12.0', releaseId: 7 } }))
const openContext = () => createContext<ElectronMainContextExtensions, ElectronMainEmitOptions>()
/** How a window reaches the main process of the test. */
const ipc = vi.hoisted(() => ({}) as { context: ReturnType<typeof openContext>, window: FakeBrowserWindow })
vi.mock('@proj-airi/electron-vueuse', () => ({
  useElectronEventaInvoke: (event: Parameters<typeof defineInvoke>[1]) => {
    const invoke = defineInvoke(ipc.context, event)
    return (payload: unknown) => invoke(payload, messageFrom(ipc.window))
  },
}))
vi.mock('../../electron/host-capabilities', () => ({
  getCurrentHostCapabilities: () => capabilitiesForHost('linux-wayland'),
  onHostCapabilitiesChange: () => () => {},
}))

const MINUTE = 60_000

let root: string
let profileDir: string
let runtimeDir: string
let discoveryPath: string
/** The window that shows settings now. */
let settings: FakeBrowserWindow | undefined
let running: ReturnType<typeof startApp>

/** One start of the app with the owners that `src/main/index.ts` connects to the session. The lock and the updater are simulated. */
function startApp(locked: boolean | null = false, installedUpdater?: Updater) {
  const lockListeners = new Set<(locked: boolean | null) => void>()
  const screenLock: ScreenLock = {
    locked: () => locked,
    onChange: (listener) => {
      lockListeners.add(listener)
      return () => lockListeners.delete(listener)
    },
  }
  const layout = vi.fn((_window: number, _signal: AbortSignal) => new Promise<InspectionReply<'layout'>>(() => {}))
  const context = openContext()
  ipc.context = context
  // A choice that is never saved keeps every deletion of the history under way.
  const config: Pick<ReturnType<typeof createWindowHistoryConfig>, 'get' | 'getDiagnostics' | 'store'> = {
    get: () => ({ enabled: true }),
    getDiagnostics: () => undefined,
    store: () => new Promise(() => {}),
  }
  const history = setupWindowHistory({ context, config, stageMode: 'window', settingsShownIn: () => settings as BrowserWindow | undefined, beforeErase: () => running.session.end('data-deleted') })
  const session = new InspectionSession({
    profileDir,
    socketBase: () => runtimeDir,
    source: { ...history.inspected, layout },
    openPreview: () => ({ show: () => {}, close: () => {} }),
    screenLock,
  })
  const launcher = createFakeUpdater({ status: 'ready', update })
  const updater = setupAutoUpdater({
    updater: installedUpdater ?? launcher.updater,
    onLeaveBundle: () => session.end('updating'),
    // The end of the recording that an update waits for.
    beforeRestart: () => new Promise(() => {}),
  })
  const exit = new AppExit({
    shutdown: () => {
      session.dispose()
      return new Promise(() => {})
    },
    finish: () => {},
    timeoutMs: 5_000,
    setTimeout: () => () => {},
  })
  const erase = defineInvoke(context, windowHistoryErase)
  return {
    session,
    layout,
    launcher,
    updater,
    exit,
    erase: () => erase(undefined, messageFrom(openDataSettings())),
    setLocked: (next: boolean | null) => {
      locked = next
      for (const listener of lockListeners)
        listener(next)
    },
  }
}

/** The user opens Settings > Data, where "Delete all data" is. */
function openDataSettings(): FakeBrowserWindow {
  settings = new FakeBrowserWindow()
  registerWindowRole(settings, 'settings')
  ipc.window = settings
  arriveAt(ipc.context, settings)
  return settings
}

const readDiscovery = () => JSON.parse(readFileSync(discoveryPath, 'utf8')) as { session: string, secret: string, socket: string, expiresAt: string }

function expectNoAccess(): void {
  expect(existsSync(discoveryPath)).toBe(false)
  expect(readdirSync(runtimeDir)).toEqual([])
}

/** A client that waits for the layout of a page, which the test answers. */
async function readUnderWay() {
  let answer = (_reply: InspectionReply<'layout'>) => {}
  running.layout.mockImplementationOnce(() => new Promise(resolve => answer = resolve))
  const client = await connectInspection(profileDir)
  const outcome = client.call('layout', { window: 1 }).then(() => 'answered', (error: { code: string }) => error.code)
  await vi.waitFor(() => expect(running.layout).toHaveBeenCalled())
  return { client, outcome, signal: running.layout.mock.lastCall![1], answer: () => answer({ ok: false, code: 'layout-timeout' }) }
}

/** Timers and the clock stand still. The sockets are real. */
const holdTime = () => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })

beforeEach(() => {
  root = makeSocketTestRoot()
  profileDir = join(root, 'profile')
  runtimeDir = join(root, 'run')
  discoveryPath = join(profileDir, 'window-inspection.json')
  mkdirSync(profileDir, { mode: 0o700 })
  mkdirSync(runtimeDir, { mode: 0o700 })
  vi.mocked(app.getPath).mockReturnValue(profileDir)
  running = startApp()
})

afterEach(() => {
  vi.useRealTimers()
  running.session.dispose()
  settings?.close()
  settings = undefined
  chmodSync(profileDir, 0o700)
  rmSync(root, { recursive: true, force: true })
})

describe('a live inspection session', () => {
  it('starts only when asked, with recording off, and answers with the facts of main', async () => {
    expectNoAccess()
    expect(running.session.state()).toEqual({ expiresAtMs: null, ended: null, lockDetection: 'available', captureWindows: [], captureRequest: null })

    expect(running.session.start()).toBeNull()
    const { expiresAt } = readDiscovery()
    expect(running.session.state()).toEqual({ expiresAtMs: Date.parse(expiresAt), ended: null, lockDetection: 'available', captureWindows: [], captureRequest: null })
    const client = await connectInspection(profileDir)
    await expect(client.call('status', {})).resolves.toMatchObject({ ok: true, build: { version: '2026.12.0', releaseId: 7 }, stageMode: 'window' })
    await expect(client.windows()).resolves.toMatchObject({ ok: true, windows: [], externalStage: 'unavailable' })
    client.close()
  })

  it('keeps the one session when it is asked to start again', () => {
    running.session.start()
    const first = readDiscovery()
    expect(running.session.start()).toBeNull()
    expect(readDiscovery()).toEqual(first)
    expect(readdirSync(runtimeDir)).toHaveLength(1)
  })

  it('renews to 15 minutes from now, for the clients that are connected too', async () => {
    holdTime()
    running.session.start()
    const first = readDiscovery()
    expect(Date.parse(first.expiresAt) - Date.now()).toBe(15 * MINUTE)

    vi.advanceTimersByTime(10 * MINUTE)
    const client = await connectInspection(profileDir)
    expect(running.session.renew()).toBeNull()
    const expiresAt = new Date(Date.now() + 15 * MINUTE).toISOString()
    expect(readDiscovery()).toEqual({ ...first, expiresAt })
    await expect(client.call('status', {})).resolves.toMatchObject({ expiresAt })

    vi.advanceTimersByTime(15 * MINUTE - 1)
    expect(running.session.state().expiresAtMs).toBe(Date.parse(expiresAt))
    vi.advanceTimersByTime(1)
    expect(running.session.state()).toMatchObject({ expiresAtMs: null, ended: 'expired' })
    expectNoAccess()
    expect(running.session.renew()).toBe('no-session')
    expectNoAccess()
  })

  it('keeps the earlier end when the discovery file cannot name the new one', () => {
    holdTime()
    running.session.start()
    const first = readDiscovery()
    vi.advanceTimersByTime(10 * MINUTE)
    chmodSync(profileDir, 0o500)
    expect(running.session.renew()).toBe('profile-not-private')
    chmodSync(profileDir, 0o700)
    expect(readDiscovery()).toEqual(first)
    expect(running.session.state().expiresAtMs).toBe(Date.parse(first.expiresAt))
    vi.advanceTimersByTime(5 * MINUTE)
    expect(running.session.state().ended).toBe('expired')
    expectNoAccess()
  })

  // After a suspend, the clock is past the end and the timer has not run.
  it('does not renew after its end, and does not send an answer that came later', async () => {
    holdTime()
    running.session.start()
    const read = await readUnderWay()
    vi.setSystemTime(Date.now() + 15 * MINUTE)
    read.answer()
    await expect(read.outcome).resolves.toBe('session-expired')
    expectNoAccess()

    running.session.start()
    vi.setSystemTime(Date.now() + 15 * MINUTE)
    expect(running.session.renew()).toBe('no-session')
    expect(running.session.state()).toMatchObject({ expiresAtMs: null, ended: 'expired' })
    expectNoAccess()
  })

  it('removes what a crash left before the first start', () => {
    writeFileSync(discoveryPath, '{}', { mode: 0o600 })
    running.session.dispose()
    running = startApp()
    expectNoAccess()
  })

  it('tells of its changes after they happened, and once for several', async () => {
    const changed = vi.fn()
    running.session.onChange(changed)
    running.session.start()
    running.session.end('stopped')
    expect(changed).not.toHaveBeenCalled()
    await vi.waitFor(() => expect(changed).toHaveBeenCalledTimes(1))
  })
})

describe('the screen lock', () => {
  it('refuses a start behind a locked screen', () => {
    running.setLocked(true)
    expect(running.session.start()).toBe('screen-locked')
    expectNoAccess()
    running.setLocked(false)
    expectNoAccess()
    expect(running.session.start()).toBeNull()
  })

  it('says when no lock can be detected, and keeps the time limit', () => {
    holdTime()
    running.session.dispose()
    running = startApp(null)
    expect(running.session.state().lockDetection).toBe('unavailable')
    expect(running.session.start()).toBeNull()
    // A source that appears later ends nothing by itself.
    running.setLocked(false)
    expect(running.session.state()).toMatchObject({ expiresAtMs: expect.any(Number), lockDetection: 'available' })
    vi.advanceTimersByTime(15 * MINUTE)
    expect(running.session.state().ended).toBe('expired')
    expectNoAccess()
  })
})

describe('"Delete all data" in a window', () => {
  it('ends a read under way before the window deletes anything, while that deletion hangs', async () => {
    const pinia = createPinia()
    let deleteAll = (_host: HostDataDeletion): Promise<void> => Promise.reject(new Error('The window did not start'))
    const page = createSSRApp({ setup: () => {
      deleteAll = useDataMaintenance().deleteAllDataWithHost
      return () => ''
    } })
    await renderToString(page.use(pinia).use(PiniaColada).use(createI18n({ legacy: false })))
    const deleting = Promise.withResolvers<void>()
    // The voiceprints are the first entry of the state registry.
    vi.spyOn(useVoiceprintStore(pinia), 'removeAll').mockImplementation(() => {
      deleting.resolve()
      return new Promise(() => {})
    })
    running.session.start()
    const read = await readUnderWay()

    openDataSettings()
    void deleteAll(createMainProcessDataDeletion())
    await deleting.promise
    expect(read.signal.aborted).toBe(true)
    expect(running.session.state().ended).toBe('data-deleted')
    expectNoAccess()
    read.answer()
    await expect(read.outcome).resolves.toBe('connection-lost')
  })
})

describe('the end of a session', () => {
  const applying = () => running.launcher.setStatus({ status: 'applying', update })
  const triggers: { name: string, ended: InspectionEnd, trigger: () => unknown }[] = [
    { name: 'a stop', ended: 'stopped', trigger: () => running.session.end('stopped') },
    { name: 'its time', ended: 'expired', trigger: () => vi.advanceTimersByTime(15 * MINUTE) },
    { name: 'a suspend', ended: 'suspended', trigger: () => powerMonitor.emit('suspend') },
    { name: 'a lock', ended: 'screen-locked', trigger: () => running.setLocked(true) },
    { name: 'the loss of lock detection', ended: 'screen-lock-unknown', trigger: () => running.setLocked(null) },
    { name: 'a deletion of all data that does not end', ended: 'data-deleted', trigger: () => running.erase() },
    {
      name: 'an update that the user applies, before it waits for the recording',
      ended: 'updating',
      trigger: () => {
        void running.updater.quitAndInstall()
        expect(running.launcher.updater.applyUpdate).not.toHaveBeenCalled()
      },
    },
    { name: 'an update that the launcher applies', ended: 'updating', trigger: applying },
    { name: 'a restart without a quit, as for a withdrawn bundle', ended: 'updating', trigger: () => running.launcher.emit({ type: 'restart', releaseId: 7, reason: 'the running bundle is withdrawn' }) },
    { name: 'new pages', ended: 'updating', trigger: () => running.launcher.emit({ type: 'reload', releaseId: 8 }) },
    { name: 'a bundle whose main fails, before its rollback', ended: 'updating', trigger: () => running.launcher.emit({ type: 'boot-failed', releaseId: 8, error: 'synthetic' }) },
    { name: 'a rollback', ended: 'updating', trigger: () => running.launcher.emit({ type: 'rollback', from: 8, to: 7, reason: 'not-marked-healthy' }) },
    { name: 'the end of a page change, for a session that began during it', ended: 'updating', trigger: () => running.launcher.changeBundle() },
    { name: 'a quit', ended: 'quitting', trigger: () => running.exit.request() },
  ]

  it.each(triggers)('comes at once with $name, also for a read under way', async ({ ended, trigger }) => {
    holdTime()
    running.session.start()
    const earlier = readDiscovery()
    const read = await readUnderWay()
    expect(read.signal.aborted).toBe(false)

    void trigger()
    // Nothing was awaited since the trigger.
    expect(read.signal.aborted).toBe(true)
    expectNoAccess()
    expect(running.session.state()).toMatchObject({ expiresAtMs: null, ended })

    read.answer()
    const code = ended === 'expired' ? 'session-expired' : 'connection-lost'
    await expect(read.outcome).resolves.toBe(code)
    await expect(read.client.call('status', {})).rejects.toMatchObject({ code })
    await expect(connectInspection(profileDir)).rejects.toMatchObject({ code: 'no-session' })
    expect(running.session.renew()).toBe('no-session')

    if (ended === 'quitting') {
      expect(running.session.start()).toBe('quitting')
      expectNoAccess()
      return
    }
    running.setLocked(false)
    expect(running.session.start()).toBeNull()
    expect(running.session.state().ended).toBeNull()
    const next = readDiscovery()
    expect(next.session).not.toBe(earlier.session)
    expect(next.secret).not.toBe(earlier.secret)
    expect(next.socket).not.toBe(earlier.socket)
  })

  // The launcher announces a rollback only after it wrote its state and read the earlier bundle.
  it('comes before the installed launcher begins to take back new pages, and again once it has', async () => {
    holdTime()
    const { updater, events } = await startLauncherWithNewPages(join(root, 'app'), MINUTE)
    running.session.dispose()
    running = startApp(false, updater)
    await expect(updater.checkForUpdates()).resolves.toMatchObject({ status: 'ready', update: { requires: 'reload' } })
    await updater.applyUpdate()
    running.session.start()
    const read = await readUnderWay()

    vi.advanceTimersByTime(MINUTE)
    // Nothing was awaited since the pages failed to report healthy.
    expect(events.map(({ type }) => type)).not.toContain('rollback')
    expect(read.signal.aborted).toBe(true)
    expectNoAccess()
    expect(running.session.state().ended).toBe('updating')
    await expect(read.outcome).resolves.toBe('connection-lost')

    expect(running.session.start()).toBeNull()
    await vi.waitFor(() => expect(events).toContainEqual({ type: 'rollback', from: 2, to: 1, reason: 'not-marked-healthy' }))
    expectNoAccess()
    // The app dismisses the rollback at the end.
    await vi.waitFor(() => expect(events.at(-1)).toEqual({ type: 'status', status: { status: 'idle' } }))
  })

  it('comes with no other event of the launcher', () => {
    running.session.start()
    running.launcher.setStatus({ status: 'checking' })
    running.launcher.setStatus({ status: 'ready', update })
    running.launcher.emit({ type: 'healthy', releaseId: 7 })
    expect(running.session.state().ended).toBeNull()
  })
})
