import type { BodyCollider } from '../performance'
import type { BodyMeshSource, BodyModel, BodyModelAdjustment, BodyRestLimit } from './contracts'

import { fitBody } from './fit'
import { restTraits, solveRest } from './rest'

export { ARM_TEST_SAMPLES, armTestCapsules, armTestSamples } from './arm-test'
export type { ArmTestCapsule } from './arm-test'
export type * from './contracts'
export { REST_GARMENT_CLEARANCE_MAX } from './rest'

/**
 * Builds the body model of one character from her bind-pose mesh: the hard volumes, the soft garments, the limb radii
 * and each arm's rest clearance. The source must name a hips bone, one to four spine bones, a neck, a head and both arms
 * with elbows and wrists of non-zero length, as `BodyRigTraits` does.
 *
 * The build is pure: no time, no random input, no renderer type. The same source gives the same model.
 */
export function buildBodyModel(source: BodyMeshSource): BodyModel {
  const fit = fitBody(source)
  const solved = solveRest(restTraits(source), fit.volumes, fit.garments)
  // Adjustments name volumes by their place in the final list; a dropped volume has none.
  const adjustments: BodyModelAdjustment[] = [...fit.adjustments, ...solved.adjustments].map(adjustment => ({
    ...adjustment,
    volume: solved.kept.indexOf(adjustment.volume),
  }))
  return {
    volumes: solved.volumes,
    garments: fit.garments.map((garment, index) => ({ ...garment, pinched: solved.pinched[index], locked: solved.locked[index] })),
    limbs: fit.limbs,
    rest: solved.rest,
    report: { vertices: fit.vertices, adjustments },
  }
}

/**
 * The rest shapes of the locked garments, the rig's rigid clothing (`BodyRigTraits.clothing`, README rule 9). A locked
 * garment moves with the bone it hangs from as rigid clothing does, so when the trunk carries it toward a hanging arm, as
 * a weight shift juts the hip under it, the arm guard clears it. The rest solve does not open the arm for these shapes
 * beyond rule 7, and the guard fits them to the rest hang, so the resting arm stays where it rests.
 */
export function lockedClothing(model: BodyModel): BodyCollider[] {
  return model.garments.filter(garment => garment.locked).flatMap(garment => garment.silhouette)
}

/** What a host's diagnostics show of a body model: counts, each side's rest abduction in degrees and what limited it. */
export interface BodyModelSummary {
  volumes: number
  garments: number
  pinchedGarments: number
  restAbductDeg: { left: number, right: number }
  restLimit: { left: BodyRestLimit['kind'] | null, right: BodyRestLimit['kind'] | null }
  /** Volumes the rest solve shrank or dropped. */
  shrunkVolumes: number
}

export function summariseBodyModel(model: BodyModel): BodyModelSummary {
  const degrees = 180 / Math.PI
  return {
    volumes: model.volumes.length,
    garments: model.garments.length,
    pinchedGarments: model.garments.filter(garment => garment.pinched).length,
    restAbductDeg: { left: model.rest.left.abduct * degrees, right: model.rest.right.abduct * degrees },
    restLimit: { left: model.rest.left.limit?.kind ?? null, right: model.rest.right.limit?.kind ?? null },
    shrunkVolumes: model.report.adjustments.filter(adjustment => adjustment.reason === 'rest-clearance').length,
  }
}
