import type { PmxObject } from '@moeru/three-mmd'
import type { MMDArmCollisionReport } from '@proj-airi/stage-ui-mmd/composables/mmd/body'
import type { BufferGeometry, SkinnedMesh } from 'three'

import type { InspectedRig, RigInspectionSource } from './rig-inspection'

import { prepareMMDSecondaryMotion, readMMDBodyModel } from '@proj-airi/stage-ui-mmd/composables/mmd/body'
import { readMMDRigProfile } from '@proj-airi/stage-ui-mmd/composables/mmd/rig'

import { inspectRig } from './rig-inspection'

/** A loaded model's rig as the secondary solver reads it, and what the arm collision setup did to it first. */
export interface ModelInspection {
  readonly rig: InspectedRig
  /** The PMX as the solver reads it: the model's own, with the rigid bodies the arm collision setup changed. */
  readonly source: RigInspectionSource
  readonly armCollision: MMDArmCollisionReport
  /** The body model's garments, `garment-<index>` in a secondary report. */
  readonly garments: readonly { readonly bones: readonly number[], readonly pinched: boolean, readonly anchor: string }[]
}

/**
 * Inspects a loaded model as the app's scene would simulate it: the arm collision setup runs on a copy of the rigid
 * bodies first, as `prepareMMDSecondaryMotion` does before physics, so the pairs shown are the pairs the solver reads.
 * The model itself is left untouched.
 */
export function inspectModel(model: { readonly pmx: PmxObject, readonly mesh: SkinnedMesh }): ModelInspection {
  const rigidBodies = model.pmx.rigidBodies.map(body => ({ ...body }))
  // A fresh object, so the setup's own cache of the drawn model is never filled from here.
  const copy = { pmx: { ...model.pmx, rigidBodies }, mesh: model.mesh }
  const built = readMMDBodyModel(copy, readMMDRigProfile(copy.pmx))
  const armCollision = prepareMMDSecondaryMotion(copy)
  const arms = built?.source.canonical.arms
  const garments = built?.model.garments.map(garment => ({ bones: garment.bones, pinched: garment.pinched, anchor: garment.anchor })) ?? []
  return {
    rig: inspectRig(copy.pmx, garments, { left: arms?.left ?? null, right: arms?.right ?? null }),
    source: copy.pmx,
    armCollision,
    garments,
  }
}

/**
 * The simulated bodies that move a triangle: the bodies on the bone that weighs most on each of its corners, most
 * corners first. A triangle no simulated body moves gives none. This is how a measured crossing names the rig.
 */
export function bodiesOfTriangle(geometry: Pick<BufferGeometry, 'getAttribute' | 'index'>, triangle: number, rig: InspectedRig): number[] {
  const skinIndex = geometry.getAttribute('skinIndex')
  const skinWeight = geometry.getAttribute('skinWeight')
  const counts = new Map<number, number>()
  for (let corner = 0; corner < 3; corner++) {
    const vertex = geometry.index ? geometry.index.getX(triangle * 3 + corner) : triangle * 3 + corner
    let best = 0
    for (let k = 1; k < 4; k++) {
      if (skinWeight.getComponent(vertex, k) > skinWeight.getComponent(vertex, best))
        best = k
    }
    const bone = skinIndex.getComponent(vertex, best)
    counts.set(bone, (counts.get(bone) ?? 0) + 1)
  }
  const bodies = rig.bodies.filter(body => (body.role === 'simulated' || body.role === 'held') && counts.has(body.bone))
  return bodies.sort((a, b) => counts.get(b.bone)! - counts.get(a.bone)! || a.index - b.index).map(body => body.index)
}
