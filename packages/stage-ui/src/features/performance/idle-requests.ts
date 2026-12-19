import type { CharacterMind, MindStage, MindStep, MindStimulus } from '@proj-airi/character-mind'
import type { IdleBehaviourKind } from '@proj-airi/motion-driver-natural/idle-activities'
import type { IdleRefusalReason } from '@proj-airi/motion-driver-natural/idle-schedule'

/** One click on a lab idle button. The lab makes `requestId`, unique per click. */
export interface IdleRequest {
  requestId: string
  kind: IdleBehaviourKind
}

/** How the owner of a dispatched request went away: another stage became the newest, or its model changed. */
export type IdleRequestOwnerLoss = 'stage-changed' | 'model-changed'

/**
 * What became of a request, as a stage window saw it. `declined` comes from the mind before dispatch
 * (`idle-activities-off`, `no-posture`) or from the performer that owns it (an {@link IdleRefusalReason}).
 * `unconfirmed` means no performer can confirm it: none at dispatch (`no-performer`), its owner went away before the
 * start, or the lab heard no start or refusal in time (`no-answer`, set by the lab).
 */
export type IdleRequestOutcome
  = | { kind: 'dispatched', model: string }
    | { kind: 'started' }
    | { kind: 'finished' }
    | { kind: 'interrupted', reason: 'released' | 'woken-on-request' | IdleRequestOwnerLoss }
    | { kind: 'declined', reason: 'idle-activities-off' | 'no-posture' | IdleRefusalReason }
    | { kind: 'unconfirmed', reason: 'no-performer' | 'no-answer' | IdleRequestOwnerLoss }

/** Why a request was declined, interrupted or left unconfirmed. */
export type IdleRequestReason = Extract<IdleRequestOutcome, { reason: unknown }>['reason']

/** One outcome, sent from the stage window that answered to the lab. `source` names that window's tracker. */
export interface IdleRequestReport {
  requestId: string
  source: string
  outcome: IdleRequestOutcome
}

/**
 * The Natural performer a stage holds now, or null while it has none (another driver, a model loading). `controller`
 * is the performer object itself, which a model reload replaces; `model` names the model for the lab.
 */
export interface StagePerformerIdentity {
  controller: object
  model: string
}

interface OpenRequest {
  requestId: string
  report: (outcome: IdleRequestOutcome) => void
  intentId: string
  stage: MindStage
  controller: object
  seq: number | null
  dispatchedAt: number
}

/** How long a dispatched request may wait for its start or refusal before the tracker gives it up as unconfirmed. */
export const IDLE_REQUEST_EXPIRE_MS = 10_000

/**
 * Follows each lab idle request through one window's character mind: the mind's answer, then the reports of the
 * newest stage and its performer at dispatch, which own the outcome. It steps the mind with the same `idle-play` the
 * conductor sends, so priority, cooldowns and self-observation stay the mind's. It never retries or forces a start.
 *
 * Other stages still receive the order; their reports never reach the mind, so they never reach the tracker. The
 * owner is checked at every mind step and at every `check`, which the window calls on a short timer while a request
 * is open: a stage that loses the newest place or reloads its model ends the request as unconfirmed before its start
 * and as interrupted after it.
 */
export class IdleRequestTracker {
  private readonly pending = new Map<MindStimulus, { requestId: string, report: (outcome: IdleRequestOutcome) => void }>()
  private readonly open: OpenRequest[] = []
  private readonly stopStep: () => void

  constructor(
    private readonly mind: CharacterMind,
    /** The newest attached stage and its performer now; undefined without a stage. */
    private readonly owner: () => { stage: MindStage, performer: StagePerformerIdentity | null } | undefined,
    private readonly now: () => number,
  ) {
    this.stopStep = mind.onStep(step => this.step(step))
  }

  /** Whether a request is waiting for its end, so the window keeps checking its owner. */
  get watching(): boolean {
    return this.open.length > 0
  }

  /** Asks the mind for the act; `report` hears each outcome of this request. */
  request(request: IdleRequest, report: (outcome: IdleRequestOutcome) => void): void {
    const stimulus: MindStimulus = { kind: 'idle-play', act: request.kind }
    this.pending.set(stimulus, { requestId: request.requestId, report })
    this.mind.receive(stimulus)
  }

  /** Ends each open request whose owner went away, and each that has neither started nor been refused in time. */
  check(): void {
    const owner = this.owner()
    const now = this.now()
    const ended: { open: OpenRequest, outcome: IdleRequestOutcome }[] = []
    for (const open of this.open) {
      const loss = owner?.stage !== open.stage
        ? 'stage-changed'
        : owner.performer?.controller !== open.controller ? 'model-changed' : null
      if (loss !== null)
        ended.push({ open, outcome: open.seq === null ? { kind: 'unconfirmed', reason: loss } : { kind: 'interrupted', reason: loss } })
      else if (open.seq === null && now - open.dispatchedAt >= IDLE_REQUEST_EXPIRE_MS)
        ended.push({ open, outcome: { kind: 'unconfirmed', reason: 'no-answer' } })
    }
    for (const { open, outcome } of ended) {
      this.close(open)
      open.report(outcome)
    }
  }

  dispose(): void {
    this.stopStep()
    this.pending.clear()
    this.open.length = 0
  }

  private step(step: MindStep) {
    for (const stimulus of step.stimuli) {
      const asked = this.pending.get(stimulus)
      if (asked) {
        this.pending.delete(stimulus)
        this.answer(asked.requestId, asked.report, step)
      }
    }
    this.check()
    for (const stimulus of step.stimuli) {
      if (stimulus.kind === 'idle')
        this.reports(stimulus.reports)
    }
  }

  /** The mind answers one `idle-play` per step, so the step's act order or refusal is this request's. */
  private answer(requestId: string, report: (outcome: IdleRequestOutcome) => void, step: MindStep) {
    const intent = step.intents.find(each => each.kind === 'idle-act' && each.requested)
    if (intent) {
      const owner = this.owner()
      if (!owner?.performer) {
        report({ kind: 'unconfirmed', reason: 'no-performer' })
        return
      }
      this.open.push({ requestId, report, intentId: intent.id, stage: owner.stage, controller: owner.performer.controller, seq: null, dispatchedAt: this.now() })
      report({ kind: 'dispatched', model: owner.performer.model })
      return
    }
    const refusal = step.refusals.find(each => each.kind === 'idle-act')
    report(refusal?.reason === 'disabled'
      ? { kind: 'declined', reason: 'idle-activities-off' }
      : refusal
        ? { kind: 'declined', reason: 'no-posture' }
        : { kind: 'unconfirmed', reason: 'no-performer' })
  }

  private reports(reports: Extract<MindStimulus, { kind: 'idle' }>['reports']) {
    for (const report of reports) {
      if (report.kind === 'started' || report.kind === 'refused') {
        const open = this.open.find(each => each.intentId === report.intentId && each.seq === null)
        if (!open)
          continue
        if (report.kind === 'started') {
          open.seq = report.seq
          open.report({ kind: 'started' })
        }
        else {
          this.close(open)
          open.report({ kind: 'declined', reason: report.reason })
        }
      }
      else if (report.kind === 'ended') {
        const open = this.open.find(each => each.seq === report.seq)
        if (!open)
          continue
        this.close(open)
        // A played sleep wakes by itself when its time is up: that is its end.
        open.report(report.how === 'finished' || report.how === 'woken'
          ? { kind: 'finished' }
          : { kind: 'interrupted', reason: report.how })
      }
    }
  }

  private close(open: OpenRequest) {
    this.open.splice(this.open.indexOf(open), 1)
  }
}

/** Where a lab request stands. Every status other than `waiting`, `dispatched` and `started` is final. */
export type IdleRequestStatus = 'waiting' | IdleRequestOutcome['kind']

/** One click as the lab shows it. */
export interface IdleRequestEntry {
  requestId: string
  act: IdleBehaviourKind
  status: IdleRequestStatus
  /** The reason of a declined, interrupted or unconfirmed request; null otherwise. */
  reason: IdleRequestReason | null
  /** The model of the performer that owns the request, once dispatched. */
  model: string | null
  /** Seconds from the start to the end, for a request that started and ended. */
  playedSeconds: number | null
  /** Reports after the request ended, or from a window that does not own it; kept for diagnosis, never applied. */
  late: IdleRequestOutcome[]
}

/** How long the lab waits from a click for a start or a refusal. */
export const IDLE_REQUEST_CONFIRM_MS = 2000

const finalStatuses: ReadonlySet<IdleRequestStatus> = new Set(['finished', 'interrupted', 'declined', 'unconfirmed'])

/**
 * The lab's record of its own clicks, newest first. A click waits {@link IDLE_REQUEST_CONFIRM_MS} for a start or a
 * refusal and then counts as unconfirmed; the deadline covers only that first confirmation, and it changes nothing
 * on the stage. The first window to report owns the request. A final status never reopens; later reports are kept as
 * `late`. Entries live only in this lab: nothing is persisted or replicated.
 */
export class IdleRequestLedger {
  private list: IdleRequestEntry[] = []
  private readonly timers = new Map<string, () => void>()
  private readonly sources = new Map<string, string>()
  private readonly startedAt = new Map<string, number>()
  private counter = 0

  constructor(
    private readonly options: {
      now: () => number
      /** Calls `fire` after `ms`, and returns the function that cancels it. */
      after: (ms: number, fire: () => void) => () => void
      changed: (entries: readonly IdleRequestEntry[]) => void
      /** A prefix that keeps this lab's request ids apart from another lab's. */
      prefix: string
      limit?: number
    },
  ) {}

  get entries(): readonly IdleRequestEntry[] {
    return this.list
  }

  /** Records a click and returns the request to send. */
  click(act: IdleBehaviourKind): IdleRequest {
    const requestId = `${this.options.prefix}-${++this.counter}`
    const entry: IdleRequestEntry = { requestId, act, status: 'waiting', reason: null, model: null, playedSeconds: null, late: [] }
    const dropped = [entry, ...this.list].slice(this.options.limit ?? 8)
    for (const old of dropped)
      this.forget(old.requestId)
    this.list = [entry, ...this.list].slice(0, this.options.limit ?? 8)
    this.timers.set(requestId, this.options.after(IDLE_REQUEST_CONFIRM_MS, () => {
      this.timers.delete(requestId)
      this.update(requestId, current => current.status === 'waiting' || current.status === 'dispatched'
        ? { ...current, status: 'unconfirmed', reason: 'no-answer' }
        : current)
    }))
    this.options.changed(this.list)
    return { requestId, kind: act }
  }

  /** Applies a stage window's report to the request it names; a request this lab did not send is ignored. */
  report({ requestId, source, outcome }: IdleRequestReport): void {
    const entry = this.list.find(each => each.requestId === requestId)
    if (!entry)
      return
    const owner = this.sources.get(requestId) ?? source
    this.sources.set(requestId, owner)
    if (owner !== source || finalStatuses.has(entry.status) || !this.follows(entry.status, outcome)) {
      this.update(requestId, current => ({ ...current, late: [...current.late, outcome] }))
      return
    }
    if (outcome.kind !== 'dispatched')
      this.cancelTimer(requestId)
    if (outcome.kind === 'started')
      this.startedAt.set(requestId, this.options.now())
    this.update(requestId, current => this.apply(current, outcome))
  }

  dispose(): void {
    for (const cancel of this.timers.values())
      cancel()
    this.timers.clear()
  }

  /** Whether `outcome` may follow `status`: nothing goes back to dispatched, and an end needs a start. */
  private follows(status: IdleRequestStatus, outcome: IdleRequestOutcome) {
    switch (outcome.kind) {
      case 'dispatched':
        return status === 'waiting'
      case 'started':
        return status === 'waiting' || status === 'dispatched'
      case 'finished':
        return status === 'started'
      case 'interrupted':
        return status === 'started'
      default:
        return true
    }
  }

  private apply(entry: IdleRequestEntry, outcome: IdleRequestOutcome): IdleRequestEntry {
    switch (outcome.kind) {
      case 'dispatched':
        return { ...entry, status: 'dispatched', model: outcome.model }
      case 'started':
        return { ...entry, status: 'started' }
      case 'finished':
      case 'interrupted': {
        const startedAt = this.startedAt.get(entry.requestId)
        const playedSeconds = startedAt === undefined ? null : (this.options.now() - startedAt) / 1000
        return { ...entry, status: outcome.kind, reason: outcome.kind === 'interrupted' ? outcome.reason : null, playedSeconds }
      }
      case 'declined':
      case 'unconfirmed':
        return { ...entry, status: outcome.kind, reason: outcome.reason }
    }
  }

  private update(requestId: string, change: (entry: IdleRequestEntry) => IdleRequestEntry) {
    this.list = this.list.map(each => each.requestId === requestId ? change(each) : each)
    this.options.changed(this.list)
  }

  private cancelTimer(requestId: string) {
    this.timers.get(requestId)?.()
    this.timers.delete(requestId)
  }

  private forget(requestId: string) {
    this.cancelTimer(requestId)
    this.sources.delete(requestId)
    this.startedAt.delete(requestId)
  }
}
