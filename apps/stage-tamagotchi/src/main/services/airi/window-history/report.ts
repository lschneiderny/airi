import type { WindowHistoryLoss, WindowReportRequest } from '../../../../shared/eventa'
import type { WindowHistoryHeader, WindowHistoryRecord } from '../../../../shared/window-history/recording'
import type { HistoryError, HistoryEvent, HistoryNotice } from '../../../diagnostics/reader'
import type { SettledObservations } from './recorder'

import { Buffer } from 'node:buffer'

import { addMinutes, parseISO, subMinutes } from 'date-fns'
import { isEqual } from 'es-toolkit'

import { DiagnosticsFailure } from '../../../diagnostics/failure'
import { inRange, lossesInRange } from '../../../diagnostics/filter'
import { readWindowHistory } from '../../../diagnostics/reader'
import { withLoss } from './recorder'

type Marker = Extract<WindowHistoryRecord, { type: 'marker' }>
type MissingSegments = Extract<HistoryNotice, { code: 'missing-segments' }>

/** The state of the windows at one time, with the header that says what ran then. */
export interface ReportSnapshot {
  header: WindowHistoryHeader
  marker: Marker
}

interface ReportOptions {
  /** The `window-history` folder of the profile. */
  directory: string
  request: WindowReportRequest
  /**
   * The state when the user asked for the report, from `current` of the recorder. Nothing observed later is in the
   * report. In its session `elapsedMs` tells, because the system clock can be set back.
   */
  current: ReportSnapshot
  /** The observations from before `current`. A stored `gap` can report some of its `losses` too. */
  settled: SettledObservations
  signal: AbortSignal
}

export type WindowReport
  = | { status: 'ready', json: string, events: number, incomplete: boolean }
    | { status: 'marker-gone' | 'too-large' | 'unreadable' | 'future-range' }

/**
 * More than 20,000 window changes. Main and the page each hold the whole report, and a person has to review it. A longer one is
 * refused, never cut.
 */
const REPORT_MAX_BYTES = 4 * 1024 * 1024

/**
 * A segment that ends at midnight shows the time of day, and one that ends at its size limit can be told apart from it.
 * Without UTC times, a report therefore leaves out where these segments start.
 */
const ROTATIONS: ReadonlySet<WindowHistoryHeader['startedBy']> = new Set(['new-day', 'size-limit'])

/** The number of an Electron nightly is its day. The format also takes a long number for the other channels, which count: `beta.3`. */
const ELECTRON_DATE = /(?<=-nightly)\.\d+$|(?<=-(?:alpha|beta))\.\d{4,}$/

const timeOf = (at: string): number => parseISO(at).getTime()

/** How many lines or segments a problem is about. */
function countOf(problem: HistoryError | HistoryNotice): number {
  if (problem.code === 'missing-segments')
    return problem.last - problem.first + 1
  return 'count' in problem ? problem.count : 1
}

/** Whether `next`, the event behind the missing first segments of a session, says that the user cleared them. */
function isCleared({ session, last }: MissingSegments, next: HistoryEvent): boolean {
  if (next.kind !== 'entry')
    return false
  const { entry } = next
  return entry.session === session && entry.segment === last + 1 && entry.record.type === 'header' && entry.record.startedBy === 'history-cleared'
}

/** The losses that none of the `gaps` counts, added up by reason. */
function unreportedLosses(losses: readonly WindowHistoryLoss[], gaps: readonly WindowHistoryLoss[]): WindowHistoryLoss[] {
  const counted = gaps.map(gap => ({ gap, left: gap.dropped }))
  let unreported: WindowHistoryLoss[] = []
  for (const loss of losses) {
    // The recorder can store several losses in one `gap`. Two of them can share their time, so `left` says how many it holds.
    const match = counted.find(({ gap, left }) => gap.reason === loss.reason && left >= loss.dropped
      && gap.from.elapsedMs <= loss.from.elapsedMs && gap.to.elapsedMs >= loss.to.elapsedMs)
    if (match)
      match.left -= loss.dropped
    else
      unreported = withLoss(unreported, loss)
  }
  return unreported
}

function isLaterInSession({ header, marker }: ReportSnapshot, session: string | undefined, { elapsedMs }: WindowHistoryRecord): boolean {
  return session === header.session && elapsedMs > marker.elapsedMs
}

async function findMarker({ directory, current, signal }: ReportOptions, id: string): Promise<ReportSnapshot | null> {
  const [session, seq] = id.split('-')
  let header: WindowHistoryHeader | undefined
  try {
    for await (const event of readWindowHistory(directory, { session, retentionAtMs: timeOf(current.marker.at), markersOnly: true, signal })) {
      if (event.kind !== 'entry')
        continue
      const { record } = event.entry
      if (record.type === 'header')
        header = record
      else if (header && record.type === 'marker' && record.seq === Number(seq) && !isLaterInSession(current, session, record))
        return { header, marker: record }
    }
  }
  catch (error) {
    if (!(error instanceof DiagnosticsFailure) || error.code === 'recording-unreadable')
      throw error
  }
  return null
}

/** Writes facts with the times that the user chose. Every record comes from a closed schema, so nothing else can get in. */
class ReportFacts {
  constructor(private readonly originMs: number, private readonly utc: boolean) {}

  time({ at, elapsedMs }: { at: string, elapsedMs: number }) {
    return { offsetMs: timeOf(at) - this.originMs, ...this.utc && { at }, elapsedMs }
  }

  context({ build, os, displayBackend, stageMode }: WindowHistoryHeader) {
    // AIRI's versions name a year and a month, a nightly names its day, and a release ID is a time. Only the commit still
    // names the build, and it can be `unavailable`.
    const { commit, electron } = build
    return { build: this.utc ? build : { version: 'omitted', releaseId: 'omitted', commit, electron: electron.replace(ELECTRON_DATE, '') }, os, displayBackend, stageMode }
  }

  /**
   * The header as the report shows it, or `null` for one that only says where a file ends. `previous` is the header
   * before it in the same session.
   */
  segmentStart(header: WindowHistoryHeader, previous: WindowHistoryHeader | undefined): WindowHistoryHeader | null {
    if (this.utc || !ROTATIONS.has(header.startedBy))
      return header
    return previous && !isEqual(previous.build, header.build) ? { ...header, startedBy: 'build-changed' } : null
  }

  event(record: WindowHistoryRecord) {
    if (record.type === 'header')
      return { type: record.type, ...this.time(record), startedBy: record.startedBy, ...this.context(record) }
    const { type, seq: _, at, elapsedMs, ...facts } = record
    return { type, ...this.time({ at, elapsedMs }), ...facts, ...record.type === 'gap' && { from: this.time(record.from), to: this.time(record.to) } }
  }

  snapshot({ header, marker }: ReportSnapshot, taken: 'at-marker' | 'at-export') {
    const { source, windows, displays, externalStage } = marker
    return { taken, session: header.session, ...this.time(marker), ...this.context(header), ...taken === 'at-marker' && { source }, windows, displays, externalStage }
  }
}

/** Counts the size of the file while the report grows, so that a long range ends the read early. */
class ReportLines {
  readonly #parts: string[] = []
  #bytes = 0

  add(part: string): void {
    this.#bytes += Buffer.byteLength(part)
    this.#parts.push(part)
  }

  get tooLong(): boolean {
    return this.#bytes > REPORT_MAX_BYTES
  }

  toString(): string {
    return this.#parts.join('')
  }
}

async function build(options: ReportOptions): Promise<WindowReport> {
  const { directory, request, current, settled, signal } = options
  const cutoffMs = timeOf(current.marker.at)
  const found = 'marker' in request ? await findMarker(options, request.marker) : null
  if ('marker' in request && !found)
    return { status: 'marker-gone' }

  let originMs: number
  let range: { sinceMs: number, untilMs: number }
  if ('marker' in request) {
    originMs = timeOf(found!.marker.at)
    range = { sinceMs: subMinutes(originMs, request.minutes).getTime(), untilMs: addMinutes(originMs, request.minutes).getTime() }
  }
  else {
    originMs = request.sinceMs
    range = request
  }
  const { sinceMs } = range
  // The clock can have been set back past the chosen marker.
  const untilMs = Math.min(range.untilMs, Math.max(cutoffMs, originMs))
  if ('sinceMs' in request && sinceMs >= untilMs)
    return { status: 'future-range' }

  const facts = new ReportFacts(originMs, request.utc)
  const report = new ReportLines()
  report.add(`{"format":"airi-window-report","version":1,"times":"${request.utc ? 'utc' : 'relative'}",\n`)
  report.add(`"range":${JSON.stringify({ fromMs: sinceMs - originMs, toMs: untilMs - originMs, ...request.utc && { from: new Date(sinceMs).toISOString(), to: new Date(untilMs).toISOString() } })},\n`)
  report.add(`"snapshot":${JSON.stringify(found ? facts.snapshot(found, 'at-marker') : facts.snapshot(current, 'at-export'))},\n"sessions":[`)

  const problems = new Map<string, number>()
  /** Those that can report one of the losses in `settled`. */
  const gaps: WindowHistoryLoss[] = []
  let events = 0
  let incomplete = settled.waiting > 0
  /** The missing first segments of a session, until the event behind them says why. */
  let missing: MissingSegments | null = null
  let header: WindowHistoryHeader | undefined
  /** The header as an event, or `null` when it and its baseline stay out. */
  let start: WindowHistoryHeader | null = null
  /** The header with which the build of the session last changed, or `null`. It can be outside the range. */
  let change: WindowHistoryHeader | null = null
  /** The build that the report last named in the open session. */
  let named: WindowHistoryHeader['build'] | undefined
  let openSession: string | undefined
  const addEvent = (session: string, event: WindowHistoryRecord): void => {
    if (session === openSession) {
      report.add(',\n')
    }
    else {
      named = header!.build
      report.add(`${openSession === undefined ? '\n' : '\n]},\n'}{"session":"${session}",${JSON.stringify(facts.context(header!)).slice(1, -1)},"events":[\n`)
    }
    openSession = session
    if (event.type === 'header')
      named = event.build
    report.add(JSON.stringify(facts.event(event)))
    events += 1
  }

  try {
    for await (const event of readWindowHistory(directory, { retentionAtMs: cutoffMs, range, signal })) {
      if (missing && !isCleared(missing, event))
        incomplete = true
      missing = null
      if (event.kind !== 'entry') {
        // Expired segments went as the age limit says, and cleared ones as the user chose. A clear leaves no segment before
        // its own. Any other notice can stand for lost evidence.
        if (event.kind === 'notice' && event.notice.code === 'missing-segments' && event.notice.first === 1)
          missing = event.notice
        else
          incomplete ||= event.kind === 'error' || event.notice.code !== 'expired-segments'
        const problem = event.kind === 'error' ? event.error : event.notice
        problems.set(problem.code, (problems.get(problem.code) ?? 0) + countOf(problem))
        continue
      }
      const { session, record } = event.entry
      if (record.type === 'header') {
        const previous = header?.session === session ? header : undefined
        start = facts.segmentStart(record, previous)
        if (!previous)
          change = null
        else if (!isEqual(previous.build, record.build))
          change = start
        header = record
      }
      const shown = record.type === 'header' ? start : record
      if (!shown || (record.type === 'baseline' && !start))
        continue
      // A record that lasts is in the range when any part of it is, but it was observed at its end. A `gap` from after the
      // preview can also count later losses, so `losses` stands for it. Between sessions only the UTC time compares.
      const isLater = isLaterInSession(current, session, record) || (session !== current.header.session && timeOf(record.at) >= cutoffMs)
      if (isLater || !inRange(record, range) || (session === found?.header.session && record.seq === found.marker.seq))
        continue
      if (record.type === 'gap' && session === current.header.session && settled.mayReport(record.seq))
        gaps.push(record)
      // After the clock was set back, that header can be older than the range although the events behind it are not.
      if (record.type !== 'header' && session === openSession && change && !isEqual(change.build, named))
        addEvent(session, change)
      addEvent(session, shown)
      if (report.tooLong)
        return { status: 'too-large' }
    }
  }
  catch (error) {
    if (!(error instanceof DiagnosticsFailure) || error.code !== 'recording-not-found')
      throw error
  }

  incomplete ||= missing !== null
  const unrecorded = unreportedLosses(settled.losses.filter(loss => lossesInRange(loss, range)), gaps)
  if (settled.waiting)
    problems.set('waiting-observations', settled.waiting)
  report.add(`${openSession === undefined ? '' : '\n]}\n'}],\n"unrecorded":${JSON.stringify(unrecorded.map(({ reason, dropped, from, to }) => ({ reason, dropped, from: facts.time(from), to: facts.time(to) })))},\n`)
  report.add(`"problems":${JSON.stringify([...problems].map(([code, count]) => ({ code, count })))}\n}\n`)
  if (report.tooLong)
    return { status: 'too-large' }
  return { status: 'ready', json: report.toString(), events, incomplete: incomplete || unrecorded.length > 0 }
}

/** Rejects only when `signal` aborts or something unexpected fails. */
export async function buildWindowReport(options: ReportOptions): Promise<WindowReport> {
  try {
    return await build(options)
  }
  catch (error) {
    if (error instanceof DiagnosticsFailure)
      return { status: 'unreadable' }
    throw error
  }
}
