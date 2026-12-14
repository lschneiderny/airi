import type { MMD } from '@moeru/three-mmd'
import type { SkinnedMesh } from 'three'

import type { HeadlessMMDSolver } from '../runner/loader'
import type { MovementFault } from './faults'
import type { Motion3dMovement, MovementSource, MovementTurn, MovementVertices } from './measure'

import { readMMDRigProfile } from '@proj-airi/stage-ui-mmd/composables/mmd/rig'

import { ClearancePoseReader } from '../clearance/mmd'
import { loadHeadlessMMD } from '../runner/loader'
import { readSecondaryChains } from '../secondary/measure'
import { readSecondarySource } from '../secondary/mmd'
import { MovementFaultInjector } from './faults'
import { MovementMeasure } from './measure'

/**
 * Reads what the movement measure needs from a loaded MMD model: its physics rig and how its simulated bones hang, the
 * vertices whose heaviest bone is a simulated bone the rig reader swings, the bind height of the whole mesh, and the
 * lower body bone. A vertex hangs from the head when its bone's anchor does. A skirt vertex is a cloth vertex below the
 * lower body bone's head at the bind pose whose anchor is on the trunk, not on an arm or a leg.
 */
export function readMovementSource(mmd: MMD, tracked: readonly string[] = []): MovementSource {
  const secondary = readSecondarySource(mmd)
  const chains = readSecondaryChains(secondary)
  const { geometry, bindMatrix } = mmd.mesh
  const position = geometry.getAttribute('position')
  const skinIndex = geometry.getAttribute('skinIndex')
  const skinWeight = geometry.getAttribute('skinWeight')
  const m = bindMatrix.elements
  const rig = readMMDRigProfile(mmd.pmx)
  const indexOf = (name: string | undefined) => name ? secondary.bones.findIndex(bone => bone.name === name) : -1
  const hips = indexOf(rig.bones.hips)
  // Limbs carry sleeves, straps and boots, which a stride or a gesture widens: a skirt hangs from the trunk.
  const limbs = new Set((['leftShoulder', 'rightShoulder', 'leftUpperArm', 'rightUpperArm', 'leftUpperLeg', 'rightUpperLeg'] as const).map(key => indexOf(rig.bones[key])).filter(bone => bone >= 0))
  const onLimb = (bone: number) => {
    for (let at = bone; at >= 0; at = secondary.bones[at].parent) {
      if (limbs.has(at))
        return true
    }
    return false
  }
  const hipsHeight = hips < 0 ? Number.NEGATIVE_INFINITY : secondary.bones[hips].position[1]
  const heaviestBone = (v: number) => {
    let bone = -1
    let weight = -1
    for (let k = 0; k < 4; k++) {
      if (skinWeight.getComponent(v, k) > weight) {
        weight = skinWeight.getComponent(v, k)
        bone = skinIndex.getComponent(v, k)
      }
    }
    return bone
  }
  let low = Number.POSITIVE_INFINITY
  let high = Number.NEGATIVE_INFINITY
  const kept: number[] = []
  const bind: number[] = []
  for (let v = 0; v < position.count; v++) {
    const x = position.getX(v)
    const y = position.getY(v)
    const z = position.getZ(v)
    const by = m[1] * x + m[5] * y + m[9] * z + m[13]
    low = Math.min(low, by)
    high = Math.max(high, by)
    const heaviest = heaviestBone(v)
    if (!chains.swung[heaviest])
      continue
    kept.push(v)
    bind.push(m[0] * x + m[4] * y + m[8] * z + m[12], by, m[2] * x + m[6] * y + m[10] * z + m[14])
  }
  const vertices: MovementVertices = {
    bind: Float64Array.from(bind),
    skinIndex: Uint16Array.from(kept.flatMap(v => [0, 1, 2, 3].map(k => skinIndex.getComponent(v, k)))),
    skinWeight: Float32Array.from(kept.flatMap((v) => {
      const weights = [0, 1, 2, 3].map(k => skinWeight.getComponent(v, k))
      const total = weights.reduce((sum, w) => sum + w, 0) || 1
      return weights.map(w => w / total)
    })),
    part: new Uint8Array(kept.length),
    bone: new Int32Array(kept.length),
    anchor: new Int32Array(kept.length),
    skirt: new Uint8Array(kept.length),
  }
  kept.forEach((v, i) => {
    const heaviest = heaviestBone(v)
    vertices.part[i] = chains.headHung[heaviest] ? 0 : 1
    vertices.bone[i] = heaviest
    vertices.anchor[i] = chains.anchor[heaviest]
    vertices.skirt[i] = !chains.headHung[heaviest] && vertices.bind[i * 3 + 1] < hipsHeight && !onLimb(chains.anchor[heaviest]) ? 1 : 0
  })
  return {
    bones: secondary.bones,
    bodyRest: new Map([...chains.firstOf].map(([bone, body]) => [bone, secondary.bodies[body].rest])),
    chains,
    vertices,
    height: high - low,
    root: Math.max(0, secondary.bones.findIndex(bone => bone.parent < 0)),
    hips: hips < 0 ? null : hips,
    tracked,
  }
}

/** Reads a model's movement source from its own copy, so the measured run stays untouched. */
export async function loadMovementSource(model: string, solver: HeadlessMMDSolver, tracked: readonly string[]): Promise<MovementSource> {
  const loaded = await loadHeadlessMMD(model, solver)
  try {
    return readMovementSource(loaded.mmd, tracked)
  }
  finally {
    loaded.dispose()
  }
}

/** Measures every scored frame of a run through the runner's read-only `onFrame` hook, with any fault in its own copy of the pose. */
export class MMDMovementRecorder {
  private readonly measure: MovementMeasure
  private readonly faults: MovementFaultInjector
  private reader: ClearancePoseReader | null = null
  /** A scored frame posed a bone with a non-finite skinning matrix. */
  nonFinite = false

  constructor(source: MovementSource, private readonly warmupFrames: number, scoredFrames: number, hz: number, turns: readonly MovementTurn[], faults: readonly MovementFault[] = []) {
    this.measure = new MovementMeasure(source, scoredFrames, 1 / hz, turns, faults)
    this.faults = new MovementFaultInjector(source, faults, scoredFrames)
  }

  readonly onFrame = (frame: number, mesh: SkinnedMesh): void => {
    const scored = frame - this.warmupFrames
    if (scored < -1)
      return
    if (this.reader?.mesh !== mesh)
      this.reader = new ClearancePoseReader(mesh)
    const { skin } = this.reader.read()
    // The last warm-up frame gives the step into scored frame 0, so it must be finite too.
    this.nonFinite ||= !skin.every(Number.isFinite)
    if (scored === -1) {
      this.measure.prime(skin)
      return
    }
    this.measure.sample(scored, this.faults.apply(scored, skin))
  }

  finish(): Motion3dMovement {
    return this.measure.finish()
  }
}
