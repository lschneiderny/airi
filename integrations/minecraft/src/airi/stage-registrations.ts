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
  /** The Stages whose next announcement is no new connection, because the snapshot before it already counted that. */
  private counted = new Set<string>()
  private afterWithdrawal = false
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
      this.counted = this.countedBy(listed)
      this.afterWithdrawal = false
      this.stages = listed
      this.handOver()
    })
    // A snapshot comes with each announcement and withdrawal. These two matter only when it was missed.
    client.onEvent('extension:module:announced', ({ data }) => {
      const { id } = data.identity
      const counted = this.counted.has(id)
      this.counted.clear()
      this.afterWithdrawal = false
      if (!isStage(data) || counted)
        return
      this.stages.set(id, { connections: (this.stages.get(id)?.connections ?? 0) + 1, waiting: true })
      this.handOver()
    })
    client.onEvent('extension:module:de-announced', ({ data }) => {
      this.counted.clear()
      this.afterWithdrawal = true
      const stage = this.stages.get(data.identity.id)
      if (stage && stage.connections > 1)
        stage.connections -= 1
      else
        this.stages.delete(data.identity.id)
    })
    client.onConnectionStateChange(({ previousStatus, status }) => {
      // A Stage drops the statuses of a module that disconnects, so every Stage needs the status again.
      if (previousStatus === 'ready') {
        this.stages.clear()
        this.counted.clear()
        this.afterWithdrawal = false
      }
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

  /**
   * The server sends the snapshot of a registration directly before its announcement, and the snapshot of a departure
   * directly after its withdrawal. So a snapshot that adds a connection counts the announcement of that Stage. One that
   * changes no Stage counts any announcement, because a Stage can announce itself again on the same connection.
   */
  private countedBy(listed: ReadonlyMap<string, StageRegistration>): Set<string> {
    const connectionsIn = (stages: ReadonlyMap<string, StageRegistration>, id: string) => stages.get(id)?.connections ?? 0
    const added = [...listed.keys()].filter(id => connectionsIn(listed, id) > connectionsIn(this.stages, id))
    if (added.length > 0)
      return new Set(added)

    const removed = [...this.stages.keys()].some(id => connectionsIn(this.stages, id) > connectionsIn(listed, id))
    return new Set(removed || this.afterWithdrawal ? [] : listed.keys())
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
