import type { FileHandle } from 'node:fs/promises'

import type { SegmentFile, SegmentState, WindowHistoryBodyRecord, WindowHistoryHeader, WindowHistoryRecord } from '../../../../shared/window-history/recording'
import type { WindowHistoryFs } from './directory'

import { Buffer } from 'node:buffer'
import { join } from 'node:path'

import * as nodeFs from 'node:fs/promises'

import { UTCDate } from '@date-fns/utc'
import { Mutex } from 'async-mutex'
import { isSameDay } from 'date-fns'
import { isEqual } from 'es-toolkit'

import { encodeWindowHistoryRecord, parseSegmentFileName, segmentFileName, WINDOW_HISTORY_FORMAT, WINDOW_HISTORY_VERSION } from '../../../../shared/window-history/recording'
import { securePrivateDirectory } from './directory'
import { orFail } from './failure'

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

export interface WindowHistoryStorageOptions {
  /** The `window-history` folder of the profile. It is created with the first segment. */
  directory: string
  /** Facts that hold for the app session. `id` must be new for every session. */
  session: { id: string } & Pick<WindowHistoryHeader, 'os' | 'displayBackend' | 'stageMode'>
  fs?: WindowHistoryFs
}

type StartReason = WindowHistoryHeader['startedBy']

/** Why the producer starts a segment. The storage finds the other reasons itself. */
export type ProducerStartReason = Extract<StartReason, 'app-start' | 'recording-enabled' | 'storage-recovered'>

interface ActiveSegment {
  file: SegmentFile
  handle: FileHandle
  startedAt: string
  build: WindowHistoryHeader['build']
  bytes: number
}

/** A segment that an append would take past this size ends first. */
const SEGMENT_MAX_BYTES = 4 * 1024 * 1024

/**
 * Writes the window history of one app session as segments of recording format 1.
 *
 * Operations run one at a time, in the order of the calls. The caller bounds how many it leaves waiting.
 *
 * A rejection with a {@link WindowHistoryStorageFailure} means that the observation is not in the history. Count it and
 * report it with a `gap` event later. Any other error is a mistake of the caller, and nothing was written.
 */
export class WindowHistoryStorage {
  readonly #mutex = new Mutex()
  readonly #fs: WindowHistoryFs
  /** Stays on after a failed append, so that the next one can recover. */
  #recording = false
  #active: ActiveSegment | null = null
  /** The last numbers that a file holds. They never go back, also not after the files are gone. */
  #segment = 0
  #seq = 0

  constructor(private readonly options: WindowHistoryStorageOptions) {
    this.#fs = options.fs ?? nodeFs
  }

  /**
   * Recovers what an earlier session left open. Call it once at app start, also while recording is off, and only when
   * this process owns the profile.
   */
  open(): Promise<void> {
    return this.#mutex.runExclusive(async () => {
      await this.#prepare()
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

  /** Appends one record. It opens a new segment first when the current one is full, damaged or from another day or build. */
  append(event: WindowHistoryEvent, observation: WindowHistoryObservation): Promise<void> {
    return this.#mutex.runExclusive(() => this.#write(event, observation))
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

  /** Lets go of the files after the operations that are already waiting. A segment that is still open counts as interrupted. */
  dispose(): Promise<void> {
    return this.#mutex.runExclusive(async () => {
      this.#recording = false
      await this.#interrupt()
    })
  }

  async #write(event: WindowHistoryEvent, observation: WindowHistoryObservation): Promise<void> {
    if (!this.#recording)
      throw new Error('Window history is not recording.')
    const active = this.#active
    if (!active)
      return this.#begin('storage-recovered', observation, [event])

    const { text, seq } = encode([event], observation, this.#seq)
    const bytes = Buffer.byteLength(text)
    const reason = rotationReason(active, observation, bytes)
    if (reason)
      return this.#begin(reason, observation, [event])

    try {
      await orFail('write-failed', () => active.handle.appendFile(text))
    }
    catch (error) {
      // Part of the line can be in the file, so nothing may follow it there.
      await this.#interrupt()
      throw error
    }
    active.bytes += bytes
    this.#seq = seq
  }

  /** Completes the current segment and writes a new one that starts with `events`. */
  async #begin(startedBy: StartReason, observation: WindowHistoryObservation, events: WindowHistoryEvent[]): Promise<void> {
    const { directory, session: { id, ...host } } = this.options
    const file: SegmentFile = { session: id, segment: this.#segment + 1, state: 'active' }
    const { text, seq } = encode([
      { format: WINDOW_HISTORY_FORMAT, version: WINDOW_HISTORY_VERSION, type: 'header', session: id, segment: file.segment, startedBy, build: observation.build, ...host },
      { type: 'baseline', ...observation.snapshot },
      ...events,
    ], observation, this.#seq)

    await this.#complete()
    await orFail('write-failed', () => this.#fs.mkdir(directory, { recursive: true, mode: 0o700 }))
    await this.#prepare()

    const path = join(directory, segmentFileName(file))
    const handle = await orFail('write-failed', () => this.#fs.open(path, 'ax', 0o600))
    try {
      await orFail('write-failed', () => handle.appendFile(text))
    }
    catch (error) {
      await handle.close().catch(() => {})
      // It explains nothing, and a full disk would add one for every attempt. A file that stays keeps its number.
      await this.#fs.rm(path).catch(() => {
        this.#segment = file.segment
        this.#seq = seq
      })
      throw error
    }
    this.#active = { file, handle, startedAt: observation.at, build: observation.build, bytes: Buffer.byteLength(text) }
    this.#segment = file.segment
    this.#seq = seq
  }

  async #complete(): Promise<void> {
    const active = this.#active
    if (!active)
      return
    this.#active = null
    await orFail('write-failed', async () => {
      try {
        await active.handle.sync()
      }
      finally {
        await active.handle.close()
      }
      await this.#rename(active.file, 'completed')
    })
  }

  /** Ends the current segment without a word about its last line. */
  async #interrupt(): Promise<void> {
    const active = this.#active
    if (!active)
      return
    this.#active = null
    await active.handle.close().catch(() => {})
    await this.#recover([active.file])
  }

  /** Makes the folder safe to use and recovers open segments that nothing writes to. */
  async #prepare(): Promise<void> {
    await orFail('write-failed', async () => {
      if (!await securePrivateDirectory(this.#fs, this.options.directory))
        return
      const entries = await this.#fs.readdir(this.options.directory, { withFileTypes: true })
      await this.#recover(entries.filter(entry => entry.isFile()).map(entry => parseSegmentFileName(entry.name)).filter(file => file !== null))
    })
  }

  async #recover(files: SegmentFile[]): Promise<void> {
    const names = new Set(files.map(segmentFileName))
    for (const file of files) {
      // A copy that was put back can have both names. Renaming would replace one of them.
      if (file.state !== 'active' || names.has(segmentFileName({ ...file, state: 'interrupted' })))
        continue
      // An open name only makes the evidence look unfinished, and the next segment tries again.
      await this.#rename(file, 'interrupted').catch(() => {})
    }
  }

  #rename(file: SegmentFile, state: SegmentState): Promise<void> {
    const { directory } = this.options
    return this.#fs.rename(join(directory, segmentFileName(file)), join(directory, segmentFileName({ ...file, state })))
  }
}

/** Why the record cannot go into the current segment, or `null` when it can. */
function rotationReason({ startedAt, build, bytes }: ActiveSegment, observation: WindowHistoryObservation, addedBytes: number): StartReason | null {
  // Retention goes by the header, so no record may be older. The format makes both times comparable as text.
  if (observation.at < startedAt)
    return 'clock-changed'
  if (!isSameDay(new UTCDate(observation.at), new UTCDate(startedAt)))
    return 'new-day'
  if (!isEqual(observation.build, build))
    return 'build-changed'
  return bytes + addedBytes > SEGMENT_MAX_BYTES ? 'size-limit' : null
}

/** Numbers the records from `lastSeq` and returns their lines. Throws before anything is written if one is invalid. */
function encode(contents: WithoutEnvelope<WindowHistoryRecord>[], { at, elapsedMs }: WindowHistoryObservation, lastSeq: number): { text: string, seq: number } {
  let seq = lastSeq
  let text = ''
  for (const content of contents) {
    // The numbers of lost records stay unused, so they show where evidence is missing.
    seq += content.type === 'gap' ? content.dropped + 1 : 1
    text += encodeWindowHistoryRecord({ ...content, seq, at, elapsedMs })
  }
  return { text, seq }
}
