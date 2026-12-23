import type { ClipMaskGroup } from '@proj-airi/motion-driver-humanoid/clip-mask'

import type { LayerEvent } from '../animation-manager'
import type { MMDBodyEvent, MMDBodyInput } from './index'

import { NO_BODY_REFRACTORY, NO_WORLD_BODY_INPUT } from '@proj-airi/motion-driver-humanoid/director'
import { STROLL_URGENCY, WALK_URGENCY } from '@proj-airi/motion-driver-humanoid/types'
import { loadMotionLibrary } from '@proj-airi/motion-library'
import { AnimationClip, Euler, Quaternion, QuaternionKeyframeTrack, Vector3, VectorKeyframeTrack } from 'three'
import { describe, expect, it } from 'vitest'

import { createMMDAnimationManager } from '../animation-manager'
import { mmdClipMaskBones } from '../rig/clip-mask'
import { MMDStanceDirector } from '../stance'
import { bodyFixture, cursorAt } from './fixture'
import { idleKindsOutOfReach, MMDBody } from './index'

const FULL_BODY: readonly ClipMaskGroup[] = ['root', 'leftLegIk', 'rightLegIk']

/** A clip that holds one bone at a fixed rotation for `duration` seconds. */
function holdClip(name: string, bone: string, rotation: Euler, duration = 2) {
  const pose = new Quaternion().setFromEuler(rotation).toArray()
  return new AnimationClip(name, duration, [new QuaternionKeyframeTrack(`.bones[${bone}].quaternion`, [0, duration], [...pose, ...pose])])
}

/**
 * She stands turned to a cursor at `aside`, having walked off the ground line first with `depth`; then a drag of 20
 * frames and its release. `placed` also moves her root each frame, as the host does. Legs are read in the model's space.
 */
async function standingPickup(aside: number, depth: boolean, placed: boolean) {
  const { pipeline, body, mesh, bone, input, setInput, setRootX } = bodyFixture(0, Math.PI, { toes: true, toeIk: true })
  const step = () => {
    setInput(cursorAt(input.intent, mesh.localToWorld(new Vector3(aside, 18, 2))))
    pipeline.step(1 / 60)
  }
  if (depth) {
    setInput({ rootMotion: true })
    body.setLibraryTravel(await loadMotionLibrary())
    body.setLocomotionGoal({ goalX: 10, urgency: WALK_URGENCY, arriveFacing: 0, reason: 'debug' })
    for (let frame = 0; frame < 1200 && Math.abs(mesh.position.x - 10) > 1.5; frame++)
      step()
    body.setLocomotionGoal(null)
  }
  for (let frame = 0; frame < 480; frame++)
    step()
  expect(body.diagnostics.locomotion?.mode ?? 'idle').toBe('idle')
  const depthAt = mesh.position.z
  const frames: Array<Array<{ ankle: Vector3, turn: Quaternion, knee: Quaternion }>> = []
  for (let frame = 0; frame < 40; frame++) {
    setInput({ dragging: frame < 20 })
    if (placed && frame <= 20)
      setRootX(mesh.position.x + (frame < 20 ? 0.3 : 0), { teleport: frame === 20 })
    step()
    const upright = mesh.getWorldQuaternion(new Quaternion()).invert()
    frames.push(['左', '右'].map((prefix) => {
      const ankle = bone(`${prefix}足首`)
      return {
        ankle: mesh.worldToLocal(ankle.getWorldPosition(new Vector3())),
        turn: upright.clone().multiply(ankle.getWorldQuaternion(new Quaternion())),
        knee: bone(`${prefix}ひざ`).quaternion.clone(),
      }
    }))
  }
  return { depth: depthAt, turned: Math.min(...frames[0].map(leg => leg.turn.angleTo(new Quaternion()))), frames }
}

describe('mmd full-body stages', () => {
  it('keeps solved ankles planted through the first weighted sit frame', () => {
    const { pipeline, body, mixer, bone, setInput } = bodyFixture()
    const duration = 2
    const clip = new AnimationClip('sit', duration, [
      new VectorKeyframeTrack('.bones[センター].position', [0, duration], [0, 3.5, 0, 0, 3.5, 0]),
      ...['左', '右'].flatMap((side) => {
        const hip = new Quaternion().setFromEuler(new Euler(-80 * Math.PI / 180, 0, 0)).toArray()
        const knee = new Quaternion().setFromEuler(new Euler(80 * Math.PI / 180, 0, 0)).toArray()
        return [
          new QuaternionKeyframeTrack(`.bones[${side}足].quaternion`, [0, duration], [...hip, ...hip]),
          new QuaternionKeyframeTrack(`.bones[${side}ひざ].quaternion`, [0, duration], [...knee, ...knee]),
        ]
      }),
    ])
    pipeline.registerClip(clip.name, clip)
    body.registerClip(clip.name, clip)
    setInput({ stanceClips: new Set([clip.name]) })
    for (let frame = 0; frame < 120; frame++)
      pipeline.step(1 / 60)
    const ankles = ['左足首', '右足首'].map(name => bone(name).getWorldPosition(new Vector3()))
    pipeline.enqueue(() => mixer.clipAction(clip).reset().fadeIn(0.6).play())
    for (let frame = 0; frame < 90; frame++) {
      pipeline.step(1 / 60)
      expect(body.diagnostics.feet.maxError, `sit frame ${frame}`).toBeLessThan(0.05)
      for (const [index, name] of ['左足首', '右足首'].entries())
        expect(bone(name).getWorldPosition(new Vector3()).distanceTo(ankles[index]), `ankle ${name} frame ${frame}`).toBeLessThan(0.05)
    }
    const steady = ['左足', '右足', '左ひざ', '右ひざ'].map(name => bone(name).getWorldQuaternion(new Quaternion()))
    // At full clip weight the ordinary clip + real IK solve is the reference.
    // Removing the procedural contact stage must not change its bend plane.
    const contactStage = pipeline.poseStages.findIndex(stage => stage.id === 'foot-contact')
    pipeline.poseStages.splice(contactStage, 1)
    pipeline.step(1 / 60)
    for (const [index, name] of ['左足', '右足', '左ひざ', '右ひざ'].entries())
      expect(bone(name).getWorldQuaternion(new Quaternion()).angleTo(steady[index])).toBeLessThan(1e-5)
  })

  it('plants actual ankles through 600 frames of weight shift in a transformed IK parent', () => {
    const { pipeline, body, bone } = bodyFixture()
    const anchors = [new Vector3(1, 1, 0), new Vector3(-1, 1, 0)]
    let sway = 0
    for (let frame = 0; frame < 600; frame++) {
      pipeline.step(1 / 30)
      sway = Math.max(sway, Math.abs(bone('グルーブ').position.x))
      for (const [index, name] of ['左足首', '右足首'].entries())
        expect(bone(name).getWorldPosition(new Vector3()).distanceTo(anchors[index])).toBeLessThan(0.01)
      expect(body.diagnostics.feet.maxError).toBeLessThan(0.01)
    }
    expect(sway).toBeGreaterThan(0.3)
  })

  it('seats the legs from the hips the standing library leaves, not the hips the feet were planned from', () => {
    const { pipeline, body, bone } = bodyFixture()
    let frame = 0
    // Where the standing library runs, after the feet are planned: it shifts her weight sideways and down and tilts her pelvis.
    pipeline.poseStages.splice(pipeline.poseStages.findIndex(stage => stage.id === 'library') + 1, 0, { id: 'standing-hips', run: () => {
      const shift = Math.sin(frame / 20)
      const center = bone('センター')
      center.position.x += 0.6 * shift
      center.position.y -= 0.4 * Math.abs(shift)
      center.updateWorldMatrix(false, true)
      bone('下半身').quaternion.multiply(new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), 0.15 * shift))
      bone('下半身').updateWorldMatrix(false, true)
    } })
    for (; frame < 600; frame++) {
      pipeline.step(1 / 30)
      expect(body.diagnostics.feet.maxError, `frame ${frame}`).toBeLessThan(0.01)
    }
  })

  it('honors positive post-parse knee limits while lateral sway changes each frame', () => {
    const { pipeline, bone, setInput, input } = bodyFixture()
    for (let frame = 0; frame < 600; frame++) {
      setInput({ frame: { ...input.frame, pose: { ...input.frame.pose, bodyZ: Math.sin(frame / 12) } } })
      pipeline.step(1 / 30)
      for (const name of ['左ひざ', '右ひざ']) {
        const rotation = new Euler().setFromQuaternion(bone(name).quaternion, 'ZYX')
        expect(rotation.x).toBeGreaterThanOrEqual(0.0087 - 1e-6)
        expect(rotation.x).toBeLessThanOrEqual(Math.PI)
        expect(Math.abs(rotation.y)).toBeLessThan(1e-6)
        expect(Math.abs(rotation.z)).toBeLessThan(1e-6)
      }
    }
  })

  it('honors a saturated knee clip limit through real IK after updateAnimation', () => {
    const { pipeline, body, mixer, bone } = bodyFixture(0, 0.4)
    const bend = new Quaternion().setFromEuler(new Euler(1.8, 0, 0))
    const clip = new AnimationClip('knee', 10, [
      new QuaternionKeyframeTrack('.bones[左ひざ].quaternion', [0, 10], [...bend.toArray(), ...bend.toArray()]),
    ])
    pipeline.registerClip(clip.name, clip)
    body.registerClip(clip.name, clip)
    pipeline.enqueue(() => mixer.clipAction(clip).setEffectiveWeight(0.5).play())
    for (let frame = 0; frame < 120; frame++) {
      pipeline.step(1 / 30)
      expect(new Euler().setFromQuaternion(bone('左ひざ').quaternion, 'ZYX').x).toBeLessThanOrEqual(0.4 + 1e-6)
    }
  })

  it('aims both eye rays within half a degree after the whole look-at chain', () => {
    const { pipeline, bone, setInput, input } = bodyFixture()
    const target = new Vector3(4, 21, 30)
    setInput(cursorAt(input.intent, target))
    for (let frame = 0; frame < 180; frame++)
      pipeline.step(1 / 60)
    for (const name of ['左目', '右目']) {
      const eye = bone(name)
      const ray = new Vector3(0, 0, 1).applyQuaternion(eye.getWorldQuaternion(new Quaternion()))
      const direction = target.clone().sub(eye.getWorldPosition(new Vector3()))
      expect(ray.angleTo(direction)).toBeLessThan(Math.PI / 360)
      expect(ray.x).toBeGreaterThan(0)
      expect(ray.y).toBeGreaterThan(0)
    }
  })

  it('aims at the cursor or the chat point only while Natural looks at it', () => {
    const look = (on: MMDBodyInput['intent']['gaze']['on']) => {
      const { pipeline, body, bone, input, setInput } = bodyFixture()
      setInput({
        intent: { ...input.intent, gaze: { ...input.intent.gaze, on } },
        points: { cursor: new Vector3(20, 21, 30), chat: new Vector3(-20, 21, 30), camera: new Vector3(0, 21, 40) },
      })
      for (let frame = 0; frame < 180; frame++)
        pipeline.step(1 / 60)
      const facing = new Vector3(0, 0, 1).applyQuaternion(bone('頭').getWorldQuaternion(new Quaternion()))
      return { yaw: Math.atan2(facing.x, facing.z) * 180 / Math.PI, kind: body.diagnostics.performance?.gaze.kind }
    }
    const cursor = look('cursor')
    const chat = look('chat')
    const away = look('free')
    expect(cursor.kind).toBe('sustained')
    expect(cursor.yaw).toBeGreaterThan(10)
    expect(chat.kind).toBe('sustained')
    expect(chat.yaw).toBeLessThan(-10)
    expect(away.kind).toBe('free')
    expect(Math.abs(away.yaw)).toBeLessThan(3)
  })

  it('looks along the walk and leads the arrival turn unless a glance outranks travel', () => {
    const walk = (held: boolean) => {
      const { pipeline, body, input, setInput } = bodyFixture()
      setInput({
        rootMotion: true,
        intent: { ...input.intent, gaze: { ...input.intent.gaze, held } },
        frame: { ...input.frame, fixation: { x: 0.5, y: 0 } },
      })
      for (let frame = 0; frame < 30; frame++)
        pipeline.step(1 / 60)
      body.setLocomotionGoal({ goalX: 10, urgency: WALK_URGENCY, arriveFacing: 0, reason: 'debug' })
      // The gaze goal of a frame reads the gait the previous frame left, so key each frame's kind by that gait.
      const kinds = { traveling: new Set<string>(), stopping: new Set<string>() }
      let walked = false
      for (let frame = 0; frame < 1200 && (!walked || body.locomotionFrame?.mode !== 'idle'); frame++) {
        const traveling = body.traveling
        const stopping = body.locomotionFrame?.mode === 'stopping'
        pipeline.step(1 / 60)
        const kind = body.diagnostics.performance?.gaze.kind ?? 'none'
        if (traveling)
          kinds.traveling.add(kind)
        if (stopping)
          kinds.stopping.add(kind)
        walked ||= body.locomotionFrame?.mode === 'walking'
      }
      expect(walked).toBe(true)
      pipeline.step(1 / 60)
      return { ...kinds, after: body.diagnostics.performance?.gaze.kind }
    }
    const free = walk(false)
    const held = walk(true)

    expect([...free.traveling]).toEqual(['travel'])
    expect([...free.stopping]).toEqual(['travel', 'free'])
    expect(free.after).toBe('free')
    expect([...held.traveling]).toEqual(['free'])
    expect([...held.stopping]).toEqual(['free'])
    expect(held.after).toBe('free')
  })

  it('raises one blink event per lid closure the face shows, naming Natural as its source', () => {
    const { pipeline, body, input, setInput } = bodyFixture()
    const events: MMDBodyEvent[] = []
    body.onEvent(event => events.push(event))
    const open = (blinkFactor: number, frames: number) => {
      setInput({ frame: { ...input.frame, blink: { blinkFactor } } })
      for (let frame = 0; frame < frames; frame++)
        pipeline.step(1 / 60)
    }
    open(1, 30)
    open(0.2, 6)
    open(1, 30)
    expect(events.filter(event => event.kind === 'blink')).toEqual([{ kind: 'blink', source: 'natural' }])
  })

  it('keeps solved feet on the stepping arcs during alternating body turns', () => {
    const { pipeline, body, setInput, input } = bodyFixture()
    let lift = 0
    for (let frame = 0; frame < 600; frame++) {
      setInput(cursorAt(input.intent, new Vector3(frame < 300 ? -30 : 30, 18, 2)))
      pipeline.step(1 / 30)
      if (frame >= 10)
        expect(body.diagnostics.feet.maxError).toBeLessThan(0.01)
      lift = Math.max(lift, body.diagnostics.lookAt.turns)
    }
    expect(lift).toBeGreaterThanOrEqual(2)
  })

  it('resolves eye signs from rotated bind axes instead of flipping parsed Z again', () => {
    const { pipeline, bone, setInput, input } = bodyFixture(Math.PI)
    const target = new Vector3(-3, 20, 30)
    setInput(cursorAt(input.intent, target))
    for (let frame = 0; frame < 180; frame++)
      pipeline.step(1 / 60)
    for (const name of ['左目', '右目']) {
      const eye = bone(name)
      const ray = new Vector3(0, 0, -1).applyQuaternion(eye.getWorldQuaternion(new Quaternion()))
      expect(ray.angleTo(target.clone().sub(eye.getWorldPosition(new Vector3())))).toBeLessThan(Math.PI / 360)
      expect(ray.x).toBeLessThan(0)
    }
  })

  it('clamps both eye axes under saturated, alternating unreachable targets', () => {
    const { pipeline, bone, setInput, input } = bodyFixture()
    for (let frame = 0; frame < 120; frame++) {
      const sign = frame < 60 || frame % 2 === 0 ? 1 : -1
      setInput(cursorAt(input.intent, new Vector3(sign * (100 + frame), sign * 150, 0)))
      pipeline.step(1 / 60)
      for (const name of ['左目', '右目']) {
        const rotation = new Euler().setFromQuaternion(bone(name).quaternion, 'YXZ')
        expect(Math.abs(rotation.y)).toBeLessThanOrEqual(0.35 + 1e-6)
        expect(Math.abs(rotation.x)).toBeLessThanOrEqual(0.25 + 1e-6)
      }
    }
  })

  it('does not compound body overlays when the same clean pose is reapplied', () => {
    const { pipeline, body, bones, mmd, mixer } = bodyFixture()
    for (let frame = 0; frame < 400; frame++)
      pipeline.step(1 / 30)
    const context = { clean: pipeline.clean, dt: 0, mmd, mixer }
    for (const stage of body.poseStages)
      stage.run(context)
    const first = bones.map(bone => ({ position: bone.position.clone(), quaternion: bone.quaternion.clone() }))
    for (let frame = 0; frame < 1000; frame++) {
      for (const stage of body.poseStages)
        stage.run(context)
      bones.forEach((bone, index) => {
        expect(bone.position.distanceTo(first[index].position)).toBeLessThan(1e-8)
        expect(1 - Math.abs(bone.quaternion.dot(first[index].quaternion))).toBeLessThan(1e-10)
      })
    }
  })

  it('reports skating when contact is disabled and resumes contact when reenabled', () => {
    const { pipeline, body, setInput } = bodyFixture()
    for (let frame = 0; frame < 30; frame++)
      pipeline.step(1 / 30)
    setInput({ disableFootContact: true })
    let error = 0
    for (let frame = 0; frame < 600; frame++) {
      pipeline.step(1 / 30)
      error = Math.max(error, body.diagnostics.feet.maxError)
    }
    expect(error).toBeGreaterThan(0.2)
    setInput({ disableFootContact: false })
    for (let frame = 0; frame < 60; frame++)
      pipeline.step(1 / 30)
    expect(body.diagnostics.feet.maxError).toBeLessThan(0.01)
  })

  it('disables the look-at chain and restores it on the next enabled frames', () => {
    const { pipeline, body, bone, setInput, input } = bodyFixture()
    setInput(cursorAt(input.intent, new Vector3(10, 20, 30)))
    for (let frame = 0; frame < 120; frame++)
      pipeline.step(1 / 60)
    expect(bone('頭').quaternion.y).toBeGreaterThan(0.04)
    setInput({ disableLookAt: true })
    pipeline.step(1 / 60)
    expect(body.diagnostics.lookAt.target).toBeNull()
    expect(bone('頭').quaternion.angleTo(new Quaternion())).toBeLessThan(1e-7)
    setInput({ disableLookAt: false })
    for (let frame = 0; frame < 120; frame++)
      pipeline.step(1 / 60)
    expect(bone('頭').quaternion.y).toBeGreaterThan(0.04)
  })

  it('retains stepped anchors when contact is briefly interrupted during a turn', () => {
    const { pipeline, body, setInput, bone, input } = bodyFixture()
    setInput(cursorAt(input.intent, new Vector3(-30, 18, 2)))
    for (let frame = 0; frame < 180; frame++)
      pipeline.step(1 / 60)
    const before = bone('左足首').getWorldPosition(new Vector3())
    setInput({ disableFootContact: true })
    pipeline.step(1 / 60)
    setInput({ disableFootContact: false })
    for (let frame = 0; frame < 60; frame++)
      pipeline.step(1 / 60)
    expect(bone('左足首').getWorldPosition(new Vector3()).distanceTo(before)).toBeLessThan(0.01)
    expect(body.diagnostics.feet.maxError).toBeLessThan(0.01)
  })

  it('ducks all procedural writes under a fully weighted clip', () => {
    const { pipeline, mixer, bone, setInput, input } = bodyFixture()
    const rotation = new Quaternion().setFromEuler(new Euler(0.1, 0.2, 0))
    const clip = new AnimationClip('one-shot', 1, [
      new QuaternionKeyframeTrack('.bones[頭].quaternion', [0, 1], [...rotation.toArray(), ...rotation.toArray()]),
    ])
    pipeline.registerClip(clip.name, clip)
    pipeline.enqueue(() => mixer.clipAction(clip).play())
    setInput(cursorAt(input.intent, new Vector3(10, 22, 20)))
    for (let frame = 0; frame < 60; frame++)
      pipeline.step(1 / 30)
    expect(bone('頭').quaternion.clone().normalize().angleTo(rotation)).toBeLessThan(1e-6)
    expect(bone('グルーブ').position.length()).toBeLessThan(1e-6)
    expect(bone('左目').quaternion.angleTo(new Quaternion())).toBeLessThan(1e-6)
  })

  it('writes every owned group exactly as the clean pose while the performance layers receive speech, emotion, cue and touch', () => {
    const { pipeline, mixer, body, setInput, input } = bodyFixture()
    const events: MMDBodyEvent[] = []
    body.onEvent(event => events.push(event))
    // A clip the body never registered owns every group.
    const clip = new AnimationClip('one-shot', 2, [new QuaternionKeyframeTrack('.bones[頭].quaternion', [0, 2], [0, 0, 0, 1, 0, 0, 0, 1])])
    pipeline.registerClip(clip.name, clip)
    pipeline.enqueue(() => mixer.clipAction(clip).play())
    const base = input.intent
    setInput({
      intent: {
        ...base,
        voice: { ...base.voice, speaking: true, level: 0.45, slow: 0.2, onsetSeq: 1 },
        cue: { seq: 1, start: 0, end: 1.1, kind: 'shrug', count: 1, side: 1 },
        held: { emotion: 'sad', strength: 1, level: 1, side: 1 },
        touch: { ...base.touch, poke: { seq: 1, at: 0, region: 'body', x: 0.3, y: 0 } },
      },
    })
    let deviation = 0
    for (let frame = 0; frame < 90; frame++) {
      pipeline.step(1 / 30)
      deviation = Math.max(deviation, ...Object.values(body.diagnostics.performance?.writeDeviationRad ?? {}))
    }
    // The emotion layer reports its onset under ownership; the cue and reaction layers refuse owned groups outright.
    expect(events.map(event => event.kind)).toContain('emotion-posture')
    expect(deviation).toBe(0)
  })

  it('keeps half of the head look-at under a fully weighted stance clip while ducking the body', () => {
    const headAngle = (clipped: boolean, stanceClips: ReadonlySet<string>) => {
      const { pipeline, mixer, bone, setInput, input } = bodyFixture()
      if (clipped) {
        const clip = new AnimationClip('sit', 1, [new VectorKeyframeTrack('.bones[センター].position', [0, 1], [0, 10, 0, 0, 10, 0])])
        pipeline.registerClip(clip.name, clip)
        pipeline.enqueue(() => mixer.clipAction(clip).play())
      }
      let groove = 0
      for (let frame = 0; frame < 240; frame++) {
        setInput({ ...cursorAt(input.intent, new Vector3(Math.sin(frame / 20) * 12 + 14, 22, 20)), stanceClips })
        pipeline.step(1 / 30)
        groove = Math.max(groove, bone('グルーブ').position.length())
      }
      return { head: bone('頭').quaternion.angleTo(new Quaternion()), groove }
    }
    const free = headAngle(false, new Set())
    const stance = headAngle(true, new Set(['sit']))
    const oneShot = headAngle(true, new Set())
    expect(free.head).toBeGreaterThan(0.05)
    expect(stance.head / free.head).toBeGreaterThan(0.4)
    expect(stance.head / free.head).toBeLessThan(0.6)
    expect(stance.groove).toBeLessThan(1e-6)
    expect(oneShot.head).toBeLessThan(1e-6)
  })

  it('tolerates missing leg IK and one missing eye without touching physics bones', () => {
    const { mmd, pipeline, rig, input, bones } = bodyFixture()
    rig.legIk.left = null
    rig.legIk.right = null
    delete rig.bones.leftEye
    rig.physicsOwned.push('頭')
    const body = new MMDBody(mmd, rig, { modelKey: 'partial', input: () => ({ ...input, ...cursorAt(input.intent, new Vector3(3, 20, 30)) }) })
    pipeline.poseStages.splice(0, pipeline.poseStages.length, ...body.poseStages)
    pipeline.surfaceStages.splice(0, pipeline.surfaceStages.length, body.surfaceStage)
    pipeline.step(1 / 30)
    expect(body.diagnostics.feet.contact).toBe(0)
    expect(body.travel).toEqual({ available: false, reason: 'leg-ik-missing' })
    expect(bones.find(bone => bone.name === '頭')?.quaternion.toArray()).toEqual([0, 0, 0, 1])
    expect(bones.find(bone => bone.name === '左目')?.quaternion.toArray()).toEqual([0, 0, 0, 1])
    expect(bones.find(bone => bone.name === '右目')?.quaternion.y).toBeGreaterThan(0)
  })

  it('withholds walking from a rig whose shin the calibration cannot find', () => {
    const { mmd, rig, input } = bodyFixture()
    expect(new MMDBody(mmd, rig, { modelKey: 'whole', input: () => input }).travel).toEqual({ available: true })
    delete rig.bones.leftLowerLeg
    const body = new MMDBody(mmd, rig, { modelKey: 'no-shin', input: () => input })
    expect(body.travel).toEqual({ available: false, reason: 'missing-leg-bones', bones: ['leftLowerLeg'] })
    expect(body.locomotionFrame).toBeNull()
  })

  it('walks the root to the goal with world-planted feet and resets physics only on a teleport', () => {
    const { pipeline, body, mmd, mesh, setInput, setRootX } = bodyFixture()
    let resets = 0
    mmd.physics = {
      createHelper: () => { throw new Error('Unused helper') },
      reset: () => {
        resets++
      },
      update: () => {},
    }
    pipeline.options.physics = true
    setInput({ rootMotion: true })
    for (let frame = 0; frame < 30; frame++)
      pipeline.step(1 / 60)
    resets = 0
    body.setLocomotionGoal({ goalX: 10, urgency: WALK_URGENCY, arriveFacing: 0, reason: 'debug' })
    let skate = 0
    let walked = false
    let maxError = 0
    let windowMax = 0
    for (let frame = 0; frame < 1200 && (!walked || body.diagnostics.locomotion?.mode !== 'idle'); frame++) {
      pipeline.step(1 / 60)
      const locomotion = body.diagnostics.locomotion
      skate = Math.max(skate, locomotion?.skate ?? Infinity)
      // Without a pivot input every carried foot is flat, so the contact-point skate is the ankle skate bit for bit.
      expect(locomotion?.skateContact).toBe(locomotion?.skate)
      // A snapshot every six frames carries at least the largest contact skate read in its window (the body ticks at 120 Hz, so it
      // also sees ticks this loop never reads): no frame between snapshots is lost.
      windowMax = Math.max(windowMax, locomotion?.skateContact ?? Infinity)
      if (frame % 6 === 5) {
        expect(locomotion?.skateContactPeak).toBeGreaterThanOrEqual(windowMax)
        body.resetSkateContactPeak()
        expect(body.diagnostics.locomotion?.skateContactPeak).toBe(0)
        windowMax = 0
      }
      maxError = Math.max(maxError, body.diagnostics.feet.maxError)
      walked ||= locomotion?.mode === 'walking'
      expect(mesh.position.x).toBe(locomotion?.position.x)
    }
    const locomotion = body.diagnostics.locomotion
    expect(walked).toBe(true)
    expect(locomotion?.mode).toBe('idle')
    expect(Math.abs((locomotion?.position.x ?? 0) - 10)).toBeLessThan(1e-2)
    expect(locomotion?.leashClamps).toBe(0)
    expect(skate).toBeLessThan(0.01)
    expect(maxError).toBeLessThan(0.05)
    expect(body.locomotionFrame?.feet.left.planted).toBe(true)
    expect(body.locomotionFrame?.feet.right.planted).toBe(true)
    expect(body.diagnostics.feet.contact).toBe(1)
    expect(body.diagnostics.feet.maxError).toBeLessThan(0.01)
    expect(resets).toBe(0)

    setRootX(3, { teleport: true })
    pipeline.step(1 / 60)
    expect(resets).toBe(1)
    expect(body.diagnostics.locomotion?.position.x).toBe(3)
  })

  it.each([-1, 1])('forwards a corrective sidestep to the gait on side %i', (direction) => {
    const { pipeline, body, mesh, rig, setInput } = bodyFixture(0, Math.PI, { toes: true })
    setInput({ rootMotion: true })
    for (let frame = 0; frame < 30; frame++)
      pipeline.step(1 / 60)
    const goalX = direction * 0.3 * rig.legLength!
    body.setLocomotionGoal({ goalX, urgency: STROLL_URGENCY, arriveFacing: 0, reason: 'approach-cursor', step: 'sidestep' })
    let stepped = false
    let skate = 0
    let maxError = 0
    for (let frame = 0; frame < 360; frame++) {
      pipeline.step(1 / 60)
      const gait = body.locomotionFrame!
      stepped ||= gait.mode === 'sidestepping'
      expect(gait.mode).not.toBe('turning')
      expect(Math.abs(gait.root.yaw)).toBeLessThan(Math.PI / 180)
      skate = Math.max(skate, body.diagnostics.locomotion!.skateContact)
      maxError = Math.max(maxError, body.diagnostics.feet.maxError)
    }
    expect(stepped).toBe(true)
    expect(body.locomotionFrame?.mode).toBe('idle')
    expect(mesh.position.x).toBeCloseTo(goalX)
    expect(body.locomotionFrame?.feet.left.planted).toBe(true)
    expect(body.locomotionFrame?.feet.right.planted).toBe(true)
    expect(skate).toBeLessThan(0.01)
    expect(maxError).toBeLessThan(0.05)
  })

  it('leads a walking turn with the head: it reaches half its turn at least 33 ms before the root does', () => {
    const { pipeline, body, mesh, bone, setInput } = bodyFixture()
    setInput({ rootMotion: true })
    for (let frame = 0; frame < 30; frame++)
      pipeline.step(1 / 60)
    body.setLocomotionGoal({ goalX: 10, urgency: WALK_URGENCY, arriveFacing: 0, reason: 'debug' })
    const head = () => {
      const forward = new Vector3(0, 0, 1).applyQuaternion(bone('頭').getWorldQuaternion(new Quaternion()))
      return Math.atan2(forward.x, forward.z)
    }
    const samples: Array<{ root: number, head: number }> = []
    for (let frame = 0; frame < 90; frame++) {
      pipeline.step(1 / 60)
      samples.push({ root: mesh.rotation.y, head: head() })
    }
    const half = (read: (sample: { root: number, head: number }) => number) => {
      const from = read(samples[0] ?? { root: 0, head: 0 })
      const to = Math.PI / 2
      return samples.findIndex(sample => Math.abs(read(sample) - from) >= Math.abs(to - from) / 2)
    }
    const rootHalf = half(sample => sample.root)
    const headHalf = half(sample => sample.head)
    expect(rootHalf).toBeGreaterThan(0)
    expect(headHalf).toBeGreaterThanOrEqual(0)
    expect(rootHalf - headHalf).toBeGreaterThanOrEqual(2)
  })

  it('keeps a drag: a pending goal never pulls the root back and both feet re-plant beside it', () => {
    const { pipeline, body, mesh, bone, setInput, setRootX } = bodyFixture()
    setInput({ rootMotion: true })
    for (let frame = 0; frame < 30; frame++)
      pipeline.step(1 / 60)
    body.setLocomotionGoal({ goalX: 10, urgency: WALK_URGENCY, arriveFacing: 0, reason: 'debug' })
    for (let frame = 0; frame < 20; frame++)
      pipeline.step(1 / 60)
    expect(body.diagnostics.locomotion?.mode).not.toBe('idle')
    setRootX(6, { teleport: false })
    for (let frame = 0; frame < 120; frame++) {
      pipeline.step(1 / 60)
      expect(Math.abs(mesh.position.x - 6)).toBeLessThan(1e-3)
      expect(Math.abs((body.diagnostics.locomotion?.position.x ?? 0) - 6)).toBeLessThan(1e-3)
    }
    expect(body.diagnostics.locomotion?.mode).toBe('idle')
    expect(body.diagnostics.locomotion?.goalX).toBeNull()
    for (const [name, x] of [['左足首', 1], ['右足首', -1]] as const) {
      const beside = mesh.localToWorld(new Vector3(x, 1, 0))
      expect(bone(name).getWorldPosition(new Vector3()).distanceTo(beside)).toBeLessThan(0.01)
    }
  })

  // A placement used to put both feet back at their bind places under a body turned to the cursor, and the knees jumped
  // up to 17.74 degrees in that frame (issue 544).
  it.each([
    { aside: 30, depth: false },
    { aside: -30, depth: false },
    { aside: 30, depth: true },
    { aside: -30, depth: true },
  ])('drags her standing as she stands: legs and feet match a drag without a placement, cursor $aside to her side, off the ground line $depth (issue 544)', async ({ aside, depth }) => {
    const [still, dragged] = await Promise.all([standingPickup(aside, depth, false), standingPickup(aside, depth, true)])
    expect(dragged.turned).toBeGreaterThan(0.5)
    if (depth)
      expect(Math.abs(dragged.depth)).toBeGreaterThan(0.2)
    for (const [frame, legs] of dragged.frames.entries()) {
      for (const [side, leg] of legs.entries()) {
        const matched = still.frames[frame][side]
        expect(leg.ankle.distanceTo(matched.ankle), `ankle ${side}, frame ${frame}`).toBeLessThan(1e-6)
        expect(leg.turn.angleTo(matched.turn), `foot turn ${side}, frame ${frame}`).toBeLessThan(1e-6)
        expect(leg.knee.angleTo(matched.knee), `knee ${side}, frame ${frame}`).toBeLessThan(1e-6)
      }
    }
  })

  it('finishes a turn step under way when a drag starts, carried with her root (issue 544)', () => {
    const run = (placed: boolean) => {
      const { pipeline, body, mesh, bone, input, setInput, setRootX } = bodyFixture()
      const heights: number[] = []
      const places: Vector3[] = []
      let picked = -1
      for (let frame = 0; frame < 240; frame++) {
        if (picked < 0 && Math.max(...heights.slice(-2)) > 1.1)
          picked = frame
        if (picked >= 0) {
          setInput({ dragging: true })
          if (placed)
            setRootX(mesh.position.x + 0.3, { teleport: false })
        }
        setInput(cursorAt(input.intent, mesh.localToWorld(new Vector3(30, 18, 2))))
        pipeline.step(1 / 60)
        const ankles = ['左足首', '右足首'].map(name => mesh.worldToLocal(bone(name).getWorldPosition(new Vector3())))
        heights.push(...ankles.map(ankle => ankle.y))
        places.push(...ankles)
      }
      expect(body.diagnostics.lookAt.turns).toBeGreaterThan(0)
      return { picked, places }
    }
    const still = run(false)
    const dragged = run(true)
    expect(dragged.picked).toBeGreaterThan(0)
    expect(dragged.picked).toBe(still.picked)
    for (const [index, place] of dragged.places.entries())
      expect(place.distanceTo(still.places[index]), `foot ${index % 2}, frame ${index >> 1}`).toBeLessThan(1e-6)
  })

  it('ignores a goal while a stance clip plays', () => {
    const { pipeline, mixer, body, mesh, setInput } = bodyFixture()
    const clip = new AnimationClip('sit', 1, [new VectorKeyframeTrack('.bones[センター].position', [0, 1], [0, 8, 0, 0, 8, 0])])
    pipeline.registerClip(clip.name, clip)
    body.registerClip(clip.name, clip)
    pipeline.enqueue(() => mixer.clipAction(clip).play())
    setInput({ rootMotion: true, stanceClips: new Set(['sit']) })
    for (let frame = 0; frame < 30; frame++)
      pipeline.step(1 / 60)
    body.setLocomotionGoal({ goalX: 10, urgency: WALK_URGENCY, arriveFacing: 0, reason: 'debug' })
    for (let frame = 0; frame < 120; frame++) {
      pipeline.step(1 / 60)
      expect(body.diagnostics.locomotion).toMatchObject({ mode: 'idle', enabled: false, goalX: null })
      expect(mesh.position.x).toBe(0)
    }
  })

  it('keeps foot contact and the gait while an arm-only clip plays through a walk', () => {
    const { pipeline, body, mixer, setInput } = bodyFixture(0, Math.PI, { arms: true })
    const wave = holdClip('arms-wave', '左腕', new Euler(0, 0, -Math.PI / 3))
    pipeline.registerClip(wave.name, wave)
    body.registerClip(wave.name, wave)
    pipeline.enqueue(() => mixer.clipAction(wave).play())
    setInput({ rootMotion: true })
    for (let frame = 0; frame < 30; frame++)
      pipeline.step(1 / 60)
    expect(body.ownership()).toMatchObject({ leftArm: 1, root: 0, leftLegIk: 0, rightLegIk: 0, lowerBody: 0, upperBody: 0 })
    body.setLocomotionGoal({ goalX: 10, urgency: WALK_URGENCY, arriveFacing: 0, reason: 'debug' })
    let skate = 0
    let maxError = 0
    let walked = false
    for (let frame = 0; frame < 1200 && (!walked || body.diagnostics.locomotion?.mode !== 'idle'); frame++) {
      pipeline.step(1 / 60)
      const locomotion = body.diagnostics.locomotion
      expect(locomotion?.enabled).toBe(true)
      skate = Math.max(skate, locomotion?.skate ?? Infinity)
      maxError = Math.max(maxError, body.diagnostics.feet.maxError)
      walked ||= locomotion?.mode === 'walking'
    }
    expect(walked).toBe(true)
    expect(Math.abs((body.diagnostics.locomotion?.position.x ?? 0) - 10)).toBeLessThan(1e-2)
    expect(skate).toBeLessThan(0.01)
    expect(maxError).toBeLessThan(0.05)
    expect(body.ownership().leftArm).toBe(1)
    expect(body.diagnostics.feet.contact).toBe(1)
  })

  it('keeps foot contact under a stance clip that keys センター, and ducks it under the same clip as a one-shot', () => {
    const contactUnder = (stance: boolean) => {
      const { pipeline, body, mixer, setInput } = bodyFixture(0, Math.PI, { arms: true })
      const sit = new AnimationClip('sit', 2, [new VectorKeyframeTrack('.bones[センター].position', [0, 2], [0, -3, 0, 0, -3, 0])])
      pipeline.registerClip(sit.name, sit)
      body.registerClip(sit.name, sit)
      pipeline.enqueue(() => mixer.clipAction(sit).play())
      setInput({ stanceClips: new Set(stance ? [sit.name] : []) })
      for (let frame = 0; frame < 90; frame++)
        pipeline.step(1 / 60)
      expect(body.ownership().root).toBe(1)
      return body.diagnostics.feet.contact
    }
    expect(contactUnder(true)).toBe(1)
    expect(contactUnder(false)).toBeLessThan(1)
  })

  it('keeps breath and sway under a finger-only clip', () => {
    const sway = (withClip: boolean) => {
      const { pipeline, body, mixer, bone } = bodyFixture(0, Math.PI, { arms: true })
      if (withClip) {
        const curl = holdClip('fingers-curl', '左人指１', new Euler(-Math.PI / 4, 0, 0))
        pipeline.registerClip(curl.name, curl)
        body.registerClip(curl.name, curl)
        pipeline.enqueue(() => mixer.clipAction(curl).play())
      }
      let groove = 0
      for (let frame = 0; frame < 300; frame++) {
        pipeline.step(1 / 30)
        groove = Math.max(groove, bone('グルーブ').position.length())
      }
      return { groove, owned: body.ownership() }
    }
    const free = sway(false)
    const curled = sway(true)
    expect(curled.owned).toMatchObject({ leftFingers: 1, leftArm: 0, upperBody: 0, root: 0, head: 0 })
    expect(free.groove).toBeGreaterThan(0.1)
    expect(curled.groove).toBeCloseTo(free.groove, 6)
  })

  it('stops the gait for a forced-group clip whose mask keys no root or leg IK bone', () => {
    const { pipeline, body, mixer, mesh, setInput } = bodyFixture(0, Math.PI, { arms: true })
    const bow = holdClip('arm-dance', '左腕', new Euler(0, 0, -Math.PI / 3))
    pipeline.registerClip(bow.name, bow)
    body.registerClip(bow.name, bow, { forceGroups: FULL_BODY })
    pipeline.enqueue(() => mixer.clipAction(bow).play())
    setInput({ rootMotion: true })
    for (let frame = 0; frame < 30; frame++)
      pipeline.step(1 / 60)
    expect(body.ownership()).toMatchObject({ root: 1, leftLegIk: 1, rightLegIk: 1, leftArm: 1, lowerBody: 0 })
    body.setLocomotionGoal({ goalX: 10, urgency: WALK_URGENCY, arriveFacing: 0, reason: 'debug' })
    for (let frame = 0; frame < 120; frame++) {
      pipeline.step(1 / 60)
      expect(body.diagnostics.locomotion).toMatchObject({ mode: 'idle', enabled: false, goalX: null })
      expect(mesh.position.x).toBe(0)
    }
  })

  it('disables the gait while a forced-group layer plays and re-enables it with no stale ownership once its weight is 0', async () => {
    const { mmd, rig, body, mesh, setInput } = bodyFixture(0, Math.PI, { arms: true })
    const manager = createMMDAnimationManager(mmd, { maskBones: mmdClipMaskBones(rig), physicsEnabled: false })
    manager.pipeline.poseStages.push(...body.poseStages)
    manager.pipeline.surfaceStages.push(body.surfaceStage)
    const events: LayerEvent[] = []
    manager.onLayerEvent(event => events.push(event))
    const bow = holdClip('bow', '左腕', new Euler(0, 0, -Math.PI / 3), 0.5)
    manager.registerClip('bow', bow)
    body.registerClip('bow', bow, { forceGroups: FULL_BODY })
    await manager.init()
    setInput({ rootMotion: true, layerClip: 'bow' })
    for (let frame = 0; frame < 30; frame++)
      manager.update(1 / 60)
    expect(body.diagnostics.locomotion?.enabled).toBe(true)
    expect(body.performing()).toBeNull()

    manager.playLayer('bow', { seq: 1, layer: 'full', kind: 'action' })
    let performed = 0
    for (let frame = 0; frame < 240; frame++) {
      manager.update(1 / 60)
      const performing = body.performing()
      if (performing) {
        performed++
        expect(performing.name).toBe('bow')
        expect(body.ownership().root).toBe(performing.weight)
        expect(body.diagnostics.locomotion?.enabled).toBe(false)
        // A goal set while the clip owns the root is dropped, not deferred.
        if (performed === 5)
          body.setLocomotionGoal({ goalX: 10, urgency: WALK_URGENCY, arriveFacing: 0, reason: 'debug' })
      }
    }
    expect(performed).toBeGreaterThan(10)
    expect(events.map(event => event.state)).toEqual(['playing', 'finished'])
    expect(manager.snapshot().layer).toBeNull()
    expect(body.performing()).toBeNull()
    expect(Object.values(body.ownership()).every(weight => weight === 0)).toBe(true)
    expect(body.diagnostics.locomotion).toMatchObject({ mode: 'idle', enabled: true, goalX: null })
    expect(mesh.position.x).toBe(0)

    body.setLocomotionGoal({ goalX: 10, urgency: WALK_URGENCY, arriveFacing: 0, reason: 'debug' })
    for (let frame = 0; frame < 120; frame++)
      manager.update(1 / 60)
    expect(body.diagnostics.locomotion?.mode).not.toBe('idle')
    expect(mesh.position.x).toBeGreaterThan(0.5)
  })

  it('aims both eye rays at a world target after the root moves and turns', () => {
    const { pipeline, body, bone, mesh, setInput, input } = bodyFixture()
    mesh.position.x = 5
    mesh.rotation.y = 0.7
    mesh.updateMatrixWorld(true)
    body.rebase(5, 0.7)
    const target = mesh.localToWorld(new Vector3(4, 21, 30))
    setInput(cursorAt(input.intent, target))
    for (let frame = 0; frame < 180; frame++)
      pipeline.step(1 / 60)
    for (const name of ['左目', '右目']) {
      const eye = bone(name)
      const ray = new Vector3(0, 0, 1).applyQuaternion(eye.getWorldQuaternion(new Quaternion()))
      expect(ray.angleTo(target.clone().sub(eye.getWorldPosition(new Vector3())))).toBeLessThan(Math.PI / 360)
    }
  })
})

describe('idleKindsOutOfReach', () => {
  it('keeps the hair tuck, the clasp, the hand inspect, the wrist glance and each self-touch and hands-together act off a rig without their capabilities, and draws them where the rig has them', () => {
    const selfTouch = { 'eye-rub': true, 'cheek-scratch': true, 'lip-tap': true, 'thigh-drum': true, 'nape-scratch': true, 'head-rub': true }
    const hands = { 'hand-rub': true, 'hand-wring': true, 'thumb-twiddle': true, 'clap': true, 'push-stretch': true, 'clasp-hold': true, 'hands-on-hips': true, 'hands-behind': true }
    const able = { gestures: { left: true, right: true }, headClearance: { left: true, right: true }, clasp: true, hairTouch: true, handInspect: true, selfTouch, hands, wristGlance: true }
    expect(idleKindsOutOfReach(able)).toEqual([])
    expect(idleKindsOutOfReach({ ...able, hairTouch: false })).toEqual(['hair-touch'])
    expect(idleKindsOutOfReach({ ...able, handInspect: false })).toEqual(['hand-inspect'])
    expect(idleKindsOutOfReach({ ...able, selfTouch: { ...selfTouch, 'eye-rub': false, 'thigh-drum': false } })).toEqual(['eye-rub', 'thigh-drum'])
    expect(idleKindsOutOfReach({ ...able, clasp: false, hairTouch: false })).toEqual(['clasp-hands', 'hair-touch'])
    expect(idleKindsOutOfReach({ ...able, hands: { ...hands, 'thumb-twiddle': false } })).toEqual(['thumb-twiddle'])
    expect(idleKindsOutOfReach({ ...able, hands: { ...hands, 'clasp-hold': false } })).toEqual(['clasp-hold'])
    expect(idleKindsOutOfReach({ ...able, hands: { ...hands, 'hands-on-hips': false } })).toEqual(['hands-on-hips'])
    expect(idleKindsOutOfReach({ ...able, hands: { ...hands, 'hands-behind': false } })).toEqual(['hands-behind'])
    expect(idleKindsOutOfReach({ ...able, hands: { ...hands, 'push-stretch': false }, wristGlance: false })).toEqual(['push-stretch', 'wrist-glance'])

    // A rig without a body performer has no capabilities and performs none of them, so no posture holds the slot unseen.
    expect(idleKindsOutOfReach(null)).toHaveLength(18)
  })
})

describe('the body\'s half of the director\'s world', () => {
  it('walks her to a director goal, and holds goals and the gait while a clip keys a leg IK bone', () => {
    const { pipeline, body, mixer, mesh, rig, setInput } = bodyFixture()
    setInput({ rootMotion: true })
    const director = new MMDStanceDirector()
    const legLength = rig.legLength ?? 1
    let nowMs = 1_000_000
    let debugGoal: { seq: number, x: number, urgency: number } | null = null
    // As both hosts step: the director reads the host's world and the body's half of it, then hands its intent on.
    const frame = () => {
      nowMs += 1000 / 60
      director.update({
        nowMs,
        performance: { mode: 'idle' },
        slots: {},
        idleMotionName: '',
        isRegistered: () => false,
        idle: { settled: false, asleep: false },
        interaction: { away: false, attend: { untilMs: null, touchSeq: 0, chatSeq: 0, chatOpenSeq: 0 }, actionRequest: null, actionFeedback: null, refractory: NO_BODY_REFRACTORY, dragging: false },
        world: { ...NO_WORLD_BODY_INPUT, ground: { minX: -40 * legLength, maxX: 40 * legLength }, legLength, rootX: mesh.position.x, ...body.directorWorld, debugGoal },
      })
      body.setLocomotionGoal(director.intent?.locomotion ?? null)
      pipeline.step(1 / 60)
    }

    // A goal already there on the director's first frame predates it, so the first frame has none.
    frame()
    debugGoal = { seq: 1, x: 2 * legLength, urgency: WALK_URGENCY }
    let walked = false
    for (let i = 0; i < 1200 && (!walked || director.intent?.locomotion.goalX !== null); i++) {
      frame()
      walked ||= body.directorWorld.locomotionMode === 'walking'
    }
    expect(walked).toBe(true)
    expect(mesh.position.x).toBeGreaterThan(legLength)
    expect(director.intent?.locomotion.goalX).toBeNull()

    const step = new AnimationClip('step', 4, [new VectorKeyframeTrack('.bones[左足ＩＫ].position', [0, 4], [0, 0, 0, 0, 0.5, 0])])
    pipeline.registerClip(step.name, step)
    body.registerClip(step.name, step)
    pipeline.enqueue(() => mixer.clipAction(step).play())
    for (let i = 0; i < 5; i++)
      frame()
    expect(body.directorWorld.clipOwnsRoot).toBe(true)
    const x = mesh.position.x
    debugGoal = { seq: 2, x: -2 * legLength, urgency: WALK_URGENCY }
    for (let i = 0; i < 60; i++) {
      frame()
      expect(director.intent?.locomotion.goalX).toBeNull()
      expect(director.diagnostics.pendingGoal).not.toBeNull()
      expect(body.diagnostics.locomotion).toMatchObject({ mode: 'idle', enabled: false })
      expect(mesh.position.x).toBe(x)
    }
  })
})
