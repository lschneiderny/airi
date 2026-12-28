import type { WebSocketBaseEvent, WebSocketEvent, WebSocketEvents } from '@proj-airi/server-sdk'

import type { useModsServerChannelStore } from './channel-server'

import { getMetadataSourceLabel } from '../../../utils/event-source'

/** The lane of the status that the Minecraft integration sends to each Stage once, and again only when it changes. */
export const MINECRAFT_STATUS_LANE = 'minecraft:status'

type ContextUpdateEvent = WebSocketBaseEvent<'context:update', WebSocketEvents['context:update']>
type RegisteredModule = Pick<WebSocketEvents['registry:modules:sync']['modules'][number], 'name' | 'identity'>

export interface ModuleRegistration extends RegisteredModule {
  /** The source key of the module, which its context updates carry too. */
  key: string
  /** 0 when the module left. Above 1 when it reconnected before the server noticed that its old connection ended. */
  connections: number
  /** False from an unhealthy event until a healthy one, a new registration or a change of `connections`. */
  healthy: boolean
  /** The last `minecraft:status` that the module sent. It ends with the registration. Other updates are not kept. */
  status?: ContextUpdateEvent
}

/** The source key of a module that the server names in its registry, an announcement, a withdrawal or a health event. */
export function moduleKey({ name, identity }: RegisteredModule): string {
  return getMetadataSourceLabel(identity) ?? name
}

/** A module that registers under another name on the same connection keeps its source key, but it is another registration. */
function registrationKey(module: RegisteredModule): string {
  return JSON.stringify([moduleKey(module), module.name])
}

/**
 * The modules that the AIRI server has registered, from every message that the server channel receives.
 *
 * A snapshot is the full registry and replaces everything here. The server sends one after it authenticates this window
 * and with every change. Announcements and withdrawals change the count only while the snapshot of that change is missing.
 *
 * Health belongs to a registration: a health event never registers a module, and the health ends with the registration.
 *
 * The channel owns one registry, so a listener that starts late gets the changes that followed the last snapshot too.
 */
export class ModuleRegistry {
  /** By registration key, so a snapshot that renames a module drops the old name and adds the new one. */
  private registrations = new Map<string, ModuleRegistration>()
  private previousType?: WebSocketEvent['type']
  /** The modules whose announcement the message before already counted. Empty unless that message was a snapshot. */
  private counted = new Set<string>()

  get current(): ReadonlyMap<string, ModuleRegistration> {
    return this.registrations
  }

  /** Expects every message in the order of arrival, because the order shows which snapshot belongs to an announcement. */
  receive(event: WebSocketEvent) {
    const { counted, previousType } = this
    this.counted = new Set()
    this.previousType = event.type

    switch (event.type) {
      case 'registry:modules:sync':
        this.replace(event.data.modules, previousType === 'extension:module:de-announced')
        break
      case 'extension:module:announced': {
        const key = registrationKey(event.data)
        this.set(event.data, this.connectionsOf(key) + (counted.has(key) ? 0 : 1))
        break
      }
      case 'extension:module:de-announced':
        this.set(event.data, this.connectionsOf(registrationKey(event.data)) - 1)
        break
      case 'registry:modules:health:healthy':
        this.setHealthy(event.data, true)
        break
      case 'registry:modules:health:unhealthy':
        this.setHealthy(event.data, false)
        break
      case 'context:update':
        this.keepStatus(event)
        break
    }
  }

  clear() {
    this.registrations.clear()
    this.counted.clear()
    this.previousType = undefined
  }

  /**
   * The server sends the snapshot of a registration directly before its announcement, and the snapshot of a departure
   * directly after its withdrawal. So a snapshot that adds a connection counts the announcement of that module. One that
   * changes nothing counts any announcement, because a module can announce itself again on the same connection.
   */
  private replace(modules: RegisteredModule[], afterWithdrawal: boolean) {
    const listed = Map.groupBy(modules, registrationKey)
    const added = [...listed].filter(([key, { length }]) => length > this.connectionsOf(key)).map(([key]) => key)
    const removed = [...this.registrations].some(([key, { connections }]) => connections > (listed.get(key)?.length ?? 0))

    if (added.length > 0)
      this.counted = new Set(added)
    else if (!removed && !afterWithdrawal)
      this.counted = new Set(listed.keys())

    const previous = this.registrations
    this.registrations = new Map()
    for (const [key, [module, ...others]] of listed) {
      const connections = others.length + 1
      const known = previous.get(key)
      // A snapshot has no health. The same number of connections is the same registration, which keeps its health.
      this.set(module, connections, known?.connections === connections ? known.healthy : true, known?.status)
    }
  }

  private connectionsOf(key: string) {
    return this.registrations.get(key)?.connections ?? 0
  }

  private set({ name, identity }: RegisteredModule, connections: number, healthy = true, status = this.registrations.get(registrationKey({ name, identity }))?.status) {
    const key = registrationKey({ name, identity })
    if (connections > 0)
      this.registrations.set(key, { key: moduleKey({ name, identity }), name, identity, connections, healthy, status })
    else
      this.registrations.delete(key)
  }

  private setHealthy(module: RegisteredModule, healthy: boolean) {
    const known = this.registrations.get(registrationKey(module))
    // A health event names no connection. With two, the silent one is the old connection of a module that reconnected.
    if (known && (healthy || known.connections === 1))
      this.set(known, known.connections, healthy)
  }

  /** A client can claim any `metadata.source`. The server names the modules of the sender, so the source must be one of them. */
  private keepStatus(event: ContextUpdateEvent) {
    const { source, sender } = event.metadata ?? {}
    if (!source || event.data.lane !== MINECRAFT_STATUS_LANE)
      return

    for (const name of sender?.modules ?? []) {
      const known = this.registrations.get(registrationKey({ name, identity: source }))
      if (known)
        this.set(known, known.connections, known.healthy, event)
    }
  }
}

/**
 * Follows which modules the AIRI server has registered. Calls `onChange` for each registered module at the start, and
 * then when a module registers, a connection of it ends or its health changes.
 *
 * The server sends a withdrawal for each connection that ends, also when the module already has a new connection under
 * the same id. So a withdrawal alone does not mean that the module left: `connections` does.
 *
 * `forget` drops what was reported, and the next change of the registry reports every module again.
 *
 * A follower that passes its own `reported` and keeps it over a stop also gets, at its next start, each module that left
 * in between. While the registry is empty, that waits for the next change: a window that is connected has registered
 * itself, so an empty registry only means that no snapshot has arrived yet.
 */
export function followModuleRegistrations(
  channel: Pick<ReturnType<typeof useModsServerChannelStore>, 'onEvent' | 'getModuleRegistrations'>,
  onChange: (registration: ModuleRegistration) => void,
  reported = new Map<string, ModuleRegistration>(),
): { stop: () => void, forget: () => void } {
  function report() {
    const current = channel.getModuleRegistrations()
    // Departures first: a module that has another name now has the same source key as before.
    for (const [key, module] of [...reported].filter(([key]) => !current.has(key))) {
      reported.delete(key)
      onChange({ ...module, connections: 0 })
    }
    for (const [key, module] of current) {
      const last = reported.get(key)
      if (module.connections !== last?.connections || module.healthy !== last.healthy) {
        reported.set(key, module)
        onChange(module)
      }
    }
  }

  const stops = [
    channel.onEvent('registry:modules:sync', report),
    channel.onEvent('extension:module:announced', report),
    channel.onEvent('extension:module:de-announced', report),
    channel.onEvent('registry:modules:health:healthy', report),
    channel.onEvent('registry:modules:health:unhealthy', report),
  ]
  if (channel.getModuleRegistrations().size > 0)
    report()

  return {
    stop: () => stops.forEach(stop => stop()),
    forget: () => reported.clear(),
  }
}
