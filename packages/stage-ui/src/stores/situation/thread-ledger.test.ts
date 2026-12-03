import type { SavedGateMemory, ThreadDraft } from '@proj-airi/stage-shared/situation'

import type { SavedInnerStatePatch } from '../../features/situation/inner-state'

import { describe, expect, it } from 'vitest'

import { ThreadLedger } from './thread-ledger'

const NOW_MS = 1_000_000_000
const DAY_ENDS_AT_MS = NOW_MS + 48 * 3_600_000
const question: ThreadDraft = { kind: 'question', summary: 'Whether the build passed.', cue: 'the build' }
const gate: SavedGateMemory = { lastFireAtMs: NOW_MS, day: null }

/** A write that records every patch and answers `accept`. */
function writer(accept = true) {
  const patches: SavedInnerStatePatch[] = []
  return {
    patches,
    write: (patch: SavedInnerStatePatch) => {
      patches.push(patch)
      return accept
    },
  }
}

function openLedger(): ThreadLedger {
  const ledger = new ThreadLedger()
  ledger.open({ threads: [], extractedThrough: [] })
  return ledger
}

describe('threadLedger', () => {
  it('counts the restored state as saved until a thread, a read position, or the gate slice changes', () => {
    const ledger = openLedger()
    const { patches, write } = writer()

    ledger.save(undefined, write)
    expect(patches).toEqual([])

    ledger.markRead('chat-a', 'message-1')
    ledger.save(undefined, write)
    ledger.save(undefined, write)
    expect(patches).toEqual([{ gate: undefined, threads: [], extractedThrough: [{ sessionId: 'chat-a', messageId: 'message-1' }] }])

    ledger.save(gate, write)
    expect(patches).toHaveLength(2)
    expect(patches[1].gate).toEqual(gate)

    ledger.add([question], 'chat-a', NOW_MS, DAY_ENDS_AT_MS)
    ledger.save(gate, write)
    expect(patches).toHaveLength(3)
    expect(patches[2].threads).toEqual([expect.objectContaining({ sessionId: 'chat-a', summary: question.summary })])
  })

  it('retries a refused write at the next save', () => {
    const ledger = openLedger()
    ledger.markRead('chat-a', 'message-1')

    const refused = writer(false)
    ledger.save(undefined, refused.write)
    const accepted = writer()
    ledger.save(undefined, accepted.write)

    expect(refused.patches).toHaveLength(1)
    expect(accepted.patches).toHaveLength(1)
  })

  it('saves nothing and holds nothing once closed', () => {
    const ledger = openLedger()
    ledger.add([question], 'chat-a', NOW_MS, DAY_ENDS_AT_MS)
    ledger.markRead('chat-a', 'message-1')
    ledger.close()
    const { patches, write } = writer()

    ledger.markRead('chat-b', 'message-2')
    ledger.save(gate, write)

    expect(patches).toEqual([])
    expect(ledger.state.threads).toEqual([])
    expect(ledger.readThrough('chat-a')).toBeUndefined()
  })

  it('writes again after forgetting everything with the storage cleared, even when nothing was held', () => {
    const kept = openLedger()
    const keptWriter = writer()
    kept.forgetAll({ storageCleared: false })
    kept.save(undefined, keptWriter.write)
    expect(keptWriter.patches).toEqual([])

    const cleared = openLedger()
    const clearedWriter = writer()
    cleared.forgetAll({ storageCleared: true })
    cleared.save(undefined, clearedWriter.write)
    expect(clearedWriter.patches).toEqual([{ gate: undefined, threads: [], extractedThrough: [] }])
  })

  it('forgets the threads and read positions of deleted chat sessions only', () => {
    const ledger = openLedger()
    ledger.add([question], 'chat-a', NOW_MS, DAY_ENDS_AT_MS)
    ledger.add([question], 'chat-b', NOW_MS, DAY_ENDS_AT_MS)
    ledger.markRead('chat-a', 'message-1')
    ledger.markRead('chat-b', 'message-2')

    ledger.forgetSessions(['chat-a'])

    expect(ledger.state.threads.map(thread => thread.sessionId)).toEqual(['chat-b'])
    expect(ledger.readThrough('chat-a')).toBeUndefined()
    expect(ledger.readThrough('chat-b')).toBe('message-2')
  })

  it('keeps the read positions of the 64 most recently extracted sessions', () => {
    const ledger = openLedger()
    for (let index = 0; index < 64; index++)
      ledger.markRead(`chat-${index}`, `message-${index}`)
    // Reading the oldest session again makes it the newest, so the next new session drops chat-1 instead.
    ledger.markRead('chat-0', 'message-0b')
    ledger.markRead('chat-new', 'message-new')

    expect(ledger.readThrough('chat-0')).toBe('message-0b')
    expect(ledger.readThrough('chat-1')).toBeUndefined()
    expect(ledger.readThrough('chat-2')).toBe('message-2')
    expect(ledger.readThrough('chat-new')).toBe('message-new')
  })

  it('consumes a thread once her turn about it spoke, and prunes expired ones', () => {
    const ledger = openLedger()
    ledger.add([question, { kind: 'topic', summary: 'Their new desk.', cue: 'the desk' }], 'chat-a', NOW_MS, DAY_ENDS_AT_MS)
    const [raised, other] = ledger.state.threads

    ledger.raise(raised.topicKey, NOW_MS + 1)
    expect(ledger.state.threads).toEqual([other])

    expect(ledger.prune(other.expiresAtMs).threads).toEqual([])
  })
})
