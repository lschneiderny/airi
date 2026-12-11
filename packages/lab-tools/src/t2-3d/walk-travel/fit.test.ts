import type { DecodedMotionTrace } from '@proj-airi/qa-tools/t2-3d/read-trace'

import type { StepTravel, WalkTravelPart } from './fit'

import process from 'node:process'

import { basename } from 'node:path'
import { fileURLToPath } from 'node:url'

import { WALK_TRAVEL_FIT } from '@proj-airi/motion-driver-humanoid/locomotion'
import { analyticTrace, angleX } from '@proj-airi/qa-tools/t2-3d/metrics/test-trace'
import { describe, expect, it } from 'vitest'

import { fitWalkTravelFromCapture } from '../cli/walk-travel'
import { readManifest } from '../reference/manifest'
import { fitWalkTravel, readWalkTravel, readWalkTravelFit, speedShare, WALK_TRAVEL_PARTS } from './fit'

const manifestPath = fileURLToPath(new URL('../../../fixtures/motion3d/realism-clips.json', import.meta.url))
const mocapDir = process.env.AIRI_QA_MOCAP_DIR

describe('the gait\'s pelvis travel with each step', () => {
  it('holds the values of the committed fit', () => {
    const { fit } = readWalkTravelFit()
    expect(WALK_TRAVEL_FIT).toEqual({ share: fit.share.value, lag: fit.lag.value })
  })
})

describe('the committed walk travel fit', () => {
  it('is the fit of the listed styles, one style for each walk clip of the realism manifest', async () => {
    const committed = readWalkTravelFit()
    const manifest = await readManifest(manifestPath)
    const walks = manifest.clips.filter(clip => clip.class === 'walk')
    expect(committed.styles.map(style => style.clip)).toEqual(walks.map(clip => `${clip.dataset}:${basename(clip.file, '.bvh')}`))
    expect({ fit: committed.fit, bands: committed.bands }).toEqual(fitWalkTravel(committed.styles))
  })

  it.runIf(mocapDir)('is what the capture walks read', async () => {
    const committed = readWalkTravelFit()
    const rebuilt = await fitWalkTravelFromCapture(mocapDir ?? '', await readManifest(manifestPath), new AbortController().signal)
    expect(rebuilt.styles.map(style => style.clip)).toEqual(committed.styles.map(style => style.clip))
    for (const [i, style] of rebuilt.styles.entries()) {
      expect(style.strides, style.clip).toBe(committed.styles[i].strides)
      expect(style.stepLength, style.clip).toBeCloseTo(committed.styles[i].stepLength, 9)
      for (const part of WALK_TRAVEL_PARTS) {
        expect(style.parts[part].legLengths, `${style.clip} ${part}`).toBeCloseTo(committed.styles[i].parts[part].legLengths, 9)
        expect(style.parts[part].lag, `${style.clip} ${part}`).toBeCloseTo(committed.styles[i].parts[part].lag, 9)
      }
    }
    expect(rebuilt.fit).toEqual(committed.fit)
    expect(rebuilt.bands.trunkTop.p5).toBeCloseTo(committed.bands.trunkTop.p5, 9)
    expect(rebuilt.bands.trunkTop.p95).toBeCloseTo(committed.bands.trunkTop.p95, 9)
    expect(rebuilt.bands.head.p5).toBeCloseTo(committed.bands.head.p5, 9)
    expect(rebuilt.bands.head.p95).toBeCloseTo(committed.bands.head.p95, 9)
  }, 300000)
})

describe('fitWalkTravel', () => {
  const style = (stepLength: number, base: StepTravel, top = 0.01) => ({
    clip: 'style',
    strides: 10,
    stepRate: 1.5,
    stepLength,
    parts: { hips: base, trunkBase: base, trunkTop: { legLengths: top, lag: 0 }, head: { legLengths: top / 2, lag: 0 } } satisfies Record<WalkTravelPart, StepTravel>,
  })

  it('fits the share of the walking speed, so a long step and a short one of one share agree', () => {
    // 0.01 L on a step of 0.4 L and 0.02 L on a step of 0.8 L are one share; the third style's is twice it.
    const { fit } = fitWalkTravel([
      style(0.4, { legLengths: 0.01, lag: 0.45 }),
      style(0.8, { legLengths: 0.02, lag: -0.45 }),
      style(0.4, { legLengths: 0.02, lag: 0.5 }),
    ])
    expect(fit.share.value).toBe(0.157)
    expect(fit.share.p95).toBeCloseTo(0.298, 9)
    // 0.45, 0.55 and 0.5 step around the half step, not a mean of 0.17.
    expect(Math.abs(fit.lag.value)).toBe(0.5)
    expect(fit.lag.agreement).toBeGreaterThan(0.96)
  })

  it('bands the top of the trunk and the head by the styles\' sizes', () => {
    const base = { legLengths: 0.01, lag: 0.4 }
    const { bands } = fitWalkTravel([style(0.6, base, 0.002), style(0.6, base, 0.012)])
    expect(bands.trunkTop.p5).toBeCloseTo(0.0025, 9)
    expect(bands.trunkTop.p95).toBeCloseTo(0.0115, 9)
    expect(bands.head.p95).toBeCloseTo(0.00575, 9)
  })
})

describe('readWalkTravel', () => {
  /**
   * A walk of one stride a second whose left foot reaches furthest ahead at 0.25 s of each stride, so a step's phase is
   * whole at 0.25 s and every half second after. The hips go `hips` leg lengths forward and back about `progress`, 0.3
   * step after that reach. The trunk, half a leg length tall, leans back as the hips go forward by an angle that holds
   * its top in place, and the neck, 0.2 leg lengths long, nods 0.05 rad 0.1 step after the reach.
   */
  function walk(progress: (t: number) => number, hips = 0.02): DecodedMotionTrace {
    const bones = ['hips', 'spine', 'neck', 'head', 'leftUpperLeg', 'leftLowerLeg', 'leftFoot'] as const
    const step = (t: number, lag: number) => Math.cos(2 * Math.PI * (2 * (t - 0.25) - lag))
    const raw = analyticTrace({
      seconds: 25,
      bones,
      scenario: 'walk',
      position: t => [0, 0, progress(t) + hips * step(t, 0.3)],
      world: (b, t) => {
        if (b.endsWith('Leg'))
          return angleX(-0.4 * Math.sin(2 * Math.PI * t))
        if (b === 'spine')
          return angleX(Math.asin(-hips * step(t, 0.3) / 0.5))
        return angleX(b === 'neck' ? 0.05 * step(t, 0.1) : 0)
      },
    })
    const restOffset = (b: typeof bones[number]): [number, number, number] => b === 'leftLowerLeg' || b === 'leftFoot' ? [0, -0.5, 0] : b === 'neck' ? [0, 0.5, 0] : b === 'head' ? [0, 0.2, 0] : [0, 0, 0]
    return { ...raw, trace: { ...raw.trace, rig: { ...raw.trace.rig, restOffsets: bones.map(restOffset) } } }
  }

  it('reads each part\'s travel about the body\'s average progress, where a view pinned to the hips shows the trunk\'s top moving', () => {
    const { strides, stepRate, stepLength, parts } = readWalkTravel(walk(t => 0.8 * t))
    expect(strides).toBeGreaterThan(15)
    expect(stepRate).toBeCloseTo(2, 2)
    expect(stepLength).toBeCloseTo(0.4, 3)
    expect(parts?.hips.legLengths).toBeCloseTo(0.02, 3)
    expect(parts?.hips.lag).toBeCloseTo(0.3, 2)
    expect(parts?.trunkBase.legLengths).toBeCloseTo(0.02, 3)
    expect(parts?.trunkTop.legLengths).toBeCloseTo(0, 3)
    // The neck's nod alone moves the head: 0.2 leg lengths at 0.05 rad.
    expect(parts?.head.legLengths).toBeCloseTo(0.2 * Math.sin(0.05), 3)
    expect(parts?.head.lag).toBeCloseTo(0.1, 2)
    expect(speedShare(parts?.hips.legLengths ?? 0, stepLength ?? 0)).toBeCloseTo(2 * Math.PI * 0.02 / 0.4, 2)
  })

  it('reads a walk that gathers speed as it reads a steady one', () => {
    const { parts } = readWalkTravel(walk(t => 0.8 * t + 0.004 * t * t))
    expect(parts?.hips.legLengths).toBeCloseTo(0.02, 3)
    expect(parts?.hips.lag).toBeCloseTo(0.3, 2)
    expect(parts?.trunkTop.legLengths).toBeCloseTo(0, 3)
  })

  it('reads nothing from a trace without a walking span of four strides', () => {
    expect(readWalkTravel(analyticTrace({ seconds: 5, bones: ['hips', 'spine', 'neck', 'head'], scenario: 'walk' }))).toEqual({ strides: 0, stepRate: null, stepLength: null, parts: null })
  })
})
