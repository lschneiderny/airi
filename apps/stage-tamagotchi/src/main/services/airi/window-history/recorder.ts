import type { WindowHistoryLoss, WindowHistoryStatus } from '../../../../shared/eventa'
import type { SegmentFile } from '../../../../shared/window-history/recording'
import type { WindowHistoryFs } from './directory'
import type { StorageFailureReason } from './failure'
import type { WindowHistoryContext, WindowHistoryInstant, WindowHistorySession } from './session'
import type { ProducerStartReason, WindowHistoryEvent, WindowHistoryObservation, WindowMarkerSource } from './storage'
import type { WindowObservation, WindowObservations } from './windows'

import { millisecondsInSecond } from 'date-fns/constants'
import { sumBy } from 'es-toolkit'

import { isSegmentExpired } from '../../../../shared/window-history/recording'
import { WindowHistoryStorageFailure } from './failure'
import { markerEvent, WindowHistoryStorage } from './storage'

export interface WindowHistoryRecorderOptions {
  /** The `window-history` folder of the profile. */
  directory: string
  /** The host capabilities have to be known, because the recorder reads the facts of the session at once. */
  session: Pick<WindowHistorySession, 'now' | 'cutoff' | 'context'>
  windows: Pick<WindowObservations, 'start' | 'stop' | 'snapshot' | 'cutMovements'>
  /**
   * Receives each change of the status, a first loss at once and a growing count once a second. It can run inside a
   * window event, so it must not block or throw.
   */
  onStatus: (status: WindowHistoryStatus) => void
  /** Hears of each segment that is deleted, also while recording is off. It must not block or throw. */
  onRemoved?: (segment: SegmentFile) => void
  /**
   * Hears that a clear has deleted the history, before anything new is stored and also when the recording cannot go on.
   * It must not block or throw.
   */
  onCleared?: () => void
  fs?: WindowHistoryFs
}

interface QueuedRecord {
  type: 'record'
  event: WindowHistoryEvent
  observation: WindowHistoryObservation
  bytes: number
  /** Hears once whether the record is stored, for whoever asked for the marker that it is. */
  settle?: (stored: boolean) => void
}

/** One call of {@link WindowHistoryRecorder.settled} that still waits. */
interface SettleWait {
  /** The entries of the call that are neither stored nor counted as lost. */
  open: Set<Queued>
  /** How many of the entries can still get a result. */
  unsettled: number
  /** One entry for each `gap` that can still report it, so at most one for each record and each reason. */
  losses: WindowHistoryLoss[]
  /** The numbers of the queued `gap` records of the call that were stored since. */
  storedGaps: Set<number>
  ended: PromiseWithResolvers<void>
}

/** What {@link WindowHistoryRecorder.settled} found out about the observations from before its call. */
export interface SettledObservations {
  /**
   * How many are not stored and in no loss. They still wait, for example because the disk refuses them, or they are a
   * start, a stop or a marker while recording is off, whose write failed during the wait.
   */
  waiting: number
  /**
   * The lost ones that no stored `gap` reported before the call. They are not added up, because a `gap` for one of them
   * can be stored later.
   */
  losses: WindowHistoryLoss[]
  /**
   * Whether the stored `gap` with this number can report one of `losses`. One that was stored before the call, or that
   * already waited then and is stored now, reports others, also when they share their time and reason with these.
   */
  mayReport: (seq: number) => boolean
}

/** A marker while recording is off. It is tried once, because the user can mark the problem again. */
interface QueuedMarker {
  type: 'marker'
  source: WindowMarkerSource
  observation: WindowHistoryObservation
  bytes: number
  done: PromiseWithResolvers<boolean>
}

interface QueuedStart {
  type: 'start'
  reason: Extract<ProducerStartReason, 'app-start' | 'recording-enabled'>
  /** Taken when its turn comes, because nothing is observed before. `null` says that the recording has not begun. */
  observation: WindowHistoryObservation | null
  bytes: number
  done: PromiseWithResolvers<void>
}

interface QueuedStop {
  type: 'stop'
  reason: 'disabled' | 'app-quit'
  observation: WindowHistoryObservation
  /** Everything that was lost had one more try at the time of the stop. There is no other one. */
  lossesRetried: boolean
  bytes: number
  done: PromiseWithResolvers<void>
}

interface QueuedClear {
  type: 'clear'
  /** The start of the next recording, or `null` to stay off. */
  observation: WindowHistoryObservation | null
  /** The history is gone, so what can still fail is the next recording. */
  deleted: boolean
  bytes: number
  done: PromiseWithResolvers<void>
}

type QueuedControl = QueuedStart | QueuedStop | QueuedClear
type Queued = QueuedRecord | QueuedMarker | QueuedControl

/** Everything that waits for the disk, with the write under way and the window states that the records keep. */
const QUEUE_MAX_RECORDS = 1024
const QUEUE_MAX_BYTES = 1024 * 1024

/** Added to each queued record. A failed record becomes a `gap`, which is longer, and that must still fit. */
const RECORD_RESERVE_BYTES = 256

/** A stop adds up to one `gap` for each reason, and its own record. */
const STOP_MAX_RECORDS = 4

/**
 * How many waiting records one write can take at quit. Each write looks at every segment first, and a second is too short
 * to do that for each record of a full queue.
 */
const QUIT_RUN_MAX_RECORDS = 16

const RETRY_MS = 5 * millisecondsInSecond
/**
 * How long a marker can wait for its write to begin, before whoever asked for it hears that it failed. A disk that
 * recovers has two tries by then.
 */
const MARKER_MAX_WAIT_MS = 2 * RETRY_MS
const LOSS_STATUS_MS = millisecondsInSecond
/** What waits for the disk has this long before the process ends. */
export const SHUTDOWN_MAX_MS = millisecondsInSecond

/**
 * Records AIRI's windows without ever making them wait for the disk.
 *
 * A window event only puts its observation into a bounded queue. One write runs at a time. What does not fit or cannot
 * be written is counted, and a `gap` record reports it as soon as the disk allows. After a queue overflow nothing is
 * accepted until the queue is empty, so one `gap` stands for the whole overflow.
 *
 * Create one for each app session. Call `open` first, also while recording is off, and `shutdown` last.
 */
export class WindowHistoryRecorder {
  readonly #storage: WindowHistoryStorage
  #queue: Queued[] = []
  /** The entries that the storage works on. A clear can take them out of the queue, but cannot call them back. */
  #inFlight: readonly Queued[] = []
  /** Markers whose time is over. One that a write already has stays here until that write ends. */
  readonly #overdue = new Set<QueuedRecord | QueuedMarker>()
  /** Lost observations that no queued `gap` reports yet, at most one entry for each reason. */
  #losses: WindowHistoryLoss[] = []
  #lost = 0
  /** Kept here and not on the records, so that a wait that ends early leaves nothing on records that go on waiting. */
  readonly #waits = new Set<SettleWait>()
  #failure: Omit<NonNullable<WindowHistoryStatus['failure']>, 'retrying'> | null = null
  #observing = false
  #running = false
  #retryTimer: NodeJS.Timeout | undefined
  #lossTimer: NodeJS.Timeout | undefined
  #shutdown: Promise<void> | null = null
  /** Nothing is observed anymore, and what waits has to reach the disk soon. A start after a {@link suspend} ends it. */
  #quitting = false
  #closed = false

  constructor(private readonly options: WindowHistoryRecorderOptions) {
    const { session: id, os, displayBackend, stageMode } = options.session.context()
    this.#storage = new WindowHistoryStorage({
      directory: options.directory,
      session: { id, os, displayBackend, stageMode },
      observe: () => this.#oldestWaiting() ?? this.#observation(),
      onRetention: failure => this.#setRetentionFailure(failure),
      onRemoved: options.onRemoved,
      fs: options.fs,
    })
  }

  /** Recovers and limits what earlier sessions left. A failure goes to the status, and the recorder tries again later. */
  async open(): Promise<void> {
    try {
      await this.#storage.open()
    }
    catch (error) {
      this.#setRetentionFailure(asStorageFailure(error))
    }
  }

  status(): WindowHistoryStatus {
    return {
      state: this.#state(),
      enabled: this.#observing || this.#lastControl()?.type === 'start',
      failure: this.#failure && { ...this.#failure, retrying: this.#failure.during === 'retention' || this.#queue.some(item => item.type !== 'marker') },
      unreported: this.#queue.reduce(
        (losses, item) => item.type === 'record' && item.event.type === 'gap' ? withLoss(losses, item.event) : losses,
        this.#losses,
      ).map(({ reason, dropped, from, to }) => ({ reason, dropped, from, to })),
      lost: this.#lost,
    }
  }

  /**
   * Starts to observe the windows, in this call unless a stop or a clear is still under way.
   *
   * With `recording-enabled` it rejects with a {@link WindowHistoryStorageFailure} when nothing can be stored, and
   * recording is off again. With `app-start` it goes on trying, because nobody is there to repeat it. It resolves early
   * when a later call takes the start back, so read the state from the status.
   */
  start(reason: QueuedStart['reason']): Promise<void> {
    if (this.#shutdown)
      return Promise.resolve()
    this.#quitting = false
    const last = this.#lastControl()
    if (last?.type === 'start')
      return last.done.promise
    if (this.#observing)
      return Promise.resolve()

    const item: QueuedStart = { type: 'start', reason, observation: null, bytes: 0, done: Promise.withResolvers() }
    this.#queue.push(item)
    this.#runNow()
    this.#notify()
    return item.done.promise
  }

  /**
   * Stops observing in this call and keeps the history. It never rejects: a failure is in the status, and what could not
   * be stored is reported by the next recording of this app session.
   */
  stop(): Promise<void> {
    return this.#stop('disabled')
  }

  /**
   * Deletes all history, with everything observed before this call. A recording goes on from the current windows.
   * Rejects with a {@link WindowHistoryStorageFailure} when something could not be deleted, or when the recording could
   * not go on. Recording is off then, and the status says which of them failed. During a {@link shutdown}
   * it also rejects when the history is not deleted by the end of its one second, and afterwards at once.
   */
  clear(): Promise<void> {
    this.options.windows.cutMovements()
    return this.#clear(this.#observing ? this.#observation() : null)
  }

  /** Stops, takes back a start that waits, and deletes all history. Rejects as {@link clear} does. */
  purge(): Promise<void> {
    this.#stopObserving()
    this.#takeBackStart()
    return this.#clear(null)
  }

  /**
   * Saves the state of the windows as they are in this call. While recording, the marker is one of its records, and a
   * lost one counts as every lost record does. While recording is off, it stays off.
   *
   * `stored` never rejects. It is `false` when the marker was not saved. A marker whose write has not begun after 10
   * seconds is lost. Once it has begun, its result, a quit, {@link clear} or {@link purge} ends the wait. Those two end
   * it with `false` in their call, before the deletion. The write goes on, so a failed deletion can leave the marker.
   */
  mark(source: WindowMarkerSource): { at: string, stored: Promise<boolean> } {
    const observation = this.#observation()
    return { at: observation.at, stored: this.#shutdown ? Promise.resolve(false) : this.#enqueueMarker(source, observation) }
  }

  /**
   * AIRI's windows and what runs them, as they are in this call. Nothing is recorded. Only what is observed later in this
   * session has a greater `elapsedMs`, whatever happens to the system clock.
   */
  current(): WindowHistoryObservation & { context: WindowHistoryContext } {
    return { ...this.#observation(this.options.session.cutoff()), context: this.options.session.context() }
  }

  /**
   * Waits until everything observed before this call is written or lost, for `limitMs` at most, and no longer than until
   * `signal` aborts. Nothing of the wait stays behind then.
   *
   * A `gap` that is written later can add up losses from before and after this call, so read neither it nor the status for
   * what was lost before.
   */
  async settled(limitMs: number, signal: AbortSignal): Promise<SettledObservations> {
    const { lastSeq } = this.#storage
    // A start whose turn has not come has observed nothing yet.
    const observed = this.#queue.filter(item => item.observation)
    const wait: SettleWait = { open: new Set(observed), unsettled: observed.length, losses: [...this.#losses], storedGaps: new Set(), ended: Promise.withResolvers() }
    if (observed.length && !signal.aborted) {
      const end = (): void => wait.ended.resolve()
      const timer = setTimeout(end, limitMs)
      signal.addEventListener('abort', end)
      this.#waits.add(wait)
      await wait.ended.promise
      this.#waits.delete(wait)
      signal.removeEventListener('abort', end)
      clearTimeout(timer)
    }
    const gaps = [...wait.open].flatMap(item => item.type === 'record' && item.event.type === 'gap' ? [item.event] : [])
    return {
      waiting: wait.open.size - gaps.length,
      losses: [...wait.losses, ...gaps],
      mayReport: seq => seq > lastSeq && !wait.storedGaps.has(seq),
    }
  }

  /** Tries a failed start or write again now, not in a few seconds. */
  retry(): void {
    if (this.#retryTimer)
      this.#runNow()
  }

  /**
   * Ends the recording as a quit does, and a later {@link start} can go on. Resolves when what waits is stored or counted
   * as lost, and when a clear or a marker that comes meanwhile has ended. It never rejects and has no time limit of its own.
   */
  async suspend(): Promise<void> {
    this.#quitting = true
    await this.#stop('app-quit')
    // A clear takes the place of the stop, and another one can take its place in turn. A marker comes behind them.
    for (let end = this.#lastEnd(); end && this.#lastControl()?.type !== 'start'; end = this.#lastEnd())
      await end
  }

  /**
   * Stops for good. What waits has one second to reach the disk, also a clear that comes meanwhile, and nothing new is
   * written after that.
   */
  shutdown(): Promise<void> {
    this.#shutdown ??= this.#close()
    return this.#shutdown
  }

  async #close(): Promise<void> {
    this.#quitting = true
    const deadline = Promise.withResolvers<'late'>()
    const timer = setTimeout(deadline.resolve, SHUTDOWN_MAX_MS, 'late')
    let ended = await Promise.race([this.#stop('app-quit').then(() => this.#storage.dispose()), deadline.promise])
    // A clear during the quit takes the place of the stop, and another one can take its place in turn. Nothing may wait
    // between the last look at the queue and the end below, because a clear could still come in between.
    for (let end = this.#lastEnd(); end && ended !== 'late'; end = this.#lastEnd())
      ended = await Promise.race([end, deadline.promise])
    clearTimeout(timer)

    this.#closed = true
    clearTimeout(this.#retryTimer)
    clearTimeout(this.#lossTimer)
    for (const item of this.#queue.splice(0)) {
      if (item.type === 'clear' && !item.deleted)
        item.done.reject(this.#refuseClear())
      else
        this.#settleUnstored(item)
    }
    // After a timeout, the storage still has to let go of its file when the disk answers.
    void this.#storage.dispose()
  }

  /** Runs inside a window event. While records are being lost, it does not even read the windows. */
  readonly #observe = ({ at, elapsedMs, ...event }: WindowObservation): void => {
    if (!this.#observing)
      return
    const instant = { at, elapsedMs }
    if (!this.#losses.length && this.#hasRoom(1, 0) && this.#enqueue(queuedRecord(event, this.#observation(instant))))
      return
    this.#loseNew(instant)
  }

  #enqueue(item: QueuedRecord): boolean {
    if (this.#losses.length || !this.#hasRoom(1, item.bytes))
      return false
    this.#queue.push(item)
    this.#run()
    return true
  }

  /** Counts an observation that the queue does not take, and reports the first one at once. */
  #loseNew(instant: WindowHistoryInstant): void {
    const known = this.#losses.length
    this.#lose({ reason: 'queue-full', dropped: 1, from: instant, to: instant })
    if (this.#losses.length > known)
      this.#notify()
    else
      this.#lossTimer ??= setTimeout(() => this.#notify(), LOSS_STATUS_MS)
  }

  #enqueueMarker(source: WindowMarkerSource, observation: WindowHistoryObservation): Promise<boolean> {
    const { promise, resolve } = Promise.withResolvers<boolean>()
    if (this.#observing) {
      const item: QueuedRecord = { ...queuedRecord(markerEvent(source, observation), observation), settle: resolve }
      if (this.#enqueue(item)) {
        this.#limitWait(item, promise)
      }
      else {
        this.#loseNew({ at: observation.at, elapsedMs: observation.elapsedMs })
        resolve(false)
      }
      return promise
    }

    const item: QueuedMarker = { type: 'marker', source, observation, bytes: bytesOf(observation), done: { promise, resolve, reject: () => {} } }
    if (!this.#hasRoom(1, item.bytes))
      return Promise.resolve(false)
    // The marker is older than a recording that has not begun. One that has begun comes first, with its stop.
    const start = this.#queue.findIndex(queued => queued.type === 'start' && !queued.observation)
    this.#queue.splice(start === -1 ? this.#queue.length : start, 0, item)
    this.#limitWait(item, promise)
    this.#runNow()
    return promise
  }

  #limitWait(item: QueuedRecord | QueuedMarker, stored: Promise<boolean>): void {
    const timer = setTimeout(() => {
      this.#overdue.add(item)
      this.#giveUpOverdue()
    }, MARKER_MAX_WAIT_MS)
    void stored.then(() => clearTimeout(timer))
  }

  /** Ends the wait of each overdue marker that no write has. A record becomes a `gap`, and a separate marker just goes. */
  #giveUpOverdue(): void {
    for (const item of this.#overdue) {
      if (this.#inFlight.includes(item))
        continue
      this.#overdue.delete(item)
      const index = this.#queue.indexOf(item)
      // Its write has ended, or a clear took it out.
      if (index === -1)
        continue
      if (item.type === 'marker') {
        this.#queue.splice(index, 1)
        this.#settleUnstored(item)
      }
      else {
        this.#replaceWithGap(index, item, this.#failure?.reason ?? 'write-failed')
        this.#notify()
      }
    }
  }

  #observation(instant: WindowHistoryInstant = this.options.session.now()): WindowHistoryObservation {
    const { windows, displays, externalStage } = this.options.windows.snapshot()
    return { at: instant.at, elapsedMs: instant.elapsedMs, build: this.options.session.context().build, snapshot: { windows, displays, externalStage } }
  }

  /**
   * The first observation that still waits for its write and is not too old for it. When the timer replaces the open
   * segment, the new one starts here: with a newer baseline, this observation would need yet another segment.
   */
  #oldestWaiting(): WindowHistoryObservation | undefined {
    const nowMs = Date.now()
    // The entries in flight come first. A clear can have taken them out of the queue.
    return [...this.#inFlight, ...this.#queue]
      .flatMap(item => item.observation ?? [])
      .find(({ at }) => !isSegmentExpired(at, nowMs))
  }

  #stop(reason: QueuedStop['reason']): Promise<void> {
    this.#takeBackStart()
    if (!this.#observing)
      return this.#lastEnd() ?? Promise.resolve()

    // The windows are read first, because some of their state is known only while they are observed.
    this.options.windows.cutMovements()
    const observation = this.#observation()
    this.#stopObserving()
    this.#makeRoomForStop(observation)
    const item: QueuedStop = { type: 'stop', reason, observation, lossesRetried: false, bytes: bytesOf(observation), done: Promise.withResolvers() }
    this.#queue.push(...this.#takeGaps(observation), item)
    this.#runNow()
    this.#notify()
    return item.done.promise
  }

  #clear(observation: WindowHistoryObservation | null): Promise<void> {
    if (this.#closed)
      return Promise.reject(this.#refuseClear())
    const item: QueuedClear = { type: 'clear', observation, deleted: false, bytes: observation ? bytesOf(observation) : 0, done: Promise.withResolvers() }
    const last = this.#lastControl()
    const waitingStart = !this.#observing && last?.type === 'start' ? last : null
    const superseded = this.#queue
    this.#queue = waitingStart ? [item, waitingStart] : [item]
    this.#losses = []
    this.#lost = 0
    this.#failure = null
    for (const old of superseded) {
      if (old.type === 'clear')
        old.done.resolve(item.done.promise)
      else if (old !== waitingStart)
        this.#settleUnstored(old)
    }
    this.#runNow()
    this.#notify()
    return item.done.promise
  }

  /** The recorder has ended, and nobody waits to see whether the history still goes. */
  #refuseClear(): WindowHistoryStorageFailure {
    const failure = new WindowHistoryStorageFailure('write-failed')
    this.#failure = { during: 'clear', reason: failure.reason }
    return failure
  }

  #stopObserving(): void {
    this.options.windows.stop()
    this.#observing = false
  }

  /** Removes a start whose turn has not come. */
  #takeBackStart(): void {
    const last = this.#lastControl()
    if (last?.type !== 'start' || this.#observing)
      return
    this.#queue = this.#queue.filter(item => item !== last)
    last.done.resolve()
    this.#notify()
  }

  /** The last entry that changes what the recorder does. A marker while recording is off changes nothing. */
  #lastControl(): QueuedControl | undefined {
    return this.#queue.findLast(item => item.type !== 'record' && item.type !== 'marker')
  }

  /** Resolves when the last control or separate marker is done or has failed. `undefined` when none waits. */
  #lastEnd(): Promise<void> | undefined {
    const last = this.#queue.findLast(item => item.type !== 'record')
    return last && Promise.resolve<unknown>(last.done.promise).then(() => {}, () => {})
  }

  #state(): WindowHistoryStatus['state'] {
    switch (this.#lastControl()?.type) {
      case 'start': return 'starting'
      case 'stop': return 'stopping'
      case 'clear': return 'clearing'
      default: return this.#observing ? 'recording' : 'off'
    }
  }

  #hasRoom(records: number, bytes: number): boolean {
    const removed = this.#inFlight[0] === this.#queue[0] ? [] : this.#inFlight
    return this.#queue.length + removed.length + records <= QUEUE_MAX_RECORDS
      && sumBy(this.#queue, item => item.bytes) + sumBy(removed, item => item.bytes) + bytes <= QUEUE_MAX_BYTES
  }

  /** A stop always gets into the queue. When it is full, the newest records give way and are counted. */
  #makeRoomForStop(observation: WindowHistoryObservation): void {
    const bytes = STOP_MAX_RECORDS * bytesOf(observation)
    while (!this.#hasRoom(STOP_MAX_RECORDS, bytes)) {
      const last = this.#queue.at(-1)
      if (last?.type !== 'record' || this.#inFlight.includes(last))
        return
      this.#queue.pop()
      this.#loseRecord(last, 'queue-full')
    }
  }

  #lose(loss: WindowHistoryLoss): void {
    this.#lost += loss.dropped
    this.#losses = withLoss(this.#losses, loss)
  }

  #loseRecord(item: QueuedRecord, reason: WindowHistoryLoss['reason']): void {
    this.#losses = withLoss(this.#losses, this.#countLost(item, reason))
  }

  /** The `gap` takes the place and the time of the record, so that the records behind it stay in order. */
  #replaceWithGap(index: number, item: QueuedRecord, reason: StorageFailureReason): void {
    this.#queue[index] = queuedRecord({ type: 'gap', ...this.#countLost(item, reason) }, item.observation)
  }

  #countLost(item: QueuedRecord, reason: WindowHistoryLoss['reason']): WindowHistoryLoss {
    const { event, observation: { at, elapsedMs } } = item
    // What a `gap` reports is counted already.
    if (event.type !== 'gap')
      this.#lost += 1
    const loss = event.type === 'gap' ? event : { reason, dropped: 1, from: { at, elapsedMs }, to: { at, elapsedMs } }
    this.#settle(item, false, loss)
    return loss
  }

  /**
   * Gives an entry its one result, when it leaves the queue. `loss` says what is lost. It is missing when nobody counts
   * the entry, as a record after a clear, and always for one that is no record.
   */
  #settle(item: Queued, stored: boolean, loss?: WindowHistoryLoss): void {
    if (item.type === 'record')
      item.settle?.(stored)
    for (const wait of this.#waits) {
      if (!wait.open.has(item))
        continue
      if (loss)
        wait.losses.push(loss)
      // A `gap` is always written alone, so the last number is its own.
      else if (stored && item.type === 'record' && item.event.type === 'gap')
        wait.storedGaps.add(this.#storage.lastSeq)
      if (stored || loss)
        wait.open.delete(item)
      wait.unsettled -= 1
      if (!wait.unsettled)
        wait.ended.resolve()
    }
  }

  /** Ends the wait for an entry that leaves the queue without a result. */
  #settleUnstored(item: Queued): void {
    this.#settle(item, false)
    if (item.type === 'marker')
      item.done.resolve(false)
    else if (item.type !== 'record')
      item.done.resolve()
  }

  /** Turns the losses into records, which the caller has to queue. */
  #takeGaps(observation: WindowHistoryObservation): QueuedRecord[] {
    const losses = this.#losses
    this.#losses = []
    return losses.map(loss => queuedRecord({ type: 'gap', ...loss }, observation))
  }

  #runNow(): void {
    clearTimeout(this.#retryTimer)
    this.#retryTimer = undefined
    this.#run()
  }

  #run(): void {
    if (!this.#running && !this.#retryTimer)
      void this.#writeQueue()
  }

  async #writeQueue(): Promise<void> {
    this.#running = true
    while (true) {
      this.#giveUpOverdue()
      if (!this.#queue.length && this.#observing && this.#losses.length)
        this.#queue.push(...this.#takeGaps(this.#observation()))
      const item = this.#queue[0]
      if (!item)
        break

      this.#inFlight = [item]
      let stored = 1
      let failure: WindowHistoryStorageFailure | null = null
      try {
        stored = await this.#store(item)
      }
      catch (error) {
        failure = asStorageFailure(error)
        stored = failure.stored
      }
      this.#inFlight = []
      // A clear or the end of the shutdown removed it meanwhile, so its result says nothing about what is queued now.
      if (this.#queue[0] !== item)
        continue

      if (item.type === 'marker') {
        // Its result is the only news. The status still says what the last recording or clear left behind.
        this.#queue.shift()
        this.#settle(item, !failure)
        item.done.resolve(!failure)
        continue
      }
      for (const done of this.#queue.splice(0, stored))
        this.#settle(done, true)
      if (failure) {
        // At least one entry of a failed write is not stored, and it is the first one now.
        const failed = this.#queue[0]!
        if (failed.type !== 'marker' && this.#settleFailure(failed, failure))
          continue
        this.#retryTimer = setTimeout(() => this.#runNow(), RETRY_MS)
        break
      }
      const recovered = this.#failure !== null
      this.#failure = null
      if (recovered || item.type !== 'record' || item.event.type === 'gap')
        this.#notify()
      if (item.type !== 'record')
        item.done.resolve()
    }
    this.#running = false
    if (this.#retryTimer)
      this.#notify()
  }

  /** Resolves with how many entries from the head of the queue are done. */
  async #store(item: Queued): Promise<number> {
    switch (item.type) {
      case 'record':
        if (this.#quitting) {
          const run: [QueuedRecord, ...QueuedRecord[]] = [item, ...this.#recordsBehind(item)]
          this.#inFlight = run
          return this.#storage.appendRun(run)
        }
        await this.#storage.append(item.event, item.observation)
        break
      case 'marker':
        await this.#storage.mark(item.source, item.observation)
        break
      case 'start':
        await this.#storage.start(item.reason, item.observation ?? this.#begin(item))
        break
      case 'stop':
        if (this.#losses.length) {
          // With an end, the recording would look complete although nothing in it reports these losses.
          await this.#storage.interrupt()
          throw new WindowHistoryStorageFailure(this.#failure?.reason ?? 'write-failed')
        }
        await this.#storage.stop(item.reason, item.observation)
        break
      case 'clear':
        await this.#storage.clear()
        item.deleted = true
        this.options.onCleared?.()
        // A later clear or the end of the shutdown removed it meanwhile, so nothing may start for it.
        if (item.observation && this.#queue[0] === item)
          await this.#storage.start('history-cleared', item.observation)
    }
    return 1
  }

  /** The records directly behind the first entry that one write can take with it. A `gap` is always written alone. */
  #recordsBehind(first: QueuedRecord): QueuedRecord[] {
    const records: QueuedRecord[] = []
    if (first.event.type === 'gap')
      return records
    for (const item of this.#queue.slice(1, QUIT_RUN_MAX_RECORDS)) {
      if (item.type !== 'record' || item.event.type === 'gap')
        break
      records.push(item)
    }
    return records
  }

  /** The start is at the head of the queue. What an earlier recording could not report follows it directly. */
  #begin(item: QueuedStart): WindowHistoryObservation {
    this.options.windows.start(this.#observe)
    this.#observing = true
    const observation = this.#observation()
    item.observation = observation
    item.bytes = bytesOf(observation)
    this.#queue.splice(1, 0, ...this.#takeGaps(observation))
    return observation
  }

  /** Decides what a failure of the first entry means for the queue. Returns `false` to try the first entry again later. */
  #settleFailure(item: Exclude<Queued, QueuedMarker>, failure: WindowHistoryStorageFailure): boolean {
    const { reason } = failure
    const stop = this.#queue.find(queued => queued.type === 'stop')
    let during: NonNullable<WindowHistoryStatus['failure']>['during'] = item.type === 'record' ? 'write' : item.type
    if (item.type === 'clear' && item.deleted)
      during = 'restart'
    this.#failure = { during, reason }

    const { observation } = item
    if (failure.outdated && observation && (item.type === 'record' || (item.type === 'start' && item.reason === 'app-start'))) {
      const next = this.#queue.find(queued => queued !== item && (queued.type !== 'record' || queued.observation.at > observation.at))
      // A stop from the same time cannot be stored either. It settles below, as it does when the disk is full.
      if (!next || (next.observation && next.observation.at > observation.at))
        return this.#skipOutdated(item, observation, next, reason)
    }

    if (item.type === 'record') {
      if (item.event.type !== 'gap')
        this.#replaceWithGap(0, item, reason)
      if (!stop)
        return false
      // A stop does not wait for the disk to recover. One more try stores the losses, or the next recording does.
      this.#loseUntil(stop, reason)
      if (!stop.lossesRetried) {
        stop.lossesRetried = true
        this.#queue.unshift(...this.#takeGaps(stop.observation))
      }
      this.#notify()
      return true
    }

    if (item.type === 'start' && item.reason === 'app-start' && !stop) {
      item.done.resolve()
      return false
    }

    this.#queue.shift()
    this.#settle(item, false)
    if (item.type !== 'stop') {
      // Nothing records now, so the records behind it have no place to go.
      if (stop) {
        this.#loseUntil(stop, reason)
        this.#queue.shift()
        this.#settle(stop, false)
      }
      else {
        this.#loseUntil(this.#queue.find(queued => queued.type !== 'record'), reason)
        this.#stopObserving()
      }
    }
    this.#notify()
    stop?.done.resolve()
    if (item.type === 'clear' || (item.type === 'start' && !stop))
      item.done.reject(failure)
    else
      item.done.resolve()
    return true
  }

  /**
   * Gives up what waits from before `next`, because no retry can store an observation of that time. The `gap` moves to
   * `next`, or to a new observation without one, and so does a start. Returns `false` to try that later.
   */
  #skipOutdated(item: QueuedRecord | QueuedStart, outdated: WindowHistoryObservation, next: Queued | undefined, reason: StorageFailureReason): boolean {
    const observation = next?.observation ?? this.#observation()
    const end = next ? this.#queue.indexOf(next) : this.#queue.length
    let losses: WindowHistoryLoss[] = []
    for (const lost of this.#queue.splice(0, end)) {
      if (lost.type === 'record')
        losses = withLoss(losses, this.#countLost(lost, reason))
    }
    this.#queue.unshift(...losses.map(loss => queuedRecord({ type: 'gap', ...loss }, observation)))
    if (item.type === 'start') {
      item.observation = observation
      item.bytes = bytesOf(observation)
      item.done.resolve()
      this.#queue.unshift(item)
    }
    this.#notify()
    // A new observation can be refused as well while the clock is behind, so it must not be tried in a tight loop.
    return next !== undefined || observation.elapsedMs - outdated.elapsedMs >= RETRY_MS
  }

  /** Counts the records before `end` as lost, or all of them without one. */
  #loseUntil(end: Queued | undefined, reason: StorageFailureReason): void {
    const count = end ? this.#queue.indexOf(end) : this.#queue.length
    for (const item of this.#queue.splice(0, count)) {
      if (item.type === 'record')
        this.#loseRecord(item, reason)
    }
  }

  #setRetentionFailure(failure: WindowHistoryStorageFailure | null): void {
    if (failure)
      this.#failure ??= { during: 'retention', reason: failure.reason }
    else if (this.#failure?.during === 'retention')
      this.#failure = null
    else
      return
    this.#notify()
  }

  #notify(): void {
    clearTimeout(this.#lossTimer)
    this.#lossTimer = undefined
    if (!this.#closed)
      this.options.onStatus(this.status())
  }
}

/** Any other error is a record outside the format. It is lost as well, and it must not end the recording. */
function asStorageFailure(error: unknown): WindowHistoryStorageFailure {
  return error instanceof WindowHistoryStorageFailure ? error : new WindowHistoryStorageFailure('write-failed')
}

/** Adds `loss` to the entry with its reason. A `gap` has one reason, so losses of two kinds stay apart. */
export function withLoss(losses: WindowHistoryLoss[], { reason, dropped, from, to }: WindowHistoryLoss): WindowHistoryLoss[] {
  const known = losses.find(loss => loss.reason === reason)
  if (!known)
    return [...losses, { reason, dropped, from, to }]
  return losses.map(loss => loss !== known
    ? loss
    : {
        reason,
        dropped: known.dropped + dropped,
        from: from.elapsedMs < known.from.elapsedMs ? from : known.from,
        to: to.elapsedMs > known.to.elapsedMs ? to : known.to,
      })
}

/** The length as JSON, which is about what the values take in memory. All of it is ASCII. */
function bytesOf(value: object): number {
  return JSON.stringify(value).length + RECORD_RESERVE_BYTES
}

function queuedRecord(event: WindowHistoryEvent, observation: WindowHistoryObservation): QueuedRecord {
  return { type: 'record', event, observation, bytes: bytesOf({ event, observation }) }
}
