import type { HostId } from '@proj-airi/stage-shared/host-capabilities'

import type { CaptureFailure } from '../../../../shared/eventa'
import type { InspectionSource } from './endpoint'

import { Buffer } from 'node:buffer'
import { EventEmitter } from 'node:events'
import { mkdirSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'

import { defineInvoke } from '@moeru/eventa'
import { capabilitiesForHost } from '@proj-airi/stage-shared/host-capabilities'
import { ipcMain, powerMonitor } from 'electron'
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'

import { capturePreviewApprove, capturePreviewGet, capturePreviewReject, electronWindowClose } from '../../../../shared/eventa'
import { MAX_CHUNK_BYTES, MAX_IMAGE_BYTES } from '../../../../shared/window-inspection/protocol'
import { runCommand } from '../../../diagnostics/command.test-helper'
import { connectInspection } from '../../../diagnostics/inspection/client'
import { electronHost, FakeBrowserWindow } from '../../../libs/electron/testing/electron-host'
import { createPageIpc } from '../../../libs/electron/testing/window-ipc'
import { openCapturePreview } from '../../../windows/capture-preview'
import { registerWindowRole, windowIdentityOf } from '../../../windows/shared/identity'
import { InspectionSession } from './session'
import { makeSocketTestRoot } from './socket-root.test-helper'

const page = vi.hoisted(() => ({ load: async (_url: string) => {} }))
vi.mock('electron', async () => {
  const { createElectronHost, FakeBrowserWindow } = await import('../../../libs/electron/testing/electron-host')
  /** Has the members that only the review window uses. As in Electron, a second `destroy` throws. */
  class ReviewableWindow extends FakeBrowserWindow {
    loadURL = vi.fn((url: string) => page.load(url))
    setContentProtection = vi.fn()
    destroy = vi.fn(() => {
      if (this.destroyed)
        throw new TypeError('Object has been destroyed')
      this.close()
    })
  }
  return { ...createElectronHost(), BrowserWindow: ReviewableWindow }
})
vi.mock('@ergosphere-it/electron/main', () => ({ activeBundle: { pageUrl: ({ page }: { page: string }) => `http://localhost/${page}`, preloadOf: () => 'preload.js' } }))
vi.mock('../../../../../resources/icon.png?asset', () => ({ default: 'icon.png' }))
const desktop = vi.hoisted(() => ({ host: 'linux-x11' as HostId }))
vi.mock('../../electron/host-capabilities', () => ({
  getCurrentHostCapabilities: () => capabilitiesForHost(desktop.host),
  onHostCapabilitiesChange: () => () => {},
}))

type Role = Parameters<typeof registerWindowRole>[1]

let session: InspectionSession
let profileDir: string
/** The system reports a locked screen. */
let lock: () => void

const pictureOf = (image: Buffer) => ({ toPNG: vi.fn(() => image) })

function openWindow(role: Role) {
  const window = new FakeBrowserWindow()
  registerWindowRole(window, role)
  const { id } = windowIdentityOf(window)
  const capturePage = vi.fn(async () => pictureOf(png(1200, 900)))
  Object.assign(window.webContents, { capturePage })
  return { window, id, capturePage }
}

/** A PNG as far as main reads it: the header with the size. */
function png(width: number, height: number, bytes = 64) {
  const image = Buffer.alloc(bytes)
  Buffer.from('\x89PNG\r\n\x1A\n', 'latin1').copy(image)
  image.writeUInt32BE(width, 16)
  image.writeUInt32BE(height, 20)
  return image
}

/** The review window that is open now, and what its page can ask main. */
function openReview() {
  const window = electronHost().windows.findLast(open => !open.destroyed && windowIdentityOf(open).role === 'capture-preview')
  if (!window)
    return undefined
  const incoming = new EventEmitter()
  window.webContents.send.mockImplementation((channel: string, payload: unknown) => incoming.emit(channel, {}, payload))
  const { context } = createPageIpc(ipcMain, window.webContents, incoming)
  return {
    window,
    get: defineInvoke(context, capturePreviewGet),
    approve: defineInvoke(context, capturePreviewApprove),
    reject: defineInvoke(context, capturePreviewReject),
    close: defineInvoke(context, electronWindowClose),
  }
}

/** Asks for a screenshot as main itself will do it for a client. */
function request(id: number, client = new AbortController()) {
  const answer = session.captures!.request(id, client.signal)
  return { client, answer, code: answer.then(reply => reply.ok ? 'approved' : reply.code) }
}

/** Makes the system refuse once to close `window`, and watches what its page loads from now on. */
function failToClose(window: FakeBrowserWindow) {
  page.load = vi.fn(async () => {})
  window.destroy.mockImplementationOnce(() => {
    throw new Error('unavailable')
  })
}

const waiting = () => session.state().captureRequest
const listed = () => session.state().captureWindows
/** Selects a window as a press on its current row does. */
const select = (id: number) => session.captures?.select(id, listed().find(window => window.id === id)?.page ?? 0)
const selected = () => listed().filter(window => window.selected).map(({ id }) => id)

/** A session with one selected window. */
function startWithWindow() {
  const target = openWindow('chat')
  session.start()
  select(target.id)
  return target
}

/** The same, with the review of its screenshot open. */
async function startWithReview() {
  const target = startWithWindow()
  return { target, ...await reviewOf(target.id) }
}

/** Asks for a screenshot and waits until its review shows it. */
async function reviewOf(id: number) {
  const { client, answer, code } = request(id)
  const review = await vi.waitFor(() => openReview() ?? expect.fail('No review is open'))
  review.window.emit('ready-to-show')
  await review.get()
  return { client, answer, code, review }
}

/** The program that asked, with an image that the user approved. It stands for the transfer that a client will ask for. */
async function startWithApproval() {
  const { answer, review, ...started } = await startWithReview()
  void review.approve()
  const approved = await answer
  if (!approved.ok)
    throw new Error(`Not approved: ${approved.code}`)
  return { ...started, review, approved }
}

beforeEach(() => {
  desktop.host = 'linux-x11'
  page.load = async () => {}
  const root = makeSocketTestRoot()
  profileDir = join(root, 'profile')
  mkdirSync(profileDir, { mode: 0o700 })
  mkdirSync(join(root, 'run'), { mode: 0o700 })
  // A client asks only for the status and for screenshots here.
  const source = {
    app: () => ({ build: { version: '2026.12.0', releaseId: 7, commit: 'unavailable', electron: '43.8.13' }, os: 'linux', displayBackend: 'linux-x11', stageMode: 'window' }),
  } as InspectionSource
  session = new InspectionSession({
    profileDir,
    socketBase: () => join(root, 'run'),
    source,
    screenLock: {
      locked: () => false,
      onChange: (listener) => {
        lock = () => listener(true)
        return () => {}
      },
    },
    openPreview: openCapturePreview,
  })
  onTestFinished(() => {
    vi.useRealTimers()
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
    expect(listed()).toEqual([{ id: chat.id, role: 'chat', page: expect.any(Number), visibility: 'shown', selected: false }])

    registerWindowRole(unnamed, 'widget')
    const settings = openWindow('settings')
    settings.window.hide()
    expect(listed()).toMatchObject([{ role: 'chat' }, { role: 'widget' }, { id: settings.id, role: 'settings', visibility: 'hidden' }])
  })

  it('start unselected in every session', () => {
    const { id } = openWindow('chat')
    session.start()
    select(id)
    expect(selected()).toEqual([id])
    // A second start keeps the session that runs.
    session.start()
    expect(selected()).toEqual([id])

    const earlier = session.captures
    const [row] = listed()
    session.end('stopped')
    expect(listed()).toEqual([])
    earlier?.select(id, row!.page)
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
    select(chat.id)
    select(stage.id)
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
    select(id)
    leave(window)
    expect(listed()).toEqual([{ id, role: 'chat', page: expect.any(Number), visibility, selected: true }])
    session.captures?.deselect(id)
    select(id)
    expect(selected()).toEqual([])
  })

  // Developers takes such a window as shown, so that the user is not locked out. A screenshot needs more.
  it.each<{ says: string, visibility: 'hidden' | 'minimized', say: (window: FakeBrowserWindow) => void }>([
    { says: 'that it is minimized', visibility: 'minimized', say: window => window.isMinimized.mockReturnValue(true) },
    { says: 'nothing about its visibility', visibility: 'hidden', say: window => window.isVisible.mockImplementation(() => {
      throw new Error('unavailable')
    }) },
  ])('cannot be selected or captured on Wayland when Electron says $says', async ({ visibility, say }) => {
    desktop.host = 'linux-wayland'
    const { window, id, capturePage } = openWindow('chat')
    const { window: later, id: laterId, capturePage: captureLater } = openWindow('stage')
    say(window)
    session.start()
    select(id)
    select(laterId)
    expect(listed()).toEqual([{ id, role: 'chat', page: expect.any(Number), visibility, selected: false }, { id: laterId, role: 'stage', page: expect.any(Number), visibility: 'shown', selected: true }])

    say(later)
    await expect(request(laterId).code).resolves.toBe('capture-unavailable')
    expect(capturePage).not.toHaveBeenCalled()
    expect(captureLater).not.toHaveBeenCalled()
  })

  it.each<{ event: string, replace: (window: FakeBrowserWindow) => void }>([
    { event: 'went to another page of the app', replace: window => window.webContents.emit('did-navigate-in-page', {}, 'http://localhost/#/other', true) },
    { event: 'reloaded', replace: window => window.webContents.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false }) },
    { event: 'crashed', replace: window => window.webContents.emit('render-process-gone', {}, { reason: 'crashed' }) },
    { event: 'is in another session', replace: () => {
      session.end('stopped')
      session.start()
    } },
  ])('ignore a press on the row of a page that since $event', ({ replace }) => {
    const { window, id } = openWindow('chat')
    session.start()
    const [row] = listed()
    replace(window)
    session.captures?.select(id, row!.page)
    expect(selected()).toEqual([])
    select(id)
    expect(selected()).toEqual([id])
  })

  it('leave no page selected that crashed before', () => {
    const { window, id } = openWindow('chat')
    session.start()
    const [row] = listed()
    window.webContents.isCrashed.mockReturnValue(true)
    session.captures?.select(id, row!.page)
    window.webContents.isCrashed.mockReturnValue(false)
    expect(selected()).toEqual([])
  })
})

describe('an approved screenshot', () => {
  it('goes to the program that asked, byte for byte and once', async () => {
    const target = startWithWindow()
    const image = png(1200, 900, 40)
    image.fill('pixel', 24)
    target.capturePage.mockResolvedValue(pictureOf(image))
    const { answer, review } = await reviewOf(target.id)
    expect(Buffer.from((await review.get()).image).equals(image)).toBe(true)
    void review.approve()
    const approved = await answer
    expect(approved).toMatchObject({ ok: true, window: target.id, width: 1200, height: 900, bytes: image.length })
    expect(review.window.destroyed).toBe(true)
    if (!approved.ok)
      return

    // The transfer is not over, so nobody else can ask.
    const first = approved.read(25)!
    await expect(request(target.id).code).resolves.toBe('capture-busy')
    const received: Buffer[] = [Buffer.from(first)]
    // A part keeps no other memory alive, and a write to that memory changes nothing that comes later.
    expect(first.buffer.byteLength).toBe(25)
    new Uint8Array(first.buffer).fill(0)
    received.push(approved.read(25)!)
    expect(Buffer.concat(received).equals(image)).toBe(true)
    expect(approved.read(25)).toBeNull()

    // The next image needs a decision of its own.
    const next = await reviewOf(target.id)
    expect(next.review.window.destroyed).toBe(false)
    expect(approved.read(25)).toBeNull()
  })

  it.each<{ event: string, lose: (target: FakeBrowserWindow) => void }>([
    { event: 'the time of the session is over', lose: () => vi.setSystemTime(Date.now() + 15 * 60_000) },
    { event: 'its window hides', lose: (window) => {
      window.visible = false
    } },
    { event: 'Electron calls its window minimized', lose: window => window.isMinimized.mockReturnValue(true) },
  ])('stops when $event, before any event says so', async ({ lose }) => {
    desktop.host = 'linux-wayland'
    vi.useFakeTimers({ toFake: ['Date'] })
    const { target, approved } = await startWithApproval()
    expect(approved.read(16)).toHaveLength(16)
    lose(target.window)
    expect(approved.read(16)).toBeNull()
  })
})

describe('the transfer of an approved screenshot', () => {
  it.each<{ when: string, pass: (ms: number) => void }>([
    { when: 'its timer runs', pass: ms => void vi.advanceTimersByTime(ms) },
    { when: 'its timer is late', pass: ms => void vi.setSystemTime(Date.now() + ms) },
  ])('ends 30 seconds after the last part, when $when', async ({ pass }) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const target = startWithWindow()
    const { answer } = request(target.id)
    await vi.advanceTimersByTimeAsync(0)
    const review = openReview()!
    review.window.emit('ready-to-show')
    await review.get()
    // The time of the review does not count for the transfer.
    vi.advanceTimersByTime(59_000)
    void review.approve()
    const approved = await answer
    if (!approved.ok)
      throw new Error(`Not approved: ${approved.code}`)

    for (let part = 0; part < 3; part++) {
      pass(29_999)
      expect(approved.read(16)).toHaveLength(16)
    }
    pass(30_000)
    expect(approved.read(16)).toBeNull()
    expect(waiting()).toEqual({ state: 'failed', reason: 'interrupted' })
    // The session takes the next request.
    void request(target.id)
    await vi.advanceTimersByTimeAsync(0)
    expect(openReview()).toBeDefined()
  })
})

describe('a screenshot that a program asks for over the socket', () => {
  /** Two parts and some bytes, so that a part in the wrong place shows. */
  const image = png(1200, 900, 2 * MAX_CHUNK_BYTES + 100)
  for (let index = 24; index < image.length; index++)
    image[index] = index % 251

  let target: ReturnType<typeof startWithWindow>
  beforeEach(() => {
    target = startWithWindow()
    target.capturePage.mockResolvedValue(pictureOf(image))
  })

  async function connect() {
    const client = await connectInspection(profileDir)
    onTestFinished(() => client.close())
    return client
  }

  /** The review of the image that `client` asks for. `approve` gives the reply with the name of the image. */
  async function reviewFor(client: Awaited<ReturnType<typeof connect>>) {
    const answer = client.call('requestCapture', { window: target.id })
    const review = await vi.waitFor(() => openReview() ?? expect.fail('No review is open'))
    review.window.emit('ready-to-show')
    await review.get()
    return { review, answer, approve: async () => {
      void review.approve()
      const reply = await answer
      return reply.ok ? reply : expect.fail(`Not approved: ${reply.code}`)
    } }
  }

  it('reaches only the connection that asked, in order, once and byte for byte', async () => {
    const [asker, other] = [await connect(), await connect()]
    const { approve } = await reviewFor(asker)
    await expect(other.call('requestCapture', { window: target.id })).resolves.toEqual({ ok: false, code: 'capture-busy' })
    const reply = await approve()
    expect(reply).toEqual({ ok: true, capture: expect.any(String), window: target.id, width: 1200, height: 900, bytes: image.length })
    const { capture } = reply

    const ended = { ok: false, code: 'capture-ended' }
    const outOfOrder = { ok: false, code: 'capture-out-of-order' }
    await expect(other.call('readCaptureChunk', { capture, offset: 0 })).resolves.toEqual(ended)
    await expect(asker.call('readCaptureChunk', { capture: '0'.repeat(32), offset: 0 })).resolves.toEqual(ended)
    await expect(asker.call('readCaptureChunk', { capture, offset: 1 })).resolves.toEqual(outOfOrder)

    const part = (from: number, to: number) => ({ ok: true, offset: from, data: image.subarray(from, to).toString('base64'), next: to === image.length ? null : to })
    await expect(asker.call('readCaptureChunk', { capture, offset: 0 })).resolves.toEqual(part(0, 8_192))
    await expect(asker.call('readCaptureChunk', { capture, offset: 0 })).resolves.toEqual(outOfOrder)
    await expect(other.call('readCaptureChunk', { capture, offset: 8_192 })).resolves.toEqual(ended)
    await expect(asker.call('readCaptureChunk', { capture, offset: 8_192 })).resolves.toEqual(part(8_192, 16_384))
    await expect(asker.call('readCaptureChunk', { capture, offset: 16_384 })).resolves.toEqual(part(16_384, 16_484))
    for (const offset of [0, 16_384])
      await expect(asker.call('readCaptureChunk', { capture, offset })).resolves.toEqual(ended)
    expect(waiting()).toBeNull()
  })

  it('goes when the program asks for other things and takes no part for 30 seconds', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const client = await connect()
    const { approve } = await reviewFor(client)
    const { capture } = await approve()
    for (const ms of [20_000, 9_999]) {
      vi.advanceTimersByTime(ms)
      await expect(client.call('status', {})).resolves.toMatchObject({ ok: true })
      await expect(client.call('readCaptureChunk', { capture, offset: 5 })).resolves.toMatchObject({ code: 'capture-out-of-order' })
    }
    vi.advanceTimersByTime(1)
    expect(waiting()).toEqual({ state: 'failed', reason: 'interrupted' })
    await expect(client.call('readCaptureChunk', { capture, offset: 0 })).resolves.toEqual({ ok: false, code: 'capture-ended' })
    void client.call('requestCapture', { window: target.id }).catch(() => {})
    await vi.waitFor(() => expect(openReview()).toBeDefined())
  })

  it('ends with the connection, also during the transfer, and the next program can ask', async () => {
    const leaving = await connect()
    const { approve } = await reviewFor(leaving)
    const { capture } = await approve()
    await leaving.call('readCaptureChunk', { capture, offset: 0 })
    leaving.close()
    await vi.waitFor(() => expect(waiting()).toEqual({ state: 'failed', reason: 'interrupted' }))

    const next = await connect()
    await expect(next.call('readCaptureChunk', { capture, offset: 8_192 })).resolves.toEqual({ ok: false, code: 'capture-ended' })
    const { answer, review } = await reviewFor(next)
    void review.reject()
    await expect(answer).resolves.toEqual({ ok: false, code: 'capture-rejected' })
    expect(selected()).toEqual([target.id])
  })

  it('takes the review away when the program leaves before the decision', async () => {
    const client = await connect()
    const { answer, review } = await reviewFor(client)
    client.close()
    await expect(answer).rejects.toMatchObject({ code: 'connection-lost' })
    await vi.waitFor(() => expect(review.window.destroyed).toBe(true))
  })

  it.each<{ event: string, lose: (target: FakeBrowserWindow) => void, outcome: object }>([
    { event: 'the window hides', lose: window => window.hide(), outcome: { value: { ok: false, code: 'capture-ended' } } },
    { event: 'the user stops the session', lose: () => session.end('stopped'), outcome: { reason: expect.objectContaining({ code: 'connection-lost' }) } },
  ])('sends no further part after $event', async ({ lose, outcome }) => {
    const client = await connect()
    const { approve } = await reviewFor(client)
    const { capture } = await approve()
    await client.call('readCaptureChunk', { capture, offset: 0 })
    lose(target.window)
    const [read] = await Promise.allSettled([client.call('readCaptureChunk', { capture, offset: 8_192 })])
    expect(read).toMatchObject(outcome)
  })

  it('is the file that airi-diagnostics saves, up to 16 MiB', async () => {
    const largest = png(9000, 9000, MAX_IMAGE_BYTES)
    for (let index = 24; index < largest.length; index++)
      largest[index] = index % 251
    target.capturePage.mockResolvedValue(pictureOf(largest))
    const output = join(profileDir, '..', 'shot.png')
    const command = runCommand(['capture', '--window', String(target.id), '--output', output, '--profile', profileDir, '--json'])
    const review = await vi.waitFor(() => openReview() ?? expect.fail('No review is open'))
    review.window.emit('ready-to-show')
    expect(Buffer.from((await review.get()).image).equals(largest)).toBe(true)
    void review.approve()
    const { code, stdout } = await command
    expect(JSON.parse(stdout)).toMatchObject({ capture: { window: target.id, width: 9000, height: 9000, bytes: MAX_IMAGE_BYTES }, errors: [] })
    expect(code).toBe(0)
    expect(readFileSync(output).equals(largest)).toBe(true)
  })
})

describe('the decision about a screenshot', () => {
  it.each<{ first: 'approve' | 'reject', then: 'approve' | 'reject', code: string }>([
    { first: 'approve', then: 'reject', code: 'approved' },
    { first: 'reject', then: 'approve', code: 'capture-rejected' },
    { first: 'approve', then: 'approve', code: 'approved' },
  ])('is the first answer, when $then follows $first at once', async ({ first, then, code }) => {
    const { target, review, ...asked } = await startWithReview()
    void review[first]()
    void review[then]()
    await expect(asked.code).resolves.toBe(code)
    session.captures?.clear()

    // A late answer of the closed review decides nothing about the next image.
    select(target.id)
    const next = await reviewOf(target.id)
    void review.approve()
    void review.reject()
    expect(next.review.window.destroyed).toBe(false)
    void next.review.reject()
    await expect(next.code).resolves.toBe('capture-rejected')
  })

  it('comes from the main frame of the open review alone', async () => {
    const { target, code, review } = await startWithReview()
    const fromSubframe = { emit: (channel: string, event: object, payload: unknown) => ipcMain.emit(channel, { ...event, senderFrame: {} }, payload) } as EventEmitter
    const inside = createPageIpc(fromSubframe, review.window.webContents, new EventEmitter())
    const other = createPageIpc(ipcMain, target.window.webContents, new EventEmitter())
    for (const { context } of [inside, other]) {
      for (const call of [capturePreviewApprove, capturePreviewReject])
        void defineInvoke(context, call)().catch(() => {})
      void defineInvoke(context, capturePreviewGet)().catch(() => {})
    }
    await expect(review.get()).resolves.toMatchObject({ window: target.id })
    expect(review.window.destroyed).toBe(false)
    expect(JSON.stringify(target.window.webContents.send.mock.calls)).not.toContain('capture-preview')
    void review.reject()
    await expect(code).resolves.toBe('capture-rejected')
  })

  it('is no approval while the user cannot see the image', async () => {
    desktop.host = 'linux-wayland'
    const target = startWithWindow()
    const { code } = request(target.id)
    const review = await vi.waitFor(() => openReview() ?? expect.fail('No review is open'))
    // The page did not get the image, and then its window does not show.
    review.window.emit('ready-to-show')
    await expect(review.approve()).rejects.toThrow()
    await review.get()
    review.window.hide()
    await expect(review.approve()).rejects.toThrow()
    expect(review.window.destroyed).toBe(false)

    review.window.show()
    review.window.isMinimized.mockReturnValueOnce(true)
    await expect(review.approve()).rejects.toThrow()
    void review.approve()
    await expect(code).resolves.toBe('approved')
  })

  it('is no approval of a page that reloaded and did not get the image again', async () => {
    const { code, review } = await startWithReview()
    review.window.webContents.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false })
    await expect(review.approve()).rejects.toThrow()
    // The old page can still ask until the new one takes its place.
    await review.get()
    review.window.webContents.emit('did-navigate')
    await expect(review.approve()).rejects.toThrow()
    expect(review.window.destroyed).toBe(false)

    await review.get()
    void review.approve()
    await expect(code).resolves.toBe('approved')
  })

  it.each<{ late: string, afterMs: number, code: string }>([
    { late: 'the minute of the review', afterMs: 60_000, code: 'capture-timeout' },
    { late: 'the time of the session', afterMs: 15 * 60_000, code: 'capture-not-selected' },
  ])('is no approval after $late, also when its timer is late', async ({ afterMs, code }) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const target = startWithWindow()
    const asked = request(target.id)
    await vi.advanceTimersByTimeAsync(0)
    const review = openReview()!
    review.window.emit('ready-to-show')
    await review.get()
    vi.setSystemTime(Date.now() + afterMs)
    void review.approve()
    await expect(asked.code).resolves.toBe(code)
    expect(review.window.destroyed).toBe(true)
  })

  it.each<{ event: string, leave: (window: FakeBrowserWindow) => void }>([
    { event: 'hid', leave: (window) => {
      window.visible = false
    } },
    { event: 'Electron calls minimized', leave: window => window.isMinimized.mockReturnValue(true) },
  ])('is no approval of a window that $event before its event arrives', async ({ leave }) => {
    desktop.host = 'linux-wayland'
    const { target, code, review } = await startWithReview()
    leave(target.window)
    void review.approve()
    await expect(code).resolves.toBe('capture-unavailable')
  })
})

describe('what Developers shows about a request', () => {
  it('is the review that waits, which the user can bring to the front without an answer', async () => {
    const { target, code, review } = await startWithReview()
    const { expiresAtMs } = await review.get()
    expect(waiting()).toEqual({ state: 'review', window: target.id, role: 'chat', expiresAtMs })
    expect(review.window.focus).not.toHaveBeenCalled()
    session.captures?.showReview()
    expect(review.window.focused).toBe(true)
    expect(review.window.destroyed).toBe(false)

    void review.reject()
    await expect(code).resolves.toBe('capture-rejected')
    expect(waiting()).toBeNull()
    session.captures?.showReview()
    expect(openReview()).toBeUndefined()
  })

  it('is a failure until the next request, and nothing about an image that the user approved', async () => {
    const { target } = await startWithReview()
    target.window.hide()
    expect(waiting()).toEqual({ state: 'failed', reason: 'window-hidden' })
    target.window.show()
    // A refusal at once shows nothing new, so a program cannot fill Developers with notices.
    await expect(request(1_000_000).code).resolves.toBe('window-not-found')
    expect(waiting()).toEqual({ state: 'failed', reason: 'window-hidden' })

    const changed = vi.fn()
    session.onChange(changed)
    const { review, answer } = await reviewOf(target.id)
    expect(waiting()).toMatchObject({ state: 'review' })
    await vi.waitFor(() => expect(changed).toHaveBeenCalled())
    changed.mockClear()
    void review.approve()
    await answer
    expect(waiting()).toBeNull()
    await vi.waitFor(() => expect(changed).toHaveBeenCalled())
  })
})

describe('a request for a screenshot', () => {
  it('shows the exact image to the user alone, without a change of either focus', async () => {
    const { target, code, review } = await startWithReview()
    expect(target.capturePage.mock.calls).toEqual([[{ x: 0, y: 0, width: 0, height: 0 }, { stayHidden: true }]])
    review.window.emit('ready-to-show')
    expect(review.window.visible).toBe(true)
    for (const window of [target.window, review.window]) {
      expect(window.focus).not.toHaveBeenCalled()
      expect(window.hide).not.toHaveBeenCalled()
    }
    expect(target.window.showInactive).not.toHaveBeenCalled()

    const shown = await review.get()
    expect(shown).toMatchObject({ window: target.id, role: 'chat', width: 1200, height: 900 })
    expect(Buffer.from(shown.image).equals(png(1200, 900))).toBe(true)
    expect(shown.expiresAtMs - Date.now()).toBeLessThanOrEqual(60_000)
    // The review is no window that a program can ask for.
    expect(listed().map(({ id }) => id)).toEqual([target.id])

    await expect(request(target.id).code).resolves.toBe('capture-busy')
    void review.reject()
    await expect(code).resolves.toBe('capture-rejected')
    expect(review.window.destroyed).toBe(true)
    expect(selected()).toEqual([target.id])

    void request(target.id)
    await vi.waitFor(() => expect(openReview()).toBeDefined())
  })

  it.each<{ target: string, code: string, ask: () => number }>([
    { target: 'a window that is not selected', code: 'capture-not-selected', ask: () => openWindow('stage').id },
    { target: 'a hidden window', code: 'capture-unavailable', ask: () => {
      const { window, id } = openWindow('stage')
      select(id)
      window.hide()
      return id
    } },
    { target: 'a minimized window', code: 'capture-unavailable', ask: () => {
      const { window, id } = openWindow('stage')
      select(id)
      window.minimize()
      return id
    } },
    { target: 'a window that is never captured', code: 'capture-unavailable', ask: () => openWindow('desktop-overlay').id },
    { target: 'the review of a screenshot', code: 'window-not-found', ask: () => openWindow('capture-preview').id },
    { target: 'the review of a screenshot after it closed', code: 'window-not-found', ask: () => {
      const { window, id } = openWindow('capture-preview')
      window.close()
      return id
    } },
    { target: 'a closed window', code: 'window-closed', ask: () => {
      const { window, id } = openWindow('stage')
      select(id)
      window.close()
      return id
    } },
    { target: 'a number that no window had', code: 'window-not-found', ask: () => 1_000_000 },
  ])('is refused for $target', async ({ code, ask }) => {
    session.start()
    const id = ask()
    const windows = electronHost().windows.length
    await expect(request(id).code).resolves.toBe(code)
    expect(electronHost().windows).toHaveLength(windows)
  })

  type Started = Pick<Awaited<ReturnType<typeof startWithReview>>, 'target' | 'client'>
  /** `failure` is what Developers tells the user, who knows what they did themselves. */
  const losses: { event: string, code: string, failure: CaptureFailure | null, lose: (started: Started) => void }[] = [
    { event: 'the user removes the window', code: 'capture-not-selected', failure: null, lose: ({ target }) => session.captures?.deselect(target.id) },
    { event: 'the user clears the selection', code: 'capture-not-selected', failure: null, lose: () => session.captures?.clear() },
    { event: 'the window hides', code: 'capture-unavailable', failure: 'window-hidden', lose: ({ target }) => target.window.hide() },
    { event: 'the window is minimized', code: 'capture-unavailable', failure: 'window-hidden', lose: ({ target }) => target.window.minimize() },
    { event: 'the page navigates', code: 'window-changed', failure: 'window-changed', lose: ({ target }) => target.window.webContents.emit('did-navigate') },
    { event: 'the page crashes', code: 'window-changed', failure: 'window-changed', lose: ({ target }) => target.window.webContents.emit('render-process-gone', {}, { reason: 'crashed' }) },
    { event: 'the window closes', code: 'window-closed', failure: 'window-changed', lose: ({ target }) => target.window.close() },
    { event: 'the client leaves', code: 'capture-failed', failure: 'requester-left', lose: ({ client }) => client.abort() },
    { event: 'the user stops the session', code: 'capture-not-selected', failure: null, lose: () => session.end('stopped') },
    { event: 'the screen locks', code: 'capture-not-selected', failure: null, lose: () => lock() },
    { event: 'the system suspends', code: 'capture-not-selected', failure: null, lose: () => powerMonitor.emit('suspend') },
    { event: 'an update leaves the bundle', code: 'capture-not-selected', failure: null, lose: () => session.end('updating') },
    { event: '"Delete all data" begins', code: 'capture-not-selected', failure: null, lose: () => session.end('data-deleted') },
    { event: 'the app quits', code: 'capture-not-selected', failure: null, lose: () => session.dispose() },
  ]

  it.each(losses)('ends at once and closes its review when $event', async ({ code, failure, lose }) => {
    const started = await startWithReview()
    lose(started)
    expect(started.review.window.destroyed).toBe(true)
    await expect(started.code).resolves.toBe(code)
    expect(waiting()).toEqual(failure && { state: 'failed', reason: failure })
  })

  it.each(losses)('encodes and shows no picture that comes after $event', async ({ code, lose }) => {
    const target = startWithWindow()
    const picture = pictureOf(png(1200, 900))
    const taken = Promise.withResolvers<typeof picture>()
    target.capturePage.mockReturnValue(taken.promise)
    const { client, code: answer } = request(target.id)
    lose({ target, client })
    await expect(answer).resolves.toBe(code)
    taken.resolve(picture)
    await taken.promise
    expect(picture.toPNG).not.toHaveBeenCalled()
    expect(openReview()).toBeUndefined()
  })

  it('shows no picture of a window that Wayland minimized without an event', async () => {
    desktop.host = 'linux-wayland'
    const target = startWithWindow()
    const picture = pictureOf(png(1200, 900))
    target.capturePage.mockImplementation(async () => {
      target.window.isMinimized.mockReturnValue(true)
      return picture
    })
    await expect(request(target.id).code).resolves.toBe('capture-unavailable')
    expect(picture.toPNG).not.toHaveBeenCalled()
    expect(openReview()).toBeUndefined()
  })

  it.each(losses)('hands over nothing more of an approved image after $event', async ({ failure, lose }) => {
    const { approved, ...started } = await startWithApproval()
    expect(approved.read(16)).toHaveLength(16)
    lose(started)
    expect(approved.read(16)).toBeNull()
    // The program has a part of the image, so nothing may say that AIRI sent none.
    expect(waiting()).toEqual(failure && { state: 'failed', reason: 'interrupted' })
  })

  it.each<{ event: string, code: string, end: (review: NonNullable<ReturnType<typeof openReview>>) => void }>([
    { event: 'its title bar closes it', code: 'capture-rejected', end: review => void review.close() },
    { event: 'the desktop closes it', code: 'capture-rejected', end: review => review.window.close() },
    { event: 'its page crashes', code: 'capture-failed', end: review => review.window.webContents.emit('render-process-gone') },
  ])('ends with $code when the review is open and $event', async ({ code, end }) => {
    const started = await startWithReview()
    end(started.review)
    await expect(started.code).resolves.toBe(code)
    expect(started.review.window.destroyed).toBe(true)
  })

  it.each<{ decide: 'approve' | 'reject', code: string }>([
    { decide: 'approve', code: 'approved' },
    { decide: 'reject', code: 'capture-rejected' },
  ])('ends with $code when the system cannot close the review', async ({ decide, code: decided }) => {
    const { code, review } = await startWithReview()
    failToClose(review.window)
    void review[decide]()
    await expect(code).resolves.toBe(decided)
    expect(waiting()).toBeNull()

    // The window is still there, without the image and out of sight.
    expect(review.window.visible).toBe(false)
    expect(page.load).toHaveBeenLastCalledWith('about:blank')
    for (const ask of [review.get, review.approve, review.reject])
      await expect(ask()).rejects.toThrow()
  })

  it('hands over and shows nothing when the system cannot close a review that is still opening', async () => {
    const { id } = startWithWindow()
    const { client, code } = request(id)
    const review = await vi.waitFor(() => openReview() ?? expect.fail('No review is open'))
    failToClose(review.window)
    const underWay = review.get()
    client.abort()
    await expect(code).resolves.toBe('capture-failed')
    expect((await underWay).image).toHaveLength(0)
    review.window.emit('ready-to-show')
    expect(review.window.visible).toBe(false)
  })

  it('ends when the page of the review does not load', async () => {
    page.load = () => Promise.reject(new Error('ERR_FAILED'))
    const { id } = startWithWindow()
    await expect(request(id).code).resolves.toBe('capture-failed')
    expect(windowIdentityOf(electronHost().lastWindow()).role).toBe('capture-preview')
    expect(openReview()).toBeUndefined()
  })

  it('gives the user a minute from the moment the image is there', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const target = startWithWindow()
    const taken = Promise.withResolvers<ReturnType<typeof pictureOf>>()
    target.capturePage.mockReturnValue(taken.promise)
    const { code } = request(target.id)
    vi.advanceTimersByTime(9_000)
    taken.resolve(pictureOf(png(1200, 900)))
    await vi.advanceTimersByTimeAsync(0)
    const review = openReview()!
    vi.advanceTimersByTime(59_999)
    expect(review.window.destroyed).toBe(false)
    vi.advanceTimersByTime(1)
    expect(review.window.destroyed).toBe(true)
    await expect(code).resolves.toBe('capture-timeout')
    expect(waiting()).toEqual({ state: 'failed', reason: 'timeout' })
  })

  it('does not wait for a picture that never comes', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const target = startWithWindow()
    target.capturePage.mockReturnValue(new Promise(() => {}))
    const { code } = request(target.id)
    vi.advanceTimersByTime(10_000)
    await expect(code).resolves.toBe('capture-failed')
  })

  it('takes no picture for a client that has already left', async () => {
    const target = startWithWindow()
    const client = new AbortController()
    client.abort()
    await expect(request(target.id, client).code).resolves.toBe('capture-failed')
    expect(target.capturePage).not.toHaveBeenCalled()
  })

  it.each<{ event: string, failure: CaptureFailure, end: (client: AbortController) => void, settle: 'resolve' | 'reject' }>([
    { event: 'its time is over', failure: 'failed', end: () => vi.advanceTimersByTime(10_000), settle: 'resolve' },
    { event: 'its client left', failure: 'requester-left', end: client => client.abort(), settle: 'reject' },
  ])('ends when $event, and the next one waits until the system is done with the picture', async ({ failure, end, settle }) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const target = startWithWindow()
    const picture = pictureOf(png(1200, 900))
    const taken = Promise.withResolvers<typeof picture>()
    target.capturePage.mockReturnValueOnce(taken.promise)
    const { client, code } = request(target.id)
    end(client)
    await expect(code).resolves.toBe('capture-failed')
    await expect(request(target.id).code).resolves.toBe('capture-busy')
    expect(waiting()).toEqual({ state: 'failed', reason: failure })
    expect(target.capturePage).toHaveBeenCalledOnce()

    if (settle === 'resolve')
      taken.resolve(picture)
    else
      taken.reject(new Error('Current display surface not available for capture'))
    await vi.advanceTimersByTimeAsync(0)
    expect(picture.toPNG).not.toHaveBeenCalled()
    expect(openReview()).toBeUndefined()

    const own = png(200, 100)
    target.capturePage.mockResolvedValue(pictureOf(own))
    void request(target.id)
    await vi.advanceTimersByTimeAsync(0)
    expect(target.capturePage).toHaveBeenCalledTimes(2)
    expect(Buffer.from((await openReview()!.get()).image).equals(own)).toBe(true)
  })

  it.each<{ picture: string, take: () => Promise<ReturnType<typeof pictureOf>>, code: string, failure: CaptureFailure }>([
    { picture: 'the system refuses it', take: () => Promise.reject(new Error('Current display surface not available for capture')), code: 'capture-failed', failure: 'failed' },
    { picture: 'it is empty', take: async () => pictureOf(Buffer.alloc(0)), code: 'capture-failed', failure: 'failed' },
    { picture: 'it is one byte over 16 MiB', take: async () => pictureOf(png(9000, 9000, MAX_IMAGE_BYTES + 1)), code: 'capture-too-large', failure: 'too-large' },
  ])('shows no picture when $picture', async ({ take, code, failure }) => {
    const target = startWithWindow()
    target.capturePage.mockImplementation(take)
    await expect(request(target.id).code).resolves.toBe(code)
    expect(waiting()).toEqual({ state: 'failed', reason: failure })
    expect(openReview()).toBeUndefined()
  })

  it('shows a picture of exactly 16 MiB', async () => {
    const target = startWithWindow()
    target.capturePage.mockResolvedValue(pictureOf(png(9000, 9000, MAX_IMAGE_BYTES)))
    void request(target.id)
    await vi.waitFor(() => expect(openReview()).toBeDefined())
  })
})
