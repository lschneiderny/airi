import type { Foot } from '@proj-airi/motion-driver-humanoid/foot-contact'
import type { BodyFootStep } from '@proj-airi/motion-driver-humanoid/performance'
import type { Bone } from 'three'

import type { FootContactInput } from './feet'

import { AnimationClip, Quaternion, Vector3, VectorKeyframeTrack } from 'three'
import { describe, expect, it } from 'vitest'

import { MMDFootContact } from './feet'
import { bodyFixture } from './fixture'
import { MMDBodyPose } from './pose'

/** The fixture's feet planted by the foot stage alone, so both carry weight and the next measure compares two frames. */
function plantedFeet(toes = true) {
  const fixture = bodyFixture(0, Math.PI, { toes })
  const feet = new MMDFootContact(new MMDBodyPose(fixture.mmd, fixture.rig))
  fixture.pipeline.poseStages.length = 0
  fixture.pipeline.surfaceStages.length = 0
  fixture.pipeline.poseStages.push({ id: 'foot-contact', run: (context) => {
    feet.plan(context, {
      offset: new Vector3(),
      duck: 1,
      contactDuck: 1,
      disabled: false,
      turnSteps: [],
      footSteps: [],
      now: 0,
      clips: new Map(),
      root: { x: 0, z: 0, yaw: 0 },
      gait: null,
    })
    feet.seat(context)
  } })
  for (let frame = 0; frame < 60; frame++)
    fixture.pipeline.step(1 / 60)
  feet.measure()
  const ankle = fixture.bone('左足首')
  // The rig's points: the ball is the つま先 bone, the heel lies under the ankle at the toe bone's height.
  const heel = () => new Vector3(0, -1, 0).applyMatrix4(ankle.matrixWorld)
  const ball = () => new Vector3(0, -1, 1.5).applyMatrix4(ankle.matrixWorld)
  return { feet, ankle, heel, ball }
}

/** Turns the ankle bone by `angle` about a world axis through `pivot` (world), as a rolling or spinning foot does. */
function turnAbout(ankle: Bone, pivot: Vector3, angle: number, axis = new Vector3(1, 0, 0), slide = new Vector3()) {
  const turn = new Quaternion().setFromAxisAngle(axis, angle)
  const parent = ankle.parent!
  const world = ankle.getWorldPosition(new Vector3()).sub(pivot).applyQuaternion(turn).add(pivot).add(slide)
  const rotation = turn.multiply(ankle.getWorldQuaternion(new Quaternion()))
  ankle.position.copy(parent.worldToLocal(world))
  ankle.quaternion.copy(parent.getWorldQuaternion(new Quaternion()).invert().multiply(rotation))
  ankle.updateWorldMatrix(true, true)
}

it('lifts a re-planted foot by its lift and lands it at its yaw from the standing angle, while the other foot stays put', () => {
  const fixture = bodyFixture(0, Math.PI, { toes: true })
  const feet = new MMDFootContact(new MMDBodyPose(fixture.mmd, fixture.rig))
  fixture.pipeline.poseStages.length = 0
  fixture.pipeline.surfaceStages.length = 0
  const dt = 1 / 60
  let now = 0
  let footSteps: BodyFootStep[] = []
  fixture.pipeline.poseStages.push({ id: 'foot-contact', run: (context) => {
    feet.plan(context, { offset: new Vector3(), duck: 1, contactDuck: 1, disabled: false, turnSteps: [], footSteps, now, clips: new Map(), root: { x: 0, z: 0, yaw: 0 }, gait: null })
    feet.seat(context)
  } })
  const frames = (count: number) => {
    for (let frame = 0; frame < count; frame++) {
      fixture.pipeline.step(dt)
      footSteps = []
      now += dt
    }
  }
  frames(60)
  const before = feet.anchors()
  const yaw = 6 * Math.PI / 180
  footSteps = [{ foot: 'left', startTime: now, duration: 0.4, yaw, lift: 0.2 }]
  frames(12)
  // Halfway through the 0.4 s step the foot is at the top of its arc.
  expect(feet.anchors().left.position.y - before.left.position.y).toBeCloseTo(0.2, 2)
  frames(30)
  const after = feet.anchors()
  expect(after.left.yaw).toBeCloseTo(yaw, 9)
  expect(after.left.position.y).toBeCloseTo(before.left.position.y, 9)
  // It turns about the root, as a turn step does: the ankle moves 2 d sin(yaw / 2).
  const d = Math.hypot(before.left.position.x, before.left.position.z)
  expect(Math.hypot(after.left.position.x - before.left.position.x, after.left.position.z - before.left.position.z)).toBeCloseTo(2 * d * Math.sin(yaw / 2), 6)
  expect(after.right).toEqual(before.right)
})

it('sets a placed re-plant down at its offset from the standing place, and the same placement again where it was', () => {
  const fixture = bodyFixture(0, Math.PI, { toes: true })
  const feet = new MMDFootContact(new MMDBodyPose(fixture.mmd, fixture.rig))
  fixture.pipeline.poseStages.length = 0
  fixture.pipeline.surfaceStages.length = 0
  const dt = 1 / 60
  let now = 0
  let footSteps: BodyFootStep[] = []
  fixture.pipeline.poseStages.push({ id: 'foot-contact', run: (context) => {
    feet.plan(context, { offset: new Vector3(), duck: 1, contactDuck: 1, disabled: false, turnSteps: [], footSteps, now, clips: new Map(), root: { x: 0, z: 0, yaw: 0 }, gait: null })
    feet.seat(context)
  } })
  const frames = (count: number) => {
    for (let frame = 0; frame < count; frame++) {
      fixture.pipeline.step(dt)
      footSteps = []
      now += dt
    }
  }
  frames(60)
  const before = feet.anchors()
  const yaw = 5 * Math.PI / 180
  const place = (): BodyFootStep[] => [{ foot: 'left', startTime: now, duration: 0.5, yaw, lift: 0.2, offset: { x: 0.3, z: 0.4 } }]
  footSteps = place()
  frames(15)
  expect(feet.anchors().left.position.y - before.left.position.y).toBeGreaterThan(0.15)
  frames(30)
  const after = feet.anchors()
  expect(after.left.position.x - before.left.position.x).toBeCloseTo(0.3, 3)
  expect(after.left.position.z - before.left.position.z).toBeCloseTo(0.4, 3)
  expect(after.left.position.y).toBeCloseTo(before.left.position.y, 9)
  expect(after.left.yaw).toBeCloseTo(yaw, 9)
  expect(after.right).toEqual(before.right)
  // Placements are absolute: the same one again leaves the foot where it is.
  footSteps = place()
  frames(45)
  expect(feet.anchors().left.position.x).toBeCloseTo(after.left.position.x, 6)
  expect(feet.anchors().left.position.z).toBeCloseTo(after.left.position.z, 6)
})

it('turns a standing foot toe-down about its ball for the performer\'s foot pitch, and leaves the other foot flat', () => {
  const fixture = bodyFixture(0, Math.PI, { toes: true })
  // Roll geometry needs a toe IK bone on each foot, which the fixture does not name.
  const feet = new MMDFootContact(new MMDBodyPose(fixture.mmd, { ...fixture.rig, toeIk: { left: '左つま先ＩＫ', right: '右つま先ＩＫ' } }))
  fixture.pipeline.poseStages.length = 0
  fixture.pipeline.surfaceStages.length = 0
  let footPitch = { left: 0, right: 0 }
  fixture.pipeline.poseStages.push({ id: 'foot-contact', run: (context) => {
    feet.plan(context, { offset: new Vector3(), duck: 1, contactDuck: 1, disabled: false, turnSteps: [], footSteps: [], now: 0, clips: new Map(), root: { x: 0, z: 0, yaw: 0 }, gait: null, footPitch })
    feet.seat(context)
  } })
  const frames = (count: number) => {
    for (let frame = 0; frame < count; frame++)
      fixture.pipeline.step(1 / 60)
  }
  frames(60)
  const ik = (side: '左' | '右') => {
    const bone = fixture.bone(`${side}足ＩＫ`)
    return { position: bone.getWorldPosition(new Vector3()), quaternion: bone.getWorldQuaternion(new Quaternion()) }
  }
  const flat = { left: ik('左'), right: ik('右') }
  const pitch = -14 * Math.PI / 180
  footPitch = { left: pitch, right: 0 }
  frames(2)
  const raised = { left: ik('左'), right: ik('右') }
  // The fixture's ball lies 1.5 ahead of the ankle and 1 below it: the ankle turns about it, up and a little forward.
  const geometry = { forward: -1.5, up: 1 }
  const offset = [geometry.forward * Math.cos(pitch) - geometry.up * Math.sin(pitch) - geometry.forward, geometry.forward * Math.sin(pitch) + geometry.up * Math.cos(pitch) - geometry.up]
  expect(raised.left.position.x - flat.left.position.x).toBeCloseTo(0, 6)
  expect(raised.left.position.y - flat.left.position.y).toBeCloseTo(offset[1], 6)
  expect(raised.left.position.z - flat.left.position.z).toBeCloseTo(offset[0], 6)
  expect(raised.left.quaternion.angleTo(flat.left.quaternion)).toBeCloseTo(-pitch, 6)
  expect(raised.right.position.distanceTo(flat.right.position)).toBeLessThan(1e-9)
  expect(feet.standingPivots).toEqual({ left: 'ball', right: 'flat' })
  footPitch = { left: 0, right: 0 }
  frames(2)
  expect(ik('左').position.distanceTo(flat.left.position)).toBeLessThan(1e-9)
})

it('reads a heel-to-toe roll about the rig\'s heel, then its ball, as a still contact point under a moving ankle', () => {
  const { feet, ankle, heel, ball } = plantedFeet()
  turnAbout(ankle, heel(), 0.3)
  const strike = feet.measure({ left: 'heel' })
  expect(strike.skate).toBeGreaterThan(0.1)
  expect(strike.skateContact).toBeLessThan(1e-6)
  turnAbout(ankle, ball(), -0.4)
  const off = feet.measure({ left: 'ball' })
  expect(off.skate).toBeGreaterThan(0.1)
  expect(off.skateContact).toBeLessThan(1e-6)
})

it('reads the slide of a contact point that slides while the foot rolls about it', () => {
  const { feet, ankle, heel } = plantedFeet()
  turnAbout(ankle, heel(), 0.3, undefined, new Vector3(0.08, 0, 0))
  expect(feet.measure({ left: 'heel' }).skateContact).toBeCloseTo(0.08, 9)
})

it('reads a flat foot\'s contact point as its ankle, bit for bit', () => {
  const { feet, ankle } = plantedFeet()
  turnAbout(ankle, ankle.getWorldPosition(new Vector3()).add(new Vector3(0, 0, -1)), 0.3)
  const flat = feet.measure({ left: 'flat' })
  expect(flat.skate).toBeGreaterThan(0.01)
  expect(flat.skateContact).toBe(flat.skate)
})

it('reads a turn about a point that is not one of the rig\'s contact points under every kind', () => {
  for (const kind of ['heel', 'ball'] as const) {
    const { feet, ankle } = plantedFeet()
    turnAbout(ankle, new Vector3(0, -1, 0.75).applyMatrix4(ankle.matrixWorld), 0.3)
    expect(feet.measure({ left: kind }).skateContact).toBeGreaterThan(0.01)
  }
})

it('reads a spin about the ball as still under the ball kind while the heel sweeps (stated limit)', () => {
  const { feet, ankle, heel, ball } = plantedFeet()
  const before = heel()
  turnAbout(ankle, ball(), 0.03, new Vector3(0, 1, 0))
  const after = heel()
  expect(feet.measure({ left: 'ball' }).skateContact).toBeLessThan(1e-6)
  expect(Math.hypot(after.x - before.x, after.z - before.z)).toBeGreaterThan(0.04)
})

it('reads the ankle for every kind on a foot without a toe bone', () => {
  const { feet, ankle, heel } = plantedFeet(false)
  turnAbout(ankle, heel(), 0.3)
  const measured = feet.measure({ left: 'heel' })
  expect(measured.skateContact).toBe(measured.skate)
})

it('lets the pelvis down for a hip the trunk raises, so the planted foot under it stays on its target (issue 472)', () => {
  const fixture = bodyFixture(0, Math.PI, { toes: true })
  const pose = new MMDBodyPose(fixture.mmd, fixture.rig)
  const feet = new MMDFootContact(pose)
  fixture.pipeline.poseStages.length = 0
  fixture.pipeline.surfaceStages.length = 0
  const lowerBody = fixture.bone('下半身')
  let roll = 0
  // The torso stage's own pelvis offset, already applied when the foot stage reads the hips.
  const offset = new Vector3(0, -0.3, 0)
  fixture.pipeline.poseStages.push({ id: 'foot-contact', run: (context) => {
    // A weight shift rolls the pelvis before the foot stage, as the body's torso stage does: the left hip rises.
    pose.translate(fixture.rig.hipsTranslation.groove ?? fixture.rig.hipsTranslation.center, context.clean, offset)
    lowerBody.quaternion.setFromAxisAngle(new Vector3(0, 0, 1), roll)
    lowerBody.updateWorldMatrix(true, true)
    feet.plan(context, { offset, duck: 1, contactDuck: 1, disabled: false, turnSteps: [], footSteps: [], now: 0, clips: new Map(), root: { x: 0, z: 0, yaw: 0 }, gait: null })
    feet.seat(context)
  } })
  const frames = (count: number) => {
    for (let frame = 0; frame < count; frame++)
      fixture.pipeline.step(1 / 60)
  }
  frames(60)
  expect(feet.measure().errorL).toBeLessThan(0.001)
  // The roll lifts the left hip past the reach of its 10-unit leg even after the offset lowered it. Read with the offset
  // counted a second time, the hip looked low enough and the foot hung 0.09 units short.
  roll = 0.4
  frames(60)
  expect(feet.measure().errorL).toBeLessThan(0.005)
  expect(feet.measure().errorR).toBeLessThan(0.005)
})

it('lets the pelvis down into the standing reach as the gait fades, not in one frame when it lets go', () => {
  const fixture = bodyFixture(0, Math.PI, { toes: true })
  const feet = new MMDFootContact(new MMDBodyPose(fixture.mmd, fixture.rig))
  fixture.pipeline.poseStages.length = 0
  fixture.pipeline.surfaceStages.length = 0
  let gait: FootContactInput['gait'] = null
  fixture.pipeline.poseStages.push({ id: 'foot-contact', run: (context) => {
    feet.plan(context, { offset: new Vector3(), duck: 1, contactDuck: 1, disabled: false, turnSteps: [], footSteps: [], now: 0, clips: new Map(), root: { x: 0, z: 0, yaw: 0 }, gait })
    feet.seat(context)
  } })
  const groove = fixture.bone('グルーブ')
  const heights: number[] = []
  const frames = (count: number) => {
    for (let frame = 0; frame < count; frame++) {
      fixture.pipeline.step(1 / 60)
      heights.push(groove.getWorldPosition(new Vector3()).y)
    }
  }
  frames(60)
  const standing = heights.at(-1)!
  const planted = feet.anchors()
  const foot = (side: 'left' | 'right') => ({ target: planted[side], planted: true, swing: null, roll: { pitch: 0, ankleOffset: [0, 0], pivot: 'flat' } as const })
  const at = (weight: number): typeof gait => ({ feet: { left: foot('left'), right: foot('right') }, walkForm: true, weight })
  gait = at(1)
  frames(60)
  const walking = heights.at(-1)!
  heights.length = 0
  // The gait's weight eases out over 0.3 s, then the gait lets go of the feet.
  for (let frame = 1; frame <= 18; frame++) {
    gait = at(1 - frame / 18)
    frames(1)
  }
  gait = null
  frames(10)
  const legs = feet.bindLegs!
  const length = legs.left.hip.y - legs.left.ankle.y
  const steps = heights.slice(1).map((y, i) => Math.abs(y - heights[i]))
  expect(Math.max(...steps)).toBeLessThan(0.002 * length)
  // The gait's reach holds the pelvis 0.008 L higher; the fade ends at the standing height.
  expect(walking - standing).toBeGreaterThan(0.006 * length)
  expect(heights.at(-1)!).toBeCloseTo(standing, 4)
})

/**
 * The body's stage order around standing acting, with stand-ins for Natural and the standing library. Natural's stance
 * rolls the lower body while she holds any of her standing. The planner plans. The library then rolls it further and
 * moves its own hips translation bone (`center ?? groove`) from the clean pose, blended by its eased share, as
 * `MMDLibraryBody` does after the foot stage. The legs seat on the final hips. `share` is the body's linear `libraryOwn`.
 * Positive rolls raise the hip on the `raised` side; the other foot stands on its ball.
 */
function libraryStanding(groove: boolean, raised: Foot) {
  const fixture = bodyFixture(0, Math.PI, { toes: true, toeIk: true, groove })
  const pose = new MMDBodyPose(fixture.mmd, fixture.rig)
  const feet = new MMDFootContact(pose)
  fixture.pipeline.poseStages.length = 0
  fixture.pipeline.surfaceStages.length = 0
  const lowerBody = fixture.bone('下半身')
  const plannerBone = fixture.rig.hipsTranslation.groove ?? fixture.rig.hipsTranslation.center
  const libraryBone = fixture.rig.hipsTranslation.center ?? fixture.rig.hipsTranslation.groove
  const roll = new Vector3(0, 0, raised === 'left' ? 1 : -1)
  const state = { share: 1, naturalRoll: 0.2, libraryRoll: 0.4, duck: 1 }
  const eased = (share: number) => share * share * (3 - 2 * share)
  const offset = new Vector3()
  const clips = new Map<string, AnimationClip>()
  const samples: Array<{ errorL: number, errorR: number, pelvisY: number, knee: number }> = []
  fixture.pipeline.poseStages.push(
    { id: 'body-torso', run: (context) => {
      lowerBody.quaternion.setFromAxisAngle(roll, state.share < 1 ? state.naturalRoll : 0)
      pose.translate(plannerBone, context.clean, offset)
    } },
    { id: 'foot-contact', run: (context) => {
      feet.plan(context, { offset, duck: state.duck, contactDuck: 1, disabled: false, turnSteps: [], footSteps: [], now: 0, clips, root: { x: 0, z: 0, yaw: 0 }, gait: null, footPitch: { left: raised === 'left' ? 0 : -0.2, right: raised === 'left' ? -0.2 : 0 }, libraryShare: state.share })
    } },
    { id: 'library', run: (context) => {
      const own = eased(state.share)
      lowerBody.quaternion.slerp(new Quaternion().setFromAxisAngle(roll, state.libraryRoll), own)
      const bone = fixture.bone(libraryBone!)
      const before = bone.position.clone()
      pose.translate(libraryBone, context.clean, new Vector3(), false)
      bone.position.lerpVectors(before, bone.position, own)
      bone.updateWorldMatrix(true, true)
    } },
    { id: 'foot-seat', run: context => feet.seat(context, libraryBone === plannerBone ? eased(state.share) : 0) },
  )
  fixture.pipeline.surfaceStages.push({ id: 'measure', run: () => {
    const { errorL, errorR } = feet.measure()
    samples.push({ errorL, errorR, pelvisY: lowerBody.getWorldPosition(new Vector3()).y, knee: fixture.bone(raised === 'left' ? '左ひざ' : '右ひざ').quaternion.angleTo(new Quaternion()) })
  } })
  const frames = (count: number) => {
    for (let frame = 0; frame < count; frame++)
      fixture.pipeline.step(1 / 60)
  }
  /** A clip that keys only the raised side's leg IK, `lift` over its bind place, held at `weight`. */
  const liftFoot = (lift: number, weight: number) => {
    const ik = fixture.bone(raised === 'left' ? '左足ＩＫ' : '右足ＩＫ')
    const at = ik.position.clone().setY(ik.position.y + lift).toArray()
    const clip = new AnimationClip('foot', 60, [new VectorKeyframeTrack(`.bones[${ik.name}].position`, [0, 60], [...at, ...at])])
    clips.set(clip.name, clip)
    fixture.pipeline.registerClip(clip.name, clip)
    fixture.pipeline.enqueue(() => fixture.mixer.clipAction(clip).setEffectiveWeight(weight).play())
  }
  return { state, frames, samples, liftFoot }
}

it('lowers the pelvis for the IK goal a partly loaded foot gets, not for its full anchor', () => {
  const held = (libraryRoll: number) => {
    const run = libraryStanding(true, 'left')
    // Half of the library's roll raises the hip 0.25: 10.1 from the anchor, but under 9.9 from the goal 0.3 above it.
    Object.assign(run.state, { share: 0.5, naturalRoll: 0, libraryRoll })
    run.liftFoot(1.2, 0.5)
    run.frames(120)
    return run.samples.at(-1)!.pelvisY
  }
  // Measured to the anchor, the seat lowered the pelvis 0.2 for a goal the leg already reached.
  expect(held(0.5)).toBeCloseTo(held(0), 6)
})

it('restores the drop the library overwrote on a rig without a groove bone, and eases it back once the hip is lowered', () => {
  const run = libraryStanding(false, 'left')
  run.frames(120)
  const low = run.samples.at(-1)!.pelvisY
  run.state.libraryRoll = 0
  run.frames(1)
  const first = run.samples.at(-1)!.pelvisY - low
  run.frames(120)
  const total = run.samples.at(-1)!.pelvisY - low
  expect(total).toBeGreaterThan(0.1)
  expect(first).toBeLessThan(total * 0.2)
})

describe.each([
  [true, 'left'],
  [true, 'right'],
  [false, 'left'],
  [false, 'right'],
] as const)('hips the standing library poses after the plan, groove bone %s, %s hip raised (issue 513)', (groove, raised) => {
  it('keeps both planted feet on target at full share and as the share leaves and returns to it', () => {
    const run = libraryStanding(groove, raised)
    run.frames(120)
    // A take-back and hand-over as on macOS: the share drops from 1 by 0.037 a frame and comes back.
    for (const share of [0.963, 0.926, 0.963, 1]) {
      run.state.share = share
      run.frames(1)
    }
    run.frames(30)
    const shown = run.samples.slice(60)
    for (const [index, sample] of shown.entries()) {
      // Checked only before the library, the raised side's ankle hung 0.24 (groove) and 0.39 (center only) over its target.
      expect(sample.errorL).toBeLessThan(0.005)
      expect(sample.errorR).toBeLessThan(0.005)
      if (index > 0) {
        expect(Math.abs(sample.pelvisY - shown[index - 1].pelvisY)).toBeLessThan(0.02)
        expect(Math.abs(sample.knee - shown[index - 1].knee)).toBeLessThan(0.05)
      }
    }
  })

  it('keeps the pelvis and knees continuous where Natural raises the hip more than the library, through 1 and through 0', () => {
    const run = libraryStanding(groove, raised)
    run.state.naturalRoll = 0.4
    run.state.libraryRoll = 0.2
    run.frames(120)
    // A take-back and hand-over at full share, then a let-go to 0 over 0.5 s, a small share and back, and up to 1.
    const shares = [0.967, 1, ...Array.from({ length: 30 }, (_, i) => 1 - (i + 1) / 30), 0.05, 0, 0.05, ...Array.from({ length: 30 }, (_, i) => (i + 1) / 30)]
    for (const share of shares) {
      run.state.share = share
      run.frames(1)
    }
    run.frames(30)
    const shown = run.samples.slice(119)
    for (const [index, sample] of shown.entries()) {
      expect(sample.errorL).toBeLessThan(0.005)
      expect(sample.errorR).toBeLessThan(0.005)
      if (index > 0) {
        // Counted from Natural's hips at a share just under 1, the pelvis stepped 0.19 and the knee 11 degrees.
        expect(Math.abs(sample.pelvisY - shown[index - 1].pelvisY)).toBeLessThan(0.02)
        expect(Math.abs(sample.knee - shown[index - 1].knee)).toBeLessThan(0.05)
      }
    }
  })

  it('applies the pelvis share once and releases to the same height after a partial hold', () => {
    const hold = (duck: number) => {
      const run = libraryStanding(groove, raised)
      run.state.libraryRoll = 0.15
      run.state.duck = duck
      run.frames(60)
      const held = run.samples.at(-1)!.pelvisY
      run.state.duck = 1
      run.frames(1)
      return { held, released: run.samples.at(-1)!.pelvisY }
    }
    const clip = hold(0)
    const full = hold(1)
    const half = hold(0.5)
    expect(half.held).toBeCloseTo((clip.held + full.held) / 2, 6)
    expect(half.released).toBeCloseTo(full.released, 6)
  })

  it('adds no drop while a clip owns the pelvis, so none shows when it lets go', () => {
    const released = (clipFrames: number) => {
      const run = libraryStanding(groove, raised)
      run.state.duck = 0
      run.state.libraryRoll = 0.4
      run.frames(clipFrames)
      run.state.duck = 1
      run.state.libraryRoll = 0
      run.frames(1)
      return run.samples.at(-1)!.pelvisY
    }
    // Held by the clip, the hips stand above the planned drop. Read as a shortfall, that added a drop the release showed.
    expect(released(60)).toBeCloseTo(released(0), 6)
  })
})

it.each([
  { chains: 'only the right leg IK chain', missing: ['left'] },
  { chains: 'no leg IK chain', missing: ['left', 'right'] },
] as const)('ends the steps after a pickup on a rig with $chains', ({ missing }) => {
  const fixture = bodyFixture(0, Math.PI, { toes: true })
  for (const side of missing)
    fixture.rig.legIk[side] = null
  const feet = new MMDFootContact(new MMDBodyPose(fixture.mmd, fixture.rig))
  let now = 0
  fixture.pipeline.poseStages.length = 0
  fixture.pipeline.surfaceStages.length = 0
  fixture.pipeline.poseStages.push({ id: 'foot-contact', run: (context) => {
    feet.plan(context, { offset: new Vector3(), duck: 1, contactDuck: 1, disabled: false, turnSteps: [], footSteps: [], now, clips: new Map(), root: { x: 0, z: 0, yaw: 0 }, gait: null })
    feet.seat(context)
  } })
  const seconds = feet.recover({ x: 0, z: 0, yaw: 0 }, { left: true, right: false }, now)
  expect(feet.recovering).toBe(missing.length === 1)
  for (; now < seconds + 0.1; now += 1 / 60)
    fixture.pipeline.step(1 / 60)
  expect(feet.recovering).toBe(false)
})
