import type { ClientConnector, ClientOptions, ExtensionModuleIdentity, WebSocketEvent, WebSocketEventOptionalSource } from '@proj-airi/server-sdk'

import { LogLevelString } from '@guiiai/logg'
import { Client, createTextProtocolConnector, parseEvent } from '@proj-airi/server-sdk'
import { afterEach, describe, expect, it } from 'vitest'

import { setupApp } from '../../../../packages/server-runtime/src'
import { createEventBus } from '../cognitive/event-bus'
import { AiriBridge } from './airi-bridge'
import { MinecraftContextService } from './minecraft-context-service'
import { StageRegistrations } from './stage-registrations'

const TOKEN = 'synthetic-token'
const STAGE = 'proj-airi:stage-tamagotchi'

const OFFLINE = 'Bot offline: no active Minecraft bot.'
const online = (health: number) => `Bot online: Airi, Health: ${health}/20`
const summary = (text: string) => [text.split('\n')[0], /Health: \d+\/20/.exec(text)?.[0]].filter(Boolean).join(', ')

const cleanups: Array<() => void> = []
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse())
    cleanup()
})

/** Returns a reader of the ids that the last registry snapshot of `client` listed. */
function followRegistry(client: Client) {
  let registry: string[] = []
  client.onEvent('registry:modules:sync', ({ data }) => {
    registry = data.modules.map(module => module.identity.id)
  })
  return () => registry
}

/** The real server runtime behind an in-memory transport that keeps the order of messages. */
async function createServer(token = '') {
  const runtime = setupApp({ auth: { token }, logger: { app: { level: LogLevelString.Error }, websocket: { level: LogLevelString.Error } } })
  cleanups.push(runtime.dispose)
  const { crossws: hooks } = await runtime.app.fetch(new Request('http://localhost/ws')) as unknown as {
    crossws: Record<'open' | 'message' | 'close', (peer: object, detail?: object) => void>
  }
  let connections = 0

  /** `loses` names the messages to the client that never arrive. */
  function link(loses: (event: WebSocketEvent) => boolean = () => false) {
    let drop = () => {}
    const text: ClientConnector<string> = {
      connect(events) {
        let open = true
        const later = (run: () => void) => queueMicrotask(() => open && run())
        const peer = {
          id: `connection-${++connections}`,
          request: { url: '/ws' },
          send: (message: string) => later(() => loses(parseEvent(message)) || events.message(message)),
          close: () => drop(),
        }
        drop = () => {
          if (!open)
            return
          open = false
          hooks.close(peer, { code: 1006 })
          events.close({ code: 1006 })
        }
        hooks.open(peer)
        return { send: message => later(() => hooks.message(peer, { text: () => message })), close: drop }
      },
    }
    return { connector: createTextProtocolConnector(text), drop: () => drop() }
  }

  /** A synthetic Stage: the real SDK client, the ids of the last registry it saw, and the context updates it got. */
  function createStage(id: string, options: Partial<ClientOptions> = {}) {
    const { connector, drop } = link()
    const client = new Client({
      name: STAGE,
      identity: { id, extension: { id: STAGE } },
      token,
      connector,
      autoConnect: false,
      autoReconnect: false,
      ...options,
    })
    cleanups.push(() => client.close())
    const statuses: string[] = []
    const otherUpdates: string[] = []
    client.onEvent('context:update', ({ data }) => {
      if (data.lane === 'minecraft:status')
        statuses.push(summary(data.text))
      else
        otherUpdates.push(data.text)
    })
    return { client, drop, statuses, otherUpdates, registry: followRegistry(client) }
  }

  return { link, createStage }
}

type Server = Awaited<ReturnType<typeof createServer>>
type Stage = ReturnType<Server['createStage']>

/** The Minecraft side as `main.ts` builds it: a client first, then a bridge and a status service for each bot. */
function createMinecraft(server: Server, token = '') {
  /** The event types that do not reach Minecraft while they are listed here. */
  const lost = new Set<string>()
  /** The destinations of each status that Minecraft sent. */
  const sent: unknown[] = []
  const { connector, drop } = server.link(event => lost.has(event.type))
  const client = new Client({
    name: 'minecraft-bot',
    token,
    connector,
    autoConnect: false,
    autoReconnect: false,
    onAnySend: ({ type, data }) => type === 'context:update' && sent.push(data.destinations),
  })
  const stageRegistrations = new StageRegistrations(client)
  cleanups.push(() => client.close())
  // Answers `settle`.
  client.onEvent('asset:get:request', ({ metadata }) => {
    client.send({ type: 'asset:get:response', data: { mimeType: 'text/plain', data: '' }, metadata: { event: { parentId: metadata.event.id } } } as WebSocketEventOptionalSource)
  })

  function start() {
    const airiBridge = new AiriBridge(client, createEventBus())
    const service = new MinecraftContextService({ airiBridge, stageRegistrations, serverHost: '192.0.2.10', serverPort: 25565 })
    airiBridge.init()
    service.init()
    const stop = () => {
      service.destroy()
      airiBridge.destroy()
    }
    cleanups.push(stop)
    return { airiBridge, service, stop }
  }

  /** Authenticates again, which makes the server send its registry again. */
  const resync = () => client.send({ type: 'module:authenticate', data: { token } })

  return { client, drop, lost, sent, registry: followRegistry(client), start, resync }
}

/** Waits for an answer from Minecraft to each Stage. Messages keep their order, so every earlier status has arrived. */
async function settle(...stages: Stage[]) {
  for (const { client } of stages)
    await client.getAsset('airi-asset:marker')
}

const bot = (health = 20) => ({ username: 'Airi', bot: { health } })

describe('minecraft status replay to a joining Stage', () => {
  it.each(['', TOKEN])('reaches a Stage that joins later, once and alone (token: "%s")', async (token) => {
    const server = await createServer(token)
    const minecraft = createMinecraft(server, token)
    await minecraft.client.connect()
    minecraft.start()

    const first = server.createStage('stage-1')
    await first.client.connect()
    await settle(first)
    expect(first.registry()).toContain('stage-1')
    expect(first.statuses).toEqual([OFFLINE])

    const second = server.createStage('stage-2')
    await second.client.connect()
    await settle(first, second)
    expect(second.registry()).toContain('stage-2')
    expect(first.statuses).toEqual([OFFLINE])
    expect(second.statuses).toEqual([OFFLINE])
    expect(minecraft.sent).toEqual([['instance:stage-1'], ['instance:stage-2']])
  })

  it.each([
    ['', 'before the connection'],
    ['', 'after the first snapshot'],
    [TOKEN, 'before the connection'],
    [TOKEN, 'after the first snapshot'],
  ])('reaches the Stages that were there first (token: "%s", bridge attached %s)', async (token, attached) => {
    const server = await createServer(token)
    const stages = [server.createStage('stage-1'), server.createStage('stage-2')]
    for (const { client } of stages)
      await client.connect()

    const minecraft = createMinecraft(server, token)
    if (attached === 'before the connection')
      minecraft.start()
    await minecraft.client.connect()
    if (attached === 'after the first snapshot')
      minecraft.start()

    await settle(...stages)
    expect(stages.map(({ statuses }) => statuses)).toEqual([[OFFLINE], [OFFLINE]])
    expect(minecraft.sent).toEqual([['instance:stage-1', 'instance:stage-2']])
  })

  it('sends no status for a rejected registration, a request or an observer', async () => {
    const server = await createServer(TOKEN)
    const minecraft = createMinecraft(server, TOKEN)
    await minecraft.client.connect()
    const { airiBridge, service } = minecraft.start()

    const observer = server.createStage('observer', { handshake: 'manual' })
    await observer.client.connect()
    observer.client.send({ type: 'module:authenticate', data: { token: TOKEN } })
    observer.client.send({ type: 'module:announce', data: { name: STAGE, identity: { id: 'observer', kind: 'plugin', plugin: { id: STAGE } }, possibleEvents: [] } })
    await expect(server.createStage('wrong-token', { token: 'wrong' }).client.connect()).rejects.toThrow()
    await expect(server.createStage('no-token', { token: '' }).client.connect()).rejects.toThrow()
    await expect(server.createStage('no-extension', { identity: { id: 'no-extension' } as ExtensionModuleIdentity }).client.connect()).rejects.toThrow()
    await settle(observer)
    expect(minecraft.sent).toEqual([])

    const stage = server.createStage('stage-1')
    await stage.client.connect()
    await settle(stage, observer)
    expect(observer.registry().filter(id => id !== 'stage-1')).toHaveLength(1)
    service.bindBot(bot())
    airiBridge.sendContextUpdate('A creeper is near.')
    await settle(stage, observer)
    expect(stage.statuses).toEqual([OFFLINE, online(20)])
    expect(observer.statuses).toEqual([])
    expect(stage.otherUpdates).toEqual(['A creeper is near.'])
    expect(observer.otherUpdates).toEqual(['A creeper is near.'])
  })

  it.each(['', TOKEN])('replays once to a Stage that reconnects with the same id (token: "%s")', async (token) => {
    const server = await createServer(token)
    const minecraft = createMinecraft(server, token)
    await minecraft.client.connect()
    minecraft.start()
    const stage = server.createStage('stage-1')
    const other = server.createStage('stage-2')
    await stage.client.connect()
    await other.client.connect()

    stage.drop()
    await settle(other)
    expect(other.registry()).not.toContain('stage-1')
    await stage.client.connect()
    await settle(stage, other)
    expect(other.registry()).toContain('stage-1')
    expect(stage.statuses).toEqual([OFFLINE, OFFLINE])
    expect(other.statuses).toEqual([OFFLINE])
  })

  it('replays once when the new connection of a Stage registers before its old one ends', async () => {
    const server = await createServer()
    const minecraft = createMinecraft(server)
    await minecraft.client.connect()
    const { service } = minecraft.start()
    const old = server.createStage('stage-1')
    const other = server.createStage('stage-2')
    await old.client.connect()
    await other.client.connect()
    await settle(old, other)

    const reconnected = server.createStage('stage-1')
    await reconnected.client.connect()
    await settle(reconnected, other)
    expect(reconnected.registry().filter(id => id === 'stage-1')).toHaveLength(2)
    expect(reconnected.statuses).toEqual([OFFLINE])
    expect(other.statuses).toEqual([OFFLINE])

    service.bindBot(bot())
    old.drop()
    await settle(reconnected, other)
    expect(reconnected.registry().filter(id => id === 'stage-1')).toHaveLength(1)
    expect(reconnected.statuses).toEqual([OFFLINE, online(20)])
    expect(other.statuses).toEqual([OFFLINE, online(20)])
  })

  it.each([
    ['', 'its registration'],
    [TOKEN, 'its registration'],
    ['', 'a second announcement on its connection'],
    ['', 'the departure of another Stage'],
    ['', 'the departure of another Stage, whose withdrawal was missed'],
  ])('replays once to a replacement whose snapshot was missed (token: "%s", after %s)', async (token, known) => {
    const server = await createServer(token)
    const minecraft = createMinecraft(server, token)
    await minecraft.client.connect()
    minecraft.start()
    const old = server.createStage('stage-1')
    const other = server.createStage('stage-2')
    const departed = server.createStage('stage-3')
    for (const { client } of [old, other, departed])
      await client.connect()
    if (known === 'a second announcement on its connection')
      old.client.send({ type: 'extension:module:announce', data: { name: STAGE, identity: { id: 'stage-1', extension: { id: STAGE } }, possibleEvents: [] } })
    if (known.endsWith('whose withdrawal was missed'))
      minecraft.lost.add('extension:module:de-announced')
    if (known.startsWith('the departure'))
      departed.drop()
    await settle(old, other)
    expect(old.statuses).toEqual([OFFLINE])

    minecraft.lost.clear()
    minecraft.lost.add('registry:modules:sync')
    const replacement = server.createStage('stage-1')
    await replacement.client.connect()
    await settle(replacement, other)
    expect(replacement.registry().filter(id => id === 'stage-1')).toHaveLength(2)
    expect(replacement.statuses).toEqual([OFFLINE])

    // Neither the missing snapshot nor the end of the old connection is another registration.
    minecraft.lost.clear()
    minecraft.resync()
    old.drop()
    await settle(replacement, other)
    expect(replacement.statuses).toEqual([OFFLINE])
    expect(other.statuses).toEqual([OFFLINE])
  })

  it.each(['', TOKEN])('replays once to each Stage after Minecraft reconnects (token: "%s")', async (token) => {
    const server = await createServer(token)
    const minecraft = createMinecraft(server, token)
    await minecraft.client.connect()
    const { service } = minecraft.start()
    const stage = server.createStage('stage-1')
    const departed = server.createStage('stage-2')
    await stage.client.connect()
    await departed.client.connect()
    await settle(stage, departed)

    minecraft.drop()
    departed.drop()
    service.bindBot(bot())
    await minecraft.client.connect()
    await settle(stage)
    expect(stage.statuses).toEqual([OFFLINE, online(20)])
    expect(minecraft.sent.at(-1)).toEqual(['instance:stage-1'])
  })

  it('ignores a repeated snapshot and recovers from a missed one', async () => {
    const server = await createServer()
    const minecraft = createMinecraft(server)
    await minecraft.client.connect()
    minecraft.start()
    const first = server.createStage('stage-1')
    await first.client.connect()
    minecraft.resync()
    await settle(first)
    expect(first.statuses).toEqual([OFFLINE])

    minecraft.lost.add('registry:modules:sync').add('extension:module:announced')
    const missed = server.createStage('stage-2')
    await missed.client.connect()
    await settle(missed)
    expect(missed.registry()).toContain('stage-2')
    expect(missed.statuses).toEqual([])

    minecraft.lost.clear()
    minecraft.resync()
    minecraft.resync()
    await settle(first, missed)
    expect(first.statuses).toEqual([OFFLINE])
    expect(missed.statuses).toEqual([OFFLINE])
  })

  it('follows announcements and withdrawals when the snapshots are missed', async () => {
    const server = await createServer()
    const minecraft = createMinecraft(server)
    await minecraft.client.connect()
    const { service } = minecraft.start()
    minecraft.lost.add('registry:modules:sync')
    const stage = server.createStage('stage-1')
    const other = server.createStage('stage-2')
    await stage.client.connect()
    await other.client.connect()
    await settle(stage, other)
    expect(stage.statuses).toEqual([OFFLINE])
    expect(other.statuses).toEqual([OFFLINE])

    stage.drop()
    await settle(other)
    service.bindBot(bot())
    expect(minecraft.sent.at(-1)).toEqual(['instance:stage-2'])

    await stage.client.connect()
    minecraft.lost.clear()
    minecraft.resync()
    await settle(stage, other)
    expect(stage.statuses).toEqual([OFFLINE, online(20)])
    expect(other.statuses).toEqual([OFFLINE, online(20)])
  })

  it.each([
    ['', 'while it is connected but not registered'],
    ['', 'once it is registered but before Minecraft knows'],
    [TOKEN, 'while it is connected but not registered'],
    [TOKEN, 'once it is registered but before Minecraft knows'],
  ])('gives a joining Stage a status once that changes meanwhile (token: "%s", %s)', async (token, moment) => {
    const server = await createServer(token)
    const first = server.createStage('stage-1')
    // The server tells its peers in the order they connected, so this Stage learns of a registration before Minecraft.
    await first.client.connect()
    const minecraft = createMinecraft(server, token)
    await minecraft.client.connect()
    const { service } = minecraft.start()
    await settle(first)

    const joining = server.createStage('stage-2')
    const connected = moment === 'while it is connected but not registered'
    let known: { byServer: boolean, byMinecraft: boolean } | undefined
    const witness = connected ? joining : first
    witness.client.onEvent('registry:modules:sync', () => {
      const byServer = witness.registry().includes('stage-2')
      if (known || (!connected && !byServer))
        return
      known = { byServer, byMinecraft: minecraft.registry().includes('stage-2') }
      service.bindBot(bot())
    })
    await joining.client.connect()
    await settle(first, joining)
    expect(known).toEqual({ byServer: !connected, byMinecraft: false })
    expect(minecraft.registry()).toContain('stage-2')
    expect(first.statuses).toEqual([OFFLINE, online(20)])
    expect(joining.statuses).toEqual([online(20)])
  })

  it('gives every Stage a changed status once when one joins before the next refresh', async () => {
    const server = await createServer()
    const minecraft = createMinecraft(server)
    const { service } = minecraft.start()
    const airi = bot()
    service.bindBot(airi)
    await minecraft.client.connect()
    const first = server.createStage('stage-1')
    await first.client.connect()
    await settle(first)
    expect(first.statuses).toEqual([online(20)])

    airi.bot.health = 10
    const second = server.createStage('stage-2')
    await second.client.connect()
    service.publishStatus()
    await settle(first, second)
    expect(first.statuses).toEqual([online(20), online(10)])
    expect(second.statuses).toEqual([online(10)])
  })

  it('stops with its bot, and the next bot serves only the Stages that joined in between', async () => {
    const server = await createServer()
    const minecraft = createMinecraft(server)
    await minecraft.client.connect()
    const { stop } = minecraft.start()
    const first = server.createStage('stage-1')
    await first.client.connect()
    await settle(first)

    stop()
    const second = server.createStage('stage-2')
    const departed = server.createStage('stage-3')
    await second.client.connect()
    await departed.client.connect()
    departed.drop()
    await settle(first, second)
    expect(second.registry()).toContain('stage-2')
    expect(second.registry()).not.toContain('stage-3')
    expect(second.statuses).toEqual([])

    minecraft.start()
    await settle(first, second)
    expect(first.statuses).toEqual([OFFLINE])
    expect(second.statuses).toEqual([OFFLINE])
    expect(minecraft.sent).toEqual([['instance:stage-1'], ['instance:stage-2']])
  })
})
