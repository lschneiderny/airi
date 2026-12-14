import type { ClearanceMeshSource, Side } from '../clearance/analysis'

import { armsWearing, dominantBones, regionsOf, sleeveOf } from '../clearance/analysis'

/**
 * What a surface belongs to. Arm parts, the shoulder and the leg carry a side. `hair` is simulated surface on the head
 * or a garment hung from the head or neck; `cloth` is simulated surface below the neck that no garment of the body
 * model claims.
 */
export const SURFACE_KINDS = ['upperArm', 'forearm', 'hand', 'shoulder', 'torso', 'hips', 'leg', 'head', 'hair', 'garment', 'cloth'] as const
export type SurfaceKind = typeof SURFACE_KINDS[number]

const SIMULATED_KINDS: ReadonlySet<SurfaceKind> = new Set(['hair', 'garment', 'cloth'])

/** A soft garment of the body model, as the surface parts need it. */
export interface SurfaceGarment {
  readonly bones: readonly number[]
  /** The canonical bone it hangs from (`BodyGarment.anchor`). */
  readonly anchor: string
}

/** The clearance source and the leg bones, so a leg's surface has a side. */
export interface SurfaceMeshSource extends ClearanceMeshSource {
  /** Bone pairs joined by a PMX joint between two simulated bodies. */
  readonly clothJoints: readonly (readonly [number, number])[]
  readonly legs: Record<Side, number | null>
  /**
   * Per bone, the bone whose rotation it copies in full through an append (grant) transform, or -1. Such a bone moves
   * with the bone it copies, so the mesh skinned to `左足D` belongs to the thigh (as `buildMMDBodyMeshSource` reads it).
   */
  readonly follows: readonly number[]
}

export interface SurfacePart {
  /** `garment-<index>` for a garment, `cloth-upper` or `cloth-lower` with a component bone index for loose cloth, else the kind, with `:<side>` when it has one. */
  readonly name: string
  readonly kind: SurfaceKind
  readonly side: Side | null
  /** Simulated bones carry it, so the physics moves it. */
  readonly simulated: boolean
  /** Its triangles under test. */
  readonly triangles: number
}

/**
 * Every triangle of the mesh that belongs to one part, with the compact vertex data a per-frame measure skins. A
 * triangle belongs to the part that at least two of its corners belong to, by each corner's dominant bone.
 */
export interface SurfaceParts {
  readonly parts: readonly SurfacePart[]
  /** Bind positions (bind matrix applied), 3 per vertex. */
  readonly bind: Float64Array
  readonly skinIndex: Uint16Array
  /** Normalized to sum to 1. */
  readonly skinWeight: Float32Array
  /** Per vertex, an id shared by every vertex at the same bind position, so triangles across a split seam count as adjacent. */
  readonly welded: Int32Array
  /** Tested triangles as indices into `bind`, 3 per triangle. */
  readonly triangles: Uint32Array
  /** Per tested triangle, its index in `parts`. */
  readonly partOf: Int16Array
  /** Per tested triangle, its index in the source's triangle list. */
  readonly original: Uint32Array
  readonly materials: Uint16Array
  readonly materialNames: readonly string[]
  /**
   * Per tested triangle, the arms that wear a corner of it, by the clearance analysis's rule (`armsWearing`): bit 1 the
   * left arm, bit 2 the right. An arm never counts as crossing what it wears, such as its sleeve or a cape over it.
   */
  readonly worn: Uint8Array
  /** Per bone, the part name it gives a corner whose dominant bone it is, or null outside every part. */
  readonly boneLabel: readonly (string | null)[]
  /** Triangles left out: outside every part, or with three corners in three parts. */
  readonly untested: { readonly outside: number, readonly mixed: number }
}

/** The part name of a garment, from its index and anchor: a garment hung from the head or neck is hair. */
function garmentKind(garment: SurfaceGarment): SurfaceKind {
  return garment.anchor === 'head' || garment.anchor === 'neck' ? 'hair' : 'garment'
}

/**
 * Labels every bone: a garment's bones by the garment, an arm bone by the arm segment it moves with (hand from the
 * wrist down, forearm from the elbow, upper arm from the upper arm, shoulder above it), a leg bone by its side, a simulated
 * bone by region (hair on the head, loose cloth below), and other bones by region (head and neck, torso, hips).
 */
function boneLabels(source: SurfaceMeshSource, garments: readonly SurfaceGarment[], regions: ReturnType<typeof regionsOf>): { label: (string | null)[], kind: Map<string, { kind: SurfaceKind, side: Side | null }> } {
  const kind = new Map<string, { kind: SurfaceKind, side: Side | null }>()
  const named = (k: SurfaceKind, side: Side | null = null, name = side ? `${k}:${side}` : k) => {
    kind.set(name, { kind: k, side })
    return name
  }
  const marks = new Map<number, string>()
  // The nearest arm or leg mark up the chain a bone moves with: the bone it copies in full, else its parent. The walk
  // stops after every bone once, so an append loop cannot hold it.
  const markAbove = (index: number): string | undefined => {
    for (let bone = index, steps = 0; bone >= 0 && steps <= source.bones.length; steps++) {
      const mark = marks.get(bone)
      if (mark)
        return mark
      bone = source.follows[bone] >= 0 ? source.follows[bone] : source.bones[bone].parent
    }
    return undefined
  }
  for (const side of ['left', 'right'] as const) {
    const arm = source.arms[side]
    if (arm) {
      marks.set(arm.wrist, named('hand', side))
      marks.set(arm.elbow, named('forearm', side))
      marks.set(arm.upper, named('upperArm', side))
      // The shoulder is every arm root above the upper arm.
      for (let bone = source.bones[arm.upper].parent; bone >= 0 && regions[bone] === 'arm'; bone = source.bones[bone].parent)
        marks.set(bone, named('shoulder', side))
    }
    const leg = source.legs[side]
    if (leg !== null)
      marks.set(leg, named('leg', side))
  }
  const garmentOf = new Map<number, number>()
  garments.forEach((garment, index) => garment.bones.forEach(bone => garmentOf.set(bone, index)))
  const label = source.bones.map((bone, index) => {
    const garment = garmentOf.get(index)
    if (garment !== undefined)
      return named(garmentKind(garments[garment]), null, `garment-${garment}`)
    const region = regions[index]
    const mark = markAbove(index)
    if (region === 'arm' || region === 'other')
      return mark ?? null
    if (bone.simulated)
      return region === 'head' ? named('hair') : named('cloth', null, `cloth-${region === 'upper' ? 'upper' : 'lower'}`)
    // A deform bone that copies a limb belongs to it whatever region its parent lies in.
    if (mark)
      return mark
    if (region === 'head')
      return named('head')
    if (region === 'upper')
      return named('torso')
    return named('hips')
  })
  return { label, kind }
}

/**
 * Separate loose panels only where both the rig and mesh are disconnected. Joining through all nonzero skin
 * weights on a face keeps neighboring chains of a single sheet together, even across a material boundary.
 * A shared rigid anchor does not connect the panels hanging from it.
 */
function separateLooseCloth(source: SurfaceMeshSource, { label, kind }: ReturnType<typeof boneLabels>): void {
  const root = label.map((name, i) => name && kind.get(name)?.kind === 'cloth' ? i : -1)
  const find = (i: number): number => {
    while (root[i] !== i) {
      root[i] = root[root[i]]
      i = root[i]
    }
    return i
  }
  const join = (a: number, b: number) => {
    if (root[a] >= 0 && root[b] >= 0 && label[a] === label[b]) {
      const x = find(a)
      const y = find(b)
      root[Math.max(x, y)] = Math.min(x, y)
    }
  }
  for (const [a, b] of source.clothJoints)
    join(a, b)
  const last = new Map<string, number>()
  for (let t = 0; t < source.triangles.length; t += 3) {
    last.clear()
    for (let corner = t; corner < t + 3; corner++) {
      const start = 4 * source.triangles[corner]
      for (let slot = start; slot < start + 4; slot++) {
        const bone = source.skinIndex[slot]
        const name = label[bone]
        if (!name || root[bone] < 0 || source.skinWeight[slot] <= 0)
          continue
        const previous = last.get(name)
        if (previous !== undefined)
          join(previous, bone)
        last.set(name, bone)
      }
    }
  }
  label.forEach((name, bone) => {
    if (name && root[bone] >= 0) {
      const part = `${name}-${find(bone)}`
      kind.set(part, { kind: 'cloth', side: null })
      label[bone] = part
    }
  })
}

/** Classifies every triangle of the mesh into its part (`SurfaceParts`). */
export function analyseSurfaceParts(source: SurfaceMeshSource, garments: readonly SurfaceGarment[]): SurfaceParts {
  const regions = regionsOf(source)
  const dominant = dominantBones(source)
  const wearing = armsWearing(source, sleeveOf(source, regions, dominant))
  const labels = boneLabels(source, garments, regions)
  separateLooseCloth(source, labels)
  const { label: boneLabel, kind } = labels
  const vertexCount = source.positions.length / 3
  const partIndex = new Map<string, number>()
  const parts: { name: string, kind: SurfaceKind, side: Side | null, simulated: boolean, triangles: number }[] = []
  const remap = new Int32Array(vertexCount).fill(-1)
  const used: number[] = []
  const triangles: number[] = []
  const partOf: number[] = []
  const original: number[] = []
  const materials: number[] = []
  const worn: number[] = []
  let outside = 0
  let mixed = 0
  for (let t = 0; t < source.triangles.length / 3; t++) {
    const corners = [source.triangles[t * 3], source.triangles[t * 3 + 1], source.triangles[t * 3 + 2]]
    const labels = corners.map(corner => boneLabel[dominant[corner]])
    // The label two corners share; with three different labels the triangle straddles parts.
    const name = labels.find((candidate, i) => candidate !== null && labels.indexOf(candidate) !== i)
    if (name === undefined || name === null) {
      if (labels.includes(null))
        outside++
      else
        mixed++
      continue
    }
    let part = partIndex.get(name)
    if (part === undefined) {
      const { kind: k, side } = kind.get(name)!
      part = parts.length
      partIndex.set(name, part)
      parts.push({ name, kind: k, side, simulated: SIMULATED_KINDS.has(k), triangles: 0 })
    }
    parts[part].triangles++
    for (const corner of corners) {
      if (remap[corner] < 0) {
        remap[corner] = used.length
        used.push(corner)
      }
      triangles.push(remap[corner])
    }
    partOf.push(part)
    original.push(t)
    materials.push(source.triangleMaterials[t])
    worn.push(wearing[corners[0]] | wearing[corners[1]] | wearing[corners[2]])
  }
  const m = source.bindMatrix
  const bind = new Float64Array(used.length * 3)
  const skinIndex = new Uint16Array(used.length * 4)
  const skinWeight = new Float32Array(used.length * 4)
  const welded = new Int32Array(used.length)
  const weldIds = new Map<string, number>()
  used.forEach((vertex, i) => {
    const x = source.positions[vertex * 3]
    const y = source.positions[vertex * 3 + 1]
    const z = source.positions[vertex * 3 + 2]
    const key = `${x},${y},${z}`
    welded[i] = weldIds.get(key) ?? weldIds.size
    weldIds.set(key, welded[i])
    bind[i * 3] = m[0] * x + m[4] * y + m[8] * z + m[12]
    bind[i * 3 + 1] = m[1] * x + m[5] * y + m[9] * z + m[13]
    bind[i * 3 + 2] = m[2] * x + m[6] * y + m[10] * z + m[14]
    let total = 0
    for (let k = 0; k < 4; k++)
      total += source.skinWeight[vertex * 4 + k]
    for (let k = 0; k < 4; k++) {
      skinIndex[i * 4 + k] = source.skinIndex[vertex * 4 + k]
      skinWeight[i * 4 + k] = source.skinWeight[vertex * 4 + k] / (total || 1)
    }
  })
  // Parts in a stable order: by kind, then name.
  const order = parts.map((_, i) => i).sort((a, b) => SURFACE_KINDS.indexOf(parts[a].kind) - SURFACE_KINDS.indexOf(parts[b].kind) || parts[a].name.localeCompare(parts[b].name))
  const rank = new Int16Array(parts.length)
  order.forEach((part, i) => rank[part] = i)
  return {
    parts: order.map(part => parts[part]),
    bind,
    skinIndex,
    skinWeight,
    welded,
    triangles: Uint32Array.from(triangles),
    partOf: Int16Array.from(partOf, part => rank[part]),
    original: Uint32Array.from(original),
    materials: Uint16Array.from(materials),
    worn: Uint8Array.from(worn),
    materialNames: source.materials,
    boneLabel,
    untested: { outside, mixed },
  }
}
