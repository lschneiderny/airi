import type { WindowHistoryBodyRecord, WindowHistoryRecord } from '../../shared/window-history/recording'
import type { LiveCapture, LiveLayout, LiveWindows, RunningApp } from './live'
import type { HistoryEntry } from './reader'
import type { SessionSummary } from './summary'

type RecordOf<Type extends WindowHistoryBodyRecord['type']> = Extract<WindowHistoryBodyRecord, { type: Type }>
type WindowState = RecordOf<'window-created'>['window']
type Geometry = RecordOf<'geometry-changed'>['to']
type OperationValue = RecordOf<'operation-requested'>['target']

const count = (amount: number, noun: string): string => `${amount} ${noun}${amount === 1 ? '' : 's'}`
const named = (window: { id: number, role: string }): string => `${window.role} #${window.id}`

function sizeText(size: Geometry['size']): string {
  return size === 'unavailable' ? 'size unavailable' : `${size.width}x${size.height}`
}

function geometryText({ size, position }: Geometry): string {
  return `${sizeText(size)}${position === 'unavailable' ? ', position unavailable' : ` at ${position.x},${position.y}`}`
}

function valueText(value: OperationValue | 'unavailable'): string {
  if (value === 'unavailable')
    return value
  switch (value.property) {
    case 'position': return `position ${value.x},${value.y}`
    case 'size': return `size ${value.width}x${value.height}`
    case 'bounds': return `${value.width}x${value.height} at ${value.x},${value.y}`
    case 'display': return `display #${value.display}`
    case 'fullscreen': return `fullscreen ${value.enabled ? 'on' : 'off'}`
    case 'always-on-top': return `always on top ${value.enabled ? 'on' : 'off'}`
  }
}

function windowText(window: WindowState): string {
  const flag = (value: boolean | 'unavailable', yes: string, no?: string): string | undefined => {
    if (value === 'unavailable')
      return `${yes} unavailable`
    return value ? yes : no
  }
  const facts = [
    flag(window.visible, 'visible', 'hidden'),
    flag(window.focused, 'focused', 'not focused'),
    flag(window.minimized, 'minimized'),
    flag(window.maximized, 'maximized'),
    flag(window.fullscreen, 'fullscreen'),
    window.size === 'unavailable' ? sizeText(window.size) : `size ${geometryText(window)}`,
    window.size === 'unavailable' && window.position !== 'unavailable' ? `position ${window.position.x},${window.position.y}` : undefined,
    window.size === 'unavailable' && window.position === 'unavailable' ? 'position unavailable' : undefined,
    window.load === 'unavailable' ? 'load unavailable' : window.load,
    flag(window.alwaysOnTop, 'always on top'),
    window.responsive === true ? undefined : window.responsive === false ? 'unresponsive' : 'responsive unavailable',
    window.destination === 'unavailable' ? undefined : `showing ${window.destination}`,
    ...(window.dialogs === 'unavailable' ? ['dialogs unavailable'] : window.dialogs.map(dialog => `dialog ${dialog}`)),
  ]
  return `${named(window)}: ${facts.filter(fact => fact !== undefined).join(', ')}`
}

function displayLines(displays: RecordOf<'displays-changed'>['displays']): string[] {
  if (displays === 'unavailable')
    return ['displays unavailable']
  return displays.map(({ id, bounds, workArea, scale }) => {
    const usable = workArea === 'unavailable' ? workArea : `${workArea.width}x${workArea.height} at ${workArea.x},${workArea.y}`
    return `display #${id}: ${bounds.width}x${bounds.height} at ${bounds.x},${bounds.y}, work area ${usable}, scale ${scale}`
  })
}

function runText({ build, os, displayBackend, stageMode }: Pick<RunningApp, 'build' | 'os' | 'displayBackend' | 'stageMode'>): string {
  return `AIRI ${build.version}, release ${build.releaseId}, commit ${build.commit}, Electron ${build.electron}, ${os}, ${displayBackend}, stage mode ${stageMode}`
}

/** The first line of a record without its time, then the lines that belong below it. */
function describe(record: WindowHistoryRecord): string[] {
  switch (record.type) {
    case 'header': return [`segment ${record.segment} of session ${record.session} starts (${record.startedBy}), ${runText(record)}`]
    case 'baseline':
    case 'marker': {
      const title = record.type === 'baseline' ? 'windows at the start of the segment' : `marked problem from ${record.source}`
      return [title, ...record.windows.map(windowText), ...displayLines(record.displays), `external stage ${record.externalStage}`]
    }
    case 'window-created': return ['window created', windowText(record.window)]
    case 'window-changed': return [`${named(record.window)} ${record.change}`]
    case 'window-loaded': return [`${named(record.window)} load ${record.outcome}`]
    case 'window-crashed': return [`${named(record.window)} renderer ended (${record.reason})`]
    case 'geometry-changed': {
      const operation = record.operation === null ? '' : ` (operation ${record.operation})`
      const end = record.endedBy === 'signal' ? 'end signaled' : 'end inferred from a quiet period'
      return [`${named(record.window)} ${record.cause} ${record.outcome} after ${record.durationMs} ms, from ${geometryText(record.from)} to ${geometryText(record.to)}, ${end}${operation}`]
    }
    case 'displays-changed': return ['displays changed', ...displayLines(record.displays)]
    case 'external-stage-changed': return [`external stage ${record.state}`]
    case 'operation-requested': return [`${named(record.window)} ${record.action} requested, target ${valueText(record.target)} (operation ${record.operation})`]
    case 'operation-finished': return [`${named(record.window)} ${record.action} ${record.outcome} after ${record.durationMs} ms, observed ${valueText(record.observed)} (operation ${record.operation})`]
    case 'navigation': return [`${named(record.window)} navigation to ${record.destination} ${record.outcome}`]
    case 'dialog': return [`${named(record.window)} dialog ${record.dialog} ${record.change}`]
    case 'action': {
      const operation = record.operation === null ? '' : ` (operation ${record.operation})`
      return [`${record.window ? named(record.window) : 'tray'} ${record.action} ${record.outcome} after ${record.durationMs} ms${operation}`]
    }
    case 'gap': return [`gap: ${count(record.dropped, 'record')} lost (${record.reason}) from ${record.from.at} to ${record.to.at}`]
    case 'recording-stopped': return [`recording stopped (${record.reason})`]
  }
}

/** A marker as the `markers` command lists it. `--marker` takes the `id`. */
export function markerOf({ session, segment, record: { seq, at, source } }: HistoryEntry & { record: RecordOf<'marker'> }) {
  return { id: `${session}-${seq}`, session, segment, seq, at, source }
}

export function markerText({ id, at, source }: ReturnType<typeof markerOf>): string {
  return `${at}  ${id}  from ${source}\n`
}

export function entryText({ record }: HistoryEntry): string {
  const [first, ...below] = describe(record)
  return [`${record.at}  ${first}`, ...below.map(line => `  ${line}`)].map(line => `${line}\n`).join('')
}

const counts = (values: Partial<Record<string, number>>): string => Object.entries(values).map(([name, amount]) => `${name} ${amount}`).join(', ') || 'none'

export function sessionText(summary: SessionSummary): string {
  const time = summary.firstAt === null ? 'no records' : `${summary.firstAt} to ${summary.lastAt}`
  const { omitted } = summary
  const windows = summary.windows.map(window => `${named(window)} (${count(window.records, 'record')}${window.closed ? ', closed' : ''})`)
  return [
    `session ${summary.session}`,
    `  ${time}, ${count(summary.segments, 'segment')}`,
    ...summary.runs.map(run => `  ${runText(run)}`),
    ...omitted.runs ? [`  ${omitted.runs} more ${omitted.runs === 1 ? 'run is' : 'runs are'} not listed`] : [],
    `  windows: ${windows.join(', ') || 'none'}`,
    ...omitted.windowRecords ? [`  ${omitted.windowRecords} more ${omitted.windowRecords === 1 ? 'record concerns' : 'records concern'} windows that are not listed`] : [],
    `  records: ${counts(summary.records)}`,
    `  outcomes: ${counts(summary.outcomes)}`,
    `  lost records: ${summary.lostRecords}`,
    ...summary.markers.map(marker => `  marker ${marker.at} from ${marker.source} (segment ${marker.segment}, record ${marker.seq})`),
    ...omitted.markers ? [`  ${omitted.markers} more ${omitted.markers === 1 ? 'marker is' : 'markers are'} not listed`] : [],
  ].map(line => `${line}\n`).join('')
}

/** What answered a live command. The release of this command goes to stderr. */
export const runningText = (running: RunningApp): string => `${runText(running)}\n`

export function statusText({ session, expiresAt, protocol, capture }: RunningApp): string {
  return `session ${session} until ${expiresAt}, live inspection protocol ${protocol}, screenshots ${capture ? 'available' : 'unavailable'}\n`
}

export const captureText = ({ window, width, height, bytes }: LiveCapture): string => `saved the approved screenshot of window #${window}, ${width}x${height} pixels, ${bytes} bytes\n`

export function windowsText({ windows, displays, externalStage }: LiveWindows): string {
  return [...windows.map(windowText), ...displayLines(displays), `external stage ${externalStage}`].map(line => `${line}\n`).join('')
}

function regionText(region: LiveLayout['regions'][number]): string {
  if (region.state !== 'measured')
    return `${region.region}: ${region.state}`
  const { bounds, visibility, overflow, scrollable, stacking, interaction } = region
  const axes = (verb: string, { x, y }: typeof overflow): string[] => x || y ? [`${verb} ${[x && 'x', y && 'y'].filter(Boolean).join(' and ')}`] : []
  const facts = [
    `${bounds.width}x${bounds.height} at ${bounds.x},${bounds.y}`,
    visibility,
    ...axes('overflows', overflow),
    ...axes('scrolls', scrollable),
    `stacking ${stacking}`,
    `interaction ${interaction}`,
  ]
  return `${region.region}: ${facts.join(', ')}`
}

/** The parts of one window. Their positions are in CSS pixels of its viewport. */
export function layoutText({ window, viewport, regions }: LiveLayout): string {
  return [`window #${window}, viewport ${viewport.width}x${viewport.height}`, ...regions.map(region => `  ${regionText(region)}`)].map(line => `${line}\n`).join('')
}
