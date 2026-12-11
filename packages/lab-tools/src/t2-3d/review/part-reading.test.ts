import type { PartReading } from './part-reading'

import { analyticTrace, angleX, angleY, TEST_BONES } from '@proj-airi/qa-tools/t2-3d/metrics/test-trace'
import { describe, expect, it } from 'vitest'

import { readPart } from './part-reading'

const DEG = Math.PI / 180
function row(reading: PartReading | null, quantity: string) {
  const found = reading?.rows.find(candidate => candidate.quantity === quantity)
  if (!found)
    throw new Error(`no row ${quantity} among ${reading?.rows.map(candidate => candidate.quantity).join(', ')}`)
  return found
}

describe('readPart', () => {
  it('reads a nod on the pitch axis alone, against the neck and in the world', () => {
    // The head nods 10 degrees each way twice a second.
    const trace = analyticTrace({ seconds: 6, bones: TEST_BONES, world: (bone, t) => bone === 'head' ? angleX(10 * DEG * Math.sin(2 * Math.PI * 2 * t)) : [0, 0, 0, 1] })
    const reading = readPart(trace, 'head', 3)

    expect(reading?.from).toBeCloseTo(2, 3)
    expect(reading?.to).toBeCloseTo(4, 3)
    for (const quantity of ['head pitch', 'head pitch, in the world']) {
      // At 60 Hz no frame falls on a peak of the nod, so the range reads a little under 20.
      expect(row(reading, quantity).range).toBeCloseTo(20, 0)
      // A 0.5 s average holds none of a 2 Hz motion, so all of it is the fast part. The average is 31 frames wide.
      expect(Math.abs(row(reading, quantity).fast - 20)).toBeLessThan(1)
      // The peak speed is a difference of two frames, a little under the sine's own 126 degrees a second.
      expect(Math.abs(row(reading, quantity).peakSpeed - 10 * 2 * Math.PI * 2)).toBeLessThan(2)
      expect(row(reading, quantity).unit).toBe('deg')
    }
    expect(row(reading, 'head yaw').range).toBeCloseTo(0, 3)
    expect(row(reading, 'head roll').range).toBeCloseTo(0, 3)
    expect(row(reading, 'neck pitch').range).toBeCloseTo(0, 3)
  })

  it('keeps a slow turn out of the fast part', () => {
    // The head turns 20 degrees each way once in ten seconds.
    const trace = analyticTrace({ seconds: 10, bones: TEST_BONES, world: (bone, t) => bone === 'head' ? angleY(20 * DEG * Math.sin(2 * Math.PI * 0.1 * t)) : [0, 0, 0, 1] })
    const yaw = row(readPart(trace, 'head', 5), 'head yaw')

    expect(yaw.range).toBeGreaterThan(20)
    expect(yaw.fast).toBeLessThan(0.5)
  })

  it('reads a turn through 180 degrees as the turn it is', () => {
    // The head turns from 160 to 220 degrees of yaw in six seconds, so its yaw wraps at the mark.
    const trace = analyticTrace({ seconds: 6, bones: TEST_BONES, world: (bone, t) => bone === 'head' ? angleY((160 + 10 * t) * DEG) : [0, 0, 0, 1] })
    const yaw = row(readPart(trace, 'head', 2), 'head yaw')

    expect(yaw.range).toBeCloseTo(20, 1)
    expect(yaw.peakSpeed).toBeCloseTo(10, 1)
    expect(Math.abs(yaw.atMoment)).toBeCloseTo(180, 1)
  })

  it('reads a joint in the world: travel shows in the range and not in the fast part', () => {
    // She travels forward at one leg length a second and bobs 0.02 leg lengths each way twice a second.
    const trace = analyticTrace({ seconds: 6, bones: TEST_BONES, position: t => [0, 0.02 * Math.sin(2 * Math.PI * 2 * t), t] })
    const reading = readPart(trace, 'hips', 3)

    expect(row(reading, 'pelvis forward').range).toBeCloseTo(2, 3)
    expect(row(reading, 'pelvis forward').fast).toBeCloseTo(0, 3)
    expect(row(reading, 'pelvis forward').atMoment).toBeCloseTo(0, 3)
    expect(row(reading, 'pelvis up').range).toBeCloseTo(0.04, 3)
    expect(row(reading, 'pelvis up').unit).toBe('L')
    // The head joint rides on the pelvis, so the same bob shows in every part's reading.
    expect(row(readPart(trace, 'head', 3), 'head joint up').range).toBeCloseTo(0.04, 3)
  })

  it('reads the frame nearest the mark and the trace\'s own state there', () => {
    const trace = analyticTrace({ seconds: 6, bones: TEST_BONES, world: (bone, t) => bone === 'head' ? angleX(t * DEG) : [0, 0, 0, 1], mode: t => t < 3 ? 0 : 3, speaking: t => t < 3 ? 1 : 0 })

    expect(row(readPart(trace, 'head', 2.5), 'head pitch').atMoment).toBeCloseTo(2.5, 2)
    expect(readPart(trace, 'head', 2.5)?.state).toEqual({ locomotionMode: 0, gaitWeight: 0, speaking: true })
    expect(readPart(trace, 'head', 3.5)?.state).toEqual({ locomotionMode: 3, gaitWeight: 0, speaking: false })
  })

  it('reads a shorter window at the trace\'s end and nothing past it', () => {
    const trace = analyticTrace({ seconds: 6, bones: TEST_BONES })

    expect(readPart(trace, 'trunk', 5.5)?.to).toBeCloseTo(6, 3)
    // Half a moving average from the end, some frames still have the whole average; at the end none has.
    expect(row(readPart(trace, 'trunk', 5.5), 'pelvis up').fast).toBe(0)
    expect(row(readPart(trace, 'trunk', 6.9), 'pelvis up').fast).toBeNaN()
    expect(readPart(trace, 'trunk', 7.5)).toBeNull()
  })

  it('leaves out the bones a rig lacks', () => {
    // The analytic rig has no legs, toes or fingers.
    const trace = analyticTrace({ seconds: 6, bones: TEST_BONES })

    expect(readPart(trace, 'left-leg', 3)?.rows.map(candidate => candidate.quantity)).toEqual(['pelvis side', 'pelvis up', 'pelvis forward'])
    expect(readPart(trace, 'left-arm', 3)?.rows.map(candidate => candidate.quantity).slice(0, 4)).toEqual(['left arm flex', 'left arm abduct', 'left arm twist', 'left arm elbow'])
  })
})
