import type { UnixSocketConnection } from '@moeru/eventa/adapters/unix-socket'

import type { AuthenticateReply, InspectionReply } from '../../../../shared/window-inspection/protocol'
import type { InspectedWindows, InspectionSource } from './endpoint'

import process from 'node:process'

import { Buffer } from 'node:buffer'
import { once } from 'node:events'
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmdirSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { createConnection, createServer, Server, Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { inspect } from 'node:util'

import { defineInvoke, defineInvokeHandler } from '@moeru/eventa'
import { createContext } from '@moeru/eventa/adapters/unix-socket'
import { capabilitiesForHost } from '@proj-airi/stage-shared/host-capabilities'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { inspectionAuthenticate, inspectionCallEvent } from '../../../../shared/eventa/window-inspection'
import { MAX_FRAME_BYTES, parseInspectionReply } from '../../../../shared/window-inspection/protocol'
import { connectInspection } from '../../../diagnostics/inspection/client'
import { WindowHistorySession } from '../window-history/session'
import { InspectionEndpoint } from './endpoint'
import { inspectionSocketBase, removeInspectionLeftovers } from './files'

vi.mock('@ergosphere-it/electron/main', () => ({ activeBundle: { version: '2026.12.0', releaseId: 7 } }))
/**
 * The ACLs of macOS, by path. `made` is what a new file or folder inherits, by the start of its name. The functions
 * return and fail like those of Apple's Libc: `NULL` with ENOENT without an ACL, and -1 after the last entry.
 */
const mac = vi.hoisted(() => ({
  platform: 'linux' as NodeJS.Platform,
  reads: 0,
  open: 0,
  acls: new Map<string, { kind: 'allow' | 'deny', rights: number }[]>(),
  made: new Map<string, { kind: 'allow' | 'deny', rights: number }[]>(),
  unreadable: '',
  /** The `f_flags` that `statfs` gives below `folder`, or `null` when it fails. Elsewhere, they are those of an APFS volume. */
  volume: { folder: '', flags: null as number | null },
}))
vi.mock('node:process', async (importOriginal) => {
  const actual = await importOriginal<{ default: NodeJS.Process }>()
  return { ...actual, default: Object.create(actual.default, { platform: { get: () => mac.platform } }) }
})
vi.mock('node:module', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:module')>()
  let errno = 0
  const fail = <Result>(code: number, result: Result): Result => {
    errno = code
    return result
  }
  interface Acl { entries: { kind: 'allow' | 'deny', rights: number }[], next: number }
  const functions = {
    acl_get_link_np: (path: string, type: number): Acl | null => {
      mac.reads++
      if (type !== 0x100)
        return fail(22, null)
      if (mac.unreadable && path.startsWith(mac.unreadable))
        return fail(13, null)
      const name = path.slice(path.lastIndexOf('/') + 1)
      const entries = mac.acls.get(path) ?? [...mac.made].find(([start]) => name.startsWith(start))?.[1]
      if (!entries)
        return fail(2, null)
      mac.open++
      return { entries, next: 0 }
    },
    acl_get_entry: (acl: Acl, id: number, entry: unknown[]): number => {
      acl.next = id === 0 ? 1 : acl.next + 1
      const found = acl.entries[acl.next - 1]
      if (!found)
        return fail(22, -1)
      entry[0] = found
      return 0
    },
    acl_get_tag_type: (entry: Acl['entries'][number], tag: number[]): number => {
      tag[0] = entry.kind === 'allow' ? 1 : 2
      return 0
    },
    acl_get_permset_mask_np: (entry: Acl['entries'][number], mask: number[]): number => {
      mask[0] = entry.rights
      return 0
    },
    acl_free: (): number => {
      mac.open--
      return 0
    },
    // The `struct statfs` with 64-bit inodes of `sys/mount.h`. On Intel, the plain name fills an older one.
    [process.arch === 'arm64' ? 'statfs' : 'statfs$INODE64']: (path: string, buffer: Buffer): number => {
      const flags = mac.volume.folder && path.startsWith(mac.volume.folder) ? mac.volume.flags : 0x04809000
      if (flags === null)
        return fail(5, -1)
      buffer.fill(0xFF, 0, 2168)
      buffer.writeUInt32LE(flags, 64)
      return 0
    },
  }
  const koffi = {
    load: () => ({ func: (declaration: string) => functions[/([\w$]+)(?:\(|$)/.exec(declaration)![1] as keyof typeof functions] }),
    errno: () => errno,
  }
  const createRequire = (from: string | URL) => (name: string) => name === 'koffi' ? koffi : actual.createRequire(from)(name)
  return { ...actual, createRequire }
})
// The real file system, in which a test can step in when AIRI resolves, makes, or removes a folder, or renames a file.
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>()
  const realpathSync = Object.assign(vi.fn(actual.realpathSync), { native: vi.fn(actual.realpathSync.native) })
  return { ...actual, realpathSync, mkdirSync: vi.fn(actual.mkdirSync), rmdirSync: vi.fn(actual.rmdirSync), renameSync: vi.fn(actual.renameSync), writeFileSync: vi.fn(actual.writeFileSync) }
})
vi.mock('~build/git', () => ({ sha: '03b70720d603b70720d603b70720d603b70720d6' }))
vi.mock('../../electron/host-capabilities', () => ({ getCurrentHostCapabilities: () => capabilitiesForHost('linux-wayland') }))

type InspectedWindow = InspectedWindows['windows'][number]

const SESSION_MS = 15 * 60_000

let root: string
let profileDir: string
let runtimeDir: string
let discoveryPath: string
const endpoints: InspectionEndpoint[] = []
const connections: UnixSocketConnection[] = []

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'airi-inspection-')))
  profileDir = join(root, 'profile')
  runtimeDir = join(root, 'run')
  discoveryPath = join(profileDir, 'window-inspection.json')
  mkdirSync(profileDir, { mode: 0o700 })
  mkdirSync(runtimeDir, { mode: 0o700 })
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  for (const endpoint of endpoints.splice(0))
    endpoint.close()
  for (const connection of connections.splice(0))
    connection.dispose()
  rmSync(root, { recursive: true, force: true })
})

/** Timers and the clock stand still. The sockets are real. */
const holdTime = () => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })

function windowOf(id: number, changes: Partial<InspectedWindow> = {}): InspectedWindow {
  return {
    id,
    role: 'settings',
    visible: true,
    focused: false,
    minimized: false,
    maximized: false,
    fullscreen: false,
    alwaysOnTop: 'unavailable',
    responsive: true,
    load: 'loaded',
    size: { width: 800, height: 600 },
    position: 'unavailable',
    destination: 'developers',
    dialogs: [],
    ...changes,
  }
}

function open(source: Partial<InspectionSource> = {}, options: { socketBase?: string, profileDir?: string } = {}): InspectionEndpoint {
  const app = new WindowHistorySession({ stageMode: 'window' })
  const endpoint = InspectionEndpoint.open({
    profileDir,
    socketBase: runtimeDir,
    expiresAtMs: Date.now() + SESSION_MS,
    source: {
      app: () => app.context(),
      windows: () => ({ windows: [], displays: 'unavailable', externalStage: 'stopped' }),
      layout: async () => ({ ok: false, code: 'layout-unavailable' }),
      ...source,
    },
    onEnd: () => {},
    ...options,
  })
  endpoints.push(endpoint)
  return endpoint
}

const readDiscovery = () => JSON.parse(readFileSync(discoveryPath, 'utf8')) as { protocol: number, session: string, secret: string, socket: string, expiresAt: string }

/** A client that sends what the test says, and not what `airi-diagnostics` would. */
async function connectRaw() {
  const { session, secret, socket: path } = readDiscovery()
  const socket = createConnection({ path })
  const closed = new Promise<void>(resolve => socket.once('close', () => resolve()))
  socket.on('error', () => {})
  await once(socket, 'connect')
  const connection = createContext(socket)
  connections.push(connection)
  const authenticate = defineInvoke(connection.context, inspectionAuthenticate)
  return { socket, closed, context: connection.context, credential: { protocol: 1, session, secret }, authenticate }
}

async function connectAuthenticated() {
  const client = await connectRaw()
  await expect(client.authenticate(client.credential)).resolves.toMatchObject({ ok: true })
  return client
}

/** The frame of an unary Eventa request. */
function frame(invokeId: string, event: { id: string }, content: unknown): string {
  return `${JSON.stringify({ deliveryId: `d-${invokeId}`, hopsRemaining: 1, eventa: { id: event.id, type: 'event', body: { invokeId, content } } })}\n`
}

describe('an authorized session', () => {
  it('answers a client of the same user with the running build, and nobody before and after it', async () => {
    await expect(connectInspection(profileDir)).rejects.toMatchObject({ code: 'no-session' })

    const endpoint = open()
    const { expiresAt } = readDiscovery()
    const client = await connectInspection(profileDir)
    await expect(client.call('status', {})).resolves.toEqual({
      ok: true,
      session: endpoint.session,
      expiresAt,
      capture: false,
      build: { version: '2026.12.0', releaseId: 7, commit: '03b70720d603b70720d603b70720d603b70720d6', electron: expect.any(String) },
      os: 'linux',
      displayBackend: 'linux-wayland',
      stageMode: 'window',
    })

    endpoint.close()
    await expect(client.call('status', {})).rejects.toMatchObject({ code: 'connection-lost' })
    await expect(connectInspection(profileDir)).rejects.toMatchObject({ code: 'no-session' })
  })

  it('listens on a private socket only, and leaves no file behind', () => {
    const endpoint = open()
    const { secret, socket } = readDiscovery()
    expect(lstatSync(discoveryPath).mode & 0o777).toBe(0o600)
    expect(dirname(dirname(socket))).toBe(runtimeDir)
    expect(lstatSync(dirname(socket)).mode & 0o777).toBe(0o700)
    expect(lstatSync(socket).mode & 0o777).toBe(0o600)
    expect(readdirSync(profileDir)).toEqual(['window-inspection.json'])
    expect(process.getActiveResourcesInfo()).toContain('PipeWrap')
    expect(process.getActiveResourcesInfo()).not.toContain('TCPServerWrap')
    expect(inspect(endpoint, { depth: 9, showHidden: true })).not.toContain(secret)

    endpoint.close()
    expect(readdirSync(profileDir)).toEqual([])
    expect(readdirSync(runtimeDir)).toEqual([])
  })

  it('keeps the discovery file until the socket folder is gone, so that a cleanup finds what a crash leaves', () => {
    const endpoint = open()
    let left: string[] = []
    vi.mocked(rmdirSync).mockImplementationOnce((path) => {
      left = readdirSync(profileDir)
      rmSync(path, { recursive: true })
    })
    endpoint.close()
    expect(left).toEqual(['window-inspection.json'])
    expect(readdirSync(profileDir)).toEqual([])
    expect(readdirSync(runtimeDir)).toEqual([])
  })

  it('ends at its deadline, also for a client that is connected', async () => {
    holdTime()
    open()
    const { closed } = await connectAuthenticated()

    vi.advanceTimersByTime(29_000)
    vi.setSystemTime(Date.now() + SESSION_MS)
    // The timer of the session has not run yet, as after a suspend.
    await expect(connectInspection(profileDir)).rejects.toMatchObject({ code: 'session-expired' })
    createConnection({ path: readDiscovery().socket }).on('error', () => {})
    await closed
    expect(readdirSync(profileDir)).toEqual([])
    expect(readdirSync(runtimeDir)).toEqual([])
  })

  it('keeps its file and its earlier end when a renewal cannot publish the later one', async () => {
    holdTime()
    const endpoint = open()
    const published = readDiscovery()
    vi.mocked(renameSync).mockImplementationOnce(() => {
      throw new Error('EIO')
    })
    expect(() => endpoint.renew(Date.now() + 2 * SESSION_MS)).toThrow('profile-not-private')
    expect(readdirSync(profileDir)).toEqual(['window-inspection.json'])
    expect(readDiscovery()).toEqual(published)
    const client = await connectInspection(profileDir)
    await expect(client.call('status', {})).resolves.toMatchObject({ expiresAt: published.expiresAt })

    vi.advanceTimersByTime(SESSION_MS)
    expect(readdirSync(profileDir)).toEqual([])
    expect(readdirSync(runtimeDir)).toEqual([])
  })

  it('closes by itself when nobody asks', () => {
    holdTime()
    open()
    vi.advanceTimersByTime(SESSION_MS)
    expect(readdirSync(profileDir)).toEqual([])
    expect(readdirSync(runtimeDir)).toEqual([])
  })
})

describe('authentication', () => {
  it.each([
    { name: 'a wrong secret', change: { secret: 'A'.repeat(43) }, reply: { ok: false, code: 'unauthorized' } },
    { name: 'another session', change: { session: '0'.repeat(32) }, reply: { ok: false, code: 'unauthorized' } },
    { name: 'no secret', change: { secret: undefined }, reply: { ok: false, code: 'invalid-request' } },
    { name: 'a secret of another length', change: { secret: 'A' }, reply: { ok: false, code: 'invalid-request' } },
    { name: 'an unknown member', change: { path: '/etc' }, reply: { ok: false, code: 'invalid-request' } },
    { name: 'another protocol, before it reads the rest', change: { protocol: 2, session: 5, more: true }, reply: { ok: false, code: 'unsupported-protocol', encountered: 2, supported: [1] } },
  ])('refuses $name and ends the connection', async ({ change, reply }) => {
    open()
    const { authenticate, closed, credential } = await connectRaw()
    await expect(authenticate({ ...credential, ...change })).resolves.toEqual(reply)
    await closed
  })

  it('refuses the credential of an earlier session', async () => {
    open()
    const earlier = readDiscovery()
    endpoints.at(-1)!.close()
    open()
    const { authenticate } = await connectRaw()
    await expect(authenticate({ protocol: 1, session: earlier.session, secret: earlier.secret })).resolves.toEqual({ ok: false, code: 'unauthorized' })
  })

  it('answers no call before it, and gives a client three seconds', async () => {
    holdTime()
    open()
    const { closed, context } = await connectRaw()
    const early = defineInvoke(context, inspectionCallEvent('status'))({})
    const outcome = expect(early).rejects.toThrow()
    // A second client proves that AIRI has read what the first one sent.
    await connectAuthenticated()
    vi.advanceTimersByTime(2_999)
    await connectAuthenticated()
    vi.advanceTimersByTime(1)
    await closed
    await outcome
  })
})

describe('a request that AIRI reads after its deadline, before the timer runs', () => {
  beforeEach(holdTime)

  it('does not authenticate', async () => {
    open()
    const { authenticate, closed, credential } = await connectRaw()
    vi.setSystemTime(Date.now() + 3_000)
    await expect(authenticate(credential)).rejects.toThrow()
    await closed
  })

  it('does not reach a source after 30 seconds without a call', async () => {
    const layout = vi.fn(async (): Promise<InspectionReply<'layout'>> => ({ ok: false, code: 'layout-unavailable' }))
    open({ layout })
    const { closed, context } = await connectAuthenticated()
    vi.setSystemTime(Date.now() + 30_000)
    await expect(defineInvoke(context, inspectionCallEvent('layout'))({ window: 1 })).rejects.toThrow()
    await closed
    expect(layout).not.toHaveBeenCalled()
  })

  it.each([
    { name: 'a second call', request: {} },
    { name: 'an invalid request', request: { selector: 'body' } },
  ])('gets no reply to $name when the session is over', async ({ request }) => {
    const layout = vi.fn(() => new Promise<InspectionReply<'layout'>>(() => {}))
    open({ layout })
    const { closed, context } = await connectAuthenticated()
    defineInvoke(context, inspectionCallEvent('layout'))({ window: 1 }).catch(() => {})
    await vi.waitFor(() => expect(layout).toHaveBeenCalled())
    vi.setSystemTime(Date.now() + SESSION_MS)
    await expect(defineInvoke(context, inspectionCallEvent('status'))(request)).rejects.toThrow()
    await closed
    expect(readdirSync(profileDir)).toEqual([])
  })
})

describe('the limits of a connection', () => {
  it('serves four clients and takes a new one when one leaves', async () => {
    open()
    const clients = await Promise.all(Array.from({ length: 4 }, connectAuthenticated))
    await expect(connectInspection(profileDir)).rejects.toMatchObject({ code: 'connection-lost' })

    clients[0]!.socket.destroy()
    await vi.waitFor(async () => (await connectInspection(profileDir)).close())
  })

  it('ends after 30 seconds without a call, but not during one', async () => {
    holdTime()
    let answer = (_reply: InspectionReply<'layout'>) => {}
    const asked = vi.fn(() => new Promise<InspectionReply<'layout'>>(resolve => answer = resolve))
    open({ layout: asked })
    const { closed, context } = await connectAuthenticated()

    const layout = defineInvoke(context, inspectionCallEvent('layout'))({ window: 1 })
    await vi.waitFor(() => expect(asked).toHaveBeenCalled())
    vi.advanceTimersByTime(60_000)
    answer({ ok: false, code: 'layout-timeout' })
    await expect(layout).resolves.toEqual({ ok: false, code: 'layout-timeout' })

    vi.advanceTimersByTime(29_999)
    await expect(defineInvoke(context, inspectionCallEvent('status'))({})).resolves.toMatchObject({ ok: true })
    vi.advanceTimersByTime(30_000)
    await closed
  })

  it('refuses a second call while one is under way', async () => {
    const asked = vi.fn(() => new Promise<InspectionReply<'layout'>>(() => {}))
    open({ layout: asked })
    const { context } = await connectAuthenticated()
    defineInvoke(context, inspectionCallEvent('layout'))({ window: 1 }).catch(() => {})
    await expect(defineInvoke(context, inspectionCallEvent('status'))({})).resolves.toEqual({ ok: false, code: 'busy' })
    expect(asked).toHaveBeenCalledTimes(1)
  })

  it.each([
    { name: 'a frame that is too long', bytes: () => 'x'.repeat(2 * MAX_FRAME_BYTES + 1) },
    { name: 'a frame that is no JSON', bytes: () => '{\n' },
    { name: 'a request with an unknown member', bytes: () => frame('a', inspectionCallEvent('layout').sendEvent, { window: 1, selector: 'body' }) },
    { name: 'a streamed request', bytes: () => frame('a', inspectionCallEvent('status').sendEvent, {}).replace('"content"', '"isReqStream":true,"content"') },
  ])('ends after $name', async ({ bytes }) => {
    const layout = vi.fn<InspectionSource['layout']>()
    open({ layout })
    const { closed, socket } = await connectAuthenticated()
    socket.write(bytes())
    await closed
    expect(layout).not.toHaveBeenCalled()
  })

  it('answers nothing after it refused a request, neither the call under way nor one that it had already read', async () => {
    // It ends in the same turn as the refusal, before the connection closes.
    const layout = vi.fn(async (): Promise<InspectionReply<'layout'>> => ({ ok: false, code: 'layout-timeout' }))
    const windows = vi.fn((): InspectedWindows => ({ windows: [], displays: 'unavailable', externalStage: 'stopped' }))
    open({ layout, windows })
    const { closed, socket } = await connectAuthenticated()
    let received = ''
    socket.on('data', (chunk) => {
      received += chunk.toString()
    })
    socket.write([
      frame('under-way', inspectionCallEvent('layout').sendEvent, { window: 1 }),
      frame('refused', inspectionCallEvent('status').sendEvent, { selector: 'body' }),
      frame('late', inspectionCallEvent('windows').sendEvent, { after: null }),
    ].join(''))
    await closed
    expect(layout).toHaveBeenCalledTimes(1)
    expect(windows).not.toHaveBeenCalled()
    expect(received.trim().split('\n').map(line => JSON.parse(line).eventa.body)).toEqual([{ invokeId: 'refused', content: { ok: false, code: 'invalid-request' } }])
  })

  it('gives up a client that does not read its replies, and still answers others', async () => {
    const windows = Array.from({ length: 200 }, (_, index) => windowOf(index + 1))
    open({ windows: () => ({ windows, displays: 'unavailable', externalStage: 'stopped' }) })
    const { credential } = await connectRaw()
    const slow = new Socket()
    slow.on('error', () => {})
    slow.connect({ path: readDiscovery().socket })
    await once(slow, 'connect')
    slow.pause()
    slow.write(frame('auth', inspectionAuthenticate.sendEvent, credential))
    for (let count = 0; count < 5_000 && !slow.destroyed; count++) {
      slow.write(frame(String(count), inspectionCallEvent('windows').sendEvent, { after: null }))
      await new Promise(resolve => setImmediate(resolve))
    }
    expect(slow.destroyed).toBe(true)
    const client = await connectInspection(profileDir)
    await expect(client.windows()).resolves.toMatchObject({ ok: true })
    client.close()
  })
})

describe('reads', () => {
  it('sends a long window list in pages that fit in a frame, without the preview of a screenshot', async () => {
    const position = { x: -123456.78901234567, y: -123456.78901234567 }
    const windows = Array.from({ length: 300 }, (_, index) => windowOf(index + 1, { position }))
    const preview = windowOf(301, { role: 'capture-preview', destination: 'unavailable', dialogs: 'unavailable' })
    const rectangle = { ...position, width: 123456.78901234567, height: 123456.78901234567 }
    const displays = Array.from({ length: 16 }, (_, index) => ({ id: index + 1, bounds: rectangle, workArea: rectangle, scale: 1.3333333333333333 }))
    open({ windows: () => ({ windows: [preview, ...windows.toReversed()], displays, externalStage: 'running' }) })

    const client = await connectInspection(profileDir)
    await expect(client.windows()).resolves.toEqual({ ok: true, windows, displays, externalStage: 'running', next: null })
    client.close()

    const { context, socket } = await connectAuthenticated()
    let received = ''
    socket.on('data', (chunk) => {
      received += chunk.toString()
    })
    await expect(defineInvoke(context, inspectionCallEvent('windows'))({ after: null })).resolves.toMatchObject({ next: expect.any(Number) })
    expect(received.length).toBeGreaterThan(MAX_FRAME_BYTES / 2)
    expect(received.length).toBeLessThanOrEqual(MAX_FRAME_BYTES)
  })

  it('reserves the capture calls and says that this release has none', async () => {
    open()
    const client = await connectInspection(profileDir)
    await expect(client.call('requestCapture', { window: 1 })).resolves.toEqual({ ok: false, code: 'capture-unsupported' })
    await expect(client.call('readCaptureChunk', { capture: '0'.repeat(32), offset: 0 })).resolves.toEqual({ ok: false, code: 'capture-unsupported' })
    client.close()
  })

  it('allows 8 KiB of an image in one chunk, and not one byte more', () => {
    const chunkOf = (bytes: number) => parseInspectionReply('readCaptureChunk', { ok: true, offset: 0, data: Buffer.alloc(bytes).toString('base64'), next: null })
    expect(chunkOf(8_192)).not.toBeNull()
    expect(chunkOf(8_193)).toBeNull()
  })

  it('sends neither an error nor a fact outside the protocol', async () => {
    open({
      windows: () => ({ windows: [
        { ...windowOf(1), title: 'violet-heron' } as InspectedWindow,
        { ...windowOf(2), title: 'violet-heron'.repeat(2_000) } as InspectedWindow,
        windowOf(3),
      ], displays: 'unavailable', externalStage: 'stopped' }),
      layout: async () => { throw new Error('violet-heron') },
    })
    const { context, socket } = await connectAuthenticated()
    let received = ''
    socket.on('data', (chunk) => {
      received += chunk.toString()
    })
    await expect(defineInvoke(context, inspectionCallEvent('windows'))({ after: null })).resolves.toEqual({ ok: false, code: 'internal-error' })
    // A window that is too long for a page does not end the list either.
    await expect(defineInvoke(context, inspectionCallEvent('windows'))({ after: 1 })).resolves.toEqual({ ok: false, code: 'internal-error' })
    await expect(defineInvoke(context, inspectionCallEvent('layout'))({ window: 1 })).resolves.toEqual({ ok: false, code: 'internal-error' })
    expect(received).toContain('internal-error')
    expect(received).not.toContain('violet-heron')
  })

  it('aborts a read under way in the call that ends the session, and its late answer reaches nobody', async () => {
    let signal: AbortSignal | undefined
    let answer = (_reply: InspectionReply<'layout'>) => {}
    const endpoint = open({
      layout: (_window, aborted) => {
        signal = aborted
        return new Promise(resolve => answer = resolve)
      },
    })
    const client = await connectInspection(profileDir)
    const outcome = expect(client.call('layout', { window: 1 })).rejects.toMatchObject({ code: 'connection-lost' })
    await vi.waitFor(() => expect(signal).toBeDefined())
    expect(signal!.aborted).toBe(false)
    endpoint.close()
    expect(signal!.aborted).toBe(true)
    answer({ ok: false, code: 'layout-timeout' })
    await outcome
  })
})

describe('a start that would not be private', () => {
  const expectNoSession = () => {
    expect(existsSync(discoveryPath)).toBe(false)
    expect(existsSync(runtimeDir) ? readdirSync(runtimeDir) : []).toEqual([])
  }

  it('refuses a runtime directory that is missing, shared, a link, or too deep', () => {
    expect(() => open({}, { socketBase: join(root, 'missing') })).toThrow('no-runtime-directory')
    symlinkSync(runtimeDir, join(root, 'link'))
    expect(() => open({}, { socketBase: join(root, 'link') })).toThrow('runtime-directory-not-private')
    const deep = join(root, 'd'.repeat(100))
    mkdirSync(deep, { mode: 0o700 })
    expect(() => open({}, { socketBase: deep })).toThrow('socket-path-too-long')
    expect(readdirSync(deep)).toEqual([])
    chmodSync(runtimeDir, 0o750)
    expect(() => open()).toThrow('runtime-directory-not-private')
    expectNoSession()
  })

  it('closes the socket again when the discovery file cannot be written', () => {
    expect(() => open({}, { profileDir: join(root, 'missing') })).toThrow('profile-not-private')
    expectNoSession()
  })

  it('leaves a folder alone that already has the name of its socket folder', () => {
    let taken = ''
    vi.mocked(mkdirSync).mockImplementationOnce((path, options) => {
      taken = String(path)
      mkdirSync(taken, options)
      writeFileSync(join(taken, 's'), 'kept')
      return mkdirSync(taken, options)
    })
    expect(() => open()).toThrow('no-runtime-directory')
    expect(readFileSync(join(taken, 's'), 'utf8')).toBe('kept')
    expect(readdirSync(profileDir)).toEqual([])
  })

  it.each([{ who: 'its group', mode: 0o770 }, { who: 'everyone', mode: 0o707 }])('refuses a profile in which $who can replace files', ({ mode }) => {
    chmodSync(profileDir, mode)
    expect(() => open()).toThrow('profile-not-private')
    expect(readdirSync(profileDir)).toEqual([])
    expectNoSession()
  })

  it('refuses a profile and a runtime directory below a folder in which others can replace them', () => {
    const shared = join(root, 'shared')
    const inside = join(shared, 'between', 'private')
    mkdirSync(inside, { recursive: true, mode: 0o700 })
    chmodSync(shared, 0o777)
    symlinkSync(shared, join(root, 'alias'))
    for (const path of [inside, join(root, 'alias', 'between', 'private')]) {
      expect(() => open({}, { profileDir: path })).toThrow('profile-not-private')
      expect(() => open({}, { socketBase: path })).toThrow('runtime-directory-not-private')
    }
    expect(readdirSync(inside)).toEqual([])
    expectNoSession()

    // In a folder such as `/tmp`, only the owner of an entry can replace it.
    chmodSync(shared, 0o1777)
    open({}, { profileDir: inside, socketBase: inside })
    expect(existsSync(join(inside, 'window-inspection.json'))).toBe(true)
  })

  it('uses the runtime directory on Linux and the temporary folder on macOS', () => {
    const host = { env: { XDG_RUNTIME_DIR: '/run/user/1000' }, temporaryDir: '/private/tmp-of-user' }
    expect(inspectionSocketBase({ ...host, platform: 'linux' })).toBe('/run/user/1000')
    expect(inspectionSocketBase({ ...host, platform: 'darwin' })).toBe('/private/tmp-of-user')
    expect(() => inspectionSocketBase({ ...host, platform: 'linux', env: {} })).toThrow('no-runtime-directory')
    expect(() => inspectionSocketBase({ ...host, platform: 'linux', env: { XDG_RUNTIME_DIR: 'run' } })).toThrow('no-runtime-directory')
    expect(() => inspectionSocketBase({ ...host, platform: 'win32' })).toThrow('unsupported-platform')
  })
})

describe('on macOS', () => {
  // The rights of `sys/acl.h`.
  const READ_DATA = 1 << 1
  const WRITE_DATA = 1 << 2
  const SEARCH = 1 << 3
  const DELETE = 1 << 4
  const DELETE_CHILD = 1 << 6
  /** `MNT_IGNORE_OWNERSHIP` of `sys/mount.h`, on a local volume. Each user then sees the files there as their own. */
  const OWNERS_IGNORED = 0x00201000

  beforeEach(() => {
    mac.platform = 'darwin'
  })
  afterEach(() => {
    expect(mac.open).toBe(0)
    mac.platform = 'linux'
    mac.acls.clear()
    mac.made.clear()
    mac.unreadable = ''
    mac.volume = { folder: '', flags: null }
  })

  it('starts below a home folder that denies its deletion, and where others can only read', async () => {
    mac.acls.set(root, [{ kind: 'deny', rights: DELETE }, { kind: 'allow', rights: READ_DATA | SEARCH }])
    mac.acls.set(profileDir, [{ kind: 'deny', rights: DELETE }])
    mac.made.set('window-inspection.json', [{ kind: 'deny', rights: DELETE }])
    const endpoint = open()
    const client = await connectInspection(profileDir)
    await expect(client.call('status', {})).resolves.toMatchObject({ ok: true })
    client.close()
    endpoint.close()
    expect(readdirSync(profileDir)).toEqual([])
    expect(readdirSync(runtimeDir)).toEqual([])
  })

  it.each([
    { name: 'an ACL lets others replace the profile', change: () => mac.acls.set(profileDir, [{ kind: 'deny', rights: DELETE }, { kind: 'allow', rights: DELETE_CHILD }]), code: 'profile-not-private', writes: 0 },
    { name: 'an ACL lets others replace a folder above both', change: () => mac.acls.set(root, [{ kind: 'allow', rights: SEARCH | DELETE_CHILD }]), code: 'profile-not-private', writes: 0 },
    { name: 'an ACL lets others replace the temporary folder', change: () => mac.acls.set(runtimeDir, [{ kind: 'allow', rights: DELETE }]), code: 'runtime-directory-not-private', writes: 0 },
    { name: 'the discovery file inherits access for others', change: () => mac.made.set('window-inspection.json', [{ kind: 'allow', rights: READ_DATA }]), code: 'profile-not-private', writes: 0 },
    { name: 'the socket folder inherits access for others', change: () => mac.made.set('airi-inspect-', [{ kind: 'allow', rights: SEARCH }]), code: 'runtime-directory-not-private', writes: 1 },
    { name: 'the ACL of the profile cannot be read', change: () => mac.unreadable = profileDir, code: 'profile-not-private', writes: 0 },
    { name: 'the volume of the profile ignores owners', change: () => mac.volume = { folder: profileDir, flags: OWNERS_IGNORED }, code: 'profile-not-private', writes: 0 },
    { name: 'the volume of the temporary folder ignores owners', change: () => mac.volume = { folder: runtimeDir, flags: OWNERS_IGNORED }, code: 'runtime-directory-not-private', writes: 0 },
    { name: 'the volume of the profile cannot be looked at', change: () => mac.volume = { folder: profileDir, flags: null }, code: 'profile-not-private', writes: 0 },
    { name: 'the ACL of the temporary folder cannot be read', change: () => mac.unreadable = runtimeDir, code: 'runtime-directory-not-private', writes: 0 },
  ])('starts no session when $name', ({ change, code, writes }) => {
    change()
    vi.mocked(writeFileSync).mockClear()
    expect(() => open()).toThrow(code)
    // The secret goes to the file only after the file proved private, and before AIRI makes the socket folder.
    expect(writeFileSync).toHaveBeenCalledTimes(writes)
    expect(readdirSync(profileDir)).toEqual([])
    expect(readdirSync(runtimeDir)).toEqual([])
  })

  it('keeps a way back to a socket folder that is not private and stays', () => {
    mac.made.set('airi-inspect-', [{ kind: 'allow', rights: SEARCH }])
    vi.mocked(rmdirSync).mockImplementationOnce(() => {
      throw new Error('EACCES')
    })
    expect(() => open()).toThrow('runtime-directory-not-private')
    expect(readdirSync(runtimeDir)).toHaveLength(1)
    expect(existsSync(discoveryPath)).toBe(false)

    removeInspectionLeftovers(profileDir)
    expect(readdirSync(runtimeDir)).toEqual([])
    expect(readdirSync(profileDir)).toEqual([])
  })

  it('reads no ACL at a start of the app that finds nothing to clean, and keeps what others can replace or write', () => {
    const endpoint = open()
    const { socket } = readDiscovery()
    // Another user could have changed which folder the file names.
    mac.acls.set(discoveryPath, [{ kind: 'allow', rights: WRITE_DATA }])
    removeInspectionLeftovers(profileDir)
    mac.acls.clear()
    mac.acls.set(profileDir, [{ kind: 'allow', rights: DELETE_CHILD }])
    removeInspectionLeftovers(profileDir)
    mac.acls.clear()
    mac.volume = { folder: root, flags: OWNERS_IGNORED }
    removeInspectionLeftovers(profileDir)
    expect(existsSync(socket)).toBe(true)
    expect(existsSync(discoveryPath)).toBe(true)
    endpoint.close()

    mac.unreadable = root
    mac.reads = 0
    removeInspectionLeftovers(profileDir)
    expect(mac.reads).toBe(0)
  })
})

describe('discovery', () => {
  const rewrite = (changes: object) => writeFileSync(discoveryPath, JSON.stringify({ ...readDiscovery(), ...changes }))

  it.each([
    { name: 'others can read the file', change: () => chmodSync(discoveryPath, 0o644), code: 'unsafe-discovery' },
    { name: 'the file is a link', change: () => {
      renameSync(discoveryPath, join(root, 'moved.json'))
      symlinkSync(join(root, 'moved.json'), discoveryPath)
    }, code: 'unsafe-discovery' },
    { name: 'others can enter the socket folder', change: () => chmodSync(dirname(readDiscovery().socket), 0o755), code: 'unsafe-discovery' },
    { name: 'the socket is in a folder of another name', change: () => {
      renameSync(dirname(readDiscovery().socket), join(runtimeDir, 'other'))
      rewrite({ socket: join(runtimeDir, 'other', 's') })
    }, code: 'unsafe-discovery' },
    { name: 'the file is damaged', change: () => writeFileSync(discoveryPath, '{'), code: 'unsafe-discovery' },
    { name: 'the file has an unknown member', change: () => rewrite({ sockets: [] }), code: 'unsafe-discovery' },
    { name: 'the file is of another protocol', change: () => rewrite({ protocol: 2, socket: 5 }), code: 'unsupported-protocol' },
    { name: 'the session is over', change: () => rewrite({ expiresAt: '2026-12-28T09:00:00.000Z' }), code: 'session-expired' },
    { name: 'the socket is gone', change: () => rmSync(dirname(readDiscovery().socket), { recursive: true }), code: 'no-session' },
  ])('is refused by the client when $name', async ({ change, code }) => {
    open()
    change()
    await expect(connectInspection(profileDir)).rejects.toMatchObject({ code })
  })

  it.each([
    { name: 'the profile', parentOf: () => profileDir },
    { name: 'the socket folder', parentOf: () => runtimeDir },
  ])('is refused by the client and kept by the cleanup when others can replace $name', async ({ parentOf }) => {
    const shared = join(root, 'shared')
    mkdirSync(shared)
    renameSync(parentOf(), join(shared, 'moved'))
    symlinkSync(join(shared, 'moved'), parentOf())
    const socketBase = realpathSync(runtimeDir)
    open({}, { socketBase })
    const { socket } = readDiscovery()
    await expect(connectInspection(profileDir).then(client => client.close())).resolves.toBeUndefined()

    chmodSync(shared, 0o777)
    await expect(connectInspection(profileDir)).rejects.toMatchObject({ code: 'unsafe-discovery' })
    removeInspectionLeftovers(profileDir)
    expect(existsSync(socket)).toBe(true)
  })

  it('stays in the profile that it opened, also when the path leads elsewhere from the first look on', async () => {
    const alias = join(root, 'alias')
    symlinkSync(profileDir, alias)
    const other = join(root, 'other')
    mkdirSync(other, { mode: 0o700 })
    writeFileSync(join(other, 'window-inspection.json'), 'kept')
    vi.mocked(realpathSync.native).mockImplementation((path) => {
      const real = realpathSync(path)
      if (path === alias) {
        unlinkSync(alias)
        symlinkSync(other, alias)
      }
      return real
    })
    const endpoint = open({}, { profileDir: alias })
    vi.mocked(realpathSync.native).mockReset()
    const expiresAtMs = Date.now() + 2 * SESSION_MS
    endpoint.renew(expiresAtMs)
    expect(Date.parse(readDiscovery().expiresAt)).toBe(expiresAtMs)
    const client = await connectInspection(profileDir)
    client.close()
    endpoint.close()
    expect(readdirSync(profileDir)).toEqual([])
    expect(readFileSync(join(other, 'window-inspection.json'), 'utf8')).toBe('kept')
  })

  it('tells which protocols met, and all that AIRI supports when AIRI refused', async () => {
    open()
    const { socket } = readDiscovery()
    unlinkSync(socket)
    const newer = createServer((peer) => {
      const connection = createContext(peer)
      connections.push(connection)
      defineInvokeHandler(connection.context, inspectionAuthenticate, (): AuthenticateReply => ({ ok: false, code: 'unsupported-protocol', encountered: 1, supported: [4, 3] }))
    }).listen(socket)
    await once(newer, 'listening')
    chmodSync(socket, 0o600)
    try {
      await expect(connectInspection(profileDir)).rejects.toMatchObject({ code: 'unsupported-protocol', encountered: 1, supported: [4, 3] })
    }
    finally {
      newer.close()
    }
    rewrite({ protocol: 2 })
    await expect(connectInspection(profileDir)).rejects.toMatchObject({ code: 'unsupported-protocol', encountered: 2, supported: undefined })
  })

  /** Leaves a socket without a process, as a crash does. Node removes one only under the name that it bound. */
  async function leaveSocket(directory: string) {
    mkdirSync(directory, { mode: 0o700 })
    const server = createServer().listen(join(directory, 'bound'))
    await once(server, 'listening')
    chmodSync(join(directory, 'bound'), 0o600)
    renameSync(join(directory, 'bound'), join(directory, 's'))
    await new Promise(resolve => server.close(resolve))
    return join(directory, 's')
  }

  /** The folder of a socket of this profile, which is gone again. */
  function endedSocketDirectory(): string {
    const endpoint = open()
    const directory = dirname(readDiscovery().socket)
    endpoint.close()
    return directory
  }

  const leaveDiscovery = (socket: string) => writeFileSync(discoveryPath, JSON.stringify({
    protocol: 1,
    session: '0'.repeat(32),
    secret: 'A'.repeat(43),
    socket,
    expiresAt: new Date(Date.now() + SESSION_MS).toISOString(),
  }), { mode: 0o600 })

  it('finds no session in what a crash left, and the next start removes it', async () => {
    leaveDiscovery(await leaveSocket(endedSocketDirectory()))
    const temporary = `${discoveryPath}.0123456789ab.tmp`
    writeFileSync(temporary, '', { mode: 0o600 })
    writeFileSync(join(profileDir, 'options.json'), '{}', { mode: 0o600 })
    await expect(connectInspection(profileDir)).rejects.toMatchObject({ code: 'no-session' })
    expect(existsSync(discoveryPath)).toBe(true)

    removeInspectionLeftovers(profileDir)
    expect(readdirSync(profileDir)).toEqual(['options.json'])
    expect(readdirSync(runtimeDir)).toEqual([])
  })

  it('keeps a way back to a socket folder that the end of a session cannot remove', async () => {
    const endpoint = open()
    const directory = dirname(readDiscovery().socket)
    writeFileSync(join(directory, 'notes.txt'), 'kept')
    endpoint.close()
    // No client finds the ended session any more.
    await expect(connectInspection(profileDir)).rejects.toMatchObject({ code: 'no-session' })
    expect(existsSync(discoveryPath)).toBe(false)
    const [kept = ''] = readdirSync(profileDir)
    expect(lstatSync(join(profileDir, kept)).mode & 0o777).toBe(0o600)

    open().close()
    removeInspectionLeftovers(profileDir)
    expect(readdirSync(profileDir)).toEqual([kept])
    expect(readdirSync(directory)).toEqual(['notes.txt'])

    unlinkSync(join(directory, 'notes.txt'))
    removeInspectionLeftovers(profileDir)
    expect(readdirSync(profileDir)).toEqual([])
    expect(readdirSync(runtimeDir)).toEqual([])
  })

  it('does not replace the way back when a new session starts', async () => {
    const directory = endedSocketDirectory()
    leaveDiscovery(await leaveSocket(directory))
    writeFileSync(join(directory, 'notes.txt'), 'kept')
    // The cleanup can neither remove the folder nor rename the file.
    chmodSync(profileDir, 0o500)
    removeInspectionLeftovers(profileDir)
    expect(() => open()).toThrow('profile-not-private')
    chmodSync(profileDir, 0o700)
    expect(readDiscovery().socket).toBe(join(directory, 's'))

    open().close()
    unlinkSync(join(directory, 'notes.txt'))
    removeInspectionLeftovers(profileDir)
    expect(readdirSync(profileDir)).toEqual([])
    expect(readdirSync(runtimeDir)).toEqual([])
  })

  it('finds the socket of a start that crashed before it published the session', async () => {
    const listen = Server.prototype.listen
    let atListen = { name: '', content: '', socketMode: 0o777 }
    vi.spyOn(Server.prototype, 'listen').mockImplementation(function (this: Server, ...args: unknown[]) {
      const [name = ''] = readdirSync(profileDir)
      const content = name && readFileSync(join(profileDir, name), 'utf8')
      Reflect.apply(listen, this, args)
      atListen = { name, content, socketMode: lstatSync(String(args[0])).mode }
      return this
    })
    open()
    const { socket } = readDiscovery()
    endpoints.at(-1)!.close()
    expect(atListen.name).not.toBe('')
    // Otherwise the cleanup would leave a socket that a crash kept from becoming private.
    expect(atListen.socketMode & 0o077).toBe(0)

    vi.restoreAllMocks()
    await leaveSocket(dirname(socket))
    writeFileSync(join(profileDir, atListen.name), atListen.content, { mode: 0o600 })
    removeInspectionLeftovers(profileDir)
    expect(readdirSync(profileDir)).toEqual([])
    expect(readdirSync(runtimeDir)).toEqual([])
  })

  it('neither asks nor removes the session of another profile whose file was copied', async () => {
    open()
    const copy = join(root, 'copy')
    mkdirSync(copy, { mode: 0o700 })
    for (const name of ['window-inspection.json', 'window-inspection.json.0123456789ab.tmp'])
      writeFileSync(join(copy, name), readFileSync(discoveryPath), { mode: 0o600 })
    await expect(connectInspection(copy)).rejects.toMatchObject({ code: 'unsafe-discovery' })

    removeInspectionLeftovers(copy)
    expect(readdirSync(copy)).toEqual([])
    // The same profile under another name is no other profile.
    symlinkSync(profileDir, join(root, 'alias'))
    const client = await connectInspection(join(root, 'alias'))
    await expect(client.call('status', {})).resolves.toMatchObject({ ok: true })
    client.close()
  })

  it('removes nothing that AIRI did not make', async () => {
    const foreign = await leaveSocket(join(runtimeDir, 'another-app'))
    leaveDiscovery(foreign)
    removeInspectionLeftovers(profileDir)
    expect(existsSync(foreign)).toBe(true)

    const directory = endedSocketDirectory()
    const target = await leaveSocket(join(runtimeDir, 'target'))
    symlinkSync(dirname(target), directory)
    leaveDiscovery(join(directory, 's'))
    removeInspectionLeftovers(profileDir)
    expect(existsSync(target)).toBe(true)
    rmSync(directory)

    const shared = await leaveSocket(directory)
    chmodSync(shared, 0o666)
    leaveDiscovery(shared)
    removeInspectionLeftovers(profileDir)
    expect(existsSync(shared)).toBe(true)

    chmodSync(shared, 0o600)
    leaveDiscovery(shared)
    writeFileSync(join(directory, 'notes.txt'), 'kept')
    removeInspectionLeftovers(profileDir)
    expect(readdirSync(directory)).toEqual(['notes.txt'])
  })
})
