import type { MotionTraceSource } from '@proj-airi/motion-driver-humanoid/motion-trace'

import type { Motion3dCliContext } from '../../../bin/motion3d'
import type { ClearanceModel } from '../clearance/results'
import type { SurfaceAnalysis } from '../contact/surface-mmd'
import type { MovementSource } from '../movement/measure'
import type { PoseRecording } from '../pose-recording'
import type { ReplayPlan, ReplayRecipe } from '../secondary-replay/plan'
import type { ReplayResult } from '../secondary-replay/replay'
import type { ReplayCaseReport } from '../secondary-replay/report'
import type { SimulatedCaptureV1 } from '../simulated-capture'

import { existsSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { parseArgs } from 'node:util'

import { errorMessageFrom } from '@moeru/std'

import { readGitStateFromRepo } from '../../evidence/run'
import { modelsFromList } from '../clearance/results'
import { analyseSurfaceModel } from '../contact/surface-mmd'
import { loadMovementSource } from '../movement/mmd'
import { performerSha256 } from '../performer-digest'
import { parsePoseRecording, POSE_RECORDING_FILES } from '../pose-recording'
import { cueFrame } from '../runner/cues'
import { readRunRecipe, runRecipeDetail } from '../runner/recipe'
import { runMotion3dScenario } from '../runner/run'
import { motion3dScenarios } from '../scenarios'
import { ReplayCapture, replayCaptureRig } from '../secondary-replay/capture'
import { meshAgreement, meshDifferences, meshPeaks, ReplayMeshProbe } from '../secondary-replay/mesh'
import { GRID_RECIPES, isReplayRecipe, planReplay, planScoredReplay, RECOVERY_SECONDS, REFERENCE_RATE, REPLAY_RATES, REPLAY_RECIPES, TRANSITION_AT, withoutTeleport } from '../secondary-replay/plan'
import { ReplayInputReference, replayRecording } from '../secondary-replay/replay'
import { caseReport, integrityFailures, SECONDARY_REPLAY_KIND, SECONDARY_REPLAY_VERSION, turnDegrees } from '../secondary-replay/report'
import { SIMULATED_CAPTURE_FILES } from '../simulated-capture'
import { Refusal } from './clearance'

/** The run summary beside each model's folder: the replaying checkout and what ran. */
export const REPLAY_SUMMARY_FILE = 'secondary-replay.json'
const summaryFile = REPLAY_SUMMARY_FILE
const usage = 'Usage: qa:motion3d secondary-replay (--model <pmx> [--label <name>] [--recording <run dir>] | --list <file>) --out <new directory> [--recipes <id,...>] [--rates 30,60,144] [--span event|scored] [--mesh] [--capture]'

/** The recorded input: the #331 walk, seed 1, 10 s of warm-up, on the secondary solver at the runner's 60 Hz. */
export const REPLAY_INPUT = { scenario: 'walk', seed: 1, warmupSeconds: 10, seconds: 10 } as const

interface Options {
  readonly models: readonly ClearanceModel[]
  readonly recording: string | null
  readonly out: string
  readonly recipes: readonly ReplayRecipe[]
  readonly rates: readonly number[]
  /** Also write each primary replay as a pose recording and simulated capture at its own rate, for the review site. */
  readonly capture: boolean
  /** `event`: the recipe's window around its event. `scored`: the recording's whole scored span, recipe `none` only. */
  readonly span: 'event' | 'scored'
  /** Read the deformed mesh on every update and compare it with the 60 Hz replay's. */
  readonly mesh: boolean
}

async function parseOptions(args: readonly string[], cwd: string): Promise<Options> {
  const { values } = parseArgs({ args: [...args], strict: true, allowPositionals: false, options: {
    model: { type: 'string' },
    label: { type: 'string' },
    recording: { type: 'string' },
    list: { type: 'string' },
    out: { type: 'string' },
    recipes: { type: 'string', default: REPLAY_RECIPES.join(',') },
    rates: { type: 'string', default: REPLAY_RATES.join(',') },
    span: { type: 'string', default: 'event' },
    mesh: { type: 'boolean', default: false },
    capture: { type: 'boolean', default: false },
  } })
  if (!values.out || (values.model === undefined) === (values.list === undefined) || (values.recording !== undefined && values.list !== undefined))
    throw new Refusal(usage)
  const out = resolve(cwd, values.out)
  if (existsSync(out))
    throw new Refusal(`--out already exists: ${out}`)
  const span = values.span === 'scored' ? 'scored' : values.span === 'event' ? 'event' : null
  if (!span)
    throw new Refusal('--span must be event or scored')
  const recipes = span === 'scored' && values.recipes === REPLAY_RECIPES.join(',') ? ['none'] : values.recipes.split(',')
  if (!recipes.every(isReplayRecipe) || new Set(recipes).size !== recipes.length)
    throw new Refusal(`--recipes must name each recipe once, among: ${REPLAY_RECIPES.join(', ')}`)
  if (span === 'scored' && (recipes.length !== 1 || recipes[0] !== 'none'))
    throw new Refusal('--span scored replays the recording without an event: --recipes none only')
  const rates = values.rates.split(',').map(Number)
  if (!rates.every(rate => (REPLAY_RATES as readonly number[]).includes(rate)) || !rates.includes(REFERENCE_RATE) || new Set(rates).size !== rates.length)
    throw new Refusal(`--rates must name each rate once among ${REPLAY_RATES.join(', ')}, and ${REFERENCE_RATE}`)
  let models: ClearanceModel[]
  if (values.list) {
    const list = resolve(cwd, values.list)
    try {
      models = modelsFromList(await readFile(list, 'utf8'), dirname(list))
    }
    catch (error) {
      throw new Refusal(`--list ${list}: ${errorMessageFrom(error) ?? 'unreadable'}`)
    }
  }
  else {
    const path = resolve(cwd, values.model ?? '')
    models = [{ path, label: values.label ?? basename(path).replace(/\.pmx$/i, '') }]
  }
  const unsafe = models.filter(({ label }) => !/^[\p{L}\p{N}_-][\p{L}\p{M}\p{N} ._-]*$/u.test(label) || label.toLowerCase() === summaryFile)
  if (unsafe.length)
    throw new Refusal(`each label names its model's output folder: use letters, numbers, spaces, '.', '-' and '_'. Do not start with a dot or space, or use ${summaryFile}. Invalid labels: ${unsafe.map(model => JSON.stringify(model.label)).join(', ')}`)
  const missing = models.filter(model => !existsSync(model.path))
  if (!models.length || missing.length)
    throw new Refusal(models.length ? `model files not found: ${missing.map(model => model.path).join(', ')}` : 'the list names no model')
  if (values.capture && values.recording === undefined)
    throw new Refusal('--capture records a recorded run\'s replays: it needs --recording')
  const offGrid = recipes.filter(recipe => !GRID_RECIPES.includes(recipe))
  if (values.capture && span === 'event' && offGrid.length)
    throw new Refusal(`--capture records each update as a frame on the rate's grid, which ${offGrid.join(', ')} leave: capture ${GRID_RECIPES.join(', ')}`)
  return { models, recording: values.recording === undefined ? null : resolve(cwd, values.recording), out, recipes, rates, span, mesh: values.mesh, capture: values.capture }
}

/** The frames of a recording that begin with a step: the one-frame turns of its scenario's `hold-turn` cues. */
function stepFrames(recording: PoseRecording): number[] {
  const { scenario } = recording.header.source
  const definition = motion3dScenarios.find(candidate => candidate.id === scenario.id)
  if (!definition || scenario.seed === null)
    return []
  const warmup = recording.header.scoredFrom
  return definition.timeline(scenario.seed, recording.header.frames / recording.header.hz - warmup).flatMap(cue => cue.kind === 'hold-turn' ? [cueFrame(cue.at, warmup)] : [])
}

/** Records the input on the runner's 60 Hz clock, with every frame's bone rotations, so the 60 Hz replay can be checked against the run. */
async function record(model: ClearanceModel, dir: string, git: ReturnType<typeof readGitStateFromRepo>, signal: AbortSignal) {
  const scenario = motion3dScenarios.find(candidate => candidate.id === REPLAY_INPUT.scenario)
  if (!scenario)
    throw new Error(`no scenario ${REPLAY_INPUT.scenario}`)
  const frames: Float32Array[] = []
  const { pose } = await runMotion3dScenario({
    model: model.path,
    scenario,
    seed: REPLAY_INPUT.seed,
    seconds: REPLAY_INPUT.seconds,
    warmupSeconds: REPLAY_INPUT.warmupSeconds,
    acts: 'on',
    git,
    signal,
    recordPose: true,
    solver: 'secondary',
    onFrame: (_frame, mesh) => {
      const bones = mesh.skeleton.bones
      const values = new Float32Array(bones.length * 4)
      bones.forEach((bone, i) => bone.quaternion.toArray(values, i * 4))
      frames.push(values)
    },
  })
  if (!pose)
    throw new Error('the run returned no pose recording')
  await writeFile(join(dir, POSE_RECORDING_FILES.header), `${JSON.stringify(pose.header)}\n`)
  await writeFile(join(dir, POSE_RECORDING_FILES.data), pose.data)
  return { recording: parsePoseRecording(JSON.parse(JSON.stringify(pose.header)), pose.data), frames }
}

/**
 * What a capture of a replay says of its run: the recorded run's scenario, lengths and knobs from its trace and summary,
 * and the checkout that replayed it, which is what drew the replay's physics.
 */
async function recordedSource(dir: string, git: ReturnType<typeof readGitStateFromRepo>): Promise<{ source: SimulatedCaptureV1['source'], omitted: string[] }> {
  const trace = JSON.parse(await readFile(join(dir, 'trace.json'), 'utf8')) as { source: MotionTraceSource }
  const summary = JSON.parse(await readFile(join(dir, 'summary.json'), 'utf8')) as { scenario: { id: string, seed: number, seconds: number, warmupSeconds: number } }
  const recipe = readRunRecipe(trace.source, summary.scenario)
  // The fault is written into the native run's skeleton after physics; a replay reruns physics and never applies it.
  if (recipe.secondaryFault)
    throw new Refusal(`the run injected the secondary fault ${recipe.secondaryFault}, which a replay does not reproduce: capture the faulted run itself with qa:motion3d capture`)
  return {
    source: { scenario: { ...trace.source.scenario }, scenarioVersion: recipe.scenario.version, seconds: recipe.seconds, warmupSeconds: recipe.warmupSeconds, recipe: runRecipeDetail(recipe), gitSha: git.gitSha, dirty: git.dirty },
    omitted: [...trace.source.omitted ?? []],
  }
}

async function readRecording(dir: string): Promise<PoseRecording> {
  return parsePoseRecording(JSON.parse(await readFile(join(dir, POSE_RECORDING_FILES.header), 'utf8')), await readFile(join(dir, POSE_RECORDING_FILES.data)))
}

/** The largest turn between the run's simulated bones and the 60 Hz replay's, degrees, and the frame it happens on. */
function fidelity(run: readonly Float32Array[], replay: ReplayResult) {
  const rotations = replay.rotations
  if (!rotations)
    return null
  const width = replay.simulatedBones.length * 4
  let largest = 0
  let frame = 0
  const frames = Math.min(run.length, rotations.length / width)
  for (let k = 0; k < frames; k++) {
    replay.simulatedBones.forEach((bone, i) => {
      const a = run[k].subarray(bone * 4, bone * 4 + 4)
      const b = rotations.subarray(k * width + i * 4, k * width + i * 4 + 4)
      const degrees = turnDegrees(a, b)
      if (degrees > largest) {
        largest = degrees
        frame = k
      }
    })
  }
  return { frames, largestDegrees: largest, frame }
}

/** Writes one replay's update sequence and inputs as JSON and its window of anchor-relative positions as float32. */
async function writeReplay(dir: string, result: ReplayResult) {
  const name = `${result.plan.recipe}-${result.plan.rate}`
  const { updates: planned, ...plan } = result.plan
  await writeFile(join(dir, `${name}.json`), `${JSON.stringify({
    plan: { ...plan, updates: planned.length },
    bindHeight: result.bindHeight,
    points: result.points,
    colliderBones: result.colliderBones,
    anchorBones: result.anchorBones,
    simulatedBones: result.simulatedBones.map(bone => result.boneNames[bone]),
    window: {
      first: result.window.first,
      positions: { file: `${name}.bin`, layout: 'float32 little-endian, per update from first, per point x y z relative to its anchor, model units' },
      rotations: { file: `${name}.rotations.bin`, layout: 'float32 little-endian, per update from first, per bone of simulatedBones its local rotation x y z w after the update' },
    },
    inputs: result.inputs,
    digest: result.digest,
    updates: result.updates,
  })}\n`)
  const bytes = (values: Float32Array) => new Uint8Array(values.buffer, values.byteOffset, values.byteLength)
  await writeFile(join(dir, `${name}.bin`), bytes(result.window.positions))
  await writeFile(join(dir, `${name}.rotations.bin`), bytes(result.window.rotations))
}

const fixed = (value: number | null | undefined, digits = 4) => value === null || value === undefined ? '-' : value.toFixed(digits)

async function replayRig(model: ClearanceModel, options: Options, git: ReturnType<typeof readGitStateFromRepo>, signal: AbortSignal) {
  const dir = join(options.out, model.label)
  await mkdir(join(dir, 'replays'), { recursive: true })
  let recording: PoseRecording
  let runFrames: Float32Array[] | null = null
  if (options.recording) {
    recording = await readRecording(options.recording)
    if (recording.header.hz !== REFERENCE_RATE)
      throw new Refusal(`--recording: the replay takes a ${REFERENCE_RATE} Hz recording; this one is ${recording.header.hz} Hz`)
  }
  else {
    await mkdir(join(dir, 'recording'), { recursive: true })
    const recorded = await record(model, join(dir, 'recording'), git, signal)
    recording = recorded.recording
    runFrames = recorded.frames
  }
  const steps = stepFrames(recording)
  const warmup = recording.header.scoredFrom
  const lastTime = (recording.header.frames - 1) / recording.header.hz
  const mesh: { analysis: SurfaceAnalysis, source: MovementSource } | null = options.mesh
    ? { analysis: await analyseSurfaceModel(model.path, 'secondary'), source: await loadMovementSource(model.path, 'secondary', []) }
    : null
  const captureRig = options.capture ? await replayCaptureRig(model.path) : null
  const captureSource = options.capture && options.recording ? await recordedSource(options.recording, git) : null
  const probes = new Map<string, { probe: ReplayMeshProbe, plan: ReplayPlan }>()
  const results = new Map<string, { result: ReplayResult, rerun: string, control: ReplayResult | null }>()
  for (const recipe of options.recipes) {
    for (const rate of [REFERENCE_RATE, ...options.rates.filter(rate => rate !== REFERENCE_RATE)]) {
      signal.throwIfAborted()
      const stepTimes = steps.map(frame => frame / recording.header.hz)
      const plan = options.span === 'scored' ? planScoredReplay(rate, warmup, lastTime, stepTimes) : planReplay(recipe, rate, warmup, stepTimes)
      const keepRotations = recipe === 'none' && rate === REFERENCE_RATE && runFrames !== null
      const started = performance.now()
      const probe = mesh ? new ReplayMeshProbe(mesh.analysis, mesh.source, plan) : null
      const capture = captureRig ? new ReplayCapture(captureRig, plan) : null
      const observers = [probe?.observe, capture?.observe].filter(observe => observe !== undefined)
      const result = await replayRecording({ model: model.path, recording, plan, steps, keepRotations, observe: observers.length ? (k, posed, interval) => observers.forEach(observe => observe(k, posed, interval)) : undefined })
      if (capture && captureSource) {
        const written = capture.finish(recording, rate, captureSource.source, captureSource.omitted)
        const into = join(dir, 'captures', `${recipe}-${rate}`)
        await mkdir(into, { recursive: true })
        await writeFile(join(into, POSE_RECORDING_FILES.header), `${JSON.stringify(written.pose.header)}\n`)
        await writeFile(join(into, POSE_RECORDING_FILES.data), written.pose.data)
        await writeFile(join(into, SIMULATED_CAPTURE_FILES.header), `${JSON.stringify(written.capture.header)}\n`)
        await writeFile(join(into, SIMULATED_CAPTURE_FILES.data), written.capture.data)
      }
      if (probe) {
        probes.set(`${recipe}-${rate}`, { probe, plan })
        await writeFile(join(dir, 'replays', `${recipe}-${rate}.mesh.json`), `${JSON.stringify({ zeroUpdate: plan.zeroUpdate, updates: probe.updates })}\n`)
      }
      const rerun = await replayRecording({ model: model.path, recording, plan, steps })
      // A teleport is compared with the same plan replayed without it: a rigid relocation leaves the output unchanged.
      const control = plan.updates[plan.eventUpdate].event?.kind === 'teleport' ? await replayRecording({ model: model.path, recording, plan: withoutTeleport(plan), steps }) : null
      await writeReplay(join(dir, 'replays'), result)
      results.set(`${recipe}-${rate}`, { result, rerun: rerun.digest, control })
      console.info(`${model.label} ${recipe} ${rate} Hz: ${plan.updates.length} updates ${control ? 'twice and once without the teleport' : 'twice'} in ${((performance.now() - started) / 1000).toFixed(1)} s`)
    }
  }
  const any = [...results.values()][0].result
  const reference = await ReplayInputReference.load(model.path, recording, steps, { colliders: any.colliderBones, anchors: any.anchorBones })
  try {
    const cases: ReplayCaseReport[] = []
    for (const [, { result, rerun, control }] of results) {
      const { destination, before } = result.plan
      const offset = destination.teleported ? result.bindHeight : 0
      const expected = { zero: reference.inputsAt(destination.pose, destination.root, offset), before: before ? reference.inputsAt(before.pose, before.pose) : null }
      cases.push(caseReport(result, rerun, expected, results.get(`${result.plan.recipe}-${REFERENCE_RATE}`)?.result ?? null, control))
    }
    const at = warmup + TRANSITION_AT
    const pathGap = options.rates.filter(rate => rate !== REFERENCE_RATE).map((rate) => {
      const [coarse, fine] = rate < REFERENCE_RATE ? [rate, REFERENCE_RATE] : [REFERENCE_RATE, rate]
      const gap = reference.pathGap(at, at + RECOVERY_SECONDS, coarse, fine)
      return { rate, coarse, fine, largest: gap.largest / any.bindHeight, mean: gap.mean / any.bindHeight }
    })
    const none60 = results.get(`none-${REFERENCE_RATE}`)?.result
    const meshCases = mesh
      ? [...probes].map(([key, { probe, plan }]) => {
          const reference = probes.get(`${plan.recipe}-${REFERENCE_RATE}`)?.probe
          const differences = reference && plan.rate !== REFERENCE_RATE ? meshDifferences(probe, reference, mesh.source) : null
          return { key, recipe: plan.recipe, rate: plan.rate, cost: probe.cost, peaks: meshPeaks(probe, plan), agreement: differences && meshAgreement(differences), samples: differences }
        })
      : null
    const report = {
      kind: SECONDARY_REPLAY_KIND,
      version: SECONDARY_REPLAY_VERSION,
      rig: model.label,
      assetSha256: recording.header.rig.assetSha256,
      performerSha256: performerSha256(recording),
      // What the recording holds, read from its own header, whether this command recorded it or read it.
      input: { scenario: recording.header.source.scenario.id, seed: recording.header.source.scenario.seed, warmupSeconds: warmup, seconds: recording.header.frames / recording.header.hz - warmup, hz: recording.header.hz, frames: recording.header.frames, source: recording.header.source, steps, recorded: runFrames !== null },
      bindHeight: any.bindHeight,
      points: any.points.length,
      fidelity60: runFrames && none60 ? fidelity(runFrames, none60) : null,
      pathGap,
      span: options.span,
      // Each case's deformed mesh on every update from a second before its lead: native peaks from the recovery clock on,
      // and against the 60 Hz replay of the same recipe at every common sample. Null without --mesh.
      mesh: meshCases && { vertices: mesh!.source.vertices.part.length, bindHeight: mesh!.source.height, cases: meshCases },
      cases,
    }
    await writeFile(join(dir, 'report.json'), `${JSON.stringify(report, null, 2)}\n`)
    const integrity = cases.flatMap(entry => integrityFailures(entry, model.label))
    return { report, integrity }
  }
  finally {
    reference.dispose()
  }
}

function printRig(report: Awaited<ReturnType<typeof replayRig>>['report']) {
  console.info(`\n${report.rig}: ${report.points} simulated points, bind height ${report.bindHeight.toFixed(3)}; 60 Hz replay against the run: ${report.fidelity60 ? `${report.fidelity60.largestDegrees.toExponential(2)} deg at frame ${report.fidelity60.frame}` : 'not recorded'}`)
  for (const gap of report.pathGap)
    console.info(`  input path ${gap.fine} Hz against ${gap.coarse} Hz chords: largest ${fixed(gap.largest, 5)}, mean ${fixed(gap.mean, 6)} bind heights`)
  console.info('  recipe            rate  det  at recovery start: substeps delta carry   peak speed@s        largest diff vs 60 Hz  behaviour')
  for (const entry of report.cases) {
    const zero = entry.atZero
    const largest = entry.against60?.reduce((worst, sample) => Math.max(worst, sample.largest ?? 0), 0)
    const failed = entry.behaviour.filter(check => !check.ok).map(check => check.id)
    console.info(`  ${entry.recipe.padEnd(17)} ${String(entry.rate).padStart(4)}  ${entry.deterministic ? 'yes' : 'NO '}  ${`${zero.substeps} ${fixed((zero.delta ?? Number.NaN) * 1000, 2)} ms ${fixed(zero.carry * 1000, 3)} ms${zero.reset ? ' reset' : zero.relocated ? ' relocated' : ''}`.padEnd(37)} ${`${fixed(entry.peaks.speed.value, 3)}@${fixed(entry.peaks.speed.seconds, 3)}`.padEnd(19)} ${fixed(largest, 5).padEnd(22)} ${failed.length ? `FAILS ${failed.join(',')}` : entry.recipe === 'teleport-no-reset' ? 'injected sweep seen' : 'as #331 asks'}`)
  }
}

/**
 * `qa:motion3d secondary-replay`: records the #331 walk once per model on the runner's 60 Hz clock, then replays that
 * pre-physics recording through the app's frame pipeline and the secondary solver's service at each rate, for each
 * transition recipe, twice. Writes per model the recording, each replay's update sequence and positions, and
 * `report.json`; `secondary-replay.json` lists the models. Exit 0 when every replay repeated itself and read the
 * destination it was given, 1 otherwise, 2 on a refusal, 130 when interrupted. Behaviour that differs from #331 is
 * reported, not failed: #337 sets the limits.
 */
export async function secondaryReplayMotion3d(args: readonly string[], context: Motion3dCliContext): Promise<number> {
  try {
    const options = await parseOptions(args, context.cwd)
    const git = readGitStateFromRepo(context.repoRoot)
    await mkdir(options.out, { recursive: true })
    const rigs: { label: string, integrity: string[], behaviourFailures: string[], error: string | null }[] = []
    for (const model of options.models) {
      try {
        const { report, integrity } = await replayRig(model, options, git, context.signal)
        printRig(report)
        rigs.push({ label: model.label, integrity, behaviourFailures: report.cases.flatMap(entry => entry.behaviour.filter(check => !check.ok).map(check => `${entry.recipe} ${entry.rate} Hz ${check.id}: ${check.saw}`)), error: null })
      }
      catch (error) {
        if (context.signal.aborted)
          return 130
        rigs.push({ label: model.label, integrity: [], behaviourFailures: [], error: errorMessageFrom(error) ?? 'unknown failure' })
        console.error(`qa:motion3d secondary-replay: ${model.label}: ${errorMessageFrom(error) ?? 'unknown failure'}`)
      }
    }
    await writeFile(join(options.out, summaryFile), `${JSON.stringify({ kind: SECONDARY_REPLAY_KIND, version: SECONDARY_REPLAY_VERSION, gitSha: git.gitSha, dirty: git.dirty, input: options.recording ? null : REPLAY_INPUT, recipes: options.recipes, rates: options.rates, span: options.span, mesh: options.mesh, rigs }, null, 2)}\n`)
    const failures = rigs.flatMap(rig => rig.error ? [`${rig.label}: ${rig.error}`] : rig.integrity)
    failures.forEach(failure => console.error(`qa:motion3d secondary-replay: ${failure}`))
    console.info(`results: ${join(options.out, summaryFile)}`)
    return failures.length ? 1 : 0
  }
  catch (error) {
    if (context.signal.aborted)
      return 130
    const refused = error instanceof Refusal || (error instanceof TypeError && 'code' in error && String(error.code).startsWith('ERR_PARSE_ARGS'))
    console.error(`qa:motion3d secondary-replay: ${errorMessageFrom(error) ?? 'unknown failure'}`)
    return refused ? 2 : 1
  }
}
