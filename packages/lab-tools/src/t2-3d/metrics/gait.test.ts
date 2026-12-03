import type { Vec3 } from '@proj-airi/qa-tools/t2-3d/metrics/types'

import { DEG, median, multiply } from '@proj-airi/qa-tools/t2-3d/metrics/math'
import { analyticTrace, angleX, angleY } from '@proj-airi/qa-tools/t2-3d/metrics/test-trace'
import { describe, expect, it } from 'vitest'

import { gaitMetrics, gaitSteps, jointPositions } from './gait'
import { prepareTrace } from './prepare'

/** A 1 Hz synthetic walk whose forearm swings `forearmLag` seconds behind the upper arm. */
function synthesizedWalk(forearmLag: number) {
  const bones = ['hips', 'chest', 'head', 'leftUpperArm', 'leftLowerArm', 'leftUpperLeg', 'leftLowerLeg', 'leftFoot'] as const
  const raw = analyticTrace({
    seconds: 25,
    bones,
    scenario: 'walk',
    position: t => [0, 0, 0.4 * t],
    yaw: t => 0.1 * Math.sin(2 * Math.PI * t),
    world: (b, t) => {
      const sine = Math.sin(2 * Math.PI * t)
      const yaw = 0.1 * sine
      if (b === 'hips' || b === 'head')
        return angleY(yaw)
      if (b === 'chest')
        return angleY(-yaw)
      if (b === 'leftUpperArm')
        return multiply(angleY(-yaw), angleX(0.4 * sine))
      if (b === 'leftLowerArm')
        return multiply(angleY(-yaw), angleX(0.4 * sine + 0.2 * Math.sin(2 * Math.PI * (t - forearmLag))))
      if (b === 'leftFoot')
        return multiply(angleY(yaw), angleX(0.2 * sine))
      return multiply(angleY(yaw), angleX(0.4 * sine))
    },
  })
  return prepareTrace({ ...raw, trace: { ...raw.trace, rig: { ...raw.trace.rig, restOffsets: bones.map(b => b === 'leftLowerLeg' || b === 'leftFoot' ? [0, -0.5, 0] : [0, 0, 0]) } } })
}

describe('kinematic gait measurements', () => {
  it('derives foot extrema, pitch and signed arm lag from a synthetic walk', () => {
    const m = gaitMetrics(synthesizedWalk(0.1))
    expect(m.find(m => m.id === 'gait.heelStrikePitchDeg')?.value).toBeCloseTo(0.2 * DEG, 1)
    expect(m.find(m => m.id === 'gait.toeOffPitchDeg')?.value).toBeCloseTo(-0.2 * DEG, 1)
    expect(m.find(m => m.id === 'gait.chestCounter')?.value).toBeLessThan(-0.9)
    expect(m.find(m => m.id === 'gait.armSwingLagMs')?.value).toBeGreaterThan(80)
    expect(m.find(m => m.id === 'gait.armSwingLagMs')?.value).toBeLessThan(120)
    expect(m.find(m => m.id === 'gait.pelvisTwistDeg')?.value).toBeGreaterThan(5)
    expect(m.find(m => m.id === 'gait.headLeadMs')?.status).toBe('skipped: insufficient-turns')
  })

  it('reads a forearm that trails by 0.3 s at its lag, not at the 0.25 s edge of version 7\'s search', () => {
    const lag = gaitMetrics(synthesizedWalk(0.3)).find(m => m.id === 'gait.armSwingLagMs')?.value
    expect(lag).toBeGreaterThan(280)
    expect(lag).toBeLessThan(320)
  })

  it('finds strikes along the path she travels while her facing is turned away from it', () => {
    // The foot swings fore and aft along her travel (+z), while her root yaw faces 2 rad (about 115 degrees) off it.
    const bones = ['hips', 'leftUpperLeg', 'leftLowerLeg', 'leftFoot'] as const
    const raw = analyticTrace({
      seconds: 25,
      bones,
      scenario: 'walk',
      position: t => [0, 0, 0.4 * t],
      yaw: () => 2,
      world: (b, t) => {
        const sine = Math.sin(2 * Math.PI * t)
        return b === 'hips' ? angleY(0) : angleX((b === 'leftFoot' ? 0.2 : 0.4) * sine)
      },
    })
    const p = prepareTrace({ ...raw, trace: { ...raw.trace, rig: { ...raw.trace.rig, restOffsets: bones.map(b => b === 'leftLowerLeg' || b === 'leftFoot' ? [0, -0.5, 0] : [0, 0, 0]) } } })
    const m = gaitMetrics(p)
    expect(m.find(m => m.id === 'gait.heelStrikePitchDeg')?.value).toBeCloseTo(0.2 * DEG, 1)
    expect(m.find(m => m.id === 'gait.toeOffPitchDeg')?.value).toBeCloseTo(-0.2 * DEG, 1)
  })

  it('applies parent world orientation to trace-axis bind offsets in forward kinematics', () => {
    const raw = analyticTrace({ seconds: 1, bones: ['hips', 'leftFoot'], world: () => angleY(Math.PI / 2) })
    const p = prepareTrace({ ...raw, trace: { ...raw.trace, rig: { ...raw.trace.rig, restOffsets: [[0, 0, 0], [0, 0, 1]] } } })
    const foot = jointPositions(p).leftFoot?.[0]
    expect(foot?.[0]).toBeCloseTo(1, 6)
    expect(foot?.[2]).toBeCloseTo(0, 6)
  })

  it('retains signed head lead values for ten synthetic turn episodes', () => {
    const p = prepareTrace(analyticTrace({ seconds: 42, bones: ['hips', 'head'], scenario: 'walk' }))
    const pulse = (t: number) => Array.from({ length: 10 }, (_, i) => 2 + 4 * i).reduce((s, e) => s + Math.exp(-(((t - e) / 0.15) ** 2)), 0)
    const yawRate = p.yawRate.map((_, i) => pulse(i / 60))
    const head: Vec3[] = yawRate.map((v, i) => [0, v + pulse(i / 60 + 0.2), 0])
    const m = gaitMetrics({ ...p, yawRate, worldVelocity: { ...p.worldVelocity, head } }).find(m => m.id === 'gait.headLeadMs')
    expect(m?.samples.length).toBe(10)
    expect(m?.value).toBeCloseTo(200, 6)
  })
})

describe('gaitSteps', () => {
  it('reads each foot\'s reach along the path she travels, not along her facing', () => {
    // She travels +z at 0.4 L/s while facing a quarter turn off it; the left foot swings 0.3 L fore and aft once a second.
    const p = prepareTrace(analyticTrace({ seconds: 25, bones: ['hips'], scenario: 'walk', position: t => [0, 0, 0.4 * t], yaw: () => Math.PI / 2 }))
    const leftFoot: Vec3[] = p.rootPosition.map((r, i) => [r[0], r[1], r[2] + 0.3 * Math.sin(2 * Math.PI * p.times[i])])
    const foot = gaitSteps(p, { leftFoot }).feet.left
    const heel = foot?.heel ?? []
    expect(heel.length).toBeGreaterThanOrEqual(20)
    for (const [k, i] of heel.slice(1).entries())
      expect((i - heel[k]) / 60).toBeCloseTo(1, 1)
    expect(median(heel.map(i => foot?.reach[i] ?? 0))).toBeCloseTo(0.3, 2)
  })

  it('sets a planted foot\'s peaks apart from its steps', () => {
    // She walks a narrow loop out and back along z, turning without stopping, while the left foot stays at the origin:
    // its reach still rises and falls with each U-turn.
    const lap = 10
    const p = prepareTrace(analyticTrace({ seconds: 25, bones: ['hips'], scenario: 'walk', position: t => [0.5 * Math.sin(2 * Math.PI * t / lap), 0, 2 * Math.cos(2 * Math.PI * t / lap)] }))
    const steps = gaitSteps(p, { leftFoot: p.rootPosition.map((): Vec3 => [0, 0, 0]) })
    expect(steps.walking.every(Boolean)).toBe(true)
    expect(steps.feet.left?.heel).toEqual([])
    expect(steps.feet.left?.toe).toEqual([])
    expect(steps.feet.left?.planted.heel.length).toBeGreaterThan(0)
    expect(steps.feet.left?.planted.toe.length).toBeGreaterThan(0)
  })
})
