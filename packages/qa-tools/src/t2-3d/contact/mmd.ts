import type { PmxObject } from '@moeru/three-mmd'
import type { BodyGarment, BodyMeshSimulatedBone } from '@proj-airi/motion-driver-humanoid/body-model'
import type { BufferGeometry, SkinnedMesh } from 'three'

import type { ClearanceAnalysis } from '../clearance/analysis'
import type { ArmContactResult } from './arm-contact'
import type { SecondaryReportGarment, SecondaryReportMorphs } from './report'

import { PmxObject as Pmx } from '@moeru/three-mmd'

import { PIERCED_CLASSES } from '../clearance/analysis'
import { ClearancePoseReader } from '../clearance/mmd'
import { ArmContactMeasure } from './arm-contact'

/** The body model's garments and simulated bones, as the run's body built them. */
export interface ContactBodyModel {
  readonly garments: readonly BodyGarment[]
  readonly simulated: readonly BodyMeshSimulatedBone[]
}

/** Measures every scored frame of a run through the runner's read-only `onFrame` hook, and notes a pose it cannot skin. */
export class MMDArmContactRecorder {
  readonly measure: ArmContactMeasure
  private reader: ClearancePoseReader | null = null
  /** A scored frame posed a bone with a non-finite skinning matrix. */
  nonFinite = false

  constructor(analysis: ClearanceAnalysis, private readonly warmupFrames: number) {
    this.measure = new ArmContactMeasure(analysis)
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

/** Describes each garment of the body model, with its tested triangles and the materials that hold most of them. */
export function describeGarments(body: ContactBodyModel, analysis: ClearanceAnalysis, garmentOf: Int32Array): SecondaryReportGarment[] {
  const collides = new Set(body.simulated.flatMap(bone => bone.collidesWithArm ? [bone.bone] : []))
  return body.garments.map((garment, index) => {
    const materials = new Map<number, number>()
    garmentOf.forEach((owner, t) => {
      if (owner === index)
        materials.set(analysis.materials[t], (materials.get(analysis.materials[t]) ?? 0) + 1)
    })
    return {
      piece: `garment-${index}`,
      anchor: garment.anchor,
      bones: garment.bones.length,
      pinched: garment.pinched,
      collidesWithArm: garment.bones.filter(bone => collides.has(bone)).length,
      tested: [...materials.values()].reduce((sum, count) => sum + count, 0),
      materials: [...materials].sort((a, b) => b[1] - a[1] || a[0] - b[0]).slice(0, 3).map(([material]) => analysis.materialNames[material] ?? `material-${material}`),
    }
  })
}

/** The vertices of the given source triangles. */
function cornersOf(geometry: BufferGeometry, triangles: Iterable<number>): Set<number> {
  const index = geometry.index
  const vertices = new Set<number>()
  for (const triangle of triangles) {
    for (let corner = 0; corner < 3; corner++)
      vertices.add(index ? index.getX(triangle * 3 + corner) : triangle * 3 + corner)
  }
  return vertices
}

/** Vertices of the tested triangles (`original`) that the model skins with SDEF; the measures skin them with linear blend weights. */
export function sdefVertices(geometry: BufferGeometry, analysis: Pick<ClearanceAnalysis, 'original'>): number {
  const mask = geometry.getAttribute('mmdSdefMask')
  if (!mask)
    return 0
  return [...cornersOf(geometry, analysis.original)].filter(vertex => mask.getX(vertex) !== 0).length
}

/**
 * The vertex morphs (and group morphs that resolve to them) that move a vertex of a triangle tested below the neck or of
 * a triangle the run crossed. The headless run drives no morph, so a crossing on such a triangle needs a check in the app.
 */
export function movingMorphs(pmx: Pick<PmxObject, 'morphs'>, geometry: BufferGeometry, analysis: ClearanceAnalysis, contact: ArmContactResult): SecondaryReportMorphs {
  const tested = cornersOf(geometry, analysis.original.filter((_, t) => PIERCED_CLASSES.has(analysis.classes[t])))
  const crossed = cornersOf(geometry, contact.crossedTriangles)
  const moved = (morph: PmxObject.Morph, depth = 0): number[] => {
    if (morph.type === Pmx.Morph.Type.VertexMorph)
      return [...morph.indices]
    if (morph.type === Pmx.Morph.Type.GroupMorph && depth === 0)
      return [...morph.indices].flatMap(child => pmx.morphs[child] ? moved(pmx.morphs[child], 1) : [])
    return []
  }
  const vertexMorphs = pmx.morphs.map(morph => ({ name: morph.name, vertices: moved(morph) })).filter(morph => morph.vertices.length > 0)
  return {
    vertexMorphs: vertexMorphs.length,
    movingTested: vertexMorphs.filter(morph => morph.vertices.some(vertex => tested.has(vertex))).map(morph => morph.name),
    movingCrossed: vertexMorphs.filter(morph => morph.vertices.some(vertex => crossed.has(vertex))).map(morph => morph.name),
  }
}
