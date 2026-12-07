import type { Quat } from '@proj-airi/qa-tools/t2-3d/metrics/types'
import type { DecodedMotionTrace } from '@proj-airi/qa-tools/t2-3d/read-trace'

import process from 'node:process'

import { basename } from 'node:path'
import { fileURLToPath } from 'node:url'

import { WALK_PITCH_FIT } from '@proj-airi/motion-driver-humanoid/locomotion'
import { multiply } from '@proj-airi/qa-tools/t2-3d/metrics/math'
import { analyticTrace, angleX, angleY } from '@proj-airi/qa-tools/t2-3d/metrics/test-trace'
import { describe, expect, it } from 'vitest'

import { fitWalkPitchFromCapture } from '../cli/walk-pitch'
import { readManifest } from '../reference/manifest'
import { readWalkHeadBands } from '../reports/walk-head'
import { fitWalkPitch, readWalkPitch, readWalkPitchFit, WALK_PITCH_PARTS } from './fit'

const manifestPath = fileURLToPath(new URL('../../../fixtures/motion3d/realism-clips.json', import.meta.url))
const mocapDir = process.env.AIRI_QA_MOCAP_DIR
const rad = Math.PI / 180

describe('the gait\'s pitch with each step', () => {
  it('holds the values of the committed fit', () => {
    const { fit } = readWalkPitchFit()
    expect(WALK_PITCH_FIT).toEqual(Object.fromEntries(WALK_PITCH_PARTS.map(part => [part, { degrees: fit[part].degrees.value, lag: fit[part].lag.value }])))
  })
})

describe('the committed walk pitch fit', () => {
  it('is the fit of the listed styles, one style for each walk clip of the realism manifest', async () => {
    const committed = readWalkPitchFit()
    const manifest = await readManifest(manifestPath)
    const walks = manifest.clips.filter(clip => clip.class === 'walk')
    expect(committed.styles.map(style => style.clip)).toEqual(walks.map(clip => `${clip.dataset}:${basename(clip.file, '.bvh')}`))
    expect(committed.fit).toEqual(fitWalkPitch(committed.styles))
  })

  it('holds for each style\'s head the pitch that walk-form\'s head line judges', () => {
    const bands = readWalkHeadBands()
    for (const [i, style] of readWalkPitchFit().styles.entries())
      expect(style.parts.headInWorld.degrees, style.clip).toBeCloseTo(bands.styles[i].values.pitchDeg, 9)
  })

  it.runIf(mocapDir)('is what the capture walks read', async () => {
    const committed = readWalkPitchFit()
    const rebuilt = await fitWalkPitchFromCapture(mocapDir ?? '', await readManifest(manifestPath), new AbortController().signal)
    expect(rebuilt.styles.map(style => style.clip)).toEqual(committed.styles.map(style => style.clip))
    for (const [i, style] of rebuilt.styles.entries()) {
      expect(style.strides, style.clip).toBe(committed.styles[i].strides)
      for (const part of WALK_PITCH_PARTS) {
        expect(style.parts[part].degrees, `${style.clip} ${part}`).toBeCloseTo(committed.styles[i].parts[part].degrees, 9)
        expect(style.parts[part].lag, `${style.clip} ${part}`).toBeCloseTo(committed.styles[i].parts[part].lag, 9)
      }
    }
    expect(rebuilt.fit).toEqual(committed.fit)
  }, 300000)
})

describe('fitWalkPitch', () => {
  const style = (degrees: number, lag: number) => ({ clip: 'style', strides: 10, stepRate: 1.5, parts: Object.fromEntries(WALK_PITCH_PARTS.map(part => [part, { degrees, lag }])) as Record<typeof WALK_PITCH_PARTS[number], { degrees: number, lag: number }> })

  it('takes the median size, and the mean direction of lags that lie across the half step', () => {
    const { lower } = fitWalkPitch([style(1, 0.45), style(2, -0.45), style(9, 0.5)])
    expect(lower.degrees).toEqual({ value: 2, p5: 1.1, p95: 8.3 })
    // 0.45, 0.55 and 0.5 step around the half step, not a mean of 0.17.
    expect(Math.abs(lower.lag.value)).toBe(0.5)
    expect(lower.lag.p95 - lower.lag.p5).toBeCloseTo(0.09, 9)
    expect(lower.lag.agreement).toBeGreaterThan(0.96)
  })

  it('reports no agreement for lags spread evenly around the step', () => {
    expect(fitWalkPitch([style(1, 0), style(1, 0.25), style(1, 0.5), style(1, -0.25)]).lower.lag.agreement).toBe(0)
  })
})

describe('readWalkPitch', () => {
  /**
   * A walk of one stride a second whose left foot reaches furthest ahead at 0.25 s of each stride, so a step's phase is
   * whole at 0.25 s and every half second after. The lower trunk pitches 2 degrees 0.1 step after that, the mid trunk
   * 1 degree 0.2 step before it against the lower, and the links above hold still against theirs.
   */
  function walk(scoredFrom: number, head?: (t: number) => Quat): DecodedMotionTrace {
    const bones = ['hips', 'spine', 'chest', 'upperChest', 'neck', 'head', 'leftShoulder', 'leftUpperArm', 'leftLowerArm', 'leftHand', 'rightShoulder', 'rightUpperArm', 'rightLowerArm', 'rightHand', 'leftUpperLeg', 'leftLowerLeg', 'leftFoot'] as const
    const step = (t: number, lag: number) => Math.cos(2 * Math.PI * (2 * (t - 0.25) - lag))
    const raw = analyticTrace({
      seconds: 25,
      bones,
      scenario: 'walk',
      position: t => [0, 0, 0.4 * t],
      world: (b, t) => {
        const lower = 2 * rad * step(t, 0.1)
        if (b === 'hips' || b.endsWith('Foot'))
          return angleX(0)
        if (b.endsWith('Leg'))
          return angleX(-0.4 * Math.sin(2 * Math.PI * t))
        if (b === 'head' && head)
          return head(t)
        return b === 'spine' ? angleX(lower) : multiply(angleX(lower), angleX(1 * rad * step(t, -0.2)))
      },
    })
    return { ...raw, trace: { ...raw.trace, scoredFrom, rig: { ...raw.trace.rig, restOffsets: bones.map(b => b === 'leftLowerLeg' || b === 'leftFoot' ? [0, -0.5, 0] : [0, 0, 0.1]) } } }
  }

  it('reads each link\'s size and lag against the link below, and the head as it faces the world', () => {
    const { strides, stepRate, parts } = readWalkPitch(walk(0))
    expect(strides).toBeGreaterThan(15)
    expect(stepRate).toBeCloseTo(2, 2)
    expect(parts?.lower.degrees).toBeCloseTo(2, 2)
    expect(parts?.lower.lag).toBeCloseTo(0.1, 2)
    expect(parts?.mid.degrees).toBeCloseTo(1, 2)
    expect(parts?.mid.lag).toBeCloseTo(-0.2, 2)
    expect(parts?.upper.degrees).toBeCloseTo(0, 2)
    expect(parts?.neck.degrees).toBeCloseTo(0, 2)
    // 2 degrees at 0.1 step and 1 degree at -0.2 step, added as sinusoids.
    const sum = [2 * Math.cos(0.2 * Math.PI) + Math.cos(0.4 * Math.PI), 2 * Math.sin(0.2 * Math.PI) - Math.sin(0.4 * Math.PI)]
    expect(parts?.headInWorld.degrees).toBeCloseTo(Math.hypot(sum[0], sum[1]), 2)
    expect(parts?.headInWorld.lag).toBeCloseTo(Math.atan2(sum[1], sum[0]) / (2 * Math.PI), 2)
  })

  it('reads a head turned to the side by its tilt toward the direction of travel, which its links\' pitches miss', () => {
    // Facing a quarter turn to her left, the head rolls 2 degrees about its own forward axis with each step, 0.3 step
    // after the strike: seen from the side of the walk that is a nod, and no link pitches against the one below.
    const roll = (a: number): Quat => [0, 0, Math.sin(a / 2), Math.cos(a / 2)]
    const { parts } = readWalkPitch(walk(0, t => multiply(angleY(Math.PI / 2), roll(2 * rad * Math.cos(2 * Math.PI * (2 * (t - 0.25) - 0.3))))))
    expect(parts?.headInWorld.degrees).toBeCloseTo(2, 2)
    expect(parts?.headInWorld.lag).toBeCloseTo(0.3, 2)
  })

  it('reads a run whose first seconds are not scored as it reads the scored part alone', () => {
    const { parts } = readWalkPitch(walk(5))
    expect(parts?.lower.degrees).toBeCloseTo(2, 2)
    expect(parts?.lower.lag).toBeCloseTo(0.1, 2)
  })

  it('reads nothing from a trace without a walking span of four strides', () => {
    expect(readWalkPitch(analyticTrace({ seconds: 5, bones: ['hips', 'head'], scenario: 'walk' }))).toEqual({ strides: 0, stepRate: null, parts: null })
  })
})
