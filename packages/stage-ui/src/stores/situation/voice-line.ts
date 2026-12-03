import type { VoiceLine } from '@proj-airi/character-mind'
import type { GateOutcome } from '@proj-airi/stage-shared/situation'

import type { ChatUnpromptedResult } from '../chat'

import { errorMessageFrom } from '@moeru/std'

/** A refused line answers its waiting caller `failed` with this error: another line's turn is pending, nothing failed. */
export const LINE_BUSY_ERROR = 'Another unprompted turn is still pending'

/** The line whose chat turn runs. */
export interface OpenLine {
  /** The chat message id of the turn. A widget's or a notice's caller waits under it. */
  chatTurnId: string
  sessionId: string
  line: VoiceLine
  /** Whether the turn's first literal arrived. */
  spoken: boolean
}

/** What a line does around its turn. Each effect runs at most once. */
export interface LineEffects {
  /** Runs when the slot accepts the line, before the send; the slot is already pending. A refused line never runs it. */
  start?: () => void
  /** Receives what became of the line: `refused`, or the first of spoken, declined, and the turn's result. */
  outcome?: (outcome: GateOutcome | 'refused') => void
  /** Receives the turn's result, before the line's caller does. */
  result?: (result: ChatUnpromptedResult) => void
}

interface RunningLine extends OpenLine {
  /** Settles the line once, with its effects. */
  settle: (outcome: GateOutcome) => void
  /** Settles the line `failed` without its effects, unless it settled already. */
  drop: () => void
  /** Set by {@link VoiceLineSlot.end}: the leadership that ran the line is over, so its result is not counted. */
  ended: boolean
}

/**
 * The single unprompted turn of the situation store, for every line kind: reach-out, touch reaction, widget, and
 * notice. One line runs at a time. A line that finds another line's turn pending is refused before any of its effects
 * run, and its waiting caller is answered. An accepted line settles once, on the first of its first spoken literal, its
 * decline, and its turn's result; a thrown send counts as failed. A widget's or a notice's caller is answered exactly
 * once: with the turn's result, `cancelled`, or `failed`.
 *
 * The end of leadership ({@link end}) stops tracking the open line, but its turn still runs in chat, so the slot stays
 * {@link pending} until that turn's result arrives. The result is then dropped: the line settles `failed` if it had not
 * settled, and neither its outcome nor its result effect runs.
 */
export class VoiceLineSlot {
  #pending = false
  #open: RunningLine | undefined
  /** The callers of widget and notice requests that have no answer yet, by turn id. */
  readonly #callers = new Map<string, (result: ChatUnpromptedResult) => void>()

  /** Whether a line's chat turn has no result yet, also after {@link end}. */
  get pending(): boolean {
    return this.#pending
  }

  /** The line whose turn runs, from an accepted {@link run} until its result or {@link end}. */
  get open(): Readonly<OpenLine> | undefined {
    return this.#open
  }

  /**
   * Runs one line's chat turn through `submit` and resolves with what became of it. While another line's turn is
   * pending it refuses at once: it calls `outcome('refused')` and answers a caller waiting under the line's chat turn
   * id with `failed`. Otherwise it calls `start`, then `submit`.
   */
  run(open: Omit<OpenLine, 'spoken'>, submit: () => Promise<ChatUnpromptedResult>, effects: LineEffects = {}): Promise<GateOutcome | 'refused'> {
    if (this.#pending) {
      effects.outcome?.('refused')
      this.answer(open.chatTurnId, { status: 'failed', error: LINE_BUSY_ERROR })
      return Promise.resolve('refused')
    }
    // The slot holds the line from here, so a line that `start` runs is refused. A `start` that throws frees it again.
    this.#pending = true
    try {
      effects.start?.()
    }
    catch (error) {
      this.#pending = false
      throw error
    }
    return new Promise((resolve) => {
      let settled = false
      const running: RunningLine = {
        ...open,
        spoken: false,
        ended: false,
        settle(outcome) {
          if (settled)
            return
          settled = true
          effects.outcome?.(outcome)
          resolve(outcome)
        },
        drop() {
          settled = true
          resolve('failed')
        },
      }
      this.#open = running
      void this.#awaitResult(running, submit, effects)
    })
  }

  async #awaitResult(running: RunningLine, submit: () => Promise<ChatUnpromptedResult>, effects: LineEffects) {
    let result: ChatUnpromptedResult
    try {
      result = await submit()
    }
    catch (error) {
      result = { status: 'failed', error: errorMessageFrom(error) ?? 'Unknown unprompted turn failure' }
    }
    finally {
      this.#pending = false
      if (this.#open === running)
        this.#open = undefined
    }
    // A line that spoke or declined before the end keeps that outcome; any other ends as failed.
    if (running.ended) {
      running.drop()
      return
    }
    // A spoken turn settles at its first literal; a spoken result that arrives first settles it the same way.
    if (result.status === 'spoken')
      running.spoken = true
    running.settle(result.status)
    effects.result?.(result)
    this.answer(running.chatTurnId, result)
  }

  /**
   * Records the first spoken literal of a turn: the open line settles as spoken. Returns whether `chatTurnId` is the
   * open line's turn; a turn that the slot no longer tracks returns false.
   */
  spoke(chatTurnId: string): boolean {
    const open = this.#open
    if (open?.chatTurnId !== chatTurnId)
      return false
    open.spoken = true
    open.settle('spoken')
    return true
  }

  /** Records that the open line's turn was declined; a turn that the slot does not track is ignored. */
  declined(chatTurnId: string) {
    if (this.#open?.chatTurnId === chatTurnId)
      this.#open.settle('declined')
  }

  /** Waits for the answer of a widget or notice request, under the chat turn id its line will run with. */
  wait(turnId: string, caller: (result: ChatUnpromptedResult) => void) {
    this.#callers.set(turnId, caller)
  }

  /** Answers the caller waiting under `turnId` once; a later answer for the same turn does nothing. */
  answer(turnId: string, result: ChatUnpromptedResult) {
    const caller = this.#callers.get(turnId)
    this.#callers.delete(turnId)
    caller?.(result)
  }

  /** Answers `failed` to every caller whose line is not running; a running line answers with its result. */
  failWaiting(error: string) {
    for (const turnId of [...this.#callers.keys()]) {
      if (this.#open?.chatTurnId !== turnId)
        this.answer(turnId, { status: 'failed', error })
    }
  }

  /**
   * The end of leadership, or a gate stop: the open line is no longer tracked, and every caller is answered `failed`,
   * the open line's included. The slot stays {@link pending} until the turn's result, which is then dropped.
   */
  end(error: string) {
    if (this.#open) {
      this.#open.ended = true
      this.#open = undefined
    }
    for (const turnId of [...this.#callers.keys()])
      this.answer(turnId, { status: 'failed', error })
  }
}
