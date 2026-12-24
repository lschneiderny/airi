import type { MotionLibrary } from '@proj-airi/motion-library'

import type { MMDFramePipeline } from '../frame-pipeline'
import type { MMDBody } from './index'

import { buildLibraryRig, FACE_TOLERANCE } from '@proj-airi/motion-driver-humanoid/library'
import { WALK_URGENCY } from '@proj-airi/motion-driver-humanoid/types'
import { loadMotionLibrary } from '@proj-airi/motion-library'
import { AnimationClip, Euler, Quaternion, Vector3, VectorKeyframeTrack } from 'three'
import { beforeAll, describe, expect, it } from 'vitest'

import { EYE_YAW_LIMIT } from '../gaze'
import { createMMDLibraryBody, readMMDLibraryRest } from '../library'
import { readMMDRigProfile } from '../rig/rig-profile'
import { bodyFixture, cursorAt } from './fixture'
import { MMDBodyPose } from './pose'

let library: MotionLibrary

beforeAll(async () => {
  library = await loadMotionLibrary()
})

/** A rig that walks with the library, her feet read in the model's space and her knees in degrees, after half a second's stand. */
function strideFixture() {
  const fixture = bodyFixture(0, Math.PI, { toes: true, toeIk: true })
  const { pipeline, body, mesh, bone, setInput } = fixture
  setInput({ rootMotion: true })
  body.setLibraryTravel(library)
  for (let frame = 0; frame < 30; frame++)
    pipeline.step(1 / 60)
  const name = (side: 'left' | 'right') => side === 'left' ? '左' : '右'
  const at = (bones: string) => mesh.worldToLocal(bone(bones).getWorldPosition(new Vector3()))
  return {
    ...fixture,
    foot: (side: 'left' | 'right') => at(`${name(side)}足首`),
    knee: (side: 'left' | 'right') => {
      const [hip, knee, ankle] = ['足', 'ひざ', '足首'].map(part => at(name(side) + part)) as [Vector3, Vector3, Vector3]
      return knee.clone().sub(hip).angleTo(ankle.sub(knee)) * 180 / Math.PI
    },
  }
}

/** Walks her toward `goalX` until she is in a stride whose feet stand as `stands` asks. */
function walkUntil(pipeline: MMDFramePipeline, body: MMDBody, goalX: number, stands: (pivots: Record<'left' | 'right', 'heel' | 'ball' | null>) => boolean) {
  body.setLocomotionGoal({ goalX, urgency: WALK_URGENCY, arriveFacing: 0, reason: 'debug' })
  for (let frame = 0; frame < 400; frame++) {
    pipeline.step(1 / 60)
    const { pivots } = body.diagnostics.feet
    // Past the start turn, a few strides into the walk.
    if (frame > 120 && body.directorWorld.locomotionMode === 'walking' && pivots && stands(pivots))
      return
  }
  throw new Error('she never walked in the stride asked for')
}

describe('mmd library travel', () => {
  it('walks the root to the goal with the leg IK off, then hands the legs back to the stance', () => {
    const { pipeline, body, mmd, mesh, rig, setInput, setRootX } = bodyFixture()
    setInput({ rootMotion: true })
    for (let frame = 0; frame < 30; frame++)
      pipeline.step(1 / 60)
    expect(body.setLibraryTravel(library)).toBe(true)
    const ikChains = [rig.legIk.left!.ikBoneIndex, rig.legIk.right!.ikBoneIndex]
    const ikOn = () => ikChains.map(index => mmd.ikSolver.isEnabled(index))
    // The last pose stage sees the flags the frame's IK solve runs with.
    let solvesWithIkOff = false
    pipeline.poseStages.push({ id: 'probe', run: () => {
      if (body.directorWorld.locomotionMode === 'walking')
        solvesWithIkOff ||= ikOn().every(enabled => !enabled)
    } })

    // Two legs away: a goal within a leg or so takes short steps instead of a walk.
    body.setLocomotionGoal({ goalX: 20, urgency: WALK_URGENCY, arriveFacing: 0, reason: 'debug' })
    const modes = new Set<string>()
    const sources = new Set<string | undefined>()
    let slip = 0
    let footError = 0
    let peakHeld = true
    for (let frame = 0; frame < 1800; frame++) {
      pipeline.step(1 / 60)
      const mode = body.directorWorld.locomotionMode
      modes.add(mode)
      if (mode === 'walking') {
        const locomotion = body.diagnostics.locomotion
        sources.add(locomotion?.source)
        // A planted ankle slides less than the root travels in the frame; a swinging one would move further.
        if (locomotion && locomotion.speed > 1)
          slip = Math.max(slip, locomotion.skate / (locomotion.speed / 60))
        footError = Math.max(footError, body.diagnostics.feet?.maxError ?? Infinity)
        peakHeld &&= (locomotion?.skateContactPeak ?? -1) >= (locomotion?.skate ?? 0)
      }
      if (Math.abs(mesh.position.x - 20) < 1.5)
        body.setLocomotionGoal(null)
      if (modes.has('walking') && mode === 'idle')
        break
    }
    expect(modes).toContain('walking')
    expect(solvesWithIkOff).toBe(true)
    expect([...sources]).toEqual(['library'])
    expect(slip).toBeGreaterThan(0)
    expect(slip).toBeLessThan(0.3)
    expect(peakHeld).toBe(true)
    // Measured where the library's solver pivots each planted foot: it holds within a tenth of a leg on this fixture.
    expect(footError).toBeGreaterThan(0)
    expect(footError).toBeLessThan(0.1 * readMMDRigProfile(mmd.pmx).legLength!)
    expect(body.directorWorld.locomotionMode).toBe('idle')
    expect(ikOn()).toEqual([true, true])
    expect(Math.abs(mesh.position.x - 20)).toBeLessThan(2)
    expect(body.traveling).toBe(false)
    // She turned to face the heading the goal asked for before the library let go.
    expect(Math.abs(mesh.rotation.y)).toBeLessThan(FACE_TOLERANCE)

    // A drag puts her somewhere new; the library starts there and she stays put without a goal.
    setRootX(-4, { teleport: false })
    for (let frame = 0; frame < 30; frame++)
      pipeline.step(1 / 60)
    expect(mesh.position.x).toBe(-4)
  })

  it('swings her arms clear of her body through a walk, with the hang and carriage she stands in (issue 495)', () => {
    // Natural writes the arms as a turn from the bind pose. Written on the arms travel posed, it hung them twice, through
    // her trunk, on every frame travel carried her.
    const { pipeline, body, mmd, mesh, rig, setInput } = bodyFixture(0, Math.PI, { arms: true, bodies: true, skin: true })
    setInput({ rootMotion: true })
    for (let frame = 0; frame < 120; frame++)
      pipeline.step(1 / 60)
    const pose = new MMDBodyPose(mmd, rig)
    const local = (name: string) => mesh.worldToLocal(pose.bone(name)!.getWorldPosition(new Vector3()))
    // How far each elbow stands out from the hips across her, and the wrists' reach forward and back.
    const across = () => Math.min(Math.abs(local('左ひじ').x - local('下半身').x), Math.abs(local('右ひじ').x - local('下半身').x))
    const standing = across()
    expect(body.setLibraryTravel(library)).toBe(true)
    body.setLocomotionGoal({ goalX: 20, urgency: WALK_URGENCY, arriveFacing: 0, reason: 'debug' })
    let carried = 0
    let deepest = 0
    let narrowest = Infinity
    const reach = { min: Infinity, max: -Infinity }
    for (let frame = 0; frame < 1800; frame++) {
      pipeline.step(1 / 60)
      if (Math.abs(mesh.position.x - 20) < 1.5)
        body.setLocomotionGoal(null)
      if ((body.diagnostics.locomotion?.weight ?? 0) <= 0)
        continue
      carried++
      const { left, right } = body.diagnostics.arms!.penetration
      deepest = Math.max(deepest, left, right)
      narrowest = Math.min(narrowest, across())
      if (body.directorWorld.locomotionMode === 'walking') {
        const forward = local('左手首').dot(pose.forward)
        reach.min = Math.min(reach.min, forward)
        reach.max = Math.max(reach.max, forward)
      }
      if (body.directorWorld.locomotionMode === 'idle' && carried > 60)
        break
    }
    expect(carried).toBeGreaterThan(60)
    expect(deepest).toBe(0)
    // The elbows stay out at her sides; the double hang put them inside her hips.
    expect(narrowest).toBeGreaterThan(0.8 * standing)
    // The walk still swings the arm forward and back.
    expect(reach.max - reach.min).toBeGreaterThan(0.1 * readMMDRigProfile(mmd.pmx).legLength!)
  })

  it('lets a clip take her body at once, even while she turns to face after a walk', () => {
    const { pipeline, body, mmd, mesh, rig, setInput } = bodyFixture()
    setInput({ rootMotion: true })
    for (let frame = 0; frame < 30; frame++)
      pipeline.step(1 / 60)
    body.setLibraryTravel(library)
    // Walking right, she arrives facing right and must turn to face the viewer.
    body.setLocomotionGoal({ goalX: 6, urgency: WALK_URGENCY, arriveFacing: 0, reason: 'debug' })
    let turning = false
    for (let frame = 0; frame < 1800 && !turning; frame++) {
      pipeline.step(1 / 60)
      if (Math.abs(mesh.position.x - 6) < 2)
        body.setLocomotionGoal(null)
      turning = body.diagnostics.locomotion?.goalX === null && body.directorWorld.locomotionMode === 'turning'
    }
    expect(turning).toBe(true)
    const depth = mesh.position.z

    setInput({ rootMotion: true, fullLayerPlaying: true })
    pipeline.step(1 / 60)
    // She lets go where she stands, depth included.
    expect(mesh.position.z).toBeCloseTo(depth, 6)
    expect(body.directorWorld.locomotionMode).toBe('idle')
    expect([rig.legIk.left!.ikBoneIndex, rig.legIk.right!.ikBoneIndex].map(index => mmd.ikSolver.isEnabled(index))).toEqual([true, true])
  })

  it('leaves the IK flags the animation set as they were once each frame has solved', () => {
    const { pipeline, body, mmd, mesh, rig, setInput } = bodyFixture()
    setInput({ rootMotion: true })
    for (let frame = 0; frame < 30; frame++)
      pipeline.step(1 / 60)
    body.setLibraryTravel(library)
    body.setLocomotionGoal({ goalX: 6, urgency: WALK_URGENCY, arriveFacing: 0, reason: 'debug' })
    const authored = rig.legIk.left!.ikBoneIndex
    const other = rig.legIk.right!.ikBoneIndex
    let held = 0
    for (let frame = 0; frame < 600; frame++) {
      // While the library holds her legs the foot stage stands down, so only the animation sets the flags: here, an
      // IK-off track on one chain from the second held frame on.
      if (held === 1)
        mmd.ikSolver.setEnabled(authored, false)
      pipeline.step(1 / 60)
      // Once she rests the library fades out and Natural's foot contact holds her feet through the IK, as at rest.
      if ((body.diagnostics.locomotion?.weight ?? 0) <= 0 || body.directorWorld.locomotionMode === 'idle')
        continue
      if (held++ >= 1) {
        expect(mmd.ikSolver.isEnabled(authored)).toBe(false)
        expect(mmd.ikSolver.isEnabled(other)).toBe(true)
      }
      if (Math.abs(mesh.position.x - 6) < 2)
        body.setLocomotionGoal(null)
    }
    expect(held).toBeGreaterThan(60)
  })

  it('holds a planted foot through turns on the spot as well as on the straight, and hands the feet back where they stand', () => {
    // She turns her stance toward a cursor off to her left, then walks right: she turns on the spot to start and again
    // to face the viewer once she stops. Natural's sway, hip turn and stance yaw ride on the pelvis and hips, which carry
    // the legs.
    const { pipeline, body, mmd, mesh, bone, setInput, input } = bodyFixture()
    const legLength = readMMDRigProfile(mmd.pmx).legLength!
    setInput({ rootMotion: true, ...cursorAt(input.intent, new Vector3(30, 18, 2)) })
    body.setLibraryTravel(library)
    for (let frame = 0; frame < 300; frame++)
      pipeline.step(1 / 60)
    expect(body.diagnostics.lookAt.turns).toBeGreaterThan(0)
    body.setLocomotionGoal({ goalX: 10, urgency: WALK_URGENCY, arriveFacing: 0, reason: 'debug' })
    const drift: Record<string, number> = {}
    const ankles = [bone('左足首'), bone('右足首')]
    let handBack: Vector3[] | null = null
    let handBackDrift = 0
    for (let frame = 0; frame < 2400; frame++) {
      pipeline.step(1 / 60)
      const mode = body.directorWorld.locomotionMode
      const weight = body.diagnostics.locomotion?.weight ?? 0
      if (weight > 0 && mode !== 'idle')
        drift[mode] = Math.max(drift[mode] ?? 0, (body.diagnostics.feet?.maxError ?? Infinity) / legLength)
      if (weight > 0 && mode === 'idle' && drift.turning !== undefined) {
        const now = ankles.map(ankle => ankle.getWorldPosition(new Vector3()))
        handBack ??= now
        handBackDrift = Math.max(handBackDrift, ...now.map((at, index) => Math.hypot(at.x - handBack![index]!.x, at.z - handBack![index]!.z) / legLength))
      }
      if (Math.abs(mesh.position.x - 10) < 1.5)
        body.setLocomotionGoal(null)
      if (handBack && weight === 0)
        break
    }
    // On this fixture a straight walk holds its planted points within 0.027 leg, about 0.02 of it the height between
    // the stance's ground and the library's; a turn on the spot drifted 0.37.
    expect(drift.turning).toBeDefined()
    for (const mode of Object.keys(drift))
      expect(drift[mode], mode).toBeLessThan(0.035)
    expect(handBack).not.toBeNull()
    expect(handBackDrift).toBeLessThan(0.002)
  })

  it.each([
    { rig: 'a groove bone', groove: true, goal: 12, hz: 60 },
    { rig: 'no groove bone, whose center carries the pelvis', groove: false, goal: 12, hz: 60 },
    { rig: 'a groove bone', groove: true, goal: -12, hz: 60 },
    { rig: 'a groove bone', groove: true, goal: 12, hz: 30 },
  ])('keeps each planted heel or ball where it stands while Natural takes her legs back, on a rig with $rig, after a walk to $goal at $hz Hz', ({ groove, goal, hz }) => {
    // Natural's leg IK took each foot back by its ankle on the stance's foot baseline with the foot flat, so a heel
    // that the library held raised or a ball it held lowered jumped as the release began. Without a groove bone the
    // foot contact also moved the center from the clean pose, dropping the library's share of it.
    const { pipeline, body, mmd, rig, bone, setInput } = bodyFixture(0, Math.PI, { toeIk: true, groove })
    setInput({ rootMotion: true })
    body.setLibraryTravel(library)
    const pivots = buildLibraryRig(readMMDLibraryRest(new MMDBodyPose(mmd, rig))).travel
    if (!pivots.available)
      throw new Error('the fixture cannot walk')
    const ankles = { left: bone('左足首'), right: bone('右足首') }
    const flip = new MMDBodyPose(mmd, rig).forward.z < 0
    const pivotAt = (side: 'left' | 'right', kind: 'heel' | 'ball') => {
      const [x, y, z] = pivots.pivots[side][kind]
      const ankle = ankles[side]
      return new Vector3(flip ? -x : x, y, flip ? -z : z).applyQuaternion(ankle.getWorldQuaternion(new Quaternion())).add(ankle.getWorldPosition(new Vector3()))
    }
    for (let frame = 0; frame < 30; frame++)
      pipeline.step(1 / hz)
    body.setLocomotionGoal({ goalX: goal, urgency: WALK_URGENCY, arriveFacing: 0, reason: 'debug' })
    let held: { side: 'left' | 'right', kind: 'heel' | 'ball', at: Vector3 }[] = []
    let releasing = 0
    let natural = 0
    let error = 0
    let skate = 0
    let reported = 0
    for (let frame = 0; frame < 1800 && natural < hz / 2; frame++) {
      const before = held.map(({ side, kind }) => pivotAt(side, kind))
      pipeline.step(1 / hz)
      const locomotion = body.diagnostics.locomotion!
      if (locomotion.goalX !== null && Math.abs(locomotion.position.x - goal) < 2)
        body.setLocomotionGoal(null)
      // Which heel or ball the library's solver plants is not public; the diagnostics carry only the skate it measures.
      const travel = (body as unknown as { libraryTravel: { holding: boolean, weight: number, frame: { performer: { pose: { contacts: Record<'left' | 'right', { pivot: string } | null> } } } | null } }).libraryTravel
      if (travel.holding) {
        // The last frame the library holds her legs: the pivots each planted foot stands on.
        const contacts = travel.frame?.performer.pose.contacts
        held = (['left', 'right'] as const).flatMap((side) => {
          const contact = contacts?.[side]
          const kind = contact?.pivot === 'ball' ? 'ball' : 'heel'
          return contact ? [{ side, kind, at: pivotAt(side, kind) }] : []
        })
        continue
      }
      if (!held.length)
        continue
      if (travel.weight > 0)
        releasing++
      else
        natural++
      // The error the desktop gate reads: while the library keeps weight, each held point's distance from where it
      // landed; then each solved ankle's distance from its target. With the leg IK seeded from the library's legs, which
      // straighten as its weight fades, it reached 0.26 after the walk to the left; with each ankle target placed under
      // the previous frame's foot turn, 0.033 at 30 Hz.
      reported = Math.max(reported, body.diagnostics.feet.maxError)
      for (const [index, { side, kind, at }] of held.entries()) {
        const now = pivotAt(side, kind)
        error = Math.max(error, now.distanceTo(at))
        skate = Math.max(skate, Math.hypot(now.x - before[index]!.x, now.z - before[index]!.z))
      }
    }
    expect(releasing).toBeGreaterThan(5)
    expect(natural).toBe(hz / 2)
    // The desktop gate's limits in model units, through the release and Natural's first half second.
    expect(skate).toBeLessThan(0.05)
    expect(error).toBeLessThan(0.05)
    expect(reported).toBeLessThan(0.02)
  })

  // A held emotion plans its own support, which must not shift her weight while the library carries her either.
  it.each([null, 'sleepy'] as const)('keeps both feet on the floor after the library hands them back to a stance that lifts a free heel (held %s)', (emotion) => {
    // Natural lifts the heel of the leg her weight leaves, about its ball. The library holds a planted heel through the
    // hand-back, so a free heel already lifted while she walked turned that foot toe-down about the held heel: the ball
    // sank through the floor (0.22 units here, 0.15 on a real rig), the foot stayed planted there, and on the real rig
    // the leg could no longer reach it (#437).
    const { pipeline, body, mmd, rig, bone, input, setInput } = bodyFixture(0, Math.PI, { toeIk: true })
    setInput({ rootMotion: true, intent: { ...input.intent, held: { ...input.intent.held, emotion, strength: emotion ? 1 : 0, level: emotion ? 1 : 0 } } })
    body.setLibraryTravel(library)
    const pivots = buildLibraryRig(readMMDLibraryRest(new MMDBodyPose(mmd, rig))).travel
    if (!pivots.available)
      throw new Error('the fixture cannot walk')
    const ankles = { left: bone('左足首'), right: bone('右足首') }
    const flip = new MMDBodyPose(mmd, rig).forward.z < 0
    const lowest = () => Math.min(...(['left', 'right'] as const).flatMap(side => (['heel', 'ball'] as const).map((kind) => {
      const [x, y, z] = pivots.pivots[side][kind]
      return new Vector3(flip ? -x : x, y, flip ? -z : z).applyQuaternion(ankles[side].getWorldQuaternion(new Quaternion())).add(ankles[side].getWorldPosition(new Vector3())).y
    })))
    for (let frame = 0; frame < 120; frame++)
      pipeline.step(1 / 60)
    const floor = lowest()
    body.setLocomotionGoal({ goalX: 12, urgency: WALK_URGENCY, arriveFacing: 0, reason: 'debug' })
    let released = false
    let rested = 0
    let sink = 0
    for (let frame = 0; frame < 1800 && rested < 90; frame++) {
      pipeline.step(1 / 60)
      const locomotion = body.diagnostics.locomotion!
      if (locomotion.goalX !== null && Math.abs(locomotion.position.x - 12) < 2)
        body.setLocomotionGoal(null)
      released ||= locomotion.goalX === null && locomotion.mode === 'idle'
      if (!released)
        continue
      if (locomotion.weight === 0)
        rested++
      sink = Math.max(sink, floor - lowest())
    }
    expect(rested).toBe(90)
    // The hand-back keeps each held point where the library planted it, 0.017 units under the stance's floor here.
    expect(sink).toBeLessThan(0.03)
  })

  it('keeps her feet under her hips as she turns home after walks that end facing away', () => {
    // Each walk takes the hip yaw her stance turned to onto the root, but the foot stage kept summing the turn steps
    // before it. After a few walks Natural's next turn set each foot down that far off her hips: 90 degrees after 24
    // walks on a real rig, a leg too twisted to reach its foot, which stood on its toes (#437).
    const { pipeline, body, mesh, bone, setInput } = bodyFixture(0, Math.PI, { toeIk: true })
    // The viewer straight ahead and far away, so each walk's arrival facing leaves her turned from her home.
    setInput({ rootMotion: true, points: { cursor: null, chat: null, camera: new Vector3(0, 21, 4000) } })
    body.setLibraryTravel(library)
    const yaw = (from: Vector3, to: Vector3) => Math.atan2(to.x - from.x, to.z - from.z)
    const twist = () => {
      const pelvis = new Vector3(0, 0, 1).applyQuaternion(bone('下半身').getWorldQuaternion(new Quaternion()))
      const facing = Math.atan2(pelvis.x, pelvis.z)
      return (['左', '右'] as const).map(side => yaw(bone(`${side}足首`).getWorldPosition(new Vector3()), bone(`${side}つま先`).getWorldPosition(new Vector3())) - facing)
    }
    for (let frame = 0; frame < 120; frame++)
      pipeline.step(1 / 60)
    const stood = twist()
    const walks = [{ goalX: -3, facing: Math.PI / 4 }, { goalX: 4, facing: Math.PI / 4 }, { goalX: -2, facing: -Math.PI / 4 }, { goalX: 5, facing: Math.PI / 4 }]
    let worst = 0
    for (const walk of walks) {
      body.setLocomotionGoal({ goalX: walk.goalX, urgency: WALK_URGENCY, arriveFacing: walk.facing, reason: 'debug' })
      let rested = 0
      for (let frame = 0; frame < 2400 && rested < 240; frame++) {
        pipeline.step(1 / 60)
        const locomotion = body.diagnostics.locomotion!
        if (locomotion.goalX !== null && locomotion.mode === 'idle' && Math.abs(mesh.position.x - walk.goalX) < 2.5)
          body.setLocomotionGoal(null)
        rested = locomotion.goalX === null && locomotion.weight === 0 ? rested + 1 : 0
      }
      expect(rested).toBe(240)
      expect(body.diagnostics.lookAt.turning).toBe(false)
      worst = Math.max(worst, ...twist().map((angle, index) => Math.abs(Math.atan2(Math.sin(angle - stood[index]!), Math.cos(angle - stood[index]!)))))
    }
    expect(body.diagnostics.lookAt.turns).toBeGreaterThan(2)
    expect(worst * 180 / Math.PI).toBeLessThan(5)
  })

  it('keeps her head where it points when a new walk takes the turn her stance made onto the root', () => {
    // The performer read the hand-over as a body turn and turned her head and neck back by it in one frame (#561).
    for (const side of [1, -1]) {
      const { pipeline, body, mesh, bone, setInput } = bodyFixture()
      const camera = new Vector3(side * 28, 21, 40)
      setInput({ rootMotion: true, points: { cursor: null, chat: null, camera } })
      body.setLibraryTravel(library)
      for (let frame = 0; frame < 180; frame++)
        pipeline.step(1 / 60)
      const before = bone('頭').getWorldQuaternion(new Quaternion())
      expect(mesh.rotation.y).toBe(0)
      body.setLocomotionGoal({ goalX: side * 80, urgency: WALK_URGENCY, arriveFacing: 0, reason: 'tool' })
      pipeline.step(1 / 60)
      expect(Math.abs(mesh.rotation.y) * 180 / Math.PI).toBeGreaterThan(20)
      expect(before.angleTo(bone('頭').getWorldQuaternion(new Quaternion())) * 180 / Math.PI).toBeLessThan(3)
    }
  })

  it('keeps the roll the library left a planted foot in while Natural takes her legs back', () => {
    // The toe IK cannot set a foot's roll about its toe line; the leg's twist does. On real rigs the library's legs
    // and Natural's seeds differ by a few degrees of twist, so a held heel swung up to 0.06 units. Here the library
    // leaves each foot rolled 4 degrees.
    const { pipeline, body, mmd, rig, bone, setInput } = bodyFixture(0, Math.PI, { toeIk: true })
    setInput({ rootMotion: true })
    body.setLibraryTravel(library)
    const pivots = buildLibraryRig(readMMDLibraryRest(new MMDBodyPose(mmd, rig))).travel
    if (!pivots.available)
      throw new Error('the fixture cannot walk')
    const travel = (body as unknown as { libraryTravel: { holding: boolean, weight: number } }).libraryTravel
    const ankles = { left: bone('左足首'), right: bone('右足首') }
    const roll = new Quaternion().setFromAxisAngle(new Vector3(0, -1, 1.5).normalize(), 4 * Math.PI / 180)
    pipeline.poseStages.push({ id: 'rolled', run: () => {
      if (!travel.holding)
        return
      for (const ankle of Object.values(ankles)) {
        ankle.quaternion.multiply(roll)
        ankle.updateWorldMatrix(false, true)
      }
    } })
    const flip = new MMDBodyPose(mmd, rig).forward.z < 0
    const heel = (side: 'left' | 'right') => {
      const [x, y, z] = pivots.pivots[side].heel
      const ankle = ankles[side]
      return new Vector3(flip ? -x : x, y, flip ? -z : z).applyQuaternion(ankle.getWorldQuaternion(new Quaternion())).add(ankle.getWorldPosition(new Vector3()))
    }
    for (let frame = 0; frame < 30; frame++)
      pipeline.step(1 / 60)
    body.setLocomotionGoal({ goalX: 12, urgency: WALK_URGENCY, arriveFacing: 0, reason: 'debug' })
    let held: Record<'left' | 'right', Vector3> | null = null
    let releasing = 0
    let skate = 0
    for (let frame = 0; frame < 1800 && (!held || travel.weight > 0); frame++) {
      const before = held && { left: heel('left'), right: heel('right') }
      pipeline.step(1 / 60)
      const locomotion = body.diagnostics.locomotion!
      if (locomotion.goalX !== null && Math.abs(locomotion.position.x - 12) < 2)
        body.setLocomotionGoal(null)
      if (travel.holding) {
        held = { left: heel('left'), right: heel('right') }
        continue
      }
      if (!held || !before)
        continue
      releasing++
      for (const side of ['left', 'right'] as const)
        skate = Math.max(skate, Math.hypot(heel(side).x - before[side].x, heel(side).z - before[side].z))
    }
    expect(releasing).toBeGreaterThan(5)
    expect(skate).toBeLessThan(0.02)
  })

  it('keeps her planted feet when a new walk takes her legs back while Natural is still taking them', () => {
    const { pipeline, body, setInput } = bodyFixture(0, Math.PI, { toeIk: true })
    setInput({ rootMotion: true })
    body.setLibraryTravel(library)
    for (let frame = 0; frame < 30; frame++)
      pipeline.step(1 / 60)
    body.setLocomotionGoal({ goalX: 12, urgency: WALK_URGENCY, arriveFacing: 0, reason: 'debug' })
    let weight = 0
    let releasing = 0
    let retaken = false
    let skate = 0
    let error = 0
    for (let frame = 0; frame < 3000; frame++) {
      pipeline.step(1 / 60)
      const locomotion = body.diagnostics.locomotion!
      if (!retaken && locomotion.goalX !== null && Math.abs(locomotion.position.x - 12) < 2)
        body.setLocomotionGoal(null)
      if (!retaken && locomotion.goalX === null && locomotion.weight < weight && ++releasing === 6) {
        retaken = true
        body.setLocomotionGoal({ goalX: -6, urgency: WALK_URGENCY, arriveFacing: 0, reason: 'debug' })
      }
      weight = locomotion.weight
      // The gate's frames: from the release into the new walk and through it.
      if (releasing > 0) {
        skate = Math.max(skate, locomotion.skateContactPeak)
        error = Math.max(error, body.diagnostics.feet.maxError)
      }
      body.resetSkateContactPeak()
      if (retaken && locomotion.mode === 'idle' && Math.abs(locomotion.position.x + 6) < 2)
        break
    }
    expect(retaken).toBe(true)
    expect(body.diagnostics.locomotion!.position.x).toBeCloseTo(-6, 0)
    expect(skate).toBeLessThan(0.05)
    expect(error).toBeLessThan(0.05)
  })

  // A goal within the arrival tolerance lets her legs go a frame after the walk took them.
  it.each([12, 0.5])('keeps her planted heels at the hand-back after a full-body clip stops as a held walk to %s takes her legs', (goal) => {
    // The clip ducked Natural's foot contact, and the held walk took her legs in the frame the clip stopped. Natural's
    // contact weights then stayed ducked through the walk: at the hand-back each leg IK target blended from the clip's
    // IK bones, and both heels slid 0.72 model units in one frame.
    const { pipeline, body, mmd, mixer, rig, bone, setInput } = bodyFixture(0, Math.PI, { toeIk: true })
    setInput({ rootMotion: true })
    body.setLibraryTravel(library)
    const pivots = buildLibraryRig(readMMDLibraryRest(new MMDBodyPose(mmd, rig))).travel
    if (!pivots.available)
      throw new Error('the fixture cannot walk')
    const travel = (body as unknown as { libraryTravel: { holding: boolean, weight: number } }).libraryTravel
    const ankles = { left: bone('左足首'), right: bone('右足首') }
    const flip = new MMDBodyPose(mmd, rig).forward.z < 0
    const heel = (side: 'left' | 'right') => {
      const [x, y, z] = pivots.pivots[side].heel
      const ankle = ankles[side]
      return new Vector3(flip ? -x : x, y, flip ? -z : z).applyQuaternion(ankle.getWorldQuaternion(new Quaternion())).add(ankle.getWorldPosition(new Vector3()))
    }
    const at = (name: string) => bone(name).position.toArray()
    const clip = new AnimationClip('bow', 2, [rig.legIk.left!.ikBone, rig.legIk.right!.ikBone, 'センター'].map(name => new VectorKeyframeTrack(`.bones[${name}].position`, [0, 2], [...at(name), ...at(name)])))
    pipeline.registerClip(clip.name, clip)
    body.registerClip(clip.name, clip)
    for (let frame = 0; frame < 30; frame++)
      pipeline.step(1 / 60)
    pipeline.enqueue(() => mixer.clipAction(clip).play())
    for (let frame = 0; frame < 60; frame++)
      pipeline.step(1 / 60)
    expect(body.ownership().leftLegIk).toBe(1)
    pipeline.enqueue(() => mixer.clipAction(clip).stop())
    body.setLocomotionGoal({ goalX: goal, urgency: WALK_URGENCY, arriveFacing: 0, reason: 'debug' })
    let held: Record<'left' | 'right', Vector3> | null = null
    let releasing = 0
    let skate = 0
    let error = 0
    for (let frame = 0; frame < 1800 && (!held || travel.weight > 0); frame++) {
      const before = held && { left: heel('left'), right: heel('right') }
      pipeline.step(1 / 60)
      const locomotion = body.diagnostics.locomotion!
      if (locomotion.goalX !== null && Math.abs(locomotion.position.x - goal) < 2)
        body.setLocomotionGoal(null)
      if (travel.holding) {
        held = { left: heel('left'), right: heel('right') }
        continue
      }
      if (!held || !before)
        continue
      releasing++
      for (const side of ['left', 'right'] as const) {
        skate = Math.max(skate, Math.hypot(heel(side).x - before[side].x, heel(side).z - before[side].z))
        error = Math.max(error, Math.hypot(heel(side).x - held[side].x, heel(side).z - held[side].z))
      }
    }
    expect(releasing).toBeGreaterThan(0)
    expect(skate).toBeLessThan(0.02)
    expect(error).toBeLessThan(0.02)
  })

  it('keeps her depth off the ground line through the hand-back, and sets out from it on the next short walk', () => {
    // Turns on a pivot ball leave her off the ground line. With the stage root on the line and the depth on her hips,
    // the hand-back slid her hips back over feet held off it, and the next walk swung them out again.
    const { pipeline, body, mesh, setInput } = bodyFixture()
    setInput({ rootMotion: true })
    body.setLibraryTravel(library)
    for (let frame = 0; frame < 30; frame++)
      pipeline.step(1 / 60)
    const walks = [{ goalX: -3, facing: Math.PI / 4 }, { goalX: 4, facing: -Math.PI / 4 }, { goalX: -2, facing: Math.PI / 4 }, { goalX: 5, facing: -Math.PI / 4 }]
    const worst = { skate: 0, setOut: 0, depth: 0 }
    for (const walk of walks) {
      body.setLocomotionGoal({ goalX: walk.goalX, urgency: WALK_URGENCY, arriveFacing: walk.facing, reason: 'debug' })
      let restDepth = mesh.position.z
      let started = false
      let rested = 0
      for (let frame = 0; frame < 1800 && rested < 30; frame++) {
        pipeline.step(1 / 60)
        const locomotion = body.diagnostics.locomotion!
        if (!started && locomotion.weight > 0) {
          started = true
          worst.setOut = Math.max(worst.setOut, Math.abs(locomotion.position.z - restDepth))
        }
        if (locomotion.goalX !== null && locomotion.mode === 'idle' && Math.abs(locomotion.position.x - walk.goalX) < 2.5)
          body.setLocomotionGoal(null)
        if (locomotion.mode !== 'idle') {
          worst.skate = Math.max(worst.skate, locomotion.skateContactPeak)
        }
        body.resetSkateContactPeak()
        rested = started && locomotion.goalX === null && locomotion.weight === 0 ? rested + 1 : 0
      }
      expect(rested).toBe(30)
      // At rest the stage root stands where the walk left her, and the diagnostics report it.
      expect(body.diagnostics.locomotion!.position.z).toBe(mesh.position.z)
      restDepth = mesh.position.z
      worst.depth = Math.max(worst.depth, Math.abs(restDepth))
    }
    // The walks did leave her off the line (the fixture's leg is 10 units).
    expect(worst.depth).toBeGreaterThan(0.5)
    // Before, each later walk set out 0.86 to 1.42 units from where she stood, at the depth the travel had kept.
    expect(worst.setOut).toBeLessThan(0.05)
    expect(worst.skate).toBeLessThan(0.05)
  })

  it.each([1, -1])('keeps her hips up and her feet above the floor when a walk starts on the frame the host places her (side %i)', (side) => {
    // A height change puts her home, and a chase can start before her new stance is kept. The library planted her feet
    // where she had stood, so its solver lowered her hips to reach them and a lifted foot sank through the floor (#489).
    const { pipeline, body, mmd, mesh, bone, setInput, setRootX } = bodyFixture()
    const legLength = readMMDRigProfile(mmd.pmx).legLength!
    setInput({ rootMotion: true })
    body.setLibraryTravel(library)
    for (let frame = 0; frame < 300; frame++)
      pipeline.step(1 / 60)
    const height = (name: string) => bone(name).getWorldPosition(new Vector3()).y - mesh.getWorldPosition(new Vector3()).y
    const standing = height('頭')
    setRootX(-7 * side, { teleport: true })
    body.resetSkateContactPeak()
    body.setLocomotionGoal({ goalX: 60 * side, urgency: WALK_URGENCY, arriveFacing: 0, reason: 'debug' })
    const worst = { lowered: 0, ankle: Infinity, skate: 0, error: 0 }
    const modes = new Set<string>()
    for (let frame = 0; frame < 240; frame++) {
      pipeline.step(1 / 60)
      modes.add(body.directorWorld.locomotionMode)
      worst.skate = Math.max(worst.skate, body.diagnostics.locomotion!.skateContactPeak)
      worst.error = Math.max(worst.error, body.diagnostics.feet.maxError)
      body.resetSkateContactPeak()
      worst.lowered = Math.max(worst.lowered, standing - height('頭'))
      worst.ankle = Math.min(worst.ankle, height('左足首'), height('右足首'))
    }
    expect(modes).toContain('turning')
    expect(modes).toContain('walking')
    // Before, her head sank 0.27 leg and an ankle stood 1.5 units below the floor; now 0.035 leg, a step's bob.
    expect(worst.lowered / legLength).toBeLessThan(0.05)
    expect(worst.ankle).toBeGreaterThan(0)
    // The feet stand where the library puts them from the first frame, so they keep the desktop gate's contact limits.
    expect(worst.skate).toBeLessThan(0.005)
    expect(worst.error).toBeLessThan(0.05)
  })

  it.each([
    { name: 'Natural sways her pelvis', standing: false, cursor: false },
    { name: 'the standing library shifts her weight and her stance faces a cursor', standing: true, cursor: true },
  ])('takes her legs over where they stand when $name', ({ standing, cursor }) => {
    // Natural's pelvis offset moves the groove, the standing library moves the center off the root's axis, and the
    // stance yaw turns the center about that origin. The engagement starts from all of it, so the feet stay put.
    const { pipeline, body, mmd, rig, bone, setInput, input } = bodyFixture()
    const legLength = readMMDRigProfile(mmd.pmx).legLength!
    if (standing)
      body.attachLibrary(createMMDLibraryBody(new MMDBodyPose(mmd, rig), buildLibraryRig(readMMDLibraryRest(new MMDBodyPose(mmd, rig))), library, { onEnd: () => {} }))
    setInput(cursor ? { rootMotion: true, ...cursorAt(input.intent, new Vector3(30, 18, 2)) } : { rootMotion: true })
    body.setLibraryTravel(library)
    for (let frame = 0; frame < 300; frame++)
      pipeline.step(1 / 60)
    expect(body.libraryShare).toBe(standing ? 1 : 0)
    const ankles = [bone('左足首'), bone('右足首')]
    const stood = ankles.map(ankle => ankle.getWorldPosition(new Vector3()))
    body.setLocomotionGoal({ goalX: -10, urgency: WALK_URGENCY, arriveFacing: 0, reason: 'debug' })
    // The first frame of the engagement shows the stance with a twelfth of the library's pose; a foot that moves there
    // jumped. Later frames pivot each foot on its heel or ball as the turn begins, which moves the ankle by design.
    pipeline.step(1 / 60)
    expect(body.diagnostics.locomotion?.weight).toBeGreaterThan(0)
    const moved = Math.max(...ankles.map((ankle, index) => {
      const at = ankle.getWorldPosition(new Vector3())
      return Math.hypot(at.x - stood[index]!.x, at.z - stood[index]!.z) / legLength
    }))
    // Before, the groove snapped back by 0.13 leg; with the standing library and a stance yaw both feet moved 0.05.
    expect(moved).toBeLessThan(0.025)
  })

  it('keeps each planted heel or ball on its anchor while the library takes her legs from the stance', () => {
    // She stands turned toward a cursor, so the library takes her legs over in a turn on the spot. The stance and the
    // library both stand each foot on one anchor; blending their leg turns between them carried the feet off it.
    const { pipeline, body, setInput, input } = bodyFixture()
    setInput({ rootMotion: true, ...cursorAt(input.intent, new Vector3(30, 18, 2)) })
    body.setLibraryTravel(library)
    for (let frame = 0; frame < 300; frame++)
      pipeline.step(1 / 60)
    body.setLocomotionGoal({ goalX: 10, urgency: WALK_URGENCY, arriveFacing: 0, reason: 'debug' })
    const worst = { skate: 0, error: 0, posedSkate: 0, posedError: 0 }
    let frames = 0
    for (let frame = 0; frame < 60; frame++) {
      pipeline.step(1 / 60)
      const locomotion = body.diagnostics.locomotion!
      if (locomotion.weight >= 1)
        break
      frames++
      worst.skate = Math.max(worst.skate, locomotion.skateContactPeak)
      worst.error = Math.max(worst.error, body.diagnostics.feet.maxError)
      worst.posedSkate = Math.max(worst.posedSkate, locomotion.posed!.skatePeak)
      worst.posedError = Math.max(worst.posedError, locomotion.posed!.errorPeak)
      body.resetSkateContactPeak()
    }
    expect(frames).toBeGreaterThan(5)
    // The desktop gate's limits, in model units (the fixture's leg is 10 units). Before, a foot slid 0.12 in a frame and
    // ended 0.40 from where it stood. What is left is the stance heel settling 0.016 onto the library's ground.
    expect(worst.skate).toBeLessThan(0.005)
    expect(worst.error).toBeLessThan(0.05)
    expect(worst.posedSkate).toBeLessThan(0.005)
    expect(worst.posedError).toBeLessThan(0.05)
  })

  it.each([0.1, 0.4, 0.8])('keeps the toe joints she stands on still as the library takes her legs in full, with them %s above the floor', (height) => {
    // She stands on the balls of her feet, which roll on the toe joints the library holds. Holding the heels instead,
    // while the track still rocks each foot toe-up, lifted a joint 0.055 and slid it 0.023 at full weight.
    const { pipeline, body, bones, setInput, input } = bodyFixture(0, Math.PI, { toes: { height } })
    setInput({ rootMotion: true, ...cursorAt(input.intent, new Vector3(30, 18, 2)) })
    body.setLibraryTravel(library)
    for (let frame = 0; frame < 300; frame++)
      pipeline.step(1 / 60)
    body.setLocomotionGoal({ goalX: 10, urgency: WALK_URGENCY, arriveFacing: 0, reason: 'debug' })
    const toes = ['左つま先', '右つま先'].map(name => bones.find(bone => bone.name === name)!)
    const before = toes.map(toe => toe.getWorldPosition(new Vector3()))
    // A foot the solver holds on its ball where the track stands it flat is handed to Natural on that ball, should she stop.
    type Anchor = { pivot: string } | null
    const travel = (body as unknown as { libraryTravel: { heldPivots: () => Partial<Record<'left' | 'right', { pivot: string }>>, frame: { report: { anchors: Record<'left' | 'right', Anchor> }, performer: { pose: { contacts: Record<'left' | 'right', Anchor> } } } } }).libraryTravel
    let onBall = 0
    let full = 0
    let slide = 0
    let rise = 0
    for (let frame = 0; frame < 60 && full < 3; frame++) {
      pipeline.step(1 / 60)
      const { report: { anchors }, performer: { pose: { contacts } } } = travel.frame
      for (const side of ['left', 'right'] as const) {
        if (anchors[side]?.pivot !== 'ball' || contacts[side]?.pivot === 'ball')
          continue
        onBall++
        expect(travel.heldPivots()[side]?.pivot).toBe('ball')
      }
      if (body.diagnostics.locomotion!.weight >= 1)
        full++
      for (const [i, toe] of toes.entries()) {
        const at = toe.getWorldPosition(new Vector3())
        slide = Math.max(slide, Math.hypot(at.x - before[i]!.x, at.z - before[i]!.z))
        rise = Math.max(rise, Math.abs(at.y - height))
        before[i]!.copy(at)
      }
    }
    expect(full).toBe(3)
    expect(slide).toBeLessThan(0.02)
    // The library holds each joint at its rest height above the floor, at y 0 here.
    expect(rise).toBeLessThan(0.01)
    expect(onBall).toBeGreaterThan(0)
  })

  it('keeps the toe joints she stands on still when a takeover from that stance is called off before full weight', () => {
    // The blend holds each ball she stood on. Called off before full weight, the library let go about the heels the
    // solver had settled on, and Natural eased each foot about its heel, carrying a toe joint 0.099 units.
    const { pipeline, body, bones, setInput, input } = bodyFixture(0, Math.PI, { toes: { height: 0.4 }, toeIk: true })
    setInput({ rootMotion: true, ...cursorAt(input.intent, new Vector3(30, 18, 2)) })
    body.setLibraryTravel(library)
    for (let frame = 0; frame < 300; frame++)
      pipeline.step(1 / 60)
    // A goal where she already stands: the library takes her legs without walking, so calling it off lets go at once.
    const travel = (body as unknown as { libraryTravel: { root: { x: number, yaw: number } } }).libraryTravel
    body.setLocomotionGoal({ goalX: travel.root.x, urgency: WALK_URGENCY, arriveFacing: 0, reason: 'debug' })
    for (let frame = 0; frame < 9; frame++)
      pipeline.step(1 / 60)
    // Facing where she already faces, so nothing keeps the library once the goal is gone.
    body.setLocomotionGoal({ goalX: travel.root.x, urgency: WALK_URGENCY, arriveFacing: travel.root.yaw, reason: 'debug' })
    pipeline.step(1 / 60)
    expect(body.diagnostics.locomotion!.weight).toBeLessThan(1)
    const toes = ['左つま先', '右つま先'].map(name => bones.find(bone => bone.name === name)!)
    const before = toes.map(toe => toe.getWorldPosition(new Vector3()))
    body.setLocomotionGoal(null)
    let moved = 0
    for (let frame = 0; frame < 60; frame++) {
      pipeline.step(1 / 60)
      for (const [i, toe] of toes.entries()) {
        const at = toe.getWorldPosition(new Vector3())
        moved = Math.max(moved, Math.hypot(at.x - before[i]!.x, at.z - before[i]!.z))
      }
    }
    expect(body.diagnostics.locomotion!.weight).toBe(0)
    expect(moved).toBeLessThan(0.02)
  })

  it.each(['left', 'right'] as const)('takes her from mid-stride with her loaded foot still, steps the swinging %s foot in first and the loaded one after it (issue 544)', (swinging) => {
    const { pipeline, body, mesh, setInput, setRootX, foot, knee } = strideFixture()
    const loaded = swinging === 'left' ? 'right' : 'left'
    walkUntil(pipeline, body, 40, pivots => pivots[swinging] === null && pivots[loaded] !== null)
    const kept = foot(loaded)
    const bends = { left: knee('left'), right: knee('right') }
    const bind = { left: new Vector3(1, 1, 0), right: new Vector3(-1, 1, 0) }
    expect(kept.distanceTo(bind[loaded])).toBeGreaterThan(1)
    setInput({ dragging: true })
    const landed: Partial<Record<'left' | 'right', number>> = {}
    let loadedMoved = 0
    let bend = 0
    for (let frame = 0; frame < 120; frame++) {
      setRootX(mesh.position.x + 0.3, { teleport: false })
      pipeline.step(1 / 60)
      for (const side of ['left', 'right'] as const) {
        bend = Math.max(bend, Math.abs(knee(side) - bends[side]))
        bends[side] = knee(side)
        if (foot(side).distanceTo(bind[side]) < 0.02)
          landed[side] ??= frame
      }
      if (landed[swinging] === undefined)
        loadedMoved = Math.max(loadedMoved, foot(loaded).distanceTo(kept))
    }
    expect(loadedMoved).toBeLessThan(0.02)
    expect(landed[swinging]).toBeGreaterThan(10)
    expect(landed[loaded]).toBeGreaterThan(landed[swinging]! + 10)
    expect(bend).toBeLessThan(10)
    expect(body.directorWorld.locomotionMode).toBe('idle')
  })

  it.each(['finished', 'withdrawn', 'replaced', 'placed'] as const)('eases what a pickup left of her trunk and arms out to nothing when the next walk is %s in its takeover', (exit) => {
    const { pipeline, body, mesh, setInput, setRootX } = strideFixture()
    const travel = (body as unknown as { libraryTravel: { weight: number, trunkShare: number, armShare: number } }).libraryTravel
    const goal = (x: number) => body.setLocomotionGoal({ goalX: mesh.position.x + x, urgency: WALK_URGENCY, arriveFacing: mesh.rotation.y, reason: 'debug' })
    walkUntil(pipeline, body, 40, pivots => pivots.left === null)
    let before = [travel.trunkShare, travel.armShare]
    let fell = 0
    const step = (frames: number) => {
      for (let frame = 0; frame < frames; frame++) {
        pipeline.step(1 / 60)
        const now = [travel.trunkShare, travel.armShare]
        fell = Math.max(fell, ...now.map((share, i) => before[i]! - share))
        before = now
      }
    }
    setRootX(mesh.position.x + 1, { teleport: false })
    step(8)
    goal(exit === 'withdrawn' ? 0 : 30)
    step(1)
    // The takeover carries more of her than its own weight.
    expect(travel.weight).toBeLessThan(0.1)
    expect(travel.trunkShare).toBeGreaterThan(0.5)
    expect(travel.armShare).toBeGreaterThan(0.5)
    if (exit === 'withdrawn')
      body.setLocomotionGoal(null)
    if (exit === 'replaced') {
      step(3)
      goal(-30)
    }
    if (exit === 'placed') {
      step(3)
      setInput({ dragging: true })
      setRootX(mesh.position.x + 1, { teleport: false })
    }
    if (exit === 'finished' || exit === 'replaced') {
      step(12)
      // The library holds all of her, so nothing is carried any more; the walk then ends as any other.
      expect(travel.weight).toBe(1)
      goal(0)
      step(1)
      body.setLocomotionGoal(null)
    }
    step(400)
    expect(travel.trunkShare).toBe(0)
    expect(travel.armShare).toBe(0)
    // Cut in one frame, more than 0.5 was gone at once; the shortest ease takes 0.35 s and more.
    expect(fell).toBeLessThan(0.1)
  })

  it.each([
    { from: 'her stance', picked: false, standing: false, held: 1 },
    { from: 'a stance the standing library owns', picked: false, standing: true, held: 8 },
    { from: 'a pickup', picked: true, standing: false, held: 1 },
  ])('releases a takeover from $from that is called off without a step of her knees or hips', ({ picked, standing, held }) => {
    const { pipeline, body, mmd, rig, mesh, bone, setRootX, knee } = strideFixture()
    if (standing)
      body.attachLibrary(createMMDLibraryBody(new MMDBodyPose(mmd, rig), buildLibraryRig(readMMDLibraryRest(new MMDBodyPose(mmd, rig))), library, { onEnd: () => {} }))
    if (picked) {
      walkUntil(pipeline, body, 40, pivots => pivots.left === null)
      setRootX(mesh.position.x + 1, { teleport: false })
      for (let frame = 0; frame < 8; frame++)
        pipeline.step(1 / 60)
    }
    else {
      for (let frame = 0; frame < 300; frame++)
        pipeline.step(1 / 60)
    }
    expect(body.libraryShare).toBe(standing ? 1 : 0)
    const height = () => mesh.worldToLocal(bone('下半身').getWorldPosition(new Vector3())).y
    let bends = [knee('left'), knee('right')]
    let hips = height()
    const worst = { knee: 0, hips: 0 }
    // A goal where she stands, gone a few frames later, as the director ends one she has already reached.
    body.setLocomotionGoal({ goalX: mesh.position.x, urgency: WALK_URGENCY, arriveFacing: mesh.rotation.y, reason: 'debug' })
    let peak = 0
    for (let frame = 0; frame < 60; frame++) {
      pipeline.step(1 / 60)
      if (frame + 1 >= held)
        body.setLocomotionGoal(null)
      peak = Math.max(peak, body.diagnostics.locomotion!.weight)
      const now = [knee('left'), knee('right')]
      worst.knee = Math.max(worst.knee, ...now.map((bend, i) => Math.abs(bend - bends[i]!)))
      worst.hips = Math.max(worst.hips, Math.abs(height() - hips))
      bends = now
      hips = height()
    }
    expect(peak).toBeGreaterThan(0)
    expect(peak).toBeLessThan(1)
    expect(body.diagnostics.locomotion!.weight).toBe(0)
    // Before, her hips sank with Natural's pelvis offset counted twice and jumped back: 9.1 degrees and 0.31 units from
    // a stance, 8.8 and 0.15 after a pickup. The standing library then posed its hips over travel's at once, 6.1 degrees.
    expect(worst.knee).toBeLessThan(4)
    expect(worst.hips).toBeLessThan(0.08)
  })

  it('stands her hips where the library puts them while a stance clip moves the center and groove', () => {
    // A stance clip keys the center and groove; the library's hips offset rode on top of them, so its legs, solved for
    // its own hips, carried the planted feet with the clip.
    const { pipeline, body, bones, setInput } = bodyFixture()
    setInput({ rootMotion: true })
    body.setLibraryTravel(library)
    const moved = ['センター', 'グルーブ'].map(name => ({ index: bones.findIndex(bone => bone.name === name), rest: new Vector3() }))
    let time = 0
    pipeline.poseStages[0] = { id: 'natural', run: ({ clean, dt }) => {
      time += dt
      for (const [i, { index, rest }] of moved.entries()) {
        if (time === dt)
          rest.copy(clean.positions[index]!)
        clean.positions[index]!.copy(rest).add(new Vector3(0.15 * Math.sin(time * (2.1 - i)), 0, 0.1 * Math.sin(time * (1.7 + i))))
      }
    } }
    for (let frame = 0; frame < 30; frame++)
      pipeline.step(1 / 60)
    body.setLocomotionGoal({ goalX: 12, urgency: WALK_URGENCY, arriveFacing: 0, reason: 'debug' })
    const modes = new Set<string>()
    let skate = 0
    let error = 0
    for (let frame = 0; frame < 900; frame++) {
      pipeline.step(1 / 60)
      const locomotion = body.diagnostics.locomotion!
      if (locomotion.mode !== 'idle' && locomotion.weight >= 1) {
        modes.add(locomotion.mode)
        skate = Math.max(skate, locomotion.skateContactPeak)
        error = Math.max(error, body.diagnostics.feet.maxError)
      }
      body.resetSkateContactPeak()
      if (locomotion.goalX !== null && Math.abs(locomotion.position.x - 12) < 2)
        body.setLocomotionGoal(null)
    }
    expect(modes).toContain('walking')
    // The desktop gate's limits in model units. Before, a planted foot slid 0.32 in a frame and drifted 0.46.
    expect(skate).toBeLessThan(0.05)
    expect(error).toBeLessThan(0.05)
  })

  it('calibrates her legs from the bind pose when the library takes over while she stands posed', () => {
    // The desktop stage attaches library travel once it has measured the stage, when Natural already holds her in a
    // stance. Reading the rest joints from that pose gave the solver bent legs and lowered hips, so it stood each planted
    // foot off its anchor.
    const { pipeline, body, bones, setInput } = bodyFixture()
    setInput({ rootMotion: true })
    const index = (name: string) => bones.findIndex(bone => bone.name === name)
    const center = index('センター')
    const bent = ['左ひざ', '右ひざ'].map(index)
    pipeline.poseStages[0] = { id: 'natural', run: () => {
      bones[center]!.position.y -= 0.8
      for (const knee of bent)
        bones[knee]!.quaternion.setFromAxisAngle(new Vector3(1, 0, 0), 0.5)
    } }
    pipeline.step(1 / 60)
    expect(body.setLibraryTravel(library)).toBe(true)
    pipeline.poseStages[0] = { id: 'natural', run: () => {} }
    for (let frame = 0; frame < 30; frame++)
      pipeline.step(1 / 60)
    body.setLocomotionGoal({ goalX: 12, urgency: WALK_URGENCY, arriveFacing: 0, reason: 'debug' })
    const modes = new Set<string>()
    let error = 0
    for (let frame = 0; frame < 900; frame++) {
      pipeline.step(1 / 60)
      const locomotion = body.diagnostics.locomotion!
      if (locomotion.mode !== 'idle' && locomotion.weight >= 1) {
        modes.add(locomotion.mode)
        error = Math.max(error, body.diagnostics.feet.maxError)
      }
      if (locomotion.goalX !== null && Math.abs(locomotion.position.x - 12) < 2)
        body.setLocomotionGoal(null)
    }
    expect(modes).toContain('walking')
    // The desktop gate's limit in model units. Before, a planted foot stood 3.8 off its anchor.
    expect(error).toBeLessThan(0.05)
  })

  it('glances at what Natural fixates while she walks, eyes first, and keeps her feet where they land', () => {
    const { pipeline, body, mesh, mmd, setInput, input } = bodyFixture()
    const legLength = readMMDRigProfile(mmd.pmx).legLength!
    setInput({ rootMotion: true })
    body.setLibraryTravel(library)
    pipeline.step(1 / 60)
    body.setLocomotionGoal({ goalX: 80, urgency: WALK_URGENCY, arriveFacing: 0, reason: 'debug' })
    let drift = 0
    const attention = () => body.diagnostics.locomotion!.attention!
    for (let frame = 0; frame < 150; frame++) {
      pipeline.step(1 / 60)
      expect(attention().looking, `frame ${frame}`).toBe(false)
    }
    expect(body.directorWorld.locomotionMode).toBe('walking')
    // Natural fixates a cursor ahead of her on her right, as it does for a glance that outranks travel.
    setInput({ rootMotion: true, ...cursorAt(input.intent, new Vector3(mesh.position.x + 10, 16, 8)) })
    pipeline.step(1 / 60)
    expect(attention().looking).toBe(true)
    expect(Math.abs(attention().eyeYawDeg)).toBeGreaterThan(Math.abs(attention().headYawDeg))
    for (let frame = 0; frame < 30; frame++) {
      pipeline.step(1 / 60)
      drift = Math.max(drift, (body.diagnostics.feet?.maxError ?? Infinity) / legLength)
    }
    expect(attention().headYawDeg).toBeLessThan(-20)
    expect(body.directorWorld.locomotionMode).toBe('walking')
    expect(drift).toBeLessThan(0.035)
  })

  it('carries a glance Natural holds at a free fixation, and turns her eyes as the performer does through it and back', () => {
    const { pipeline, body, bone, setInput, input } = bodyFixture()
    setInput({ rootMotion: true })
    body.setLibraryTravel(library)
    pipeline.step(1 / 60)
    body.setLocomotionGoal({ goalX: 80, urgency: WALK_URGENCY, arriveFacing: 0, reason: 'debug' })
    for (let frame = 0; frame < 150; frame++)
      pipeline.step(1 / 60)
    expect(body.directorWorld.locomotionMode).toBe('walking')
    const eye = bone('左目')
    const attention = () => body.diagnostics.locomotion!.attention!
    // The fixture's eyes rest unturned, so the eye's local rotation is its turn in the head, yaw about Y then pitch about X.
    const eyeTurn = () => new Euler().setFromQuaternion(eye.quaternion, 'YXZ').y * 180 / Math.PI
    let mismatch = 0
    const step = () => {
      pipeline.step(1 / 60)
      // The rig holds its eyes within their yaw limit, which the performer's own aim may pass.
      mismatch = Math.max(mismatch, Math.abs(Math.abs(eyeTurn()) - Math.min(Math.abs(attention().eyeYawDeg), EYE_YAW_LIMIT * 180 / Math.PI)))
    }
    // A poke's glance holds as a free fixation off to her side, with no cursor or chat point.
    const points = { cursor: null, chat: null, camera: new Vector3(0, 21, 40) }
    setInput({ points, intent: { ...input.intent, gaze: { ...input.intent.gaze, on: 'free', held: true, claim: 'poke' } }, frame: { ...input.frame, fixation: { x: 1, y: 0 } } })
    for (let frame = 0; frame < 20; frame++)
      step()
    expect(attention().looking).toBe(true)
    expect(attention().headYawDeg).toBeLessThan(-20)
    // The glance ends while her head is still turned: the eyes follow the performer's back, never resting at once.
    setInput({ intent: { ...input.intent, gaze: { ...input.intent.gaze, on: 'free', held: false, claim: null } }, frame: { ...input.frame, fixation: { x: 0, y: 0 } } })
    for (let frame = 0; frame < 20; frame++)
      step()
    expect(attention().looking).toBe(false)
    expect(Math.abs(attention().eyeYawDeg)).toBeGreaterThan(5)
    expect(mismatch).toBeLessThan(1)
  })

  it('turns her eyes toward a new goal on the first update, from rest and when the goal reverses mid-walk', () => {
    const { pipeline, body, bone, setInput } = bodyFixture()
    setInput({ rootMotion: true })
    body.setLibraryTravel(library)
    for (let frame = 0; frame < 30; frame++)
      pipeline.step(1 / 60)
    const eyeTurn = () => new Euler().setFromQuaternion(bone('左目').quaternion, 'YXZ').y * 180 / Math.PI
    const attention = () => body.diagnostics.locomotion!.attention!
    // From rest, facing the viewer: the goal lies off to her side, before the walk engages her body.
    body.setLocomotionGoal({ goalX: 80, urgency: WALK_URGENCY, arriveFacing: 0, reason: 'tool' })
    pipeline.step(1 / 60)
    expect(attention().leading).toBe(true)
    expect(Math.abs(eyeTurn())).toBeGreaterThan(3)
    for (let frame = 0; frame < 150; frame++)
      pipeline.step(1 / 60)
    expect(body.directorWorld.locomotionMode).toBe('walking')
    expect(attention().leading).toBe(false)
    const ahead = eyeTurn()
    // Go home behind her: the eyes answer on the update the goal changes, while she still walks the old way.
    body.setLocomotionGoal({ goalX: -80, urgency: WALK_URGENCY, arriveFacing: 0, reason: 'tool' })
    pipeline.step(1 / 60)
    expect(attention().leading).toBe(true)
    expect(Math.abs(eyeTurn() - ahead)).toBeGreaterThan(3)
    expect(body.directorWorld.locomotionMode).toBe('walking')
  })

  it('turns her eyes toward a new goal on the first update from rest while a held glance looks elsewhere', () => {
    const { pipeline, body, bone, setInput, input } = bodyFixture()
    setInput({ rootMotion: true })
    body.setLibraryTravel(library)
    const eyeTurn = () => new Euler().setFromQuaternion(bone('左目').quaternion, 'YXZ').y * 180 / Math.PI
    const attention = () => body.diagnostics.locomotion!.attention!
    // A poke's glance holds as a free fixation off to her left, the side away from the goal.
    const points = { cursor: null, chat: null, camera: new Vector3(0, 21, 40) }
    setInput({ points, intent: { ...input.intent, gaze: { ...input.intent.gaze, on: 'free', held: true, claim: 'poke' } }, frame: { ...input.frame, fixation: { x: -1, y: 0 } } })
    for (let frame = 0; frame < 30; frame++)
      pipeline.step(1 / 60)
    const before = eyeTurn()
    body.setLocomotionGoal({ goalX: 80, urgency: WALK_URGENCY, arriveFacing: 0, reason: 'tool' })
    pipeline.step(1 / 60)
    expect(attention().leading).toBe(true)
    expect(Math.sign(eyeTurn() - before)).toBe(Math.sign(attention().eyeYawDeg))
    expect(Math.abs(eyeTurn() - before)).toBeGreaterThan(3)
  })

  it('keeps the look-at switch through travel: no lead or glance turns her eyes or head, and her walk is the same', () => {
    const run = (disableLookAt: (frame: number) => boolean) => {
      const { pipeline, body, bone, setInput, input } = bodyFixture()
      setInput({ rootMotion: true })
      body.setLibraryTravel(library)
      const points = { cursor: null, chat: null, camera: new Vector3(0, 21, 40) }
      const frames: { root: number, eye: number, head: number, leading: boolean, eyeYawDeg: number, headYawDeg: number }[] = []
      for (let frame = 0; frame < 330; frame++) {
        // From rest the goal lies off to her side; once she walks, Go home reverses it behind her, under a held glance.
        if (frame === 30)
          body.setLocomotionGoal({ goalX: 80, urgency: WALK_URGENCY, arriveFacing: 0, reason: 'tool' })
        if (frame === 180) {
          setInput({ points, intent: { ...input.intent, gaze: { ...input.intent.gaze, on: 'free', held: true, claim: 'poke' } }, frame: { ...input.frame, fixation: { x: 1, y: 0 } } })
          body.setLocomotionGoal({ goalX: -80, urgency: WALK_URGENCY, arriveFacing: 0, reason: 'tool' })
        }
        setInput({ disableLookAt: disableLookAt(frame) })
        pipeline.step(1 / 60)
        const attention = body.diagnostics.locomotion?.attention
        frames.push({
          root: body.directorWorld.restX ?? Number.NaN,
          eye: new Euler().setFromQuaternion(bone('左目').quaternion, 'YXZ').y * 180 / Math.PI,
          head: new Euler().setFromQuaternion(bone('頭').quaternion, 'YXZ').y * 180 / Math.PI,
          leading: attention?.leading ?? false,
          eyeYawDeg: attention?.eyeYawDeg ?? 0,
          headYawDeg: attention?.headYawDeg ?? 0,
        })
      }
      return frames
    }
    const on = run(() => false)
    const off = run(() => true)
    const back = run(frame => frame < 200)

    expect(on[30]!.leading && on[180]!.leading).toBe(true)
    for (let frame = 0; frame < on.length; frame++) {
      expect(off[frame]!.root).toBeCloseTo(on[frame]!.root, 9)
      expect(off[frame]).toMatchObject({ eye: 0, leading: false, eyeYawDeg: 0, headYawDeg: 0 })
    }
    // Her head keeps the walk's own motion, without the turn the lead and the glance add to it.
    expect(Math.max(...off.slice(180, 200).map(frame => Math.abs(frame.head)))).toBeLessThan(Math.max(...on.slice(180, 200).map(frame => Math.abs(frame.head))) - 5)
    // Switched back on mid-reversal, the lead the turn still owes shows from that update.
    expect(back[200]!.leading).toBe(on[200]!.leading)
    expect(back[200]!.leading).toBe(true)
    expect(Math.abs(back[200]!.eye)).toBeGreaterThan(1)
  })

  it('walks with the generated gait when no library is given', () => {
    const { pipeline, body, mesh, setInput } = bodyFixture()
    setInput({ rootMotion: true })
    expect(body.setLibraryTravel(null)).toBe(false)
    body.setLocomotionGoal({ goalX: 10, urgency: WALK_URGENCY, arriveFacing: 0, reason: 'debug' })
    for (let frame = 0; frame < 120; frame++)
      pipeline.step(1 / 60)
    expect(body.locomotionFrame?.mode).not.toBe('idle')
    expect(mesh.position.x).toBeGreaterThan(0.5)
  })
})
