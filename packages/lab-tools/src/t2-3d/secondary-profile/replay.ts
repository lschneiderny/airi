import type { SecondaryRig } from '@proj-airi/motion-driver-humanoid/secondary-solver'

import type { Clock, FrameInputs, SolverCapture, StageUpdate } from './instrument'

import { createHash } from 'node:crypto'

import { SecondarySolver } from '@proj-airi/motion-driver-humanoid/secondary-solver'

import { solverInternals } from '../solver-internals'
import { instrumentSolver, writeInputs } from './instrument'

function bytes(values: Float64Array | Int32Array): Uint8Array {
  return new Uint8Array(values.buffer, values.byteOffset, values.byteLength)
}

/** A digest of the solver's outputs: every particle position and every bone swing, bit for bit. */
export function outputDigest(solver: SecondarySolver): string {
  return createHash('sha256').update(bytes(solver.position)).update(bytes(solver.swing)).digest('hex')
}

/** A digest of one update's frame inputs and seconds, bit for bit. */
export function inputDigest(inputs: FrameInputs, seconds: number): string {
  const hash = createHash('sha256')
  for (const values of [inputs.basePosition, inputs.sampleBase, inputs.colliderA, inputs.colliderB, inputs.colliderQuaternion, Float64Array.of(seconds)])
    hash.update(bytes(values))
  return hash.digest('hex')
}

/** A digest of every table of a rig, so two reports can tell whether they simulated the same rig. */
export function rigDigest(rig: SecondaryRig): string {
  const hash = createHash('sha256')
  const visit = (value: unknown): void => {
    if (value instanceof Float64Array || value instanceof Int32Array || value instanceof Uint8Array || value instanceof Int8Array) {
      hash.update(value.constructor.name)
      hash.update(new Uint8Array(value.buffer, value.byteOffset, value.byteLength))
    }
    else if (typeof value === 'number') {
      hash.update(bytes(Float64Array.of(value)))
    }
    else if (value && typeof value === 'object') {
      for (const key of Object.keys(value).sort()) {
        hash.update(key)
        visit((value as Record<string, unknown>)[key])
      }
    }
  }
  visit(rig)
  return hash.digest('hex')
}

export interface ReplayResult {
  /** Per step, the output digest. */
  readonly outputs: string[]
  readonly substeps: number[]
  /** Per step, the whole `step` call in milliseconds, read outside the solver. */
  readonly stepMs: Float64Array
  /** With `profile`, per step each stage's exclusive time and calls. */
  readonly stages: StageUpdate[] | null
  readonly clockReads: number[] | null
}

/**
 * Feeds a captured run's calls to a fresh solver on the captured rig. Without `profile` the solver is the shipped class
 * untouched; with it, `instrumentSolver` times its stages. Either way each `step` is timed from outside, and its outputs
 * are digested after the timer stops.
 */
export function replayCapture(capture: SolverCapture, options: { profile?: boolean, clock?: Clock } = {}): ReplayResult {
  const clock = options.clock ?? (() => performance.now())
  const solver = new SecondarySolver(capture.rig, { gravity: [...capture.gravity] })
  const profile = options.profile ? instrumentSolver(solver, clock) : null
  const steps = capture.events.filter(event => event.kind === 'step').length
  const stepMs = new Float64Array(steps)
  const outputs: string[] = []
  const substeps: number[] = []
  try {
    for (const event of capture.events) {
      if (event.kind === 'gravity') {
        solver.setGravity(...event.gravity)
        continue
      }
      writeInputs(solver, event.inputs)
      if (event.kind === 'reset') {
        solver.reset()
        continue
      }
      const start = clock()
      const taken = solver.step(event.seconds)
      stepMs[substeps.length] = clock() - start
      substeps.push(taken)
      outputs.push(outputDigest(solver))
    }
  }
  finally {
    profile?.detach()
  }
  return { outputs, substeps, stepMs, stages: profile?.updates ?? null, clockReads: profile?.clockReads ?? null }
}

/** Work one update did, read from the solver after its `step`. Counts, not time. */
export interface WorkCounts {
  readonly substeps: number
  /**
   * Sample-to-collider tests each substep runs: the active candidates of every sample that can move. `solveCollisions`
   * skips a sample whose particles cannot move, so its candidates are not counted.
   */
  readonly activeCandidates: number
  /** Sample-to-sample contact pairs each substep runs. */
  readonly contactPairs: number
  /** Per joint group, active candidates of its samples. */
  readonly candidatesByGroup: Map<number, number>
  /** Per unordered pair of joint groups (`low|high`), contact pairs between them. */
  readonly contactsByGroupPair: Map<string, number>
}

/** Replays the capture untimed and reads each update's work counts. Also returns its output digests, to check them. */
export function countWork(capture: SolverCapture): { counts: WorkCounts[], outputs: string[] } {
  const solver = new SecondarySolver(capture.rig, { gravity: [...capture.gravity] })
  const view = solverInternals(solver)
  const { samples, inverseMass } = capture.rig
  const counts: WorkCounts[] = []
  const outputs: string[] = []
  for (const event of capture.events) {
    if (event.kind === 'gravity') {
      solver.setGravity(...event.gravity)
      continue
    }
    writeInputs(solver, event.inputs)
    if (event.kind === 'reset') {
      solver.reset()
      continue
    }
    const substeps = solver.step(event.seconds)
    outputs.push(outputDigest(solver))
    const candidatesByGroup = new Map<number, number>()
    let activeCandidates = 0
    // A step without substeps searches nothing and leaves the last update's lists in place; it did no work.
    if (substeps > 0) {
      for (let s = 0; s < samples.count; s++) {
        const t = samples.t[s]
        // The share `solveCollisions` computes; at 0 it skips the sample's candidates.
        const share = inverseMass[samples.a[s]] * (1 - t) ** 2 + inverseMass[samples.b[s]] * t ** 2
        const active = share === 0 ? 0 : view.activeCount[s]
        activeCandidates += active
        if (active)
          candidatesByGroup.set(samples.group[s], (candidatesByGroup.get(samples.group[s]) ?? 0) + active)
      }
    }
    const contactsByGroupPair = new Map<string, number>()
    const contactPairs = substeps > 0 ? view.contactCount : 0
    for (let k = 0; k < contactPairs; k++) {
      const a = samples.group[view.contactPairs[k * 2]]
      const b = samples.group[view.contactPairs[k * 2 + 1]]
      const key = `${Math.min(a, b)}|${Math.max(a, b)}`
      contactsByGroupPair.set(key, (contactsByGroupPair.get(key) ?? 0) + 1)
    }
    counts.push({ substeps, activeCandidates, contactPairs, candidatesByGroup, contactsByGroupPair })
  }
  return { counts, outputs }
}
