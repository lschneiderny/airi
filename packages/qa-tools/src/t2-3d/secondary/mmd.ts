import type { MMD } from '@moeru/three-mmd'
import type { SkinnedMesh } from 'three'

import type { HeadlessMMDSolver } from '../runner/loader'
import type { Motion3dSecondary, SecondaryJumpCue, SecondarySource } from './measure'

import { createHash } from 'node:crypto'

import { readMMDRigProfile } from '@proj-airi/stage-ui-mmd/composables/mmd/rig'
import { Euler, Matrix4, Quaternion, Vector3 } from 'three'

import { ClearancePoseReader } from '../clearance/mmd'
import { loadHeadlessMMD } from '../runner/loader'
import { REST_JITTER_FRAMES, SecondaryMotionMeasure } from './measure'

/**
 * Reads a loaded MMD model's physics rig into a `SecondarySource`. Each body's bind transform is placed as Bullet's
 * adapter places it: the mesh's bind matrix times the PMX shape position and its rotation in YXZ order. Groups and
 * masks are read after the loader's arm collision setup, as the run's physics reads them.
 */
export function readSecondarySource(mmd: MMD): SecondarySource {
  const { pmx, mesh } = mmd
  const head = readMMDRigProfile(pmx).bones.head
  const headIndex = head ? pmx.bones.findIndex(bone => bone.name === head) : -1
  const transform = new Matrix4()
  const rotation = new Quaternion()
  return {
    bones: pmx.bones.map((bone) => {
      const position = new Vector3().fromArray(bone.position).applyMatrix4(mesh.bindMatrix)
      return { name: bone.name, parent: bone.parentBoneIndex, position: [position.x, position.y, position.z] as const }
    }),
    bodies: pmx.rigidBodies.map(body => ({
      name: body.name,
      bone: body.boneIndex,
      mode: body.physicsMode,
      shape: body.shapeType,
      size: [body.shapeSize[0], body.shapeSize[1], body.shapeSize[2]],
      group: body.collisionGroup,
      mask: body.collisionMask,
      rest: Float64Array.from(new Matrix4().multiplyMatrices(mesh.bindMatrix, transform.compose(
        new Vector3().fromArray(body.shapePosition),
        rotation.setFromEuler(new Euler(body.shapeRotation[0], body.shapeRotation[1], body.shapeRotation[2], 'YXZ')),
        new Vector3(1, 1, 1),
      )).elements),
    })),
    joints: pmx.joints.map(joint => ({
      a: joint.rigidbodyIndexA,
      b: joint.rigidbodyIndexB,
      rotationMin: [joint.rotationMin[0], joint.rotationMin[1], joint.rotationMin[2]],
      rotationMax: [joint.rotationMax[0], joint.rotationMax[1], joint.rotationMax[2]],
    })),
    head: headIndex < 0 ? null : headIndex,
  }
}

/** Reads a model's physics rig from its own copy, so the measured run stays untouched. The copy gets the run's physics service. */
export async function loadSecondarySource(model: string, solver: HeadlessMMDSolver = 'bullet'): Promise<SecondarySource> {
  const loaded = await loadHeadlessMMD(model, solver)
  try {
    return readSecondarySource(loaded.mmd)
  }
  finally {
    loaded.dispose()
  }
}

/** Measures every scored frame of a run through the runner's read-only `onFrame` hook. */
export class MMDSecondaryRecorder {
  private readonly measure: SecondaryMotionMeasure
  private reader: ClearancePoseReader | null = null

  /**
   * `restJitter`: whether the run reports rest jitter over its last quarter second, as a `settle` run does. `jumps`: the
   * run's one-frame jumps of the held skeleton (`hold-turn` cues), by scored frame, as a `jump` run has them.
   */
  constructor(source: SecondarySource, private readonly warmupFrames: number, scoredFrames: number, restJitter: boolean, jumps: readonly SecondaryJumpCue[] = []) {
    this.measure = new SecondaryMotionMeasure(source, restJitter ? Math.max(0, scoredFrames - REST_JITTER_FRAMES) : null, jumps, scoredFrames)
  }

  readonly onFrame = (frame: number, mesh: SkinnedMesh): void => {
    const scored = frame - this.warmupFrames
    if (scored < 0)
      return
    if (this.reader?.mesh !== mesh)
      this.reader = new ClearancePoseReader(mesh)
    this.measure.sample(scored, this.reader.read())
  }

  finish(): Motion3dSecondary {
    return this.measure.finish()
  }
}

/**
 * Hashes every frame's local rotations of the simulated bones, warm-up included, through the read-only `onFrame` hook,
 * so `--verify-determinism` also compares what physics wrote; the trace holds none of those bones.
 */
export class SimulatedRotationDigest {
  private readonly hash = createHash('sha256')
  private readonly bones: readonly number[]
  private readonly buffer: Float64Array

  constructor(source: SecondarySource) {
    this.bones = [...new Set(source.bodies.flatMap(body => body.mode !== 0 && body.bone >= 0 && body.bone < source.bones.length ? [body.bone] : []))].sort((a, b) => a - b)
    this.buffer = new Float64Array(this.bones.length * 4)
  }

  readonly onFrame = (_frame: number, mesh: SkinnedMesh): void => {
    const bones = mesh.skeleton.bones
    this.bones.forEach((bone, i) => bones[bone].quaternion.toArray(this.buffer, i * 4))
    this.hash.update(this.buffer)
  }

  private value: string | null = null

  /** The digest of the frames so far; the first call ends the hash. */
  digest(): string {
    this.value ??= this.hash.digest('hex')
    return this.value
  }
}
