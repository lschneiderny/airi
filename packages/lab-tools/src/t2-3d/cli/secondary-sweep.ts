import type { SurfaceSolverRig } from '@proj-airi/qa-tools/t2-3d/contact/surface-cause'
import type { SurfaceAnalysis } from '@proj-airi/qa-tools/t2-3d/contact/surface-mmd'

import type { Motion3dCliContext } from '../../../bin/motion3d'
import type { SweepCounts, SweepEvent } from '../secondary-sweep/census'
import type { SweepSubstep } from '../secondary-sweep/sweep-tracer'
import type { TargetItem, TargetReading } from '../secondary-sweep/target'

import process from 'node:process'

import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { parseArgs } from 'node:util'

import { errorMessageFrom } from '@moeru/std'
import { readGitStateFromRepo } from '@proj-airi/qa-tools/evidence/run'
import { SolverCauseJudge } from '@proj-airi/qa-tools/t2-3d/contact/surface-cause'
import { analyseSurfaceModel } from '@proj-airi/qa-tools/t2-3d/contact/surface-mmd'
import { performerSha256 } from '@proj-airi/qa-tools/t2-3d/performer-digest'
import { parsePoseRecording } from '@proj-airi/qa-tools/t2-3d/pose-recording'
import { Motion3dUsageError, RUN_RECIPE_OPTIONS, runRecipeFrom } from '@proj-airi/qa-tools/t2-3d/runner/recipe'
import { runMotion3dScenario } from '@proj-airi/qa-tools/t2-3d/runner/run'
import { loadSecondarySource, SimulatedRotationDigest } from '@proj-airi/qa-tools/t2-3d/secondary/mmd'

import { attachRunSolver, nativeRecipeArguments } from '../secondary-gap/native-run'
import { SweepCensus } from '../secondary-sweep/census'
import { SweepTracer } from '../secondary-sweep/sweep-tracer'
import { judgeSweep, readTarget } from '../secondary-sweep/target'

export const usage = 'Usage: lab:motion3d secondary-sweep --native <run dir> [--onset <partA>,<partB>,<scored seconds> ...] [--cause <onset cause>] [--model <pmx>] [--before <frames>] [--after <frames>] [--out <report.json>]'
const DEFAULT_OUT = '.temp/secondary-sweep/report.json'
const REPORT_KIND = 'motion3d-secondary-sweep'
const REPORT_VERSION = 1
/** The scored frame rate of `qa:motion3d run`. */
const HZ = 60

type Vec3 = [number, number, number]

interface OnsetRequest { readonly a: string, readonly b: string, readonly from: number }

/** The parts of a native secondary report the sweep reads. */
interface NativeReport {
  readonly recipe: { readonly warmupSeconds: number }
  readonly digests: { readonly performer: string, readonly simulatedRotations: string }
  readonly rig: { readonly assetSha256: string }
  readonly surface: { readonly contact: { readonly cases: readonly NativeCase[] } }
}
interface NativeInterval {
  readonly from: number
  readonly to: number
  readonly peakDepth: number
  readonly onset: { readonly triangles: readonly [number, number], readonly point: Vec3, readonly cause: { readonly cause: string, readonly evidence: Record<string, number> } }
}
interface NativeCase {
  readonly check: string
  readonly a: { readonly part: string }
  readonly b: { readonly part: string }
  readonly intervals: readonly NativeInterval[]
}

interface Options {
  readonly native: string
  readonly model: string
  readonly recipeArgs: string[]
  readonly recipe: ReturnType<typeof runRecipeFrom>
  readonly onsets: readonly OnsetRequest[]
  readonly cause: string
  readonly before: number
  readonly after: number
  readonly out: string
}

function parseOnset(text: string): OnsetRequest {
  const [a, b, from] = text.split(',')
  if (!a || !b || from === undefined || !Number.isFinite(Number(from)))
    throw new Motion3dUsageError(`--onset ${text}: expected <partA>,<partB>,<scored seconds>`)
  return { a, b, from: Number(from) }
}

function count(text: string | undefined, fallback: number, name: string): number {
  const value = Number(text ?? fallback)
  if (!Number.isSafeInteger(value) || value < 0)
    throw new Motion3dUsageError(`--${name} must be a whole number of frames`)
  return value
}

/**
 * `lab:motion3d secondary-sweep`: checks whether the secondary solver missed contacts between the instants it tests.
 * It reruns a native `qa:motion3d run --secondary-report` recipe with the shipped solver, checks the rerun against the
 * report's digests, and through every substep sweeps each sample against each candidate collider and each contact pair
 * along their relative straight paths. It counts missed candidates (pairs the broad phase dropped that touched) apart
 * from missed times of contact (tested pairs clear at both instants that met between them), and follows each crossing
 * the report judged `between-updates` (or `--cause`, or each `--onset`) through its window. Exit 0 when the rerun
 * matches the native run, 1 when it does not, 2 on a usage error. A diagnostic, not a gate.
 */
export async function secondarySweepMotion3d(args: string[], context: Motion3dCliContext): Promise<number> {
  let options: Options
  try {
    const { values } = parseArgs({
      args,
      options: { native: { type: 'string' }, onset: { type: 'string', multiple: true }, cause: { type: 'string' }, model: { type: 'string' }, before: { type: 'string' }, after: { type: 'string' }, out: { type: 'string' } },
      strict: true,
      allowPositionals: false,
    })
    if (!values.native)
      throw new Motion3dUsageError('--native <run dir> is required')
    const native = resolve(context.cwd, values.native)
    const run = JSON.parse(await readFile(join(native, 'run.json'), 'utf8')) as { command: string[] }
    const { recipe: recipeArgs, model: nativeModel } = nativeRecipeArguments(run.command)
    const model = values.model ?? nativeModel
    if (!model)
      throw new Motion3dUsageError('--model <pmx> is required when the native command names none')
    const { values: recipeValues } = parseArgs({ args: recipeArgs, options: RUN_RECIPE_OPTIONS, strict: true, allowPositionals: false })
    options = {
      native,
      model: resolve(context.cwd, model),
      recipeArgs,
      recipe: runRecipeFrom(recipeValues),
      onsets: (values.onset ?? []).map(parseOnset),
      cause: values.cause ?? 'between-updates',
      before: count(values.before, 2, 'before'),
      after: count(values.after, 2, 'after'),
      out: resolve(context.cwd, values.out ?? resolve(context.repoRoot, DEFAULT_OUT)),
    }
  }
  catch (error) {
    if (!(error instanceof Motion3dUsageError) && !(error instanceof TypeError))
      throw error
    console.error(`lab:motion3d secondary-sweep: ${errorMessageFrom(error) ?? 'invalid arguments'}\n${usage}`)
    return 2
  }
  try {
    return await sweep(options, context)
  }
  catch (error) {
    if (context.signal.aborted)
      return 130
    if (error instanceof Motion3dUsageError) {
      console.error(`lab:motion3d secondary-sweep: ${error.message}`)
      return 2
    }
    throw error
  }
}

/** The crossings to follow: each `--onset`, or else every interval whose onset the report gave `cause`. */
function selectCrossings(report: NativeReport, options: Options): { c: NativeCase, interval: NativeInterval }[] {
  const all = report.surface.contact.cases.flatMap(c => c.intervals.map(interval => ({ c, interval })))
  if (!options.onsets.length)
    return all.filter(({ interval }) => interval.onset.cause.cause === options.cause)
  return options.onsets.map((request) => {
    const found = all.find(({ c, interval }) => c.a.part === request.a && c.b.part === request.b && Math.abs(interval.from - request.from) < 0.5 / HZ)
    if (!found)
      throw new Motion3dUsageError(`the native report has no ${request.a} / ${request.b} crossing starting at ${request.from} s`)
    return found
  })
}

/** The traced items of one crossing: each sample of the cloth triangle with each candidate entry on the crossed part, or each pair of samples of two cloths that may touch. */
function itemsOf(analysis: SurfaceAnalysis, rig: SurfaceSolverRig, judge: SolverCauseJudge, c: NativeCase, interval: NativeInterval): TargetItem[] {
  const { parts } = analysis
  const partOf = (name: string) => {
    const part = parts.parts.find(candidate => candidate.name === name)
    if (!part)
      throw new Motion3dUsageError(`the model has no surface part ${name}`)
    return part
  }
  const tested = (original: number) => {
    const t = parts.original.indexOf(original)
    if (t < 0)
      throw new Error(`triangle ${original} is not under test`)
    return t
  }
  const a = partOf(c.a.part)
  const b = partOf(c.b.part)
  const [triangleA, triangleB] = [tested(interval.onset.triangles[0]), tested(interval.onset.triangles[1])]
  const { samples } = rig
  if (a.simulated && b.simulated) {
    // As the cause judge and the solver pair samples.
    const touch = (s: number, t: number) => samples.carrier[s] < 0 && samples.carrier[t] < 0 && samples.group[s] !== samples.group[t]
      && (samples.collisionGroups[s] & samples.collisionMask[t]) === samples.collisionGroups[s]
      && (samples.collisionGroups[t] & samples.collisionMask[s]) === samples.collisionGroups[t]
    const second = judge.samplesOf(triangleB)
    return judge.samplesOf(triangleA).flatMap(s => second.filter(t => touch(s, t)).map((t) => {
      const [i, j] = samples.radius[t] > samples.radius[s] || (samples.radius[t] === samples.radius[s] && t < s) ? [t, s] : [s, t]
      const drawn = Math.hypot(samples.rest[i * 3] - samples.rest[j * 3], samples.rest[i * 3 + 1] - samples.rest[j * 3 + 1], samples.rest[i * 3 + 2] - samples.rest[j * 3 + 2])
      return { kind: 'pair' as const, sample: i, other: j, keep: Math.min(drawn, samples.radius[i] + samples.radius[j]) }
    }))
  }
  if (!a.simulated && !b.simulated)
    throw new Motion3dUsageError('the sweep follows crossings with a simulated surface')
  const [clothTriangle, body] = a.simulated ? [triangleA, b] : [triangleB, a]
  const colliders = new Set(judge.collidersOf(body.name))
  return judge.samplesOf(clothTriangle).flatMap(sample => Array.from({ length: samples.candidateCount[sample] }, (_, k) => samples.candidateStart[sample] + k)
    .filter(entry => colliders.has(samples.candidates[entry]))
    .map(entry => ({ kind: 'collider' as const, sample, entry, collider: samples.candidates[entry] })))
}

/**
 * Every crossing of the native report, any cause, with the samples that carry its simulated triangles: an event on one
 * of them in the update before the crossing's first frame or in that frame's own could have let it start.
 */
function crossingSamples(analysis: SurfaceAnalysis, judge: SolverCauseJudge, report: NativeReport, warmupFrames: number) {
  const { parts } = analysis
  const simulated = new Map(parts.parts.map(part => [part.name, part.simulated]))
  return report.surface.contact.cases.flatMap(c => c.intervals.map((interval) => {
    const sides = [[c.a.part, interval.onset.triangles[0]], [c.b.part, interval.onset.triangles[1]]] as const
    const samples = new Set(sides.flatMap(([part, triangle]) => {
      const tested = parts.original.indexOf(triangle)
      return simulated.get(part) && tested >= 0 ? judge.samplesOf(tested) : []
    }))
    return { check: c.check, a: c.a.part, b: c.b.part, from: interval.from, peakDepth: interval.peakDepth, cause: interval.onset.cause.cause, onsetFrame: warmupFrames + Math.round(interval.from * HZ), samples }
  }))
}

function quantile(values: readonly number[], q: number): number | null {
  if (!values.length)
    return null
  const sorted = [...values].sort((x, y) => x - y)
  return sorted[Math.min(sorted.length - 1, Math.ceil(q * sorted.length) - 1)]
}

/** Counts with the per-substep lists reduced to mean, p95 and largest. */
function summarizeCounts(counts: SweepCounts) {
  const { sweepsPerSubstep, sweepMsPerSubstep, ...rest } = counts
  const stats = (values: readonly number[]) => ({ mean: values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null, p95: quantile(values, 0.95), max: values.length ? Math.max(...values) : null })
  return { ...rest, sweepsPerSubstep: stats(sweepsPerSubstep), sweepMsPerSubstep: stats(sweepMsPerSubstep) }
}

async function sweep(options: Options, context: Motion3dCliContext): Promise<number> {
  const { native, model, recipe, before, after } = options
  const report = JSON.parse(await readFile(join(native, 'secondary-report.json'), 'utf8')) as NativeReport
  const analysis = await analyseSurfaceModel(model, 'secondary')
  const { solverRig } = analysis
  if (!solverRig)
    throw new Error('the surface analysis read no secondary solver tables')
  const judge = new SolverCauseJudge(analysis.parts, solverRig)
  const warmupFrames = Math.round(recipe.warmupSeconds * HZ)
  const targets = selectCrossings(report, options).map(({ c, interval }) => {
    const onsetFrame = warmupFrames + Math.round(interval.from * HZ)
    return { c, interval, onsetFrame, items: itemsOf(analysis, solverRig, judge, c, interval), readings: [] as TargetReading[] }
  })
  const inWindow = (update: number) => targets.filter(target => update >= target.onsetFrame - before && update <= target.onsetFrame + after)

  const crossingsBySample = crossingSamples(analysis, judge, report, warmupFrames)
  const preceding: { event: SweepEvent, crossing: Omit<ReturnType<typeof crossingSamples>[number], 'samples'> }[] = []
  const onEvent = (event: SweepEvent) => {
    for (const { samples, ...crossing } of crossingsBySample) {
      if (event.update >= crossing.onsetFrame - 1 && event.update <= crossing.onsetFrame && (samples.has(event.sample) || (event.collider === null && samples.has(event.other))))
        preceding.push({ event, crossing })
    }
  }
  const digest = new SimulatedRotationDigest(await loadSecondarySource(model, 'secondary'))
  let tracer: SweepTracer | null = null
  let census: SweepCensus | null = null
  const restore = attachRunSolver((instance) => {
    const traced = new SweepTracer(instance)
    census = new SweepCensus(instance.rig, update => update < warmupFrames ? 'warmup' : 'scored', update => inWindow(update).length > 0, onEvent)
    traced.listen(census.onSubstep)
    traced.listen((substep: SweepSubstep) => {
      for (const target of inWindow(substep.update))
        target.readings.push(readTarget(substep, target.items))
    })
    tracer = traced
  })
  const unmatchedUpdates: number[] = []
  const git = readGitStateFromRepo(context.repoRoot)
  let result
  try {
    result = await runMotion3dScenario({
      ...recipe,
      model,
      git,
      signal: context.signal,
      solver: 'secondary',
      recordPose: true,
      onFrame: (frame, mesh) => {
        digest.onFrame(frame, mesh)
        const active = tracer as SweepTracer | null
        if (active && active.updates !== frame + 1)
          unmatchedUpdates.push(frame)
      },
    })
  }
  finally {
    restore()
    ;(tracer as SweepTracer | null)?.detach()
  }
  const done = census as SweepCensus | null
  if (!result.pose || !done)
    throw new Error('the rerun recorded no pose or ran no secondary solver')
  const performer = performerSha256(parsePoseRecording(result.pose.header, result.pose.data))
  const simulatedRotations = digest.digest()
  const checks = {
    performer: performer === report.digests.performer,
    simulatedRotations: simulatedRotations === report.digests.simulatedRotations,
    asset: result.trace.rig.assetSha256 === report.rig.assetSha256,
    oneUpdatePerFrame: unmatchedUpdates.length === 0,
  }
  const crossings = targets.map(({ c, interval, onsetFrame, items, readings }) => ({
    check: c.check,
    a: c.a.part,
    b: c.b.part,
    native: { from: interval.from, to: interval.to, peakDepth: interval.peakDepth, triangles: interval.onset.triangles, cause: interval.onset.cause },
    onsetFrame,
    items,
    verdict: judgeSweep(readings.filter(reading => reading.update <= onsetFrame), items),
    afterOnset: judgeSweep(readings.filter(reading => reading.update > onsetFrame), items),
    readings,
  }))
  const out = {
    kind: REPORT_KIND,
    version: REPORT_VERSION,
    run: { revision: git.gitSha, dirty: git.dirty, command: ['lab:motion3d', 'secondary-sweep', ...process.argv.slice(3)], native, recipe: options.recipeArgs, assetSha256: result.trace.rig.assetSha256 ?? null },
    units: 'model units in the solver frame; clearance is distance to the body surface less sample radius plus rest allowance, or for a sample pair their distance less the distance they keep; negative in contact',
    window: { before, after },
    digests: { performer, simulatedRotations },
    checks,
    census: Object.fromEntries([...done.buckets].map(([name, counts]) => [name, summarizeCounts(counts)])),
    events: { counts: done.eventCounts, depths: Object.fromEntries(done.depths), precedingCrossings: preceding, kept: done.events },
    crossings,
  }
  await mkdir(dirname(options.out), { recursive: true })
  await writeFile(options.out, `${JSON.stringify(out, null, 2)}\n`)
  console.info(`lab:motion3d secondary-sweep: wrote ${options.out}`)
  for (const [name, counts] of done.buckets)
    console.info(`  ${name}: ${counts.substeps} substeps; collider tested ${counts.collider.tested}, caught ${counts.collider.caught} (${counts.collider.caughtUnmoved} unmoved), unread ${counts.collider.unread}, swept ${counts.collider.swept}, missed impacts ${counts.collider.missedImpact}, missed candidates ${counts.collider.missedCandidate}, missed after collisions ${counts.collider.missedAfterCollisions}; pairs tested ${counts.pair.tested}, missed ${counts.pair.missedImpact}; sampled check ${counts.checked} (${counts.checkedDips} dips, ${counts.selectiveMissed} missed by the selective sweep)`)
  for (const [name, depths] of done.depths) {
    for (const [kind, depth] of Object.entries(depths))
      console.info(`  ${name} ${kind}: ${depth.count}, ${depth.pastHalf} past half the reach, deepest ${depth.deepest.toPrecision(3)} (${(depth.deepestShare * 100).toFixed(1)}% of reach)`)
  }
  console.info(`  events in the update before or at a reported crossing's first frame, on its samples: ${preceding.length}`)
  for (const crossing of crossings)
    console.info(`  ${crossing.a} / ${crossing.b} at ${crossing.native.from} s (${crossing.native.cause.cause}): ${crossing.verdict.verdict} (${crossing.verdict.reason}); after onset ${crossing.afterOnset.verdict}`)
  const failed = Object.entries(checks).filter(([, ok]) => !ok)
  console.info(failed.length ? `  CHECKS FAILED: ${failed.map(([key]) => key).join(', ')}` : '  checks: rerun performer, simulated rotations and asset match the native report; one update per frame')
  return failed.length ? 1 : 0
}
