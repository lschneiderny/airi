import type { UnixSocketConnection } from '@moeru/eventa/adapters/unix-socket'

import type { InspectionCall, InspectionReply, InspectionRequest } from '../../../shared/window-inspection/protocol'

import { createConnection } from 'node:net'

import { defineInvoke } from '@moeru/eventa'
import { createContext } from '@moeru/eventa/adapters/unix-socket'

import { inspectionAuthenticate, inspectionCallEvent } from '../../../shared/eventa/window-inspection'
import { AUTHENTICATION_TIMEOUT_MS, INSPECTION_PROTOCOL, MAX_FRAME_BYTES, parseAuthenticateReply, parseInspectionReply } from '../../../shared/window-inspection/protocol'
import { findInspection } from './discovery'
import { InspectionFailure } from './failure'

/** Longer than AIRI waits for a page. A call that waits for the user needs its own time. */
const CALL_TIMEOUT_MS = 5_000

type WindowsPage = Extract<InspectionReply<'windows'>, { ok: true }>

/** An authenticated connection to the running AIRI. It ends when the session ends, and after 30 seconds without a call. */
export class InspectionClient {
  constructor(private readonly connection: UnixSocketConnection, private readonly closeSocket: () => void) {}

  /**
   * Asks AIRI once. Make one call at a time: AIRI refuses a second one with `busy`. A refusal of AIRI is a reply.
   *
   * @throws {InspectionFailure} When there is no valid reply. The connection is then closed.
   */
  async call<Call extends InspectionCall>(call: Call, request: InspectionRequest<Call>, { timeoutMs = CALL_TIMEOUT_MS } = {}): Promise<InspectionReply<Call>> {
    try {
      const content = await answerWithin(timeoutMs, signal => defineInvoke(this.connection.context, inspectionCallEvent(call))(request, { signal }))
      const reply = parseInspectionReply(call, content)
      if (!reply)
        throw new InspectionFailure('invalid-reply')
      return reply
    }
    catch (error) {
      this.close()
      throw error
    }
  }

  /** Reads every page of the window list. Displays and the external stage are those of the first page. */
  async windows(): Promise<InspectionReply<'windows'>> {
    const windows: WindowsPage['windows'] = []
    let first: WindowsPage | undefined
    let after: number | null = null
    do {
      const page: InspectionReply<'windows'> = await this.call('windows', { after })
      if (!page.ok)
        return page
      // IDs only count up, so a list that repeats or never ends is no answer.
      for (const window of page.windows) {
        if (window.id <= (windows.at(-1)?.id ?? 0))
          throw this.#invalid()
        windows.push(window)
      }
      if (page.next !== null && page.next !== page.windows.at(-1)?.id)
        throw this.#invalid()
      first ??= page
      after = page.next
    } while (after !== null)
    return { ...first, windows, next: null }
  }

  close(): void {
    this.connection.dispose()
    this.closeSocket()
  }

  #invalid(): InspectionFailure {
    this.close()
    return new InspectionFailure('invalid-reply')
  }
}

/** Waits for an answer and replaces what Eventa throws, which can hold a path. */
async function answerWithin<Reply>(timeoutMs: number, invoke: (signal: AbortSignal) => Promise<Reply>): Promise<Reply> {
  const signal = AbortSignal.timeout(timeoutMs)
  try {
    return await invoke(signal)
  }
  catch {
    throw new InspectionFailure(signal.aborted ? 'timeout' : 'connection-lost')
  }
}

/**
 * Connects to the session that the user authorized in the AIRI of this profile, and proves that this process can read
 * the user's private files. It runs in the diagnostic command, so it needs neither Electron nor the app.
 *
 * @throws {InspectionFailure} When no session answers for this profile.
 */
export async function connectInspection(profileDir: string): Promise<InspectionClient> {
  const { socket: path, session, secret } = findInspection(profileDir, Date.now())
  const socket = createConnection({ path })
  // A crashed AIRI leaves a socket that refuses every connection.
  await new Promise<void>((resolve, reject) => {
    socket.once('connect', resolve)
    socket.once('error', () => reject(new InspectionFailure('no-session')))
  })
  const connection = createContext(socket, { maxFrameBytes: MAX_FRAME_BYTES })
  const client = new InspectionClient(connection, () => socket.destroy())
  try {
    const invoke = defineInvoke(connection.context, inspectionAuthenticate)
    const reply = parseAuthenticateReply(await answerWithin(AUTHENTICATION_TIMEOUT_MS, signal => invoke({ protocol: INSPECTION_PROTOCOL, session, secret }, { signal })))
    if (!reply)
      throw new InspectionFailure('invalid-reply')
    if (!reply.ok)
      throw reply.code === 'unsupported-protocol' ? new InspectionFailure(reply.code, reply.encountered, reply.supported) : new InspectionFailure('unauthorized')
    if (reply.session !== session)
      throw new InspectionFailure('unauthorized')
    return client
  }
  catch (error) {
    client.close()
    throw error
  }
}
