import type { ChatHistoryItem, ChatPartWake, ChatSlicesPart } from '../../types/chat'
import type { StoredRecipeValue } from './card-storage'
import type { CardEffects, CardEvent, CardFetchRequest, CardScript } from './script'

import { addMilliseconds } from 'date-fns'
import { millisecondsInMinute } from 'date-fns/constants'

import { storedFor } from './card-storage'

/**
 * Where an event comes from. The origin decides which effects of the event apply:
 * - `hand`: a press, the end of a drag or a pinch, a field, or a file that the owner picked. Every effect applies.
 * - `answer`: the answer of an ask or the response of a fetch. Every effect applies, except `send`, `open`, and `save`.
 * - `wake`: a wake of the card. The same effects as an answer apply.
 * - `model`: an event from the model in a turn. Only `update`, `end`, and `wake` apply, so the model can start a timer
 *   that it showed, and a card and the model never call each other in a loop.
 */
export type CardEventOrigin = 'hand' | 'answer' | 'wake' | 'model'

/** The effects that call the model or the network. */
export type CardCall = 'ask' | 'fetch' | 'report'

/**
 * The capabilities that a card uses at the moment it needs them. The owner allows each use, or allows it always, so the
 * recipe editor shows a switch for these. Files need no switch, because the owner picks each file and saves each file.
 */
export const CARD_HELD_KINDS = ['model', 'network'] as const

export type CardHeldKind = typeof CARD_HELD_KINDS[number]

/**
 * A use that waits for the owner, with the purpose that the recipe gave when the card asked. The question shows this
 * purpose, and the use runs only while the recipe still gives it.
 */
export interface CardHeldUse {
  kind: CardHeldKind
  purpose: string
}

/** Whether a recipe can use a capability: it did not declare it, the owner allows each use, or the owner allows it always. */
export type CardCapability = 'missing' | 'ask' | 'allowed'

/** The part as the runtime reads it. */
export interface CardPartView {
  data: unknown
  /** Undefined before the first event. */
  state?: unknown
  text: string
  wake?: ChatPartWake
  /** The work of another recipe reached the part. See `ChatSlicesPart`. */
  mixed?: true
}

/**
 * Why a use did not run: the owner said no, the recipe did not declare the capability, the card used its calls, or a
 * newer use of the card or a new version of its recipe took the place of one that waited for the owner.
 */
export type CardRefusal = 'owner' | 'missing' | 'limit' | 'replaced'

/** A change of the part. A `wake` of null removes the wake that waits. */
export interface CardPartChange {
  state?: unknown
  text?: string
  ended?: true
  wake?: ChatPartWake | null
  /** Marks the part. No change removes the mark. */
  mixed?: true
}

/** What the runtime of a part reaches outside it. The chat and a preview each give their own. */
export interface CardPartHost {
  /**
   * The script of the part. Undefined when its card is gone, for example after the recipe was turned off. `mixed` asks
   * for the load of the module that the work of another recipe can reach.
   */
  script: (mixed: boolean) => Promise<{ script: CardScript, card?: string } | undefined>
  /** Loads what `read` needs, for example the messages of a session that no window opened since the start. */
  load?: () => Promise<void>
  /** The part now. Undefined when the part takes no more events: it ended, its chat is archived, or it is gone. */
  read: () => CardPartView | undefined
  /** The part takes no more events, for example after a wake found it deleted. The owner of the runtime drops it. */
  forget?: () => void
  write: (change: CardPartChange) => Promise<void>
  capability: (kind: CardHeldKind | 'files') => CardCapability
  /** The purpose that the recipe gives for a capability now. */
  purpose: (kind: CardHeldKind) => string
  /** The storage of the recipe as it was written. The event that reads a marked one marks its part. */
  stored: () => Promise<StoredRecipeValue | undefined>
  /** Keeps a new storage of the recipe with the version that `script` declares. `mixed` marks the storage. */
  store: (script: CardScript, value: unknown, mixed: boolean) => Promise<void>
  /** Shows that a use waits for the owner, or hides it with undefined. */
  hold: (use: CardHeldUse | undefined) => void
  allowAlways: (kind: CardHeldKind) => Promise<void>
  ask: (prompt: string, text: string, signal: AbortSignal) => Promise<{ value: unknown } | { error: string }>
  fetch: (request: CardFetchRequest, signal: AbortSignal) => Promise<{ value: unknown } | { error: string }>
  /** `mixed` is the mark of the part after this event. The part can be over by now, so the runtime passes the mark. */
  report: (text: string, mixed: boolean) => void
}

/** The effects that the view of the part runs, because they need the hand of the owner in that view. */
export interface CardHandEffects {
  send?: string
  /** The mark of the part that sends the message. */
  mixed?: true
  open?: { name: string, accept?: string }
  save?: { fileName?: string, text: string, type?: string, name?: string }
}

/** What an event did. `mixed` says that the text of the result can hold the work of another recipe. */
export type CardDispatchResult
  = | { status: 'done', changed: boolean, text: string, hand?: CardHandEffects, mixed?: true }
    | { status: 'problem', problem: string, mixed?: true }

/**
 * The part that `partId` names in a stored reply, while it takes events: its card did not end it. Two parts of one kind
 * live side by side, for example two reminders, so each event names its part.
 */
export function livePartOf(messages: readonly ChatHistoryItem[], messageId: string, partId: string): ChatSlicesPart | undefined {
  const message = messages.find(entry => entry.id === messageId)
  if (message?.role !== 'assistant' || !message.slices)
    return undefined
  const part = message.slices.find(slice => slice.type === 'part' && slice.id === partId)
  return part?.type === 'part' && !part.ended ? part : undefined
}

/** Whether a stored wake is the one that `wake` names. A part that was read again holds a copy of its wake. */
function isSameWake(stored: ChatPartWake | undefined, wake: ChatPartWake) {
  return stored?.at === wake.at && stored.name === wake.name
}

/** Each press of the owner allows one of each call in the events that follow from it. */
const PRESS_ALLOWS: readonly CardCall[] = ['ask', 'fetch', 'report']

/**
 * A part calls without a press at most once in this time for each kind of call, for example a fetch on an hourly wake
 * or a report at the end of a timer that the model started. A card that loops costs at most one model call and one
 * request a minute.
 */
const FREE_CALL_INTERVAL_MS = millisecondsInMinute

/** A use that waits for the owner. */
interface HeldUse {
  kind: CardHeldKind
  /** The purpose and the script of the recipe when the card asked. A use runs only while both stay. */
  purpose: string
  script: CardScript
  /** The event that asked had the mark, so `script` is the load of the module for marked work. */
  mixed: boolean
  run: () => Promise<void>
  refuse: (reason: CardRefusal) => Promise<void>
}

/**
 * Runs the events of one part through its card script and applies their effects. One runtime lives for each part that
 * takes events, in the place that owns the part: the chat session for a part in the chat, and the preview for a part
 * in Settings. A view only draws the part and sends the events of the hand.
 *
 * A press of the owner allows one ask, one fetch, and one report in the events that follow from it, its answers and
 * its wakes. The events of one press share one budget: each event takes its calls before its wake and its answers get
 * what is left. A wake that a restart arms again gets what was left when the wake was stored. Without a press, a part
 * makes each kind of call at most once a minute. A call over that comes back to the card as a refusal, and an event
 * that brings a refusal makes no call, so a card never calls in a loop.
 *
 * The part keeps at most one wake and one use that waits for the owner. A new one replaces the old one. The wake is
 * stored in the part, so it fires again after a restart. `dispose` stops the wake and the calls on their way, and the
 * part keeps what it stored.
 */
export class CardPartRuntime {
  private timer: ReturnType<typeof setTimeout> | undefined
  /** The wake that the timer waits for, or whose event still runs. Another wake or none in its place cancels it. */
  private armed: ChatPartWake | undefined
  private held: HeldUse | undefined
  private calls = new AbortController()
  /** Events run one at a time, so each one reads the state that the one before it wrote. */
  private queue: Promise<unknown> = Promise.resolve()
  /** When the part last made each kind of call without a press. */
  private freeCalls: Partial<Record<CardCall, number>> = {}

  constructor(private readonly host: CardPartHost) {}

  /**
   * Runs one event. A drag can pass the state that it draws now, so the event reads the state under the hand. An event
   * that brings a refusal is `quiet`: it makes no call. `allows` is the budget of the press that the event follows
   * from, and the event takes its calls from that same array. A `mixed` event marks the part.
   * `wake` is the wake that fires.
   */
  dispatch(event: CardEvent, origin: CardEventOrigin, options: { base?: { state: unknown, text: string }, allows?: CardCall[], quiet?: true, mixed?: boolean, wake?: ChatPartWake } = {}): Promise<CardDispatchResult> {
    const allows = options.allows ?? (origin === 'hand' ? [...PRESS_ALLOWS] : [])
    const run = this.queue.then(() => this.run(event, origin, options.base, allows, options.quiet ?? false, options.mixed ?? false, options.wake))
    this.queue = run.catch(() => {})
    return run
  }

  /** Arms the wake that the part stores, for example after a restart. A wake that is due fires now. */
  async resume() {
    await this.host.load?.()
    const wake = this.host.read()?.wake
    if (wake && !isSameWake(this.armed, wake))
      this.arm(wake, [...(wake.allows ?? [])])
  }

  /** The answer of the owner to a use that waits. */
  async decide(choice: 'once' | 'always' | 'deny') {
    const held = this.held
    this.held = undefined
    this.host.hold(undefined)
    if (!held)
      return
    if (choice === 'deny')
      return held.refuse('owner')
    // The owner allowed what the question showed. A recipe that changed its code or its purpose meanwhile asks again,
    // so an approval never runs a use or grants a capability that the owner did not see.
    const current = await this.host.script(held.mixed)
    if (current?.script !== held.script || this.host.purpose(held.kind) !== held.purpose)
      return held.refuse('replaced')
    if (choice === 'always')
      await this.host.allowAlways(held.kind)
    return held.run()
  }

  dispose() {
    clearTimeout(this.timer)
    this.timer = undefined
    this.armed = undefined
    this.calls.abort()
    this.calls = new AbortController()
    if (this.held)
      this.host.hold(undefined)
    this.held = undefined
  }

  private async run(event: CardEvent, origin: CardEventOrigin, base: { state: unknown, text: string } | undefined, allows: CardCall[], quiet: boolean, mixed: boolean, wake: ChatPartWake | undefined): Promise<CardDispatchResult> {
    await this.host.load?.()
    const part = this.host.read()
    if (!part) {
      this.dispose()
      this.host.forget?.()
      return { status: 'problem', problem: 'The card takes no more events: its card ended it, or its chat is archived.' }
    }
    // After the timer of a wake ended, an event before this one can have set another wake, also one with the same time.
    // The import of an older backup can have brought back the part without the wake.
    if (wake && (this.armed !== wake || !isSameWake(part.wake, wake)))
      return { status: 'done', changed: false, text: part.text }
    const record = await this.host.stored()
    // The one mark for all that this event does: the event brings it, the part has it, or the storage has it. The mark
    // of the storage counts also when this version of the module cannot read the value.
    const marked = mixed || part.mixed === true || record?.mixed === true
    const loaded = await this.host.script(marked)
    if (!loaded)
      return { status: 'problem', problem: 'The card of the part is not there now.' }
    const state = base ? base.state : part.state
    const outcome = loaded.script.explainOn(event, part.data, state, loaded.card, storedFor(loaded.script, record))
    if ('problem' in outcome)
      return { status: 'problem', problem: outcome.problem, ...(marked ? { mixed: true } : {}) }
    const effects: CardEffects = outcome.effects ?? {}
    // The state under the hand is stored at the end of a drag, also when the end itself changes nothing.
    const update = effects.update ?? (base && { state: base.state, text: base.text })
    const text = update?.text ?? part.text

    const change: CardPartChange = {}
    if (marked && !part.mixed)
      change.mixed = true
    if (update) {
      change.state = update.state
      change.text = text
    }
    // The model is in a turn already, and an event that brings a refusal must not call again, so neither calls. The
    // calls take their share of the budget before the wake stores it, so the wake gets only what is left.
    const calls = origin !== 'model' && !quiet
    const report = calls && effects.report && this.take(allows, 'report') ? effects.report : undefined
    // An answer cannot reach a part that ended, so an ended part asks and fetches nothing.
    const askCall = calls && !effects.end && effects.ask ? { ...effects.ask, taken: this.take(allows, 'ask') } : undefined
    const fetchCall = calls && !effects.end && effects.fetch ? { request: effects.fetch, taken: this.take(allows, 'fetch') } : undefined

    // A wake that fires leaves the part, unless the event asks for the next one.
    if (origin === 'wake')
      change.wake = null
    if (effects.end) {
      change.ended = true
      change.wake = null
    }
    else if (effects.wake) {
      change.wake = { at: addMilliseconds(Date.now(), effects.wake.after).getTime(), name: effects.wake.name, value: effects.wake.value }
      if (allows.length)
        change.wake.allows = [...allows]
    }
    // The storage is local data like the state, so every origin keeps it, an event of the model included.
    if (effects.store)
      await this.host.store(loaded.script, effects.store.value, marked)
    if (Object.keys(change).length)
      await this.host.write(change)

    // The end of an activity is the moment that a card reports most, so the report goes out before the part closes. A
    // report has no answer, so one over the limit drops.
    if (report)
      this.host.report(report, marked)

    // The last press of a card can end it and give a file or a message at once, for example "Finish and export".
    const hand: CardHandEffects = {}
    if (origin === 'hand') {
      if (effects.send) {
        hand.send = effects.send
        if (marked)
          hand.mixed = true
      }
      if (this.host.capability('files') !== 'missing') {
        if (effects.open)
          hand.open = effects.open
        if (effects.save)
          hand.save = effects.save
      }
    }
    const done: CardDispatchResult = { status: 'done', changed: Boolean(update) || Boolean(change.ended), text, hand: Object.keys(hand).length ? hand : undefined, ...(marked ? { mixed: true } : {}) }
    if (effects.end) {
      this.dispose()
      return done
    }
    if (change.wake)
      this.arm(change.wake, allows)
    else if (change.wake === null)
      this.disarm()

    if (askCall) {
      const { prompt, name = 'answer', taken } = askCall
      if (taken)
        this.use('model', () => this.ask(prompt, name, text, allows), name, loaded.script, marked)
      else
        void this.refuse(name, 'limit')
    }
    if (fetchCall) {
      const { request, taken } = fetchCall
      if (taken)
        this.use('network', () => this.fetch(request, allows), request.name, loaded.script, marked)
      else
        void this.refuse(request.name, 'limit')
    }
    return done
  }

  /** Takes one call: from what the press allows, or else from the minute of the part. */
  private take(allows: CardCall[], call: CardCall) {
    const index = allows.indexOf(call)
    if (index >= 0) {
      allows.splice(index, 1)
      return true
    }
    const now = Date.now()
    const last = this.freeCalls[call]
    if (last !== undefined && now - last < FREE_CALL_INTERVAL_MS)
      return false
    this.freeCalls[call] = now
    return true
  }

  /** Sends the card the refusal of a use, as the event that its answer would have been. */
  private refuse(event: string, reason: CardRefusal) {
    return this.dispatch({ name: event, value: { refused: true, reason } }, 'answer', { quiet: true })
  }

  /** Runs a use of a capability, or holds it for the owner. A recipe without the capability gets a refusal. */
  private use(kind: CardHeldKind, run: () => Promise<void>, event: string, script: CardScript, mixed: boolean) {
    const refuse = (reason: CardRefusal) => this.refuse(event, reason).then(() => {})
    const capability = this.host.capability(kind)
    if (capability === 'missing') {
      void refuse('missing')
      return
    }
    if (capability === 'allowed') {
      void run()
      return
    }
    // A newer use replaces the one that waits, and the older one is refused, so its card does not wait forever.
    const replaced = this.held
    const purpose = this.host.purpose(kind)
    this.held = { kind, purpose, script, mixed, run, refuse }
    this.host.hold({ kind, purpose })
    if (replaced)
      void replaced.refuse('replaced')
  }

  private async ask(prompt: string, name: string, text: string, allows: CardCall[]) {
    const signal = this.calls.signal
    const answer = await this.host.ask(prompt, text, signal)
    if (signal.aborted)
      return
    await this.dispatch({ name, value: 'value' in answer ? answer.value : { error: answer.error } }, 'answer', { allows })
  }

  private async fetch(request: CardFetchRequest, allows: CardCall[]) {
    const signal = this.calls.signal
    const response = await this.host.fetch(request, signal)
    if (signal.aborted)
      return
    await this.dispatch({ name: request.name, value: 'value' in response ? response.value : { error: response.error } }, 'answer', { allows })
  }

  /** Arms a wake. It fires with `allows`, the budget of the press that its event follows from. */
  private arm(wake: ChatPartWake, allows: CardCall[]) {
    this.disarm()
    this.armed = wake
    this.timer = setTimeout(() => {
      this.timer = undefined
      // The part keeps the wake until its event is stored, so a `resume` meanwhile must not arm it again.
      void this.dispatch({ name: wake.name, value: wake.value }, 'wake', { allows, wake })
        .catch(error => console.warn('[cards] The wake of a card failed:', error))
        .finally(() => {
          if (this.armed === wake)
            this.armed = undefined
        })
    }, Math.max(0, wake.at - Date.now()))
  }

  private disarm() {
    clearTimeout(this.timer)
    this.timer = undefined
    this.armed = undefined
  }
}
