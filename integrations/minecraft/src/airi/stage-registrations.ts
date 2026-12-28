import type { Client } from '@proj-airi/server-sdk'

const isStage = (module: { name: string }) => module.name.startsWith('proj-airi:stage-')

/**
 * Follows which Stages the AIRI server has registered, and hands each registration to the status service once.
 *
 * It belongs to the client and must exist before the client connects: the server sends its registry while the client is
 * still connecting, and a status service only exists while there is a bot. Registrations wait here until the client can
 * send and a service listens.
 */
export class StageRegistrations {
  /**
   * The registered connections of each Stage instance. A Stage that reconnects before the server notices that its old
   * connection ended is registered twice under one id.
   */
  private connections = new Map<string, number>()
  private readonly waiting = new Set<string>()
  private listener: ((instanceIds: string[]) => void) | null = null

  constructor(private readonly client: Client) {
    // The full registry. The server sends it after it authenticates a client and after every change.
    client.onEvent('registry:modules:sync', ({ data }) => {
      const listed = new Map<string, number>()
      for (const { identity } of data.modules.filter(isStage))
        listed.set(identity.id, (listed.get(identity.id) ?? 0) + 1)

      for (const [id, count] of listed) {
        if (count > (this.connections.get(id) ?? 0))
          this.waiting.add(id)
      }
      for (const id of this.waiting) {
        if (!listed.has(id))
          this.waiting.delete(id)
      }
      this.connections = listed
      this.handOver()
    })
    // A snapshot comes with each announcement and withdrawal. These two matter only when it was missed.
    client.onEvent('extension:module:announced', ({ data }) => {
      if (!isStage(data) || this.connections.has(data.identity.id))
        return
      this.connections.set(data.identity.id, 1)
      this.waiting.add(data.identity.id)
      this.handOver()
    })
    client.onEvent('extension:module:de-announced', ({ data }) => {
      const remaining = (this.connections.get(data.identity.id) ?? 0) - 1
      if (remaining > 0) {
        this.connections.set(data.identity.id, remaining)
        return
      }
      this.connections.delete(data.identity.id)
      this.waiting.delete(data.identity.id)
    })
    client.onConnectionStateChange(({ previousStatus, status }) => {
      // A Stage drops the statuses of a module that disconnects, so every Stage needs the status again.
      if (previousStatus === 'ready') {
        this.connections.clear()
        this.waiting.clear()
      }
      if (status === 'ready')
        this.handOver()
    })
  }

  /** Calls `listener` with the Stages that wait for a status now, and with each later registration. */
  onRegistered(listener: (instanceIds: string[]) => void): () => void {
    this.listener = listener
    this.handOver()

    return () => {
      this.listener = null
    }
  }

  private handOver() {
    if (!this.listener || !this.client.isReady || this.waiting.size === 0)
      return
    const instanceIds = [...this.waiting]
    this.waiting.clear()
    this.listener(instanceIds)
  }
}
