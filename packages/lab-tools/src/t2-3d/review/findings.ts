import type { MotionTraceEvent, MotionTraceV1 } from '@proj-airi/motion-driver-humanoid/motion-trace'
import type { BodyChannel } from '@proj-airi/motion-driver-humanoid/performance'
import type { DecodedMotionTrace } from '@proj-airi/qa-tools/t2-3d/read-trace'

import type { FeatureWindow } from '../realism/features'
import type { ClassModel } from '../realism/model'
import type { Candidate } from './body-part-generators'
import type { PartReading, ReadingRow } from './part-reading'
import type { BodyPart, Mark, Scene, StoredScene } from './store'

import { LOCOMOTION_MODE_CODES } from '@proj-airi/motion-driver-humanoid/motion-trace'
import { compareAsc } from 'date-fns'

import { FEATURES, WINDOW_SECONDS } from '../realism/features'
import { candidateGenerators, channelsOfPart } from './body-part-generators'
import { READING_SECONDS, readPart, SLOW_SECONDS } from './part-reading'

/** An open issue of the tracker, as far as a finding reads it. */
export interface KnownIssue {
  readonly number: number
  readonly title: string
  readonly url: string
  readonly body: string
}

/** The human spread of the scene's class with the recording's own feature windows. */
export interface RealismInput {
  readonly class: string
  readonly model: Pick<ClassModel, 'mean' | 'sd' | 'p5' | 'p95'>
  readonly windows: readonly FeatureWindow[]
}

export interface FindingEvent {
  readonly t: number
  readonly text: string
}

/** One realism feature of the marked part over the windows that hold the mark, beside the human spread. */
export interface RealismRow {
  readonly id: string
  readonly unit: string
  readonly value: number
  readonly p5: number
  readonly p95: number
  /** The value in the human fit's standard deviations from the human mean. */
  readonly z: number
}

/** What the recording's trace says around a mark. */
export interface FindingTrace {
  /** Null when the trace holds no frame within `READING_SECONDS` of the mark. */
  readonly reading: PartReading | null
  /** The same reading of the reference recording at the same motion time; null without one. */
  readonly reference: PartReading | null
  /** What began before the window and still holds at its start: the gait mode, the goal, an idle act, a held emotion. */
  readonly underWay: readonly FindingEvent[]
  /** The trace's events within `READING_SECONDS` of the mark. */
  readonly events: readonly FindingEvent[]
  /** Null when the scene's class has no human model or no feature of the model reads the part. */
  readonly realism: { readonly class: string, readonly windows: readonly number[], readonly rows: readonly RealismRow[] } | null
}

/** A mark joined with what an agent needs to act on it. */
export interface Finding {
  /** The mark's place in the list, from 1: the worst thing is first. */
  readonly place: number
  readonly mark: Mark
  /** The text an issue's body carries to say it is about this scenario, rig and body part. */
  readonly key: string
  /** The open issues that carry the key; null when the tracker was not read. */
  readonly issues: readonly KnownIssue[] | null
  /** The performer's channels that pose the part. */
  readonly channels: readonly BodyChannel[]
  /** Every generator that can move the part. The list does not say which one did. */
  readonly candidates: readonly Candidate[]
  /** Null when no trace of the recording was read. */
  readonly trace: FindingTrace | null
}

export interface SceneFindings {
  readonly scene: Scene
  /** The session the list comes from; null when the scene lists no mark. */
  readonly session: string | null
  readonly findings: readonly Finding[]
  /** Marks of the session that were taken back, which are no findings. */
  readonly takenBack: number
  /** Earlier sessions, whose lists the session replaces, latest first. */
  readonly replaced: readonly { readonly session: string, readonly marks: number }[]
  /** Open issues of the same scenario and rig whose body part the session does not mark. */
  readonly unmarked: readonly KnownIssue[]
}

const KEY_PREFIX = 'motion-review'

/**
 * The key of the issue for a body part of a scene. A worst-first list belongs to a scenario and a rig, as a rating
 * does, so the key names those two and not one recording: the issue lives across recordings until a fix review closes
 * it. The rig is the first 12 characters of the model's hash.
 */
export function issueKey(scene: Pick<Scene, 'scenario' | 'rig'>, part: BodyPart): string {
  return `${KEY_PREFIX}:${scene.scenario}:${scene.rig.assetSha256.slice(0, 12)}:${part}`
}

/** The keys an issue's body carries. */
export function keysOf(issue: Pick<KnownIssue, 'body'>): string[] {
  return issue.body.split(/[^\w:.-]+/).filter(word => word.startsWith(`${KEY_PREFIX}:`))
}

const SUBJECT_PARTS: Readonly<Record<string, readonly BodyPart[]>> = {
  // A hand's place and speed are the arm's doing as much as the wrist's.
  hand: ['left-arm', 'right-arm', 'left-hand', 'right-hand'],
  elbow: ['left-arm', 'right-arm'],
  arm: ['left-arm', 'right-arm'],
  trunk: ['trunk'],
  head: ['head', 'neck-shoulders'],
}

/** The body parts a realism feature reads, from the parts its id names: `arm.elbowHand` reads the arms and the hands. */
export function partsOfFeature(id: string): BodyPart[] {
  return [...new Set(id.split(/\.|(?=[A-Z])/).flatMap(word => SUBJECT_PARTS[word.toLowerCase()] ?? []))]
}

function describe(event: MotionTraceEvent): string {
  if (event.kind === 'marker')
    return event.label
  if (event.kind === 'gait')
    return `gait ${event.gait} ${event.foot}`
  const { t: _t, kind, ...rest } = event
  return [kind, ...Object.entries(rest).map(([name, value]) => `${name}=${typeof value === 'number' ? Number(value.toFixed(3)) : value}`)].join(' ')
}

/** What started before `before` and has not ended by then, each with the time it started. */
function underWay(events: readonly MotionTraceEvent[], before: number): FindingEvent[] {
  const open = new Map<string, FindingEvent>()
  for (const event of events) {
    if (event.t >= before)
      break
    const line = { t: event.t, text: describe(event) }
    if (event.kind === 'mode' || event.kind === 'goal')
      open.set(event.kind, line)
    else if (event.kind === 'emotion' && event.phase === 'hold-start')
      open.set('emotion', line)
    else if (event.kind === 'emotion' && event.phase === 'hold-end')
      open.delete('emotion')
    else if (event.kind === 'touch' && event.touch === 'pet-start')
      open.set('pet', line)
    else if (event.kind === 'touch' && event.touch === 'pet-end')
      open.delete('pet')
    else if (event.kind === 'marker' && event.label.endsWith(':start'))
      open.set(event.label.slice(0, -':start'.length), line)
    else if (event.kind === 'marker' && event.label.endsWith(':end'))
      open.delete(event.label.slice(0, -':end'.length))
  }
  return [...open.values()].sort((a, b) => a.t - b.t)
}

function realismOf(realism: RealismInput | null, mark: Mark): FindingTrace['realism'] {
  if (!realism)
    return null
  const windows = realism.windows.filter(window => window.start <= mark.time && mark.time < window.start + WINDOW_SECONDS)
  const rows = FEATURES.flatMap((feature, i): RealismRow[] => {
    if (!windows.length || !partsOfFeature(feature.id).includes(mark.part))
      return []
    const value = windows.reduce((sum, window) => sum + window.values[i], 0) / windows.length
    return [{ id: feature.id, unit: feature.unit, value, p5: realism.model.p5[i], p95: realism.model.p95[i], z: (value - realism.model.mean[i]) / realism.model.sd[i] }]
  })
  return rows.length ? { class: realism.class, windows: windows.map(window => window.start), rows } : null
}

/**
 * Why a trace is not the one a scene's recording or reference came from, or null when it is. A scene names a run
 * directory, and a directory can be run again: a trace of another scenario, rig, commit or seed is not joined to marks.
 */
export function traceMismatch(scene: Scene, side: 'recording' | 'reference', trace: MotionTraceV1): string | null {
  const expected = scene[side]
  if (!expected)
    return 'the scene has no reference'
  const differs = [
    trace.source.scenario.id !== scene.scenario && `the scenario ${trace.source.scenario.id}`,
    trace.rig.assetSha256 !== scene.rig.assetSha256 && `the rig ${trace.rig.assetSha256?.slice(0, 12) ?? 'without a hash'}`,
    (trace.source.gitSha !== expected.commit || trace.source.dirty !== expected.dirty) && `the commit ${trace.source.gitSha?.slice(0, 9) ?? 'none'}${trace.source.dirty ? ', dirty' : ''}`,
    trace.source.scenario.seed !== expected.seed && `the seed ${trace.source.scenario.seed ?? 'none'}`,
  ].filter(reason => reason !== false)
  return differs.length ? `its trace is of ${differs.join(', ')}` : null
}

/**
 * A scene's worst-first list as findings: the marks of the latest session, in the session's
 * order, each joined with the generators that can move its body part, the open issue for that part and what the
 * recording's trace reads around the mark. A mark that was taken back is no finding. Pure: the caller reads the
 * traces, the human model and the tracker, and passes null for what it could not read.
 */
export function sceneFindings(input: {
  stored: StoredScene
  recording: DecodedMotionTrace | null
  reference: DecodedMotionTrace | null
  realism: RealismInput | null
  issues: readonly KnownIssue[] | null
}): SceneFindings {
  const { stored, recording, reference, realism, issues } = input
  const { scene } = stored
  // A session whose every mark was taken back is still the latest one: it replaces the list with an empty one.
  const sessions = [...new Set([...stored.marks, ...stored.takenBack].map(mark => mark.session))].sort((a, b) => compareAsc(b, a))
  const session = sessions.at(0) ?? null
  const marks = stored.marks.filter(mark => mark.session === session).sort((a, b) => a.order - b.order)

  const findings = marks.map((mark, index): Finding => {
    const key = issueKey(scene, mark.part)
    const from = mark.time - READING_SECONDS
    return {
      place: index + 1,
      mark,
      key,
      issues: issues?.filter(issue => keysOf(issue).includes(key)) ?? null,
      channels: channelsOfPart(mark.part),
      candidates: candidateGenerators(mark.part),
      trace: recording && {
        reading: readPart(recording, mark.part, mark.time),
        reference: reference && readPart(reference, mark.part, mark.time),
        underWay: underWay(recording.trace.events, from),
        events: recording.trace.events.filter(event => event.t >= from && event.t <= mark.time + READING_SECONDS).map(event => ({ t: event.t, text: describe(event) })),
        realism: realismOf(realism, mark),
      },
    }
  })
  const marked = new Set(findings.map(finding => finding.key))
  const ofScene = issueKey(scene, 'head').slice(0, -'head'.length)
  return {
    scene,
    session,
    findings,
    takenBack: stored.takenBack.filter(mark => mark.session === session).length,
    replaced: sessions.slice(1).map(earlier => ({ session: earlier, marks: stored.marks.filter(mark => mark.session === earlier).length })),
    unmarked: issues?.filter(issue => keysOf(issue).some(key => key.startsWith(ofScene)) && !keysOf(issue).some(key => marked.has(key))) ?? [],
  }
}

const MODE_NAMES = Object.fromEntries(Object.entries(LOCOMOTION_MODE_CODES).map(([name, code]) => [code, name]))
const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? '' : 's'}`
const seconds = (t: number) => `${t.toFixed(2)} s`

function cells(row: ReadingRow | undefined): string {
  if (!row)
    return ['-', '-', '-', '-'].map(cell => cell.padStart(9)).join('')
  const digits = row.unit === 'deg' ? 2 : 4
  return [row.atMoment, row.range, row.fast, row.peakSpeed].map(value => (Number.isNaN(value) ? '-' : value.toFixed(digits)).padStart(9)).join('')
}

function readingLines(reading: PartReading, reference: PartReading | null): string[] {
  const lines: string[] = []
  const width = Math.max(...reading.rows.map(row => row.quantity.length))
  for (const [kind, title] of [['rotation', 'rotation, degrees'], ['position', 'position, leg lengths, from the joint\'s mean place over the window']] as const) {
    const rows = reading.rows.filter(row => row.kind === kind)
    if (!rows.length)
      continue
    lines.push(`     ${title}`)
    for (const row of rows)
      lines.push(`       ${row.quantity.padEnd(width)}${cells(row)}${reference ? `  |${cells(reference.rows.find(other => other.quantity === row.quantity))}` : ''}`)
  }
  return lines
}

function candidateLines(title: string, candidates: readonly Candidate[]): string[] {
  return candidates.length ? [title, ...candidates.map(({ generator: { id, what, code } }) => `     ${id}: ${what} (${code[0]} ${code[1]})`)] : []
}

function findingLines(finding: Finding): string[] {
  const { mark, trace } = finding
  const lines = [
    `${finding.place}. ${mark.part} at ${seconds(mark.time)}${mark.word ? `, ${mark.word}` : ''}${mark.note ? `: ${JSON.stringify(mark.note)}` : ''}`,
    finding.issues === null
      ? `   issue: not looked up; its key is ${finding.key}`
      : finding.issues.length
        ? `   issue: ${finding.issues.map(issue => `#${issue.number} ${issue.title} (${issue.url})`).join('; ')}`
        : `   issue: none open; a new one carries the key ${finding.key}`,
    `   performer channels: ${finding.channels.join(', ') || 'none: the foot stage solves the leg between the pelvis and the foot'}`,
    ...candidateLines('   candidates that pose or place the part (the list does not say which one did):', finding.candidates.filter(candidate => candidate.direct)),
    ...candidateLines('   candidates that move what the part hangs from:', finding.candidates.filter(candidate => !candidate.direct)),
  ]
  if (!trace)
    return lines
  const { reading, reference } = trace
  if (!reading)
    return [...lines, `   reading: none; the recording's trace holds no frame within ${READING_SECONDS} s of the mark`]
  const { locomotionMode, gaitWeight, speaking } = reading.state
  lines.push(
    `   state at the mark: locomotion ${locomotionMode === null ? 'not recorded' : MODE_NAMES[locomotionMode] ?? locomotionMode}, gait weight ${gaitWeight?.toFixed(2) ?? 'not recorded'}, ${speaking === null ? 'speaking not recorded' : speaking ? 'speaking' : 'not speaking'}`,
    `   under way before the window: ${trace.underWay.map(event => `${event.text} since ${seconds(event.t)}`).join('; ') || 'nothing the trace records'}`,
    `   events from ${seconds(reading.from)} to ${seconds(reading.to)}:${trace.events.length ? '' : ' none'}`,
    ...trace.events.map(event => `     ${seconds(event.t).padStart(9)}  ${event.text}`),
    `   reading from ${seconds(reading.from)} to ${seconds(reading.to)}; columns: at the mark, range, range of the fast part, peak speed per second${reference ? ', then the same four of the reference recording' : ''}`,
    ...readingLines(reading, reference),
  )
  if (trace.realism) {
    lines.push(
      `   realism features of the part against people (class ${trace.realism.class}), over the ${WINDOW_SECONDS} s ${trace.realism.windows.length === 1 ? 'window' : 'windows'} from ${trace.realism.windows.map(seconds).join(' and ')}:`,
      ...trace.realism.rows.map(row => `     ${row.id.padEnd(19)} ${row.value.toFixed(3)} ${row.unit}; people ${row.p5.toFixed(3)} to ${row.p95.toFixed(3)} (P5 to P95); ${row.z >= 0 ? '+' : ''}${row.z.toFixed(1)} SD from their mean`),
    )
  }
  return lines
}

/** What the caller read around the findings, each as a line or lines to print. */
export interface FindingsSources {
  /** Where each trace came from, or why it was not read. */
  readonly recording: string
  readonly reference: string
  /** Whether the tracker was read. */
  readonly tracker: string
  /** Readings of the whole recording that already exist for its class, quoted. */
  readonly readings: readonly string[]
}

/** The findings as the command prints them. */
export function formatFindings(result: SceneFindings, sources: FindingsSources): string {
  const { scene, session, findings } = result
  const lines = [
    `FINDINGS ${scene.id}: scenario ${scene.scenario}, rig ${scene.rig.assetSha256.slice(0, 12)}, recording ${scene.recording.commit?.slice(0, 9) ?? 'no commit'}${scene.recording.dirty ? ', dirty' : ''}, seed ${scene.recording.seed ?? 'none'}`,
    `recording trace: ${sources.recording}`,
    `reference trace: ${sources.reference}`,
    `tracker: ${sources.tracker}`,
    ...(sources.readings.length ? ['', 'Readings of the whole recording, quoted from the reports that exist for its class. They are not read at a mark:', ...sources.readings.map(line => `  ${line}`), ''] : []),
  ]
  if (session === null)
    return `${[...lines, `The scene lists no mark${result.unmarked.length ? '' : ', so it has no findings'}.`, ...unmarkedLines(result)].join('\n')}\n`
  lines.push(
    `session ${session}: ${count(findings.length, 'mark')}, worst first${result.takenBack ? `; ${count(result.takenBack, 'mark')} taken back and left out` : ''}`,
    result.replaced.length
      ? `It replaces the ${result.replaced.length === 1 ? 'list' : 'lists'} of ${result.replaced.map(earlier => `${earlier.session} (${count(earlier.marks, 'mark')})`).join(', ')}.`
      : 'It is the scene\'s only session.',
  )
  if (!findings.length) {
    lines.push('Every mark of the session was taken back, so the scene\'s list is empty.')
  }
  else if (findings.some(finding => finding.trace?.reading)) {
    lines.push(
      'How to read a reading:',
      `  It covers ${READING_SECONDS} s before and after the mark. The fast part is what a ${SLOW_SECONDS} s moving average leaves out: all of a motion at 2 Hz, a third of one at 1 Hz.`,
      '  Yaw is to her left, pitch forward, roll to her right. "In the world" is against the way she faces over the window.',
      '  Positions are in the world, along her side (to her left), up and forward. Their range includes how far she travels; their fast part does not.',
      '  The reference recording is read at the same motion time. It need not be in step with the recording, so compare its ranges and speeds before its values at the mark.',
      '  A dash is a reading the trace cannot give: a bone the reference lacks, or a fast part where the trace starts or ends inside the average.',
      '  A reading says how the part moved. It does not say that the motion is the fault the owner saw, and it never says the motion looks natural.',
    )
  }
  else {
    lines.push('No finding below has a reading, because the recording\'s trace was not read or holds no frame at a mark.')
  }
  for (const finding of findings)
    lines.push('', ...findingLines(finding))
  lines.push(...unmarkedLines(result), '', 'This command files nothing. The motion-qa skill says how a finding joins or opens an issue.')
  return `${lines.join('\n')}\n`
}

function unmarkedLines(result: SceneFindings): string[] {
  if (!result.unmarked.length)
    return []
  return [
    '',
    `Open issues of this scenario and rig whose body part ${result.session === null ? 'no session marks' : 'the session does not mark'}. A missing mark closes nothing; a fix review answered "yes" does:`,
    ...result.unmarked.map(issue => `  #${issue.number} ${issue.title} (${issue.url})`),
  ]
}
