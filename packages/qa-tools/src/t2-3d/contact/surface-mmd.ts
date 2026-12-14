import type { MMD } from '@moeru/three-mmd'
import type { SkinnedMesh } from 'three'

import type { Side } from '../clearance/analysis'
import type { ClearancePose } from '../clearance/measure'
import type { HeadlessMMDSolver } from '../runner/loader'
import type { SurfaceSolverRig } from './surface-cause'
import type { SurfaceCause, SurfaceCauseInput, SurfaceCauseJudge } from './surface-contact'
import type { SurfaceGarment, SurfaceMeshSource, SurfaceParts } from './surface-parts'

import { PmxObject } from '@moeru/three-mmd'
import { MMDBody } from '@proj-airi/stage-ui-mmd/composables/mmd/body'
import { MMDFramePipeline } from '@proj-airi/stage-ui-mmd/composables/mmd/frame-pipeline'
import { readMMDRigProfile } from '@proj-airi/stage-ui-mmd/composables/mmd/rig'
import { readMMDSecondaryRig } from '@proj-airi/stage-ui-mmd/composables/mmd/secondary'
import { AnimationMixer } from 'three'

import { ClearancePoseReader, readClearanceSource } from '../clearance/mmd'
import { loadHeadlessMMD } from '../runner/loader'
import { readSecondarySource } from '../secondary/mmd'
import { SolverCauseJudge } from './surface-cause'
import { SurfaceContactMeasure } from './surface-contact'
import { analyseSurfaceParts } from './surface-parts'

/** The rest settle, as the clearance analysis settles: frames stepped with no motion stages, and the rest frames read. */
const SETTLE_FRAMES = 180
const REST_FROM = 120
const REST_EVERY = 10

/** What the surface measure needs from a model, read from its own copy so the measured run stays untouched. */
export interface SurfaceAnalysis {
  readonly parts: SurfaceParts
  /** The body model's garments, as the run's body must build them too. */
  readonly garments: readonly SurfaceGarment[]
  /** Settled rest poses: the bind pose with hair and cloth settled under the run's physics. */
  readonly rest: readonly ClearancePose[]
  /** Rest frames left out of `rest` because a bone's skinning matrix was not finite. */
  readonly restNonFinite: number
  /** The secondary solver's collision tables, or null under Bullet, whose contacts the report does not trace. */
  readonly solverRig: SurfaceSolverRig | null
}

/** Judges only what needs no solver: under Bullet, every crossing that involves hair or cloth is uncertain. */
export class UntracedCauseJudge implements SurfaceCauseJudge {
  judge(input: SurfaceCauseInput): SurfaceCause {
    if (!input.a.simulated && !input.b.simulated)
      return { cause: 'pose', reason: 'both surfaces follow bones', evidence: {} }
    return { cause: 'uncertain', reason: 'Bullet\'s contacts are not traced', evidence: {} }
  }
}

/** Reads the surface source: the clearance source, the rig's upper leg bones, and the bones that copy another in full. */
export function readSurfaceSource(mmd: MMD): SurfaceMeshSource {
  const rig = readMMDRigProfile(mmd.pmx)
  const legOf = (side: Side) => {
    const name = rig.bones[`${side}UpperLeg`]
    const index = name === undefined ? -1 : mmd.pmx.bones.findIndex(bone => bone.name === name)
    return index < 0 ? null : index
  }
  const follows = mmd.pmx.bones.map(bone => bone.appendTransform && (bone.flag & PmxObject.Bone.Flag.HasAppendRotate) !== 0 && bone.appendTransform.ratio === 1 ? bone.appendTransform.parentIndex : -1)
  const clothJoints = mmd.pmx.joints.flatMap((joint) => {
    const a = mmd.pmx.rigidBodies[joint.rigidbodyIndexA]
    const b = mmd.pmx.rigidBodies[joint.rigidbodyIndexB]
    return a && b && a.physicsMode !== 0 && b.physicsMode !== 0 ? [[a.boneIndex, b.boneIndex] as const] : []
  })
  return { ...readClearanceSource(mmd), clothJoints, legs: { left: legOf('left'), right: legOf('right') }, follows }
}

/** The secondary solver's collision tables of a loaded model, as its physics service reads them, in bind space. */
export function readSurfaceSolverRig(mmd: MMD): SurfaceSolverRig {
  const tables = readMMDSecondaryRig(mmd.pmx)
  const m = mmd.mesh.bindMatrix.elements
  const toBind = (values: Float64Array) => {
    const out = new Float64Array(values.length)
    for (let i = 0; i < values.length / 3; i++) {
      const [x, y, z] = [values[i * 3], values[i * 3 + 1], values[i * 3 + 2]]
      out[i * 3] = m[0] * x + m[4] * y + m[8] * z + m[12]
      out[i * 3 + 1] = m[1] * x + m[5] * y + m[9] * z + m[13]
      out[i * 3 + 2] = m[2] * x + m[6] * y + m[10] * z + m[14]
    }
    return out
  }
  const { bodies } = readSecondarySource(mmd)
  const { samples } = tables.rig
  return {
    samples: { ...samples, rest: toBind(samples.rest) },
    segmentBone: tables.segmentBone,
    segmentTo: tables.rig.segments.to,
    particleRest: toBind(tables.restPosition),
    particleAnchor: tables.particleAnchor,
    colliders: Array.from(tables.colliderBody, body => ({ bone: bodies[body].bone, shape: bodies[body].shape, size: bodies[body].size, rest: bodies[body].rest })),
  }
}

/**
 * Analyses a model for the surface measure on its own copy: classifies its triangles into parts with the garments its
 * body model builds, reads the secondary solver's tables, and settles the copy for 3 s with no motion stages to read
 * the rest poses, as the clearance analysis does.
 */
export async function analyseSurfaceModel(model: string, solver: HeadlessMMDSolver): Promise<SurfaceAnalysis> {
  const loaded = await loadHeadlessMMD(model, solver)
  const { mmd } = loaded
  const mixer = new AnimationMixer(mmd.mesh)
  const pipeline = new MMDFramePipeline({ mmd, mixer })
  try {
    const rig = readMMDRigProfile(mmd.pmx)
    const body = new MMDBody(mmd, rig, { modelKey: 'qa-surface-analysis', input: () => null })
    const garments = (body.bodyModel?.model.garments ?? []).map(garment => ({ bones: [...garment.bones], anchor: garment.anchor }))
    const parts = analyseSurfaceParts(readSurfaceSource(mmd), garments)
    const solverRig = solver === 'secondary' ? readSurfaceSolverRig(mmd) : null
    const reader = new ClearancePoseReader(mmd.mesh)
    const rest: ClearancePose[] = []
    let restNonFinite = 0
    for (let frame = 0; frame < SETTLE_FRAMES; frame++) {
      pipeline.step(1 / 60)
      if (frame >= REST_FROM && frame % REST_EVERY === 0) {
        const pose = reader.read()
        if (pose.skin.every(Number.isFinite))
          rest.push({ skin: Float64Array.from(pose.skin), joints: Float64Array.from(pose.joints) })
        else
          restNonFinite++
      }
    }
    return { parts, garments, rest, restNonFinite, solverRig }
  }
  finally {
    pipeline.dispose()
    mixer.uncacheRoot(mmd.mesh)
    loaded.dispose()
  }
}

/** Measures every scored frame of a run through the runner's read-only `onFrame` hook. */
export class MMDSurfaceContactRecorder {
  readonly measure: SurfaceContactMeasure
  private reader: ClearancePoseReader | null = null
  /** A scored frame posed a bone with a non-finite skinning matrix. */
  nonFinite = false

  constructor(analysis: SurfaceAnalysis, private readonly warmupFrames: number) {
    this.measure = new SurfaceContactMeasure(analysis.parts, analysis.solverRig ? new SolverCauseJudge(analysis.parts, analysis.solverRig) : new UntracedCauseJudge())
    analysis.rest.forEach(pose => this.measure.rest(pose))
  }

  readonly onFrame = (frame: number, mesh: SkinnedMesh): void => {
    const scored = frame - this.warmupFrames
    if (scored < 0)
      return
    if (this.reader?.mesh !== mesh)
      this.reader = new ClearancePoseReader(mesh)
    const pose = this.reader.read()
    this.nonFinite ||= !pose.skin.every(Number.isFinite)
    this.measure.sample(scored, pose)
  }
}
