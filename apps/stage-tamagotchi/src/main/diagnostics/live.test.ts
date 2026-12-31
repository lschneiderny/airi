import type { Socket } from 'node:net'

import type { UnixSocketConnection } from '@moeru/eventa/adapters/unix-socket'

import type { AuthenticateReply, InspectionReply } from '../../shared/window-inspection/protocol'
import type { InspectedWindows, InspectionEndpointOptions, InspectionSource } from '../services/airi/window-inspection/endpoint'

import process from 'node:process'

import { Buffer } from 'node:buffer'
import { once } from 'node:events'
import { chmodSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { join } from 'node:path'

import { defineInvokeHandler } from '@moeru/eventa'
import { createContext } from '@moeru/eventa/adapters/unix-socket'
import { addMinutes, minutesToMilliseconds } from 'date-fns'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { inspectionAuthenticate, inspectionCallEvent } from '../../shared/eventa/window-inspection'
import { InspectionEndpoint } from '../services/airi/window-inspection/endpoint'
import { makeSocketTestRoot } from '../services/airi/window-inspection/socket-root.test-helper'
import { runCommand } from './command.test-helper'

/** Steps in while the command saves an image. `duringWrite` runs when a part of the image is on the disk. */
const disk = vi.hoisted(() => ({
  duringOpen: undefined as (() => void) | undefined,
  duringWrite: undefined as (() => void) | undefined,
  beforeLink: undefined as (() => void) | undefined,
  afterLink: undefined as (() => void) | undefined,
}))
vi.mock('node:fs/promises', async (importOriginal) => {
  const files = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...files,
    open: async (...args: Parameters<typeof files.open>) => {
      const file = await files.open(...args)
      if (args[1] === 'wx')
        disk.duringOpen?.()
      return file
    },
    writeFile: async (...args: Parameters<typeof files.writeFile>) => {
      const [file, content, options] = args
      if (!disk.duringWrite || typeof file !== 'object' || !('fd' in file) || !(content instanceof Uint8Array))
        return files.writeFile(...args)
      await file.write(content.subarray(0, 100))
      disk.duringWrite()
      return files.writeFile(file, content.subarray(100), options)
    },
    link: async (...args: Parameters<typeof files.link>) => {
      disk.beforeLink?.()
      await files.link(...args)
      disk.afterLink?.()
    },
  }
})

/** What the programs of a simulated Mac print about the hidden file, as Apple's `ls`, `df` and `mount` format it. */
const mac = vi.hoisted(() => ({
  platform: undefined as NodeJS.Platform | undefined,
  /** What `ls -l` puts right after the mode: `+` for an ACL, `@` for extended attributes with or without one. */
  mark: ' ',
  /** The lines that `ls -e` adds for an ACL. */
  acl: '',
  device: '/dev/disk3s5',
  volume: '/dev/disk3s5 on /data (apfs, local, journaled, nobrowse, protect)\n',
}))
vi.mock('node:process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:process')>()
  return Object.defineProperty({ ...actual }, 'platform', { get: () => mac.platform ?? actual.platform })
})
vi.mock('node:child_process', async importOriginal => ({
  ...await importOriginal<typeof import('node:child_process')>(),
  execFileSync: (program: string, args: string[] = []) => {
    const name = args.at(-1)
    switch (program) {
      case '/bin/ls': return `-rw-------${mac.mark} 1 501  20  0 Dec 31 09:00 ${name}\n${mac.acl}`
      case '/bin/df': return `Filesystem   512-blocks      Used Available Capacity  Mounted on\n${mac.device}  965595304 412345678 553249626    43%    /data\n`
      case '/sbin/mount': return `/dev/disk3s1s1 on / (apfs, sealed, local, read-only, journaled)\n${mac.volume}`
      default: throw new Error(`ENOENT: ${program}`)
    }
  },
}))

type RequestCapture = InspectionEndpointOptions['requestCapture']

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

beforeEach(() => {
  secret = 'canary-secret'
  Object.assign(disk, { duringOpen: undefined, duringWrite: undefined, beforeLink: undefined, afterLink: undefined })
  root = makeSocketTestRoot()
  profile = join(root, 'canary-profile')
  runtime = join(root, 'run')
  for (const directory of [profile, runtime])
    mkdirSync(directory, { mode: 0o700 })
})

afterEach(() => {
  vi.useRealTimers()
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
function authorize(source: Partial<InspectionSource> = {}, requestCapture: RequestCapture = async () => ({ ok: false, code: 'capture-not-selected' })): InspectionEndpoint {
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
    requestCapture,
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
async function replacePeer(authenticate: () => AuthenticateReply | Promise<AuthenticateReply>, serve: (context: UnixSocketConnection['context'], client: Socket) => void = () => {}): Promise<void> {
  const { socket } = readDiscovery()
  unlinkSync(socket)
  const peer = createServer((client) => {
    const connection = createContext(client)
    connections.push(connection)
    defineInvokeHandler(connection.context, inspectionAuthenticate, authenticate)
    serve(connection.context, client)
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
      running: { protocol: 1, session, expiresAt, capture: true, ...app },
      notices: [],
      errors: [],
      omitted: { notices: {}, errors: {} },
    })
    expect(await live('status')).toEqual({
      code: 0,
      stderr: SELECTION_LINE,
      stdout: `${APP_LINE}session ${session} until ${expiresAt}, live inspection protocol 1, screenshots available\n`,
    })
  })
})

function windowOf(id: number, changes: Partial<InspectedWindows['windows'][number]> = {}): InspectedWindows['windows'][number] {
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
    size: { width: 960, height: 720 },
    position: 'unavailable',
    destination: 'developers',
    dialogs: [],
    ...changes,
  }
}

describe('airi-diagnostics windows', () => {
  it('lists the windows, the displays and the external stage of the build that answered', async () => {
    const windows = [windowOf(1, { role: 'main', destination: 'stage', alwaysOnTop: true, focused: true, position: { x: -1200.5, y: 80 } }), windowOf(3)]
    const displays = [{ id: 1, bounds: { x: 0, y: 0, width: 2560, height: 1440 }, workArea: { x: 0, y: 0, width: 2560, height: 1400 }, scale: 1.25 }]
    authorize({ windows: () => ({ windows, displays, externalStage: 'stopped' }) })

    expect(await liveJson('windows')).toMatchObject({ code: 0, command: 'windows', running: { protocol: 1, ...app }, windows, displays, externalStage: 'stopped', errors: [] })
    expect(await live('windows')).toEqual({
      code: 0,
      stderr: SELECTION_LINE,
      stdout: `${APP_LINE}main #1: visible, focused, size 960x720 at -1200.5,80, loaded, always on top, showing stage
settings #3: visible, not focused, size 960x720, position unavailable, loaded, always on top unavailable, showing developers
display #1: 2560x1440 at 0,0, work area 2560x1400 at 0,0, scale 1.25
external stage stopped
`,
    })
  })

  it('reads every page of a long list, and lists nothing when a page fails', async () => {
    const windows = Array.from({ length: 300 }, (_, index) => windowOf(index + 1))
    const read = vi.fn((): InspectedWindows => ({ windows, displays: 'unavailable', externalStage: 'stopped' }))
    authorize({ windows: read })

    const listed = await liveJson('windows')
    expect(listed.windows).toEqual(windows)
    expect(listed).not.toHaveProperty('next')
    expect(read.mock.calls.length).toBeGreaterThan(1)

    let pages = 0
    read.mockImplementation(() => {
      if (pages++)
        throw new Error('canary-error')
      return { windows, displays: 'unavailable', externalStage: 'stopped' }
    })
    expect(await liveJson('windows')).toMatchObject({ code: 3, running: app, windows: null, displays: null, externalStage: null, errors: [{ code: 'answer-failed' }] })
  })
})

describe('airi-diagnostics layout', () => {
  const layout: Extract<InspectionReply<'layout'>, { ok: true }> = {
    ok: true,
    window: 3,
    viewport: { width: 420, height: 640.5 },
    regions: [
      { region: 'panel', state: 'measured', bounds: { x: 0, y: 48, width: 420, height: 500 }, visibility: 'clipped', overflow: { x: false, y: true }, scrollable: { x: false, y: true }, stacking: 'on-top', interaction: 'not-interactive' },
      { region: 'toolbar', state: 'unmeasured' },
      { region: 'composer', state: 'measured', bounds: { x: 8, y: 560, width: 404, height: 72 }, visibility: 'visible', overflow: { x: true, y: true }, scrollable: { x: false, y: false }, stacking: 'unmeasured', interaction: 'unmeasured' },
      { region: 'send', state: 'absent' },
    ],
  }

  it('measures the window with the ID, and says which parts are absent or unmeasured', async () => {
    const read = vi.fn(async () => layout)
    authorize({ layout: read })

    const { ok: _, ...measured } = layout
    expect(await liveJson('layout', '--window', '3')).toMatchObject({ code: 0, command: 'layout', running: app, layout: measured, errors: [] })
    expect(read).toHaveBeenCalledExactlyOnceWith(3, expect.any(AbortSignal))
    expect(await live('layout', '--window', '3')).toEqual({
      code: 0,
      stderr: SELECTION_LINE,
      stdout: `${APP_LINE}window #3, viewport 420x640.5
  panel: 420x500 at 0,48, clipped, overflows y, scrolls y, stacking on-top, interaction not-interactive
  toolbar: unmeasured
  composer: 404x72 at 8,560, visible, overflows x and y, stacking unmeasured, interaction unmeasured
  send: absent
`,
    })
  })

  it.each([
    ['window-not-found', 'The windows command lists them.'],
    ['window-closed', 'closed'],
    ['window-changed', 'Run the command again.'],
    ['layout-unavailable', 'does not measure'],
    ['layout-busy', 'another program'],
    ['layout-timeout', 'in time'],
  ] as const)('says %s and still names the build', async (code, text) => {
    authorize({ layout: async () => ({ ok: false, code }) })
    expect(await liveJson('layout', '--window', '3')).toMatchObject({ code: 3, running: app, layout: null, errors: [{ code }] })
    const shown = await live('layout', '--window', '3')
    expect(shown).toMatchObject({ code: 3, stdout: APP_LINE })
    expect(shown.stderr).toContain(text)
  })

  it('keeps the build when the session is stopped during the read, and finds none after it', async () => {
    authorize({ layout: () => {
      endpoint!.close()
      return new Promise(() => {})
    } })
    expect(await liveJson('layout', '--window', '3')).toMatchObject({ code: 3, running: app, layout: null, errors: [{ code: 'connection-lost' }] })
    expect(await liveJson('status')).toMatchObject({ code: 3, running: null, errors: [{ code: 'no-session' }] })
  })
})

describe('airi-diagnostics capture', () => {
  /** Three parts, and no two of them are the same. */
  const image = Buffer.from(Array.from({ length: 20_000 }, (_, index) => index % 251))
  let output: string

  beforeEach(() => {
    output = join(root, 'canary-shot.png')
  })

  const capture = () => liveJson('capture', '--window', '3', '--output', output)

  /** What main gives the endpoint after an approval. `take` steps in before each part, and `false` ends the approval. */
  const approve = (take: (part: number) => boolean | void = () => {}): RequestCapture => async (window) => {
    let sent = 0
    let part = 0
    return {
      ok: true,
      window,
      width: 1200,
      height: 900,
      bytes: image.length,
      read: (maxBytes) => {
        if (take(part++) === false)
          return null
        const chunk = image.subarray(sent, sent + maxBytes)
        sent += chunk.length
        return chunk
      },
    }
  }

  it('saves the approved image byte for byte in a new private file, and names no path', async () => {
    authorize({}, approve())
    expect(await capture()).toMatchObject({ code: 0, command: 'capture', running: { ...app, capture: true }, capture: { window: 3, width: 1200, height: 900, bytes: 20_000 }, errors: [] })
    expect(readFileSync(output).equals(image)).toBe(true)
    expect(lstatSync(output).mode & 0o777).toBe(0o600)

    unlinkSync(output)
    const shown = await runCommand(['capture', '--window', '3', '--output', 'canary-shot.png', '--profile', profile], { cwd: root })
    expect(shown).toEqual({ code: 0, stderr: SELECTION_LINE, stdout: `${APP_LINE}saved the approved screenshot of window #3, 1200x900 pixels, 20000 bytes\n` })
    expect(readFileSync(output).equals(image)).toBe(true)
  })

  it('waits for as long as AIRI gives the system and the user', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
      const time = new AbortController()
      setTimeout(() => time.abort(), ms)
      return time.signal
    })
    authorize({}, (window, signal) => {
      vi.advanceTimersByTime(70_000)
      return approve()(window, signal)
    })
    expect(await capture()).toMatchObject({ code: 0, errors: [] })
  })

  it('asks an AIRI without screenshots for none, and still reads the rest from it', async () => {
    const { session, expiresAtMs } = authorize()
    let received = ''
    await replacePeer(() => ({ ok: true, protocol: 1, session }), (context, client) => {
      client.on('data', (chunk) => {
        received += chunk.toString()
      })
      defineInvokeHandler(context, inspectionCallEvent('status'), () => ({ ok: true as const, session, expiresAt: new Date(expiresAtMs).toISOString(), capture: false, ...app }))
      defineInvokeHandler(context, inspectionCallEvent('windows'), () => ({ ok: true as const, windows: [windowOf(3)], displays: 'unavailable' as const, externalStage: 'stopped' as const, next: null }))
    })
    expect(await capture()).toMatchObject({ code: 3, running: { ...app, capture: false }, capture: null, errors: [{ code: 'capture-unsupported' }] })
    expect(received).toContain('airi:window-inspection:1:status')
    expect(received).not.toContain('Capture')
    expect(readdirSync(root)).not.toContain('canary-shot.png')
    expect(await liveJson('windows')).toMatchObject({ code: 0, windows: [{ id: 3 }], errors: [] })
  })

  /** The folder that `linked/..` leads to on the disk. Without a look at the disk, it reads as the folder of the link. */
  function linkFolder(): string {
    const real = join(root, 'real')
    mkdirSync(join(real, 'target'), { recursive: true })
    symlinkSync(join(real, 'target'), join(root, 'linked'))
    return real
  }

  it.each([['an absolute', () => `${root}/linked/../canary-shot.png`], ['a relative', () => 'linked/../canary-shot.png']])('follows the links of %s --output as the system does', async (_, path) => {
    const real = linkFolder()
    const args = ['capture', '--window', '3', '--output', path(), '--profile', profile, '--json']
    authorize({}, approve())
    expect(await runCommand(args, { cwd: root })).toMatchObject({ code: 0 })
    expect(readFileSync(join(real, 'canary-shot.png')).equals(image)).toBe(true)
    expect(readdirSync(root)).not.toContain('canary-shot.png')

    const request = vi.fn(approve())
    endpoint!.close()
    authorize({}, request)
    const again = await runCommand(args, { cwd: root })
    expect(again.code).toBe(2)
    expect(JSON.parse(again.stdout)).toMatchObject({ capture: null, errors: [{ code: 'output-exists' }] })
    expect(request).not.toHaveBeenCalled()
  })

  it('saves in the folder that it checked, also when a link in --output changes during the review', async () => {
    const real = linkFolder()
    output = join(root, 'linked', 'canary-shot.png')
    authorize({}, (window, signal) => {
      unlinkSync(join(root, 'linked'))
      symlinkSync(root, join(root, 'linked'))
      return approve()(window, signal)
    })
    expect(await capture()).toMatchObject({ code: 0, errors: [] })
    expect(readdirSync(join(real, 'target'))).toEqual(['canary-shot.png'])
    expect(readdirSync(root)).not.toContain('canary-shot.png')
  })

  it.each<{ place: string, arrange: () => void, code: number, error: string }>([
    { place: 'a file', arrange: () => writeFileSync(output, 'mine'), code: 2, error: 'output-exists' },
    { place: 'a link that leads nowhere', arrange: () => symlinkSync(join(root, 'nowhere'), output), code: 2, error: 'output-exists' },
    { place: 'a folder that does not exist', arrange: () => void (output = join(root, 'canary-missing', 'shot.png')), code: 3, error: 'output-not-writable' },
  ])('does not ask the user when --output is $place', async ({ arrange, code, error }) => {
    const request = vi.fn(approve())
    authorize({}, request)
    arrange()
    const files = readdirSync(root)
    expect(await capture()).toMatchObject({ code, running: app, capture: null, errors: [{ code: error }] })
    expect(await live('capture', '--window', '3', '--output', output)).toMatchObject({ code, stdout: APP_LINE })
    expect(request).not.toHaveBeenCalled()
    expect(readdirSync(root)).toEqual(files)
  })

  it.each([
    ['window-not-found', 'The windows command lists them.'],
    ['window-closed', 'closed'],
    ['window-changed', 'changed'],
    ['capture-not-selected', 'did not select'],
    ['capture-unavailable', 'hidden or minimized'],
    ['capture-busy', 'another screenshot'],
    ['capture-rejected', 'did not approve'],
    ['capture-timeout', 'within a minute'],
    ['capture-too-large', '16 MiB'],
    ['capture-failed', 'could not take'],
  ] as const)('says %s and makes no file', async (code, text) => {
    authorize({}, async () => ({ ok: false, code }))
    expect(await capture()).toMatchObject({ code: 3, running: app, capture: null, errors: [{ code }] })
    const shown = await live('capture', '--window', '3', '--output', output)
    expect(shown).toMatchObject({ code: 3, stdout: APP_LINE })
    expect(shown.stderr).toContain(text)
    expect(readdirSync(root)).not.toContain('canary-shot.png')
  })

  it.each<{ event: string, take: (part: number) => boolean | void, code: string }>([
    { event: 'the approval ends', take: part => part < 2, code: 'capture-ended' },
    { event: 'the session ends', take: (part) => {
      if (part === 2)
        endpoint!.close()
    }, code: 'connection-lost' },
  ])('makes no file when $event before the last part', async ({ take, code }) => {
    authorize({}, approve(take))
    expect(await capture()).toMatchObject({ code: 3, running: app, capture: null, errors: [{ code }] })
    expect(readdirSync(root)).not.toContain('canary-shot.png')
  })

  /** Another program puts its file at the name, also over a file that is there. */
  function takeName(): void {
    const other = join(root, 'other')
    writeFileSync(other, 'mine')
    renameSync(other, output)
  }
  const fail = (code: string) => {
    throw Object.assign(new Error(`${code}: failed at '${output}'`), { code })
  }

  it('does not report a file as saved that took the name during the write', async () => {
    authorize({}, approve())
    disk.duringWrite = takeName
    const files = readdirSync(root)
    expect(await capture()).toMatchObject({ code: 2, capture: null, errors: [{ code: 'output-exists' }] })
    expect(readFileSync(output, 'utf8')).toBe('mine')
    expect(readdirSync(root).sort()).toEqual([...files, 'canary-shot.png'].sort())
  })

  describe('in a folder that can share its files', () => {
    const usual = { ...mac }
    afterEach(() => {
      Object.assign(mac, usual)
    })

    it.each<{ file: string, shown: Partial<typeof mac> }>([
      { file: 'has only its mode', shown: {} },
      { file: 'has extended attributes', shown: { mark: '@' } },
      { file: 'inherits an ACL that only denies something', shown: { mark: '+', acl: ' 0: group:everyone inherited deny delete\n 1: ABCDEFAB-CDEF-ABCD-EFAB-CDEF0000000C inherited deny write,append\n' } },
    ])('saves on the APFS volume of a Mac when the file $file', async ({ shown }) => {
      Object.assign(mac, { platform: 'darwin', ...shown })
      authorize({}, approve())
      expect(await capture()).toMatchObject({ code: 0, errors: [] })
      expect(readFileSync(output).equals(image)).toBe(true)
    })

    it.each<{ reason: string, arrange: () => void }>([
      { reason: 'the drive ignores the mode', arrange: () => {
        disk.duringOpen = () => chmodSync(join(root, readdirSync(root).find(name => name.endsWith('.tmp'))!), 0o644)
      } },
      { reason: 'the file inherits an ACL that lets others read', arrange: () => Object.assign(mac, { platform: 'darwin', mark: '+', acl: ' 0: group:everyone inherited deny delete\n 1: group:staff inherited allow read\n' }) },
      { reason: 'the file has an ACL that is not shown', arrange: () => Object.assign(mac, { platform: 'darwin', mark: '+' }) },
      { reason: 'an entry of the ACL is not shown', arrange: () => Object.assign(mac, { platform: 'darwin', mark: '+', acl: ' 1: group:everyone inherited deny delete\n' }) },
      { reason: 'the mark after the mode is not known', arrange: () => Object.assign(mac, { platform: 'darwin', mark: '?' }) },
      { reason: 'the volume ignores owners', arrange: () => Object.assign(mac, { platform: 'darwin', volume: '/dev/disk3s5 on /data (apfs, local, nodev, nosuid, journaled, noowners)\n' }) },
      { reason: 'the volume is an SMB share', arrange: () => Object.assign(mac, { platform: 'darwin', device: '//user@192.0.2.10/share', volume: '//user@192.0.2.10/share on /data (smbfs, nodev, nosuid, mounted by user)\n' }) },
      { reason: 'the volume is not known', arrange: () => Object.assign(mac, { platform: 'darwin', volume: '' }) },
    ])('writes no part of the image when $reason', async ({ arrange }) => {
      authorize({}, approve())
      const files = readdirSync(root)
      disk.duringWrite = vi.fn()
      arrange()
      expect(await capture()).toMatchObject({ code: 3, capture: null, errors: [{ code: 'output-not-private' }] })
      expect(disk.duringWrite).not.toHaveBeenCalled()
      expect(readdirSync(root)).toEqual(files)
    })
  })

  it.each<{ event: string, step: 'duringOpen' | 'duringWrite' | 'beforeLink', stop: () => void }>([
    { event: 'the user presses Ctrl+C while the file opens', step: 'duringOpen', stop: () => process.emit('SIGINT') },
    { event: 'the user presses Ctrl+C during the write', step: 'duringWrite', stop: () => process.emit('SIGINT') },
    { event: 'the disk is full', step: 'duringWrite', stop: () => fail('ENOSPC') },
    { event: 'the drive has no hard links', step: 'beforeLink', stop: () => fail('EPERM') },
  ])('leaves no part of the image, and the file of another program, when $event', async ({ step, stop }) => {
    authorize({}, approve())
    const files = readdirSync(root)
    let shown = true
    disk[step] = () => {
      shown = readdirSync(root).includes('canary-shot.png')
      stop()
    }
    expect(await capture()).toMatchObject({ code: 3, capture: null, errors: [{ code: 'output-not-writable' }] })
    expect(shown).toBe(false)
    expect(readdirSync(root)).toEqual(files)

    disk[step] = () => {
      takeName()
      stop()
    }
    expect(await capture()).toMatchObject({ code: 3, capture: null, errors: [{ code: 'output-not-writable' }] })
    expect(readFileSync(output, 'utf8')).toBe('mine')
    expect(readdirSync(root).sort()).toEqual([...files, 'canary-shot.png'].sort())
  })

  it.each<{ event: string, step: 'duringWrite' | 'afterLink', stop: () => void, code: number, errors: object[], saved: boolean, text: string }>([
    { event: 'after a failed write', step: 'duringWrite', stop: () => fail('ENOSPC'), code: 3, errors: [{ code: 'output-not-writable' }], saved: false, text: 'The image was not saved, but' },
    { event: 'after the save', step: 'afterLink', stop: () => {}, code: 0, errors: [], saved: true, text: 'The image was saved, but' },
  ])('says that a hidden file can be left when its removal fails $event', async ({ step, stop, code, errors, saved, text }) => {
    const folder = join(root, 'canary-folder')
    mkdirSync(folder)
    output = join(folder, 'canary-shot.png')
    authorize({}, approve())
    disk[step] = () => {
      chmodSync(folder, 0o500)
      stop()
    }
    try {
      expect(await capture()).toMatchObject({ code, capture: saved ? { window: 3 } : null, errors, notices: [{ code: 'hidden-file-left', saved }] })
      expect(readdirSync(folder)).toHaveLength(saved ? 2 : 1)
      expect(readdirSync(folder).includes('canary-shot.png')).toBe(saved)

      chmodSync(folder, 0o700)
      output = join(folder, 'canary-other.png')
      const shown = await live('capture', '--window', '3', '--output', output)
      expect(shown.code).toBe(code)
      expect(shown.stderr).toContain(`notice hidden-file-left: ${text}`)
    }
    finally {
      chmodSync(folder, 0o700)
    }
  })

  it('keeps the whole file when the user presses Ctrl+C after it has its name', async () => {
    authorize({}, approve())
    const files = readdirSync(root)
    disk.afterLink = () => process.emit('SIGINT')
    expect(await capture()).toMatchObject({ code: 0, errors: [] })
    expect(readFileSync(output).equals(image)).toBe(true)
    expect(readdirSync(root).sort()).toEqual([...files, 'canary-shot.png'].sort())
  })
})

describe('a connection that ends during the read', () => {
  /** Timers and the clock stand still. The sockets are real. */
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  })

  const pass = (minutes: number) => vi.advanceTimersByTime(minutesToMilliseconds(minutes))
  const renew = () => endpoint!.renew(addMinutes(Date.now(), 15).getTime())

  /** Ends the access and leaves the discovery file, as a crash of AIRI does. */
  function crash(): void {
    const left = readFileSync(discoveryPath())
    endpoint!.close()
    writeFileSync(discoveryPath(), left, { mode: 0o600 })
  }

  it.each<{ name: string, duringStatus?: () => void, duringLayout: () => void, code: string }>([
    { name: 'its time is over', duringLayout: () => pass(15), code: 'session-expired' },
    { name: 'its time is over and the user started another one', duringLayout: () => {
      pass(15)
      authorize()
    }, code: 'session-expired' },
    { name: 'AIRI crashed after a renewal, before the later end', duringLayout: () => {
      pass(10)
      renew()
      pass(10)
      crash()
    }, code: 'connection-lost' },
    { name: 'AIRI crashed after a renewal, after the later end', duringLayout: () => {
      pass(10)
      renew()
      pass(10)
      crash()
      pass(10)
    }, code: 'session-expired' },
    { name: 'the user stopped it before the later end that the status named', duringStatus: () => {
      pass(10)
      renew()
    }, duringLayout: () => {
      pass(10)
      endpoint!.close()
    }, code: 'connection-lost' },
  ])('is $code when $name', async ({ code, duringLayout, duringStatus }) => {
    authorize({
      app: () => {
        duringStatus?.()
        return app
      },
      layout: () => {
        duringLayout()
        return new Promise(() => {})
      },
    })
    expect(await liveJson('layout', '--window', '3')).toMatchObject({ code: 3, running: app, layout: null, errors: [{ code }] })
  })

  it('is session-expired also before AIRI named the build, and leaves nothing to find', async () => {
    authorize({ app: () => {
      pass(15)
      return app
    } })
    expect(await liveJson('status')).toMatchObject({ code: 3, running: null, errors: [{ code: 'session-expired' }] })
    expect(readdirSync(profile)).toEqual([])
    expect(readdirSync(runtime)).toEqual([])
    expect(await liveJson('status')).toMatchObject({ code: 3, running: null, errors: [{ code: 'no-session' }] })
  })
})

describe('a live command without an answer', () => {
  it.each<{ name: string, arrange: () => unknown, error: object, code: number, text: string }>([
    { name: 'nobody authorized a session', arrange: () => {}, error: { code: 'no-session' }, code: 3, text: 'No live inspection runs in this profile.' },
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

it('only reads: it changes no file of the profile, and has no command that controls AIRI', async () => {
  const { session } = authorize()
  const before = { content: readFileSync(discoveryPath(), 'utf8'), files: readdirSync(profile), mtimeMs: lstatSync(discoveryPath()).mtimeMs }
  for (const command of [['status'], ['windows'], ['layout', '--window', '1']])
    await live(...command)
  for (const command of ['start', 'renew', 'stop', 'select', 'approve', 'eval', 'requestCapture'])
    expect(await liveJson(command)).toMatchObject({ code: 2, errors: [{ code: 'unknown-command' }] })
  for (const option of ['--secret', '--socket', '--selector'])
    expect(await liveJson('status', option, 'canary')).toMatchObject({ code: 2, errors: [{ code: 'unknown-option' }] })
  expect({ content: readFileSync(discoveryPath(), 'utf8'), files: readdirSync(profile), mtimeMs: lstatSync(discoveryPath()).mtimeMs }).toEqual(before)
  expect(await liveJson('status')).toMatchObject({ code: 0, running: { session } })
})
