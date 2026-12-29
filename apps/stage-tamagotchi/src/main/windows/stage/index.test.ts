import { createContext, defineInvoke } from '@moeru/eventa'
import { app, BrowserWindow } from 'electron'
import { expect, it, vi } from 'vitest'

import { electronStageRelaunch } from '../../../shared/eventa'
import { AppExit } from '../../app/exit'
import { createStageStateBroadcast, defaultStageConfig, setupWindowStageInvokes } from './index'

const ipc = vi.hoisted(() => ({ context: undefined as unknown }))

vi.mock('electron', async () => {
  const host = (await import('../../libs/electron/testing/electron-host')).createElectronHost()
  return { ...host, app: Object.assign(host.app, { relaunch: vi.fn(), quit: vi.fn(), exit: vi.fn() }), autoUpdater: {}, dialog: {}, shell: {} }
})
vi.mock('@electron-toolkit/utils', () => ({ is: { dev: false } }))
vi.mock('@proj-airi/electron-screen-capture/main', () => ({ initScreenCaptureForWindow: () => {} }))
vi.mock('../../../../resources/icon.png?asset', () => ({ default: 'icon.png' }))
vi.mock('../main/rpc/index.electron', () => ({ setupMainWindowElectronInvokes: async () => {} }))
vi.mock('../../libs/electron/window-context', () => ({ createWindowContext: () => ({ context: ipc.context }) }))

// ROOT CAUSE:
// The relaunch ended the process with `app.exit()`, which emits no `before-quit`. Window history that waited for the disk,
// and a Delete all data that was under way, never finished.
it('relaunches one app, and only after the shutdown has finished', async () => {
  const context = createContext()
  ipc.context = context
  const shutdown = Promise.withResolvers<boolean>()
  const ended = Promise.withResolvers<void>()
  // The guard as `main/index.ts` wires it. Electron ends the process when nothing holds a quit.
  const guard: AppExit = new AppExit({
    shutdown: () => shutdown.promise,
    finish: () => app.quit(),
    timeoutMs: 5000,
    setTimeout: () => () => {},
  })
  vi.mocked(app.quit).mockImplementation(() => {
    if (guard.beforeQuit())
      ended.resolve()
  })
  const window = new BrowserWindow()
  setupWindowStageInvokes({
    window,
    config: { get: () => defaultStageConfig, update: () => {} },
    running: 'window',
    broadcast: createStageStateBroadcast(),
  })
  const relaunch = defineInvoke(context, electronStageRelaunch)

  await relaunch()
  await relaunch()
  expect(app.exit).not.toHaveBeenCalled()
  expect(guard.exiting).toBe(true)

  shutdown.resolve(true)
  await ended.promise
  // Electron starts one app for each call.
  expect(app.relaunch).toHaveBeenCalledOnce()
  window.close()
})
