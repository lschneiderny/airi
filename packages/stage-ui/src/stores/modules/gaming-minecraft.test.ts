import type { ClientConnector, ExtensionModuleIdentity, WebSocketEvent, WebSocketEventOptionalSource } from '@proj-airi/server-sdk'
import type { Pinia } from 'pinia'
import type { SyncedPiniaRuntime } from 'pinia-plugin-synced'

import type { ContextMessage } from '../../types/chat'

import { Client, ContextUpdateStrategy, createTextProtocolConnector, parseEvent, stringifyEvent } from '@proj-airi/server-sdk'
import { createPinia, disposePinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { AiriBridge as SenderBridge } from '../../../../../integrations/minecraft/src/airi/airi-bridge'
import { MinecraftContextService as SenderStatusService } from '../../../../../integrations/minecraft/src/airi/minecraft-context-service'
import { StageRegistrations as SenderRegistrations } from '../../../../../integrations/minecraft/src/airi/stage-registrations'
import { createEventBus as createSenderEventBus } from '../../../../../integrations/minecraft/src/cognitive/event-bus'
import { setupApp } from '../../../../server-runtime/src'
import { endTenures, holdTenure } from '../../test/leader-tenure'
import { useModsServerChannelStore } from '../mods/api/channel-server'
import { useContextBridgeStore } from '../mods/api/context-bridge'
import { createContextChannel } from '../mods/api/context-channel'
import { useSituationStore } from '../situation'
import { useMinecraftStore } from './gaming-minecraft'

// The bridge, the server channel, the situation and the Minecraft store are real. The chat side takes no part here.
vi.mock('./airi-card', async () => {
  const { defineStore } = await import('pinia')
  return { useAiriCardStore: defineStore('airi-card', { state: () => ({ activeCardId: 'default', cards: new Map<string, unknown>() }) }) }
})
vi.mock('../character', () => ({ useCharacterOrchestratorStore: () => ({}), useCharacterStore: () => ({}) }))
vi.mock('../chat', async () => {
  const { createChatHooks } = await import('@proj-airi/core-agent')
  return { useChatStore: () => createChatHooks() }
})
vi.mock('../chat/session-store', () => ({ useChatSessionStore: () => ({}) }))
vi.mock('../chat/stream-store', () => ({ useChatStreamStore: () => ({}) }))

const TOKEN = 'synthetic-token'
const MINECRAFT = 'minecraft-bot'
const ONLINE = 'Bot online: Airi'

let pinia: Pinia
const cleanups: Array<() => void> = []

/** Lets every message arrive. The transport delivers in microtasks, and time is fake. */
const settle = () => vi.advanceTimersByTimeAsync(1)

/** The real server runtime behind an in-memory transport that keeps the order of messages. */
async function createServer(token = '') {
  const runtime = setupApp({ auth: { token } })
  cleanups.push(runtime.dispose)
  const { crossws: hooks } = await runtime.app.fetch(new Request('http://localhost/ws')) as unknown as {
    crossws: Record<'open' | 'message' | 'close', (peer: object, detail?: object) => void>
  }
  let connections = 0

  function link() {
    /** The event types that do not reach this client. */
    const lost = new Set<string>()
    let halfOpen = false
    let drop = () => {}
    let receive = (_event: object) => {}
    const connector: ClientConnector<string> = {
      connect(events) {
        let open = true
        const later = (run: () => void) => queueMicrotask(() => open && run())
        const peer = {
          id: `connection-${++connections}`,
          request: { url: '/ws' },
          send: (message: string) => later(() => lost.has(parseEvent(message).type) || events.message(message)),
          close: () => drop(),
        }
        drop = () => {
          if (!open)
            return
          open = false
          hooks.close(peer, { code: 1006 })
          events.close({ code: 1006 })
        }
        receive = event => peer.send(stringifyEvent(event as WebSocketEvent))
        hooks.open(peer)
        return { send: message => later(() => halfOpen || hooks.message(peer, { text: () => message })), close: drop }
      },
    }
    return {
      connector,
      lost,
      drop: () => drop(),
      /** Delivers a message that the server does not send in this test. */
      receive: (event: object) => receive(event),
      /** From now on the server hears nothing from this client, and does not know yet that it is gone. */
      goSilent: () => { halfOpen = true },
      recover: () => { halfOpen = false },
    }
  }

  /** A module with the real SDK client, as the Minecraft integration connects. */
  async function join(id: string, { name = MINECRAFT, identity = { id, extension: { id: name } } as ExtensionModuleIdentity, ...options }: { name?: string, identity?: ExtensionModuleIdentity, token?: string, handshake?: 'manual' } = {}) {
    const { connector, ...connection } = link()
    const client = new Client({ name, identity, token, connector: createTextProtocolConnector(connector), autoConnect: false, autoReconnect: false, heartbeat: { readTimeout: 600_000, pingInterval: 20_000 }, ...options })
    cleanups.push(() => client.close())
    let stages: string[] = []
    client.onEvent('registry:modules:sync', ({ data }) => {
      stages = data.modules.filter(module => module.name.startsWith('proj-airi:stage-')).map(module => module.identity.id)
    })
    await client.connect()
    await settle()
    return {
      ...connection,
      client,
      /** Sends the status that the integration addresses to each registered Stage. */
      async sendStatus(text = ONLINE) {
        client.send({ type: 'context:update', data: { id: `${id}-status`, contextId: 'minecraft:status', lane: 'minecraft:status', text, strategy: ContextUpdateStrategy.ReplaceSelf, destinations: stages.map(stage => `instance:${stage}`) } } as WebSocketEventOptionalSource)
        await settle()
      },
      /** Sends another update, which replaces the status in the context of this module. */
      async sendEvent(text: string) {
        client.send({ type: 'context:update', data: { id: text, contextId: 'game', lane: 'game', text, strategy: ContextUpdateStrategy.ReplaceSelf } } as WebSocketEventOptionalSource)
        await settle()
      },
    }
  }

  /** The Minecraft integration as its `main.ts` builds it, with an online bot. It addresses its status by itself. */
  async function joinIntegration(id: string) {
    const { connector, ...connection } = link()
    const client = new Client({ name: MINECRAFT, identity: { id, extension: { id: MINECRAFT } }, token, connector: createTextProtocolConnector(connector), autoConnect: false, autoReconnect: false })
    cleanups.push(() => client.close())
    const stageRegistrations = new SenderRegistrations(client)
    await client.connect()
    const airiBridge = new SenderBridge(client, createSenderEventBus())
    const service = new SenderStatusService({ airiBridge, stageRegistrations, serverHost: '192.0.2.10', serverPort: 25565 })
    airiBridge.init()
    service.init()
    cleanups.push(() => {
      service.destroy()
      airiBridge.destroy()
    })
    service.bindBot({ username: 'Airi', bot: { health: 20 } })
    await settle()
    return { ...connection, service }
  }

  return { token, link, join, joinIntegration }
}
type Server = Awaited<ReturnType<typeof createServer>>

/** Connects the server channel of this window. Nothing listens to it before `startBridge`. */
async function connectStage({ link, token }: Server) {
  const { connector, ...connection } = link()
  void useModsServerChannelStore().initialize({ token, connector: () => connector })
  await settle()
  return connection
}

/** Starts the listeners as the app does: the context bridge starts the Minecraft store after the channel connected. */
async function startBridge() {
  await useContextBridgeStore().initialize()
  await settle()
}

function presence() {
  const { configured, serviceConnected } = useMinecraftStore()
  return configured ? serviceConnected ? 'online' : 'offline' : 'absent'
}
/** Starts the store again, as a listener that comes late. It has to show what the running store showed. */
function restartStore() {
  useMinecraftStore().dispose()
  useMinecraftStore().initialize()
}
const healthEvent = (health: 'healthy' | 'unhealthy') => ({ type: `registry:modules:health:${health}`, data: { name: MINECRAFT, identity: { id: 'minecraft-1', extension: { id: MINECRAFT } } } })
const contextOf = (id: string) => useSituationStore().state.contexts[`${MINECRAFT}:${id}`]?.text
const topicsOf = (id: string) => useSituationStore().state.events.filter(({ topicKey }) => topicKey === `context:${MINECRAFT}:${id}`).map(({ id, text, atMs }) => ({ id, text, atMs }))

describe('minecraft service on the Stage', () => {
  beforeEach(() => {
    vi.stubEnv('LOG_LEVEL', 'error')
    vi.useFakeTimers()
    pinia = createPinia()
    setActivePinia(pinia)
    holdTenure({ isLeader: () => true, onLeadershipChange: (listener: (isLeader: boolean) => void) => {
      listener(true)
      return () => {}
    } } as SyncedPiniaRuntime, useSituationStore())
  })

  afterEach(async () => {
    endTenures()
    await useContextBridgeStore().dispose()
    useMinecraftStore().dispose()
    useModsServerChannelStore().dispose()
    for (const cleanup of cleanups.splice(0).reverse())
      cleanup()
    disposePinia(pinia)
    vi.useRealTimers()
    vi.unstubAllEnvs()
  })

  it.each([
    ['', 'the Stage'],
    ['', 'Minecraft'],
    [TOKEN, 'the Stage'],
    [TOKEN, 'Minecraft'],
  ])('is online from its registration until it leaves, and again under the same id (token: "%s", first: %s)', async (token, first) => {
    const server = await createServer(token)
    if (first === 'the Stage') {
      await connectStage(server)
      await startBridge()
      expect(presence()).toBe('absent')
    }
    const minecraft = await server.join('minecraft-1')
    if (first === 'Minecraft') {
      await connectStage(server)
      await startBridge()
    }
    await minecraft.sendStatus()
    expect(presence()).toBe('online')
    expect(contextOf('minecraft-1')).toBe(ONLINE)

    minecraft.drop()
    await settle()
    expect(presence()).toBe('absent')
    expect(contextOf('minecraft-1')).toBeUndefined()

    await server.join('minecraft-1')
    expect(presence()).toBe('online')
  })

  it.each(['healthy', 'unhealthy'] as const)('stays absent when a late listener gets an old %s event of a service that left', async (health) => {
    const server = await createServer()
    const stage = await connectStage(server)
    const minecraft = await server.join('minecraft-1')
    stage.receive(healthEvent(health))
    // Only the snapshot tells the Stage that the service left.
    stage.lost.add('extension:module:de-announced')
    minecraft.drop()
    await settle()

    await startBridge()
    expect(presence()).toBe('absent')
  })

  it('is online after a new registration, although a late listener could get the old unhealthy event', async () => {
    const server = await createServer()
    const stage = await connectStage(server)
    const minecraft = await server.join('minecraft-1')
    stage.receive(healthEvent('unhealthy'))
    minecraft.drop()
    await server.join('minecraft-1')

    await startBridge()
    expect(presence()).toBe('online')
  })

  it('follows the health of a registered service until the server drops it', async () => {
    const server = await createServer()
    const stage = await connectStage(server)
    await startBridge()
    const minecraft = await server.join('minecraft-1')

    minecraft.goSilent()
    await vi.advanceTimersByTimeAsync(80_000)
    expect(presence()).toBe('offline')
    stage.receive(healthEvent('healthy'))
    await settle()
    expect(presence()).toBe('online')

    await vi.advanceTimersByTimeAsync(60_000)
    expect(presence()).toBe('absent')
  })

  it('keeps a service and its status when the server drops the old connection after the new one registered', async () => {
    const server = await createServer()
    await connectStage(server)
    await startBridge()
    const old = await server.join('minecraft-1')
    old.goSilent()
    await vi.advanceTimersByTimeAsync(50_000)
    const replacement = await server.join('minecraft-1')
    await replacement.sendStatus()

    // The old connection is unhealthy after 60 s and closed after 120 s.
    await vi.advanceTimersByTimeAsync(30_000)
    expect(presence()).toBe('online')
    await vi.advanceTimersByTimeAsync(60_000)
    expect(presence()).toBe('online')
    expect(contextOf('minecraft-1')).toBe(ONLINE)

    // A listener that starts now gets no health of the old connection.
    restartStore()
    expect(presence()).toBe('online')

    replacement.drop()
    await settle()
    expect(presence()).toBe('absent')
    expect(contextOf('minecraft-1')).toBeUndefined()
  })

  it('keeps a silent service offline while other modules change, until it registers again', async () => {
    const server = await createServer()
    await connectStage(server)
    await startBridge()
    const minecraft = await server.join('minecraft-1')
    const other = await server.join('other-1', { name: 'other' })
    minecraft.goSilent()
    other.goSilent()
    await vi.advanceTimersByTimeAsync(80_000)
    expect(presence()).toBe('offline')
    restartStore()
    expect(presence()).toBe('offline')

    other.drop()
    await server.join('other-2', { name: 'other' })
    expect(presence()).toBe('offline')
    restartStore()
    expect(presence()).toBe('offline')

    minecraft.recover()
    minecraft.client.send({ type: 'extension:module:announce', data: { name: MINECRAFT, identity: { id: 'minecraft-1', extension: { id: MINECRAFT } }, possibleEvents: [] } })
    await settle()
    expect(presence()).toBe('online')
    restartStore()
    expect(presence()).toBe('online')
  })

  it.each(['before', 'after'])('drops the health of a service that left %s its new registration, when only snapshots report both', async (departure) => {
    const server = await createServer()
    const stage = await connectStage(server)
    await startBridge()
    const old = await server.join('minecraft-1')
    old.goSilent()
    await vi.advanceTimersByTimeAsync(80_000)
    expect(presence()).toBe('offline')

    stage.lost.add('extension:module:announced')
    stage.lost.add('extension:module:de-announced')
    if (departure === 'before')
      old.drop()
    await server.join('minecraft-1')
    expect(presence()).toBe('online')
    restartStore()
    expect(presence()).toBe('online')

    old.drop()
    await settle()
    expect(presence()).toBe('online')
    restartStore()
    expect(presence()).toBe('online')
  })

  it('ignores a health event that arrives before the registration of its service', async () => {
    const server = await createServer()
    const stage = await connectStage(server)
    await startBridge()
    stage.receive(healthEvent('unhealthy'))
    await settle()
    expect(presence()).toBe('absent')

    stage.lost.add('extension:module:announced')
    await server.join('minecraft-1')
    expect(presence()).toBe('online')
    restartStore()
    expect(presence()).toBe('online')
  })

  it('drops the health of an old connection when only a snapshot reports its end', async () => {
    const server = await createServer()
    const stage = await connectStage(server)
    await startBridge()
    const old = await server.join('minecraft-1')
    old.goSilent()
    await vi.advanceTimersByTimeAsync(50_000)
    await server.join('minecraft-1')
    stage.lost.add('extension:module:de-announced')

    // The old connection is unhealthy after 60 s and closed after 120 s.
    await vi.advanceTimersByTimeAsync(90_000)
    expect(presence()).toBe('online')
    restartStore()
    expect(presence()).toBe('online')
  })

  it('keeps one service when another one leaves', async () => {
    const server = await createServer()
    await connectStage(server)
    await startBridge()
    const services = [await server.join('minecraft-1'), await server.join('minecraft-2')]
    for (const service of services)
      await service.sendStatus()

    services[0].drop()
    await settle()
    expect(presence()).toBe('online')
    expect(contextOf('minecraft-1')).toBeUndefined()
    expect(contextOf('minecraft-2')).toBe(ONLINE)
  })

  it('follows announcements and withdrawals when the snapshots are missed', async () => {
    const server = await createServer()
    const stage = await connectStage(server)
    await startBridge()
    stage.lost.add('registry:modules:sync')

    const minecraft = await server.join('minecraft-1')
    expect(presence()).toBe('online')
    minecraft.drop()
    await settle()
    expect(presence()).toBe('absent')
  })

  it('shows a late listener a service that registered, when the snapshot of the registration was missed', async () => {
    const server = await createServer()
    const stage = await connectStage(server)
    stage.lost.add('registry:modules:sync')
    await server.join('minecraft-1')

    await startBridge()
    expect(presence()).toBe('online')
  })

  it.each(['late', 'restarted'])('does not show a %s listener a service that left, when the snapshot of the departure was missed', async (listener) => {
    const server = await createServer()
    const stage = await connectStage(server)
    if (listener === 'restarted')
      await startBridge()
    const minecraft = await server.join('minecraft-1')
    stage.lost.add('registry:modules:sync')
    minecraft.drop()
    await settle()

    useMinecraftStore().dispose()
    await startBridge()
    useMinecraftStore().initialize()
    expect(presence()).toBe('absent')
  })

  it.each([
    'its registration',
    'a second announcement on its connection',
    'the first snapshot of the Stage',
    'a snapshot after another module left',
    'a snapshot after another module left, whose withdrawal was missed',
  ])('counts a replacement whose snapshot was missed, after %s', async (known) => {
    const server = await createServer()
    const connect = async () => {
      const stage = await connectStage(server)
      await startBridge()
      return stage
    }
    const early = known === 'the first snapshot of the Stage' ? undefined : await connect()
    const other = await server.join('other-1', { name: 'other' })
    const old = await server.join('minecraft-1')
    const stage = early ?? await connect()
    if (known === 'a second announcement on its connection')
      old.client.send({ type: 'extension:module:announce', data: { name: MINECRAFT, identity: { id: 'minecraft-1', extension: { id: MINECRAFT } }, possibleEvents: [] } })
    if (known.endsWith('whose withdrawal was missed'))
      stage.lost.add('extension:module:de-announced')
    if (known.startsWith('a snapshot after another module left'))
      other.drop()
    await settle()
    stage.lost.clear()

    stage.lost.add('registry:modules:sync')
    const replacement = await server.join('minecraft-1')
    await replacement.sendStatus()
    old.drop()
    await settle()
    expect(presence()).toBe('online')
    expect(contextOf('minecraft-1')).toBe(ONLINE)

    // One connection was left, so no announcement was counted twice.
    replacement.drop()
    await settle()
    expect(presence()).toBe('absent')
    expect(contextOf('minecraft-1')).toBeUndefined()
  })

  it('recovers from the next snapshot when a registration or a departure was missed, or its state was reset', async () => {
    const server = await createServer()
    const stage = await connectStage(server)
    await startBridge()
    const events = ['registry:modules:sync', 'extension:module:announced', 'extension:module:de-announced']
    for (const event of events)
      stage.lost.add(event)
    const minecraft = await server.join('minecraft-1')
    expect(presence()).toBe('absent')
    stage.lost.clear()
    await server.join('other-1', { name: 'other' })
    expect(presence()).toBe('online')

    useMinecraftStore().resetState()
    expect(presence()).toBe('absent')
    await server.join('other-2', { name: 'other' })
    expect(presence()).toBe('online')

    await minecraft.sendStatus()
    for (const event of events)
      stage.lost.add(event)
    minecraft.drop()
    await settle()
    stage.lost.clear()
    await server.join('other-3', { name: 'other' })
    expect(presence()).toBe('absent')
    expect(contextOf('minecraft-1')).toBeUndefined()
  })

  it.each([
    ['the snapshot', 'extension:module:de-announced'],
    ['the withdrawal and the announcement', 'registry:modules:sync'],
  ])('follows a module that registers under another name, when only %s reports it', async (_reported, lost) => {
    const server = await createServer()
    const stage = await connectStage(server)
    await startBridge()
    const module = await server.join('minecraft-1')
    await module.sendStatus()
    const rename = async (name: string) => {
      module.client.send({ type: 'extension:module:announce', data: { name, identity: { id: 'minecraft-1', extension: { id: MINECRAFT } }, possibleEvents: [] } })
      await settle()
    }

    stage.lost.add(lost)
    await rename('other')
    expect(presence()).toBe('absent')
    expect(contextOf('minecraft-1')).toBeUndefined()
    restartStore()
    expect(presence()).toBe('absent')

    await rename(MINECRAFT)
    expect(presence()).toBe('online')
    expect(contextOf('minecraft-1')).toBeUndefined()
    await module.sendStatus()
    expect(contextOf('minecraft-1')).toBe(ONLINE)

    // It is one connection throughout.
    stage.lost.clear()
    module.drop()
    await settle()
    expect(presence()).toBe('absent')
    expect(contextOf('minecraft-1')).toBeUndefined()
  })

  it('is absent after a request, a rejected registration or the registration of another module', async () => {
    const server = await createServer(TOKEN)
    await connectStage(server)
    await startBridge()

    const observer = await server.join('observer', { handshake: 'manual' })
    observer.client.send({ type: 'module:authenticate', data: { token: TOKEN } })
    observer.client.send({ type: 'module:announce', data: { name: MINECRAFT, identity: { id: 'observer', kind: 'plugin', plugin: { id: MINECRAFT } }, possibleEvents: [] } })
    await settle()
    expect(presence()).toBe('absent')
    await expect(server.join('no-token', { token: '' })).rejects.toThrow()
    await expect(server.join('wrong-token', { token: 'wrong' })).rejects.toThrow()
    await expect(server.join('no-extension', { identity: { id: 'no-extension' } as ExtensionModuleIdentity })).rejects.toThrow()
    await server.join('other', { name: 'other' })
    expect(presence()).toBe('absent')

    await server.join('minecraft-1')
    expect(presence()).toBe('online')
  })

  it('holds one current status and raises one topic for it when the status arrives twice', async () => {
    const server = await createServer()
    await connectStage(server)
    await startBridge()
    const minecraft = await server.join('minecraft-1')
    await minecraft.sendStatus('Bot offline')
    await minecraft.sendStatus()
    const raised = topicsOf('minecraft-1')
    expect(raised.map(({ text }) => text)).toEqual([ONLINE])

    await vi.advanceTimersByTimeAsync(1000)
    await minecraft.sendStatus()
    expect(topicsOf('minecraft-1')).toEqual(raised)
    expect(contextOf('minecraft-1')).toBe(ONLINE)
    expect(useMinecraftStore().trafficEntries).toEqual([])
  })

  it.each([
    ['', 'before the integration'],
    ['', 'before the status'],
    ['', 'after the status'],
    [TOKEN, 'before the integration'],
    [TOKEN, 'before the status'],
    [TOKEN, 'after the status'],
  ])('holds the status that the integration sends once, whenever the bridge starts (token: "%s", %s)', async (token, starts) => {
    const server = await createServer(token)
    const statuses: string[] = []
    cleanups.push(useModsServerChannelStore().onContextUpdate(({ data }) => {
      statuses.push(data.text.split('\n')[0])
    }))
    if (starts === 'before the integration') {
      await connectStage(server)
      await startBridge()
    }
    const minecraft = await server.joinIntegration('minecraft-1')
    if (starts === 'before the status') {
      const connecting = connectStage(server)
      await startBridge()
      await connecting
    }
    if (starts === 'after the status') {
      await connectStage(server)
      expect(statuses).toEqual([ONLINE])
      await startBridge()
    }
    expect(statuses.at(-1)).toBe(ONLINE)
    expect(contextOf('minecraft-1') ?? '').toContain(ONLINE)
    expect(topicsOf('minecraft-1')).toHaveLength(1)

    minecraft.service.unbindBot()
    await settle()
    expect(contextOf('minecraft-1') ?? '').toContain('Bot offline')
    minecraft.drop()
    await settle()
    expect(presence()).toBe('absent')
    expect(contextOf('minecraft-1')).toBeUndefined()
  })

  it.each([
    ['leaves', undefined],
    ['registers again', undefined],
    ['changes its status', 'Bot offline'],
    ['does nothing', ONLINE],
  ])('corrects the status at the next start of the bridge, when the service %s in between', async (change, status) => {
    const server = await createServer()
    await connectStage(server)
    await startBridge()
    const minecraft = await server.join('minecraft-1')
    await minecraft.sendStatus()
    const raised = topicsOf('minecraft-1')
    // A service that leaves takes its later updates with it too.
    if (change === 'leaves' || change === 'registers again')
      await minecraft.sendEvent('A creeper is near.')
    await useContextBridgeStore().dispose()

    if (change === 'changes its status')
      await minecraft.sendStatus('Bot offline')
    if (change === 'leaves' || change === 'registers again')
      minecraft.drop()
    await settle()
    if (change === 'registers again')
      await server.join('minecraft-1')
    const second = await server.join('minecraft-2')
    await second.sendStatus('Bot online: second')

    await vi.advanceTimersByTimeAsync(1000)
    await startBridge()
    expect(contextOf('minecraft-1')).toBe(status)
    expect(contextOf('minecraft-2')).toBe('Bot online: second')
    if (change === 'does nothing')
      expect(topicsOf('minecraft-1')).toEqual(raised)
  })

  it('gives a late bridge no other update, and does not put an older status over one', async () => {
    const server = await createServer()
    await connectStage(server)
    const minecraft = await server.join('minecraft-1')
    const update = async (text: string, source?: ExtensionModuleIdentity) => {
      minecraft.client.send({ type: 'context:update', data: { id: text, contextId: text, lane: source ? 'minecraft:status' : 'game', text, strategy: ContextUpdateStrategy.ReplaceSelf }, ...(source && { metadata: { source } }) } as WebSocketEventOptionalSource)
      await settle()
    }
    // A module that names another one as the source of its status speaks for itself only.
    await server.join('other-1', { name: 'other' })
    await update('Forged', { id: 'other-1', extension: { id: 'other' } })
    await update('A creeper is near.')
    await startBridge()
    expect(Object.keys(useSituationStore().state.contexts).filter(key => !key.startsWith('system:'))).toEqual([])

    await minecraft.sendStatus()
    await update('A creeper is near.')
    await useContextBridgeStore().dispose()
    await startBridge()
    expect(contextOf('minecraft-1')).toBe('A creeper is near.')
  })

  it.each([
    ['the connection drops', 'running'],
    ['the connection drops', 'late'],
    ['the channel is disposed', 'running'],
    ['the channel is disposed', 'late'],
  ])('shows no service and no status after %s, and both again from the next connection (listeners: %s)', async (end, listeners) => {
    const server = await createServer()
    const stage = await connectStage(server)
    await startBridge()
    const minecraft = await server.joinIntegration('minecraft-1')
    const other = await server.join('other-1', { name: 'other' })
    other.client.send({ type: 'context:update', data: { id: 'rain', contextId: 'rain', text: 'It rains.', strategy: ContextUpdateStrategy.ReplaceSelf } } as WebSocketEventOptionalSource)
    await settle()
    expect(contextOf('minecraft-1') ?? '').toContain(ONLINE)

    if (listeners === 'late') {
      await useContextBridgeStore().dispose()
      useMinecraftStore().dispose()
    }
    const channel = useModsServerChannelStore()
    if (end === 'the connection drops')
      stage.drop()
    else
      channel.dispose()
    // The end of the connection reports it. No later message does.
    if (listeners === 'late')
      useMinecraftStore().initialize()
    expect(presence()).toBe('absent')
    expect(channel.getModuleRegistrations().size).toBe(0)
    // A bridge that starts now waits for the next connection, so the old status must be gone already.
    expect(contextOf('minecraft-1')).toBeUndefined()

    // The service changed while this window was away.
    minecraft.service.unbindBot()
    if (end === 'the channel is disposed')
      await connectStage(server)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(channel.connected).toBe(true)
    if (listeners === 'late')
      await startBridge()
    expect(presence()).toBe('online')
    expect(contextOf('minecraft-1') ?? '').toContain('Bot offline')
    // The other module did not leave, so its context stays.
    expect(useSituationStore().state.contexts['other:other-1']?.text).toBe('It rains.')
  })

  it.each([
    ['running', 'the server'],
    ['late', 'the server'],
    ['running', 'another window'],
    ['late', 'another window'],
  ])('keeps an update that replaced the status when the connection ends, and drops it when the service leaves (listeners: %s, from: %s)', async (listeners, from) => {
    const server = await createServer()
    const stage = await connectStage(server)
    await startBridge()
    const services = [await server.join('minecraft-1'), await server.join('minecraft-2')]
    for (const service of services)
      await service.sendStatus()
    if (from === 'the server') {
      await services[0].sendEvent('A creeper is near.')
    }
    else {
      // Another window passes on what it got from the server. The second status arrives twice that way.
      const otherWindow = createContextChannel()
      cleanups.push(() => otherWindow.dispose())
      const pass = (id: string, lane: string, text: string) => otherWindow.emitContext({ id: `${id}-${lane}`, contextId: lane, lane, text, strategy: ContextUpdateStrategy.ReplaceSelf, createdAt: Date.now(), metadata: { source: { id, extension: { id: MINECRAFT } } } } as ContextMessage)
      await pass('minecraft-2', 'minecraft:status', ONLINE)
      await pass('minecraft-1', 'game', 'A creeper is near.')
      await vi.waitFor(() => expect(contextOf('minecraft-1')).toBe('A creeper is near.'))
    }

    if (listeners === 'late')
      await useContextBridgeStore().dispose()
    stage.drop()
    expect(contextOf('minecraft-1')).toBe('A creeper is near.')
    expect(contextOf('minecraft-2')).toBeUndefined()

    await vi.advanceTimersByTimeAsync(10_000)
    expect(useModsServerChannelStore().connected).toBe(true)
    if (listeners === 'late')
      await startBridge()
    expect(contextOf('minecraft-1')).toBe('A creeper is near.')

    if (listeners === 'late')
      await useContextBridgeStore().dispose()
    services[0].drop()
    await settle()
    if (listeners === 'late')
      await startBridge()
    expect(contextOf('minecraft-1')).toBeUndefined()
  })

  it.each([
    'running',
    'late',
    'restarted before the next connection',
  ])('drops what belongs to a registration that ended while the connection was down, and keeps the rest (bridge: %s)', async (bridge) => {
    const server = await createServer()
    const { connector, ...stage } = server.link()
    // Without a token of its own, as the app does. Another start then keeps this connection, also while it is down.
    void useModsServerChannelStore().initialize({ connector: () => connector })
    await startBridge()
    const rename = async (module: Awaited<ReturnType<Server['join']>>, id: string) => {
      module.client.send({ type: 'extension:module:announce', data: { name: 'other', identity: { id, extension: { id: MINECRAFT } }, possibleEvents: [] } })
      await settle()
    }
    // Another window keeps its connection, and passes on what it gets from the server.
    const otherWindow = createContextChannel()
    cleanups.push(() => otherWindow.dispose())
    const { client } = await server.join('stage-b', { name: 'proj-airi:stage-tamagotchi' })
    client.onEvent('context:update', ({ data, metadata }) => {
      void otherWindow.emitContext({ ...data, metadata: { ...data.metadata, ...metadata }, createdAt: Date.now() } as ContextMessage)
    })

    const renamed = await server.join('renamed')
    const unchanged = await server.join('unchanged')
    for (const module of [renamed, unchanged]) {
      await module.sendStatus()
      await module.sendEvent('A creeper is near.')
    }
    stage.drop()

    const ids = ['passed-left', 'passed-renamed', 'passed-unchanged', 'passed-replaced']
    const [left, passedRenamed, passedUnchanged, replaced] = await Promise.all(ids.map(id => server.join(id)))
    for (const module of [left, passedRenamed, passedUnchanged, replaced])
      await module.sendStatus()
    await replaced.sendEvent('A creeper is near.')
    await vi.waitFor(() => expect(ids.map(contextOf)).toEqual([ONLINE, ONLINE, ONLINE, 'A creeper is near.']))

    if (bridge !== 'running')
      await useContextBridgeStore().dispose()
    if (bridge === 'restarted before the next connection')
      await startBridge()
    expect(useModsServerChannelStore().connected).toBe(false)
    await rename(renamed, 'renamed')
    await rename(passedRenamed, 'passed-renamed')
    left.drop()
    replaced.drop()
    await vi.advanceTimersByTimeAsync(10_000)
    expect(useModsServerChannelStore().connected).toBe(true)
    if (bridge === 'late')
      await startBridge()

    expect(Object.fromEntries(['renamed', 'unchanged', ...ids].map(id => [id, contextOf(id)]))).toEqual({
      'renamed': undefined,
      'unchanged': 'A creeper is near.',
      'passed-left': undefined,
      'passed-renamed': undefined,
      'passed-unchanged': ONLINE,
      // No registration of it was seen here, so only its status would leave with it.
      'passed-replaced': 'A creeper is near.',
    })
  })

  it('ignores the server after it is disposed, and starts again from the current registry', async () => {
    const server = await createServer()
    await connectStage(server)
    await startBridge()
    const minecraft = await server.join('minecraft-1')
    await useContextBridgeStore().dispose()
    useMinecraftStore().dispose()

    minecraft.drop()
    await settle()
    await startBridge()
    expect(presence()).toBe('absent')

    await useContextBridgeStore().dispose()
    useMinecraftStore().dispose()
    await server.join('minecraft-1')
    expect(presence()).toBe('absent')
    await startBridge()
    expect(presence()).toBe('online')

    // The registry of a connection ends with it. The next connection brings its own.
    useMinecraftStore().dispose()
    useModsServerChannelStore().dispose()
    useMinecraftStore().initialize()
    expect(presence()).toBe('absent')
    await settle()
    expect(presence()).toBe('online')
  })
})
