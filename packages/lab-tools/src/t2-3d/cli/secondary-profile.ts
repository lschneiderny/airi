import type { Motion3dCliContext } from '../../../bin/motion3d'
import type { ProfileChecks, TimedReplay } from '../secondary-profile/report'

import os from 'node:os'
import process from 'node:process'

import { createHash } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { parseArgs } from 'node:util'

import { errorMessageFrom } from '@moeru/std'
import { SecondarySolver } from '@proj-airi/motion-driver-humanoid/secondary-solver'
import { readGitStateFromRepo } from '@proj-airi/qa-tools/evidence/run'
import { loadHeadlessMMD } from '@proj-airi/qa-tools/t2-3d/runner/loader'
import { Motion3dUsageError, RUN_RECIPE_OPTIONS, runRecipeArguments, runRecipeFrom } from '@proj-airi/qa-tools/t2-3d/runner/recipe'
import { runMotion3dScenario } from '@proj-airi/qa-tools/t2-3d/runner/run'
import { readMMDSecondaryRig } from '@proj-airi/stage-ui-mmd/composables/mmd/secondary'

import { captureSolver } from '../secondary-profile/instrument'
import { countWork, inputDigest, outputDigest, replayCapture } from '../secondary-profile/replay'
import { buildProfileReport, particleGroups, rawTimings } from '../secondary-profile/report'
import { SOLVER_METHODS } from '../solver-internals'

export const usage = 'Usage: lab:motion3d secondary-profile --model <pmx> --scenario <id> [--seed <n>] [--seconds <s>] [--warmup <s>] [<recipe knobs>] [--repeats <n>] [--out <report.json>]'
const DEFAULT_OUT = '.temp/secondary-profile/report.json'
const DEFAULT_REPEATS = 5

/** One `performance.now()` read, nanoseconds, from a tight loop in this process. */
function clockReadNs(): number {
  const reads = 1_000_000
  let sink = 0
  const start = performance.now()
  for (let k = 0; k < reads; k++)
    sink += performance.now()
  const elapsed = performance.now() - start
  return sink > 0 ? elapsed * 1e6 / reads : Number.NaN
}

function machine() {
  const cpus = os.cpus()
  return { cpu: cpus[0]?.model ?? null, cores: cpus.length, memoryGb: Math.round(os.totalmem() / 2 ** 30), platform: process.platform, arch: process.arch, node: process.version }
}

const load = () => os.loadavg().map(value => Number(value.toFixed(2)))

function digestOf(...parts: (Uint8Array | string)[]): string {
  const hash = createHash('sha256')
  parts.forEach(part => hash.update(part))
  return hash.digest('hex')
}

const sameArrays = <T>(a: readonly T[], b: readonly T[]) => a.length === b.length && a.every((value, k) => value === b[k])

/**
 * `lab:motion3d secondary-profile`: where the secondary solver spends an update on an imported rig, and what measuring
 * that costs. It runs the scenario twice through the product body, once plain and once with every stage timed, and
 * checks that both runs pose the character identically. It then replays the captured solver calls into fresh solvers,
 * alternately plain and timed, and writes the report and its raw timings. Exit 0 when every equality check holds, 1
 * when one fails, 2 on a usage error, 130 on interrupt.
 */
export async function secondaryProfileMotion3d(args: string[], context: Motion3dCliContext): Promise<number> {
  let options
  try {
    const { values } = parseArgs({
      args,
      options: { ...RUN_RECIPE_OPTIONS, model: { type: 'string' }, repeats: { type: 'string' }, out: { type: 'string' } },
      strict: true,
      allowPositionals: false,
    })
    const model = values.model ?? process.env.AIRI_QA_MMD_MODEL
    if (!model)
      throw new Motion3dUsageError('--model <pmx> is required when AIRI_QA_MMD_MODEL is unset')
    if (!values.scenario)
      throw new Motion3dUsageError('--scenario is required')
    const repeats = Number(values.repeats ?? DEFAULT_REPEATS)
    if (!Number.isSafeInteger(repeats) || repeats < 2)
      throw new Motion3dUsageError('--repeats must be an integer of at least 2')
    options = { recipe: runRecipeFrom(values), model: resolve(context.cwd, model), repeats, out: resolve(context.cwd, values.out ?? resolve(context.repoRoot, DEFAULT_OUT)) }
  }
  catch (error) {
    console.error(`lab:motion3d secondary-profile: ${errorMessageFrom(error) ?? 'invalid arguments'}\n${usage}`)
    return 2
  }
  try {
    return await profile(options, context)
  }
  catch (error) {
    if (context.signal.aborted)
      return 130
    throw error
  }
}

async function profile(options: { recipe: ReturnType<typeof runRecipeFrom>, model: string, repeats: number, out: string }, context: Motion3dCliContext): Promise<number> {
  const { recipe, model, repeats, out } = options
  const shipped = SOLVER_METHODS.map(method => Reflect.get(SecondarySolver.prototype, method))
  const git = readGitStateFromRepo(context.repoRoot)
  const loadAt: Record<string, number[]> = { start: load() }

  const live = async (instrument: boolean) => {
    const started = performance.now()
    const captured = await captureSolver(() => runMotion3dScenario({ ...recipe, model, git, signal: context.signal, solver: 'secondary', recordPose: true }), outputDigest, inputDigest, { instrument })
    const { trace, pose } = captured.result
    return {
      ...captured,
      wallMs: performance.now() - started,
      traceDigest: digestOf(JSON.stringify({ rot: trace.rot, root: trace.root, channels: trace.channels, events: trace.events })),
      poseDigest: pose ? digestOf(JSON.stringify(pose.header), pose.data) : null,
      assetSha256: trace.rig.assetSha256 ?? null,
    }
  }
  console.info(`secondary-profile: ${recipe.scenario.id} seed ${recipe.seed}, ${recipe.warmupSeconds} s warm-up and ${recipe.seconds} s, live run without the profiler`)
  const plain = await live(false)
  loadAt.afterPlainRun = load()
  console.info(`  ${plain.capture.substeps.length} solver updates; live run with every stage timed`)
  const timedLive = await live(true)
  loadAt.afterTimedRun = load()
  const liveChecks = {
    inputsMatch: sameArrays(plain.capture.inputDigests, timedLive.capture.inputDigests),
    outputsMatch: sameArrays(plain.capture.outputs, timedLive.capture.outputs),
    substepsMatch: sameArrays(plain.capture.substeps, timedLive.capture.substeps),
    traceMatches: plain.traceDigest === timedLive.traceDigest,
    poseRecordingMatches: plain.poseDigest !== null && plain.poseDigest === timedLive.poseDigest,
    everyUpdateProfiled: timedLive.profile?.updates.length === timedLive.capture.substeps.length,
  }
  const { capture } = plain

  const clockNs = clockReadNs()
  const matches = (result: { outputs: string[], substeps: number[] }) => sameArrays(result.outputs, capture.outputs) && sameArrays(result.substeps, capture.substeps)
  console.info('  replays: one of each side to warm up, then alternating')
  const warmup: TimedReplay[] = [{ side: 'off', result: replayCapture(capture) }, { side: 'on', result: replayCapture(capture, { profile: true }) }]
  const timed: TimedReplay[] = []
  for (let r = 0; r < repeats; r++) {
    context.signal.throwIfAborted()
    // ABBA order, so a drift in the machine's speed falls on both sides alike.
    for (const side of r % 2 === 0 ? ['off', 'on'] as const : ['on', 'off'] as const)
      timed.push({ side, result: replayCapture(capture, { profile: side === 'on' }) })
  }
  loadAt.afterReplays = load()
  const work = countWork(capture)

  // Labels: the bones each joint group swings, from the reader's own tables for this model.
  const loaded = await loadHeadlessMMD(model, 'secondary')
  const groupLabels = new Map<number, string>()
  let tablesMatch = false
  try {
    const tables = readMMDSecondaryRig(loaded.mmd.pmx)
    tablesMatch = tables.rig.samples.group.every((group, s) => group === capture.rig.samples.group[s]) && tables.rig.segments.count === capture.rig.segments.count
    if (tablesMatch) {
      const particle = particleGroups(capture.rig)
      const names = new Map<number, string[]>()
      for (let s = 0; s < capture.rig.segments.count; s++) {
        const group = particle[capture.rig.segments.to[s]]
        names.set(group, [...names.get(group) ?? [], loaded.mmd.pmx.bones[tables.segmentBone[s]]?.name ?? `bone ${tables.segmentBone[s]}`])
      }
      names.forEach((list, group) => groupLabels.set(group, list.length > 1 ? `${list[0]} (+${list.length - 1} bones)` : list[0]))
    }
  }
  finally {
    loaded.dispose()
  }
  const fresh = new SecondarySolver(capture.rig)
  const checks: ProfileChecks & Record<string, unknown> = {
    replayMatchesLive: matches(warmup[0].result),
    timedReplaysMatch: [...warmup, ...timed].every(entry => matches(entry.result)),
    countsReplayMatches: sameArrays(work.outputs, capture.outputs),
    solverRestored: SOLVER_METHODS.every((method, k) => Reflect.get(SecondarySolver.prototype, method) === shipped[k]) && SOLVER_METHODS.every(method => !Object.hasOwn(fresh, method)),
    live: liveChecks,
    groupLabelsFromSameTables: tablesMatch,
  }
  const input = { capture, groupLabels, warmup, timed, counts: work.counts, checks, clockReadNs: clockNs }
  const report = {
    ...buildProfileReport(input),
    run: {
      revision: git.gitSha,
      dirty: git.dirty,
      argv: ['pnpm', 'lab:motion3d', 'secondary-profile', `--model=${model}`, ...runRecipeArguments(recipe), `--repeats=${repeats}`],
      modelSha256: plain.assetSha256,
      recipe: { scenario: recipe.scenario.id, seed: recipe.seed, seconds: recipe.seconds, warmupSeconds: recipe.warmupSeconds, hz: 60 },
      liveWallMs: { plain: Math.round(plain.wallMs), timed: Math.round(timedLive.wallMs) },
      machine: machine(),
      loadAverage: loadAt,
      caveats: [
        'Times are wall time on a shared desktop; other processes, CPU frequency scaling and the JIT move them. Compare repeats and the load average before reading a difference.',
        'Replays run the captured solver inputs alone, so the solver\'s caches are warmer than in the app, where the frame also poses the body and renders.',
        'The live timed run is used only to check that the profiler leaves the pose unchanged; its times include the capture\'s copying and are not reported.',
        'For frame rate in the app use the matched benchmark (#336).',
      ],
    },
  }
  await mkdir(dirname(out), { recursive: true })
  await writeFile(out, `${JSON.stringify(report, null, 2)}\n`)
  const rawOut = `${out.replace(/\.json$/, '')}.raw.json`
  await writeFile(rawOut, `${JSON.stringify(rawTimings(input))}\n`)

  const { step, observer, categories } = report
  console.info(`  step without profiler: median total ${step.off.medianTotalMs} ms over ${report.samples.workingUpdates} updates (repeats ${step.off.totalSpreadMs.min}-${step.off.totalSpreadMs.max} ms, cv ${step.off.totalCv}); per update median ${step.off.perUpdate.median} us, p95 ${step.off.perUpdate.p95} us`)
  console.info(`  step with profiler: median total ${step.on.medianTotalMs} ms (repeats ${step.on.totalSpreadMs.min}-${step.on.totalSpreadMs.max} ms); observer overhead ${((observer.overheadShare ?? Number.NaN) * 100).toFixed(1)}%, ${observer.clockReadsPerUpdate} clock reads per update at ${observer.clockReadNs} ns`)
  for (const category of categories)
    console.info(`  ${category.category}: ${category.meanUs} us per update, ${((category.shareOfStep ?? 0) * 100).toFixed(1)}%`)
  const failed = Object.entries({ ...checks, ...liveChecks }).filter(([key, value]) => key !== 'live' && value !== true)
  console.info(failed.length ? `  CHECKS FAILED: ${failed.map(([key]) => key).join(', ')}` : '  checks: live pose, trace and solver outputs match with and without the profiler; every replay matches the live run; solver restored')
  console.info(`report ${out}`)
  console.info(`raw ${rawOut}`)
  return failed.length ? 1 : 0
}
