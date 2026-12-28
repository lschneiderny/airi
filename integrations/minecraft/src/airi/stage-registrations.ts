import type { Client } from '@proj-airi/server-sdk'

interface StageRegistration {
  /** Above 1 when a Stage reconnected before the server noticed that its old connection ended. */
  connections: number
  /** Whether no listener has been told about this registration yet. */
  waiting: boolean
}

const isStage = (module: { name: string }) => module.name.startsWith('proj-airi:stage-')

/**
 * Follows which Stages the AIRI server has registered, and hands each registration to the status service once.
 *
 * It belongs to the client and must exist before the client connects: the server sends its registry while the client is
 * still connecting, and a status service only exists while there is a bot. Registrations wait here until the client can
 * send and a service listens.
 */
export class StageRegistrations {
  /** By instance id. A Stage that leaves takes its waiting registration with it. */
  private stages = new Map<string, StageRegistration>()
  private listener: ((instanceIds: string[]) => void) | null = null

  constructor(private readonly client: Client) {
    // The full registry. The server sends it after it authenticates a client and after every change.
    client.onEvent('registry:modules:sync', ({ data }) => {
      const listed = new Map<string, StageRegistration>()
      for (const { identity: { id } } of data.modules.filter(isStage)) {
        const known = this.stages.get(id)
        const connections = (listed.get(id)?.connections ?? 0) + 1
        listed.set(id, { connections, waiting: known?.waiting || connections > (known?.connections ?? 0) })
      }
      this.stages = listed
      this.handOver()
    })
    // A snapshot comes with each announcement and withdrawal. These two matter only when it was missed.
    client.onEvent('extension:module:announced', ({ data }) => {
      if (!isStage(data) || this.stages.has(data.identity.id))
        return
      this.stages.set(data.identity.id, { connections: 1, waiting: true })
      this.handOver()
    })
    client.onEvent('extension:module:de-announced', ({ data }) => {
      const stage = this.stages.get(data.identity.id)
      if (stage && stage.connections > 1)
        stage.connections -= 1
      else
        this.stages.delete(data.identity.id)
    })
    client.onConnectionStateChange(({ previousStatus, status }) => {
      // A Stage drops the statuses of a module that disconnects, so every Stage needs the status again.
      if (previousStatus === 'ready')
        this.stages.clear()
      if (status === 'ready')
        this.handOver()
    })
  }

  /** The Stages that the server has registered, as far as this client knows. */
  get instanceIds(): string[] {
    return [...this.stages.keys()]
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
    if (!this.listener || !this.client.isReady)
      return
    const waiting = [...this.stages].filter(([, stage]) => stage.waiting)
    if (waiting.length === 0)
      return
    for (const [, stage] of waiting)
      stage.waiting = false
    this.listener(waiting.map(([id]) => id))
  }
}
