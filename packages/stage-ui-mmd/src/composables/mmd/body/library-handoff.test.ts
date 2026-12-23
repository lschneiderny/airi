import type { IdleBehaviourRecord } from '@proj-airi/motion-driver-natural/idle-activities'

import type { MMDLibraryBody } from '../library'

import { buildLibraryRig, emptyActReading } from '@proj-airi/motion-driver-humanoid/library'
import { loadMotionLibrary } from '@proj-airi/motion-library'
import { AnimationClip, Quaternion, QuaternionKeyframeTrack, Vector3 } from 'three'
import { describe, expect, it } from 'vitest'

import { createMMDLibraryBody, readMMDLibraryRest } from '../library'
import { bodyFixture } from './fixture'
import { MMDBodyPose } from './pose'

/** A bone's position in the model's space. */
function mesh(pose: MMDBodyPose, name: string): Vector3 {
  return pose.mmd.mesh.worldToLocal(pose.bone(name)!.getWorldPosition(new Vector3()))
}

describe('mMD standing acting from the library', () => {
  it('takes her standing once she has stood free a while, keeps the feet planted and her standing while she speaks, and gives it back to a pet', async () => {
    const { mmd, rig, pipeline, body, bone, input, setInput } = bodyFixture()
    const pose = new MMDBodyPose(mmd, rig)
    body.attachLibrary(createMMDLibraryBody(pose, buildLibraryRig(readMMDLibraryRest(pose)), await loadMotionLibrary(), { onEnd: () => {} }))
    const anchors = ['左足首', '右足首'].map(name => bone(name).getWorldPosition(new Vector3()))
    const shares: number[] = []
    for (let frame = 0; frame < 210; frame++) {
      pipeline.step(1 / 60)
      shares.push(body.libraryShare)
      for (const [index, name] of ['左足首', '右足首'].entries())
        expect(bone(name).getWorldPosition(new Vector3()).distanceTo(anchors[index]), `${name} frame ${frame}`).toBeLessThan(0.02)
    }
    // She stands free for 1.5 s first, then the library eases in over half a second, never at once.
    expect(shares[88]).toBe(0)
    expect(shares[104]).toBeGreaterThan(0.3)
    expect(shares[104]).toBeLessThan(0.7)
    expect(shares[209]).toBe(1)
    // Speech keeps her with the library, which acts it; a pet hands her back to the generated body.
    setInput({ intent: { ...input.intent, voice: { ...input.intent.voice, speaking: true } } })
    for (let frame = 0; frame < 31; frame++)
      pipeline.step(1 / 60)
    expect(body.libraryShare).toBe(1)
    setInput({ intent: { ...input.intent, touch: { ...input.intent.touch, pet: { ...input.intent.touch.pet, active: true } } } })
    for (let frame = 0; frame < 31; frame++)
      pipeline.step(1 / 60)
    expect(body.libraryShare).toBe(0)
  })

  it.each([
    ['without twist bones', undefined, false],
    ['with twist bones', {}, false],
    ['under a clip that keys the upper arm', undefined, true],
  ] as const)('clears an arm the library turns into her trunk and keeps its hand and fingers as drawn, %s (issue 498)', (_, twist, keyed) => {
    // The library stage turns an arm after the performer cleared it, so a beat that crosses the forearm in front of her
    // went into her trunk unchecked. The library poses world targets, so a clip's key on the arm does not move it.
    const { mmd, rig, pipeline, body, bone, mixer } = bodyFixture(0, Math.PI, { arms: true, skin: true, twist })
    if (keyed) {
      const key = new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), 15 * Math.PI / 180).toArray()
      const clip = new AnimationClip('held', 10, [new QuaternionKeyframeTrack('.bones[左腕].quaternion', [0, 10], [...key, ...key])])
      pipeline.registerClip(clip.name, clip)
      body.registerClip(clip.name, clip)
      pipeline.enqueue(() => mixer.clipAction(clip).play())
    }
    const pose = new MMDBodyPose(mmd, rig)
    const bind = new Vector3(Math.cos(0.2 * Math.PI), -Math.sin(0.2 * Math.PI), 0)
    const upper = new Quaternion().setFromUnitVectors(bind, new Vector3(-0.2, -1, 0.25).normalize())
    const forearm = upper.clone().invert().multiply(new Quaternion().setFromUnitVectors(bind, new Vector3(-1, 0.1, 0.2).normalize()))
    const hand = new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), 0.4)
    const finger = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), 0.6)
    const armWeights = { left: 0, right: 0 }
    const stub: MMDLibraryBody = {
      run: () => {
        if (armWeights.left === 0)
          return
        // A beat's stroke across her: the upper arm hangs forward and in, the forearm crosses in front of the trunk.
        pose.bone('左腕')!.quaternion.copy(upper)
        pose.bone('左ひじ')!.quaternion.copy(forearm)
        pose.bone('左手首')!.quaternion.copy(hand)
        pose.bone('左人指１')!.quaternion.copy(finger)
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
      hipsTranslation: { bone: null, weight: 0 },
    }
    body.attachLibrary(stub)
    for (let frame = 0; frame < 60; frame++)
      pipeline.step(1 / 60)
    expect(body.diagnostics.arms!.penetration.left).toBe(0)
    armWeights.left = 1
    pipeline.step(1 / 60)
    const at = (name: string) => mesh(pose, name)
    const shoulder = at('左腕')
    const elbow = at('左ひじ')
    const wrist = at('左手首')
    expect(body.diagnostics.arms!.penetration.left).toBe(0)
    // The upper arm and the forearm turned out of her; the hand and the fingers keep the turns the beat gave them.
    expect(bone('左手首').quaternion.angleTo(hand)).toBeLessThan(1e-6)
    expect(bone('左人指１').quaternion.angleTo(finger)).toBeLessThan(1e-6)
    // The elbow bends as the beat bent it, within a few degrees, and the forearm still crosses in front of her.
    const bend = elbow.clone().sub(shoulder).angleTo(wrist.clone().sub(elbow))
    expect(Math.abs(bend - bind.clone().applyQuaternion(upper).angleTo(bind.clone().applyQuaternion(upper.clone().multiply(forearm))))).toBeLessThan(5 * Math.PI / 180)
    expect(wrist.x).toBeLessThan(0)
  })

  it('waits while an idle behaviour plays, and takes her once it has ended though Natural still reports it', async () => {
    const { mmd, rig, pipeline, body, input, setInput } = bodyFixture()
    const pose = new MMDBodyPose(mmd, rig)
    body.attachLibrary(createMMDLibraryBody(pose, buildLibraryRig(readMMDLibraryRest(pose)), await loadMotionLibrary(), { onEnd: () => {} }))
    const lookUp: IdleBehaviourRecord = { seq: 1, kind: 'look-up', intentId: null, start: 0, end: 3, releasedAt: null, releaseSeconds: 0, side: 1, period: 2, tone: 0, count: 1, variant: 0, keys: [], glances: [], phases: [1, 1, 1] }
    const at = (time: number) => setInput({ intent: { ...input.intent, time, idle: { ...input.intent.idle, behaviour: lookUp } } })
    at(1)
    for (let frame = 0; frame < 150; frame++)
      pipeline.step(1 / 60)
    expect(body.libraryShare).toBe(0)
    at(4)
    for (let frame = 0; frame < 150; frame++)
      pipeline.step(1 / 60)
    expect(body.libraryShare).toBe(1)
  })
})
