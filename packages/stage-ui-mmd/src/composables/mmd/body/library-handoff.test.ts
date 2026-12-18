import { buildLibraryRig } from '@proj-airi/motion-driver-humanoid/library'
import { loadMotionLibrary } from '@proj-airi/motion-library'
import { Vector3 } from 'three'
import { describe, expect, it } from 'vitest'

import { createMMDLibraryBody, readMMDLibraryRest } from '../library'
import { bodyFixture } from './fixture'
import { MMDBodyPose } from './pose'

describe('mMD standing acting from the library', () => {
  it('takes her standing while she stands free, keeps the feet planted, and gives it back while she speaks', async () => {
    const { mmd, rig, pipeline, body, bone, input, setInput } = bodyFixture()
    const pose = new MMDBodyPose(mmd, rig)
    body.attachLibrary(createMMDLibraryBody(pose, buildLibraryRig(readMMDLibraryRest(pose)), await loadMotionLibrary(), { onEnd: () => {} }))
    const anchors = ['左足首', '右足首'].map(name => bone(name).getWorldPosition(new Vector3()))
    const shares: number[] = []
    for (let frame = 0; frame < 120; frame++) {
      pipeline.step(1 / 60)
      shares.push(body.libraryShare)
      for (const [index, name] of ['左足首', '右足首'].entries())
        expect(bone(name).getWorldPosition(new Vector3()).distanceTo(anchors[index]), `${name} frame ${frame}`).toBeLessThan(0.02)
    }
    // It eases in over half a second, never at once.
    expect(shares[0]).toBeLessThan(0.05)
    expect(shares[14]).toBeGreaterThan(0.3)
    expect(shares[14]).toBeLessThan(0.7)
    expect(shares[119]).toBe(1)
    setInput({ intent: { ...input.intent, voice: { ...input.intent.voice, speaking: true } } })
    for (let frame = 0; frame < 31; frame++)
      pipeline.step(1 / 60)
    expect(body.libraryShare).toBe(0)
  })
})
