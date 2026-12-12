import type { MotionTraceBone } from '@proj-airi/motion-driver-humanoid/motion-trace'
import type { DecodedMotionTrace } from '@proj-airi/qa-tools/t2-3d/read-trace'

import type { WalkLeg, WalkLegKey, WalkLegsStyle, WalkStepKey, WalkSteps } from './fit'

import process from 'node:process'

import { basename } from 'node:path'
import { fileURLToPath } from 'node:url'

import { WALK_LEG_FIT } from '@proj-airi/motion-driver-humanoid/locomotion'
import { analyticTrace, angleX } from '@proj-airi/qa-tools/t2-3d/metrics/test-trace'
import { describe, expect, it } from 'vitest'

import { fitWalkLegsFromCapture } from '../cli/walk-legs'
import { readManifest } from '../reference/manifest'
import { bothLegs, fitWalkLegs, LEG_SIDES, readWalkLegs, readWalkLegsFit, WALK_LEG_KEYS, WALK_STEP_KEYS } from './fit'

const manifestPath = fileURLToPath(new URL('../../../fixtures/motion3d/realism-clips.json', import.meta.url))
const mocapDir = process.env.AIRI_QA_MOCAP_DIR
const DEG = 180 / Math.PI

describe('the gait\'s leg plan', () => {
  it('holds the values of the committed fit', () => {
    const { fit } = readWalkLegsFit()
    expect(WALK_LEG_FIT).toEqual({ reach: fit.reach.value, hangAt: fit.hangAt.value })
  })
})

describe('the committed walk legs fit', () => {
  it('is the fit of the listed styles, one style for each walk clip of the realism manifest', async () => {
    const committed = readWalkLegsFit()
    const manifest = await readManifest(manifestPath)
    const walks = manifest.clips.filter(clip => clip.class === 'walk')
    expect(committed.styles.map(style => style.clip)).toEqual(walks.map(clip => `${clip.dataset}:${basename(clip.file, '.bvh')}`))
    expect({ fit: committed.fit, bands: committed.bands }).toEqual(fitWalkLegs(committed.styles))
  })

  it.runIf(mocapDir)('is what the capture walks read', async () => {
    const committed = readWalkLegsFit()
    const rebuilt = await fitWalkLegsFromCapture(mocapDir ?? '', await readManifest(manifestPath), new AbortController().signal)
    expect(rebuilt.styles.map(style => style.clip)).toEqual(committed.styles.map(style => style.clip))
    for (const [i, style] of rebuilt.styles.entries()) {
      expect(style.strides, style.clip).toBe(committed.styles[i].strides)
      for (const side of LEG_SIDES) {
        for (const key of WALK_LEG_KEYS)
          expect(style[side][key], `${style.clip} ${side} ${key}`).toBeCloseTo(committed.styles[i][side][key], 9)
      }
      for (const key of WALK_STEP_KEYS)
        expect(style.steps[key], `${style.clip} ${key}`).toBeCloseTo(committed.styles[i].steps[key], 9)
    }
    expect(rebuilt.fit).toEqual(committed.fit)
    for (const key of [...WALK_LEG_KEYS, ...WALK_STEP_KEYS]) {
      expect(rebuilt.bands[key].p5, key).toBeCloseTo(committed.bands[key].p5, 9)
      expect(rebuilt.bands[key].p95, key).toBeCloseTo(committed.bands[key].p95, 9)
    }
  }, 300000)
})

describe('fitWalkLegs', () => {
  const leg = (values: Partial<Record<WalkLegKey, number>>): WalkLeg => ({ ...Object.fromEntries(WALK_LEG_KEYS.map(key => [key, 0])) as Record<WalkLegKey, number>, ...values })
  const steps = (stepWidth: number): WalkSteps => ({ ...Object.fromEntries(WALK_STEP_KEYS.map(key => [key, 0])) as Record<WalkStepKey, number>, stepWidth })
  const style = (left: WalkLeg, right = left, stepWidth = 0.2): WalkLegsStyle => ({ clip: 'style', strides: 10, stepRate: 1.5, left, right, steps: steps(stepWidth) })

  it('fits each value as the median of the styles, a style being the mean of its two legs', () => {
    const { fit, bands } = fitWalkLegs([
      style(leg({ reachAtStrike: 0.99, hangAt: 0.68, kneeAtStrike: 4 }), leg({ reachAtStrike: 0.994, hangAt: 0.72, kneeAtStrike: 8 }), 0.1),
      style(leg({ reachAtStrike: 0.999, hangAt: 0.74, kneeAtStrike: 2 }), undefined, 0.3),
      style(leg({ reachAtStrike: 0.98, hangAt: 0.66, kneeAtStrike: 16 })),
    ])
    expect(fit.reach).toEqual({ value: 0.992, p5: 0.981, p95: 0.998 })
    expect(fit.hangAt.value).toBe(0.7)
    expect(bands.kneeAtStrike.p50).toBeCloseTo(6, 9)
    expect(bands.kneeAtStrike.p5).toBeCloseTo(2.4, 9)
    expect(bands.kneeAtStrike.p95).toBeCloseTo(15, 9)
    expect(bands.stepWidth.p50).toBeCloseTo(0.2, 9)
  })
})

describe('readWalkLegs', () => {
  const BONES = ['hips', 'spine', 'chest', 'neck', 'head', 'leftUpperLeg', 'leftLowerLeg', 'leftFoot', 'leftToes', 'rightUpperLeg', 'rightLowerLeg', 'rightFoot', 'rightToes'] as const satisfies readonly MotionTraceBone[]
  const THIGH = 0.4
  const KNEE_AT_STRIKE = 0.1
  const KNEE_SWING = 0.9
  const FOOT = 0.3
  /** The left foot strikes at 0.25 s of each second and the right half a stride after it. */
  const strike = (side: 'left' | 'right') => side === 'left' ? 0.25 : 0.75
  const sideOf = (bone: string) => bone.startsWith('left') ? 'left' : 'right'
  /** The thigh's angle forward of straight down: furthest forward at the foot's own strike. */
  const thigh = (side: 'left' | 'right', t: number) => THIGH * Math.cos(2 * Math.PI * (t - strike(side)))
  /** The knee's bend: least at the strike and most half a stride later. */
  const knee = (side: 'left' | 'right', t: number) => KNEE_AT_STRIKE + (KNEE_SWING - KNEE_AT_STRIKE) * (1 - Math.cos(2 * Math.PI * (t - strike(side)))) / 2
  /** The foot's angle to the floor: toe-up at the strike and toe-down half a stride later. */
  const foot = (side: 'left' | 'right', t: number) => FOOT * Math.cos(2 * Math.PI * (t - strike(side)))

  /**
   * A walk of one stride a second at 0.8 leg lengths a second on legs of two segments of 0.5, the leg joints 0.2 apart
   * and the base of the toes 0.2 ahead of the ankle.
   */
  function walk(): DecodedMotionTrace {
    const raw = analyticTrace({
      seconds: 25,
      bones: BONES,
      scenario: 'walk',
      position: t => [0, 0, 0.8 * t],
      world: (b, t) => {
        const side = sideOf(b)
        if (b.endsWith('UpperLeg'))
          return angleX(-thigh(side, t))
        if (b.endsWith('LowerLeg'))
          return angleX(-thigh(side, t) + knee(side, t))
        return angleX(b.endsWith('Foot') || b.endsWith('Toes') ? -foot(side, t) : 0)
      },
    })
    const restOffset = (b: typeof BONES[number]): [number, number, number] => {
      if (b.endsWith('UpperLeg'))
        return [b.startsWith('left') ? 0.1 : -0.1, 0, 0]
      if (b.endsWith('LowerLeg') || b.endsWith('Foot'))
        return [0, -0.5, 0]
      return b.endsWith('Toes') ? [0, 0, 0.2] : [0, 0, 0]
    }
    return { ...raw, trace: { ...raw.trace, rig: { ...raw.trace.rig, restOffsets: BONES.map(restOffset) } } }
  }

  it('reads each leg from its joints\' places: the knee, the reach, the thigh and the foot through the stride', () => {
    const { strides, stepRate, legs, steps } = readWalkLegs(walk())
    if (!legs || !steps)
      throw new Error('the walk was not read')
    expect(strides).toBeGreaterThan(15)
    expect(stepRate).toBeCloseTo(2, 2)
    // The foot stands at its flat angle while the stride is between 0.2 and 0.36, about 0.28 of it.
    const flat = FOOT * Math.cos(2 * Math.PI * 0.28)
    for (const side of LEG_SIDES) {
      const leg = legs[side]
      expect(leg.kneeAtStrike, side).toBeCloseTo(KNEE_AT_STRIKE * DEG, 0)
      expect(leg.reachAtStrike, side).toBeCloseTo(Math.cos(KNEE_AT_STRIKE / 2), 3)
      expect(leg.kneeSwing, side).toBeCloseTo(KNEE_SWING * DEG, 0)
      expect(leg.kneeAtOtherStrike, side).toBeCloseTo(KNEE_SWING * DEG, 0)
      expect(leg.hipSwing, side).toBeCloseTo(2 * THIGH * DEG, 0)
      expect(leg.footAtStrike, side).toBeCloseTo((FOOT - flat) * DEG, 0)
      expect(leg.footHang, side).toBeCloseTo((-FOOT - flat) * DEG, 0)
      expect(leg.hangAt, side).toBeCloseTo(0.5, 1)
      expect(leg.levelAt, side).toBeCloseTo(0.72, 1)
    }
    expect(bothLegs(legs, 'kneeAtStrike')).toBeCloseTo((legs.left.kneeAtStrike + legs.right.kneeAtStrike) / 2, 9)
    expect(steps.stepLength).toBeCloseTo(0.4, 2)
    expect(steps.stepWidth).toBeCloseTo(0.2, 3)
    expect(steps.stepWidthInHips).toBeCloseTo(1, 3)
    expect(steps.strideTimeChange).toBeCloseTo(0, 2)
    expect(steps.strideLengthChange).toBeCloseTo(0, 2)
  })

  it('reads nothing from a trace without a walking span of four strides', () => {
    const { strides, stepRate, legs, steps } = readWalkLegs(analyticTrace({ seconds: 5, bones: BONES, scenario: 'walk' }))
    expect({ strides, stepRate, legs, steps }).toEqual({ strides: 0, stepRate: null, legs: null, steps: null })
  })
})
