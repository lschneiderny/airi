import type { LibraryActBody, LibraryActReading, LibraryActRequest, LibraryRig, LibraryRigRest, LibrarySpeech, LibraryStyle, RigPose, TouchRegion } from '@proj-airi/motion-driver-humanoid/library'
import type { BodyGroup, LibraryBone, MotionLibrary, Vec3 } from '@proj-airi/motion-library'
import type { Bone } from 'three'

import type { MMDBodyPose } from './body/pose'
import type { MMDFrameContext, MMDFrameStage } from './frame-pipeline'

import { actFamily, createLibraryPerformer, createRigSolver, emptyActReading, readLibraryActs, remainingSpeech } from '@proj-airi/motion-driver-humanoid/library'
import { BODY_GROUPS, BONE_GROUP, LIBRARY_BONES } from '@proj-airi/motion-library'
import { Quaternion, Vector3 } from 'three'

/**
 * Library axes face +Z with +X on her left. A PMX converted by three-mmd faces +Z or, on some rigs, -Z; a rig that faces
 * -Z is turned half a turn about Y, which negates X and Z of positions and of rotation axes.
 */
function facingFlip(pose: MMDBodyPose): boolean {
  return pose.forward.z < 0
}

/** The MMD rig's bind-pose joints in library axes, for `buildLibraryRig`, whatever pose she shows. Physics-owned bones are left out. */
export function readMMDLibraryRest(pose: MMDBodyPose): LibraryRigRest {
  const flip = facingFlip(pose)
  const joints: Partial<Record<LibraryBone, Vec3>> = {}
  for (const bone of LIBRARY_BONES) {
    const node = pose.bone(pose.rig.bones[bone])
    if (!node)
      continue
    const at = pose.restPosition(node)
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
  const restHips = pose.restPosition(nodes.get('hips')!)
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

/** How long an act cut short takes to hand its groups back, seconds; the performer eases the act out as long. */
const ACT_RELEASE_SECONDS = 0.3

/** How the MMD body hands the library standing acting this frame. */
export interface MMDLibraryBodyInput {
  /**
   * How much of the hips, trunk, head and arms the library owns, 0 to 1: the body eases it in while she stands free and
   * out while the generated body acts. An act still owns its own groups by its weight below 1.
   */
  own: number
  /** What Natural's attention looks at, a world point; null looks ahead. */
  look: Vector3 | null
  /** Natural's latest poke, answered with a touch reaction while the library owns her. */
  poke: { seq: number, region: string, x: number } | null
  /**
   * The share of her hips the travel library holds, 0 to 1: all of them while it holds her legs, then what still eases
   * out. The standing library poses the rest, since travel's pose already carries the hips she stood with.
   */
  hipsHeld: number
  /** Whether the library acts her speech now: it owns her standing. Otherwise her speech gets no library beats. */
  speech: boolean
}

export interface MMDLibraryBody {
  /** Steps the performer and layers its pose; after the body's own stages, before the eyes, IK, grants and physics. */
  run: (context: MMDFrameContext, input: MMDLibraryBodyInput) => void
  /** Plays the director's accepted performance `seq` as `act`; a newer one takes over from the one playing. */
  play: (seq: number, act: LibraryActBody) => void
  /** Ends performance `seq` from where it is, when the director stops it before the act did. */
  stop: (seq: number) => void
  /** Drops whatever plays and starts again from her rest, as when Natural resumes after another driver. */
  reset: () => void
  /**
   * Seconds her first sound should wait for a beat to prepare the first of `stresses` it acts, each `in` seconds after
   * that sound, within `allowance`; 0 unless `acting` says the library acts her speech now.
   */
  speechLead: (stresses: readonly { in: number, strength: number }[], allowance: number) => number
  /** The stresses of her speech still to come, from now; null when she has nothing more to say. */
  speak: (stresses: readonly { in: number, strength: number }[] | null) => void
  /** Speech stopped early: no more beats, and one that plays eases out from where it is. */
  cancelSpeech: () => void
  setStyle: (style: LibraryStyle) => void
  /** A world point in the library's frame for this rig, in leg lengths, as she faces now: where a wave aims. */
  toLibrary: (point: Vector3) => Vec3
  /** What the library plays: its ownership, the rest or act track, whether attention holds a target, and its acting. */
  readonly diagnostics: { own: number, rest: string, looking: boolean } & LibraryActReading
  /**
   * The share by which the last `run` turned each arm, 0 to 1: above 0 only while an act plays or eases out on it. The
   * body clears an arm the library turned against the trunk she shows (`MMDBodyPerformer.clearDrawnArms`).
   */
  readonly armWeights: Readonly<Record<'left' | 'right', number>>
  /**
   * The share by which the last `run` posed the hips, 0 to 1, by her standing or by an act. It turns them by this share
   * even on a rig where it moves no translation bone.
   */
  readonly hipsWeight: number
  /**
   * The bone the last `run` moved the hips translation on, and the share it moved there, 0 to 1: the share of what
   * earlier stages wrote to that bone it replaced. Weight 0 when it moved none.
   */
  readonly hipsTranslation: { readonly bone: string | null, readonly weight: number }
}

/**
 * Natural's standing acting from the motion library on an MMD rig. One standing library performer plays her varied
 * rests and changes of support, the director's acts, touch reactions and ordinary attention; the body tells it each frame
 * how much it owns. It turns the hips, trunk and head toward the performer's pose by that share, and an act's own groups,
 * the arms included, by at least the act's weight, each bone relative to its library parent as already posed, so the pose rides on
 * her facing. It moves the hips translation toward the library's, turned with her facing. The legs stay with MMD's IK
 * on the body's planted feet, the fingers with the body's arms, and the eyes with the body. `onEnd` reports each
 * directed performance's end for the director, as a clip layer does.
 */
export function createMMDLibraryBody(pose: MMDBodyPose, rig: LibraryRig, library: MotionLibrary, options: {
  style?: LibraryStyle
  onEnd: (seq: number, state: 'finished' | 'failed') => void
}): MMDLibraryBody {
  const flip = facingFlip(pose)
  const mesh = pose.mmd.mesh
  const nodes = new Map<LibraryBone, Bone>()
  for (const bone of rig.bones) {
    const node = pose.bone(pose.rig.bones[bone])
    if (node)
      nodes.set(bone, node)
  }
  const hipsNode = nodes.get('hips')
  const translator = pose.rig.hipsTranslation.center ?? pose.rig.hipsTranslation.groove ?? pose.rig.bones.hips ?? null
  const restHips = rig.rest.hips ?? [0, 0, 0]
  // Her facing and feet stay with the body, so she does not turn on the spot to wave.
  let style = options.style
  const createPerformer = () => createLibraryPerformer({ library, seed: 1, start: { x: 0, z: 0, yaw: 0, restPhase: 0 }, style, turnToWave: false })
  let performer = createPerformer()
  let solver = createRigSolver(rig)
  let requestSeq = 0
  let request: LibraryActRequest | null = null
  let speechSeq = 0
  let speech: LibrarySpeech | null = null
  /** Seconds of frames this body has run, and that clock when `speech` was measured. */
  let clock = 0
  let speechAt = 0
  /** Whether the library acted her speech on the last frame. */
  let acting = false
  /** The director's performance that plays now, and whether its act has shown yet. */
  let directed: { seq: number, shown: boolean } | null = null
  /** The poke seen last; undefined until the first frame, whose poke, if any, came before she could answer it. */
  let lastPoke: number | null | undefined
  const diagnostics = { own: 0, rest: 'idle-breathe', looking: false, ...emptyActReading() }
  /** The groups of the act that played last frame and its weight; an act cut short eases its groups out from there. */
  let shown: { groups: readonly BodyGroup[], weight: number } | null = null
  let release: { groups: readonly BodyGroup[], weight: number } | null = null

  const libWorld = new Map<LibraryBone, Quaternion>()
  const weights = new Map<BodyGroup, number>()
  const armWeights = { left: 0, right: 0 }
  const hipsTranslation = { bone: translator, weight: 0 }
  const base = new Quaternion()
  const target = new Quaternion()
  const parentQuat = new Quaternion()
  const meshQuat = new Quaternion()
  const facing = new Quaternion()
  const offset = new Vector3()
  const before = new Vector3()
  const local = new Vector3()

  /** Her facing in the mesh: the frame the library's hips turn in, the parent of the hips as posed now. */
  function facingNow(): Quaternion {
    mesh.getWorldQuaternion(meshQuat).invert()
    if (hipsNode?.parent)
      hipsNode.parent.getWorldQuaternion(facing)
    else
      mesh.getWorldQuaternion(facing)
    return facing.premultiply(meshQuat)
  }

  function toLibrary(point: Vector3): Vec3 {
    mesh.updateWorldMatrix(true, true)
    return libraryPoint(point)
  }

  /** `toLibrary` without bringing the bones up to date: `run` does that once, after its last write. */
  function libraryPoint(point: Vector3): Vec3 {
    mesh.updateWorldMatrix(true, false)
    const at = mesh.worldToLocal(local.copy(point)).applyQuaternion(facingNow().invert()).divideScalar(rig.legLength)
    return flip ? [-at.x, at.y, -at.z] : [at.x, at.y, at.z]
  }

  function regionOf(poke: NonNullable<MMDLibraryBodyInput['poke']>): TouchRegion {
    if (poke.region === 'head')
      return 'head'
    // The poke's X runs to the viewer's right, her left as she faces the viewer.
    return poke.x >= 0 ? 'left' : 'right'
  }

  /**
   * Each write reads its parents through `getWorldQuaternion` or `translate`, which bring that bone's ancestors up to
   * date, so `run` brings the whole model up to date once afterwards instead of after every write.
   */
  function layer(context: MMDFrameContext, rigPose: RigPose): void {
    mesh.updateWorldMatrix(true, false)
    for (const bone of rig.bones) {
      const rotation = rigPose.rotations[bone]
      if (!rotation)
        continue
      const world = libWorld.get(bone) ?? new Quaternion()
      world.set(flip ? -rotation[0] : rotation[0], rotation[1], flip ? -rotation[2] : rotation[2], rotation[3])
      libWorld.set(bone, world)
      const weight = weights.get(BONE_GROUP[bone]) ?? 0
      const node = nodes.get(bone)
      if (!node || weight <= 0)
        continue
      const parent = rig.parent[bone]
      const parentNode = parent && nodes.get(parent)
      const parentWorld = parent && libWorld.get(parent)
      // The library turn relative to its library parent, on top of that parent as already posed.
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
    }
    const hipsWeight = weights.get('hips') ?? 0
    const translatorNode = pose.bone(translator)
    if (hipsWeight > 0 && translatorNode) {
      const [x, y, z] = [rigPose.hips[0] - restHips[0], rigPose.hips[1] - restHips[1], rigPose.hips[2] - restHips[2]]
      offset.set(flip ? -x : x, y, flip ? -z : z).applyQuaternion(facingNow())
      before.copy(translatorNode.position)
      pose.translate(translator, context.clean, offset, false)
      translatorNode.position.lerpVectors(before, translatorNode.position, hipsWeight)
      hipsTranslation.weight = hipsWeight
    }
  }

  function run(context: MMDFrameContext, input: MMDLibraryBodyInput): void {
    const poke = input.poke?.seq ?? null
    if (lastPoke === undefined) {
      lastPoke = poke
    }
    else if (input.poke && input.poke.seq !== lastPoke) {
      lastPoke = input.poke.seq
      if (input.own >= 0.5) {
        // A touch takes over from a directed act, which ends here for the director.
        if (directed)
          options.onEnd(directed.seq, 'finished')
        directed = null
        request = { kind: 'touch', region: regionOf(input.poke), seq: ++requestSeq }
      }
    }
    const look = input.look ? { target: libraryPoint(input.look) } : null
    clock += context.dt
    if (acting && !input.speech)
      performer.cancelSpeech()
    // Stresses kept while she walked are relative to when they were measured: hand over only those still to come.
    if (!acting && input.speech && speech) {
      speech = remainingSpeech(speech, clock - speechAt, ++speechSeq)
      speechAt = clock
    }
    acting = input.speech
    const frame = performer.step(context.dt, { goal: null, act: request, look, speech: input.speech ? speech : null })
    if (directed && frame.events.some(event => event.kind === 'fallback' && event.reason === 'no-act-for-request')) {
      options.onEnd(directed.seq, 'failed')
      directed = null
    }
    const track = frame.act ? library.tracks.get(frame.act.id) : undefined
    // A speech beat is the library's own; only a directed act reports to the director.
    const directedTrack = track && !actFamily('beat', track.id) ? track : undefined
    if (directed) {
      if (directedTrack) {
        directed.shown = true
      }
      else if (directed.shown) {
        options.onEnd(directed.seq, 'finished')
        directed = null
      }
    }
    diagnostics.own = input.own
    diagnostics.rest = frame.travel.id
    readLibraryActs(diagnostics, frame)
    diagnostics.looking = frame.attention.looking
    if (track) {
      shown = { groups: track.groups, weight: frame.act!.weight }
      release = null
    }
    else if (shown) {
      release = shown
      shown = null
    }
    if (release) {
      release.weight -= context.dt / ACT_RELEASE_SECONDS
      if (release.weight <= 0)
        release = null
    }
    const armRest = frame.pose.armRest
    for (const group of BODY_GROUPS) {
      // An arm follows every act on it, including one still easing out after another took over.
      const armActs = group === 'leftArm' ? 1 - (armRest?.left ?? 1) : group === 'rightArm' ? 1 - (armRest?.right ?? 1) : 0
      const acting = Math.max(track?.groups.includes(group) ? frame.act!.weight : 0, armActs)
      const releasing = release?.groups.includes(group) ? release.weight : 0
      // The resting arms stay with the body's arm guard, which hangs them clear of the model's own clothes; the
      // library turns an arm only while an act plays on it.
      const owned = group === 'leftArm' || group === 'rightArm' ? 0 : input.own
      weights.set(group, group === 'legs' ? 0 : Math.max(owned, acting, releasing) * (group === 'hips' ? 1 - input.hipsHeld : 1))
    }
    armWeights.left = weights.get('leftArm') ?? 0
    armWeights.right = weights.get('rightArm') ?? 0
    hipsTranslation.weight = 0
    const layered = BODY_GROUPS.some(group => (weights.get(group) ?? 0) > 0)
    if (layered)
      layer(context, solver.solve(frame.pose, context.dt).pose)
    if (layered || look)
      mesh.updateWorldMatrix(true, true)
  }

  return {
    run,
    play(seq, act) {
      request = { ...act, seq: ++requestSeq } as LibraryActRequest
      directed = { seq, shown: false }
    },
    stop(seq) {
      if (directed?.seq !== seq)
        return
      directed = null
      // A request the performer has not read yet would otherwise start after the cancel.
      request = null
      performer.cancel()
    },
    reset() {
      speech = null
      acting = false
      performer = createPerformer()
      solver = createRigSolver(rig)
      request = null
      directed = null
      shown = null
      release = null
      lastPoke = undefined
    },
    speechLead(stresses, allowance) {
      return acting ? performer.speechLead(stresses, allowance) : 0
    },
    speak(stresses) {
      speech = stresses ? { seq: ++speechSeq, accents: stresses } : null
      speechAt = clock
    },
    cancelSpeech() {
      speech = null
      performer.cancelSpeech()
    },
    setStyle(next) {
      style = next
      performer.setStyle(next)
    },
    toLibrary,
    diagnostics,
    armWeights,
    get hipsWeight() {
      return weights.get('hips') ?? 0
    },
    hipsTranslation,
  }
}
