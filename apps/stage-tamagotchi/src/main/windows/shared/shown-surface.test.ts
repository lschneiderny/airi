import type { FullscreenSurfaceId } from '../../../shared/eventa'
import type { FakeBrowserWindow } from '../../libs/electron/testing/electron-host'
import type { CapturePreview, OpenCapturePreview } from '../../services/airi/window-inspection/captures'

import { Buffer } from 'node:buffer'
import { EventEmitter } from 'node:events'

import { defineInvoke } from '@moeru/eventa'
import { ipcMain } from 'electron'
import { describe, expect, it, onTestFinished, vi } from 'vitest'

import { electronFullscreenExit, electronFullscreenSurfaceChanged, electronMainWindowEnterFullscreen } from '../../../shared/eventa'
import { electronHost, FakeBrowserWindow as FakeWindow } from '../../libs/electron/testing/electron-host'
import { createPageIpc } from '../../libs/electron/testing/window-ipc'
import { InspectionCaptures } from '../../services/airi/window-inspection/captures'
import { setupMainWindow } from '../main'
import { setupWorkspaceWindowManager } from '../workspace'
import { windowIdentityOf } from './identity'

vi.mock('electron', async () => (await import('../../libs/electron/testing/electron-host')).createElectronHost())
vi.mock('std-env', () => ({ isMacOS: false, isLinux: true }))
vi.mock('@electron-toolkit/utils', () => ({ is: { dev: false } }))
vi.mock('@proj-airi/electron-screen-capture/main', () => ({ initScreenCaptureForWindow: () => {} }))
vi.mock('../../../../resources/icon.png?asset', () => ({ default: 'icon.png' }))
vi.mock('../../libs/electron/persistence', () => ({ createConfig: () => ({ setup: () => {}, get: () => ({ windows: [] }), update: () => {} }) }))
vi.mock('../../libs/electron/location', () => ({
  baseUrl: () => 'http://localhost',
  getElectronMainDirname: () => '/main',
  getPreloadPath: () => '/main/preload/index.mjs',
  getRendererRoot: () => '/main/renderer',
  withHashRoute: (_base: string, route: string) => route,
  load: async () => {},
}))
vi.mock('./index', () => ({ protectPrivilegedWindowNavigation: () => {}, setWindowAlwaysOnTop: () => {}, transparentWindowConfig: () => ({}) }))
vi.mock('../main/hide-on-close', () => ({ hideOnClose: () => {} }))
vi.mock('../main/rpc/index.electron', () => ({ setupMainWindowElectronInvokes: async () => {} }))
vi.mock('../settings/rpc/index.electron', () => ({ setupSettingsPageInvokes: () => {}, setupSettingsWindowInvokes: async () => {} }))

const chatWindow = { attachFullscreen: () => () => {}, setMainWindowCovered: () => {} }

const openOf = (role: 'main' | 'workspace') => electronHost().windows.findLast(open => windowIdentityOf(open).role === role)!

async function openMain() {
  await setupMainWindow({
    controlsMenuWindow: { prepare: async () => {} },
    inlayWindow: async () => new FakeWindow(),
    chatWindow,
  } as never)
  return openOf('main')
}

async function openWorkspace() {
  await setupWorkspaceWindowManager({ chatWindow, getMainWindow: () => undefined } as never).open('settings')
  return openOf('workspace')
}

/** A live inspection of a window that hosts the fullscreen mode, and what the page of that window reports. */
async function inspect(open: () => Promise<FakeBrowserWindow>) {
  const window = await open()
  window.show()
  const image = Buffer.alloc(64, 'pixel')
  Object.assign(window.webContents, { capturePage: async () => ({ toPNG: () => image }) })
  const incoming = new EventEmitter()
  window.webContents.send.mockImplementation((channel: string, payload: unknown) => incoming.emit(channel, {}, payload))
  const { context } = createPageIpc(ipcMain, window.webContents, incoming)
  const report = defineInvoke(context, electronFullscreenSurfaceChanged)
  const { id } = windowIdentityOf(window)

  const preview = { show: vi.fn(), close: vi.fn() } satisfies CapturePreview
  const openPreview = vi.fn<OpenCapturePreview>(() => preview)
  const onChange = vi.fn()
  const captures = new InspectionCaptures({ onChange, isOver: () => false, openPreview })
  onTestFinished(() => {
    captures.dispose()
    for (const open of FakeWindow.getAllWindows())
      open.close()
  })

  const row = () => captures.windows().find(listed => listed.id === id)!
  const select = () => {
    captures.select(id, row().page)
    expect(row().selected).toBe(true)
  }
  const request = () => captures.request(id, new AbortController().signal)
  return {
    window,
    captures,
    onChange,
    preview,
    row,
    select,
    request,
    enter: defineInvoke(context, electronMainWindowEnterFullscreen),
    exit: () => defineInvoke(context, electronFullscreenExit)({ reason: 'the user closed it' }),
    show: (surface?: FullscreenSurfaceId) => report({ surface, mounted: surface ? ['settings', surface] : [] }),
    /** Asks for a screenshot and waits for its review. */
    review: async () => {
      openPreview.mockClear()
      const answer = request()
      await vi.waitFor(() => expect(openPreview).toHaveBeenCalledOnce())
      return { answer, approve: () => openPreview.mock.lastCall![1]('approved') }
    },
  }
}

// A switch between surfaces is no navigation, so no event of Electron tells about it, and the URL stays the same.
describe('a surface that the page of a fullscreen host changes without a navigation', () => {
  describe.each([
    { host: 'main', open: openMain, begin: async ({ enter, show }: Awaited<ReturnType<typeof inspect>>) => {
      await enter()
      await show('settings')
    } },
    { host: 'workspace', open: openWorkspace, begin: ({ show }: Awaited<ReturnType<typeof inspect>>) => show('settings') },
  ])('in the $host window', ({ open, begin }) => {
    it('stops an approved transfer between two parts, and takes the selection', async () => {
      const page = await inspect(open)
      await begin(page)
      const { page: developers } = page.row()
      page.select()
      const { answer, approve } = await page.review()
      approve()
      const approved = await answer
      if (!approved.ok)
        throw new Error(`Not approved: ${approved.code}`)
      const url = page.window.webContents.getURL()
      expect(approved.read(16)).toHaveLength(16)
      page.onChange.mockClear()
      await page.show('settings')
      expect(page.onChange).not.toHaveBeenCalled()
      expect(approved.read(16)).toHaveLength(16)

      await page.show('chat')
      expect(page.window.webContents.getURL()).toBe(url)
      expect(approved.read(16)).toBeNull()
      expect(page.captures.lastRequest).toEqual({ state: 'failed', reason: 'interrupted' })
      await expect(page.request()).resolves.toEqual({ ok: false, code: 'capture-not-selected' })
      // A press on the row that Developers listed before does not select the chat.
      page.captures.select(page.row().id, developers)
      expect(page.row().selected).toBe(false)
    })

    it('ends the review that waits, and an approval that comes later counts for nothing', async () => {
      const page = await inspect(open)
      await begin(page)
      page.select()
      const { answer, approve } = await page.review()
      await page.show('chat')
      expect(page.preview.close).toHaveBeenCalledOnce()
      approve()
      await expect(answer).resolves.toEqual({ ok: false, code: 'window-changed' })
    })

    it('takes a selection from after a reload when the page shows the same surface again', async () => {
      const page = await inspect(open)
      await begin(page)
      page.window.webContents.emit('did-navigate')
      page.select()
      await page.show('settings')
      expect(page.row().selected).toBe(false)
    })
  })

  it('takes the selection at each step into the mode of the main window and out of it', async () => {
    const page = await inspect(openMain)
    for (const step of [page.enter, () => page.show('chat'), () => page.show(), page.exit]) {
      page.select()
      await step()
      expect(page.row().selected).toBe(false)
    }
    // Nothing shows a surface any more.
    page.select()
    await page.show('chat')
    await page.exit()
    expect(page.row().selected).toBe(true)
  })
})
