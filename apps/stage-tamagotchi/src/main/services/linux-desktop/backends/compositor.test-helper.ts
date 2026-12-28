import type { Server, Socket } from 'node:net'

import type { PrivateBus } from '../session/private-bus.test-helper'

import { Buffer } from 'node:buffer'
import { once } from 'node:events'
import { mkdir } from 'node:fs/promises'
import { createServer } from 'node:net'
import { join } from 'node:path'
import { pid } from 'node:process'

import { encodeFrame } from './sway/ipc'

/** KWin's scripting API on a private bus. It records loaded scripts and answers as the bridge script would. */
export class FakeKwin {
  readonly loaded = new Map<number, string>()
  readonly reachedRun = new EventTarget()

  constructor(private readonly bus: PrivateBus) {}

  async start(hello = true, api = 'plasma6') {
    const { bus, loaded } = this
    await bus.name('org.kde.KWin')
    const owner = await bus.service.getNameOwner('ai.airi.SessionClient')
    bus.service.exportObject('/Scripting', {
      name: 'org.kde.kwin.Scripting',
      methods: {
        loadScript: { signature: 'ss', outSignature: 'i', handler: (_path, name) => {
          const id = loaded.size + 1
          loaded.set(id, String(name))
          return id
        } },
        unloadScript: { signature: 's', outSignature: 'b', handler: (name) => {
          for (const [id, plugin] of loaded) {
            if (plugin === name)
              loaded.delete(id)
          }
          return true
        } },
        isScriptLoaded: { signature: 's', outSignature: 'b', handler: name => [...loaded.values()].includes(String(name)) },
      },
    }, { allowedSender: () => owner })
    bus.method('/Scripting/Script1', 'org.kde.kwin.Script', 'run', '', '', async () => {
      this.reachedRun.dispatchEvent(new Event('run'))
      if (hello)
        await this.push('Hello', { api })
    })
    for (const id of [2, 3, 4])
      bus.method(`/Scripting/Script${id}`, 'org.kde.kwin.Script', 'run', '', '', () => {})
  }

  push(member: string, payload: unknown) {
    return this.bus.service.call({
      destination: `ai.moeru.airi.LinuxDesktop.p${pid}`,
      path: '/bridge',
      interface: 'ai.moeru.airi.LinuxDesktop1',
      member,
      signature: 's',
      body: [JSON.stringify(payload)],
    })
  }

  /** Gives up the compositor's bus name, as a KWin exit does. */
  exit() {
    return this.bus.service.call({
      destination: 'org.freedesktop.DBus',
      path: '/org/freedesktop/DBus',
      interface: 'org.freedesktop.DBus',
      member: 'ReleaseName',
      signature: 's',
      body: ['org.kde.KWin'],
    })
  }
}

/** The compositor sockets of one test. `close` ends every connection and server. */
export class FakeSockets {
  readonly open = new Set<Socket>()
  private readonly servers: Server[] = []

  async listen(path: string, onSocket: (socket: Socket) => void) {
    const server = createServer((socket) => {
      this.open.add(socket)
      socket.on('error', () => socket.destroy())
      socket.on('close', () => this.open.delete(socket))
      onSocket(socket)
    })
    this.servers.push(server)
    server.listen(path)
    await once(server, 'listening')
  }

  disconnect() {
    for (const socket of this.open)
      socket.destroy()
  }

  async close() {
    this.disconnect()
    await Promise.all(this.servers.splice(0).map(server => new Promise<void>(resolve => server.close(() => resolve()))))
  }

  /** Sway's IPC socket. `reply.tree` is read on each request, so a test can change it. */
  async sway(path: string, reply: { tree: unknown, outputs: unknown }) {
    await this.listen(path, (socket) => {
      let buffered = Buffer.alloc(0)
      socket.on('data', (chunk: Buffer) => {
        buffered = Buffer.concat([buffered, chunk])
        while (buffered.length >= 14 && buffered.length >= 14 + buffered.readUInt32LE(6)) {
          const type = buffered.readUInt32LE(10)
          buffered = buffered.subarray(14 + buffered.readUInt32LE(6))
          socket.write(type === 2 ? encodeFrame(2, { success: true }) : type === 3 ? encodeFrame(3, reply.outputs) : encodeFrame(4, reply.tree))
        }
      })
    })
  }

  /** Hyprland's request and event sockets. `replies` is read on each request, so a test can change it. */
  async hyprland(runtimeDir: string, signature: string, replies: Record<string, unknown>) {
    const path = join(runtimeDir, 'hypr', signature)
    await mkdir(path, { recursive: true })
    const events: Socket[] = []
    const requests: string[] = []
    await this.listen(join(path, '.socket.sock'), socket => socket.once('data', (chunk) => {
      requests.push(chunk.toString())
      socket.end(JSON.stringify(replies[chunk.toString()] ?? null))
    }))
    await this.listen(join(path, '.socket2.sock'), socket => events.push(socket))
    return { events, requests }
  }
}
