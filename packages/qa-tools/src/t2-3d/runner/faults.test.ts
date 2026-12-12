import type { MMDFrameContext } from '@proj-airi/stage-ui-mmd/composables/mmd/frame-pipeline'

import type { Motion3dFault, Motion3dFaultEdit } from './faults'

import { Bone, Quaternion, Vector3 } from 'three'
import { describe, expect, it } from 'vitest'

import { MOTION3D_FAULTS, Motion3dFaultStage } from './faults'

const dt = 1 / 60
const context = { dt } as MMDFrameContext
const X = new Vector3(1, 0, 0)

/** A stage that swings every bone it is given about x, 20 degrees at 1 Hz, and lifts it, as a generator would. */
function swingStage(bones: readonly Bone[]) {
  let frame = 0
  return {
    id: 'body-arms',
    run: () => {
      const angle = 20 * Math.PI / 180 * Math.sin(2 * Math.PI * frame * dt)
      for (const bone of bones) {
        bone.quaternion.multiply(new Quaternion().setFromAxisAngle(X, angle))
        bone.position.y += angle
      }
      frame++
    },
  }
}

function skeleton() {
  return ['左腕', '右腕', '頭'].map((name) => {
    const bone = new Bone()
    bone.name = name
    return bone
  })
}

/** Each bone's local rotation and position after every frame, with the clean pose restored before each, as the pipeline does. */
function play(edit: Motion3dFaultEdit | null, frames = 240) {
  const bones = skeleton()
  const fault: Motion3dFault = { name: 'test', stage: 'body-arms', bones: ['左腕', '右腕'], edit: edit ?? { kind: 'scale', factor: 1, averageSeconds: 1 }, broken: '' }
  const stage = edit ? new Motion3dFaultStage(fault, bones).wrap(swingStage(bones)) : swingStage(bones)
  const poses: { name: string, rotation: Quaternion, position: Vector3 }[][] = []
  for (let frame = 0; frame < frames; frame++) {
    for (const bone of bones) {
      bone.quaternion.identity()
      bone.position.set(0, 0, 0)
    }
    stage.run(context)
    poses.push(bones.map(bone => ({ name: bone.name, rotation: bone.quaternion.clone(), position: bone.position.clone() })))
  }
  return poses
}

const degrees = (q: Quaternion) => 2 * Math.acos(Math.min(1, Math.abs(q.w))) * 180 / Math.PI
const of = (poses: ReturnType<typeof play>, name: string) => poses.map(frame => frame.find(bone => bone.name === name)!)

describe('motion3dFaultStage', () => {
  it.each<[string, Motion3dFaultEdit]>([
    ['scale', { kind: 'scale', factor: 3, averageSeconds: 2 }],
    ['hold', { kind: 'hold', frames: 8 }],
    ['lag', { kind: 'lag', seconds: 0.35 }],
    ['turn', { kind: 'turn', axis: [0, 0, 1], degrees: -12 }],
  ])('a %s edit changes the bones the fault names and leaves the stage\'s output to every other bone as it was', (_, edit) => {
    const plain = play(null)
    const broken = play(edit)
    expect(of(broken, '頭')).toEqual(of(plain, '頭'))
    for (const name of ['左腕', '右腕'])
      expect(of(broken, name).some((pose, frame) => pose.rotation.angleTo(of(plain, name)[frame].rotation) > 1e-3)).toBe(true)
  })

  it('scales the swing about its slow average', () => {
    const plain = of(play(null, 600), '左腕').slice(300)
    const broken = of(play({ kind: 'scale', factor: 3, averageSeconds: 2 }, 600), '左腕').slice(300)
    const largest = (poses: typeof plain) => Math.max(...poses.map(pose => degrees(pose.rotation)))
    expect(largest(broken) / largest(plain)).toBeGreaterThan(2.5)
    expect(largest(broken) / largest(plain)).toBeLessThan(3.2)
  })

  it('holds the output for whole steps of frames', () => {
    const broken = of(play({ kind: 'hold', frames: 8 }), '左腕')
    for (let frame = 1; frame < broken.length; frame++)
      expect(broken[frame].rotation.equals(broken[frame - 1].rotation)).toBe(frame % 8 !== 0)
  })

  it('turns the right side the mirror way of the left', () => {
    const turned = play({ kind: 'turn', axis: [0, 0, 1], degrees: -12 }, 1)[0]
    const z = (name: string) => turned.find(bone => bone.name === name)!.rotation.z
    expect(z('左腕')).toBeCloseTo(-Math.sin(6 * Math.PI / 180), 9)
    expect(z('右腕')).toBeCloseTo(Math.sin(6 * Math.PI / 180), 9)
  })

  it('refuses a fault that finds none of its bones on the rig', () => {
    expect(() => new Motion3dFaultStage(MOTION3D_FAULTS[0], [new Bone()])).toThrow(/names no bone this rig has/)
  })
})

describe('mOTION3D_FAULTS', () => {
  it('names each fault once', () => {
    const names = MOTION3D_FAULTS.map(fault => fault.name)
    expect(new Set(names).size).toBe(names.length)
  })
})
