import type { HostId } from '@proj-airi/stage-shared/host-capabilities'

import type { InspectionSource } from './endpoint'

import { mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'

import { capabilitiesForHost } from '@proj-airi/stage-shared/host-capabilities'
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'

import { FakeBrowserWindow } from '../../../libs/electron/testing/electron-host'
import { registerWindowRole, windowIdentityOf } from '../../../windows/shared/identity'
import { InspectionSession } from './session'
import { makeSocketTestRoot } from './socket-root.test-helper'

vi.mock('electron', async () => (await import('../../../libs/electron/testing/electron-host')).createElectronHost())
const desktop = vi.hoisted(() => ({ host: 'linux-x11' as HostId }))
vi.mock('../../electron/host-capabilities', () => ({
  getCurrentHostCapabilities: () => capabilitiesForHost(desktop.host),
  onHostCapabilitiesChange: () => () => {},
}))

type Role = Parameters<typeof registerWindowRole>[1]

let session: InspectionSession

function openWindow(role: Role) {
  const window = new FakeBrowserWindow()
  registerWindowRole(window, role)
  return { window, id: windowIdentityOf(window).id }
}

const listed = () => session.state().captureWindows
const selected = () => listed().filter(window => window.selected).map(({ id }) => id)

beforeEach(() => {
  desktop.host = 'linux-x11'
  const root = makeSocketTestRoot()
  mkdirSync(join(root, 'profile'), { mode: 0o700 })
  mkdirSync(join(root, 'run'), { mode: 0o700 })
  // No client connects here, so nothing asks the source.
  const source = {} as InspectionSource
  session = new InspectionSession({
    profileDir: join(root, 'profile'),
    socketBase: () => join(root, 'run'),
    source,
    screenLock: { locked: () => false, onChange: () => () => {} },
  })
  onTestFinished(() => {
    session.dispose()
    for (const window of FakeBrowserWindow.getAllWindows())
      window.close()
    rmSync(root, { recursive: true, force: true })
  })
})

describe('the windows for screenshots', () => {
  it('are named by role and number alone, without those that are never captured', () => {
    const chat = openWindow('chat')
    openWindow('capture-preview')
    openWindow('desktop-overlay')
    openWindow('beat-sync')
    const unnamed = new FakeBrowserWindow()
    expect(listed()).toEqual([])
    session.start()
    expect(listed()).toEqual([{ id: chat.id, role: 'chat', visibility: 'shown', selected: false }])

    registerWindowRole(unnamed, 'widget')
    const settings = openWindow('settings')
    settings.window.hide()
    expect(listed()).toMatchObject([{ role: 'chat' }, { role: 'widget' }, { id: settings.id, role: 'settings', visibility: 'hidden' }])
  })

  it('start unselected in every session', () => {
    const { id } = openWindow('chat')
    session.start()
    session.captures?.select(id)
    expect(selected()).toEqual([id])
    // A second start keeps the session that runs.
    session.start()
    expect(selected()).toEqual([id])

    const earlier = session.captures
    session.end('stopped')
    expect(listed()).toEqual([])
    earlier?.select(id)
    session.start()
    expect(selected()).toEqual([])
  })

  it.each<{ event: string, change: (window: FakeBrowserWindow) => void }>([
    { event: 'goes to another page of the app', change: window => window.webContents.emit('did-navigate-in-page', {}, 'http://localhost/#/other', true) },
    { event: 'reloads', change: window => window.webContents.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false }) },
    { event: 'crashes', change: window => window.webContents.emit('render-process-gone', {}, { reason: 'crashed' }) },
    { event: 'closes', change: window => window.close() },
  ])('lose the selection of one that $event, and keep the others', async ({ change }) => {
    const [chat, stage] = [openWindow('chat'), openWindow('stage')]
    session.start()
    session.captures?.select(chat.id)
    session.captures?.select(stage.id)
    const changed = vi.fn()
    session.onChange(changed)
    await vi.waitFor(() => expect(changed).toHaveBeenCalledOnce())

    change(chat.window)
    expect(selected()).toEqual([stage.id])
    await vi.waitFor(() => expect(changed).toHaveBeenCalledTimes(2))
  })

  it.each<{ visibility: 'hidden' | 'minimized', leave: (window: FakeBrowserWindow) => void }>([
    { visibility: 'hidden', leave: window => window.hide() },
    { visibility: 'minimized', leave: window => window.minimize() },
  ])('cannot be selected while $visibility, but can be removed', ({ visibility, leave }) => {
    const { window, id } = openWindow('chat')
    session.start()
    session.captures?.select(id)
    leave(window)
    expect(listed()).toEqual([{ id, role: 'chat', visibility, selected: true }])
    session.captures?.deselect(id)
    session.captures?.select(id)
    expect(selected()).toEqual([])
  })

  it('can be selected on Wayland whatever Electron says about a minimized window', () => {
    desktop.host = 'linux-wayland'
    const { window, id } = openWindow('chat')
    window.isMinimized.mockReturnValue(true)
    session.start()
    session.captures?.select(id)
    expect(listed()).toEqual([{ id, role: 'chat', visibility: 'shown', selected: true }])
  })

  it('leave no page selected that crashed before', () => {
    const { window, id } = openWindow('chat')
    session.start()
    window.webContents.isCrashed.mockReturnValue(true)
    session.captures?.select(id)
    window.webContents.isCrashed.mockReturnValue(false)
    expect(selected()).toEqual([])
  })
})
