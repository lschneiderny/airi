import { buildLibraryRig } from '@proj-airi/motion-driver-humanoid/library'
import { loadMotionLibrary } from '@proj-airi/motion-library'
import { Quaternion } from 'three'
import { describe, expect, it } from 'vitest'

import { bodyFixture } from './body/fixture'
import { MMDBodyPose } from './body/pose'
import { createMMDLibraryActs, readMMDLibraryRest } from './library'

const DT = 1 / 60

async function actsFixture() {
  const fixture = bodyFixture(0, Math.PI, { toes: true })
  const pose = new MMDBodyPose(fixture.mmd, fixture.rig)
  const ends: Array<{ seq: number, state: string }> = []
  const acts = createMMDLibraryActs(pose, buildLibraryRig(readMMDLibraryRest(pose)), await loadMotionLibrary(), { onEnd: (seq, state) => ends.push({ seq, state }) })
  fixture.pipeline.poseStages.length = 0
  fixture.pipeline.surfaceStages.length = 0
  fixture.pipeline.poseStages.push(acts.stage)
  const turn = (name: string) => fixture.bone(name).quaternion.angleTo(new Quaternion())
  const step = (seconds: number, each?: () => void) => {
    for (let frame = 0; frame < Math.round(seconds / DT); frame++) {
      fixture.pipeline.step(DT)
      each?.()
    }
  }
  return { acts, ends, turn, step }
}

describe('mMD library acts', () => {
  it('nods over the pose below it and reports the end, leaving the bones as they were', async () => {
    const { acts, ends, turn, step } = await actsFixture()
    acts.play(4, { kind: 'nod' })
    let peak = 0
    step(0.6, () => {
      peak = Math.max(peak, turn('首') + turn('頭'))
    })
    expect(peak).toBeGreaterThan(5 * Math.PI / 180)
    step(1.5)
    expect(ends).toEqual([{ seq: 4, state: 'finished' }])
    expect(turn('首')).toBeLessThan(1e-6)
    expect(turn('頭')).toBeLessThan(1e-6)
  })

  it('waves without writing the legs, and hands the arm back over a short fade when stopped early', async () => {
    const { acts, ends, turn, step } = await actsFixture()
    acts.play(7, { kind: 'wave', target: [-2, 1.5, 3] })
    let legs = 0
    step(0.9, () => {
      legs = Math.max(legs, turn('右足'), turn('右ひざ'), turn('左足'), turn('左ひざ'))
    })
    expect(legs).toBeLessThan(1e-6)
    expect(turn('右腕')).toBeGreaterThan(20 * Math.PI / 180)
    acts.stop(7)
    step(0.1)
    expect(turn('右腕')).toBeGreaterThan(1e-3)
    step(0.3)
    expect(turn('右腕')).toBeLessThan(1e-6)
    expect(ends).toEqual([])
  })
})
