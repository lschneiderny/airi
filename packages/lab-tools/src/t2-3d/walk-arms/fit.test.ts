import type { MotionTraceBone } from '@proj-airi/motion-driver-humanoid/motion-trace'
import type { DecodedMotionTrace } from '@proj-airi/qa-tools/t2-3d/read-trace'

import type { ArmSwing, WalkArmSeries, WalkArmsStyle } from './fit'

import process from 'node:process'

import { basename } from 'node:path'
import { fileURLToPath } from 'node:url'

import { WALK_ARM_FIT } from '@proj-airi/motion-driver-humanoid/locomotion'
import { analyticTrace, angleX, angleY } from '@proj-airi/qa-tools/t2-3d/metrics/test-trace'
import { describe, expect, it } from 'vitest'

import { fitWalkArmsFromCapture } from '../cli/walk-arms'
import { readManifest } from '../reference/manifest'
import { ARM_SIDES, ARM_SWING_KEYS, armStatistic, bothArms, fitWalkArms, readWalkArms, readWalkArmsFit, WALK_ARM_SERIES } from './fit'

const manifestPath = fileURLToPath(new URL('../../../fixtures/motion3d/realism-clips.json', import.meta.url))
const mocapDir = process.env.AIRI_QA_MOCAP_DIR
const DEG = 180 / Math.PI

describe('the gait\'s arm swing', () => {
  it('holds the values of the committed fit', () => {
    const { fit } = readWalkArmsFit()
    expect(WALK_ARM_FIT).toEqual({ swing: fit.swing.value, elbow: fit.elbow.value, clavicle: fit.clavicle.value, elbowLag: fit.elbowLag.value })
  })
})

describe('the committed walk arms fit', () => {
  it('is the fit of the listed styles, one style for each walk clip of the realism manifest', async () => {
    const committed = readWalkArmsFit()
    const manifest = await readManifest(manifestPath)
    const walks = manifest.clips.filter(clip => clip.class === 'walk')
    expect(committed.styles.map(style => style.clip)).toEqual(walks.map(clip => `${clip.dataset}:${basename(clip.file, '.bvh')}`))
    expect({ fit: committed.fit, bands: committed.bands }).toEqual(fitWalkArms(committed.styles))
  })

  it.runIf(mocapDir)('is what the capture walks read', async () => {
    const committed = readWalkArmsFit()
    const rebuilt = await fitWalkArmsFromCapture(mocapDir ?? '', await readManifest(manifestPath), new AbortController().signal)
    expect(rebuilt.styles.map(style => style.clip)).toEqual(committed.styles.map(style => style.clip))
    for (const [i, style] of rebuilt.styles.entries()) {
      expect(style.strides, style.clip).toBe(committed.styles[i].strides)
      for (const side of ARM_SIDES) {
        expect(style[side].elbowLag, `${style.clip} ${side} elbow lag`).toBeCloseTo(committed.styles[i][side].elbowLag, 9)
        expect(style[side].forearmLagMs, `${style.clip} ${side} forearm lag`).toBeCloseTo(committed.styles[i][side].forearmLagMs, 9)
        for (const series of WALK_ARM_SERIES) {
          for (const key of ARM_SWING_KEYS)
            expect(style[side].series[series][key] ?? Number.NaN, `${style.clip} ${side} ${series} ${key}`).toBeCloseTo(committed.styles[i][side].series[series][key] ?? Number.NaN, 9)
        }
      }
    }
    expect(rebuilt.fit).toEqual(committed.fit)
    for (const series of WALK_ARM_SERIES) {
      expect(rebuilt.bands[series].range.p25, series).toBeCloseTo(committed.bands[series].range.p25, 9)
      expect(rebuilt.bands[series].range.p75, series).toBeCloseTo(committed.bands[series].range.p75, 9)
    }
    expect(rebuilt.bands.forearmLagMs).toEqual(committed.bands.forearmLagMs)
  }, 300000)
})

describe('fitWalkArms', () => {
  const still: ArmSwing = { mean: 0, front: 0, back: 0, stride: 0, step: 0, change: null, speed: 0 }
  const swing = (range: number): ArmSwing => ({ mean: 1, front: 0.6 * range, back: 0.4 * range, stride: range / 2, step: 0, change: 0.1, speed: range })
  const side = (flex: number, elbow: number, elbowLag: number, forearmLagMs = 20) => ({
    series: { ...Object.fromEntries(WALK_ARM_SERIES.map(series => [series, still])) as Record<WalkArmSeries, ArmSwing>, flex: swing(flex), elbow: swing(elbow), clavicle: swing(flex / 10) },
    elbowLag,
    forearmLagMs,
    forearmLagR: 0.9,
  })
  const style = (left: ReturnType<typeof side>, right = left): WalkArmsStyle => ({ clip: 'style', strides: 10, stepRate: 1.5, left, right })

  it('fits each size as the median of the styles, a style being the mean of its two arms', () => {
    const { fit, bands } = fitWalkArms([style(side(10, 8, 0.02), side(14, 12, 0.02)), style(side(40, 60, 0.04)), style(side(4, 2, 0.06))])
    expect(fit.swing).toEqual({ value: 12, p5: 4.8, p95: 37.2 })
    expect(fit.elbow.value).toBe(10)
    expect(fit.clavicle.value).toBe(1.2)
    expect(bands.flex.range.p50).toBeCloseTo(12, 9)
    expect(bands.flex.range.p25).toBeCloseTo(8, 9)
    expect(bands.flex.range.p75).toBeCloseTo(26, 9)
    expect(bands.flex.frontShare.p50).toBeCloseTo(0.6, 9)
    expect(bands.forearmLagMs.p50).toBeCloseTo(20, 9)
  })

  it('fits the elbow\'s lag as the mean direction of the styles\' lags around the stride', () => {
    // 0.45, 0.55 and 0.5 stride around the half stride, not a mean of 0.17; the second style's arms straddle it.
    const { fit } = fitWalkArms([style(side(10, 8, 0.45)), style(side(10, 8, -0.4), side(10, 8, -0.5)), style(side(10, 8, 0.5))])
    expect(Math.abs(fit.elbowLag.value)).toBe(0.5)
    expect(fit.elbowLag.agreement).toBeGreaterThan(0.96)
  })
})

describe('readWalkArms', () => {
  interface Arms {
    /** The upper arm's swing each way, radians, as a share of `swing` in each stride from its own side's heel strike. */
    readonly size?: (stride: number) => number
    /** The upper arm's mean angle forward of straight down, radians. */
    readonly carry?: number
  }
  const SWING = 0.2
  const BEND = 0.3
  const ELBOW_LAG = 0.05
  const CLAVICLE = 0.03
  const BONES = ['hips', 'spine', 'chest', 'neck', 'head', 'leftShoulder', 'leftUpperArm', 'leftLowerArm', 'leftHand', 'rightShoulder', 'rightUpperArm', 'rightLowerArm', 'rightHand', 'leftUpperLeg', 'leftLowerLeg', 'leftFoot', 'rightUpperLeg', 'rightLowerLeg', 'rightFoot'] as const satisfies readonly MotionTraceBone[]
  /** The left foot strikes at 0.25 s of each second, and the right `RIGHT_STRIKE` after it: not half a stride. */
  const RIGHT_STRIKE = 0.6
  const strike = (sigma: number) => sigma > 0 ? 0.25 : 0.25 + RIGHT_STRIKE
  /** Each arm is furthest forward half a stride after the left foot's strike or before it, whatever the right foot does. */
  const forward = (sigma: number, t: number) => Math.cos(2 * Math.PI * (t - (sigma > 0 ? 0.75 : 0.25)))
  const flex = (sigma: number, t: number, arms: Arms) => (arms.carry ?? 0) + SWING * (arms.size?.(Math.floor(t - strike(sigma))) ?? 1) * forward(sigma, t)
  const bend = (sigma: number, t: number) => BEND / 2 * (1 + forward(sigma, t - ELBOW_LAG))
  const clavicle = (sigma: number, t: number) => CLAVICLE * forward(sigma, t)
  /** The wrist's place forward of the hips, leg lengths: the shoulder joint, 0.2 out on a clavicle that turns, then the arm. */
  const wrist = (sigma: number, t: number, arms: Arms) => 0.2 * Math.sin(clavicle(sigma, t)) + 0.3 * Math.sin(flex(sigma, t, arms)) + 0.25 * Math.sin(flex(sigma, t, arms) + bend(sigma, t))

  /**
   * A walk of one stride a second at 0.8 leg lengths a second, with a chest that does not turn. Each upper arm, 0.3 leg
   * lengths long, swings `SWING` each way; each elbow bends from straight to `BEND` and is most bent `ELBOW_LAG` of a
   * stride after its upper arm is furthest forward; each clavicle turns `CLAVICLE` each way with its arm.
   */
  function walk(arms: Arms = {}, hz = 60): DecodedMotionTrace {
    const raw = analyticTrace({
      seconds: 25,
      hz,
      bones: BONES,
      scenario: 'walk',
      position: t => [0, 0, 0.8 * t],
      world: (b, t) => {
        const sigma = b.startsWith('left') ? 1 : -1
        if (b.endsWith('Leg'))
          return angleX(-0.4 * Math.sin(2 * Math.PI * (t - strike(sigma) + 0.25)))
        if (b.endsWith('Shoulder'))
          return angleY(-sigma * clavicle(sigma, t))
        if (b.endsWith('UpperArm'))
          return angleX(-flex(sigma, t, arms))
        return angleX(b.endsWith('Arm') || b.endsWith('Hand') ? -flex(sigma, t, arms) - bend(sigma, t) : 0)
      },
    })
    const restOffset = (b: typeof BONES[number]): [number, number, number] => {
      if (b.endsWith('UpperArm'))
        return [b.startsWith('left') ? 0.2 : -0.2, 0, 0]
      if (b.endsWith('LowerArm'))
        return [0, -0.3, 0]
      if (b.endsWith('Hand'))
        return [0, -0.25, 0]
      return b.endsWith('LowerLeg') || b.endsWith('Foot') ? [0, -0.5, 0] : b === 'chest' ? [0, 0.5, 0] : [0, 0, 0]
    }
    return { ...raw, trace: { ...raw.trace, rig: { ...raw.trace.rig, restOffsets: BONES.map(restOffset) } } }
  }
  /** The two arms of a walk that was read. */
  function armsOf(input: DecodedMotionTrace) {
    const reading = readWalkArms(input)
    if (!reading.sides)
      throw new Error('the walk was not read')
    return { ...reading, sides: reading.sides }
  }
  const rangeOf = (read: (t: number) => number) => {
    const values = Array.from({ length: 1000 }, (_, k) => read(k / 1000))
    return Math.max(...values) - Math.min(...values)
  }

  it('reads each arm against the chest: the swing, the elbow\'s bend and its lag, and the clavicle\'s turn', () => {
    const { strides, stepRate, sides, forearmLag } = armsOf(walk({ carry: 0.1 }))
    expect(strides).toBeGreaterThan(15)
    expect(stepRate).toBeCloseTo(2, 2)
    for (const side of ARM_SIDES) {
      const arm = sides[side]
      expect(armStatistic(arm, 'flex', 'range'), side).toBeCloseTo(2 * SWING * DEG, 2)
      expect(arm.series.flex.mean, side).toBeCloseTo(0.1 * DEG, 2)
      expect(armStatistic(arm, 'flex', 'frontShare'), side).toBeCloseTo(0.5, 3)
      expect(arm.series.flex.stride, side).toBeCloseTo(SWING * DEG, 2)
      expect(arm.series.flex.step, side).toBeCloseTo(0, 2)
      expect(arm.series.flex.change, side).toBeCloseTo(0, 3)
      // A sinusoid of one cycle a second: its rate of change is 2 pi times its amplitude, over the square root of two.
      expect(arm.series.flex.speed, side).toBeCloseTo(2 * Math.PI * SWING * DEG / Math.sqrt(2), 0)
      expect(armStatistic(arm, 'elbow', 'range'), side).toBeCloseTo(BEND * DEG, 2)
      expect(arm.series.elbow.mean, side).toBeCloseTo(BEND / 2 * DEG, 2)
      expect(arm.elbowLag, side).toBeCloseTo(ELBOW_LAG, 3)
      expect(armStatistic(arm, 'clavicle', 'range'), side).toBeCloseTo(2 * CLAVICLE * DEG, 2)
      expect(armStatistic(arm, 'abduct', 'range'), side).toBeCloseTo(0, 2)
      // The chest does not move against the world, so the upper arm reads the same in both.
      expect(armStatistic(arm, 'upperFore', 'range'), side).toBeCloseTo(2 * SWING * DEG, 2)
      expect(arm.series.upperFore.mean, side).toBeCloseTo(0.1 * DEG, 2)
    }
    // The forearm's swing in the world peaks after the upper arm's, by the elbow's bend behind it.
    expect(forearmLag.left?.lagMs).toBeGreaterThan(0)
    expect(forearmLag.left?.r).toBeGreaterThan(0.9)
  })

  it('reads the wrist\'s path from the shoulder in arm lengths, and in space in leg lengths', () => {
    const { sides } = armsOf(walk())
    for (const [side, sigma] of [['left', 1], ['right', -1]] as const) {
      const arm = sides[side]
      const fore = (t: number) => (0.3 * Math.sin(flex(sigma, t, {})) + 0.25 * Math.sin(flex(sigma, t, {}) + bend(sigma, t))) / 0.55
      const rise = (t: number) => -(0.3 * Math.cos(flex(sigma, t, {})) + 0.25 * Math.cos(flex(sigma, t, {}) + bend(sigma, t))) / 0.55
      expect(armStatistic(arm, 'handFore', 'range'), side).toBeCloseTo(rangeOf(fore), 2)
      expect(armStatistic(arm, 'handRise', 'range'), side).toBeCloseTo(rangeOf(rise), 2)
      expect(arm.series.handRise.mean, side).toBeLessThan(-0.9)
      expect(armStatistic(arm, 'handSide', 'range'), side).toBeCloseTo(0, 2)
      // The hips move at one speed, so the wrist's place about the average progress is its place ahead of the hips.
      expect(armStatistic(arm, 'handInSpace', 'range'), side).toBeCloseTo(rangeOf(t => wrist(sigma, t, {})), 2)
    }
    expect(bothArms(sides, 'handFore', 'range')).toBeCloseTo(rangeOf(t => (0.3 * Math.sin(flex(1, t, {})) + 0.25 * Math.sin(flex(1, t, {}) + bend(1, t))) / 0.55), 2)
  })

  it('reads how much the swing\'s size changes from stride to stride', () => {
    // Strides of 1.2 and 0.8 of the swing in turn: each stride's size is 0.4 from the last, over a mean of 1.
    const { sides } = armsOf(walk({ size: stride => stride % 2 ? 1.2 : 0.8 }))
    // Each arm's size steps at its own side's heel strike, and the right foot strikes 0.6 of a stride after the left.
    // The frame on a strike falls in either stride, so the reading is coarse.
    for (const side of ARM_SIDES) {
      expect(sides[side].series.flex.change, side).toBeCloseTo(0.4 / Math.sqrt(2), 1)
      expect(armStatistic(sides[side], 'flex', 'range'), side).toBeCloseTo(2 * SWING * DEG, 1)
    }
  })

  it('reads nothing from a trace that is not recorded at 60 Hz', () => {
    expect(readWalkArms(walk({}, 30)).sides).toBeNull()
  })

  it('reads nothing from a trace without a walking span of four strides', () => {
    const { strides, stepRate, sides } = readWalkArms(analyticTrace({ seconds: 5, bones: BONES, scenario: 'walk' }))
    expect({ strides, stepRate, sides }).toEqual({ strides: 0, stepRate: null, sides: null })
  })
})
