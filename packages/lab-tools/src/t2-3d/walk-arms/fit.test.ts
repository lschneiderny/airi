import type { MotionTraceBone } from '@proj-airi/motion-driver-humanoid/motion-trace'
import type { Quat } from '@proj-airi/qa-tools/t2-3d/metrics/types'
import type { DecodedMotionTrace } from '@proj-airi/qa-tools/t2-3d/read-trace'

import type { ArmSwing, WalkArmSeries, WalkArmsStyle } from './fit'

import process from 'node:process'

import { basename } from 'node:path'
import { fileURLToPath } from 'node:url'

import { WALK_ARM_FIT } from '@proj-airi/motion-driver-humanoid/locomotion'
import { multiply } from '@proj-airi/qa-tools/t2-3d/metrics/math'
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
    expect(WALK_ARM_FIT).toEqual({
      swing: fit.swing.value,
      elbow: fit.elbow.value,
      clavicle: fit.clavicle.value,
      elbowLag: fit.elbowLag.value,
      elbowSecondInStep: fit.elbowSecondInStep.value,
      elbowSecondLate: fit.elbowSecondLate.value,
      clavicleRise: fit.clavicleRise.value,
      clavicleRiseLag: fit.clavicleRiseLag.value,
      counter: fit.counter.value,
    })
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
        for (const part of ['inStep', 'late'] as const)
          expect(style[side].elbowSecond?.[part] ?? Number.NaN, `${style.clip} ${side} elbow second ${part}`).toBeCloseTo(committed.styles[i][side].elbowSecond?.[part] ?? Number.NaN, 9)
        expect(style[side].riseLag, `${style.clip} ${side} rise lag`).toBeCloseTo(committed.styles[i][side].riseLag, 9)
        expect(style[side].counter ?? Number.NaN, `${style.clip} ${side} counter`).toBeCloseTo(committed.styles[i][side].counter ?? Number.NaN, 9)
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
  const still: ArmSwing = { mean: 0, front: 0, back: 0, stride: 0, step: 0, change: null, speed: 0, repeat: 0, residual: 0, smooth: 0 }
  const swing = (range: number, second = 0): ArmSwing => ({ mean: 1, front: 0.6 * range, back: 0.4 * range, stride: range / 2, step: second * range / 2, change: 0.1, speed: range, repeat: range, residual: 0, smooth: range })
  const side = (flex: number, elbow: number, elbowLag: number, shape: { second?: { inStep: number, late: number } | null, riseLag?: number, counter?: number | null } = {}) => ({
    series: { ...Object.fromEntries(WALK_ARM_SERIES.map(series => [series, still])) as Record<WalkArmSeries, ArmSwing>, flex: swing(flex), elbow: swing(elbow), clavicle: swing(flex / 10), clavicleRise: swing(flex / 5) },
    elbowLag,
    elbowSecond: shape.second === undefined ? { inStep: 0, late: 0 } : shape.second,
    riseLag: shape.riseLag ?? 0,
    counter: shape.counter === undefined ? 0.5 : shape.counter,
    forearmLagMs: 20,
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

  it('fits the elbow\'s form and the clavicle\'s rise: each part of the second sinusoid and each size by the median', () => {
    // Styles whose second sinusoids peak apart share less of one than their sizes: the late parts' median is 0, not 0.4.
    const { fit } = fitWalkArms([
      style(side(10, 8, 0, { second: { inStep: 0.3, late: 0.4 }, riseLag: 0.1, counter: 0.4 })),
      style(side(10, 8, 0, { second: { inStep: 0.1, late: -0.4 }, riseLag: 0.2, counter: null })),
      style(side(20, 8, 0, { second: { inStep: 0.1, late: 0.1 }, riseLag: 0.3, counter: 0.8 }), side(20, 8, 0, { second: { inStep: 0.3, late: -0.1 }, riseLag: 0.3, counter: 1 })),
      // An elbow that does not bend reads no second sinusoid and has no vote.
      style(side(10, 0, 0, { second: null, riseLag: 0.2, counter: null })),
    ])
    expect(fit.elbowSecondInStep.value).toBeCloseTo(0.2, 9)
    expect(fit.elbowSecondLate.value).toBeCloseTo(0, 9)
    expect(fit.clavicleRise.value).toBe(2)
    expect(fit.clavicleRiseLag.value).toBeCloseTo(0.2, 2)
    // The style whose chest does not pitch reads no share and has no vote.
    expect(fit.counter.value).toBeCloseTo(0.65, 9)
  })
})

describe('readWalkArms', () => {
  interface Arms {
    /** The upper arm's swing each way, radians, as a share of `swing` in each stride from its own side's heel strike. */
    readonly size?: (stride: number) => number
    /** The upper arm's mean angle forward of straight down, radians. */
    readonly carry?: number
    /** The elbow's sinusoid twice a stride: its size over the sinusoid once a stride, and how far it peaks after it, strides. */
    readonly second?: { readonly size: number, readonly lag: number }
    /** The clavicle's turn up and down each way, radians, and how far it trails the upper arm's swing, strides. */
    readonly rise?: { readonly size: number, readonly lag: number }
    /** The chest's pitch forward twice a stride each way, radians, and the share of it the upper arm takes out. */
    readonly nod?: { readonly size: number, readonly counter: number }
  }
  const angleZ = (a: number): Quat => [0, 0, Math.sin(a / 2), Math.cos(a / 2)]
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
  const nod = (t: number, arms: Arms) => (arms.nod?.size ?? 0) * Math.cos(4 * Math.PI * t)
  /** The upper arm's flexion against the chest: its swing, and the share of the chest's nod it takes out. */
  const flex = (sigma: number, t: number, arms: Arms) => (arms.carry ?? 0) + SWING * (arms.size?.(Math.floor(t - strike(sigma))) ?? 1) * forward(sigma, t) + (arms.nod?.counter ?? 0) * nod(t, arms)
  const bend = (sigma: number, t: number, arms: Arms = {}) => {
    const second = arms.second ? arms.second.size * (1 + Math.cos(2 * Math.acos(forward(sigma, t - ELBOW_LAG - arms.second.lag)))) : 0
    return BEND / 2 * (1 + forward(sigma, t - ELBOW_LAG) + second)
  }
  const clavicle = (sigma: number, t: number) => CLAVICLE * forward(sigma, t)
  const rise = (sigma: number, t: number, arms: Arms) => arms.rise ? arms.rise.size * forward(sigma, t - arms.rise.lag) : 0
  /** The wrist's place forward of the hips, leg lengths: the shoulder joint, 0.2 out on a clavicle that turns, then the arm. */
  const wrist = (sigma: number, t: number, arms: Arms) => 0.2 * Math.sin(clavicle(sigma, t)) + 0.3 * Math.sin(flex(sigma, t, arms)) + 0.25 * Math.sin(flex(sigma, t, arms) + bend(sigma, t))

  /**
   * A walk of one stride a second at 0.8 leg lengths a second, with a chest that does not turn and pitches only by
   * `nod`. Each upper arm, 0.3 leg lengths long, swings `SWING` each way against the chest; each elbow bends from
   * straight to `BEND` and is most bent `ELBOW_LAG` of a stride after its upper arm is furthest forward; each clavicle
   * turns `CLAVICLE` each way forward with its arm, and up by `rise`.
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
        // A chest that pitches forward carries the arm back in the world by its pitch.
        const upper = nod(t, arms) - flex(sigma, t, arms)
        if (b === 'chest')
          return angleX(nod(t, arms))
        if (b.endsWith('Shoulder'))
          return multiply(angleX(nod(t, arms)), multiply(angleY(-sigma * clavicle(sigma, t)), angleZ(sigma * rise(sigma, t, arms))))
        if (b.endsWith('UpperArm'))
          return angleX(upper)
        return angleX(b.endsWith('Arm') || b.endsWith('Hand') ? upper - bend(sigma, t, arms) : 0)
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
      // One sinusoid a stride that repeats: the mean stride holds all of its speed and has no more shape than a smooth swing.
      expect(armStatistic(arm, 'flex', 'shape'), side).toBeCloseTo(1, 2)
      expect(armStatistic(arm, 'flex', 'stray'), side).toBeLessThan(0.05)
      expect(armStatistic(arm, 'flex', 'second'), side).toBeCloseTo(0, 2)
      expect(arm.counter, side).toBeNull()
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

  it('reads the elbow\'s second sinusoid, the clavicle\'s rise, and the share of the chest\'s nod the upper arm takes out', () => {
    const { sides } = armsOf(walk({ second: { size: 0.3, lag: -0.03 }, rise: { size: 0.02, lag: 0.04 }, nod: { size: 0.05, counter: 0.6 } }))
    for (const side of ARM_SIDES) {
      const arm = sides[side]
      expect(armStatistic(arm, 'elbow', 'second'), side).toBeCloseTo(0.3, 2)
      // A sinusoid of 0.3 that peaks 0.03 of a stride early, as its part in step and its part an eighth of a stride late.
      expect(arm.elbowSecond?.inStep, side).toBeCloseTo(0.3 * Math.cos(4 * Math.PI * -0.03), 2)
      expect(arm.elbowSecond?.late, side).toBeCloseTo(0.3 * Math.sin(4 * Math.PI * -0.03), 2)
      expect(arm.elbowLag, side).toBeCloseTo(ELBOW_LAG, 3)
      // Two sinusoids hold more speed than one of the same range.
      expect(armStatistic(arm, 'elbow', 'shape'), side).toBeGreaterThan(1.02)
      expect(armStatistic(arm, 'clavicleRise', 'range'), side).toBeCloseTo(2 * 0.02 * DEG, 2)
      expect(arm.riseLag, side).toBeCloseTo(0.04, 3)
      expect(armStatistic(arm, 'chestFore', 'range'), side).toBeCloseTo(2 * 0.05 * DEG, 1)
      expect(arm.counter, side).toBeCloseTo(0.6, 2)
    }
  })

  it('reads how much the swing\'s size changes from stride to stride', () => {
    // Strides of 1.2 and 0.8 of the swing in turn: each stride's size is 0.4 from the last, over a mean of 1.
    const { sides } = armsOf(walk({ size: stride => stride % 2 ? 1.2 : 0.8 }))
    // Each arm's size steps at its own side's heel strike, and the right foot strikes 0.6 of a stride after the left.
    // The frame on a strike falls in either stride, so the reading is coarse.
    for (const side of ARM_SIDES) {
      // The mean stride does not hold the change: what is left of each stride is 0.2 of the swing and the step in size
      // at each strike, and neither repeats.
      expect(armStatistic(sides[side], 'flex', 'stray'), side).toBeGreaterThan(0.2)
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
