import type { PmxObject } from '@moeru/three-mmd'
import type { SkinnedMesh } from 'three'

import type { MeasuredCrossing, MeasuredReport } from '../measured-contact'
import type { InspectedContact } from './frame-inspection'
import type { ModelInspection } from './model-inspection'

import { Matrix4 } from 'three'

import { MeasuredCrossings } from '../measured-contact'
import { FrameInspector } from './frame-inspection'
import { inspectModel } from './model-inspection'
import { RigOverlay } from './overlay'

/** What the inspector panel shows of one side at the frame on screen. */
export interface InspectorSnapshot {
  /** The run's frame, warm-up included, and its scored frame, or null in the warm-up. */
  readonly frame: number
  readonly scoredFrame: number | null
  /** What the report measured on the deformed mesh at this frame; empty without a report or while a part is held. */
  readonly crossings: readonly MeasuredCrossing[]
  /** A hidden part holds the pose, so it is not the recording the report measured. */
  readonly held: boolean
  /** What the rig's shapes infer at this frame, deepest first. */
  readonly contacts: readonly InspectedContact[]
}

/**
 * The rig inspector of one replay side: its rig as the solver reads it, its report when the side has one, and the
 * overlay that draws both on the side's model. It reads the model the side draws and changes nothing in it.
 */
export class SideInspector {
  readonly inspection: ModelInspection
  readonly overlay: RigOverlay
  readonly measured: MeasuredCrossings | null
  private readonly frames: FrameInspector
  private readonly skins: Matrix4[]

  /** `warmupFrames`: the run's warm-up, so frame `warmupFrames` is the report's scored frame 0. */
  constructor(private readonly mesh: SkinnedMesh, pmx: PmxObject, report: MeasuredReport | null, readonly warmupFrames: number) {
    this.inspection = inspectModel({ pmx, mesh })
    this.frames = new FrameInspector(this.inspection.rig, this.inspection.source)
    this.overlay = new RigOverlay(mesh, this.inspection)
    this.measured = report && new MeasuredCrossings(report)
    this.skins = mesh.skeleton.bones.map(() => new Matrix4())
  }

  /**
   * Reads the pose the model holds now, at the run's frame `frame`, and draws it. `held`: a hidden part holds the pose,
   * so the report's crossings, measured on the recording, are left out.
   */
  update(frame: number, held = false): InspectorSnapshot {
    const { mesh } = this
    mesh.updateMatrixWorld(true)
    const { bones, boneInverses } = mesh.skeleton
    bones.forEach((bone, index) => this.skins[index].multiplyMatrices(bone.matrixWorld, boneInverses[index]))
    const inspected = this.frames.inspect(bone => this.skins[bone])
    const scoredFrame = frame >= this.warmupFrames ? frame - this.warmupFrames : null
    const crossings = held || scoredFrame === null || !this.measured ? [] : this.measured.at(scoredFrame)
    this.overlay.update(inspected, crossings)
    return { frame, scoredFrame, crossings, held, contacts: inspected.contacts }
  }

  /** The bind-pose geometry the side draws, whose triangles a report names. */
  get geometry(): SkinnedMesh['geometry'] {
    return this.mesh.geometry
  }

  /** The bone a rigid body follows or swings, for the camera to focus on. */
  boneOf(body: number): number {
    return this.inspection.rig.bodies[body].bone
  }

  dispose(): void {
    this.overlay.dispose()
  }
}
