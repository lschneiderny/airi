import type { HostId } from '@proj-airi/stage-shared/host-capabilities'
import type { GenericSchema, InferOutput } from 'valibot'

import type { StageHostMode } from '../eventa'

import { UTCDate } from '@date-fns/utc'
import { addDays, format, isValid, parse, parseISO } from 'date-fns'
import { array, boolean, check, finite, integer, literal, maxLength, maxValue, minValue, nullable, number, picklist, pipe, regex, safeParse, strictObject, string, union, variant } from 'valibot'

import { parseClosed } from '../utils/closed-schema'

/**
 * Window history, recording format 1. `docs/ai/context/window-history-format.md` documents it for people who read a copy.
 *
 * Every list and shape here is frozen. The desktop app keeps files that an older release wrote, and an older release can
 * read files that a newer one wrote, so any change to a vocabulary, a shape or a meaning needs a new format number.
 * The lists are written out, not derived from the types they mirror, so that a new host or mode cannot change version 1.
 *
 * Live inspection protocol 1 (`../window-inspection/protocol.ts`) reuses the exported fact schemas. A format 2 needs its
 * own copies, so that the protocol keeps its meaning.
 *
 * The schemas are closed. They are the reason a recording can be shared without a review: no field holds free text, and
 * neither function here repeats a rejected value in its error.
 */

export const WINDOW_HISTORY_FORMAT = 'airi-window-history'
export const WINDOW_HISTORY_VERSION = 1

/** The folder below the profile that holds the segments. */
export const WINDOW_HISTORY_DIRECTORY = 'window-history'

/** A longer line is malformed. The recorder queues at most 1 MiB, so it never writes one. */
export const MAX_RECORD_BYTES = 1024 * 1024

/** The value of a fact that the host cannot vouch for. It never stands for "no". */
const unavailable = literal('unavailable')

export const WINDOW_ROLES = [
  'about',
  'beat-sync',
  'caption',
  'capture-preview',
  'chat',
  'controls-menu',
  'dashboard',
  'desktop-overlay',
  'devtools',
  'editor',
  'floating-chat',
  'inlay',
  'main',
  'notice',
  'onboarding',
  'settings',
  'spotlight',
  'stage',
  'widget',
  'workspace',
  /** A window whose constructor registered no role. */
  'unknown',
] as const
export type WindowRole = typeof WINDOW_ROLES[number]

const DISPLAY_BACKENDS = ['macos', 'linux-wayland', 'linux-xwayland', 'linux-x11', 'windows'] as const satisfies readonly HostId[]
const STAGE_MODES = ['window', 'desktop'] as const satisfies readonly StageHostMode[]
export const DESTINATIONS = ['stage', 'chat', 'workspace', 'settings', 'developers', 'editor', 'onboarding', 'other'] as const
export type Destination = typeof DESTINATIONS[number]
export const DIALOGS = ['bug-report', 'unsaved-changes', 'delete-confirmation'] as const
export type Dialog = typeof DIALOGS[number]
const EXTERNAL_STAGE_STATES = ['stopped', 'starting', 'running', 'stopping', 'failed'] as const

export const OUTCOMES = ['succeeded', 'failed', 'timed-out', 'superseded', 'cancelled', 'unverifiable'] as const

/** Counters and session-local numbers. Zero never identifies anything. */
const positiveInteger = pipe(number(), integer(), minValue(1), maxValue(Number.MAX_SAFE_INTEGER))
const milliseconds = pipe(number(), integer(), minValue(0), maxValue(Number.MAX_SAFE_INTEGER))

export const timestampSchema = pipe(
  string(),
  regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/),
  check(value => isValid(parseISO(value))),
)

/** Random for each app session, so it identifies neither the machine nor the time. */
export const sessionIdSchema = pipe(string(), regex(/^[0-9a-f]{16}$/))

/** Device-independent pixels. A scaled display can have fractional positions. */
const coordinate = pipe(number(), finite(), minValue(-1_000_000), maxValue(1_000_000))
const length = pipe(number(), finite(), minValue(0), maxValue(1_000_000))

const size = strictObject({ width: length, height: length })
const position = strictObject({ x: coordinate, y: coordinate })
const rectangle = strictObject({ x: coordinate, y: coordinate, width: length, height: length })
const geometry = strictObject({ size: union([size, unavailable]), position: union([position, unavailable]) })

const observedBoolean = union([boolean(), unavailable])

const windowReference = strictObject({ id: positiveInteger, role: picklist(WINDOW_ROLES) })

/** The local review of a screenshot. A recording holds only its lifecycle, not what the user does in it. */
const PREVIEW_ROLE = 'capture-preview' satisfies WindowRole

/** A window that UI records and operations can name. */
const usableWindowReference = pipe(windowReference, check(({ role }) => role !== PREVIEW_ROLE))

export const windowStateSchema = pipe(strictObject({
  id: positiveInteger,
  role: picklist(WINDOW_ROLES),
  visible: observedBoolean,
  focused: observedBoolean,
  minimized: observedBoolean,
  maximized: observedBoolean,
  fullscreen: observedBoolean,
  alwaysOnTop: observedBoolean,
  responsive: observedBoolean,
  load: picklist(['loading', 'loaded', 'failed', 'crashed', 'unavailable']),
  size: union([size, unavailable]),
  position: union([position, unavailable]),
  destination: picklist([...DESTINATIONS, 'unavailable']),
  dialogs: union([pipe(array(picklist(DIALOGS)), maxLength(DIALOGS.length)), unavailable]),
}), check(({ role, destination, dialogs }) => role !== PREVIEW_ROLE || (destination === 'unavailable' && dialogs === 'unavailable')))

export const displaySchema = strictObject({
  id: positiveInteger,
  bounds: rectangle,
  workArea: union([rectangle, unavailable]),
  scale: union([pipe(number(), finite(), minValue(0.1), maxValue(100)), unavailable]),
})

const displays = union([pipe(array(displaySchema), maxLength(64)), unavailable])

export const externalStageSchema = picklist([...EXTERNAL_STAGE_STATES, 'unavailable'])

/** Where every window is. A baseline and a marker carry it, so that each segment explains itself. */
const snapshot = {
  windows: pipe(array(windowStateSchema), maxLength(1024)),
  displays,
  externalStage: externalStageSchema,
}

/** What an operation asks for, and what a trusted read found afterwards. */
export const operationValue = variant('property', [
  strictObject({ property: literal('position'), x: coordinate, y: coordinate }),
  strictObject({ property: literal('size'), width: length, height: length }),
  strictObject({ property: literal('bounds'), x: coordinate, y: coordinate, width: length, height: length }),
  strictObject({ property: literal('display'), display: positiveInteger }),
  strictObject({ property: literal('fullscreen'), enabled: boolean() }),
  strictObject({ property: literal('always-on-top'), enabled: boolean() }),
])
type OperationProperty = InferOutput<typeof operationValue>['property']

const OPERATION_ACTIONS = ['place', 'display-hand-off', 'floating-chat-move', 'resize', 'fullscreen', 'pin', 'tray-layout'] as const
type OperationAction = typeof OPERATION_ACTIONS[number]
const operationAction = picklist(OPERATION_ACTIONS)

/** The properties that each action sets. A request asks for one of them, and only a read of one of them confirms success. */
const ACTION_PROPERTIES: Record<OperationAction, readonly OperationProperty[]> = {
  'place': ['position', 'bounds'],
  'display-hand-off': ['display'],
  'floating-chat-move': ['position', 'bounds'],
  'resize': ['size', 'bounds'],
  'fullscreen': ['fullscreen'],
  'pin': ['always-on-top'],
  'tray-layout': ['position', 'size', 'bounds'],
}
const GEOMETRY_PROPERTIES: readonly OperationProperty[] = ['position', 'size', 'bounds']

/** Whether `property` can be what a trusted read found after `action`. Without success, any geometry explains a geometry action. */
function canObserve(action: OperationAction, property: OperationProperty, succeeded: boolean): boolean {
  const properties = ACTION_PROPERTIES[action]
  return properties.includes(property) || (!succeeded && properties.includes('bounds') && GEOMETRY_PROPERTIES.includes(property))
}

/** `seq` counts the records of a session, `at` is the UTC time, and `elapsedMs` is the monotonic age of the session. */
const envelope = { seq: positiveInteger, at: timestampSchema, elapsedMs: milliseconds }
const instant = strictObject({ at: timestampSchema, elapsedMs: milliseconds })

/** `<year>.<month>.0-nightly.<yyyyMMdd>.<commit>`, as `updateVersion` in `scripts/dev-tools/publish-update-plan.ts` writes it. */
const NIGHTLY_VERSION = /^(\d{4}\.\d{1,2})\.0-nightly\.(\d{8})\.([0-9a-f]{9,40})$/

/** A release, or a numbered prerelease of a known channel. A name or a hexadecimal word in a hand-made version can hold a branch. */
const NUMBERED_VERSION = /^\d{1,6}\.\d{1,6}\.\d{1,6}(?:-(?:alpha|beta|rc|canary|nightly|dev)\.\d{1,8})?$/

/** Whether `version` holds nothing that the build cannot vouch for: a nightly has to name its own commit. */
function isConfirmedVersion(version: string, commit: string): boolean {
  const nightly = NIGHTLY_VERSION.exec(version)
  if (!nightly)
    return true
  const [, month, day, suffix] = nightly
  const date = parse(day!, 'yyyyMMdd', new Date(0))
  return isValid(date) && format(date, 'yyyy.M') === month && suffix === (/^.{8,}?[a-f]/.exec(commit)?.[0] ?? commit)
}

/** The code that runs. An unusual build can have a value that no field accepts, see {@link windowHistoryBuildOf}. */
const windowHistoryBuildSchema = pipe(
  strictObject({
    version: union([pipe(string(), regex(NUMBERED_VERSION)), pipe(string(), regex(NIGHTLY_VERSION)), unavailable]),
    releaseId: union([positiveInteger, unavailable]),
    commit: union([pipe(string(), regex(/^[0-9a-f]{40}$/)), unavailable]),
    electron: union([pipe(string(), regex(/^\d{1,4}\.\d{1,4}\.\d{1,4}(?:-(?:alpha|beta|nightly)\.\d{1,8})?$/)), unavailable]),
  }),
  check(({ version, commit }) => isConfirmedVersion(version, commit)),
)

export type WindowHistoryBuild = InferOutput<typeof windowHistoryBuildSchema>

/** Replaces each value that could hold a branch name or other free text with `unavailable`. */
export function windowHistoryBuildOf(build: { version: string, releaseId: number, commit: string | null, electron: string }): WindowHistoryBuild {
  const { version, releaseId, commit, electron } = windowHistoryBuildSchema.entries
  const known = <Output>(schema: GenericSchema<unknown, Output>, value: unknown): Output | 'unavailable' => {
    const parsed = safeParse(schema, value)
    return parsed.success ? parsed.output : 'unavailable'
  }
  const checked = {
    version: known(version, build.version),
    releaseId: known(releaseId, build.releaseId),
    commit: known(commit, build.commit),
    electron: known(electron, build.electron),
  }
  // Each value is valid now, so only a nightly version that the commit does not confirm can fail here.
  return safeParse(windowHistoryBuildSchema, checked).success ? checked : { ...checked, version: 'unavailable' }
}

/** What runs, and on which kind of host. */
export const runningAppEntries = {
  build: windowHistoryBuildSchema,
  os: picklist(['linux', 'macos', 'windows']),
  displayBackend: picklist([...DISPLAY_BACKENDS, 'unavailable']),
  stageMode: picklist(STAGE_MODES),
}

const header = strictObject({
  format: literal(WINDOW_HISTORY_FORMAT),
  version: literal(WINDOW_HISTORY_VERSION),
  type: literal('header'),
  ...envelope,
  session: sessionIdSchema,
  segment: pipe(positiveInteger, maxValue(999_999)),
  startedBy: picklist(['app-start', 'recording-enabled', 'size-limit', 'new-day', 'clock-changed', 'build-changed', 'history-cleared', 'storage-recovered', 'marker']),
  ...runningAppEntries,
})

const outcome = picklist(OUTCOMES)

const bodyRecords = variant('type', [
  strictObject({ type: literal('baseline'), ...envelope, ...snapshot }),
  strictObject({ type: literal('marker'), ...envelope, source: picklist(['tray', 'developers']), ...snapshot }),

  strictObject({ type: literal('window-created'), ...envelope, window: windowStateSchema }),
  strictObject({
    type: literal('window-changed'),
    ...envelope,
    window: windowReference,
    change: picklist([
      'closed',
      'shown',
      'hidden',
      'focused',
      'blurred',
      'minimized',
      'restored',
      'maximized',
      'unmaximized',
      'fullscreen-entered',
      'fullscreen-left',
      'always-on-top-enabled',
      'always-on-top-disabled',
      'always-on-top-unavailable',
      'unresponsive',
      'responsive',
      'load-started',
    ]),
  }),
  strictObject({ type: literal('window-loaded'), ...envelope, window: windowReference, outcome: picklist(['succeeded', 'failed', 'cancelled']) }),
  strictObject({
    type: literal('window-crashed'),
    ...envelope,
    window: windowReference,
    reason: picklist(['clean-exit', 'abnormal-exit', 'killed', 'crashed', 'oom', 'launch-failed', 'integrity-failure', 'memory-eviction', 'other']),
  }),

  pipe(
    strictObject({
      type: literal('geometry-changed'),
      ...envelope,
      window: windowReference,
      cause: picklist(['drag', 'resize', 'animation', 'unattributed']),
      from: geometry,
      to: geometry,
      endedBy: picklist(['signal', 'quiet']),
      outcome,
      durationMs: milliseconds,
      operation: nullable(positiveInteger),
    }),
    check(record => record.outcome !== 'succeeded' || record.to.size !== 'unavailable' || record.to.position !== 'unavailable'),
  ),
  strictObject({ type: literal('displays-changed'), ...envelope, displays }),
  strictObject({ type: literal('external-stage-changed'), ...envelope, state: picklist(EXTERNAL_STAGE_STATES) }),

  pipe(
    strictObject({ type: literal('operation-requested'), ...envelope, operation: positiveInteger, action: operationAction, window: usableWindowReference, target: operationValue }),
    check(({ action, target }) => ACTION_PROPERTIES[action].includes(target.property)),
  ),
  pipe(
    strictObject({
      type: literal('operation-finished'),
      ...envelope,
      operation: positiveInteger,
      action: operationAction,
      window: usableWindowReference,
      outcome,
      durationMs: milliseconds,
      observed: union([operationValue, unavailable]),
    }),
    check(({ action, outcome, observed }) => observed === 'unavailable'
      ? outcome !== 'succeeded'
      : canObserve(action, observed.property, outcome === 'succeeded')),
  ),

  strictObject({ type: literal('navigation'), ...envelope, window: usableWindowReference, destination: picklist(DESTINATIONS), outcome }),
  strictObject({ type: literal('dialog'), ...envelope, window: usableWindowReference, dialog: picklist(DIALOGS), change: picklist(['opened', 'closed']) }),
  strictObject({
    type: literal('action'),
    ...envelope,
    /** `null` when the tray, not a window, asked for it. */
    window: nullable(usableWindowReference),
    action: picklist(['open-settings', 'show-floating-chat', 'apply-window-layout']),
    outcome,
    durationMs: milliseconds,
    operation: nullable(positiveInteger),
  }),

  strictObject({ type: literal('gap'), ...envelope, reason: picklist(['queue-full', 'write-failed', 'storage-limit']), dropped: positiveInteger, from: instant, to: instant }),
  strictObject({ type: literal('recording-stopped'), ...envelope, reason: picklist(['disabled', 'app-quit']) }),
])

/** The `type` of every record that can follow a header. */
export const BODY_RECORD_TYPES: ReadonlySet<string> = new Set(bodyRecords.options.map(({ entries }) => entries.type.literal))

export type WindowHistoryHeader = InferOutput<typeof header>
export type WindowHistoryBodyRecord = InferOutput<typeof bodyRecords>
export type WindowHistoryRecord = WindowHistoryHeader | WindowHistoryBodyRecord

/** Any version of the format starts its first line this way, so a reader can name a version that it does not know. */
const versionedLine = strictObject({ format: literal(WINDOW_HISTORY_FORMAT), version: positiveInteger })

/** The version that a header line declares, or `null` when the line is no header of this format. */
export function windowHistoryVersionOf(value: unknown): number | null {
  if (typeof value !== 'object' || value === null || !('format' in value) || !('version' in value))
    return null
  const parsed = safeParse(versionedLine, { format: value.format, version: value.version })
  return parsed.success ? parsed.output.version : null
}

/** Returns the record that `value` holds, or `null` when anything in it is outside format 1. */
export function parseWindowHistoryRecord(value: unknown): WindowHistoryRecord | null {
  const isHeader = typeof value === 'object' && value !== null && 'type' in value && value.type === 'header'
  return parseClosed<WindowHistoryRecord>(isHeader ? header : bodyRecords, value)
}

/** The line of a record, with its newline. Throws a fixed message when the record is outside format 1. */
export function encodeWindowHistoryRecord(record: WindowHistoryRecord): string {
  const parsed = parseWindowHistoryRecord(record)
  if (!parsed)
    throw new Error('The record does not match window history format 1.')
  return `${JSON.stringify(parsed)}\n`
}

/**
 * - `active`: the recorder still appends to it, or the app ended before it could recover the file.
 * - `completed`: closed after a whole line. It never changes again, so a tool can archive it.
 * - `interrupted`: recovered after a crash or a failed write. Its last line can be incomplete.
 */
export type SegmentState = 'active' | 'completed' | 'interrupted'

export interface SegmentFile {
  session: string
  /** Counts from 1 in each session, also over cleared and expired segments. */
  segment: number
  state: SegmentState
}

const SEGMENT_SUFFIXES: Record<SegmentState, string> = {
  active: '.active.jsonl',
  completed: '.jsonl',
  interrupted: '.interrupted.jsonl',
}

export function segmentFileName({ session, segment, state }: SegmentFile): string {
  return `${session}-${String(segment).padStart(6, '0')}${SEGMENT_SUFFIXES[state]}`
}

/** `null` for every name that the recorder does not write. */
export function parseSegmentFileName(name: string): SegmentFile | null {
  const match = /^([0-9a-f]{16})-(\d{6})(?:\.(active|interrupted))?\.jsonl$/.exec(name)
  if (!match || Number(match[2]) === 0)
    return null
  return { session: match[1]!, segment: Number(match[2]), state: (match[3] as SegmentState | undefined) ?? 'completed' }
}

/** Local history expires as whole segments, when the oldest record reaches this age. */
export const WINDOW_HISTORY_RETENTION_DAYS = 14

/** When local retention ends a segment that starts at `startedAt`. The header holds the oldest time of its segment. */
export function segmentExpiryMs(startedAt: string): number {
  return addDays(new UTCDate(startedAt), WINDOW_HISTORY_RETENTION_DAYS).getTime()
}

export function isSegmentExpired(startedAt: string, nowMs: number): boolean {
  return segmentExpiryMs(startedAt) <= nowMs
}
