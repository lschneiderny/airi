import type { MMDLibraryBodyInput } from './library'

import { buildLibraryRig } from '@proj-airi/motion-driver-humanoid/library'
import { loadMotionLibrary } from '@proj-airi/motion-library'
import { Quaternion, Vector3 } from 'three'
import { describe, expect, it } from 'vitest'

import { bodyFixture } from './body/fixture'
import { MMDBodyPose } from './body/pose'
import { createMMDLibraryBody, readMMDLibraryRest } from './library'

const DT = 1 / 60

async function libraryFixture() {
  const fixture = bodyFixture(0, Math.PI, { toes: true })
  const pose = new MMDBodyPose(fixture.mmd, fixture.rig)
  const ends: Array<{ seq: number, state: string }> = []
  const body = createMMDLibraryBody(pose, buildLibraryRig(readMMDLibraryRest(pose)), await loadMotionLibrary(), { onEnd: (seq, state) => ends.push({ seq, state }) })
  const input: MMDLibraryBodyInput = { own: 0, look: null, poke: null, hipsHeld: 0, speech: false }
  fixture.pipeline.poseStages.length = 0
  fixture.pipeline.surfaceStages.length = 0
  fixture.pipeline.poseStages.push({ id: 'library', run: context => body.run(context, input) })
  const turn = (name: string) => fixture.bone(name).quaternion.angleTo(new Quaternion())
  const step = (seconds: number, each?: () => void) => {
    for (let frame = 0; frame < Math.round(seconds / DT); frame++) {
      fixture.pipeline.step(DT)
      each?.()
    }
  }
  return { fixture, body, input, ends, turn, step }
}

const LEGS = ['右足', '右ひざ', '左足', '左ひざ']

describe('mMD library body', () => {
  it('nods over the pose below it while it owns nothing, and reports the end, leaving the bones as they were', async () => {
    const { body, ends, turn, step } = await libraryFixture()
    body.play(4, { kind: 'nod' })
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

  it('eases both arms out when it cancels a beat that took over from another, without a jump', async () => {
    const { fixture, body, input, step } = await libraryFixture()
    const ARMS = ['左腕', '左ひじ', '左手首', '右腕', '右ひじ', '右手首']
    const at = () => ARMS.map(name => fixture.bone(name).quaternion.clone())
    input.speech = true
    step(0.2)
    // The second beat takes over from the first, still recovering, when the speech stops.
    body.speak([{ id: 'first', in: 1.0, strength: 0.8 }, { id: 'second', in: 1.61, strength: 0.7 }])
    step(1.05)
    let last = at()
    let jump = 0
    const watch = () => {
      const now = at()
      jump = Math.max(jump, ...now.map((quaternion, i) => quaternion.angleTo(last[i]!)))
      last = now
    }
    step(0.2, watch)
    body.cancelSpeech()
    step(0.6, watch)
    // It jumped 85 degrees when only the playing act weighted the arms.
    expect(jump).toBeLessThan(10 * Math.PI / 180)
  })

  it('beats none of the stresses that sounded while it did not act her speech once it acts it again', async () => {
    const { body, input, turn, step } = await libraryFixture()
    const arms = () => Math.max(turn('右腕'), turn('左腕'))
    input.speech = true
    step(0.2)
    // She walks off while the clip plays; its stress sounds while the library does not act her speech.
    input.speech = false
    body.speak([{ id: 'only', in: 0.3, strength: 0.8 }])
    step(0.6)
    input.speech = true
    let peak = 0
    step(1.2, () => {
      peak = Math.max(peak, arms())
    })
    expect(peak).toBeLessThan(1e-6)
  })

  it('acts speech with beats only while it acts her speech, never writing the legs or telling the director', async () => {
    const { fixture, body, input, ends, turn, step } = await libraryFixture()
    // A beat turns the hips; with MMD's leg IK off, a turned leg could only come from the library.
    for (const name of ['左足ＩＫ', '右足ＩＫ'])
      fixture.mmd.ikSolver.setEnabled(fixture.mmd.mesh.skeleton.bones.findIndex(bone => bone.name === name), false)
    const arms = () => Math.max(turn('右腕'), turn('左腕'))
    // Not acting speech: no lead, and stresses get no beat.
    expect(body.speechLead([{ in: 0.1, strength: 0.8 }], 0.15)).toBe(0)
    body.speak([{ id: 'unacted', in: 0.6, strength: 0.8 }])
    step(1)
    expect(arms()).toBeLessThan(1e-6)

    input.speech = true
    step(DT)
    expect(body.speechLead([{ in: 0.1, strength: 0.8 }], 0.15)).toBeGreaterThan(0.1)
    body.speak([{ id: 'first', in: 0.5, strength: 0.8 }, { id: 'second', in: 1.4, strength: 0.8 }])
    let peak = 0
    let legs = 0
    step(1, () => {
      peak = Math.max(peak, arms())
      legs = Math.max(legs, ...LEGS.map(turn))
    })
    expect(peak).toBeGreaterThan(10 * Math.PI / 180)
    expect(legs).toBeLessThan(1e-6)
    // Cancelled before the second stroke: the arm eases out from where it is and no beat follows.
    body.cancelSpeech()
    step(0.1)
    const easing = arms()
    expect(easing).toBeGreaterThan(1e-3)
    step(1.2)
    expect(arms()).toBeLessThan(1e-6)
    expect(ends).toEqual([])
  })

  it('waves without writing the legs, and eases the arm out when the director stops it early', async () => {
    const { body, ends, turn, step } = await libraryFixture()
    body.play(7, { kind: 'wave', target: [-2, 1.5, 3] })
    let legs = 0
    step(0.9, () => {
      legs = Math.max(legs, ...LEGS.map(turn))
    })
    expect(legs).toBeLessThan(1e-6)
    expect(turn('右腕')).toBeGreaterThan(20 * Math.PI / 180)
    body.stop(7)
    step(0.1)
    expect(turn('右腕')).toBeGreaterThan(1e-3)
    step(0.4)
    expect(turn('右腕')).toBeLessThan(1e-6)
    expect(ends).toEqual([])
  })

  it('owns her standing: it poses the trunk from the rest, leaves the resting arms and legs, and turns the head after a look', async () => {
    const { fixture, body, input, turn, step } = await libraryFixture()
    input.own = 1
    // The legs belong to MMD's IK; with the IK chains off, nothing turns them while the library moves the hips.
    for (const name of ['左足ＩＫ', '右足ＩＫ'])
      fixture.mmd.ikSolver.setEnabled(fixture.mmd.mesh.skeleton.bones.findIndex(bone => bone.name === name), false)
    let legs = 0
    let arms = 0
    step(1, () => {
      legs = Math.max(legs, ...LEGS.map(turn))
      arms = Math.max(arms, turn('左腕'), turn('右腕'))
    })
    expect(legs).toBeLessThan(1e-6)
    // The resting arms stay with the body's arm guard.
    expect(arms).toBeLessThan(1e-6)
    expect(turn('上半身')).toBeGreaterThan(1e-3)
    expect(body.diagnostics.rest).toBe('idle-breathe')
    const head = fixture.bone('頭')
    const ahead = new Vector3(0, 0, 1).applyQuaternion(head.getWorldQuaternion(new Quaternion()))
    // A point well to one side of her: the head swings toward it over the next second.
    const side = fixture.mmd.mesh.localToWorld(new Vector3(8, 15, 4))
    input.look = side
    step(1)
    expect(body.diagnostics.looking).toBe(true)
    const now = new Vector3(0, 0, 1).applyQuaternion(head.getWorldQuaternion(new Quaternion()))
    const toward = side.clone().sub(head.getWorldPosition(new Vector3())).setY(0).normalize()
    expect(now.clone().setY(0).normalize().dot(toward)).toBeGreaterThan(ahead.clone().setY(0).normalize().dot(toward) + 0.1)
  })

  it('answers a poke with a touch reaction only while it owns her', async () => {
    const { body, input, step } = await libraryFixture()
    step(0.1)
    input.poke = { seq: 1, region: 'body', x: 0.4 }
    step(0.3)
    expect(body.diagnostics.act).toBeNull()
    input.own = 1
    input.poke = { seq: 2, region: 'body', x: 0.4 }
    let reacted: string | null = null
    step(0.6, () => {
      reacted ??= body.diagnostics.act
    })
    expect(reacted).toBe('react-touch-left')
  })

  it('answers the first poke after it takes her', async () => {
    const { body, input, step } = await libraryFixture()
    input.own = 1
    step(0.3)
    input.poke = { seq: 1, region: 'head', x: 0 }
    let reacted: string | null = null
    step(0.6, () => {
      reacted ??= body.diagnostics.act
    })
    expect(reacted).toBe('react-head-pat')
  })

  it('drops a wave on reset, so the first frame after it writes nothing of the wave', async () => {
    const { body, turn, step } = await libraryFixture()
    body.play(7, { kind: 'wave', target: [-2, 1.5, 3] })
    step(0.9)
    expect(turn('右腕')).toBeGreaterThan(20 * Math.PI / 180)
    body.reset()
    step(DT)
    expect(body.diagnostics.act).toBeNull()
    expect(turn('右腕')).toBeLessThan(1e-6)
  })

  it('never starts a directed act stopped before its first frame', async () => {
    const { body, step } = await libraryFixture()
    body.play(1, { kind: 'nod' })
    body.stop(1)
    let played: string | null = null
    step(1, () => {
      played ??= body.diagnostics.act
    })
    expect(played).toBeNull()
  })
})
