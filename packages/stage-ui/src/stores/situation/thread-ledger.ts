import type { SavedGateMemory, ThreadDraft, ThreadState } from '@proj-airi/stage-shared/situation'

import type { ExtractionReadPosition, SavedInnerState, SavedInnerStatePatch } from '../../features/situation/inner-state'

import { addThreads, pruneThreads, raiseThread } from '@proj-airi/stage-shared/situation'

const NO_THREADS: ThreadState = Object.freeze({ threads: Object.freeze([]) })

/**
 * How many chat sessions keep their thread extraction read position; the least recently extracted one is dropped
 * first. A dropped session's next extraction reads its newest messages again, within the extraction caps.
 */
const EXTRACTION_READ_POSITIONS_MAX = 64

/**
 * The gate's open threads of every chat session and how far thread extraction read each session, for one gate run,
 * and the decision of when they need saving.
 *
 * The saved document also holds the user's slice of the gate memory, which the voice run owns, so {@link save} takes
 * that slice as input and writes the three together when one of them changed since the last save. A ledger saves
 * only while it is open: from {@link open} at the start of a gate run until {@link close}. It does not touch storage;
 * the caller's `write` does.
 *
 * Not to be confused with the inspector's extraction ledger, which lists extraction attempts.
 */
export class ThreadLedger {
  #threads: ThreadState = NO_THREADS
  /** Least recently extracted first. */
  #readPositions: readonly ExtractionReadPosition[] = []
  #open = false
  /** The durable state last saved, serialized; undefined when the next save must write. */
  #savedSnapshot: string | undefined

  /** Open threads of every chat session; the gate filters them by the active session. */
  get state(): ThreadState {
    return this.#threads
  }

  /** The id of the newest message of `sessionId` that thread extraction read. */
  readThrough(sessionId: string): string | undefined {
    return this.#readPositions.find(position => position.sessionId === sessionId)?.messageId
  }

  /**
   * Starts a gate run from the stored threads and read positions, which count as saved. The run's gate slice counts
   * as unset: until a mind publishes one, saves pass `undefined`, which keeps the stored slice.
   */
  open(saved: Pick<SavedInnerState, 'threads' | 'extractedThrough'>) {
    this.#open = true
    this.#threads = { threads: saved.threads }
    this.#readPositions = saved.extractedThrough
    this.#savedSnapshot = this.#snapshot(undefined)
  }

  /** Ends the gate run: the ledger empties and saves nothing until it opens again. Save first to keep what changed. */
  close() {
    this.#open = false
    this.#threads = NO_THREADS
    this.#readPositions = []
    this.#savedSnapshot = undefined
  }

  /** Adds the threads an extraction of `sessionId` found; they expire by `dayEndsAtMs` at the latest. */
  add(drafts: readonly ThreadDraft[], sessionId: string, nowMs: number, dayEndsAtMs: number) {
    this.#threads = addThreads(this.#threads, drafts, sessionId, nowMs, { dayEndsAtMs })
  }

  /** Records that extraction read `sessionId` through `messageId`, dropping the least recently extracted session past the cap. */
  markRead(sessionId: string, messageId: string) {
    const others = this.#readPositions.filter(position => position.sessionId !== sessionId)
    this.#readPositions = [...others.slice(-(EXTRACTION_READ_POSITIONS_MAX - 1)), { sessionId, messageId }]
  }

  /** Consumes the thread of `topicKey` once her turn about it spoke: a raised thread leaves the ledger. */
  raise(topicKey: string, nowMs: number) {
    const thread = this.#threads.threads.find(candidate => candidate.topicKey === topicKey)
    if (thread)
      this.#threads = pruneThreads(raiseThread(this.#threads, thread.id, nowMs), nowMs)
  }

  /** Drops expired and raised threads, and returns what is left. */
  prune(nowMs: number): ThreadState {
    this.#threads = pruneThreads(this.#threads, nowMs)
    return this.#threads
  }

  /** Forgets the threads and read positions of deleted chat sessions. */
  forgetSessions(sessionIds: readonly string[]) {
    const deleted = new Set(sessionIds)
    this.#threads = { threads: this.#threads.threads.filter(thread => !deleted.has(thread.sessionId)) }
    this.#readPositions = this.#readPositions.filter(position => !deleted.has(position.sessionId))
  }

  /**
   * Forgets every thread and read position. With `storageCleared`, the stored document is gone too, so the next save
   * writes even if nothing changed since the last one.
   */
  forgetAll({ storageCleared }: { storageCleared: boolean }) {
    this.#threads = NO_THREADS
    this.#readPositions = []
    if (storageCleared)
      this.#savedSnapshot = undefined
  }

  /**
   * Writes the threads, the read positions, and `gate` while the ledger is open and one of them changed since the
   * last save. `gate` is `undefined` before a mind published a memory in the run, which keeps the stored slice. A
   * refused write is retried at the next save.
   */
  save(gate: SavedGateMemory | undefined, write: (patch: SavedInnerStatePatch) => boolean) {
    if (!this.#open)
      return
    const snapshot = this.#snapshot(gate)
    if (snapshot === this.#savedSnapshot)
      return
    if (write({ gate, threads: this.#threads.threads, extractedThrough: this.#readPositions }))
      this.#savedSnapshot = snapshot
  }

  #snapshot(gate: SavedGateMemory | undefined): string {
    return JSON.stringify([gate, this.#threads.threads, this.#readPositions])
  }
}
