import type { Raycaster, SkinnedMesh } from 'three'

import type { FootRig, SoleReservePmxBone } from '../sole-reserve'

import { Box3, BufferAttribute, BufferGeometry, Mesh, Vector3 } from 'three'

import { footBoneTest, readFootBones } from '../sole-reserve'

/** How far from a posed shoe's bounds a press still counts as at its outline, in window DIP. */
const SHOE_OUTLINE_REACH_DIP = 10

/** What the stage draws nearest the viewer under a ray. */
export interface MMDDrawnPoint {
  point: Vector3
  shoe: boolean
}

/**
 * The drawn shoes of one loaded MMD model, read in the pose of the moment it is asked.
 *
 * Every call skins vertices on the CPU, so call it for a press, never per pointer move or per frame. It writes nothing to
 * the drawn mesh: three culls by the bounds the mesh keeps, so the posed copy has bounds of its own.
 */
export class MMDShoeSurface {
  private readonly isFoot: ((bone: number) => boolean)[]
  private readonly isBelowKnee: (bone: number) => boolean
  /** Per foot, the vertices of its shoe's triangles. */
  private readonly shoeVertices: number[][]
  /** Per triangle, 1 when it belongs to a shoe. */
  private readonly shoeFaces: Uint8Array
  private readonly posed: Mesh<BufferGeometry>
  private readonly vertex = new Vector3()

  constructor(private readonly mesh: SkinnedMesh, rig: FootRig, pmxBones: readonly SoleReservePmxBone[]) {
    const { geometry } = mesh
    const count = geometry.getAttribute('position').count
    this.isFoot = (['left', 'right'] as const).map(side => footBoneTest(readFootBones(mesh, rig, pmxBones, [side])))
    const feet = readFootBones(mesh, rig, pmxBones)
    // The same rule one joint up: the knee, a bone on it, a copy of it and everything below, with the shin as the scale.
    this.isBelowKnee = footBoneTest({ ...feet, ankles: feet.knees, knees: feet.ankles, toes: [], footDrivers: [] })
    const cornerCount = geometry.index?.count ?? count
    this.shoeFaces = new Uint8Array(cornerCount / 3)
    this.shoeVertices = this.isFoot.map((isFoot) => {
      const weights = this.weightsOn(isFoot)
      const vertices = new Set<number>()
      for (let corner = 0; corner < cornerCount; corner += 3) {
        const face = [corner, corner + 1, corner + 2].map(i => geometry.index?.getX(i) ?? i)
        // A shoe triangle hangs on the foot by more than half of its skin weight.
        if (weights[face[0]] + weights[face[1]] + weights[face[2]] <= 1.5)
          continue
        this.shoeFaces[corner / 3] = 1
        face.forEach(vertex => vertices.add(vertex))
      }
      return [...vertices]
    })

    const posed = new BufferGeometry()
    posed.setAttribute('position', new BufferAttribute(new Float32Array(count * 3), 3))
    posed.setIndex(geometry.index)
    posed.groups = geometry.groups
    this.posed = new Mesh(posed, mesh.material)
  }

  isFootBone(bone: number): boolean {
    return this.isFoot.some(isFoot => isFoot(bone))
  }

  /** Whether the bone moves a foot or the leg between knee and ankle. */
  isLowerLegBone(bone: number): boolean {
    return this.isFootBone(bone) || this.isBelowKnee(bone)
  }

  /** Whether the ray passes a shoe's current bounds within the outline reach. */
  passesShoe(raycaster: Raycaster, unitsPerDip: number): boolean {
    return this.shoeVertices.some((vertices) => {
      const bounds = new Box3()
      for (const vertex of vertices)
        bounds.expandByPoint(this.mesh.getVertexPosition(vertex, this.vertex).applyMatrix4(this.mesh.matrixWorld))
      return !bounds.isEmpty() && raycaster.ray.intersectsBox(bounds.expandByScalar(SHOE_OUTLINE_REACH_DIP * unitsPerDip))
    })
  }

  /** The nearest drawn point under the ray, or `null` over empty space. Texture transparency is not read. */
  drawnAt(raycaster: Raycaster): MMDDrawnPoint | null {
    const { geometry } = this.posed
    const positions = geometry.getAttribute('position')
    for (let vertex = 0; vertex < positions.count; vertex++) {
      const { x, y, z } = this.mesh.getVertexPosition(vertex, this.vertex)
      positions.setXYZ(vertex, x, y, z)
    }
    geometry.computeBoundingSphere()
    this.posed.matrixWorld.copy(this.mesh.matrixWorld)
    this.posed.material = this.mesh.material
    const materials = [this.mesh.material].flat()
    // Three's raycast also returns triangles whose material draws nothing, such as a hidden outfit part.
    const hit = raycaster.intersectObject(this.posed, false).find(({ face }) => {
      const material = materials[face?.materialIndex ?? 0]
      return material.visible && material.opacity > 0
    })
    return hit ? { point: hit.point, shoe: this.shoeFaces[hit.faceIndex!] === 1 } : null
  }

  /** Per vertex, the share of its skin weight on one foot's bones. */
  private weightsOn(isFoot: (bone: number) => boolean): Float32Array {
    const indices = this.mesh.geometry.getAttribute('skinIndex')
    const weights = this.mesh.geometry.getAttribute('skinWeight')
    const share = new Float32Array(indices.count)
    for (let vertex = 0; vertex < indices.count; vertex++) {
      for (let slot = 0; slot < 4; slot++) {
        if (isFoot(indices.getComponent(vertex, slot)))
          share[vertex] += weights.getComponent(vertex, slot)
      }
    }
    return share
  }
}
