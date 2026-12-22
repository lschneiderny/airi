import type { ExecutableTool as XsaiExecutableTool } from '@xsai/text'

import type { ExecutableTool, useLlmToolsStore } from '../stores/ai/chat-llm/tools'

export type ToolSetHost = Pick<ReturnType<typeof useLlmToolsStore>, 'addTools' | 'removeToolsByIds'>

export interface ToolSetRegistrationOptions<K> {
  /** The id prefix: each tool registers as `<prefix>:<tool name>`. */
  prefix: string
  /** Every id the set can register, removed together. */
  ids: readonly string[]
  build: (key: K) => Promise<XsaiExecutableTool[]>
  /** Whether the set registered for `registered` still serves `next`; without it every key rebuilds the set. */
  reuse?: (registered: K, next: K) => boolean
}

/**
 * Keeps one tool set of the character on stage registered for the latest key: a key builds and registers the set, replacing it by id, `null`
 * removes it, and `dispose` removes it for good. A build that a newer sync overtook is discarded, so only the latest
 * key's tools are ever registered. Every tool is `stageOnly`, so a chat with another character never moves her.
 */
export function createToolSetRegistration<K>(host: ToolSetHost, options: ToolSetRegistrationOptions<K>) {
  const { prefix, ids, build, reuse } = options
  let generation = 0
  let disposed = false
  let registered: { key: K } | null = null

  function remove() {
    registered = null
    host.removeToolsByIds(...ids)
  }

  async function sync(key: K | null) {
    const current = ++generation
    if (disposed)
      return
    if (key === null) {
      remove()
      return
    }
    if (registered && reuse?.(registered.key, key))
      return
    const tools = await build(key)
    if (current !== generation || disposed)
      return
    host.addTools(...tools.map(entry => ({ ...entry, id: `${prefix}:${entry.name}`, stageOnly: true } satisfies ExecutableTool)))
    registered = { key }
  }

  function dispose() {
    disposed = true
    generation++
    remove()
  }

  return { sync, dispose }
}
