import type { WebSocketEvent } from '@proj-airi/server-shared/types'

import type { Peer } from './types'

import { parse, stringify } from 'superjson'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { setupApp } from './index'

interface TestWebSocketHandler {
  open?: (peer: Peer) => void
  message?: (peer: Peer, message: { text: () => string }) => void
  close?: (peer: Peer, details?: { code?: number, reason?: string, wasClean?: unknown }) => void
}

interface TestWsServer {
  accept: (
    adapter: { id: string, send: (message: { text: () => string }) => void | number, close?: () => void },
    options: { state: { rawPeer: Peer } },
  ) => void
  peers: {
    get: (peerId: string) => { receive: (message: { text: () => string }) => void } | undefined
  }
  remove: (peerId: string, details?: { code?: number, reason?: string, wasClean?: unknown }) => void
}

const h3Mocks = vi.hoisted(() => ({
  handlers: new Map<string, unknown>(),
}))

vi.mock('h3', () => ({
  H3: class {
    get(path: string, handler: unknown) {
      h3Mocks.handlers.set(path, handler)
    }
  },
}))

vi.mock('@proj-airi/better-ws/server/h3', () => ({
  toH3Handler: vi.fn((server: TestWsServer, options: { state: (peer: Peer) => { rawPeer: Peer } }) => ({
    open(peer: Peer) {
      server.accept({
        id: peer.id,
        send: message => peer.send(message.text()),
        close: () => peer.close?.(),
      }, {
        state: options.state(peer),
      })
    },
    message(peer: Peer, message: { text: () => string }) {
      server.peers.get(peer.id)?.receive(message)
    },
    close(peer: Peer, details?: { code?: number, reason?: string, wasClean?: unknown }) {
      server.remove(peer.id, details)
    },
  })),
}))

function createPeer(id: string) {
  const sent: string[] = []
  const send: Peer['send'] = (data) => {
    sent.push(String(data))
  }

  return {
    peer: {
      id,
      send: vi.fn(send),
      close: vi.fn(),
      request: { url: `/ws?id=${id}` },
      remoteAddress: '127.0.0.1',
    } satisfies Peer,
    sent,
  }
}

function wsHandler() {
  const handler = h3Mocks.handlers.get('/ws') as TestWebSocketHandler | undefined
  if (!handler) {
    throw new Error('Expected setupApp to register a /ws websocket handler.')
  }

  return handler
}

function sendEvent(
  handler: TestWebSocketHandler,
  peer: Peer,
  event: WebSocketEvent,
) {
  handler.message?.(peer, { text: () => stringify(event) })
}

function decodeEvents(sent: string[]) {
  return sent.map(message => parse<WebSocketEvent>(message))
}

function createExtensionModuleAnnounceEvent(): WebSocketEvent {
  return {
    type: 'extension:module:announce',
    data: {
      name: 'memory',
      possibleEvents: [],
      identity: {
        id: 'memory-module-1',
        extension: {
          id: 'extension-1',
        },
      },
    },
    metadata: {
      source: {
        kind: 'plugin',
        id: 'extension-1',
        plugin: {
          id: 'extension-1',
        },
      },
      event: {
        id: 'announce-1',
      },
    },
  }
}

describe('setupApp websocket liveness', () => {
  beforeEach(() => {
    h3Mocks.handlers.clear()
    vi.useFakeTimers({ now: 0 })
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('broadcasts extension module unhealthy events from better-ws liveness checks', () => {
    let silentFor: number | undefined
    const runtime = setupApp({
      auth: { token: 'fixture' },
      heartbeat: { readTimeout: 22_000 },
      routing: {
        middleware: [({ peers }) => {
          silentFor = peers.get('module-peer')?.missedHeartbeats
        }],
      },
    })
    try {
      const handler = wsHandler()
      const observer = createPeer('observer')
      const modulePeer = createPeer('module-peer')
      const guest = createPeer('guest')
      const routeRequest = () => sendEvent(handler, observer.peer, { type: 'asset:get:request', data: { ref: 'airi-asset:abc' } } as WebSocketEvent)

      for (const { peer } of [observer, modulePeer, guest])
        handler.open?.(peer)
      for (const { peer } of [observer, modulePeer])
        sendEvent(handler, peer, { type: 'module:authenticate', data: { token: 'fixture' } } as WebSocketEvent)
      sendEvent(handler, modulePeer.peer, createExtensionModuleAnnounceEvent())
      observer.sent.length = 0

      // Checks run every 5 s, so the first check past the 22 s timeout is at 25 s.
      vi.advanceTimersByTime(24_999)
      routeRequest()
      expect(silentFor).toBe(0)
      expect(observer.sent).toEqual([])

      vi.advanceTimersByTime(1)
      routeRequest()
      expect(silentFor).toBe(25_000)
      expect(decodeEvents(observer.sent)).toEqual(expect.arrayContaining([
        expect.objectContaining({
          type: 'registry:modules:health:unhealthy',
          data: {
            name: 'memory',
            identity: {
              id: 'memory-module-1',
              extension: {
                id: 'extension-1',
              },
            },
            reason: 'heartbeat late',
          },
        }),
      ]))
      expect(guest.sent).toEqual([])
    }
    finally {
      runtime.dispose()
    }
  })

  it('de-announces expired extension modules when better-ws removes stale peers', () => {
    const runtime = setupApp({ heartbeat: { readTimeout: 20_000 } })
    const handler = wsHandler()
    const observer = createPeer('observer')
    const modulePeer = createPeer('module-peer')

    handler.open?.(observer.peer)
    handler.open?.(modulePeer.peer)
    sendEvent(handler, modulePeer.peer, createExtensionModuleAnnounceEvent())
    observer.sent.length = 0

    vi.advanceTimersByTime(25_000)
    handler.message?.(observer.peer, { text: () => 'pong' })
    observer.sent.length = 0
    vi.advanceTimersByTime(25_000)

    expect(modulePeer.peer.close).toHaveBeenCalledOnce()
    expect(decodeEvents(observer.sent)).toEqual(expect.arrayContaining([
      expect.objectContaining({
        type: 'extension:module:de-announced',
        data: expect.objectContaining({
          name: 'memory',
          reason: 'heartbeat expired',
        }),
      }),
    ]))

    runtime.dispose()
  })

  it('de-announces extension modules before accepting a same-id reconnect', () => {
    const runtime = setupApp({ heartbeat: { readTimeout: 20_000 } })
    const handler = wsHandler()
    const observer = createPeer('observer')
    const firstModulePeer = createPeer('module-peer')
    const secondModulePeer = createPeer('module-peer')

    handler.open?.(observer.peer)
    handler.open?.(firstModulePeer.peer)
    sendEvent(handler, firstModulePeer.peer, createExtensionModuleAnnounceEvent())
    observer.sent.length = 0

    handler.open?.(secondModulePeer.peer)

    expect(decodeEvents(observer.sent)).toEqual(expect.arrayContaining([
      expect.objectContaining({
        type: 'extension:module:de-announced',
        data: expect.objectContaining({
          name: 'memory',
          reason: 'connection closed',
        }),
      }),
    ]))

    runtime.dispose()
  })

  it('closes each raw peer once during runtime disposal', () => {
    const runtime = setupApp({ heartbeat: { readTimeout: 20_000 } })
    const handler = wsHandler()
    const peer = createPeer('peer-1')

    handler.open?.(peer.peer)
    runtime.dispose()

    expect(peer.peer.close).toHaveBeenCalledOnce()
  })
})

describe('setupApp event forwarding', () => {
  beforeEach(() => {
    h3Mocks.handlers.clear()
  })

  it.each([false, true])('excludes unauthenticated recipients with devtools bypass set to %s', (bypass) => {
    // Without the bypass, the decision targets the guest by id. With it, the runtime broadcasts.
    const middleware = vi.fn(() => ({ type: 'targets' as const, targetIds: new Set(['observer', 'guest']) }))
    const runtime = setupApp({ auth: { token: 'fixture' }, routing: { middleware: [middleware] } })
    try {
      const handler = wsHandler()
      const sender = createPeer('sender')
      const observer = createPeer('observer')
      const guest = createPeer('guest')
      for (const { peer } of [sender, observer, guest])
        handler.open?.(peer)
      for (const { peer } of [sender, observer])
        sendEvent(handler, peer, { type: 'module:authenticate', data: { token: 'fixture' } } as WebSocketEvent)

      const announcement = createExtensionModuleAnnounceEvent()
      if (announcement.type === 'extension:module:announce')
        announcement.data.identity.extension.labels = { devtools: 'true' }
      sendEvent(handler, sender.peer, announcement)
      middleware.mockClear()
      observer.sent.length = 0
      sendEvent(handler, sender.peer, {
        type: 'asset:get:request',
        data: { ref: 'airi-asset:abc' },
        route: { bypass },
      } as WebSocketEvent)

      expect(middleware).toHaveBeenCalledTimes(bypass ? 0 : 1)
      expect(decodeEvents(observer.sent)).toMatchObject([{ type: 'asset:get:request' }])
      expect(guest.sent).toEqual([])
    }
    finally {
      runtime.dispose()
    }
  })

  it('stamps the sending connection on a forwarded event and replaces a claimed sender', () => {
    const runtime = setupApp()
    const handler = wsHandler()
    const observer = createPeer('observer')
    const modulePeer = createPeer('module-peer')

    handler.open?.(observer.peer)
    handler.open?.(modulePeer.peer)
    sendEvent(handler, modulePeer.peer, createExtensionModuleAnnounceEvent())
    observer.sent.length = 0

    sendEvent(handler, modulePeer.peer, {
      type: 'asset:get:request',
      data: { ref: 'airi-asset:abc' },
      metadata: {
        source: { kind: 'plugin', id: 'someone-else', plugin: { id: 'someone-else' } },
        event: { id: 'request-1' },
        sender: { peerId: 'observer', modules: ['stage'] },
      },
    } as WebSocketEvent)

    expect(decodeEvents(observer.sent)).toEqual([
      expect.objectContaining({
        type: 'asset:get:request',
        metadata: expect.objectContaining({ sender: { peerId: 'module-peer', modules: ['memory'] } }),
      }),
    ])

    runtime.dispose()
  })
})
