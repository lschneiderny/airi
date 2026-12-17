import type { SurfaceSolverRig } from '@proj-airi/qa-tools/t2-3d/contact/surface-cause'
import type { SurfaceAnalysis } from '@proj-airi/qa-tools/t2-3d/contact/surface-mmd'
import type { SkinnedMesh } from 'three'

import type { Motion3dCliContext } from '../../../bin/motion3d'
import type { SheetCell } from '../secondary-gap/panel'
import type { TracedEntry, TracedSubstep } from '../secondary-gap/tracer'
import type { GapFrame } from '../secondary-gap/verdict'

import process from 'node:process'

import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { parseArgs } from 'node:util'

import { errorMessageFrom } from '@moeru/std'
import { SecondarySolver } from '@proj-airi/motion-driver-humanoid/secondary-solver'
import { readGitStateFromRepo } from '@proj-airi/qa-tools/evidence/run'
import { ClearancePoseReader } from '@proj-airi/qa-tools/t2-3d/clearance/mmd'
import { SolverCauseJudge } from '@proj-airi/qa-tools/t2-3d/contact/surface-cause'
import { analyseSurfaceModel, MMDSurfaceContactRecorder } from '@proj-airi/qa-tools/t2-3d/contact/surface-mmd'
import { performerSha256 } from '@proj-airi/qa-tools/t2-3d/performer-digest'
import { parsePoseRecording } from '@proj-airi/qa-tools/t2-3d/pose-recording'
import { Motion3dUsageError, RUN_RECIPE_OPTIONS, runRecipeFrom } from '@proj-airi/qa-tools/t2-3d/runner/recipe'
import { runMotion3dScenario } from '@proj-airi/qa-tools/t2-3d/runner/run'
import { loadSecondarySource, SimulatedRotationDigest } from '@proj-airi/qa-tools/t2-3d/secondary/mmd'
import { Matrix4, Quaternion, Vector3 } from 'three'

import { cellCoordinates, sheetCells, withPanelSamples } from '../secondary-gap/panel'
import { SolverView } from '../secondary-gap/solver-view'
import { SolverGapTracer } from '../secondary-gap/tracer'
import { summarizeGap } from '../secondary-gap/verdict'

const usage = 'Usage: lab:motion3d secondary-gap --native <run dir> --onset <partA>,<partB>,<scored seconds> [--onset ...] [--model <pmx>] [--before <frames>] [--after <frames>] [--twin-check] [--panel] [--out <report.json>]'
const DEFAULT_OUT = '.temp/secondary-gap/report.json'
const REPORT_KIND = 'motion3d-secondary-gap-trace'
const REPORT_VERSION = 1
/** Run flags of `qa:motion3d run` that take measures or name outputs; the trace reruns the recipe without them. */
const DROPPED_FLAGS = ['--out', '--verify-determinism', '--secondary-report', '--baseline', '--track-bone', '--model', '--solver', '--clearance', '--secondary']
/** The scored frame rate of `qa:motion3d run`. */
const HZ = 60

type Vec3 = [number, number, number]
type SecondarySource = Awaited<ReturnType<typeof loadSecondarySource>>

interface OnsetRequest { readonly a: string, readonly b: string, readonly from: number }

/** The parts of a native secondary report the trace reads. */
interface NativeReport {
  readonly recipe: { readonly warmupSeconds: number }
  readonly digests: { readonly performer: string, readonly simulatedRotations: string }
  readonly rig: { readonly assetSha256: string }
  readonly surface: { readonly contact: { readonly cases: readonly NativeCase[] } }
}
interface NativeCase {
  readonly check: string
  readonly a: { readonly part: string }
  readonly b: { readonly part: string }
  readonly intervals: readonly { readonly from: number, readonly to: number, readonly peakDepth: number, readonly onset: { readonly triangles: readonly [number, number], readonly point: Vec3, readonly cause: { readonly cause: string, readonly evidence: Record<string, number> } } }[]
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

/** The recipe flags of a native run's recorded command, without the flags that take measures or name outputs. */
export function nativeRecipeArguments(command: readonly string[]): { recipe: string[], model: string | null } {
  const start = command.indexOf('run')
  if (start < 0)
    throw new Motion3dUsageError('the native run.json command is no `qa:motion3d run`')
  let model: string | null = null
  const recipe: string[] = []
  for (const arg of command.slice(start + 1)) {
    const name = arg.split('=')[0]
    if (name === '--model')
      model = arg.slice('--model='.length)
    if (name === '--solver' && arg !== '--solver=secondary')
      throw new Motion3dUsageError('the native run did not use the secondary solver')
    if (!DROPPED_FLAGS.includes(name))
      recipe.push(arg)
  }
  return { recipe, model }
}

/**
 * `lab:motion3d secondary-gap`: traces what the secondary solver did where a native run's surface report judged a
 * crossing to lie between collision samples. It reruns the native recipe with the shipped solver, checks the rerun
 * against the report's performer and simulated-rotation digests, and on each requested crossing's window records, per
 * substep, every eligible sample's clearance from the crossed part's bodies before collisions, after them, after contacts
 * and after the last length pass, and whether the solver tested the pair. It also re-judges the onset frame with the
 * report's own cause judge. Exit 0 when the rerun matches the native run, 1 when it does not, 2 on a usage error.
 */
export async function secondaryGapMotion3d(args: string[], context: Motion3dCliContext): Promise<number> {
  let options
  try {
    const { values } = parseArgs({
      args,
      options: { 'native': { type: 'string' }, 'onset': { type: 'string', multiple: true }, 'model': { type: 'string' }, 'before': { type: 'string' }, 'after': { type: 'string' }, 'panel': { type: 'boolean' }, 'twin-check': { type: 'boolean' }, 'out': { type: 'string' } },
      strict: true,
      allowPositionals: false,
    })
    if (!values.native)
      throw new Motion3dUsageError('--native <run dir> is required')
    if (!values.onset?.length)
      throw new Motion3dUsageError('at least one --onset is required')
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
      onsets: values.onset.map(parseOnset),
      before: count(values.before, 30, 'before'),
      after: count(values.after, 10, 'after'),
      panel: values.panel ?? false,
      twinCheck: values['twin-check'] ?? false,
      out: resolve(context.cwd, values.out ?? resolve(context.repoRoot, DEFAULT_OUT)),
    }
  }
  catch (error) {
    if (!(error instanceof Motion3dUsageError) && !(error instanceof TypeError))
      throw error
    console.error(`lab:motion3d secondary-gap: ${errorMessageFrom(error) ?? 'invalid arguments'}\n${usage}`)
    return 2
  }
  try {
    return await trace(options, context)
  }
  catch (error) {
    if (context.signal.aborted)
      return 130
    if (error instanceof Motion3dUsageError) {
      console.error(`lab:motion3d secondary-gap: ${error.message}`)
      return 2
    }
    throw error
  }
}

/** Where sample `s` would be if its particles sat where the posed bones put them: the report judge's placement. */
function boneSample(rig: SurfaceSolverRig, skin: Float64Array, s: number): Vec3 {
  const { samples, segmentBone, segmentTo } = rig
  const boneOf = (p: number) => {
    const segment = segmentTo.indexOf(p)
    return segment >= 0 ? segmentBone[segment] : Math.max(rig.particleAnchor[p], 0)
  }
  const place = (bone: number, x: number, y: number, z: number): Vec3 => {
    const m = skin.subarray(bone * 16, bone * 16 + 16)
    return [m[0] * x + m[4] * y + m[8] * z + m[12], m[1] * x + m[5] * y + m[9] * z + m[13], m[2] * x + m[6] * y + m[10] * z + m[14]]
  }
  if (samples.carrier[s] >= 0)
    return place(segmentBone[samples.carrier[s]], samples.rest[s * 3], samples.rest[s * 3 + 1], samples.rest[s * 3 + 2])
  const at = (p: number) => place(boneOf(p), rig.particleRest[p * 3], rig.particleRest[p * 3 + 1], rig.particleRest[p * 3 + 2])
  const a = at(samples.a[s])
  const b = at(samples.b[s])
  const t = samples.t[s]
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]
}

const distance = (p: Vec3, q: Vec3) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2])

interface PassSetup {
  readonly model: string
  readonly recipe: ReturnType<typeof runRecipeFrom>
  readonly report: NativeReport
  readonly analysis: SurfaceAnalysis
  readonly solverRig: SurfaceSolverRig
  readonly judge: SolverCauseJudge
  readonly source: SecondarySource
  readonly requests: readonly OnsetRequest[]
  readonly before: number
  readonly after: number
  readonly warmupFrames: number
  readonly context: Motion3dCliContext
}

/** How a pass runs the solver: as shipped, or through a twin on the same rig with panel samples on `cells`. */
type PassRig = { readonly kind: 'shipped' } | { readonly kind: 'twin', readonly cells: readonly SheetCell[] }

/**
 * Per frame the largest turn of any simulated bone since the frame before, degrees, over the scored frames, and the
 * simulated bones' local rotations of every scored frame, so two passes can be compared bone by bone.
 */
class SimulatedMotion {
  readonly bones: number[]
  readonly rotations: Float32Array[] = []
  constructor(source: SecondarySource) {
    this.bones = [...new Set(source.bodies.flatMap(body => body.mode !== 0 && body.bone >= 0 && body.bone < source.bones.length ? [body.bone] : []))].sort((a, b) => a - b)
  }

  record(mesh: SkinnedMesh): void {
    const values = new Float32Array(this.bones.length * 4)
    this.bones.forEach((bone, i) => mesh.skeleton.bones[bone].quaternion.toArray(values, i * 4))
    this.rotations.push(values)
  }
}

/** The angle between two unit quaternions stored at `i` and `j`, degrees. */
function turn(p: Float32Array, i: number, q: Float32Array, j: number): number {
  const dot = Math.abs(p[i] * q[j] + p[i + 1] * q[j + 1] + p[i + 2] * q[j + 2] + p[i + 3] * q[j + 3])
  return 2 * Math.acos(Math.min(dot, 1)) * 180 / Math.PI
}

function quantile(values: number[], share: number): number | null {
  if (!values.length)
    return null
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(share * sorted.length))]
}

function createTargets(setup: PassSetup) {
  const { analysis, solverRig, judge, report, warmupFrames } = setup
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
  return setup.requests.map((request) => {
    const found = report.surface.contact.cases.flatMap(c => c.a.part === request.a && c.b.part === request.b ? c.intervals.map(interval => ({ c, interval })) : [])
      .find(({ interval }) => Math.abs(interval.from - request.from) < 0.5 / HZ)
    if (!found)
      throw new Motion3dUsageError(`the native report has no ${request.a} / ${request.b} crossing starting at ${request.from} s`)
    const { c, interval } = found
    const a = partOf(c.a.part)
    const b = partOf(c.b.part)
    if (a.simulated === b.simulated)
      throw new Motion3dUsageError('the gap trace follows a simulated surface crossing a bone-following one')
    const [triangleA, triangleB] = [tested(interval.onset.triangles[0]), tested(interval.onset.triangles[1])]
    const [clothTriangle, body] = a.simulated ? [triangleA, b] : [triangleB, a]
    const colliders = new Set(judge.collidersOf(body.name))
    const samples = judge.samplesOf(clothTriangle)
    const entries: TracedEntry[] = samples.flatMap((sample) => {
      const { candidateStart, candidateCount, candidates } = solverRig.samples
      return Array.from({ length: candidateCount[sample] }, (_, k) => candidateStart[sample] + k).filter(entry => colliders.has(candidates[entry])).map(entry => ({ sample, entry }))
    })
    const onsetFrame = warmupFrames + Math.round(interval.from * HZ)
    const eligible = new Set(entries.map(({ entry }) => solverRig.samples.candidates[entry]))
    const corners = [0, 1, 2].map(corner => parts.triangles[clothTriangle * 3 + corner])
    const skin = corners.map(vertex => Array.from({ length: 4 }, (_, k) => ({ bone: parts.skinIndex[vertex * 4 + k], weight: parts.skinWeight[vertex * 4 + k] })).filter(({ weight }) => weight > 0))
    const particles = new Set(samples.flatMap(s => [solverRig.samples.a[s], solverRig.samples.b[s]]))
    return { request, eligible, skin, particles, check: c.check, interval, a, b, triangleA, triangleB, clothTriangle, colliders: [...colliders], samples, entries, onsetFrame }
  })
}

/** One rerun of the native recipe, with the trace, the full surface measure and the simulated motion. */
async function runPass(setup: PassSetup, rig: PassRig) {
  const { model, recipe, solverRig, judge, analysis, before, after, warmupFrames, context } = setup
  const { parts } = analysis
  const targets = createTargets(setup)
  // A twin's panel samples follow the shipped ones; those that may touch a target's bodies are traced too.
  const twinRig = (shipped: SecondarySolver['rig']) => rig.kind === 'twin' ? withPanelSamples(shipped, rig.cells) : null
  const traced = targets.map(target => ({ target, entries: [...target.entries], added: [] as TracedEntry[] }))
  const frames = targets.map(() => [] as (GapFrame & { detail: Record<string, unknown> })[])
  const rejudged: unknown[] = targets.map(() => null)
  const digest = new SimulatedRotationDigest(setup.source)
  const motion = new SimulatedMotion(setup.source)
  const surface = new MMDSurfaceContactRecorder(analysis, warmupFrames)
  const windowOf = (frame: number) => targets.filter(target => frame >= target.onsetFrame - before && frame <= target.onsetFrame + after)

  // The shipped class is patched only to find the run's one solver on its first call; then the instance is wrapped.
  const proto = SecondarySolver.prototype
  const originals = { step: proto.step, reset: proto.reset, setGravity: proto.setGravity }
  let shipped: SecondarySolver | null = null
  let tracer: SolverGapTracer | null = null
  let addedSamples: number[] = []
  const restore = () => Object.assign(proto, originals)
  const discover = (instance: SecondarySolver) => {
    if (shipped) {
      if (shipped !== instance)
        throw new Error('a second secondary solver ran during the trace')
      return
    }
    shipped = instance
    restore()
    const variant = twinRig(instance.rig)
    if (!variant) {
      tracer = new SolverGapTracer(instance, traced.flatMap(t => t.entries))
      return
    }
    // NOTICE:
    // The shipped service drives a twin solver on the panel rig, so the service stays unchanged.
    // Root cause: the service builds its solver from the rig reader and takes no rig.
    // Source: stage-ui-mmd composables/mmd/secondary/physics.ts.
    // Removal condition: the lab can hand the service a rig.
    const twin = new SecondarySolver(variant.rig, { gravity: new SolverView(instance).gravity })
    addedSamples = variant.added
    for (const t of traced) {
      const colliders = new Set(t.target.colliders)
      t.added = variant.added.flatMap(sample => Array.from({ length: variant.rig.samples.candidateCount[sample] }, (_, k) => variant.rig.samples.candidateStart[sample] + k)
        .filter(entry => colliders.has(variant.rig.samples.candidates[entry]))
        .map(entry => ({ sample, entry })))
    }
    tracer = new SolverGapTracer(twin, traced.flatMap(t => [...t.entries, ...t.added]))
    const forward = () => {
      twin.basePosition.set(instance.basePosition)
      twin.sampleBase.set(instance.sampleBase)
      twin.colliderA.set(instance.colliderA)
      twin.colliderB.set(instance.colliderB)
      twin.colliderQuaternion.set(instance.colliderQuaternion)
    }
    const back = () => {
      instance.position.set(twin.position)
      instance.swing.set(twin.swing)
    }
    const own = (name: string, value: (...args: never[]) => unknown) => Object.defineProperty(instance, name, { configurable: true, writable: true, value })
    own('step', (seconds: number) => {
      forward()
      const taken = twin.step(seconds)
      back()
      return taken
    })
    own('reset', () => {
      forward()
      twin.reset()
      back()
    })
    own('setGravity', (x: number, y: number, z: number) => twin.setGravity(x, y, z))
  }
  proto.step = function (this: SecondarySolver, seconds: number) {
    discover(this)
    return this.step(seconds)
  }
  proto.reset = function (this: SecondarySolver) {
    discover(this)
    return this.reset()
  }
  proto.setGravity = function (this: SecondarySolver, x: number, y: number, z: number) {
    discover(this)
    return this.setGravity(x, y, z)
  }

  let reader: ClearancePoseReader | null = null
  let previousSkin: Float64Array | null = null
  const unmatchedUpdates: number[] = []
  const meshWorld = new Matrix4()
  const toSimulation = new Matrix4()
  const position = new Vector3()
  const quaternion = new Quaternion()
  const scale = new Vector3()
  const unit = new Vector3(1, 1, 1)

  const onFrame = (frame: number, mesh: SkinnedMesh) => {
    digest.onFrame(frame, mesh)
    surface.onFrame(frame, mesh)
    if (frame >= warmupFrames)
      motion.record(mesh)
    const active = tracer as SolverGapTracer | null
    if (!active)
      return
    if (active.updates !== frame + 1)
      unmatchedUpdates.push(frame)
    const inWindow = windowOf(frame)
    const pose = inWindow.length || windowOf(frame + 1).length ? (reader?.mesh === mesh ? reader : (reader = new ClearancePoseReader(mesh))).read() : null
    if (pose && inWindow.length) {
      // World to the solver's frame, as the physics service builds it: the mesh's place without its scale.
      meshWorld.compose(mesh.position, mesh.quaternion, mesh.scale)
      if (mesh.parent)
        meshWorld.premultiply(mesh.parent.matrixWorld)
      meshWorld.decompose(position, quaternion, scale)
      toSimulation.compose(position, quaternion, unit).multiply(meshWorld.clone().invert())
      const toSim = (p: Vec3): Vec3 => position.set(...p).applyMatrix4(toSimulation).toArray() as Vec3
      const skinned = (vertex: number): Vec3 => {
        const out: Vec3 = [0, 0, 0]
        const [x, y, z] = [parts.bind[vertex * 3], parts.bind[vertex * 3 + 1], parts.bind[vertex * 3 + 2]]
        for (let k = 0; k < 4; k++) {
          const w = parts.skinWeight[vertex * 4 + k]
          if (w <= 0)
            continue
          const m = pose.skin.subarray(parts.skinIndex[vertex * 4 + k] * 16, parts.skinIndex[vertex * 4 + k] * 16 + 16)
          out[0] += w * (m[0] * x + m[4] * y + m[8] * z + m[12])
          out[1] += w * (m[1] * x + m[5] * y + m[9] * z + m[13])
          out[2] += w * (m[2] * x + m[6] * y + m[10] * z + m[14])
        }
        return out
      }
      const { view } = active
      let offset = 0
      for (const t of traced) {
        const width = t.entries.length + t.added.length
        const k0 = offset
        offset += width
        const { target } = t
        if (!inWindow.includes(target))
          continue
        const k = targets.indexOf(target)
        const corners = [0, 1, 2].map(corner => toSim(skinned(parts.triangles[target.clothTriangle * 3 + corner])))
        const cornerDistance = target.colliders.map(c => ({ collider: c, eligible: target.eligible.has(c), corners: corners.map(corner => view.distance(c, corner)) }))
        const meshDepth = Math.max(...cornerDistance.filter(({ eligible }) => eligible).flatMap(({ corners }) => corners.map(d => -d)))
        // The shipped entries are judged as before; the panel samples' entries are listed apart.
        const slice = (values: readonly number[] | readonly boolean[], from: number, to: number) => values.slice(k0 + from, k0 + to)
        const pick = (from: number, to: number): TracedSubstep[] => (active.last?.substeps ?? []).map(substep => ({
          at: substep.at,
          active: slice(substep.active, from, to) as boolean[],
          clearance: {
            integrated: slice(substep.clearance.integrated, from, to) as number[],
            collided: slice(substep.clearance.collided, from, to) as number[],
            contacted: slice(substep.clearance.contacted, from, to) as number[],
            final: slice(substep.clearance.final, from, to) as number[],
          },
        }))
        const detail: Record<string, unknown> = {
          scored: (frame - warmupFrames) / HZ,
          updateSeconds: active.last?.seconds ?? null,
          cornerDistance,
          samples: target.samples.map((s) => {
            const actual = view.sample(s)
            const boned = toSim(boneSample(solverRig, pose.skin, s))
            return { sample: s, actual, boneOffset: distance(actual, boned) }
          }),
          ...t.added.length ? { panel: pick(t.entries.length, width) } : {},
        }
        if (frame === target.onsetFrame) {
          const point = toSim(target.interval.onset.point)
          const nearest = target.samples.map(s => ({ sample: s, distance: distance(view.sample(s), point), radius: solverRig.samples.radius[s] }))
            .sort((x, y) => x.distance / x.radius - y.distance / y.radius)
          const cells = sheetCells(view.rig, target.particles).map((cell) => {
            const places = cell.corners.map(p => view.particle(p))
            const centre = places.reduce((sum, place) => sum.map((value, i) => value + place[i] / 4) as Vec3, [0, 0, 0] as Vec3)
            return { ...cell, centreDistance: distance(centre, point), span: Math.max(...places.map(place => distance(place, centre))), at: cellCoordinates(places, point) }
          }).sort((x, y) => x.centreDistance - y.centreDistance)
          detail.onset = {
            point,
            pointDistance: target.colliders.map(c => ({ collider: c, eligible: target.eligible.has(c), distance: view.distance(c, point) })),
            nearestSamples: nearest.slice(0, 5),
            cells,
          }
          rejudged[k] = previousSkin && judge.judge({ a: target.a, b: target.b, triangleA: target.triangleA, triangleB: target.triangleB, point: target.interval.onset.point, pose, previous: { skin: previousSkin, joints: pose.joints } })
        }
        frames[k].push({ frame, meshDepth, substeps: pick(0, t.entries.length), detail })
      }
    }
    previousSkin = pose ? Float64Array.from(pose.skin) : null
    active.armed = windowOf(frame + 1).length > 0
  }

  const git = readGitStateFromRepo(context.repoRoot)
  let result
  try {
    result = await runMotion3dScenario({ ...recipe, model, git, signal: context.signal, solver: 'secondary', recordPose: true, onFrame })
  }
  finally {
    restore()
    ;(tracer as SolverGapTracer | null)?.detach()
    for (const name of ['step', 'reset', 'setGravity'])
      shipped && Reflect.deleteProperty(shipped, name)
  }
  if (!result.pose)
    throw new Error('the rerun recorded no pose')
  return {
    git,
    result,
    targets,
    traced,
    frames,
    rejudged,
    addedSamples,
    unmatchedUpdates,
    performer: performerSha256(parsePoseRecording(result.pose.header, result.pose.data)),
    simulatedRotations: digest.digest(),
    surface: surface.measure.finish(),
    motion,
  }
}

type Pass = Awaited<ReturnType<typeof runPass>>

function passChecks(setup: PassSetup, pass: Pass) {
  return {
    performer: pass.performer === setup.report.digests.performer,
    simulatedRotations: pass.simulatedRotations === setup.report.digests.simulatedRotations,
    asset: pass.result.trace.rig.assetSha256 === setup.report.rig.assetSha256,
    oneUpdatePerFrame: pass.unmatchedUpdates.length === 0,
  }
}

function crossingsOf(setup: PassSetup, pass: Pass) {
  const { solverRig } = setup
  return pass.targets.map((target, k) => {
    const frames = pass.frames[k]
    const onset = frames.find(frame => frame.frame === target.onsetFrame)?.detail.onset as { nearestSamples: { distance: number, radius: number }[], pointDistance: { eligible: boolean, distance: number }[], cells: { at: { across: number, down: number, offset: number } | null }[] } | undefined
    const nearest = onset?.nearestSamples[0]
    const deepest = (eligible: boolean) => {
      const depths = onset?.pointDistance.filter(entry => entry.eligible === eligible).map(entry => -entry.distance) ?? []
      return depths.length ? Math.max(...depths) : null
    }
    // The cell whose footprint holds the crossing, nearest its plane.
    const held = (onset?.cells ?? []).flatMap(cell => cell.at && cell.at.across >= 0 && cell.at.across <= 1 && cell.at.down >= 0 && cell.at.down <= 1 ? [Math.abs(cell.at.offset)] : [])
    const facts = { nearestShare: nearest ? nearest.distance / nearest.radius : null, eligibleDepth: deepest(true), disabledDepth: deepest(false), nearestRadius: nearest?.radius ?? null, sheetOffset: held.length ? Math.min(...held) : null }
    const rejudged = pass.rejudged[k] as { cause: string, evidence: Record<string, number> } | null
    return {
      check: target.check,
      a: target.a.name,
      b: target.b.name,
      native: { from: target.interval.from, to: target.interval.to, peakDepth: target.interval.peakDepth, triangles: target.interval.onset.triangles, cause: target.interval.onset.cause },
      rejudged,
      rejudgedMatches: rejudged !== null && rejudged.cause === target.interval.onset.cause.cause && JSON.stringify(rejudged.evidence) === JSON.stringify(target.interval.onset.cause.evidence),
      onsetFrame: target.onsetFrame,
      triangleSkin: target.skin,
      colliders: target.colliders.map(c => ({ collider: c, eligible: target.eligible.has(c), shape: solverRig.colliders[c].shape, bone: solverRig.colliders[c].bone })),
      samples: target.samples.map(s => ({ sample: s, a: solverRig.samples.a[s], b: solverRig.samples.b[s], t: solverRig.samples.t[s], radius: solverRig.samples.radius[s], carrier: solverRig.samples.carrier[s] })),
      entries: target.entries.map(({ sample, entry }) => ({ sample, entry, collider: solverRig.samples.candidates[entry], radius: solverRig.samples.radius[sample], allowance: solverRig.samples.allowance[entry], carried: solverRig.samples.carrier[sample] >= 0 })),
      panelEntries: pass.traced[k].added,
      onset: facts,
      summary: summarizeGap(frames.filter(frame => frame.frame <= target.onsetFrame), target.entries.length, facts),
      afterOnset: summarizeGap(frames.filter(frame => frame.frame > target.onsetFrame), target.entries.length, { ...facts, nearestShare: null, sheetOffset: null }),
      frames,
    }
  })
}

/** Each surface case's frames, longest interval and deepest crossing, keyed by check and parts. */
function caseTable(pass: Pass) {
  return new Map(pass.surface.cases.map(c => [`${c.check} ${c.kind} ${c.a.part} ${c.b.part}`, { frames: c.frames, longest: c.longest.seconds, deepest: c.deepest.depth, intervals: c.intervals.map(interval => ({ from: interval.from, to: interval.to, peakDepth: interval.peakDepth })) }]))
}

/** The panel pass against the baseline: the target crossings, every other case that changed, and the simulated motion. */
function comparePasses(baseline: Pass, panel: Pass) {
  const before = caseTable(baseline)
  const after = caseTable(panel)
  const keys = [...new Set([...before.keys(), ...after.keys()])].sort()
  const changed = keys.flatMap((key) => {
    const x = before.get(key)
    const y = after.get(key)
    if (x && y && x.frames === y.frames && x.longest === y.longest && x.deepest === y.deepest)
      return []
    return [{ case: key, baseline: x ? { frames: x.frames, longest: x.longest, deepest: x.deepest } : null, panel: y ? { frames: y.frames, longest: y.longest, deepest: y.deepest } : null }]
  })
  const targets = baseline.targets.map((target) => {
    const key = `${target.check} crossing ${target.a.name} ${target.b.name}`
    const near = (table: Map<string, ReturnType<typeof caseTable> extends Map<string, infer V> ? V : never>) =>
      (table.get(key)?.intervals ?? []).filter(interval => interval.to >= target.interval.from - 1 && interval.from <= target.interval.to + 1)
    return { case: key, window: [target.interval.from - 1, target.interval.to + 1], baseline: near(before), panel: near(after) }
  })
  // Per scored frame, the largest frame-to-frame turn of any simulated bone, and the largest turn between the passes.
  const speed = (motion: SimulatedMotion) => motion.rotations.slice(1).map((values, f) => Math.max(...motion.bones.map((_, i) => turn(values, i * 4, motion.rotations[f], i * 4))))
  const stats = (values: number[]) => ({ p95: quantile(values, 0.95), max: values.length ? Math.max(...values) : null, mean: values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null })
  const divergence = panel.motion.rotations.map((values, f) => Math.max(...panel.motion.bones.map((_, i) => turn(values, i * 4, baseline.motion.rotations[f], i * 4))))
  return {
    targets,
    changedCases: changed,
    motion: {
      units: 'degrees per frame at 60 Hz, largest over simulated bones',
      baselineSpeed: stats(speed(baseline.motion)),
      panelSpeed: stats(speed(panel.motion)),
      divergence: stats(divergence),
      divergedFrames: divergence.filter(value => value > 0).length,
    },
  }
}

async function trace(options: { native: string, model: string, recipeArgs: string[], recipe: ReturnType<typeof runRecipeFrom>, onsets: OnsetRequest[], before: number, after: number, panel: boolean, twinCheck: boolean, out: string }, context: Motion3dCliContext): Promise<number> {
  const { native, model, recipe, before, after } = options
  const report = JSON.parse(await readFile(join(native, 'secondary-report.json'), 'utf8')) as NativeReport
  const analysis = await analyseSurfaceModel(model, 'secondary')
  const { solverRig } = analysis
  if (!solverRig)
    throw new Error('the surface analysis read no secondary solver tables')
  const setup: PassSetup = {
    model,
    recipe,
    report,
    analysis,
    solverRig,
    judge: new SolverCauseJudge(analysis.parts, solverRig),
    source: await loadSecondarySource(model, 'secondary'),
    requests: options.onsets,
    before,
    after,
    warmupFrames: Math.round(recipe.warmupSeconds * HZ),
    context,
  }
  const baseline = await runPass(setup, { kind: 'shipped' })
  const checks: Record<string, boolean> = passChecks(setup, baseline)
  const crossings = crossingsOf(setup, baseline)
  // The twin with no panel sample must reproduce the shipped run, or a panel comparison means nothing.
  let twinCheck = null
  if (options.twinCheck) {
    const twin = await runPass(setup, { kind: 'twin', cells: [] })
    twinCheck = passChecks(setup, twin)
    checks.twinReproduces = Object.values(twinCheck).every(Boolean)
  }
  let panel = null
  if (options.panel) {
    // The cell nearest each support gap's crossing point, among the cells of the triangle's samples.
    const cells = crossings.flatMap((crossing) => {
      if (crossing.summary.verdict !== 'support-gap' && crossing.summary.verdict !== 'mesh-off-sheet')
        return []
      const found = (crossing.frames.find(frame => frame.frame === crossing.onsetFrame)?.detail.onset as { cells: (SheetCell & { centreDistance: number, span: number })[] }).cells
      return found.length ? [found[0]] : []
    })
    if (cells.length) {
      const pass = await runPass(setup, { kind: 'twin', cells })
      panel = { cells, addedSamples: pass.addedSamples, checks: passChecks(setup, pass), crossings: crossingsOf(setup, pass).map(({ frames, ...rest }) => ({ ...rest, frames: frames.map(({ frame, meshDepth, detail }) => ({ frame, meshDepth, panel: detail.panel ?? null })) })), comparison: comparePasses(baseline, pass) }
    }
  }
  const out = {
    kind: REPORT_KIND,
    version: REPORT_VERSION,
    run: { revision: baseline.git.gitSha, dirty: baseline.git.dirty, command: ['lab:motion3d', 'secondary-gap', ...process.argv.slice(3)], native, recipe: options.recipeArgs, assetSha256: baseline.result.trace.rig.assetSha256 ?? null },
    units: 'model units in the solver frame; clearance is distance to the body surface less sample radius plus rest allowance, negative inside',
    window: { before, after },
    digests: { performer: baseline.performer, simulatedRotations: baseline.simulatedRotations },
    checks,
    twinCheck,
    crossings,
    panel,
  }
  await mkdir(dirname(options.out), { recursive: true })
  await writeFile(options.out, `${JSON.stringify(out, null, 2)}\n`)
  console.info(`lab:motion3d secondary-gap: wrote ${options.out}`)
  for (const crossing of crossings)
    console.info(`  ${crossing.a} / ${crossing.b} at ${crossing.native.from} s: ${crossing.summary.verdict} (${crossing.summary.reason}); after onset ${crossing.afterOnset.verdict}; rejudged ${crossing.rejudged?.cause ?? 'not run'}${crossing.rejudgedMatches ? ' as reported' : ' DIFFERS'}`)
  if (options.panel)
    console.info(panel ? `  panel samples ${panel.addedSamples.join(', ')} on ${panel.cells.length} cell(s); ${panel.comparison.changedCases.length} surface cases changed` : '  panel: no support gap to test')
  const failed = Object.entries(checks).filter(([, ok]) => !ok)
  console.info(failed.length ? `  CHECKS FAILED: ${failed.map(([key]) => key).join(', ')}` : '  checks: rerun performer, simulated rotations and asset match the native report; one update per frame')
  return failed.length || crossings.some(crossing => !crossing.rejudgedMatches) ? 1 : 0
}
