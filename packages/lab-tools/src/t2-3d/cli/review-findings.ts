import type { DecodedMotionTrace } from '@proj-airi/qa-tools/t2-3d/read-trace'

import type { Motion3dCliContext } from '../../../bin/motion3d'
import type { KnownIssue, RealismInput } from '../review/findings'
import type { Scene, StoredScene } from '../review/store'

import process from 'node:process'

import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { parseArgs, promisify } from 'node:util'

import { errorMessageFrom } from '@moeru/std'
import { readTrace } from '@proj-airi/qa-tools/t2-3d/read-trace'

import * as v from 'valibot'

import { poseFromTrace } from '../realism/body-pose'
import { featureWindows } from '../realism/features'
import { readRealism } from '../realism/model'
import { loadRun } from '../reports/report'
import { walkFormReport, walkHeadLines } from '../reports/walk-form'
import { formatFindings, sceneFindings, traceMismatch } from '../review/findings'
import { FolderReviewStore, REVIEW_DIRECTORY } from '../review/folder-store'
import { readWalkPitch } from '../walk-pitch/fit'
import { readRealismModel, realismClassOf } from './realism'
import { walkPitchLines } from './walk-pitch'

export const REVIEW_FINDINGS_USAGE = 'lab:motion3d review findings <scene id> [--store <motion-review or QA store directory>] [--run <run directory>] [--reference <run directory>]'

/** The fork's tracker, as `docs/agents/issue-tracker.md` names it. The command reads it and files nothing. */
const TRACKER = 'lschneiderny/airi'

const issuesSchema = v.array(v.object({ number: v.number(), title: v.string(), url: v.string(), body: v.string() }))

class FindingsUsageError extends Error {}

function readArguments(args: readonly string[]) {
  try {
    const { values, positionals } = parseArgs({ args: [...args], allowPositionals: true, strict: true, options: { store: { type: 'string' }, run: { type: 'string' }, reference: { type: 'string' } } })
    if (positionals.length > 1)
      throw new Error('one scene id is expected')
    return { id: positionals.at(0), ...values }
  }
  catch (error) {
    throw new FindingsUsageError(errorMessageFrom(error) ?? 'the arguments cannot be read')
  }
}

const describeRun = (side: Scene['recording']) => `${side.commit?.slice(0, 9) ?? 'no commit'}${side.dirty ? ', dirty' : ''}, seed ${side.seed ?? 'none'}`

function sceneList(scenes: readonly StoredScene[]): string[] {
  return scenes.map(({ scene, marks }) => {
    const sessions = new Set(marks.map(mark => mark.session)).size
    return `  ${scene.id}: scenario ${scene.scenario}, rig ${scene.rig.assetSha256.slice(0, 12)}, recording ${describeRun(scene.recording)}, ${marks.length} ${marks.length === 1 ? 'mark' : 'marks'} in ${sessions} ${sessions === 1 ? 'session' : 'sessions'}`
  })
}

/**
 * The trace of one side of a scene, from the run directory the scene names or the one given in its place. A scene made
 * on another machine names a directory this one may not have, and a directory can be run again: either way the side
 * has no trace, and `source` says why.
 */
async function sideTrace(scene: Scene, side: 'recording' | 'reference', given: string | undefined): Promise<{ dir: string, trace: DecodedMotionTrace | null, source: string }> {
  const named = scene[side]
  if (!named)
    return { dir: '', trace: null, source: 'none: the scene has no reference recording' }
  const dir = given ?? named.run
  const path = join(dir, 'trace.json')
  const retry = `pass its run directory with --${side === 'recording' ? 'run' : 'reference'}`
  if (!existsSync(path))
    return { dir, trace: null, source: `none: ${path} does not exist here. ${given ? 'That is the directory given.' : `The scene names the run directory of the machine that made it; where a run of ${describeRun(named)} exists, ${retry}.`}` }
  try {
    const trace = await readTrace(path)
    const mismatch = traceMismatch(scene, side, trace.trace)
    return mismatch
      ? { dir, trace: null, source: `none: ${dir} does not hold the scene's ${side} of ${describeRun(named)}: ${mismatch}. Where that run exists, ${retry}.` }
      : { dir, trace, source: path }
  }
  catch (error) {
    return { dir, trace: null, source: `none: ${path} cannot be read: ${errorMessageFrom(error) ?? 'unknown error'}` }
  }
}

/** The readings of the whole recording that already exist for its class, quoted and not judged again. */
async function sceneReadings(dir: string, input: DecodedMotionTrace, context: Motion3dCliContext): Promise<{ lines: string[], realism: RealismInput | null }> {
  const lines: string[] = []
  const attempt = async (name: string, read: () => Promise<void> | void) => {
    try {
      await read()
    }
    catch (error) {
      lines.push(`${name}: not read: ${errorMessageFrom(error) ?? 'unknown error'}`)
    }
  }
  if (input.trace.source.scenario.class === 'walk') {
    await attempt('walk-form', async () => {
      const report = walkFormReport(await loadRun(dir))
      lines.push(
        `walk-form version ${report.version}: ${report.verdict}. Its rules and bars: pnpm lab:motion3d report walk-form <run directory>`,
        ...report.requirements.map(line => `  ${line.status} ${line.id}: ${line.value}`),
        `the head with each step, over ${report.detail.head.strides} strides:`,
        ...walkHeadLines(report.detail.head),
      )
    })
    await attempt('walk-pitch', () => {
      const reading = readWalkPitch(input)
      lines.push(`walk-pitch, the pitch with each step over ${reading.strides} strides, beside the fit of the capture walks:`, ...walkPitchLines(reading).map(line => `  ${line}`))
    })
  }
  let realism: RealismInput | null = null
  await attempt('realism', async () => {
    const found = realismClassOf(await readRealismModel(join(context.repoRoot, 'packages/lab-tools/fixtures/motion3d/realism-v2.json')), input)
    if (!found) {
      lines.push(`realism: no human model covers the class ${input.trace.source.scenario.class}`)
      return
    }
    const windows = featureWindows(poseFromTrace(input))
    const { groups } = readRealism(found.model, windows)
    realism = { ...found, windows }
    lines.push(`realism against human ${found.class}, ${windows.length} windows: ${(['amount', 'manner'] as const).map(group => `${group} ${groups[group].frechet.toFixed(2)}${groups[group].ratio === null ? '' : `, ${groups[group].ratio.toFixed(2)} times the median held-out human take`}`).join('; ')}`)
  })
  return { lines, realism }
}

async function openIssues(signal: AbortSignal): Promise<KnownIssue[]> {
  const { stdout } = await promisify(execFile)('gh', ['issue', 'list', '-R', TRACKER, '--state', 'open', '--limit', '1000', '--json', 'number,title,url,body'], { signal, maxBuffer: 64 * 1024 * 1024 })
  return v.parse(issuesSchema, JSON.parse(stdout))
}

/**
 * `review findings`: a scene's worst-first list as findings. Each mark of the latest session is printed with the
 * generators that can move its body part, the open issue for that part, and what the recording's trace reads around
 * it. It writes no file and files no issue. A scene without marks, a recording without a trace and a tracker that
 * cannot be read are each said and are no failure: the marks still print. Exits 2 on wrong arguments or an unknown
 * scene, with the store's scenes listed.
 */
export async function reviewFindingsMotion3d(args: readonly string[], context: Motion3dCliContext): Promise<number> {
  try {
    const given = readArguments(args)
    const storeDirectory = resolve(context.cwd, given.store ?? process.env.AIRI_QA_STORE ?? join(context.repoRoot, '.temp/qa', REVIEW_DIRECTORY))
    const scenes = await new FolderReviewStore([storeDirectory]).scenes()
    const stored = scenes.find(candidate => candidate.scene.id === given.id)
    if (!stored)
      throw new FindingsUsageError([given.id ? `no scene ${given.id} in ${storeDirectory}` : 'a scene id is required', scenes.length ? `The scenes of ${storeDirectory}:` : `${storeDirectory} holds no scene.`, ...sceneList(scenes)].join('\n'))
    const { scene } = stored

    const recording = await sideTrace(scene, 'recording', given.run && resolve(context.cwd, given.run))
    const reference = await sideTrace(scene, 'reference', given.reference && resolve(context.cwd, given.reference))
    const readings = recording.trace ? await sceneReadings(recording.dir, recording.trace, context) : { lines: [], realism: null }
    context.signal.throwIfAborted()

    let issues: KnownIssue[] | null = null
    let tracker: string
    try {
      issues = await openIssues(context.signal)
      tracker = `${issues.length} open issues of ${TRACKER} read`
    }
    catch (error) {
      context.signal.throwIfAborted()
      tracker = `not read, so no issue is looked up: ${errorMessageFrom(error) ?? 'gh failed'}`
    }

    const result = sceneFindings({ stored, recording: recording.trace, reference: reference.trace, realism: readings.realism, issues })
    process.stdout.write(formatFindings(result, { recording: recording.source, reference: reference.source, tracker, readings: readings.lines }))
    return 0
  }
  catch (error) {
    if (context.signal.aborted)
      return 130
    console.error(`lab:motion3d review findings: ${errorMessageFrom(error) ?? 'failed'}${error instanceof FindingsUsageError ? `\nUsage: ${REVIEW_FINDINGS_USAGE}` : ''}`)
    return error instanceof FindingsUsageError ? 2 : 1
  }
}
