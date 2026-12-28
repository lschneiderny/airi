import type { WebSocketEvents } from '@proj-airi/server-sdk'

import type { useModsServerChannelStore } from './channel-server'

import { getMetadataSourceLabel } from '../../../utils/event-source'

type RegisteredModule = Pick<WebSocketEvents['registry:modules:sync']['modules'][number], 'name' | 'identity'>

export interface ModuleRegistration extends RegisteredModule {
  /** The source key of the module, which its context updates carry too. */
  key: string
  /** 0 when the module left. Above 1 when it reconnected before the server noticed that its old connection ended. */
  connections: number
}

/** The source key of a module that the server names in its registry, an announcement, a withdrawal or a health event. */
export function moduleKey({ name, identity }: RegisteredModule): string {
  return getMetadataSourceLabel(identity) ?? name
}

/**
 * Follows which modules the AIRI server has registered, and calls `onChange` when a module registers or a connection of
 * it ends.
 *
 * The server sends a withdrawal for each connection that ends, also when the module already has a new connection under
 * the same id. So a withdrawal alone does not mean that the module left: `connections` does.
 *
 * `forget` drops what is known, and the next snapshot reports every module again.
 */
export function followModuleRegistrations(
  channel: Pick<ReturnType<typeof useModsServerChannelStore>, 'onEvent'>,
  onChange: (registration: ModuleRegistration) => void,
): { stop: () => void, forget: () => void } {
  const known = new Map<string, ModuleRegistration>()

  function update({ name, identity }: RegisteredModule, connections: number) {
    const registration = { key: moduleKey({ name, identity }), name, identity, connections }
    if (connections > 0)
      known.set(registration.key, registration)
    else
      known.delete(registration.key)
    onChange(registration)
  }

  const stops = [
    // The full registry. The server sends it after it authenticates this window and after every change.
    channel.onEvent('registry:modules:sync', ({ data }) => {
      const listed = Map.groupBy(data.modules, moduleKey)
      for (const module of [...known.values()].filter(({ key }) => !listed.has(key)))
        update(module, 0)
      for (const [key, modules] of listed) {
        if (known.get(key)?.connections !== modules.length)
          update(modules[0], modules.length)
      }
    }),
    // A snapshot comes with each announcement and withdrawal. The counts here matter only when it was missed.
    channel.onEvent('extension:module:announced', ({ data }) => {
      update(data, known.get(moduleKey(data))?.connections ?? 1)
    }),
    channel.onEvent('extension:module:de-announced', ({ data }) => {
      const registration = known.get(moduleKey(data))
      if (registration)
        update(registration, registration.connections - 1)
    }),
  ]

  return {
    stop: () => stops.forEach(stop => stop()),
    forget: () => known.clear(),
  }
}
