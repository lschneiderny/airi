/** The two documents a model keeps: `catalog` under `expression-catalog:<id>`, `rest` under `expression-rest:<id>`. */
export type ExpressionDocumentKind = 'catalog' | 'rest'

/**
 * Where expression documents live, as serialized JSON. `subscribe` reports every change to a model's documents, from
 * this window's writes and from other windows', with the model id, or null when the storage was cleared as a whole.
 */
export interface ExpressionDocumentStorage {
  read: (kind: ExpressionDocumentKind, modelId: string) => string | null
  write: (kind: ExpressionDocumentKind, modelId: string, value: string) => void
  /** Removes both documents of the model. */
  remove: (modelId: string) => void
  /** The ids of every model with a stored catalog, loaded or not. */
  modelIds: () => string[]
  subscribe: (listener: (modelId: string | null) => void) => () => void
}

const catalogPrefix = 'expression-catalog:'
const restPrefix = 'expression-rest:'

/** Listeners of one storage; a write notifies them itself, because a `storage` event reaches only other windows. */
function createListeners() {
  const listeners = new Set<(modelId: string | null) => void>()
  return {
    listeners,
    notify(modelId: string | null) {
      for (const listener of [...listeners])
        listener(modelId)
    },
  }
}

/**
 * The documents in this window's localStorage, the production adapter. It reads `localStorage` at each call, so a
 * runtime without it fails the call rather than the import. Other windows' writes arrive as `storage` events, which the
 * adapter listens for while it has a subscriber.
 */
export function createLocalExpressionDocumentStorage(): ExpressionDocumentStorage {
  const { listeners, notify } = createListeners()
  function onStorage(event: StorageEvent) {
    if (event.key === null)
      notify(null)
    else if (event.key.startsWith(catalogPrefix))
      notify(event.key.slice(catalogPrefix.length))
    else if (event.key.startsWith(restPrefix))
      notify(event.key.slice(restPrefix.length))
  }
  return {
    read: (kind, modelId) => localStorage.getItem(kind === 'catalog' ? `${catalogPrefix}${modelId}` : `${restPrefix}${modelId}`),
    write(kind, modelId, value) {
      // Both keys are spelled out, so the storage-writes scan of the state registry resolves each prefix.
      if (kind === 'catalog')
        localStorage.setItem(`${catalogPrefix}${modelId}`, value)
      else
        localStorage.setItem(`${restPrefix}${modelId}`, value)
      notify(modelId)
    },
    remove(modelId) {
      localStorage.removeItem(`${catalogPrefix}${modelId}`)
      localStorage.removeItem(`${restPrefix}${modelId}`)
      notify(modelId)
    },
    modelIds() {
      const modelIds: string[] = []
      for (let index = 0; index < localStorage.length; index++) {
        const key = localStorage.key(index)
        if (key?.startsWith(catalogPrefix))
          modelIds.push(key.slice(catalogPrefix.length))
      }
      return modelIds
    },
    subscribe(listener) {
      if (listeners.size === 0 && typeof window !== 'undefined')
        window.addEventListener('storage', onStorage)
      listeners.add(listener)
      return () => {
        if (!listeners.delete(listener) || listeners.size > 0)
          return
        if (typeof window !== 'undefined')
          window.removeEventListener('storage', onStorage)
      }
    },
  }
}

/** Documents held in memory, the adapter tests use. Another window never writes them. */
export function createMemoryExpressionDocumentStorage(): ExpressionDocumentStorage {
  const documents = new Map<string, { catalog?: string, rest?: string }>()
  const { listeners, notify } = createListeners()
  return {
    read: (kind, modelId) => documents.get(modelId)?.[kind] ?? null,
    write(kind, modelId, value) {
      documents.set(modelId, { ...documents.get(modelId), [kind]: value })
      notify(modelId)
    },
    remove(modelId) {
      documents.delete(modelId)
      notify(modelId)
    },
    modelIds: () => [...documents].filter(([, pair]) => pair.catalog !== undefined).map(([modelId]) => modelId),
    subscribe(listener) {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
  }
}
