import type { BrowserWindow } from 'electron'

import { Buffer } from 'node:buffer'
import { EventEmitter } from 'node:events'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { goCancelRequest, goClearConfigurations, goGetConfiguration, goOpenRequest, goReadChunk, goSetConfiguration, goTransferKey } from '../../../../shared/eventa/opencode-go'
import { createGoNetworkService } from './index'

type Handler = (input: unknown, options: unknown) => unknown
const boundary = vi.hoisted(() => ({
  root: '',
  handlers: new Map<object, Map<unknown, Handler>>(),
  contexts: new Map<object, object>(),
  appContext: {},
  disposeContext: vi.fn(),
  available: vi.fn(async () => true),
  backend: vi.fn(() => 'gnome_libsecret'),
  encrypt: vi.fn(async (key: string) => Buffer.from(`encrypted:${key}`)),
  decrypt: vi.fn(async (value: Buffer) => ({ result: value.toString().slice(10), shouldReEncrypt: false })),
}))

vi.mock('electron', async () => {
  const host = (await import('../../../libs/electron/testing/electron-host')).createElectronHost()
  host.app.getPath.mockImplementation(() => boundary.root)
  return {
    ...host,
    safeStorage: {
      isAsyncEncryptionAvailable: boundary.available,
      getSelectedStorageBackend: boundary.backend,
      encryptStringAsync: boundary.encrypt,
      decryptStringAsync: boundary.decrypt,
    },
  }
})
vi.mock('node:process', async original => ({
  ...await original<typeof import('node:process')>(),
  platform: 'linux',
}))
// Capture the IPC registration boundary, retaining the production service and
// its real filesystem, validation, cancellation, and response-reader behavior.
vi.mock('@moeru/eventa', async original => ({
  ...await original<typeof import('@moeru/eventa')>(),
  defineInvokeHandler: (context: object, event: unknown, handler: Handler) => {
    boundary.handlers.get(context)!.set(event, handler)
    return () => boundary.handlers.get(context)!.delete(event)
  },
}))
vi.mock('@moeru/eventa/adapters/electron/main', () => ({
  createContext: (_ipc: unknown, window?: object, options?: unknown) => {
    const context = {}
    boundary.handlers.set(context, new Map())
    if (!window) {
      boundary.appContext = context
      return { context, dispose: vi.fn() }
    }
    expect(options).toEqual({ onlySameWindow: true })
    boundary.contexts.set(window, context)
    return { context, dispose: boundary.disposeContext }
  },
}))

function windowFixture() {
  const contents = Object.assign(new EventEmitter(), { mainFrame: {}, isDestroyed: () => false })
  return Object.assign(new EventEmitter(), { webContents: contents, isDestroyed: (): boolean => false })
}
type WindowFixture = ReturnType<typeof windowFixture>

function call(window: WindowFixture, event: unknown, input: unknown, frame = window.webContents.mainFrame): Promise<unknown> {
  const context = boundary.contexts.get(window)!
  return Promise.resolve().then(() => boundary.handlers.get(context)!.get(event)!(input, {
    raw: { ipcMainEvent: { sender: window.webContents, senderFrame: frame } },
  }))
}

describe('openCode Go main service', () => {
  let service: ReturnType<typeof createGoNetworkService>
  let window: WindowFixture
  const fetchMock = vi.fn<typeof fetch>()
  const profile = { providerId: 'opencode-go:custom' }
  const request = { ...profile, requestId: 'request-1', operation: 'models' }

  beforeEach(async () => {
    boundary.root = await mkdtemp(join(tmpdir(), 'airi-go-'))
    boundary.available.mockResolvedValue(true)
    boundary.backend.mockReturnValue('gnome_libsecret')
    boundary.encrypt.mockClear()
    boundary.decrypt.mockClear()
    boundary.contexts.clear()
    boundary.handlers.clear()
    fetchMock.mockReset()
    vi.stubGlobal('fetch', fetchMock)
    service = createGoNetworkService()
    window = windowFixture()
    service.bindWindow(window as BrowserWindow)
  })

  afterEach(async () => {
    await service.dispose()
    await rm(boundary.root, { recursive: true, force: true })
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  async function configure() {
    return call(window, goSetConfiguration, { ...profile, apiKey: '  secret-token-1234  ' })
  }

  it('acknowledges encrypted persistence and returns only masked metadata across restart', async () => {
    expect(await configure()).toEqual({ configured: true, revision: 1, keyPreview: '****1234' })
    expect(boundary.encrypt).toHaveBeenCalledWith('secret-token-1234')
    const disk = await readFile(join(boundary.root, 'opencode-go-v1.json'), 'utf8')
    expect(disk).not.toContain('secret-token')
    await service.dispose()
    service = createGoNetworkService()
    service.bindWindow(window as BrowserWindow)
    expect(await call(window, goGetConfiguration, profile)).toEqual({ configured: true, revision: 1, keyPreview: '****1234' })
    expect(boundary.decrypt).not.toHaveBeenCalled()
    expect(await call(window, goSetConfiguration, { ...profile, apiKey: '  ' })).toEqual({ configured: false, revision: 2, keyPreview: '' })
  })

  /** The transfer of an old key from a window that has no binding. */
  function transfer(apiKey: string) {
    const contents = windowFixture().webContents
    return Promise.resolve().then(() => boundary.handlers.get(boundary.appContext)!.get(goTransferKey)!({ ...profile, apiKey }, {
      raw: { ipcMainEvent: { sender: contents, senderFrame: contents.mainFrame } },
    }))
  }

  it('takes an old key only while it never held one, also from a window without a binding', async () => {
    const configuration = () => call(window, goGetConfiguration, profile)
    expect(await transfer('  ')).toEqual({ revision: 0 })
    expect(await transfer('old-token-1234')).toEqual({ revision: 1 })
    expect(await configuration()).toEqual({ configured: true, revision: 1, keyPreview: '****1234' })

    const saved = call(window, goSetConfiguration, { ...profile, apiKey: 'new-token-5678' })
    expect(await transfer('old-token-1234')).toEqual({ revision: 2 })
    await saved
    expect(await configuration()).toEqual({ configured: true, revision: 2, keyPreview: '****5678' })

    await call(window, goSetConfiguration, { ...profile, apiKey: '' })
    expect(await transfer('old-token-1234')).toEqual({ revision: 3 })
    expect(await configuration()).toEqual({ configured: false, revision: 3, keyPreview: '' })
  })

  // ROOT CAUSE:
  // The window whose transfer failed runs with the raw key. A window that opened after the key store came back transferred
  // the key and cleaned the database, and the next provider change of the first window stored the raw key again.
  it('refuses every transfer after a failed one until the next start, and still saves a key of the user', async () => {
    boundary.available.mockResolvedValueOnce(false)
    await expect(transfer('old-token-1234')).rejects.toThrow('secure operating system')

    await expect(transfer('old-token-1234')).rejects.toThrow('next start')
    expect(await call(window, goGetConfiguration, profile)).toEqual({ configured: false, revision: 0, keyPreview: '' })
    expect(await configure()).toMatchObject({ configured: true, revision: 1 })

    await service.dispose()
    await rm(join(boundary.root, 'opencode-go-v1.json'))
    service = createGoNetworkService()
    expect(await transfer('old-token-1234')).toEqual({ revision: 1 })
  })

  // ROOT CAUSE:
  // Every window waits for the transfer before it opens, and nothing bounded the wait for the key store. A locked one that
  // asked for a password kept the whole app closed.
  it('gives up a transfer when the key store does not answer, and stores nothing when it answers later', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const entered = Promise.withResolvers<void>()
    const unlocked = Promise.withResolvers<Buffer<ArrayBuffer>>()
    boundary.encrypt.mockImplementationOnce(() => {
      entered.resolve()
      return unlocked.promise
    })
    const refused = expect(transfer('old-token-1234')).rejects.toThrow()
    await entered.promise
    await vi.advanceTimersByTimeAsync(5_000)
    await refused

    unlocked.resolve(Buffer.from('late'))
    await expect(transfer('old-token-1234')).rejects.toThrow('next start')
    expect(await call(window, goGetConfiguration, profile)).toEqual({ configured: false, revision: 0, keyPreview: '' })
  })

  it('removes every stored key from disk when all data is deleted', async () => {
    await configure()
    await call(window, goSetConfiguration, { providerId: 'opencode-go:other', apiKey: 'other-token-5678' })

    await call(window, goClearConfigurations, undefined)

    expect(await call(window, goGetConfiguration, profile)).toEqual({ configured: false, revision: 0, keyPreview: '' })
    expect(await call(window, goGetConfiguration, { providerId: 'opencode-go:other' })).toEqual({ configured: false, revision: 0, keyPreview: '' })
    await expect(readFile(join(boundary.root, 'opencode-go-v1.json'), 'utf8')).rejects.toThrow('ENOENT')
  })

  // The window owns its context and other services share it, so a shutdown removes only this service's handlers.
  it('removes its handlers on dispose and leaves the window context alive', async () => {
    const handlers = boundary.handlers.get(boundary.contexts.get(window)!)!
    expect(handlers.size).toBe(6)

    await service.dispose()

    expect(handlers.size).toBe(0)
    expect(boundary.disposeContext).not.toHaveBeenCalled()
  })

  it('refuses insecure storage without changing the stored configuration', async () => {
    boundary.available.mockResolvedValue(false)
    await expect(configure()).rejects.toThrow('secure operating system')
    expect(await call(window, goGetConfiguration, profile)).toEqual({ configured: false, revision: 0, keyPreview: '' })
    expect(boundary.encrypt).not.toHaveBeenCalled()
    boundary.available.mockResolvedValue(true)
    boundary.backend.mockReturnValue('basic_text')
    await expect(configure()).rejects.toThrow('secure operating system')
  })

  it('uses fixed routes and headers, exposes safe metadata, and pulls one chunk per call', async () => {
    await configure()
    const cancel = vi.fn()
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array([1, 2]))
        controller.enqueue(new Uint8Array([3]))
      },
      cancel,
    })
    fetchMock.mockResolvedValue(new Response(stream, { status: 429, headers: {
      'content-type': 'text/event-stream',
      'retry-after': '5',
      'set-cookie': 'sensitive',
    } }))
    expect(await call(window, goOpenRequest, {
      ...request,
      operation: 'chat',
      sessionId: 'conversation-42',
      body: '{"messages":[]}',
    })).toEqual({ status: 429, statusText: '', headers: [['content-type', 'text/event-stream'], ['retry-after', '5']] })
    expect(fetchMock).toHaveBeenCalledWith('https://opencode.ai/inference/go/v1/chat/completions', expect.objectContaining({
      method: 'POST',
      redirect: 'error',
      headers: {
        'Authorization': 'Bearer secret-token-1234',
        'User-Agent': 'Project-AIRI',
        'x-opencode-session': 'conversation-42',
        'Content-Type': 'application/json',
      },
    }))
    expect(await call(window, goReadChunk, { requestId: request.requestId })).toEqual({ done: false, data: new Uint8Array([1, 2]) })
    expect(await call(window, goReadChunk, { requestId: request.requestId })).toEqual({ done: false, data: new Uint8Array([3]) })
    await call(window, goCancelRequest, { requestId: request.requestId })
    expect(cancel).toHaveBeenCalledOnce()
  })

  it('handles completion and sanitizes network failures', async () => {
    await configure()
    fetchMock.mockResolvedValueOnce(new Response(null))
    await call(window, goOpenRequest, request)
    expect(await call(window, goReadChunk, { requestId: request.requestId })).toEqual({ done: true })
    fetchMock.mockRejectedValueOnce(new Error('secret-token upstream diagnostic'))
    await expect(call(window, goOpenRequest, request)).rejects.toThrow('OpenCode Go request failed or was cancelled')
  })

  it('uses a stable validation session separate from explicit conversation sessions', async () => {
    await configure()
    fetchMock.mockImplementation(async () => new Response(null))
    await call(window, goOpenRequest, request)
    await call(window, goReadChunk, { requestId: request.requestId })
    await call(window, goOpenRequest, request)
    const first = fetchMock.mock.calls[0][1]!.headers
    const second = fetchMock.mock.calls[1][1]!.headers
    expect(first).toEqual(second)
    expect(first).toMatchObject({ 'x-opencode-session': expect.stringMatching(/^airi-validation-/) })
  })

  it('rejects concurrent pulls and releases a pending reader on cancellation', async () => {
    await configure()
    fetchMock.mockResolvedValue(new Response(new ReadableStream<Uint8Array>()))
    await call(window, goOpenRequest, request)
    const firstRead = call(window, goReadChunk, { requestId: request.requestId })
    const firstRejected = expect(firstRead).rejects.toThrow('cancelled')
    await expect(call(window, goReadChunk, { requestId: request.requestId })).rejects.toThrow('pending read')
    await call(window, goCancelRequest, { requestId: request.requestId })
    await firstRejected
  })

  it('rejects subframes, arbitrary URL fields, invalid bodies, and cross-window reads', async () => {
    await expect(call(window, goGetConfiguration, profile, {})).rejects.toThrow('not authorized')
    await expect(call(window, goOpenRequest, { ...request, url: 'https://evil.test' })).rejects.toThrow()
    await expect(call(window, goOpenRequest, { ...request, operation: 'chat', body: '[]' })).rejects.toThrow('JSON object')
    await configure()
    fetchMock.mockResolvedValue(new Response('hello'))
    await call(window, goOpenRequest, request)
    const other = windowFixture()
    service.bindWindow(other as BrowserWindow)
    await expect(call(other, goReadChunk, { requestId: request.requestId })).rejects.toThrow('not active')
    await call(other, goCancelRequest, { requestId: request.requestId })
    expect(fetchMock.mock.calls[0][1]!.signal!.aborted).toBe(false)
  })

  it.each(['cancel', 'navigation', 'gone', 'close', 'replace', 'dispose', 'timeout'])('aborts requests on %s', async (reason) => {
    await configure()
    vi.useFakeTimers()
    fetchMock.mockResolvedValue(new Response('hello'))
    await call(window, goOpenRequest, request)
    const signal = fetchMock.mock.calls[0][1]!.signal!
    if (reason === 'cancel')
      await call(window, goCancelRequest, { requestId: request.requestId })
    if (reason === 'navigation')
      window.webContents.emit('did-start-navigation', {}, 'file:///app', false, true)
    if (reason === 'gone')
      window.webContents.emit('render-process-gone')
    if (reason === 'close') {
      // Electron destroys the native window before it emits `closed`.
      vi.spyOn(window, 'isDestroyed').mockReturnValue(true)
      Object.defineProperty(window, 'webContents', {
        get() { throw new TypeError('Object has been destroyed') },
      })
      window.emit('closed')
    }
    if (reason === 'replace')
      await configure()
    if (reason === 'dispose')
      await service.dispose()
    if (reason === 'timeout')
      vi.advanceTimersByTime(120_000)
    expect(signal.aborted).toBe(true)
  })
})
