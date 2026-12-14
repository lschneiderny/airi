import type { SecondaryRig } from '@proj-airi/motion-driver-humanoid/secondary-solver'

import { SecondarySolver } from '@proj-airi/motion-driver-humanoid/secondary-solver'

/** What the solver spends an update on, by the method that does it. */
export type StageCategory = 'collision search' | 'collision resolution' | 'integration' | 'constraints' | 'inputs' | 'output' | 'remaining'

export interface StageSpec {
  readonly id: string
  readonly category: StageCategory
  /** The solver method whose own time, without the stages it calls, this stage measures. */
  readonly method: SolverMethod
  /** For `solveSegments`, the pass this stage times. */
  readonly pass?: 'joints' | 'lengths' | 'record'
  readonly description: string
}

/**
 * The solver methods the profiler times. Each is a method of the shipped `SecondarySolver` that the solver calls through
 * `this`, so a wrapper set on one instance shadows it there and nowhere else.
 */
export const SOLVER_METHODS = ['step', 'findCandidates', 'findContacts', 'keepContactSides', 'substep', 'interpolateColliders', 'solveSegments', 'solveLinks', 'solveBends', 'solveTethers', 'solveCollisions', 'solveContacts'] as const
export type SolverMethod = typeof SOLVER_METHODS[number]

/**
 * Exclusive stages: each one's time leaves out the stages it calls, so the stages of an update sum to its whole `step`.
 * Work a stage does in helpers it calls without a wrapper (for example `placeCarried` or `bend`) stays in that stage.
 */
export const STAGES: readonly StageSpec[] = [
  { id: 'search.colliders', category: 'collision search', method: 'findCandidates', description: 'Once per update: the colliders each sample may reach between the last update\'s inputs and this one\'s.' },
  { id: 'search.contacts', category: 'collision search', method: 'findContacts', description: 'Once per update: the sample pairs of different joint groups that may touch, on a grid.' },
  { id: 'search.contactSides', category: 'collision search', method: 'keepContactSides', description: 'Once per update: the side each contact pair keeps, carried from the last update.' },
  { id: 'inputs.interpolate', category: 'inputs', method: 'interpolateColliders', description: 'Per substep: collider ends and box axes at the substep\'s time.' },
  { id: 'integration', category: 'integration', method: 'substep', description: 'Per substep, the substep\'s own work: base positions at its time, damping, gravity, the move, the new velocity and the length give-back.' },
  { id: 'constraints.joints', category: 'constraints', method: 'solveSegments', pass: 'joints', description: 'Per substep: bone lengths, springs and joint limits.' },
  { id: 'constraints.links', category: 'constraints', method: 'solveLinks', description: 'Per substep: sideways links.' },
  { id: 'constraints.bends', category: 'constraints', method: 'solveBends', description: 'Per substep: bend limits of sheet rows.' },
  { id: 'constraints.tethers', category: 'constraints', method: 'solveTethers', description: 'Per substep: long range attachments.' },
  { id: 'resolution.colliders', category: 'collision resolution', method: 'solveCollisions', description: 'Per substep: pushes each sample out of its active colliders.' },
  { id: 'resolution.contacts', category: 'collision resolution', method: 'solveContacts', description: 'Per substep: pushes each contact pair apart.' },
  { id: 'constraints.lengths', category: 'constraints', method: 'solveSegments', pass: 'lengths', description: 'Per substep: the last word on bone lengths.' },
  { id: 'output.record', category: 'output', method: 'solveSegments', pass: 'record', description: 'Once per update: each bone\'s swing.' },
  { id: 'remaining', category: 'remaining', method: 'step', description: 'The rest of `step`: carry arithmetic, the first update\'s reset, remembering the inputs, and the substep loop.' },
]

/** Fields of the solver this lab tool reads although the solver keeps them private. */
interface SolverInternals {
  gravity: [number, number, number]
  contactCount: number
  contactPairs: Int32Array
  activeCount: Int32Array
}

// NOTICE:
// Reads private solver state and times private methods by name, so the shipped solver carries no hook.
// Root cause: the solver exposes no stage timings or work counts.
// Source: motion-driver-humanoid secondary-solver/solver.ts; `assertSolverShape` fails on a rename.
// Removal condition: the solver gains a zero-cost public diagnostics view.
export function internals(solver: SecondarySolver): SolverInternals {
  return solver as unknown as SolverInternals
}

/** Throws unless every timed method and read field exists on the solver, so a rename fails here and not silently. */
export function assertSolverShape(solver: SecondarySolver): void {
  const proto = Object.getPrototypeOf(solver) as Record<string, unknown>
  const missing = SOLVER_METHODS.filter(name => typeof proto[name] !== 'function')
  const view = internals(solver)
  if (!Array.isArray(view.gravity))
    missing.push('gravity' as SolverMethod)
  if (typeof view.contactCount !== 'number')
    missing.push('contactCount' as SolverMethod)
  if (!(view.contactPairs instanceof Int32Array))
    missing.push('contactPairs' as SolverMethod)
  if (!(view.activeCount instanceof Int32Array))
    missing.push('activeCount' as SolverMethod)
  if (missing.length)
    throw new Error(`the secondary solver no longer has ${missing.join(', ')}; update the profiler's stage table`)
}

export type Clock = () => number

/** Per update, each stage's exclusive milliseconds and how often it ran. */
export interface StageUpdate {
  readonly ms: Float64Array
  readonly calls: Int32Array
}

export interface SolverProfile {
  /** One entry per `step`, in order. */
  readonly updates: StageUpdate[]
  /** Timer reads per update, for the observer's own cost. */
  readonly clockReads: number[]
  /** Removes every wrapper from the instance. */
  detach: () => void
}

const STAGE_OF_METHOD = new Map(SOLVER_METHODS.map(method => [method, STAGES.findIndex(stage => stage.method === method)]))
const STAGE_OF_PASS = new Map(STAGES.flatMap((stage, index) => stage.pass ? [[stage.pass as unknown, index] as const] : []))

/**
 * Times one solver instance's stages by wrapping its methods on the instance itself. The class and every other instance
 * stay as shipped. Each wrapper reads the clock on entry and exit and keeps a stack, so a stage's time leaves out the
 * stages it calls and nothing is counted twice. The wrappers pass arguments and results through unchanged.
 */
export function instrumentSolver(solver: SecondarySolver, clock: Clock = () => performance.now()): SolverProfile {
  assertSolverShape(solver)
  const proto = Object.getPrototypeOf(solver) as Record<SolverMethod, (...args: unknown[]) => unknown>
  const updates: StageUpdate[] = []
  const clockReads: number[] = []
  let current: StageUpdate | null = null
  let reads = 0
  // The open stages: their index, start and the time spent in stages they called.
  const stackStage: number[] = []
  const stackStart: number[] = []
  const stackChild: number[] = []
  for (const method of SOLVER_METHODS) {
    const original = proto[method]
    const wrapper = function (this: SecondarySolver, ...args: unknown[]) {
      if (method === 'step') {
        current = { ms: new Float64Array(STAGES.length), calls: new Int32Array(STAGES.length) }
        reads = 0
      }
      const stage = method === 'solveSegments' ? STAGE_OF_PASS.get(args[0]) ?? -1 : STAGE_OF_METHOD.get(method) ?? -1
      stackStage.push(stage)
      stackChild.push(0)
      stackStart.push(clock())
      let result: unknown
      try {
        result = original.apply(this, args)
      }
      finally {
        const end = clock()
        reads += 2
        const elapsed = end - stackStart.pop()!
        const child = stackChild.pop()!
        stackStage.pop()
        if (current && stage >= 0) {
          current.ms[stage] += elapsed - child
          current.calls[stage]++
        }
        if (stackChild.length)
          stackChild[stackChild.length - 1] += elapsed
        if (method === 'step' && current) {
          updates.push(current)
          clockReads.push(reads)
          current = null
        }
      }
      return result
    }
    Object.defineProperty(solver, method, { value: wrapper, configurable: true, writable: true })
  }
  return {
    updates,
    clockReads,
    detach: () => {
      for (const method of SOLVER_METHODS)
        Reflect.deleteProperty(solver, method)
    },
  }
}

/** One solver call as the service made it, with the frame inputs it wrote first. */
export type CapturedEvent
  = | { readonly kind: 'gravity', readonly gravity: readonly [number, number, number] }
    | { readonly kind: 'reset' | 'step', readonly seconds: number, readonly inputs: FrameInputs }

export interface FrameInputs {
  readonly basePosition: Float64Array
  readonly sampleBase: Float64Array
  readonly colliderA: Float64Array
  readonly colliderB: Float64Array
  readonly colliderQuaternion: Float64Array
}

export interface SolverCapture {
  readonly rig: SecondaryRig
  /** The gravity the solver had before its first call. */
  readonly gravity: readonly [number, number, number]
  readonly events: CapturedEvent[]
  /** Per `step` event, a digest of the solver's outputs (`position`, `swing`) and its substep count after it. */
  readonly outputs: string[]
  /** Per `step` event, a digest of its frame inputs and seconds. */
  readonly inputDigests: string[]
  readonly substeps: number[]
}

export function readInputs(solver: SecondarySolver): FrameInputs {
  return {
    basePosition: Float64Array.from(solver.basePosition),
    sampleBase: Float64Array.from(solver.sampleBase),
    colliderA: Float64Array.from(solver.colliderA),
    colliderB: Float64Array.from(solver.colliderB),
    colliderQuaternion: Float64Array.from(solver.colliderQuaternion),
  }
}

export function writeInputs(solver: SecondarySolver, inputs: FrameInputs): void {
  solver.basePosition.set(inputs.basePosition)
  solver.sampleBase.set(inputs.sampleBase)
  solver.colliderA.set(inputs.colliderA)
  solver.colliderB.set(inputs.colliderB)
  solver.colliderQuaternion.set(inputs.colliderQuaternion)
}

/**
 * Records every call the code inside `run` makes on a `SecondarySolver`: the frame inputs and seconds of each `reset`
 * and `step`, each gravity change, and a digest of the outputs after each step. It patches the class's `step`, `reset`
 * and `setGravity` for the duration of `run` only and restores them before it returns. With `instrument`, the solver
 * is also timed by stage as `instrumentSolver` times it. Exactly one solver may be used inside `run`.
 */
export async function captureSolver<T>(run: () => Promise<T>, digest: (solver: SecondarySolver) => string, inputDigest: (inputs: FrameInputs, seconds: number) => string, options: { instrument?: boolean } = {}): Promise<{ result: T, capture: SolverCapture, profile: SolverProfile | null }> {
  const proto = SecondarySolver.prototype
  const originals = { step: proto.step, reset: proto.reset, setGravity: proto.setGravity }
  let solver: SecondarySolver | null = null
  let gravity: readonly [number, number, number] = [0, 0, 0]
  let profile: SolverProfile | null = null
  const events: CapturedEvent[] = []
  const outputs: string[] = []
  const inputDigests: string[] = []
  const substeps: number[] = []
  let compliance: Float64Array | null = null
  let stepping = false
  /** Answers true when this call is the first sight of the instance. */
  const seen = (instance: SecondarySolver): boolean => {
    if (solver === instance)
      return false
    if (solver)
      throw new Error('a second secondary solver stepped during the capture; the profiler follows one')
    solver = instance
    assertSolverShape(instance)
    gravity = [...internals(instance).gravity]
    compliance = Float64Array.from(instance.rig.segments.restoreCompliance)
    if (options.instrument)
      profile = instrumentSolver(instance)
    return true
  }
  proto.setGravity = function (this: SecondarySolver, x: number, y: number, z: number) {
    seen(this)
    events.push({ kind: 'gravity', gravity: [x, y, z] })
    return originals.setGravity.call(this, x, y, z)
  }
  proto.reset = function (this: SecondarySolver) {
    seen(this)
    // The first `step` resets by itself; that reset belongs to the step and is not a call of its own.
    if (!stepping)
      events.push({ kind: 'reset', seconds: 0, inputs: readInputs(this) })
    return originals.reset.call(this)
  }
  proto.step = function (this: SecondarySolver, seconds: number): number {
    // The profiler's wrappers sit on the instance; a first step that arrived here before them goes through them, and
    // they call back here.
    if (seen(this) && options.instrument)
      return this.step(seconds)
    const inputs = readInputs(this)
    events.push({ kind: 'step', seconds, inputs })
    inputDigests.push(inputDigest(inputs, seconds))
    stepping = true
    let taken: number
    try {
      taken = originals.step.call(this, seconds)
    }
    finally {
      stepping = false
    }
    substeps.push(taken)
    outputs.push(digest(this))
    return taken
  }
  try {
    const result = await run()
    if (!solver)
      throw new Error('no secondary solver ran during the capture; run the scenario with the secondary solver')
    const used = solver as SecondarySolver
    if (compliance && !(compliance as Float64Array).every((value, k) => Object.is(value, used.rig.segments.restoreCompliance[k])))
      throw new Error('the rig\'s springs changed during the capture, so a replay from its final tables would differ')
    return { result, capture: { rig: used.rig, gravity, events, outputs, inputDigests, substeps }, profile }
  }
  finally {
    proto.step = originals.step
    proto.reset = originals.reset
    proto.setGravity = originals.setGravity
    ;(profile as SolverProfile | null)?.detach()
  }
}
