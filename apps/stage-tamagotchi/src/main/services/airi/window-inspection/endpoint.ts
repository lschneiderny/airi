import type { Server, Socket } from 'node:net'

import type { InvokeEventa } from '@moeru/eventa'
import type { UnixSocketConnection } from '@moeru/eventa/adapters/unix-socket'

import type { AuthenticateReply, InspectionCall, InspectionCallFailure, InspectionReply, InspectionRequest } from '../../../../shared/window-inspection/protocol'
import type { WindowHistoryContext } from '../window-history/session'
import type { ApprovedCapture, InspectionCaptures } from './captures'

import { Buffer } from 'node:buffer'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { createServer } from 'node:net'

import { defineInvokeHandler } from '@moeru/eventa'
import { createContext } from '@moeru/eventa/adapters/unix-socket'

import { inspectionAuthenticate, inspectionCallEvent } from '../../../../shared/eventa/window-inspection'
import { AUTHENTICATION_TIMEOUT_MS, INSPECTION_PROTOCOL, inspectionProtocolOf, MAX_CHUNK_BYTES, MAX_DISPLAYS, MAX_FRAME_BYTES, MAX_REPLY_CONTENT_BYTES, parseAuthenticateRequest, parseInspectedWindow, parseInspectionReply, parseInspectionRequest } from '../../../../shared/window-inspection/protocol'
import { bindPrivately, chooseSocketPath, createSocketDirectory, InspectionStartFailure, prepareDiscovery, protectSocket, publishDiscovery, removeDiscovery, removeSocketDirectory, requirePrivateSocketDirectory, resolveProfile, retireDiscovery, retireLeftoverDiscovery } from './files'

const MAX_PEERS = 4
const IDLE_TIMEOUT_MS = 30_000

type WindowsPage = Extract<InspectionReply<'windows'>, { ok: true }>
export type InspectedWindows = Pick<WindowsPage, 'windows' | 'displays' | 'externalStage'>

/** What an inspection can read. Every answer is checked against the protocol before it leaves AIRI. */
export interface InspectionSource {
  /** The app that runs now. An update of the pages changes it without a restart. */
  app: () => Omit<WindowHistoryContext, 'session'>
  /** Every window that AIRI has now, in any order. */
  windows: () => InspectedWindows
  /**
   * Measures one page. It has to end by itself in bounded time, because its client is not idle meanwhile. `signal`
   * aborts when the client or the session is gone, and nobody gets the answer then.
   */
  layout: (window: number, signal: AbortSignal) => Promise<InspectionReply<'layout'>>
}

export interface InspectionEndpointOptions {
  profileDir: string
  /** See `inspectionSocketBase`. */
  socketBase: string
  expiresAtMs: number
  source: InspectionSource
  /**
   * Asks the user for one image of a window, see `InspectionCaptures`. `signal` aborts when the client or the session is
   * gone, and has to end the request and the approval.
   */
  requestCapture: InspectionCaptures['request']
  /** Called after the endpoint closed without a `close` of its owner. */
  onEnd: (reason: 'expired' | 'failed') => void
}

interface Transfer {
  /** The random name of the image in the protocol. */
  capture: string
  approved: ApprovedCapture
  /** Where the next part starts. */
  offset: number
}

interface Peer {
  connection: UnixSocketConnection
  socket: Socket
  /** Ends the connection of a quiet client. It runs whenever AIRI waits for the client. */
  deadline: NodeJS.Timeout | undefined
  /** When `deadline` is due. It can run late, so each request is checked against this. */
  deadlineMs: number
  calling: boolean
  /** The image that the user approved for this client. No other connection can read it. */
  transfer?: Transfer
  /** AIRI refused a request, and the connection ends once that reply is out. */
  refused: boolean
}

/**
 * The private socket of one authorized session. Opening one is the authorization, so open it only for a user who asked
 * in AIRI, and close it to revoke the access. It cannot be reopened: a new session has a new socket and a new secret.
 *
 * It keeps the secret to itself and logs nothing.
 */
export class InspectionEndpoint {
  readonly session = randomBytes(16).toString('hex')
  /** The real path of the profile. A renewed discovery file belongs here, wherever `profileDir` leads by then. */
  readonly profile: string
  readonly #secret = randomBytes(32).toString('base64url')
  readonly #server: Server
  readonly #socketPath: string
  /** The path of this session's discovery file. */
  #discovery: string
  /** Whether this session made the folder of its socket. Until then, whatever has that name belongs to someone else. */
  #ownsSocketDirectory = false
  readonly #peers = new Set<Peer>()
  #expiresAtMs: number
  #expiry: NodeJS.Timeout
  #closed = false

  /**
   * Listens and publishes the discovery file before it returns, so that nothing can revoke a session halfway.
   *
   * @throws {InspectionStartFailure} When the socket would not be private. It is then as if the session had been closed.
   */
  static open(options: InspectionEndpointOptions): InspectionEndpoint {
    return new InspectionEndpoint(options)
  }

  private constructor(private readonly options: InspectionEndpointOptions) {
    this.#expiresAtMs = options.expiresAtMs
    this.profile = resolveProfile(options.profileDir)
    this.#socketPath = chooseSocketPath(options.socketBase, this.profile)
    retireLeftoverDiscovery(this.profile)
    this.#discovery = this.#prepare(this.#expiresAtMs)
    // `Socket.write` returns false once it holds this much, and Eventa then gives the connection up. One reply always
    // fits. A client that does not read its replies loses the connection at the third one.
    this.#server = createServer({ highWaterMark: 2 * MAX_FRAME_BYTES }, socket => this.#accept(socket))
    this.#expiry = this.#expire()
    // Without this listener, a refused socket would end the app.
    this.#server.on('error', () => this.#end('failed'))
    try {
      createSocketDirectory(this.#socketPath)
      this.#ownsSocketDirectory = true
      requirePrivateSocketDirectory(this.#socketPath)
      bindPrivately(() => this.#server.listen(this.#socketPath))
      // Node binds a local socket in the call. If that ever changes, no session starts.
      if (!this.#server.listening)
        throw new InspectionStartFailure('listen-failed')
      protectSocket(this.#socketPath)
      this.#discovery = publishDiscovery(this.#discovery)
    }
    catch (error) {
      this.close()
      throw error instanceof InspectionStartFailure ? error : new InspectionStartFailure('listen-failed')
    }
  }

  get expiresAtMs(): number {
    return this.#expiresAtMs
  }

  /**
   * Moves the end of the session. Clients stay connected, and the secret stays the same.
   *
   * @throws {InspectionStartFailure} When the discovery file cannot name the new end. The earlier end then holds.
   */
  renew(expiresAtMs: number): void {
    if (this.isOver())
      return
    const temporary = this.#prepare(expiresAtMs)
    try {
      publishDiscovery(temporary)
    }
    catch (error) {
      // The published file still leads clients, and a cleanup, to the socket.
      removeDiscovery(temporary)
      throw error
    }
    this.#expiresAtMs = expiresAtMs
    clearTimeout(this.#expiry)
    this.#expiry = this.#expire()
  }

  /**
   * Revokes the access. When it returns, no client gets another answer, and the files are gone. If the socket folder
   * cannot be removed, the discovery file stays under a name that no client reads, and the next start tries again.
   */
  close(): void {
    if (this.#closed)
      return
    this.#closed = true
    clearTimeout(this.#expiry)
    for (const peer of this.#peers)
      this.#drop(peer)
    this.#server.close()
    // The discovery file goes last, because it leads the next start to a folder that stays.
    if (!this.#ownsSocketDirectory || removeSocketDirectory(this.#socketPath))
      removeDiscovery(this.#discovery)
    else
      retireDiscovery(this.#discovery)
  }

  /** Ends a session whose time is over. The timer can be late, for example after a suspend. */
  isOver(): boolean {
    if (Date.now() >= this.#expiresAtMs)
      this.#end('expired')
    return this.#closed
  }

  #end(reason: 'expired' | 'failed'): void {
    if (this.#closed)
      return
    this.close()
    this.options.onEnd(reason)
  }

  #expire(): NodeJS.Timeout {
    return setTimeout(() => this.#end('expired'), this.#expiresAtMs - Date.now())
  }

  /** Writes a discovery file that no client reads yet, and returns its path. */
  #prepare(expiresAtMs: number): string {
    return prepareDiscovery(this.profile, {
      protocol: INSPECTION_PROTOCOL,
      session: this.session,
      secret: this.#secret,
      socket: this.#socketPath,
      expiresAt: new Date(expiresAtMs).toISOString(),
    })
  }

  #accept(socket: Socket): void {
    if (this.isOver() || this.#peers.size >= MAX_PEERS) {
      socket.destroy()
      return
    }
    // Eventa remembers the ID of each frame, and a client chooses how long an ID is.
    const connection = createContext(socket, { maxFrameBytes: MAX_FRAME_BYTES, context: { routing: { recentDeliveryLimit: 16 } } })
    const peer: Peer = { connection, socket, deadline: undefined, deadlineMs: Infinity, calling: false, refused: false }
    this.#peers.add(peer)
    socket.once('close', () => {
      clearTimeout(peer.deadline)
      this.#peers.delete(peer)
    })
    // Eventa gives up a client that does not read its replies, and leaves the socket open.
    connection.context.signal.addEventListener('abort', () => socket.destroy(), { once: true })
    this.#expect(peer, AUTHENTICATION_TIMEOUT_MS)

    const removeHandler = this.#handle(peer, inspectionAuthenticate, (request) => {
      removeHandler()
      const reply = this.#authenticate(request)
      if (reply.ok)
        this.#serve(peer)
      else
        this.#dismiss(peer)
      return reply
    })
  }

  #authenticate(request: unknown): AuthenticateReply {
    const protocol = inspectionProtocolOf(request)
    if (protocol !== null && protocol !== INSPECTION_PROTOCOL)
      return { ok: false, code: 'unsupported-protocol', encountered: protocol, supported: [INSPECTION_PROTOCOL] }
    const credential = parseAuthenticateRequest(request)
    if (!credential)
      return { ok: false, code: 'invalid-request' }
    // The schema fixes the length of a secret, which `timingSafeEqual` needs.
    const known = timingSafeEqual(Buffer.from(credential.secret), Buffer.from(this.#secret))
    if (!known || credential.session !== this.session)
      return { ok: false, code: 'unauthorized' }
    return { ok: true, protocol: INSPECTION_PROTOCOL, session: this.session }
  }

  /** Only now does the connection have anything to call. */
  #serve(peer: Peer): void {
    const { source } = this.options
    this.#expect(peer, IDLE_TIMEOUT_MS)
    this.#answer(peer, 'status', () => {
      const { build, os, displayBackend, stageMode } = source.app()
      return { ok: true, session: this.session, expiresAt: new Date(this.#expiresAtMs).toISOString(), capture: true, build, os, displayBackend, stageMode }
    })
    this.#answer(peer, 'windows', ({ after }) => windowsPage(source.windows(), after))
    this.#answer(peer, 'layout', ({ window }) => source.layout(window, peer.connection.context.signal))
    this.#answer(peer, 'requestCapture', async ({ window }) => {
      const approved = await this.options.requestCapture(window, peer.connection.context.signal)
      if (!approved.ok)
        return approved
      const { width, height, bytes } = approved
      const capture = randomBytes(16).toString('hex')
      peer.transfer = { capture, approved, offset: 0 }
      return { ok: true, capture, window: approved.window, width, height, bytes }
    })
    this.#answer(peer, 'readCaptureChunk', ({ capture, offset }) => captureChunk(peer, capture, offset))
  }

  #answer<Call extends InspectionCall>(peer: Peer, call: Call, read: (request: InspectionRequest<Call>) => InspectionReply<Call> | Promise<InspectionReply<Call>>): void {
    this.#handle(peer, inspectionCallEvent(call), async (content): Promise<InspectionReply<Call> | InspectionCallFailure | null> => {
      const request = parseInspectionRequest(call, content)
      if (!request) {
        this.#dismiss(peer)
        return { ok: false, code: 'invalid-request' }
      }
      if (peer.calling)
        return { ok: false, code: 'busy' }
      peer.calling = true
      clearTimeout(peer.deadline)
      peer.deadlineMs = Infinity
      let reply: InspectionReply<Call> | null = null
      try {
        reply = parseInspectionReply(call, await read(request))
      }
      catch {
        // An error of a page or the system can hold private text.
      }
      peer.calling = false
      if (this.isOver() || peer.refused)
        return null
      this.#expect(peer, IDLE_TIMEOUT_MS)
      return reply ?? { ok: false, code: 'internal-error' }
    })
  }

  /**
   * Registers an unary call. A handler that returns `null` answers nothing.
   *
   * Without the listeners that this removes, a client cannot make Eventa keep streams or cancellations for it.
   */
  #handle<Reply>(peer: Peer, event: InvokeEventa<Reply, unknown>, handler: (content: unknown) => Reply | null | Promise<Reply | null>): () => void {
    const { context } = peer.connection
    const remove = defineInvokeHandler(context, event, async (content) => {
      const reply = this.#isEnded(peer) ? null : await handler(content)
      // Eventa sends a reply or an error once the handler settles. This one never does, and goes with the connection.
      return reply ?? new Promise<never>(() => {})
    })
    for (const unused of [event.sendEventAbort, event.sendEventError, event.sendEventStreamEnd])
      context.off(unused)
    return remove
  }

  /** Whether a request came too late. Eventa hands over every request that it has read, also after the connection ended. */
  #isEnded(peer: Peer): boolean {
    if (this.isOver() || peer.refused || peer.socket.destroyed)
      return true
    if (Date.now() < peer.deadlineMs)
      return false
    this.#drop(peer)
    return true
  }

  /** Ends the connection unless the client does what AIRI waits for within the time. */
  #expect(peer: Peer, timeoutMs: number): void {
    clearTimeout(peer.deadline)
    peer.deadlineMs = Date.now() + timeoutMs
    if (!peer.socket.destroyed)
      peer.deadline = setTimeout(() => this.#drop(peer), timeoutMs)
  }

  /** Takes nothing more from the client, and ends the connection once the reply of the running handler is out. */
  #dismiss(peer: Peer): void {
    peer.refused = true
    peer.socket.pause()
    this.#expect(peer, AUTHENTICATION_TIMEOUT_MS)
    // Eventa sends the reply in the microtasks after the handler.
    setImmediate(() => peer.socket.destroySoon())
  }

  #drop(peer: Peer): void {
    peer.connection.dispose()
    peer.socket.destroy()
  }
}

/** Hands over the next part of the image, once. `read` checks the approval each time, and drops the image with the last part. */
function captureChunk(peer: Peer, capture: string, offset: number): InspectionReply<'readCaptureChunk'> {
  const { transfer } = peer
  if (transfer?.capture !== capture)
    return { ok: false, code: 'capture-ended' }
  if (offset !== transfer.offset)
    return { ok: false, code: 'capture-out-of-order' }
  const part = transfer.approved.read(MAX_CHUNK_BYTES)
  if (!part) {
    peer.transfer = undefined
    return { ok: false, code: 'capture-ended' }
  }
  transfer.offset += part.length
  const next = transfer.offset < transfer.approved.bytes ? transfer.offset : null
  if (next === null)
    peer.transfer = undefined
  return { ok: true, offset, data: part.toString('base64'), next }
}

/** Cuts the page that follows the window `after` so that it fits into one reply. It leaves no window out silently. */
function windowsPage({ windows, displays, externalStage }: InspectedWindows, after: number | null): WindowsPage | InspectionCallFailure {
  const page: WindowsPage = {
    ok: true,
    windows: [],
    displays: displays !== 'unavailable' && displays.length > MAX_DISPLAYS ? 'unavailable' : displays,
    externalStage,
    next: null,
  }
  let bytes = Buffer.byteLength(JSON.stringify({ ...page, next: Number.MAX_SAFE_INTEGER }))
  const following = windows.filter(({ id, role }) => role !== 'capture-preview' && id > (after ?? 0)).sort((a, b) => a.id - b.id)
  for (const window of following) {
    if (!parseInspectedWindow(window))
      return { ok: false, code: 'internal-error' }
    bytes += Buffer.byteLength(JSON.stringify(window)) + 1
    if (bytes > MAX_REPLY_CONTENT_BYTES) {
      const last = page.windows.at(-1)
      if (!last)
        return { ok: false, code: 'internal-error' }
      page.next = last.id
      break
    }
    page.windows.push(window)
  }
  return page
}
