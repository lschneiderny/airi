import type { LibraryActBody, LibraryActRequest, LibraryRig, LibraryRigRest, LibraryStyle, RigPose } from '@proj-airi/motion-driver-humanoid/library'
import type { BodyGroup, LibraryBone, MotionLibrary, Vec3 } from '@proj-airi/motion-library'
import type { Bone } from 'three'

import type { MMDBodyPose } from './body/pose'
import type { MMDFrameStage } from './frame-pipeline'

import { createLibraryPerformer, createRigSolver } from '@proj-airi/motion-driver-humanoid/library'
import { BONE_GROUP, LIBRARY_BONES } from '@proj-airi/motion-library'
import { Quaternion, Vector3 } from 'three'

/**
 * Library axes face +Z with +X on her left. A PMX converted by three-mmd faces +Z or, on some rigs, -Z; a rig that faces
 * -Z is turned half a turn about Y, which negates X and Z of positions and of rotation axes.
 */
function facingFlip(pose: MMDBodyPose): boolean {
  return pose.forward.z < 0
}

/** The MMD rig's rest joints in library axes, for `buildLibraryRig`. Physics-owned bones are left out. */
export function readMMDLibraryRest(pose: MMDBodyPose): LibraryRigRest {
  const flip = facingFlip(pose)
  const joints: Partial<Record<LibraryBone, Vec3>> = {}
  for (const bone of LIBRARY_BONES) {
    const node = pose.bone(pose.rig.bones[bone])
    if (!node)
      continue
    const at = pose.localPosition(node)
    joints[bone] = flip ? [-at.x, at.y, -at.z] : [at.x, at.y, at.z]
  }
  return { joints }
}

/**
 * The pose stage that plays a library rig pose on an MMD model, before IK, grants and physics. While it runs it is the
 * only writer of the mapped bones and the hips translation, and the leg and toe IK chains are off, because the library
 * rig solver has already solved the legs onto their anchors. Grants (D bones, waist cancel) and physics follow as on
 * any frame. `release` restores the IK chains.
 */
export function createMMDLibraryStage(pose: MMDBodyPose, rig: LibraryRig) {
  const flip = facingFlip(pose)
  const mesh = pose.mmd.mesh
  const nodes = new Map<LibraryBone, Bone>()
  for (const bone of rig.bones) {
    const node = pose.bone(pose.rig.bones[bone])
    if (node)
      nodes.set(bone, node)
  }
  const ikChains = [
    pose.rig.legIk.left?.ikBoneIndex,
    pose.rig.legIk.right?.ikBoneIndex,
    ...(['left', 'right'] as const).map(side => pose.indices.get(pose.rig.toeIk[side] ?? '')),
  ].filter((index): index is number => index !== undefined)
  const translator = pose.rig.hipsTranslation.center ?? pose.rig.hipsTranslation.groove ?? pose.rig.bones.hips ?? null
  const restHips = pose.localPosition(nodes.get('hips')!)
  let target: RigPose | null = null
  let disabled = false

  const meshQuat = new Quaternion()
  const parentQuat = new Quaternion()
  const value = new Quaternion()

  const stage: MMDFrameStage = {
    id: 'library',
    run: (context) => {
      if (!target)
        return
      if (!disabled) {
        for (const index of ikChains)
          context.mmd.ikSolver.setEnabled(index, false)
        disabled = true
      }
      const hips = target.hips
      const offset = new Vector3(flip ? -hips[0] : hips[0], hips[1], flip ? -hips[2] : hips[2]).sub(restHips)
      pose.translate(translator, context.clean, offset)
      mesh.getWorldQuaternion(meshQuat)
      for (const bone of LIBRARY_BONES) {
        const node = nodes.get(bone)
        const rotation = target.rotations[bone]
        if (!node || !rotation)
          continue
        value.set(flip ? -rotation[0] : rotation[0], rotation[1], flip ? -rotation[2] : rotation[2], rotation[3])
        if (node.parent)
          node.parent.getWorldQuaternion(parentQuat)
        else
          parentQuat.identity()
        node.quaternion.copy(parentQuat.invert().multiply(meshQuat).multiply(value))
        node.updateWorldMatrix(false, true)
      }
    },
  }

  return {
    stage,
    /** The pose the next frame writes; null leaves the bones to the rest of the pipeline. */
    set(pose: RigPose | null) {
      target = pose
    },
    release() {
      target = null
      if (disabled) {
        for (const index of ikChains)
          pose.mmd.ikSolver.setEnabled(index, true)
        disabled = false
      }
    },
  }
}

/** How long a directed act takes to hand its bones back when the director stops it early, seconds. */
const ACT_RELEASE_SECONDS = 0.3

export interface MMDLibraryActs {
  /** The `library-act` pose stage: after Natural's body stages, before IK, grants and physics. */
  readonly stage: MMDFrameStage
  /** Plays the director's accepted performance `seq` as `act`; a newer one takes over from the one playing. */
  play: (seq: number, act: LibraryActBody) => void
  /** Hands the bones of performance `seq` back over a short fade, when the director ends it before the act did. */
  stop: (seq: number) => void
  setStyle: (style: LibraryStyle) => void
  /** A world point in the library's frame for this rig, in leg lengths: where a wave aims. */
  toLibrary: (point: Vector3) => Vec3
}

/**
 * Directed library acts layered over MMD Natural. Natural keeps the body, the gaze and the generated travel; while an act
 * plays, a standing library performer on this rig chooses its track and the stage turns the bones of the track's groups
 * toward it by the act's own weight, so it fades in and out over Natural. Each bone takes its library turn relative to its
 * library parent as Natural posed it, so the act rides on her trunk and facing. The legs stay with MMD's IK on Natural's
 * foot targets; a whole-body act moves the hips by its own offset and the IK keeps the feet planted. `onEnd` reports each
 * performance's end for the director, as a clip layer does.
 */
export function createMMDLibraryActs(pose: MMDBodyPose, rig: LibraryRig, library: MotionLibrary, options: {
  style?: LibraryStyle
  onEnd: (seq: number, state: 'finished' | 'failed') => void
}): MMDLibraryActs {
  const flip = facingFlip(pose)
  const mesh = pose.mmd.mesh
  const nodes = new Map<LibraryBone, Bone>()
  for (const bone of rig.bones) {
    const node = pose.bone(pose.rig.bones[bone])
    if (node)
      nodes.set(bone, node)
  }
  const translator = pose.bone(pose.rig.hipsTranslation.center ?? pose.rig.hipsTranslation.groove ?? pose.rig.bones.hips ?? null)
  const performer = createLibraryPerformer({ library, seed: 1, start: { x: 0, z: 0, yaw: 0, restPhase: 0 }, style: options.style })
  const solver = createRigSolver(rig)
  let requestSeq = 0
  let playing: { seq: number, request: LibraryActRequest, shown: boolean, hipsFrom: Vec3 | null } | null = null
  /** The last layered pose, kept to fade it out when the director stops the act early. */
  let last: { pose: RigPose, groups: ReadonlySet<BodyGroup>, weight: number, hipsFrom: Vec3 | null } | null = null
  let releasing = false

  const libWorld = new Map<LibraryBone, Quaternion>()
  const base = new Quaternion()
  const target = new Quaternion()
  const parentQuat = new Quaternion()
  const origin = new Vector3()
  const shift = new Vector3()

  function layer(rigPose: RigPose, groups: ReadonlySet<BodyGroup>, weight: number, hipsFrom: Vec3 | null): void {
    if (weight <= 0)
      return
    mesh.updateWorldMatrix(true, true)
    for (const bone of rig.bones) {
      const rotation = rigPose.rotations[bone]
      if (!rotation)
        continue
      const world = libWorld.get(bone) ?? new Quaternion()
      world.set(flip ? -rotation[0] : rotation[0], rotation[1], flip ? -rotation[2] : rotation[2], rotation[3])
      libWorld.set(bone, world)
      const group = BONE_GROUP[bone]
      const node = nodes.get(bone)
      if (!node || group === 'legs' || !groups.has(group))
        continue
      const parent = rig.parent[bone]
      const parentNode = parent && nodes.get(parent)
      const parentWorld = parent && libWorld.get(parent)
      // The library turn relative to its library parent, on top of that parent as Natural posed it.
      if (parentNode && parentWorld) {
        parentNode.getWorldQuaternion(base)
        target.copy(parentWorld).invert().multiply(world)
      }
      else {
        if (node.parent)
          node.parent.getWorldQuaternion(base)
        else
          base.identity()
        target.copy(world)
      }
      base.multiply(target)
      if (node.parent)
        node.parent.getWorldQuaternion(parentQuat)
      else
        parentQuat.identity()
      node.quaternion.slerp(parentQuat.invert().multiply(base), weight)
      node.updateWorldMatrix(false, true)
    }
    if (groups.has('hips') && hipsFrom && translator) {
      const [x, y, z] = [rigPose.hips[0] - hipsFrom[0], rigPose.hips[1] - hipsFrom[1], rigPose.hips[2] - hipsFrom[2]]
      shift.set(flip ? -x : x, y, flip ? -z : z).multiplyScalar(weight)
      mesh.localToWorld(shift)
      mesh.localToWorld(origin.set(0, 0, 0))
      if (translator.parent) {
        translator.parent.worldToLocal(shift)
        translator.parent.worldToLocal(origin)
      }
      translator.position.add(shift.sub(origin))
      translator.updateWorldMatrix(false, true)
    }
  }

  const stage: MMDFrameStage = {
    id: 'library-act',
    run: (context) => {
      if (releasing && last) {
        last.weight -= context.dt / ACT_RELEASE_SECONDS
        if (last.weight <= 0) {
          releasing = false
          last = null
          return
        }
        layer(last.pose, last.groups, last.weight, last.hipsFrom)
        return
      }
      if (!playing)
        return
      const frame = performer.step(context.dt, { goal: null, act: playing.request, look: null })
      const solved = solver.solve(frame.pose, context.dt).pose
      if (frame.events.some(event => event.kind === 'fallback' && event.reason === 'no-act-for-request')) {
        options.onEnd(playing.seq, 'failed')
        playing = null
        return
      }
      const track = frame.act && library.tracks.get(frame.act.id)
      if (!frame.act || !track) {
        if (playing.shown) {
          options.onEnd(playing.seq, 'finished')
          playing = null
          last = null
        }
        return
      }
      playing.shown = true
      playing.hipsFrom ??= solved.hips
      last = { pose: solved, groups: new Set(track.groups), weight: frame.act.weight, hipsFrom: playing.hipsFrom }
      layer(solved, last.groups, last.weight, last.hipsFrom)
    },
  }

  return {
    stage,
    play(seq, act) {
      releasing = false
      playing = { seq, request: { ...act, seq: ++requestSeq } as LibraryActRequest, shown: false, hipsFrom: playing?.hipsFrom ?? null }
    },
    stop(seq) {
      if (playing?.seq !== seq)
        return
      playing = null
      releasing = last !== null
    },
    setStyle: style => performer.setStyle(style),
    toLibrary(point) {
      const at = mesh.worldToLocal(point.clone()).divideScalar(rig.legLength)
      return flip ? [-at.x, at.y, -at.z] : [at.x, at.y, at.z]
    },
  }
}
