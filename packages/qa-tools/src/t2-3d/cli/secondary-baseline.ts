import type { Motion3dCliContext } from '../../../bin/motion3d'
import type { ClearanceModel } from '../clearance/results'
import type { Motion3dSecondaryReport } from '../contact/report'
import type { BaselineCaseRecord, BaselineVerdict, NativeInput, ReplayIdentity, ReplayReportInput } from '../secondary-baseline/judge'
import type { SecondaryLimits } from '../secondary-baseline/limits'
import type { BaselineCase, MatrixInputs } from '../secondary-baseline/matrix'

import process from 'node:process'

import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream, createWriteStream, existsSync } from 'node:fs'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { isDeepStrictEqual, parseArgs } from 'node:util'

import { errorMessageFrom } from '@moeru/std'

import { readGitStateFromRepo } from '../../evidence/run'
import { modelsFromList } from '../clearance/results'
import { baselineRuntimeDiff } from '../contact/baseline'
import { SECONDARY_REPORT_FILE } from '../contact/report'
import { performerSha256 } from '../performer-digest'
import { parsePoseRecording, POSE_RECORDING_FILES } from '../pose-recording'
import { judgeNative, judgeRates, judgeRegression, judgeTransitions, overall, pooledShares } from '../secondary-baseline/judge'
import { limitsProblem, SECONDARY_LIMITS } from '../secondary-baseline/limits'
import { BASELINE_RIGS, BASELINE_RUNTIME, baselineCases, nativeArguments, ratesArguments, referenceProblem, transitionArguments, WARMUP_SECONDS } from '../secondary-baseline/matrix'
import { Refusal } from './clearance'
import { REPLAY_SUMMARY_FILE } from './secondary-replay'

const usage = `Usage: qa:motion3d secondary-baseline run --list <rigs.tsv> --out <dir> [--rigs <label,...>] [--stages native,rates,transitions] [--parallel 1-3] [--retry-failed] [--candidate]
       qa:motion3d secondary-baseline judge <dir> [--limits <limits.json>] [--reference <baseline judgement.json>]`

const PLAN_FILE = 'plan.json'
const RECORD_FILE = 'case.json'
const STAGES = ['native', 'rates', 'transitions'] as const
type Stage = typeof STAGES[number]

interface Plan {
  readonly kind: 'motion3d-secondary-baseline-plan'
  readonly version: 1
  /** The harness checkout every case ran in, which must stay clean and unchanged until the matrix is complete. */
  readonly harness: { readonly gitSha: string | null }
  readonly runtime: string
  readonly rigs: readonly { readonly label: string, readonly assetSha256: string }[]
  readonly cases: readonly BaselineCase[]
}

/** One unit of work: a stage of a case, or of a rig for transitions. */
interface Job {
  readonly stage: Stage
  readonly name: string
  readonly dir: string
  readonly args: readonly string[]
}

async function sha256(path: string): Promise<string> {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path))
    hash.update(chunk as Uint8Array)
  return hash.digest('hex')
}

async function readJson<T>(path: string): Promise<T | null> {
  try {
    return JSON.parse(await readFile(path, 'utf8')) as T
  }
  catch {
    return null
  }
}

function jobs(plan: Plan, models: ReadonlyMap<string, ClearanceModel>, out: string, stages: readonly Stage[]): Job[] {
  const list: Job[] = []
  for (const entry of plan.cases) {
    const model = models.get(entry.rig)!
    const native = join(out, 'native', entry.id)
    if (stages.includes('native'))
      list.push({ stage: 'native', name: entry.id, dir: native, args: nativeArguments(entry, model, join(native, 'run'), plan.runtime) })
    if (stages.includes('rates'))
      list.push({ stage: 'rates', name: entry.id, dir: join(out, 'rates', entry.id), args: ratesArguments(model, join(native, 'run'), join(out, 'rates', entry.id, 'replay')) })
    if (stages.includes('transitions') && entry.transitions)
      list.push({ stage: 'transitions', name: entry.rig, dir: join(out, 'transitions', entry.rig), args: transitionArguments(model, join(native, 'run'), join(out, 'transitions', entry.rig, 'replay')) })
  }
  return list
}

/** Runs one job as its own `qa:motion3d` process, its output in `<dir>/log.txt`, and records its exit code in `<dir>/case.json`. */
async function runJob(job: Job, context: Motion3dCliContext): Promise<number | null> {
  await mkdir(job.dir, { recursive: true })
  const log = createWriteStream(join(job.dir, 'log.txt'))
  const started = new Date().toISOString()
  const child = spawn(process.execPath, ['--import', 'tsx', join(context.repoRoot, 'packages/qa-tools/bin/motion3d.ts'), ...job.args], { cwd: context.repoRoot, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, INIT_CWD: context.repoRoot } })
  child.stdout.pipe(log, { end: false })
  child.stderr.pipe(log, { end: false })
  const stop = () => child.kill('SIGTERM')
  context.signal.addEventListener('abort', stop)
  const exit = await new Promise<number | null>(done => child.on('close', code => done(code)))
  context.signal.removeEventListener('abort', stop)
  log.end()
  if (!context.signal.aborted)
    await writeFile(join(job.dir, RECORD_FILE), `${JSON.stringify({ exit, args: job.args.map(arg => arg.replace(/^--model=.*/, '--model=<model>')), started, ended: new Date().toISOString() }, null, 2)}\n`)
  return exit
}

async function run(args: readonly string[], context: Motion3dCliContext): Promise<number> {
  const { values } = parseArgs({ args: [...args], strict: true, allowPositionals: false, options: {
    'list': { type: 'string' },
    'out': { type: 'string' },
    'rigs': { type: 'string' },
    'stages': { type: 'string', default: STAGES.join(',') },
    'parallel': { type: 'string', default: '1' },
    'candidate': { type: 'boolean', default: false },
    'retry-failed': { type: 'boolean', default: false },
  } })
  if (!values.list || !values.out)
    throw new Refusal(usage)
  const list = resolve(context.cwd, values.list)
  const out = resolve(context.cwd, values.out)
  const parallel = Number(values.parallel)
  if (!Number.isInteger(parallel) || parallel < 1 || parallel > 3)
    throw new Refusal('--parallel must be 1, 2 or 3')
  const stages = values.stages.split(',')
  if (!stages.length || !stages.every((stage): stage is Stage => (STAGES as readonly string[]).includes(stage)))
    throw new Refusal(`--stages must name some of ${STAGES.join(', ')}`)
  const listed = modelsFromList(await readFile(list, 'utf8'), dirname(list))
  const labels = values.rigs ? values.rigs.split(',') : [...BASELINE_RIGS]
  if (new Set(labels).size !== labels.length)
    throw new Refusal('--rigs names a rig twice')
  const models = new Map(listed.map(model => [model.label, model]))
  const absent = labels.filter(label => !models.has(label) || !existsSync(models.get(label)!.path))
  if (absent.length)
    throw new Refusal(`the list has no readable model for ${absent.join(', ')}`)
  const git = readGitStateFromRepo(context.repoRoot)
  if (git.dirty || !git.gitSha)
    throw new Refusal('run the matrix from a clean commit: every case records the harness revision')
  // Each native case refuses a runtime that differs from the pin, so refuse here before queuing any of them.
  const runtime = values.candidate ? git.gitSha : BASELINE_RUNTIME
  const { runtimeDiff } = baselineRuntimeDiff(context.repoRoot, runtime)
  if (runtimeDiff.length)
    throw new Refusal(`the runtime differs from ${runtime} in ${runtimeDiff.join(', ')}: run the matrix from a harness checkout whose runtime matches the pin`)
  const plan: Plan = {
    kind: 'motion3d-secondary-baseline-plan',
    version: 1,
    harness: { gitSha: git.gitSha },
    runtime,
    rigs: await Promise.all(labels.map(async label => ({ label, assetSha256: await sha256(models.get(label)!.path) }))),
    cases: baselineCases(labels),
  }
  if (new Set(plan.rigs.map(rig => rig.assetSha256)).size !== plan.rigs.length)
    throw new Refusal('the list gives one model to two rigs')
  await mkdir(out, { recursive: true })
  const stored = await readJson<Plan>(join(out, PLAN_FILE))
  if (stored && JSON.stringify(stored) !== JSON.stringify(plan))
    throw new Refusal(`${join(out, PLAN_FILE)} holds another plan (harness ${stored.harness.gitSha}, ${stored.cases.length} cases): resume only from the same clean commit, rigs and models`)
  if (!stored)
    await writeFile(join(out, PLAN_FILE), `${JSON.stringify(plan, null, 2)}\n`)

  const queue = jobs(plan, models, out, stages)
  const ready = (job: Job) => job.stage === 'native' || existsSync(join(out, 'native', job.stage === 'transitions' ? plan.cases.find(entry => entry.rig === job.name && entry.transitions)!.id : job.name, 'run', SECONDARY_REPORT_FILE))
  let failed = 0
  const pending: Job[] = []
  for (const job of queue) {
    const record = await readJson<BaselineCaseRecord>(join(job.dir, RECORD_FILE))
    if (record && (record.exit === 0 || !values['retry-failed'])) {
      // A failure kept from an earlier attempt still fails this run.
      failed += record.exit === 0 ? 0 : 1
      continue
    }
    // A partial or failed attempt is moved aside, never deleted, so its log stays for diagnosis.
    if (existsSync(job.dir))
      await rename(job.dir, `${job.dir}.attempt-${Date.now()}`)
    pending.push(job)
  }
  console.info(`secondary-baseline: ${queue.length - pending.length} of ${queue.length} jobs done; running ${pending.length}, ${parallel} at a time`)
  // Native runs first: a replay reads its case's recording.
  pending.sort((a, b) => STAGES.indexOf(a.stage) - STAGES.indexOf(b.stage))
  let runningNative = 0
  const workers = Array.from({ length: parallel }, async () => {
    while (pending.length && !context.signal.aborted) {
      const index = pending.findIndex(ready)
      if (index < 0) {
        await new Promise(done => setTimeout(done, 5000))
        if (!runningNative && !pending.some(job => job.stage === 'native') && !pending.some(ready))
          return
        continue
      }
      const [job] = pending.splice(index, 1)
      const began = performance.now()
      runningNative += job.stage === 'native' ? 1 : 0
      const exit = await runJob(job, context)
      runningNative -= job.stage === 'native' ? 1 : 0
      if (exit !== 0)
        failed++
      console.info(`secondary-baseline: ${job.stage} ${job.name} exit ${exit} in ${((performance.now() - began) / 60000).toFixed(1)} min; ${pending.length} left`)
    }
  })
  await Promise.all(workers)
  if (context.signal.aborted)
    return 130
  const blocked = pending.length
  if (blocked)
    console.error(`secondary-baseline: ${blocked} jobs never started because their native run has no report`)
  return failed || blocked ? 1 : 0
}

function parseLimits(value: unknown, flag: string): SecondaryLimits {
  const limits = value as SecondaryLimits
  const problem = limits && typeof limits === 'object' ? limitsProblem(limits) : 'not an object'
  if (problem)
    throw new Refusal(`${flag} is not valid secondary limits: ${problem}`)
  return limits
}

/** The performer digest of a native run's pose recording, or null when it cannot be read. */
async function nativePerformer(run: string, expectedHash: string | undefined): Promise<string | null> {
  try {
    const header = await readFile(join(run, POSE_RECORDING_FILES.header), 'utf8')
    const data = await readFile(join(run, POSE_RECORDING_FILES.data))
    if (createHash('sha256').update(header).update(data).digest('hex') !== expectedHash)
      return null
    return performerSha256(parsePoseRecording(JSON.parse(header), data))
  }
  catch {
    return null
  }
}

const cell = (value: number | null) => value === null ? '-' : Math.abs(value) >= 100 || Number.isInteger(value) ? String(Number(value.toFixed(2))) : value.toPrecision(3)

function markdown(plan: Plan, limits: SecondaryLimits, verdicts: readonly BaselineVerdict[]): string {
  const result = overall(verdicts, limits)
  const lines = [
    '# Secondary motion baseline judgement',
    '',
    `Harness ${plan.harness.gitSha}, runtime ${plan.runtime}, limits v${limits.version} (${limits.status}${limits.approval ? `, approved by ${limits.approval.by} at ${limits.approval.at}` : ''}).`,
    '',
    `${result.diagnostic ? '**Diagnostic:** the limits are not approved, so no verdict here closes the milestone. ' : ''}${result.pass ? 'Every applicable check of every case passes.' : `${result.failing} checks fail and ${result.missing} are missing; ${result.inapplicable} are inapplicable and need an approved reason.`}`,
    '',
    '## Pooled shares',
    '',
    'A pooled share is information only: a case that fails a check fails it whatever share of cases pass.',
    '',
    '| check | passing | cases | share | failing cases |',
    '| --- | --- | --- | --- | --- |',
    ...pooledShares(verdicts).map(share => `| ${share.check} | ${share.passing} | ${share.cases} | ${(share.share * 100).toFixed(1)} % | ${share.failing.slice(0, 8).join(', ')}${share.failing.length > 8 ? `, and ${share.failing.length - 8} more` : ''} |`),
    '',
    '## Failing and missing checks',
    '',
    '| case | stage | check | status | value | limit | at | note |',
    '| --- | --- | --- | --- | --- | --- | --- | --- |',
    ...verdicts.filter(entry => entry.status === 'fail' || entry.status === 'missing').map(entry => `| ${entry.case} | ${entry.stage} | ${entry.check} | ${entry.status} | ${cell(entry.value)} | ${cell(entry.limit)} | ${entry.at ?? ''} | ${entry.note.replace(/\|/g, '/')} |`),
    '',
    '## Inapplicable checks',
    '',
    '| case | check | geometry evidence |',
    '| --- | --- | --- |',
    ...verdicts.filter(entry => entry.status === 'inapplicable').map(entry => `| ${entry.case} | ${entry.check} | ${entry.note} |`),
    '',
  ]
  return lines.join('\n')
}

async function judge(args: readonly string[], context: Motion3dCliContext): Promise<number> {
  const { values, positionals } = parseArgs({ args: [...args], strict: true, allowPositionals: true, options: { limits: { type: 'string' }, reference: { type: 'string' } } })
  if (positionals.length !== 1)
    throw new Refusal(usage)
  const out = resolve(context.cwd, positionals[0])
  const plan = await readJson<Plan>(join(out, PLAN_FILE))
  if (!plan)
    throw new Refusal(`${out} has no ${PLAN_FILE}`)
  const limits = values.limits ? parseLimits(await readJson(resolve(context.cwd, values.limits)), '--limits') : SECONDARY_LIMITS
  // The plan must name the whole matrix of its rigs, so a case left out of plan.json cannot drop out of the judgement.
  const labels = plan.rigs.map(rig => rig.label)
  if (new Set(labels).size !== labels.length)
    throw new Refusal(`${join(out, PLAN_FILE)} names a rig twice`)
  if (new Set(plan.rigs.map(rig => rig.assetSha256)).size !== labels.length)
    throw new Refusal(`${join(out, PLAN_FILE)} gives one model to two rigs`)
  if (plan.kind !== 'motion3d-secondary-baseline-plan' || plan.version !== 1 || !plan.harness.gitSha || !/^[a-f0-9]{40}$/.test(plan.harness.gitSha) || !isDeepStrictEqual(plan.cases, baselineCases(labels)))
    throw new Refusal(`${join(out, PLAN_FILE)} is not the full matrix of its rigs from a recorded harness`)
  if (plan.runtime !== BASELINE_RUNTIME) {
    if (plan.runtime !== plan.harness.gitSha)
      throw new Refusal('the candidate runtime must be the clean harness commit')
    if (!values.reference)
      throw new Refusal('a candidate requires --reference and the same approved --limits')
  }
  const performers: Record<string, string> = {}
  const verdicts: BaselineVerdict[] = []
  for (const label of BASELINE_RIGS.filter(rig => !labels.includes(rig)))
    verdicts.push({ case: label, stage: 'native', check: 'plan', status: 'missing', value: null, limit: null, at: null, note: 'the matrix did not run this rig' })
  const rigs = new Map(plan.rigs.map(rig => [rig.label, rig.assetSha256]))
  for (const entry of plan.cases) {
    const dir = join(out, 'native', entry.id)
    const report = await readJson<Motion3dSecondaryReport>(join(dir, 'run', SECONDARY_REPORT_FILE))
    const input: NativeInput = { runtime: plan.runtime, entry, record: await readJson(join(dir, RECORD_FILE)), report, summary: await readJson(join(dir, 'run', 'summary.json')) }
    const judged = judgeNative(input, limits)
    const performer = await nativePerformer(join(dir, 'run'), report?.digests.poseRecording)
    if (performer)
      performers[entry.id] = performer
    if (report && (report.revision.harness.gitSha !== plan.harness.gitSha || !performer || report.digests.performer !== performer))
      judged.unshift({ case: entry.id, stage: 'native', check: 'recording', status: 'missing', value: null, limit: null, at: null, note: 'the native report does not match the planned harness and recorded performance' })
    // A report of another model than the plan hashed is a broken observation, whatever it measured.
    if (report && report.rig.assetSha256 !== rigs.get(entry.rig))
      judged.unshift({ case: entry.id, stage: 'native', check: 'rig', status: 'missing', value: null, limit: null, at: null, note: `the report measured model ${report.rig.assetSha256.slice(0, 12)}, not the plan's` })
    verdicts.push(...judged)
    // Each replay must have read this native case's recording, on its model, from the plan's harness.
    const expect: ReplayIdentity = { assetSha256: rigs.get(entry.rig)!, performerSha256: performer, scenario: entry.scenario, seed: entry.seed, seconds: entry.seconds, warmupSeconds: WARMUP_SECONDS, harness: plan.harness.gitSha }
    const rates = join(out, 'rates', entry.id)
    verdicts.push(...judgeRates({ name: entry.id, record: await readJson<BaselineCaseRecord>(join(rates, RECORD_FILE)), report: await readJson<ReplayReportInput>(join(rates, 'replay', entry.rig, 'report.json')), producer: await readJson(join(rates, 'replay', REPLAY_SUMMARY_FILE)), expect }, limits))
    if (entry.transitions) {
      const transitions = join(out, 'transitions', entry.rig)
      verdicts.push(...judgeTransitions({ name: entry.rig, record: await readJson<BaselineCaseRecord>(join(transitions, RECORD_FILE)), report: await readJson<ReplayReportInput>(join(transitions, 'replay', entry.rig, 'report.json')), producer: await readJson(join(transitions, 'replay', REPLAY_SUMMARY_FILE)), expect }, limits))
    }
  }
  // Per-rig regression protection against an approved baseline's judgement, beside the quality limits.
  if (values.reference) {
    const reference = await readJson<MatrixInputs & { readonly kind: string, readonly version: number, readonly rigs: Plan['rigs'], readonly limits: unknown, readonly verdicts: readonly BaselineVerdict[] }>(resolve(context.cwd, values.reference))
    if (reference?.kind !== 'motion3d-secondary-baseline-judgement' || reference.version !== 1 || !Array.isArray(reference.verdicts) || !Array.isArray(reference.rigs))
      throw new Refusal('--reference is not a secondary baseline judgement')
    // Only a baseline judged under approved limits of the same version protects a rig: a proposed one is diagnostic.
    const judgedUnder = parseLimits(reference.limits, '--reference limits')
    if (judgedUnder.status !== 'approved')
      throw new Refusal('--reference was judged under proposed limits: only an approved baseline protects a rig')
    if (judgedUnder.version !== limits.version)
      throw new Refusal(`--reference was judged under limits v${judgedUnder.version}, not v${limits.version}`)
    if (!isDeepStrictEqual(judgedUnder, limits))
      throw new Refusal('--reference and --limits must use the same approved limits, exemptions and decision')
    const problem = referenceProblem(plan.cases, performers, reference)
    if (problem)
      throw new Refusal(problem)
    // A reading compares only with the same model's: another file under a rig's label is no reference for it.
    const before = new Map(reference.rigs.map(rig => [rig.label, rig.assetSha256]))
    const changed = plan.rigs.filter(rig => before.get(rig.label) !== rig.assetSha256).map(rig => rig.label)
    if (changed.length)
      throw new Refusal(`the reference measured other models for ${changed.join(', ')}`)
    verdicts.push(...judgeRegression(verdicts, reference.verdicts, limits))
  }
  const result = overall(verdicts, limits)
  await writeFile(join(out, 'judgement.json'), `${JSON.stringify({ kind: 'motion3d-secondary-baseline-judgement', version: 1, harness: plan.harness, runtime: plan.runtime, rigs: plan.rigs, performers, limits, overall: result, pooled: pooledShares(verdicts), verdicts }, null, 2)}\n`)
  await writeFile(join(out, 'judgement.md'), markdown(plan, limits, verdicts))
  console.info(`secondary-baseline: ${result.pass ? 'pass' : `${result.failing} failing, ${result.missing} missing, ${result.inapplicable} inapplicable`}${result.diagnostic ? ' (diagnostic: limits not approved)' : ''}; ${join(out, 'judgement.md')}`)
  return result.pass ? 0 : 1
}

/**
 * `qa:motion3d secondary-baseline`: `run` runs the #331 matrix on the given rigs from a clean commit, each job in its own
 * process, and resumes where it stopped; `judge` judges every case on its own against the limits. Exit codes: `run` 0
 * when every job exited 0; `judge` 0 only when every applicable check passes under approved limits; 1 otherwise; 2 on a
 * refusal; 130 when interrupted.
 */
export async function secondaryBaselineMotion3d(args: readonly string[], context: Motion3dCliContext): Promise<number> {
  const [subcommand, ...rest] = args
  try {
    if (subcommand === 'run')
      return await run(rest, context)
    if (subcommand === 'judge')
      return await judge(rest, context)
    throw new Refusal(usage)
  }
  catch (error) {
    if (context.signal.aborted)
      return 130
    const refused = error instanceof Refusal || (error instanceof TypeError && 'code' in error && String(error.code).startsWith('ERR_PARSE_ARGS'))
    console.error(`qa:motion3d secondary-baseline: ${errorMessageFrom(error) ?? 'unknown failure'}`)
    return refused ? 2 : 1
  }
}
