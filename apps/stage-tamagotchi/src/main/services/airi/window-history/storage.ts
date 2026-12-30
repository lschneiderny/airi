import type { FileHandle } from 'node:fs/promises'

import type { SegmentFile, SegmentState, WindowHistoryBodyRecord, WindowHistoryHeader, WindowHistoryRecord } from '../../../../shared/window-history/recording'
import type { FileIdentity, StoredSegment, WindowHistoryFs } from './directory'

import { Buffer } from 'node:buffer'
import { join } from 'node:path'

import * as nodeFs from 'node:fs/promises'

import { UTCDate } from '@date-fns/utc'
import { Mutex } from 'async-mutex'
import { isSameDay } from 'date-fns'
import { millisecondsInHour } from 'date-fns/constants'
import { isEqual, sortBy, sumBy } from 'es-toolkit'

import { encodeWindowHistoryRecord, isSegmentExpired, segmentExpiryMs, segmentFileName, WINDOW_HISTORY_FORMAT, WINDOW_HISTORY_VERSION } from '../../../../shared/window-history/recording'
import { isSameFile, listStoredSegments, securePrivateDirectory, unlessMissing } from './directory'
import { orFail, WindowHistoryStorageFailure } from './failure'

type Baseline = Extract<WindowHistoryBodyRecord, { type: 'baseline' }>

export type WindowHistorySnapshot = Pick<Baseline, 'windows' | 'displays' | 'externalStage'>

type WithoutEnvelope<R> = R extends unknown ? Omit<R, 'seq' | 'at' | 'elapsedMs'> : never

/** Any record except the ones that open a segment. The storage writes those itself. */
export type WindowHistoryEvent = WithoutEnvelope<Exclude<WindowHistoryBodyRecord, { type: 'baseline' }>>

/**
 * What the producer knew at the moment of an observation. Take all of it then, not when the write starts: the storage
 * never reads a clock for a record.
 */
export interface WindowHistoryObservation {
  /** UTC, as `2026-12-28T09:00:00.000Z`. */
  at: string
  /** Whole milliseconds since the app session started, from a clock that never moves back. */
  elapsedMs: number
  /** The running bundle. A page update can change it within a session. */
  build: WindowHistoryHeader['build']
  /** The windows with this observation applied. It becomes the baseline if the record needs a new segment. */
  snapshot: WindowHistorySnapshot
}

/** Which control asked for a marker. */
export type WindowMarkerSource = Extract<WindowHistoryBodyRecord, { type: 'marker' }>['source']

/** The marker of an observation. Its snapshot is the one of the observation. */
export function markerEvent(source: WindowMarkerSource, { snapshot: { windows, displays, externalStage } }: WindowHistoryObservation): WindowHistoryEvent {
  return { type: 'marker', source, windows, displays, externalStage }
}

/** One record to append, as it was observed. */
export interface WindowHistoryEntry {
  event: WindowHistoryEvent
  observation: WindowHistoryObservation
}

export interface WindowHistoryStorageOptions {
  /** The `window-history` folder of the profile. It is created with the first segment. */
  directory: string
  /** Facts that hold for the app session. `id` must be new for every session. */
  session: { id: string } & Pick<WindowHistoryHeader, 'os' | 'displayBackend' | 'stageMode'>
  /**
   * Gives the baseline of a segment that no write asked for, because the timer had to end the open one. Return the oldest
   * observation that still waits for its write, or the windows of now without one. Later writes must not be older.
   */
  observe: () => WindowHistoryObservation
  /**
   * Retention also runs on a timer, where no call can reject. A failure is tried again within the hour, and `null`
   * says that a run succeeded.
   */
  onRetention: (failure: WindowHistoryStorageFailure | null) => void
  /** Hears of each segment that is gone, for whatever reason. It runs between file operations, so it must not throw. */
  onRemoved?: (segment: SegmentFile) => void
  fs?: WindowHistoryFs
  /** The wall clock in epoch milliseconds. Only the age limit uses it. */
  now?: () => number
  /** Schedules a callback and returns the function that cancels it. */
  setTimer?: (callback: () => void, ms: number) => () => void
}

type StartReason = WindowHistoryHeader['startedBy']

/** Why the producer starts a segment. The storage finds the other reasons itself. */
export type ProducerStartReason = Extract<StartReason, 'app-start' | 'recording-enabled' | 'storage-recovered' | 'history-cleared'>

interface ActiveSegment extends StoredSegment {
  handle: FileHandle
  build: WindowHistoryHeader['build']
}

/** Encoded records, with the number of the last one. */
interface EncodedLines {
  text: string
  bytes: number
  seq: number
}

/** Only the storage writes these. The reader takes them for the start of a segment. */
const OPENING_TYPES: ReadonlySet<string> = new Set(['header', 'baseline'])

/** A segment that an append would take past this size ends first. */
const SEGMENT_MAX_BYTES = 4 * 1024 * 1024

/** All segments together, with the open one. */
const HISTORY_MAX_BYTES = 256 * 1024 * 1024

/** A longer wait would miss a clock that was set forward or a computer that slept. */
const RETENTION_CHECK_MS = millisecondsInHour

function setBackgroundTimer(callback: () => void, ms: number): () => void {
  const timer = setTimeout(callback, ms)
  timer.unref()
  return () => clearTimeout(timer)
}

/**
 * Writes the window history of one app session as segments of recording format 1.
 *
 * Segments go as a whole, when their oldest record is 14 days old or when a write would take the folder past 256 MiB.
 * Nothing is written while either limit cannot be enforced.
 *
 * Operations run one at a time, in the order of the calls. The caller bounds how many it leaves waiting.
 *
 * A rejection with a {@link WindowHistoryStorageFailure} means that the observation is not in the history. Count it and
 * report it with a `gap` event later. Any other error is a mistake of the caller, and nothing was written.
 */
export class WindowHistoryStorage {
  readonly #mutex = new Mutex()
  readonly #fs: WindowHistoryFs
  readonly #now: () => number
  readonly #setTimer: (callback: () => void, ms: number) => () => void
  /** Stays on after a failed append, so that the next one can recover. */
  #recording = false
  #active: ActiveSegment | null = null
  /** The folder that holds the segments, or `null` before it exists. */
  #folder: FileIdentity | null = null
  /** The segments in the folder without the open one. */
  #stored: StoredSegment[] = []
  #cancelTimer: (() => void) | null = null
  /** The last numbers that a file holds. They never go back, also not after the files are gone. */
  #segment = 0
  #seq = 0

  constructor(private readonly options: WindowHistoryStorageOptions) {
    this.#fs = options.fs ?? nodeFs
    this.#now = options.now ?? Date.now
    this.#setTimer = options.setTimer ?? setBackgroundTimer
  }

  /** The last number that a record of this session has or can have in a file. The next one gets a greater number. */
  get lastSeq(): number {
    return this.#seq
  }

  /**
   * Recovers what an earlier session left open, applies the limits and keeps applying the age limit until
   * {@link dispose}. Call it once at app start, also while recording is off, and only when this process owns the profile.
   */
  open(): Promise<void> {
    return this.#mutex.runExclusive(async () => {
      await this.#retain()
      if (this.#stored.some(({ file }) => file.session === this.options.session.id))
        throw new Error('This session already has a window history.')
    })
  }

  /** Starts recording with a header and a baseline. While recording, it does the same in a new segment. */
  start(startedBy: ProducerStartReason, observation: WindowHistoryObservation): Promise<void> {
    return this.#mutex.runExclusive(async () => {
      try {
        await this.#begin(startedBy, observation, [])
      }
      finally {
        this.#recording = this.#active !== null
      }
    })
  }

  /**
   * Stores one marker while recording is off, in a segment of its own that is complete afterwards. Recording stays off.
   * When it rejects, the marker is not in the history, unless its file could be neither completed nor deleted.
   */
  mark(source: WindowMarkerSource, observation: WindowHistoryObservation): Promise<void> {
    return this.#mutex.runExclusive(async () => {
      if (this.#recording)
        throw new Error('While recording, a marker is a record like any other.')
      await this.#begin('marker', observation, [markerEvent(source, observation)])
      try {
        await this.#complete()
      }
      catch (error) {
        // The caller reports a failure, so the marker must not turn up later.
        await this.#delete(this.#stored.at(-1)!).catch(() => {})
        throw error
      }
    })
  }

  /** Appends one record. It opens a new segment first when the current one is full, damaged or from another day or build. */
  append(event: WindowHistoryEvent, observation: WindowHistoryObservation): Promise<void> {
    return this.#mutex.runExclusive(async () => {
      await this.#write(event, observation)
    })
  }

  /**
   * Appends the first record as {@link append} does. The same write takes the next ones up to one that needs a new
   * segment or more room. Resolves with how many it stored, which is at least one.
   *
   * When a write fails halfway, `stored` of the failure counts the first records that are in the history all the same. It
   * is 0 when the file cannot tell, although some of them can be there.
   */
  appendRun([first, ...following]: readonly [WindowHistoryEntry, ...WindowHistoryEntry[]]): Promise<number> {
    return this.#mutex.runExclusive(() => this.#write(first.event, first.observation, following))
  }

  /** Writes the end of the recording and completes the segment. Recording is off afterwards, also when this rejects. */
  stop(reason: 'disabled' | 'app-quit', observation: WindowHistoryObservation): Promise<void> {
    return this.#mutex.runExclusive(async () => {
      try {
        await this.#write({ type: 'recording-stopped', reason }, observation)
      }
      finally {
        this.#recording = false
        await this.#complete()
      }
    })
  }

  /** Ends the recording without a record of its end, because evidence from before it is missing. Never rejects. */
  interrupt(): Promise<void> {
    return this.#mutex.runExclusive(async () => {
      this.#recording = false
      await this.#interrupt()
    })
  }

  /**
   * Deletes every segment, also those of other sessions and formats. Recording is off afterwards. When it rejects, a
   * segment could not be deleted, and the others are gone.
   */
  clear(): Promise<void> {
    return this.#mutex.runExclusive(async () => {
      this.#recording = false
      await this.#prepare()
      await this.#interrupt()
      for (const segment of this.#stored)
        await this.#delete(segment).catch(() => {})
      if (this.#stored.length)
        throw new WindowHistoryStorageFailure('write-failed')
    })
  }

  /** Lets go of the files after the operations that are already waiting. A segment that is still open counts as interrupted. */
  dispose(): Promise<void> {
    return this.#mutex.runExclusive(async () => {
      this.#recording = false
      this.#cancelTimer?.()
      this.#cancelTimer = null
      await this.#interrupt()
    })
  }

  async #write(event: WindowHistoryEvent, observation: WindowHistoryObservation, following: readonly WindowHistoryEntry[] = []): Promise<number> {
    if (!this.#recording)
      throw new Error('Window history is not recording.')
    if (OPENING_TYPES.has(event.type))
      throw new Error('Only the storage writes the records that open a segment.')
    const first = encode([event], observation, this.#seq)
    this.#refuseExpired(observation)
    await this.#prepare()
    const active = this.#active
    if (!active) {
      await this.#begin('storage-recovered', observation, [event])
      return 1
    }

    const lines = [first, ...this.#linesBehind(first, active, following)]
    const bytes = sumBy(lines, line => line.bytes)
    const reason = rotationReason(active, observation, bytes, this.#now())
      // After the clock moved back, the open segment can be the oldest one. Then it has to go before the others.
      ?? (await this.#makeRoom(bytes, segment => isOlder(segment, active)) ? null : 'size-limit')
      // The folder or the file can change while room is made. The new segment then starts by looking at them again, which
      // recovers this one or refuses the record.
      ?? (await this.#isIntact(active) ? null : 'storage-recovered')
      // The clock can jump during all of the above. Nothing may wait between this check and the write.
      ?? rotationReason(active, observation, bytes, this.#now())
    if (reason) {
      await this.#begin(reason, observation, [event])
      return 1
    }

    try {
      await active.handle.appendFile(lines.map(({ text }) => text).join(''))
    }
    catch {
      const stored = await this.#countStored(active, lines)
      // Part of a line can be in the file, so nothing may follow it there.
      await this.#interrupt()
      throw new WindowHistoryStorageFailure('write-failed', false, stored)
    }
    active.bytes += bytes
    this.#seq = lines.at(-1)!.seq
    return lines.length
  }

  /**
   * The lines of the records that can share a write with `first`. They end before a record that needs a new segment, that
   * an older segment has to go for, or that is outside the format. A later write starts with that one and decides about
   * it alone.
   */
  #linesBehind(first: EncodedLines, active: ActiveSegment, following: readonly WindowHistoryEntry[]): EncodedLines[] {
    const nowMs = this.#now()
    const lines: EncodedLines[] = []
    let { bytes, seq } = first
    let freeBytes = HISTORY_MAX_BYTES - this.#totalBytes() - bytes
    for (const { event, observation } of following) {
      let line: EncodedLines
      try {
        line = encode([event], observation, seq)
      }
      catch {
        break
      }
      bytes += line.bytes
      freeBytes -= line.bytes
      if (OPENING_TYPES.has(event.type) || freeBytes < 0 || rotationReason(active, observation, bytes, nowMs))
        break
      lines.push(line)
      seq = line.seq
    }
    return lines
  }

  /**
   * Finds out how many records of a failed write are whole in the file, and keeps their numbers used. The last record
   * never counts, because the error is about that one at least.
   */
  async #countStored({ handle, bytes }: ActiveSegment, lines: readonly EncodedLines[]): Promise<number> {
    if (lines.length === 1)
      return 0
    let size: number
    try {
      size = Number((await handle.stat({ bigint: true })).size)
    }
    catch {
      // Records that may be there are better reported as lost than not at all. No other record may get their numbers.
      this.#seq = lines.at(-1)!.seq
      return 0
    }
    let stored = 0
    let end = bytes
    for (const line of lines.slice(0, -1)) {
      end += line.bytes
      if (end > size)
        break
      stored += 1
      this.#seq = line.seq
    }
    return stored
  }

  /** Completes the current segment and writes a new one that starts with `events`. For `marker`, they are the baseline. */
  async #begin(startedBy: StartReason, observation: WindowHistoryObservation, events: WindowHistoryEvent[]): Promise<void> {
    const { directory, session: { id, os, displayBackend, stageMode } } = this.options
    // Named one by one, because another field, such as a type, would change what the record is.
    const { windows, displays, externalStage } = observation.snapshot
    const file: SegmentFile = { session: id, segment: this.#segment + 1, state: 'active' }
    const { text, bytes, seq } = encode([
      { format: WINDOW_HISTORY_FORMAT, version: WINDOW_HISTORY_VERSION, type: 'header', session: id, segment: file.segment, startedBy, build: observation.build, os, displayBackend, stageMode },
      ...startedBy === 'marker' ? [] : [{ type: 'baseline', windows, displays, externalStage } as const],
      ...events,
    ], observation, this.#seq)

    this.#refuseExpired(observation)
    await this.#prepare(true)
    await this.#complete()
    if (!await this.#makeRoom(bytes, ({ startedAt }) => startedAt <= observation.at)) {
      // Only newer evidence is left. The limit has to hold for that too.
      await this.#makeRoom(0)
      throw new WindowHistoryStorageFailure('storage-limit', true)
    }

    const handle = await orFail('write-failed', async () => {
      await this.#checkFolder()
      return this.#fs.open(join(directory, segmentFileName(file)), 'ax', 0o600)
    })
    let segment: StoredSegment | null = null
    try {
      const { dev, ino } = await orFail('write-failed', () => handle.stat({ bigint: true }))
      segment = { file, startedAt: observation.at, bytes, changedNs: null, dev, ino }
      // The clock can jump during all of the above. Nothing may wait between this check and the write.
      this.#refuseExpired(observation)
      await orFail('write-failed', () => handle.appendFile(text))
    }
    catch (error) {
      await handle.close().catch(() => {})
      // It explains nothing, and a full disk would add one for every attempt. A file that stays keeps its number.
      if (!segment || !await this.#delete(segment).then(() => true, () => false)) {
        this.#segment = file.segment
        this.#seq = seq
      }
      throw error
    }
    this.#active = { ...segment, handle, build: observation.build }
    this.#segment = file.segment
    this.#seq = seq
    this.#scheduleRetention()
  }

  /** A segment never holds a record that is older than its header, so an expired one would expire with its segment at once. */
  #refuseExpired({ at }: WindowHistoryObservation): void {
    if (isSegmentExpired(at, this.#now()))
      throw new WindowHistoryStorageFailure('storage-limit', true)
  }

  async #complete(): Promise<void> {
    const active = this.#active
    if (!active)
      return
    const stored = storedSegmentOf(active)
    this.#active = null
    this.#stored.push(stored)
    await orFail('write-failed', async () => {
      try {
        await active.handle.sync()
      }
      finally {
        await active.handle.close()
      }
      await this.#rename(stored, 'completed')
    })
  }

  /** Ends the current segment without a word about its last line. */
  async #interrupt(): Promise<void> {
    const active = this.#active
    if (!active)
      return
    await this.#release()
    this.#stored.push(storedSegmentOf(active))
    await this.#recover()
  }

  /** Lets go of the open file and leaves its name alone. */
  async #release(): Promise<void> {
    const active = this.#active
    this.#active = null
    await active?.handle.close().catch(() => {})
  }

  /**
   * Makes the folder safe to use, looks at what it holds and recovers open segments that nothing writes to. Each
   * operation starts with it, because someone can move, replace or add files while AIRI runs.
   *
   * A folder or an open segment that something else replaced can lead to a copy that is not the recorder's to change. This
   * operation is refused then, and the next one takes the folder as it finds it. If the open segment is only gone, or its
   * length changed in place, there is no current segment afterwards. A changed one counts as interrupted.
   */
  async #prepare(create = false): Promise<void> {
    try {
      await orFail('write-failed', async () => {
        const { directory } = this.options
        const active = this.#active
        this.#folder = await securePrivateDirectory(this.#fs, directory, active && this.#folder)
        const known = active ? [...this.#stored, active] : this.#stored
        const listed = this.#folder ? await listStoredSegments(this.#fs, directory, known) : []
        const own = active && listed.find(({ file }) => isEqual(file, active.file))
        if (own && !isSameFile(own, active))
          throw new WindowHistoryStorageFailure('write-failed')
        // Only the recorder makes the open file longer. After any other change of its length, the last line can be torn.
        const intact = own?.bytes === active?.bytes
        if (!own || !intact)
          await this.#release()
        this.#stored = listed.filter(segment => segment !== own || !intact)

        if (!this.#folder && create) {
          await this.#fs.mkdir(directory, { recursive: true, mode: 0o700 })
          this.#folder = await securePrivateDirectory(this.#fs, directory, null)
        }
      })
    }
    catch (error) {
      await this.#release()
      this.#stored = []
      throw error
    }
    await this.#recover()
  }

  async #recover(): Promise<void> {
    for (const segment of this.#stored) {
      // An open name only makes the evidence look unfinished, and the next segment tries again.
      if (segment.file.state === 'active')
        await this.#rename(segment, 'interrupted').catch(() => {})
    }
  }

  /**
   * Deletes expired segments, then the oldest ones until `bytes` more fit. Returns `false`, and deletes only the expired
   * ones, when that takes more than the segments that `mayGo` allows.
   */
  #makeRoom(bytes: number, mayGo: (segment: StoredSegment) => boolean = () => true): Promise<boolean> {
    return orFail('storage-limit', async () => {
      const nowMs = this.#now()
      for (const segment of this.#stored.filter(({ startedAt }) => isSegmentExpired(startedAt, nowMs)))
        await this.#delete(segment)

      let excessBytes = this.#totalBytes() + bytes - HISTORY_MAX_BYTES
      const oldest: StoredSegment[] = []
      for (const segment of sortBy(this.#stored.filter(mayGo), ['startedAt', ({ file }) => file.segment])) {
        if (excessBytes <= 0)
          break
        oldest.push(segment)
        excessBytes -= segment.bytes
      }
      if (excessBytes > 0)
        return false
      for (const segment of oldest)
        await this.#delete(segment)
      return true
    })
  }

  /** What the folder holds, with the open segment. */
  #totalBytes(): number {
    return sumBy(this.#stored, segment => segment.bytes) + (this.#active?.bytes ?? 0)
  }

  async #retain(): Promise<void> {
    let retained = false
    try {
      await this.#prepare()
      const active = this.#active
      // The new segment completes the open one, which then goes with the others that are expired or too much.
      if (active && isSegmentExpired(active.startedAt, this.#now()))
        await this.#begin('new-day', this.options.observe(), [])
      else if (!await this.#makeRoom(0, segment => !active || isOlder(segment, active)))
        await this.#begin('size-limit', this.options.observe(), [])
      retained = true
    }
    finally {
      this.#scheduleRetention(!retained)
    }
  }

  /** Waits for the next segment to expire. Without a segment there is nothing to wait for, unless the last try failed. */
  #scheduleRetention(retry = false): void {
    this.#cancelTimer?.()
    this.#cancelTimer = null
    const segments = this.#active ? [this.#active, ...this.#stored] : this.#stored
    if (!segments.length && !retry)
      return
    const expiresInMs = Math.min(...segments.map(({ startedAt }) => segmentExpiryMs(startedAt))) - this.#now()
    this.#cancelTimer = this.#setTimer(() => {
      void this.#mutex.runExclusive(() => orFail('write-failed', () => this.#retain())).then(() => this.options.onRetention(null), this.options.onRetention)
    }, retry ? RETENTION_CHECK_MS : Math.min(Math.max(expiresInMs, 0), RETENTION_CHECK_MS))
  }

  async #delete(segment: StoredSegment): Promise<void> {
    const found = await unlessMissing(this.#locate(segment))
    if (found)
      await this.#fs.rm(found.path, { force: true })
    this.#stored = this.#stored.filter(stored => stored !== segment)
    this.options.onRemoved?.(segment.file)
  }

  async #rename(segment: StoredSegment, state: SegmentState): Promise<void> {
    const file = { ...segment.file, state }
    // A copy that was put back can have both names. Renaming would replace one of them.
    if (this.#stored.some(stored => isEqual(stored.file, file)))
      throw new WindowHistoryStorageFailure('write-failed')
    await this.#fs.rename((await this.#locate(segment)).path, join(this.options.directory, segmentFileName(file)))
    segment.file = file
  }

  /** Rejects when the folder is no longer the one that was listed. Node has no way to tie a file operation to a folder. */
  async #checkFolder(): Promise<void> {
    const found = await this.#fs.lstat(this.options.directory, { bigint: true })
    if (!this.#folder || !isSameFile(found, this.#folder))
      throw new WindowHistoryStorageFailure('write-failed')
  }

  /**
   * The path of a segment and its length there, for the operation that follows at once. Rejects when the path leads to
   * another file by now.
   */
  async #locate(segment: StoredSegment): Promise<{ path: string, bytes: number }> {
    await this.#checkFolder()
    const path = join(this.options.directory, segmentFileName(segment.file))
    const found = await this.#fs.lstat(path, { bigint: true })
    if (!isSameFile(found, segment))
      throw new WindowHistoryStorageFailure('write-failed')
    return { path, bytes: Number(found.size) }
  }

  /**
   * Whether the path of the open segment still leads to its file, with the length that the recorder gave it. The open
   * handle cannot tell, because it follows a file that was moved or deleted.
   */
  #isIntact(active: ActiveSegment): Promise<boolean> {
    return this.#locate(active).then(({ bytes }) => bytes === active.bytes, () => false)
  }
}

function storedSegmentOf({ file, startedAt, bytes, changedNs, dev, ino }: ActiveSegment): StoredSegment {
  return { file, startedAt, bytes, changedNs, dev, ino }
}

/** The order in which segments go. The numbers decide between segments of one session that start together. */
function isOlder(a: StoredSegment, b: StoredSegment): boolean {
  return a.startedAt < b.startedAt || (a.startedAt === b.startedAt && a.file.segment <= b.file.segment)
}

/** Why the record cannot go into the current segment, or `null` when it can. */
function rotationReason({ startedAt, build, bytes }: ActiveSegment, observation: WindowHistoryObservation, addedBytes: number, nowMs: number): StartReason | null {
  // Retention goes by the header, so no record may be older. The format makes both times comparable as text.
  if (observation.at < startedAt)
    return 'clock-changed'
  // An open segment that is due goes as a whole, and a record that is not due must not go with it.
  if (!isSameDay(new UTCDate(observation.at), new UTCDate(startedAt)) || isSegmentExpired(startedAt, nowMs))
    return 'new-day'
  if (!isEqual(observation.build, build))
    return 'build-changed'
  return bytes + addedBytes > SEGMENT_MAX_BYTES ? 'size-limit' : null
}

/** Numbers the records from `lastSeq` and returns their lines. Throws before anything is written if one is invalid. */
function encode(contents: WithoutEnvelope<WindowHistoryRecord>[], { at, elapsedMs }: WindowHistoryObservation, lastSeq: number): EncodedLines {
  let seq = lastSeq
  let text = ''
  for (const content of contents) {
    // The numbers of lost records stay unused, so they show where evidence is missing.
    seq += content.type === 'gap' ? content.dropped + 1 : 1
    text += encodeWindowHistoryRecord({ ...content, seq, at, elapsedMs })
  }
  return { text, bytes: Buffer.byteLength(text), seq }
}
