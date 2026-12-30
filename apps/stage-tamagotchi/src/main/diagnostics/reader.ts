import type { FileHandle } from 'node:fs/promises'

import type { SegmentFile, SegmentState, WindowHistoryHeader, WindowHistoryRecord } from '../../shared/window-history/recording'
import type { FileLine } from './lines'

import { constants } from 'node:fs'
import { open, readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'

import { BODY_RECORD_TYPES, isSegmentExpired, MAX_RECORD_BYTES, parseSegmentFileName, parseWindowHistoryRecord, segmentFileName, WINDOW_HISTORY_VERSION, windowHistoryVersionOf } from '../../shared/window-history/recording'
import { DiagnosticsFailure } from './failure'
import { readLines } from './lines'

export interface HistoryEntry {
  session: string
  segment: number
  record: WindowHistoryRecord
}

/** Something that limits the evidence although every file is sound. */
export type HistoryNotice
  = | { code: 'missing-segments', session: string, first: number, last: number }
    | { code: 'incomplete-tail', session: string, segment: number }
  /** The recorder could not finish it. What it lost then can be recorded nowhere, also when every line is sound. */
    | { code: 'interrupted-segment', session: string, segment: number }
  /** It is open or was interrupted, and its baseline or marker is not there. */
    | { code: 'incomplete-segment', session: string, segment: number }
  /** Local segments that reached their age limit while no recorder ran to delete them. */
    | { code: 'expired-segments', session: string, count: number }
  /** Retention or a clear removed it after this command listed it. */
    | { code: 'removed-segment', session: string, segment: number }

export type MalformedReason
  /** The first line is no header, so nothing says how to read the segment. */
  = | 'invalid-header'
  /** The header names another session or segment than the file. */
    | 'identity-mismatch'
    | 'missing-baseline'
    | 'invalid-record'
    | 'oversized-line'
    | 'out-of-order'
  /** A valid record in a place where the format has none. */
    | 'unexpected-record'
    | 'unterminated-line'

/** Evidence that this command cannot read. No field holds content of the file. */
export type HistoryError
  = | { code: 'malformed-record', session: string, segment: number, reason: MalformedReason, count: number, firstLine: number }
    | { code: 'unsupported-recording-version', session: string, segment: number, encountered: number, supported: number[] }
    | { code: 'segment-unreadable', session: string, segment: number }

export type HistoryEvent
  = | { kind: 'entry', entry: HistoryEntry }
    | { kind: 'notice', notice: HistoryNotice }
    | { kind: 'error', error: HistoryError }

export interface ReadOptions {
  /** Reads only this session. Faults in others are not looked at. */
  session?: string
  /** Applies local retention at this time. `null` reads segments of any age, as in a copy. */
  retentionAtMs: number | null
  /**
   * Passes over the records behind the baseline that are no markers without parsing them, so that a long history costs
   * the caller little time. An error then means that a marker can be missing. Faults in what was passed over are not
   * reported.
   */
  markersOnly?: boolean
  /**
   * Passes over the records behind the baseline that lie outside this time without parsing them, for the same reason.
   * Some records outside it still come, so the caller still has to filter. Faults in what was passed over are not
   * reported.
   */
  range?: { sinceMs: number, untilMs: number }
  /** Ends the read with the reason of the signal, also while records are passed over. */
  signal?: AbortSignal
}

/** No value of the format can hold this text. */
const MARKER_TYPE = '"type":"marker"'

/** The recorder writes the type first and no spaces. */
const LEADING_TYPE = /^\{"type":"([a-z-]+)"/
/** Longer than the start of any record up to the end of its type. */
const LEADING_TYPE_BYTES = 64

/** Whether the line can be told apart from a marker without parsing it. A damaged line cannot. */
function isOtherRecord({ bytes }: FileLine): boolean {
  const type = bytes && LEADING_TYPE.exec(bytes.toString('latin1', 0, LEADING_TYPE_BYTES))?.[1]
  // Two lines that a failed write joined can start with one type and hold another.
  return !!type && BODY_RECORD_TYPES.has(type) && !bytes.includes(MARKER_TYPE)
}

/** The recorder writes the time third. */
const LEADING_TIME = /^\{"type":"([a-z-]+)","seq":\d{1,16},"at":"(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z)"/
/** Longer than the start of any record up to the end of its time. */
const LEADING_TIME_BYTES = 128

/** Behind the type of the record itself. */
const LEADING_TYPE_START = '{"type":'.length

/** Builds the check that tells without parsing whether a line lies outside `range`. It never says so of a damaged line. */
function outsideRange({ sinceMs, untilMs }: NonNullable<ReadOptions['range']>): (line: FileLine) => boolean {
  // Times of this form sort as text.
  const since = new Date(sinceMs).toISOString()
  const until = new Date(untilMs).toISOString()
  return ({ bytes }) => {
    const [, type, at] = (bytes && LEADING_TIME.exec(bytes.toString('latin1', 0, LEADING_TIME_BYTES))) ?? []
    // Two lines that a failed write joined can hold a record of another time.
    if (!bytes || !type || !at || !BODY_RECORD_TYPES.has(type) || bytes.includes('"type":', LEADING_TYPE_START))
      return false
    // Losses have their own times. After the clock was set back, they can be later than the `gap` that reports them.
    if (type === 'gap')
      return false
    // `at` is the end of a record. One that lasts can have begun in the range.
    return at < since || (at >= until && !bytes.includes('"durationMs":'))
  }
}

function codeOf(error: unknown): string | undefined {
  return error instanceof Error && 'code' in error && typeof error.code === 'string' ? error.code : undefined
}

/** Whether nothing readable has this name. A link counts as nothing, see {@link openSegment}. */
function isMissing(error: unknown): boolean {
  return ['ENOENT', 'ENOTDIR', 'ELOOP'].includes(codeOf(error) ?? '')
}

/**
 * The segments in the folder by session. A number stays listed after its file is gone, so that a removed segment is
 * told apart from one that was never here.
 */
class SegmentListing {
  readonly #sessions = new Map<string, Set<number>>()
  #changedNs: bigint | undefined

  constructor(private readonly directory: string) {}

  get sessions(): string[] {
    return [...this.#sessions.keys()]
  }

  /** The numbers of a session from `first` on, in order. */
  segments(session: string, first = 1): number[] {
    return [...this.#sessions.get(session) ?? []].filter(segment => segment >= first).sort((a, b) => a - b)
  }

  /**
   * Scans the folder unless nothing was added, renamed or removed since the last scan, and returns whether it did. A
   * reader can therefore ask at every gap. Two changes can share one time, so only a scan proves that nothing came. Give
   * `session` to scan whatever the time says, for the segments of that session only.
   */
  async refresh(session?: string): Promise<boolean> {
    try {
      // Taken before the scan, so a change during the scan leads to another one.
      const { mtimeNs } = await stat(this.directory, { bigint: true })
      if (session === undefined && mtimeNs === this.#changedNs)
        return false
      for (const entry of await readdir(this.directory, { withFileTypes: true })) {
        // Every session can end with a scan of the whole folder, so the other sessions have to be cheap to pass over.
        if (session !== undefined && !entry.name.startsWith(session))
          continue
        const file = entry.isFile() ? parseSegmentFileName(entry.name) : null
        if (!file)
          continue
        const segments = this.#sessions.get(file.session) ?? new Set()
        this.#sessions.set(file.session, segments.add(file.segment))
      }
      // The other sessions can have changed too, so a scan for one leaves the next check to look at all of them.
      if (session === undefined)
        this.#changedNs = mtimeNs
      return true
    }
    catch (error) {
      if (!isMissing(error))
        throw new DiagnosticsFailure('recording-unreadable')
      // A folder that is gone adds nothing to what is listed.
      return false
    }
  }
}

/**
 * The names to try, in the order in which a doubled segment is preferred, as in an archive that kept an older active
 * copy. The final names come last again, because the recorder can rename an active segment between two attempts.
 */
const STATE_ATTEMPTS = ['completed', 'interrupted', 'active', 'completed', 'interrupted'] as const satisfies readonly SegmentState[]

/** Opens a segment under the name that it has now, or returns `null` when no regular file has one. */
async function openSegment(directory: string, session: string, segment: number): Promise<{ file: SegmentFile, handle: FileHandle } | null> {
  for (const state of STATE_ATTEMPTS) {
    const file: SegmentFile = { session, segment, state }
    let handle: FileHandle | undefined
    try {
      // A link could lead out of the recording, and a pipe would block the open.
      handle = await open(join(directory, segmentFileName(file)), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
      if ((await handle.stat()).isFile())
        return { file, handle }
      await handle.close()
    }
    catch (error) {
      await handle?.close()
      // A socket has no content to open.
      if (!isMissing(error) && codeOf(error) !== 'ENXIO')
        throw error
    }
  }
  return null
}

/** `undefined` when the line is not JSON. */
function parseLine({ bytes }: FileLine): unknown {
  if (!bytes)
    return undefined
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes))
  }
  catch {
    return undefined
  }
}

/** Checks the order of the records in one segment. */
class SegmentOrder {
  #sequence: number
  #explained = false

  constructor(private readonly header: WindowHistoryHeader) {
    this.#sequence = header.seq
  }

  get explained(): boolean {
    return this.#explained
  }

  /** The faults of the next record. `accepted` says whether it is still evidence. */
  next(record: WindowHistoryRecord): { accepted: boolean, reasons: MalformedReason[] } {
    const markerOnly = this.header.startedBy === 'marker'
    if (record.type === 'header' || (this.#explained && (markerOnly || record.type === 'baseline')))
      return { accepted: false, reasons: ['unexpected-record'] }
    // The header holds the oldest time of its segment, which is what local retention goes by.
    if (record.seq <= this.#sequence || record.at < this.header.at)
      return { accepted: false, reasons: ['out-of-order'] }
    const explains = record.type === (markerOnly ? 'marker' : 'baseline')
    // Without its marker the segment holds no evidence. A marker can still follow, so the wrong record counts for nothing.
    if (markerOnly && !explains)
      return { accepted: false, reasons: ['missing-baseline'] }
    const reasons: MalformedReason[] = this.#explained || explains ? [] : ['missing-baseline']
    this.#sequence = record.seq
    this.#explained = true
    return { accepted: true, reasons }
  }
}

async function* readSegment(handle: FileHandle, { session, segment, state }: SegmentFile, { retentionAtMs, markersOnly, range, signal }: ReadOptions): AsyncGenerator<HistoryEvent | { kind: 'expired' }> {
  const malformed = new Map<MalformedReason, { count: number, firstLine: number }>()
  const report = (reason: MalformedReason, line: number): void => {
    const known = malformed.get(reason)
    malformed.set(reason, { count: (known?.count ?? 0) + 1, firstLine: known?.firstLine ?? line })
  }

  const isOutside = range && outsideRange(range)
  let order: SegmentOrder | undefined
  let readable = true
  let torn = false
  let lastLine = 1
  for await (const line of readLines(handle, MAX_RECORD_BYTES)) {
    signal?.throwIfAborted()
    lastLine = line.number
    torn = !line.terminated
    if (torn) {
      if (state === 'completed')
        report('unterminated-line', line.number)
      break
    }
    if (order?.explained && ((markersOnly && isOtherRecord(line)) || isOutside?.(line)))
      continue
    const value = parseLine(line)
    if (!order) {
      const version = windowHistoryVersionOf(value)
      if (version !== null && version !== WINDOW_HISTORY_VERSION) {
        yield { kind: 'error', error: { code: 'unsupported-recording-version', session, segment, encountered: version, supported: [WINDOW_HISTORY_VERSION] } }
        return
      }
      const record = parseWindowHistoryRecord(value)
      const isHeader = record?.type === 'header'
      if (!isHeader || record.session !== session || record.segment !== segment) {
        report(isHeader ? 'identity-mismatch' : 'invalid-header', line.number)
        readable = false
        break
      }
      if (retentionAtMs !== null && isSegmentExpired(record.at, retentionAtMs)) {
        yield { kind: 'expired' }
        return
      }
      order = new SegmentOrder(record)
      yield { kind: 'entry', entry: { session, segment, record } }
      continue
    }
    const record = parseWindowHistoryRecord(value)
    if (!record) {
      report(line.bytes ? 'invalid-record' : 'oversized-line', line.number)
      continue
    }
    const { accepted, reasons } = order.next(record)
    for (const reason of reasons)
      report(reason, line.number)
    if (accepted)
      yield { kind: 'entry', entry: { session, segment, record } }
  }

  if (state === 'completed' && readable) {
    if (!order && !malformed.size)
      report('invalid-header', lastLine)
    else if (order && !order.explained && !malformed.has('missing-baseline'))
      report('missing-baseline', lastLine)
  }
  if (state === 'interrupted')
    yield { kind: 'notice', notice: { code: 'interrupted-segment', session, segment } }
  if (state !== 'completed' && readable && !order?.explained)
    yield { kind: 'notice', notice: { code: 'incomplete-segment', session, segment } }
  if (state !== 'completed' && torn)
    yield { kind: 'notice', notice: { code: 'incomplete-tail', session, segment } }
  for (const [reason, { count, firstLine }] of malformed)
    yield { kind: 'error', error: { code: 'malformed-record', session, segment, reason, count, firstLine } }
}

/**
 * The start that the header of an open segment gives, or `null` when it has no header of format 1. It reads no further
 * than the longest valid first line, because a damaged file can hold a single line of any length.
 */
export async function readSegmentStart(handle: FileHandle): Promise<string | null> {
  const { value: line } = await readLines(handle, MAX_RECORD_BYTES, MAX_RECORD_BYTES + 1).next()
  const record = line?.terminated ? parseWindowHistoryRecord(parseLine(line)) : null
  return record?.type === 'header' ? record.at : null
}

async function segmentStart(directory: string, session: string, segment: number): Promise<string | null> {
  const opened = await openSegment(directory, session, segment).catch(() => null)
  if (!opened)
    return null
  try {
    return await readSegmentStart(opened.handle)
  }
  catch {
    // The read that follows reports the segment.
    return null
  }
  finally {
    await opened.handle.close()
  }
}

/** The sessions by their first known start. A session without a readable header comes last. */
async function orderSessions(directory: string, listing: SegmentListing): Promise<string[]> {
  const started: { start: string | null, session: string }[] = []
  for (const session of listing.sessions) {
    let start: string | null = null
    for (const segment of listing.segments(session)) {
      start = await segmentStart(directory, session, segment)
      if (start !== null)
        break
    }
    started.push({ start, session })
  }
  const key = ({ start, session }: typeof started[number]): string => `${start ?? '~'} ${session}`
  return started.sort((a, b) => key(a) < key(b) ? -1 : 1).map(({ session }) => session)
}

/** Reads one session, also the segments that the recorder starts or renames in the meantime. */
async function* readSession(directory: string, session: string, listing: SegmentListing, options: ReadOptions): AsyncGenerator<HistoryEvent> {
  let expired = 0
  let listed = listing.segments(session)
  let cursor = 0
  for (let next = 1; ; next += 1) {
    // Before a segment counts as missing, look for files that a scan missed during a rename and for those that came later.
    if (listed[cursor] !== next && await listing.refresh()) {
      listed = listing.segments(session, next)
      cursor = 0
    }
    let opened: Awaited<ReturnType<typeof openSegment>> = null
    if (cursor === listed.length) {
      // The recorder can have started the next segment since the scan. Only a listed one is reported as unreadable.
      opened = await openSegment(directory, session, next).catch(() => null)
      if (!opened) {
        // This number, or a later one behind the gap of a clear, can have come since that attempt. That also holds after
        // `app-quit`, because the recording goes on when an update does not restart the app.
        await listing.refresh(session)
        listed = listing.segments(session, next)
        cursor = 0
        if (!listed.length)
          break
      }
    }
    const known = listed[cursor]
    if (known !== undefined) {
      if (known > next)
        yield { kind: 'notice', notice: { code: 'missing-segments', session, first: next, last: known - 1 } }
      next = known
      cursor += 1
    }
    try {
      opened ??= await openSegment(directory, session, next)
      if (!opened) {
        yield { kind: 'notice', notice: { code: 'removed-segment', session, segment: next } }
        continue
      }
      try {
        for await (const event of readSegment(opened.handle, opened.file, options)) {
          if (event.kind === 'expired') {
            expired += 1
            continue
          }
          yield event
        }
      }
      finally {
        await opened.handle.close()
      }
    }
    catch (error) {
      if (codeOf(error) === undefined)
        throw error
      yield { kind: 'error', error: { code: 'segment-unreadable', session, segment: next } }
    }
  }
  if (expired)
    yield { kind: 'notice', notice: { code: 'expired-segments', session, count: expired } }
}

/**
 * Reads the segments of a recording in order and yields only validated records. It opens every file for reading only.
 *
 * A fault never ends the read: the sound records around it are still evidence.
 */
export async function* readWindowHistory(directory: string, options: ReadOptions): AsyncGenerator<HistoryEvent> {
  const { session: chosen } = options
  const listing = new SegmentListing(directory)
  await listing.refresh()
  if (!listing.sessions.length)
    throw new DiagnosticsFailure('recording-not-found')
  if (chosen !== undefined && !listing.sessions.includes(chosen))
    throw new DiagnosticsFailure('session-not-found')
  for (const session of chosen === undefined ? await orderSessions(directory, listing) : [chosen])
    yield* readSession(directory, session, listing, options)
}
