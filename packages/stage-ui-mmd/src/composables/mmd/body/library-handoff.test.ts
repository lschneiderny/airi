import type { IdleBehaviourRecord } from '@proj-airi/motion-driver-natural/idle-activities'

import { buildLibraryRig } from '@proj-airi/motion-driver-humanoid/library'
import { loadMotionLibrary } from '@proj-airi/motion-library'
import { Vector3 } from 'three'
import { describe, expect, it } from 'vitest'

import { createMMDLibraryBody, readMMDLibraryRest } from '../library'
import { bodyFixture } from './fixture'
import { MMDBodyPose } from './pose'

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
