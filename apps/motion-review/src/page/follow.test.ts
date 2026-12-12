import type { Vec3 } from './follow'

import { parsePoseRecording, PoseRecorder } from '@proj-airi/qa-tools/t2-3d/pose-recording'
import { Bone, BufferGeometry, Skeleton, SkinnedMesh, Vector3 } from 'three'
import { describe, expect, it } from 'vitest'

import { facingAt, FOLLOW_SMOOTHING_SECONDS, FOLLOW_VIEWS, followOffset, FollowPoint, recordedFacing, turnByYaw, yawOf } from './follow'

const HZ = 60
const FLOOR: Vec3 = [0, 0, 0]
const Y = new Vector3(0, 1, 0)

describe('follow point', () => {
  it('puts the point on the part at the first pose, and holds it while the time stands still', () => {
    const point = new FollowPoint()
    expect(point.step(1, [2, 9, 1], FLOOR)).toEqual([2, 9, 1])
    point.step(1 + 1 / HZ, [3, 9, 1], FLOOR)
    const held = point.step(1 + 1 / HZ, [3, 9, 1], FLOOR)
    expect(point.step(1 + 1 / HZ, [3, 9, 1], FLOOR)).toEqual(held)
  })

  it('shows most of a one-frame spike of the part on screen, and returns after it', () => {
    const point = new FollowPoint()
    point.step(0, [0, 10, 0], FLOOR)
    const spike = point.step(1 / HZ, [1, 10, 0], FLOOR)
    // On screen the part sits at part - point: three quarters of the spike stay visible.
    expect(1 - spike[0]).toBeCloseTo(Math.exp(-1 / HZ / FOLLOW_SMOOTHING_SECONDS), 9)
    expect(1 - spike[0]).toBeGreaterThan(0.75)
    let back = spike
    for (let frame = 2; frame < 30; frame++)
      back = point.step(frame / HZ, [0, 10, 0], FLOOR)
    expect(Math.abs(back[0])).toBeLessThan(0.001)
  })

  it('rides with the hips over the floor without lag, and lags a steady swing by less than its speed times the smoothing', () => {
    const point = new FollowPoint()
    const walk = 15
    const swing = 8
    let followed: Vec3 = [0, 0, 0]
    let part: Vec3 = [0, 0, 0]
    for (let frame = 0; frame <= HZ; frame++) {
      const t = frame / HZ
      const floor: Vec3 = [0, 0, walk * t]
      part = [swing * t, 10, walk * t]
      followed = point.step(t, part, floor)
    }
    expect(followed[2]).toBeCloseTo(part[2], 9)
    // Stepped once a frame, the lag settles at v dt e^(-dt/tau) / (1 - e^(-dt/tau)), under v tau.
    const share = Math.exp(-1 / HZ / FOLLOW_SMOOTHING_SECONDS)
    expect(part[0] - followed[0]).toBeCloseTo(swing / HZ * share / (1 - share), 6)
    expect(part[0] - followed[0]).toBeLessThan(swing * FOLLOW_SMOOTHING_SECONDS)
  })

  it('jumps with a seek, a loop wrap and a reset, so it never lags a jump', () => {
    const point = new FollowPoint()
    point.step(2, [0, 10, 0], FLOOR)
    expect(point.step(2.5, [5, 10, 0], FLOOR)).toEqual([5, 10, 0])
    expect(point.step(0.1, [-3, 10, 0], FLOOR)).toEqual([-3, 10, 0])
    // A part hidden on a paused scene is a jump at the same time, and the caller resets the point.
    point.reset()
    expect(point.step(0.1, [4, 10, 0], FLOOR)).toEqual([4, 10, 0])
  })

  it('takes the same share of a step at any speed of play: slow motion smooths over motion time', () => {
    const real = new FollowPoint()
    real.step(0, [0, 0, 0], FLOOR)
    const slow = new FollowPoint()
    slow.step(0, [0, 0, 0], FLOOR)
    const once = real.step(0.04, [1, 0, 0], FLOOR)
    let quarters: Vec3 = [0, 0, 0]
    for (let k = 1; k <= 4; k++)
      quarters = slow.step(0.01 * k, [1, 0, 0], FLOOR)
    expect(quarters[0]).toBeCloseTo(once[0], 9)
  })
})

describe('follow framing', () => {
  it('fits the part\'s span of the model height into the view, from the hand\'s own side', () => {
    const fov = 30
    const left = followOffset('left-hand', 20, fov)
    const distance = Math.hypot(...left)
    expect(2 * distance * Math.tan(fov * Math.PI / 360)).toBeCloseTo(20 * FOLLOW_VIEWS['left-hand'].span, 9)
    // Her left is +X while she faces +Z; the right hand is seen from her right.
    expect(left[0]).toBeGreaterThan(0)
    expect(followOffset('right-hand', 20, fov)[0]).toBeLessThan(0)
    expect(left[2]).toBeGreaterThan(0)
  })

  it('turns the view with her facing, so the angle to her front stays the same', () => {
    const offset = followOffset('left-hand', 20, 30)
    for (const yaw of [0.7, -2.4]) {
      const front: Vec3 = [Math.sin(yaw), 0, Math.cos(yaw)]
      const turned = turnByYaw(offset, yaw)
      const along = (v: Vec3, w: Vec3) => (v[0] * w[0] + v[2] * w[2]) / Math.hypot(v[0], v[2]) / Math.hypot(w[0], w[2])
      expect(along(turned, front)).toBeCloseTo(along(offset, [0, 0, 1]), 9)
      expect(turned[1]).toBeCloseTo(offset[1], 9)
    }
  })
})

describe('recorded facing', () => {
  it('reads the yaw of the hips through the bones above them, without the twist of each step', () => {
    const [center, hips] = [new Bone(), new Bone()]
    center.add(hips)
    const mesh = new SkinnedMesh(new BufferGeometry())
    mesh.add(center)
    mesh.bind(new Skeleton([center, hips]))
    const recorder = new PoseRecorder(mesh, { physicsOwned: [], afterPhysics: [] })
    const stride = 1
    for (let frame = 0; frame < 4 * HZ; frame++) {
      const t = frame / HZ
      // She turns at 0.3 rad/s on the centre bone; the hips twist 0.2 rad each way once a stride.
      center.quaternion.setFromAxisAngle(Y, 0.3 * t)
      hips.quaternion.setFromAxisAngle(Y, 0.2 * Math.sin(2 * Math.PI * t / stride))
      recorder.posed()
      recorder.stepped()
    }
    const { header, data } = recorder.finish({ source: { scenario: { id: 'walk', class: 'walk', seed: 1 }, gitSha: null, dirty: null }, assetSha256: null, hz: HZ, scoredFrom: 0 })
    const facing = recordedFacing(parsePoseRecording(header, data), [0, 1])
    expect(facingAt(facing, HZ, 2)).toBeCloseTo(0.6, 2)
    expect(facingAt(facing, HZ, 2.25)).toBeCloseTo(0.675, 2)
    // Between two frames it takes the share of each.
    expect(facingAt(facing, HZ, 2 + 0.5 / HZ)).toBeCloseTo((facing[120] + facing[121]) / 2, 9)
  })

  it('measures yaw as the turn of her front, +Z', () => {
    const q = (angle: number) => [0, Math.sin(angle / 2), 0, Math.cos(angle / 2)]
    expect(yawOf(q(0.8))).toBeCloseTo(0.8, 9)
    expect(turnByYaw([0, 0, 1], 0.8)[0]).toBeCloseTo(Math.sin(0.8), 9)
  })
})
