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

/**
 * A fixture whose clip keys one spine bone `deg` degrees about `axis`, mirrored for the right side (roll flips, pitch
 * does not), and a stub library that draws the `side` arm crossing in front of her trunk once `draw` turns it on. The
 * key is held, starts on the drawn frame (`onset`) or ends on it (`release`), so a pose read a frame late shows.
 */
function spineKeyFixture(spine: 2 | 4, side: Side, key: { bone: string, axis: keyof typeof axes, deg: number, timing: Timing } | null) {
  const fixture = bodyFixture(0, Math.PI, { arms: true, skin: true, spine })
  const { mmd, rig, pipeline, body, mixer } = fixture
  const sigma = side === 'left' ? 1 : -1
  if (key) {
    const turn = new Quaternion().setFromAxisAngle(axes[key.axis], (key.axis === 'pitch' ? 1 : sigma) * key.deg * degrees).toArray()
    const none = new Quaternion().toArray()
    const [from, to] = key.timing === 'held' ? [turn, turn] : key.timing === 'onset' ? [none, turn] : [turn, none]
    // The key changes between 1.005 s and 1.01 s: after the 60th frame and before the 61st.
    const clip = new AnimationClip('held', 10, [new QuaternionKeyframeTrack(`.bones[${key.bone}].quaternion`, [0, 1.005, 1.01, 10], [...from, ...from, ...to, ...to])])
    pipeline.registerClip(clip.name, clip)
    body.registerClip(clip.name, clip)
    pipeline.enqueue(() => mixer.clipAction(clip).play())
  }
  const pose = new MMDBodyPose(mmd, rig)
  const prefix = side === 'left' ? '左' : '右'
  const bind = new Vector3(sigma * Math.cos(0.2 * Math.PI), -Math.sin(0.2 * Math.PI), 0)
  const upper = new Quaternion().setFromUnitVectors(bind, new Vector3(sigma * -0.2, -1, 0.25).normalize())
  const forearm = upper.clone().invert().multiply(new Quaternion().setFromUnitVectors(bind, new Vector3(sigma * -1, 0.1, 0.2).normalize()))
  const hand = new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), sigma * 0.4)
  const armWeights = { left: 0, right: 0 }
  const library: MMDLibraryBody = {
    run: () => {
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
  }
  body.attachLibrary(library)
  const draw = () => {
    armWeights[side] = 1
  }
  return { ...fixture, pose, prefix, hand, draw }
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
