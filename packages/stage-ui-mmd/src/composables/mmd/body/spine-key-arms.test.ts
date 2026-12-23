import type { KeyframeTrack } from 'three'

import type { MMDLibraryBody } from '../library'

import { emptyActReading } from '@proj-airi/motion-driver-humanoid/library'
import { AnimationClip, Quaternion, QuaternionKeyframeTrack, Vector3 } from 'three'
import { describe, expect, it } from 'vitest'

import { bodyFixture } from './fixture'
import { MMDBodyPose } from './pose'

type Side = 'left' | 'right'
type Timing = 'held' | 'onset' | 'release'

const degrees = Math.PI / 180
const axes = { roll: new Vector3(0, 0, 1), pitch: new Vector3(1, 0, 0) } as const

/** The angle of the turn from `a` to `b`. Unlike `angleTo`, it ignores the norm a mixer leaves slightly off 1. */
function turnAngle(a: Quaternion, b: Quaternion): number {
  const relative = a.clone().conjugate().multiply(b)
  return 2 * Math.atan2(Math.hypot(relative.x, relative.y, relative.z), Math.abs(relative.w))
}

/**
 * A fixture whose clip keys one spine bone `deg` degrees about `axis`, mirrored for the right side (roll flips, pitch
 * does not), and a stub library that draws the `side` arm crossing in front of her trunk once `draw` turns it on. The
 * key is held, starts on the drawn frame (`onset`) or ends on it (`release`), so a pose read a frame late shows. With
 * `libraryRoll` the stub also rolls 上半身2 that many degrees (mirrored) every frame, after the arms stage, as an act
 * that turns her chest over the clip does; with `rollFrom` it starts on that frame, and only while the library owns her
 * standing, as the library's hand-back turns her trunk. `drawnUpper` holds the `side` upper arm as the library stage found it this
 * frame, before the arms are cleared as drawn.
 */
function spineKeyFixture(spine: 2 | 4, side: Side, key: { bone: string, axis: keyof typeof axes, deg: number, timing: Timing } | null, clipOptions: { tracks?: KeyframeTrack[], weight?: number, libraryRoll?: number, rollFrom?: number } = {}) {
  const fixture = bodyFixture(0, Math.PI, { arms: true, skin: true, spine })
  const { mmd, rig, pipeline, body, mixer } = fixture
  const sigma = side === 'left' ? 1 : -1
  if (key) {
    const turn = new Quaternion().setFromAxisAngle(axes[key.axis], (key.axis === 'pitch' ? 1 : sigma) * key.deg * degrees).toArray()
    const none = new Quaternion().toArray()
    const [from, to] = key.timing === 'held' ? [turn, turn] : key.timing === 'onset' ? [none, turn] : [turn, none]
    // The key changes between 1.005 s and 1.01 s: after the 60th frame and before the 61st.
    const clip = new AnimationClip('held', 10, [new QuaternionKeyframeTrack(`.bones[${key.bone}].quaternion`, [0, 1.005, 1.01, 10], [...from, ...from, ...to, ...to]), ...clipOptions.tracks ?? []])
    pipeline.registerClip(clip.name, clip)
    body.registerClip(clip.name, clip)
    pipeline.enqueue(() => mixer.clipAction(clip).setEffectiveWeight(clipOptions.weight ?? 1).play())
  }
  const pose = new MMDBodyPose(mmd, rig)
  const prefix = side === 'left' ? '左' : '右'
  const bind = new Vector3(sigma * Math.cos(0.2 * Math.PI), -Math.sin(0.2 * Math.PI), 0)
  const upper = new Quaternion().setFromUnitVectors(bind, new Vector3(sigma * -0.2, -1, 0.25).normalize())
  const forearm = upper.clone().invert().multiply(new Quaternion().setFromUnitVectors(bind, new Vector3(sigma * -1, 0.1, 0.2).normalize()))
  const hand = new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), sigma * 0.4)
  const armWeights = { left: 0, right: 0 }
  const chestRoll = new Quaternion().setFromAxisAngle(axes.roll, sigma * (clipOptions.libraryRoll ?? 0) * degrees)
  const drawnUpper = new Quaternion()
  let frame = 0
  const library: MMDLibraryBody = {
    run: (_context, input) => {
      drawnUpper.copy(pose.bone(`${prefix}腕`)!.quaternion)
      const rolling = clipOptions.rollFrom === undefined || (frame++ >= clipOptions.rollFrom && input.own > 0)
      if (clipOptions.libraryRoll && rolling)
        pose.bone('上半身2')!.quaternion.multiply(chestRoll)
      if (armWeights[side] === 0)
        return
      pose.bone(`${prefix}腕`)!.quaternion.copy(upper)
      pose.bone(`${prefix}ひじ`)!.quaternion.copy(forearm)
      pose.bone(`${prefix}手首`)!.quaternion.copy(hand)
    },
    play: () => {},
    stop: () => {},
    reset: () => {},
    speechLead: () => 0,
    speak: () => {},
    cancelSpeech: () => {},
    setStyle: () => {},
    toLibrary: () => [0, 0, 0],
    diagnostics: { own: 0, rest: 'idle-breathe', looking: false, ...emptyActReading() },
    armWeights,
    hipsWeight: 0,
    hipsTranslation: { bone: null, weight: 0 },
  }
  body.attachLibrary(library)
  const draw = () => {
    armWeights[side] = 1
  }
  return { ...fixture, pose, prefix, hand, draw, drawnUpper }
}

/** The 4-link spine's key cases on the bone above the shoulders, each arm, each timing. */
const aboveShoulders = (['left', 'right'] as const).flatMap(side => [
  [side, null] as const,
  ...(['roll', 'pitch'] as const).flatMap(axis => [15, -15].flatMap(deg => (['held', 'onset', 'release'] as const).map(timing => [side, { bone: '上半身3', axis, deg, timing }] as const))),
])

describe('mMD arm clearance under a clip that keys the spine', () => {
  it.each(aboveShoulders)('keeps a drawn %s arm clear when the clip turns a spine bone above the shoulders: %o (issue 502)', (side, key) => {
    // The arms hang from 上半身2, the second of four links. The core hung them from the last, so a key on 上半身3 moved
    // the shoulder it cleared but not hers: a 15 degree roll left 0.057 and a -15 degree pitch 0.214 of overlap.
    const { pipeline, body, bone, prefix, hand, draw } = spineKeyFixture(4, side, key)
    for (let frame = 0; frame < 60; frame++)
      pipeline.step(1 / 60)
    expect(body.diagnostics.arms!.penetration).toEqual({ left: 0, right: 0 })
    draw()
    pipeline.step(1 / 60)
    // The gate's own measurement of the posed bones against her volumes, not the corrector's reconstruction.
    expect(body.diagnostics.arms!.penetration).toEqual({ left: 0, right: 0 })
    expect(bone(`${prefix}手首`).quaternion.angleTo(hand)).toBeLessThan(1e-6)
  })
})

/** The 2-link spine's key cases on 上半身2, which the arms hang from: each roll and pitch, each timing. */
const armLink = (['roll', 'pitch'] as const).flatMap(axis => [15, -15].flatMap(deg => (['held', 'onset', 'release'] as const).map(timing => ({ bone: '上半身2', axis, deg, timing }))))

describe('mMD arms Natural owns under a clip that keys the spine', () => {
  it.each([null, ...armLink])('keeps both resting arms clear on and after the frame a clip turns her chest: %o (issue 502)', (key) => {
    // No act draws either arm. The core cleared Natural's arms against its own trunk, which leaves out the clip's turn:
    // a -15 degree roll of 上半身2 left 0.270 on the left arm and a 15 degree roll 0.145 on the right, from the frame the
    // key arrived. Each mirrored side is checked: the key's roll flips with it.
    for (const side of ['left', 'right'] as const) {
      const { pipeline, body } = spineKeyFixture(2, side, key)
      for (let frame = 0; frame < 70; frame++) {
        pipeline.step(1 / 60)
        // From the first frame on: the key arrives between the 60th and 61st, and is read on the frame it arrives.
        expect(body.diagnostics.arms!.penetration, `${side} frame ${frame}`).toEqual({ left: 0, right: 0 })
      }
    }
  })

  it('leaves an arm the clip owns as the clip keys it, and clears the other against the trunk it turns', () => {
    // A clip that keys the left upper arm owns it: the clearing is Natural's, so it leaves the clip's arm alone.
    const key = new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), -0.3)
    const tracks = [new QuaternionKeyframeTrack('.bones[左腕].quaternion', [0, 10], [...key.toArray(), ...key.toArray()])]
    const { pipeline, body, bone } = spineKeyFixture(2, 'left', { bone: '上半身2', axis: 'roll', deg: 15, timing: 'held' }, { tracks })
    for (let frame = 0; frame < 61; frame++)
      pipeline.step(1 / 60)
    expect(body.ownership().leftArm).toBe(1)
    expect(bone('左腕').quaternion.angleTo(key)).toBeLessThan(1e-6)
    expect(body.diagnostics.arms!.penetration.right).toBe(0)
  })

  it.each([
    ['left', 'into her side', 0.12],
    ['right', 'into her side', 0.12],
    ['left', 'clear of her', 0.75],
    ['right', 'clear of her', 0.75],
  ] as const)('turns only Natural\'s share of the %s arm out of her as a second clip takes it over, its arm %s', (side, _, reach) => {
    // One clip rolls the chest toward the arm at full weight; a second keys the upper arm hanging down beside her and
    // fades in over half a second. The clearing turns the arm outward while Natural has a share of it, and not at all
    // once the clip owns it, which then keeps the clip's key.
    const sigma = side === 'left' ? 1 : -1
    const bind = new Vector3(sigma * Math.cos(0.2 * Math.PI), -Math.sin(0.2 * Math.PI), 0)
    const key = new Quaternion().setFromUnitVectors(bind, new Vector3(sigma * reach, -1, 0.05).normalize())
    const fixture = spineKeyFixture(2, side, { bone: '上半身2', axis: 'roll', deg: -15, timing: 'held' })
    const upper = fixture.bone(`${fixture.prefix}腕`)
    const clip = new AnimationClip('arm', 10, [new QuaternionKeyframeTrack(`.bones[${upper.name}].quaternion`, [0, 10], [...key.toArray(), ...key.toArray()])])
    fixture.pipeline.registerClip(clip.name, clip)
    fixture.body.registerClip(clip.name, clip)
    const action = fixture.mixer.clipAction(clip).setEffectiveWeight(0)
    fixture.pipeline.enqueue(() => action.play())
    // The upper arm's direction in its parent's frame, as drawn and as posed.
    const along = (turn: Quaternion) => bind.clone().applyQuaternion(turn)
    const frames: Array<{ share: number, turn: number, outward: number, overlap: number }> = []
    for (let frame = 0; frame < 100; frame++) {
      action.setEffectiveWeight(Math.max(0, Math.min(1, (frame - 60) / 30)))
      fixture.pipeline.step(1 / 60)
      frames.push({
        share: fixture.body.ownership()[`${side}Arm`],
        turn: turnAngle(fixture.drawnUpper, upper.quaternion),
        outward: sigma * (along(upper.quaternion).x - along(fixture.drawnUpper).x),
        overlap: fixture.body.diagnostics.arms!.penetration[side],
      })
    }
    // Every turn the clearing makes takes the arm away from her side.
    for (const [frame, { turn, outward }] of frames.entries()) {
      if (turn > 0.01 * degrees)
        expect(outward, `frame ${frame}`).toBeGreaterThan(0)
    }
    const owned = frames.filter(({ share }) => share === 1)
    expect(owned.length).toBeGreaterThan(5)
    expect(Math.max(...owned.map(({ turn }) => turn))).toBeLessThan(1e-6)
    // Run-to-run, the posed arm varies by about 0.03 degrees.
    expect(upper.quaternion.angleTo(key)).toBeLessThan(0.1 * degrees)
    // Natural's arm, rolled into her, is turned out before the clip comes in.
    expect(frames[59].turn).toBeGreaterThan(2 * degrees)
    if (reach < 0.5) {
      // Into her side the blended arm still needs clearing at half share, and Natural's share turns it.
      expect(frames.find(({ share }) => share >= 0.5)!.turn).toBeGreaterThan(0.5 * degrees)
    }
    else {
      // Clear of her, the clip's pose carries the arm out once it holds a quarter, and nothing turns it.
      expect(Math.max(...frames.filter(({ share }) => share >= 0.25).map(({ turn }) => turn))).toBeLessThan(0.01 * degrees)
    }
    // Ownership evidence, not a clearance pass: the clip's own pose into her side overlaps, and the cleared arm never
    // overlaps more than the clip's share of that. Breath moves the owned overlap by about 0.003, so the bound takes its largest.
    const clipOverlap = Math.max(...owned.map(({ overlap }) => overlap))
    if (reach > 0.5)
      expect(clipOverlap).toBe(0)
    for (const [frame, { share, overlap }] of frames.entries())
      expect(overlap, `frame ${frame}, clip share ${share}`).toBeLessThanOrEqual(share * clipOverlap)
  })

  it.each([[0.5, 'held'], [1, 'held'], [1, 'onset'], [1, 'release']] as const)('keeps both resting arms clear when an act rolls her chest over a clip at weight %s that keys it, %s', (weight, timing) => {
    // The library turns her chest after the arms stage while a user clip owns it, so its standing share is 0 and the
    // corrector never sees its trunk: the resting arm on that side read 0.30 under a half-weight clip and 0.53 under a
    // full one before the arms were cleared after the library.
    for (const side of ['left', 'right'] as const) {
      const { pipeline, body } = spineKeyFixture(2, side, { bone: '上半身2', axis: 'roll', deg: -15, timing }, { weight, libraryRoll: -10 })
      for (let frame = 0; frame < 70; frame++) {
        pipeline.step(1 / 60)
        expect(body.diagnostics.arms!.penetration, `${side} frame ${frame}`).toEqual({ left: 0, right: 0 })
      }
    }
  })

  it.each(['held', 'onset', 'release'] as const)('clears a drawn arm and the resting arm opposite it in one frame while the clip rolls her chest, %s', (timing) => {
    // The act's arm is cleared whole and Natural's opposite arm, which the roll turns into her, its share: one pass.
    for (const side of ['left', 'right'] as const) {
      const { pipeline, body, bone, prefix, hand, draw } = spineKeyFixture(2, side, { bone: '上半身2', axis: 'roll', deg: 15, timing })
      for (let frame = 0; frame < 60; frame++)
        pipeline.step(1 / 60)
      expect(body.diagnostics.arms!.penetration, side).toEqual({ left: 0, right: 0 })
      draw()
      for (let frame = 60; frame < 70; frame++) {
        pipeline.step(1 / 60)
        expect(body.diagnostics.arms!.penetration, `${side} frame ${frame}`).toEqual({ left: 0, right: 0 })
        expect(bone(`${prefix}手首`).quaternion.angleTo(hand)).toBeLessThan(1e-6)
      }
    }
  })

  it('keeps the resting arms clear while a clip at half weight owns that share of her chest', () => {
    // At full weight this is the held roll case above.
    const { pipeline, body } = spineKeyFixture(2, 'left', { bone: '上半身2', axis: 'roll', deg: -15, timing: 'held' }, { weight: 0.5 })
    for (let frame = 0; frame < 61; frame++)
      pipeline.step(1 / 60)
    expect(body.ownership().upperBody).toBeCloseTo(0.5, 6)
    expect(body.diagnostics.arms!.penetration).toEqual({ left: 0, right: 0 })
  })
})

describe('mMD arms Natural owns under the standing library\'s trunk', () => {
  it.each(['left', 'right'] as const)('keeps the resting %s arm clear on the frame the standing library turns her trunk without a clip (issue 508)', (side) => {
    // The performer clears Natural's arms against the trunk the library showed in the last frame. On an untuned rig the
    // library's hand-back rolls one spine link about 5.7 degrees in a single frame, and the resting arm read up to 0.017
    // of overlap on that frame only. A sharper roll here shows the same frame on the two-link fixture.
    const { pipeline, body } = spineKeyFixture(2, side, null, { libraryRoll: -15, rollFrom: 150 })
    for (let frame = 0; frame < 170; frame++) {
      pipeline.step(1 / 60)
      expect(body.diagnostics.arms!.penetration, `${side} frame ${frame}`).toEqual({ left: 0, right: 0 })
    }
    expect(body.libraryShare).toBe(1)
  })
})
