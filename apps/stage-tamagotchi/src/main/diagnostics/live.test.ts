import type { UnixSocketConnection } from '@moeru/eventa/adapters/unix-socket'

import type { AuthenticateReply } from '../../shared/window-inspection/protocol'
import type { InspectionSource } from '../services/airi/window-inspection/endpoint'

import { once } from 'node:events'
import { chmodSync, mkdirSync, readFileSync, realpathSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { join } from 'node:path'

import { defineInvokeHandler } from '@moeru/eventa'
import { createContext } from '@moeru/eventa/adapters/unix-socket'
import { addMinutes } from 'date-fns'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { inspectionAuthenticate } from '../../shared/eventa/window-inspection'
import { InspectionEndpoint } from '../services/airi/window-inspection/endpoint'
import { runCommand, temporaryDirectory } from './command.test-helper'

/** The command prints it on stderr before the text output. */
const SELECTION_LINE = 'airi-diagnostics: release 7, version 2026.12.0, from the installed AIRI.\n'
/** Not the release of the command, as after an update of the pages. */
const app = {
  build: { version: '2026.12.1', releaseId: 8, commit: '03b70720d603b70720d603b70720d603b70720d6', electron: '43.8.13' },
  os: 'linux',
  displayBackend: 'linux-wayland',
  stageMode: 'window',
} as const
const APP_LINE = 'AIRI 2026.12.1, release 8, commit 03b70720d603b70720d603b70720d603b70720d6, Electron 43.8.13, linux, linux-wayland, stage mode window\n'

let root: string
let profile: string
let runtime: string
let secret: string
let endpoint: InspectionEndpoint | undefined
const connections: UnixSocketConnection[] = []
const stops: (() => void)[] = []

beforeEach(async () => {
  secret = 'canary-secret'
  root = realpathSync(await temporaryDirectory())
  profile = join(root, 'canary-profile')
  runtime = join(root, 'run')
  for (const directory of [profile, runtime])
    mkdirSync(directory, { mode: 0o700 })
})

afterEach(() => {
  vi.restoreAllMocks()
  endpoint?.close()
  endpoint = undefined
  for (const connection of connections.splice(0))
    connection.dispose()
  for (const stop of stops.splice(0))
    stop()
  rmSync(root, { recursive: true, force: true })
})

const discoveryPath = () => join(profile, 'window-inspection.json')
const readDiscovery = () => JSON.parse(readFileSync(discoveryPath(), 'utf8')) as { session: string, secret: string, socket: string, expiresAt: string }
const rewriteDiscovery = (changes: object) => writeFileSync(discoveryPath(), JSON.stringify({ ...readDiscovery(), ...changes }))

/** What the user does in AIRI. Window history is off: the profile has none. */
function authorize(source: Partial<InspectionSource> = {}): InspectionEndpoint {
  endpoint = InspectionEndpoint.open({
    profileDir: profile,
    socketBase: runtime,
    expiresAtMs: addMinutes(Date.now(), 15).getTime(),
    source: {
      app: () => app,
      windows: () => ({ windows: [], displays: 'unavailable', externalStage: 'stopped' }),
      layout: async () => ({ ok: false, code: 'layout-unavailable' }),
      ...source,
    },
    onEnd: () => {},
  })
  secret = readDiscovery().secret
  return endpoint
}

/** Runs a live command on the profile. No output may name the secret, or a folder that shows where AIRI keeps it. */
async function live(...args: string[]) {
  const result = await runCommand([...args, '--profile', profile])
  const output = result.stdout + result.stderr
  expect(output).not.toBe('')
  for (const hidden of [secret, root, 'canary', 'airi-inspect'])
    expect(output).not.toContain(hidden)
  return result
}

async function liveJson(...args: string[]) {
  const { code, stderr, stdout } = await live(...args, '--json')
  expect(stderr).toBe('')
  return { code, ...JSON.parse(stdout) }
}

/** Puts another program behind the socket of the session, such as an AIRI of another release. */
async function replacePeer(authenticate: () => AuthenticateReply | Promise<AuthenticateReply>): Promise<void> {
  const { socket } = readDiscovery()
  unlinkSync(socket)
  const peer = createServer((client) => {
    const connection = createContext(client)
    connections.push(connection)
    defineInvokeHandler(connection.context, inspectionAuthenticate, authenticate)
  }).listen(socket)
  stops.push(() => peer.close())
  await once(peer, 'listening')
  chmodSync(socket, 0o600)
}

describe('airi-diagnostics status', () => {
  it('names the running build, the protocol and the session, apart from the release of the command', async () => {
    const { session, expiresAtMs } = authorize()
    const expiresAt = new Date(expiresAtMs).toISOString()

    expect(await liveJson('status')).toEqual({
      code: 0,
      command: 'status',
      selection: { fromInstaller: true, releaseId: 7, version: '2026.12.0', rejected: [], uncertain: false },
      source: { kind: 'profile', selection: 'option' },
      running: { protocol: 1, session, expiresAt, capture: false, ...app },
      notices: [],
      errors: [],
      omitted: { notices: {}, errors: {} },
    })
    expect(await live('status')).toEqual({
      code: 0,
      stderr: SELECTION_LINE,
      stdout: `${APP_LINE}session ${session} until ${expiresAt}, live inspection protocol 1, screenshots unavailable\n`,
    })
  })
})

describe('a live command without an answer', () => {
  it.each<{ name: string, arrange: () => unknown, error: object, code: number, text: string }>([
    { name: 'nobody authorized a session', arrange: () => {}, error: { code: 'no-session' }, code: 3, text: 'No live inspection runs in this profile.' },
    { name: 'the session was stopped', arrange: () => authorize().close(), error: { code: 'no-session' }, code: 3, text: 'No live inspection runs in this profile.' },
    { name: 'its time is over', arrange: () => {
      authorize()
      rewriteDiscovery({ expiresAt: '2026-12-28T09:00:00.000Z' })
    }, error: { code: 'session-expired' }, code: 3, text: 'is over' },
    { name: 'other users can read the credential', arrange: () => {
      authorize()
      chmodSync(discoveryPath(), 0o644)
    }, error: { code: 'unsafe-discovery' }, code: 3, text: 'The command did not connect.' },
    { name: 'the file names the session of another profile', arrange: () => {
      authorize()
      const copy = join(root, 'copy')
      mkdirSync(copy, { mode: 0o700 })
      writeFileSync(join(copy, 'window-inspection.json'), readFileSync(discoveryPath()), { mode: 0o600 })
      profile = copy
    }, error: { code: 'unsafe-discovery' }, code: 3, text: 'belongs to another profile' },
    { name: 'the credential is of an earlier session', arrange: () => {
      authorize()
      rewriteDiscovery({ secret: 'A'.repeat(43) })
    }, error: { code: 'unauthorized' }, code: 3, text: 'AIRI refused the access' },
    { name: 'AIRI uses another protocol', arrange: () => {
      authorize()
      rewriteDiscovery({ protocol: 2, socket: 5 })
    }, error: { code: 'unsupported-protocol', refusedBy: 'command', encountered: 2, supported: [1] }, code: 5, text: 'AIRI uses live inspection protocol 2. This command supports 1.' },
    { name: 'AIRI refuses the protocol of the command', arrange: async () => {
      authorize()
      await replacePeer(() => ({ ok: false, code: 'unsupported-protocol', encountered: 1, supported: [2, 3] }))
    }, error: { code: 'unsupported-protocol', refusedBy: 'airi', encountered: 1, supported: [2, 3] }, code: 5, text: 'AIRI refused live inspection protocol 1. It supports 2, 3.' },
  ])('says so when $name', async ({ arrange, code, error, text }) => {
    await arrange()
    expect(await liveJson('status')).toMatchObject({ code, command: 'status', running: null, errors: [error] })
    const shown = await live('status')
    expect(shown).toMatchObject({ code, stdout: '' })
    expect(shown.stderr).toMatch(new RegExp(`^${SELECTION_LINE}error ${'code' in error ? error.code : ''}: .+\\n$`))
    expect(shown.stderr).toContain(text)
  })

  it('gives up when AIRI does not answer in time', async () => {
    authorize()
    const time = new AbortController()
    vi.spyOn(AbortSignal, 'timeout').mockReturnValue(time.signal)
    await replacePeer(() => {
      time.abort()
      return new Promise(() => {})
    })
    expect(await liveJson('status')).toMatchObject({ code: 3, running: null, errors: [{ code: 'timeout' }] })
  })
})
