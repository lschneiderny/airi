import type { MotionTraceBone } from '@proj-airi/motion-driver-humanoid/motion-trace'
import type { Quat } from '@proj-airi/qa-tools/t2-3d/metrics/types'
import type { DecodedMotionTrace } from '@proj-airi/qa-tools/t2-3d/read-trace'

import type { WalkHandsTake } from './fit'

import process from 'node:process'

import { basename } from 'node:path'
import { fileURLToPath } from 'node:url'

import { WALK_HAND_FIT } from '@proj-airi/motion-driver-humanoid/locomotion'
import { multiply } from '@proj-airi/qa-tools/t2-3d/metrics/math'
import { analyticTrace, angleX, angleY } from '@proj-airi/qa-tools/t2-3d/metrics/test-trace'
import { describe, expect, it } from 'vitest'

import { fitWalkHandsFromCapture } from '../cli/walk-hands'
import { readManifest } from '../reference/manifest'
import { bothHands, fitWalkHands, handTurn, readWalkHandsFit, WALK_HAND_KEYS, WALK_HANDS_CLIPS_FILE } from './fit'
import { HAND_SIDES, readWalkHands, WALK_HAND_SERIES } from './read'

const manifestPath = fileURLToPath(WALK_HANDS_CLIPS_FILE)
const mocapDir = process.env.AIRI_QA_MOCAP_DIR
const DEG = 180 / Math.PI

describe('the gait\'s walking hand', () => {
  it('holds the values of the committed fit', () => {
    const { palmBack, turns } = readWalkHandsFit().fit
    expect(WALK_HAND_FIT).toEqual({ palmBack: palmBack.value, forearmTurn: turns.forearm.size.value, forearmLag: turns.forearm.lag.value, armTurn: turns.arm.size.value, armLag: turns.arm.lag.value })
  })
})

describe('the committed walk hands fit', () => {
  it('is the fit of the listed takes, one take for each walk clip of its manifest', async () => {
    const committed = readWalkHandsFit()
    const manifest = await readManifest(manifestPath)
    expect(committed.takes.map(take => take.clip)).toEqual(manifest.clips.filter(clip => clip.class === 'walk').map(clip => `${clip.dataset}:${basename(clip.file, '.bvh')}`))
    expect({ fit: committed.fit, bands: committed.bands }).toEqual(fitWalkHands(committed.takes))
  })

  it.runIf(mocapDir)('is what the capture walks read', async () => {
    const committed = readWalkHandsFit()
    const rebuilt = await fitWalkHandsFromCapture(mocapDir ?? '', await readManifest(manifestPath), new AbortController().signal)
    expect(rebuilt.takes).toEqual(committed.takes)
    expect(rebuilt.fit).toEqual(committed.fit)
    expect(rebuilt.bands).toEqual(committed.bands)
  }, 600000)
})

describe('fitWalkHands', () => {
  const take = (palmBack: number, right = palmBack): WalkHandsTake => {
    const hand = (mean: number) => Object.fromEntries(WALK_HAND_SERIES.map(series => [series, { ...Object.fromEntries(WALK_HAND_KEYS.map(key => [key, series === 'palmBack' && key === 'mean' ? mean : 1])), turn: 1, at: 0 }])) as WalkHandsTake['left']
    return { clip: 'take', subject: 'someone', strides: 10, stepRate: 1.5, left: hand(palmBack), right: hand(right) }
  }

  it('fits the palm\'s facing as the median of the takes, a take being the mean of its two hands', () => {
    const { fit, bands } = fitWalkHands([take(10, 30), take(40), take(-4), take(25)])
    expect(fit.palmBack.value).toBe(22.5)
    expect(bands.palmBack.mean.p50).toBe(22.5)
    expect(bands.wristFlex.range.p50).toBe(1)
  })

  it('times each turn against the hand\'s swing forward, and reads the arm\'s as the palm\'s less the forearm\'s', () => {
    // A take whose palm peaks `palmLag` and whose forearm roll peaks `forearmLag` strides after the hand's swing forward.
    const turning = (palmLag: number, forearmLag: number): WalkHandsTake => {
      const base = take(20)
      const hand = { ...base.left, handFore: { ...base.left.handFore, turn: 10, at: 0.3 }, palmBack: { ...base.left.palmBack, turn: 4, at: 0.3 + palmLag }, twist: { ...base.left.twist, turn: 2, at: 0.3 + forearmLag } }
      return { ...base, left: hand, right: hand }
    }
    expect(handTurn(turning(0.5, 0).left, 'palm')).toEqual({ size: 4, lag: expect.closeTo(-0.5, 9) })
    // Half a stride apart, the palm's 4 degrees less the forearm's 2 leave the arm's 6 at the palm's time.
    const arm = handTurn(turning(0.5, 0).left, 'arm')
    expect(arm.size).toBeCloseTo(6, 9)
    expect(Math.abs(Math.abs(arm.lag) - 0.5)).toBeLessThan(1e-9)
    // Takes a tenth of a stride either side of 0.45 average there, each one vote.
    const { turns } = fitWalkHands([turning(0.35, 0.1), turning(0.55, 0.1), turning(0.45, 0.1)]).fit
    expect(turns.palm.lag.value).toBeCloseTo(0.45, 3)
    expect(turns.forearm.lag).toMatchObject({ value: 0.1, concentration: 1 })
    expect(turns.palm.size.value).toBe(4)
  })
})

describe('readWalkHands', () => {
  interface Hands {
    /** How far each palm faces backward, degrees, at a stride's time `t` from the left foot's strike. */
    readonly palmBack?: (t: number) => number
    /** The hand bent forward of the forearm in the plane of the walk, degrees. */
    readonly bend?: number
    /** Every finger's knuckle bent toward the palm, degrees. */
    readonly curl?: number
  }
  const angleZ = (a: number): Quat => [0, 0, Math.sin(a / 2), Math.cos(a / 2)]
  const FINGERS = ['Index', 'Middle', 'Ring', 'Little'] as const
  /** Each knuckle forward of the middle finger's, which sets the hand's line, leg lengths: the index leads, so the palm faces the thigh. */
  const KNUCKLE_FORWARD = [0.02, 0, -0.015, -0.03] as const
  const BONES = [
    'hips',
    'spine',
    'chest',
    'neck',
    'head',
    ...(['left', 'right'] as const).flatMap(side => [
      `${side}Shoulder`,
      `${side}UpperArm`,
      `${side}LowerArm`,
      `${side}Hand`,
      ...FINGERS.flatMap(finger => [`${side}${finger}Proximal`, `${side}${finger}Intermediate`, `${side}${finger}Distal`]),
    ]),
    'leftUpperLeg',
    'leftLowerLeg',
    'leftFoot',
    'rightUpperLeg',
    'rightLowerLeg',
    'rightFoot',
  ] as MotionTraceBone[]

  /**
   * A walk of one stride a second at 0.8 leg lengths a second, the arms hanging straight down and still. Each hand
   * turns about the forearm by `palmBack` and bends forward by `bend`; each finger bends at its knuckle by `curl`.
   */
  function walk(hands: Hands): DecodedMotionTrace {
    const raw = analyticTrace({
      seconds: 25,
      bones: BONES,
      scenario: 'walk',
      position: t => [0, 0, 0.8 * t],
      world: (b, t) => {
        const sigma = b.startsWith('left') ? 1 : -1
        if (b.endsWith('Leg'))
          return angleX(-0.4 * Math.sin(2 * Math.PI * (t - (sigma > 0 ? 0.25 : 0.75) + 0.25)))
        if (!b.endsWith('Hand') && !b.endsWith('Proximal') && !b.endsWith('Intermediate') && !b.endsWith('Distal'))
          return [0, 0, 0, 1]
        // Turning the palm backward turns a left hand clockwise seen from above, and a right hand the other way.
        const hand = multiply(angleX(-(hands.bend ?? 0) / DEG), angleY(-sigma * (hands.palmBack?.(t) ?? 0) / DEG))
        return b.endsWith('Proximal') ? multiply(hand, angleZ(-sigma * (hands.curl ?? 0) / DEG)) : b.endsWith('Hand') ? hand : multiply(hand, angleZ(-sigma * (hands.curl ?? 0) / DEG))
      },
    })
    const restOffset = (b: MotionTraceBone): [number, number, number] => {
      const finger = FINGERS.findIndex(f => b.includes(f))
      if (b.endsWith('Proximal'))
        return [0, -0.08, KNUCKLE_FORWARD[finger]]
      if (b.endsWith('Intermediate'))
        return [0, -0.04, 0]
      if (b.endsWith('Distal'))
        return [0, -0.025, 0]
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
  function handsOf(input: DecodedMotionTrace) {
    const reading = readWalkHands(input)
    if (!reading.sides)
      throw new Error('the walk was not read')
    return { ...reading, sides: reading.sides }
  }

  it('reads the palm facing the thigh as 0, and a palm turned back as its turn, held and with the stride', () => {
    expect(bothHands(handsOf(walk({})).sides, 'palmBack', 'mean')).toBeCloseTo(0, 6)
    const { strides, sides } = handsOf(walk({ palmBack: t => 20 + 5 * Math.cos(2 * Math.PI * t) }))
    expect(strides).toBeGreaterThan(15)
    for (const side of HAND_SIDES) {
      expect(sides[side].palmBack.mean, side).toBeCloseTo(20, 1)
      expect(sides[side].palmBack.front + sides[side].palmBack.back, side).toBeCloseTo(10, 1)
      expect(sides[side].palmBack.stride, side).toBeCloseTo(5, 1)
      expect(sides[side].palmBack.step, side).toBeCloseTo(0, 1)
      // A turn about the forearm bends the wrist neither way.
      expect(sides[side].wristFlex.mean, side).toBeCloseTo(0, 6)
      expect(sides[side].wristDev.mean, side).toBeCloseTo(0, 6)
    }
  })

  it('reads a hand bent forward in the plane of the walk, and the fingers\' curl at the knuckles', () => {
    const { sides } = handsOf(walk({ bend: 15, curl: 30 }))
    for (const side of HAND_SIDES) {
      expect(sides[side].handBend.mean, side).toBeCloseTo(15, 3)
      expect(sides[side].handFore.mean, side).toBeCloseTo(15, 3)
      // With the palm to the thigh, the hand bent forward bends toward the thumb.
      expect(sides[side].wristDev.mean, side).toBeCloseTo(15, 3)
      expect(sides[side].wristFlex.mean, side).toBeCloseTo(0, 3)
      expect(sides[side].knuckles.mean, side).toBeCloseTo(30, 3)
      expect(sides[side].middles.mean, side).toBeCloseTo(0, 3)
      expect(sides[side].curl0.mean, side).toBeCloseTo(30, 3)
    }
  })
})
