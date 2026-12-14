import { describe, expect, it } from 'vitest'

import { sceneTiming, SPEEDS, TransportClock } from './transport'

const HZ = 60
const FRAME = 1 / HZ
/** A scene of 60 s that starts after a 10 s warm-up. */
const clock = () => new TransportClock({ from: 10, to: 70 }, HZ)

describe('transport clock', () => {
  it('starts paused at the start of the span, and a tick moves it only while it plays', () => {
    const transport = clock()
    transport.tick(0.5)
    expect(transport.timeSeconds).toBe(10)

    transport.toggle()
    transport.tick(0.5)
    expect(transport.timeSeconds).toBe(10.5)

    transport.toggle()
    transport.tick(0.5)
    expect(transport.timeSeconds).toBe(10.5)
  })

  it('plays slower by the chosen speed and stops at the slowest and the fastest', () => {
    const transport = clock()
    transport.toggle()
    transport.shiftSpeed(1)
    expect(SPEEDS[transport.speed]).toBe(1)

    transport.shiftSpeed(-1)
    transport.tick(1)
    expect(transport.timeSeconds).toBe(10.5)

    transport.shiftSpeed(-1)
    transport.shiftSpeed(-1)
    transport.tick(1)
    expect(transport.timeSeconds).toBe(10.75)
  })

  it('wraps to the start of the span at its end', () => {
    const transport = clock()
    transport.toggle()
    transport.seek(69.99)
    transport.tick(0.05)
    expect(transport.timeSeconds).toBe(10)
    expect(transport.playing).toBe(true)
  })

  it('steps one recorded frame, pauses, and stays inside the span', () => {
    const transport = clock()
    transport.toggle()
    transport.seek(20 + 0.4 * FRAME)
    transport.step(1)
    expect(transport.playing).toBe(false)
    expect(transport.frame).toBe(1201)

    transport.step(-1)
    transport.step(-1)
    expect(transport.frame).toBe(1199)

    transport.seek(0)
    transport.step(-1)
    expect(transport.timeSeconds).toBe(10)

    transport.seek(100)
    transport.step(1)
    expect(transport.frame).toBe(70 * HZ - 1)
  })

  it('repeats the stretch between the two loop marks', () => {
    const transport = clock()
    transport.seek(20)
    transport.markLoop('from')
    transport.seek(22)
    transport.markLoop('to')
    expect(transport.loop).toEqual({ from: 20, to: 22 })

    transport.toggle()
    transport.tick(0.01)
    expect(transport.timeSeconds).toBe(20)

    transport.tick(1.5)
    transport.tick(1)
    expect(transport.timeSeconds).toBe(20)
  })

  it('keeps a seek inside the loop, and plays the whole span again once the loop is cleared', () => {
    const transport = clock()
    transport.seek(20)
    transport.markLoop('from')
    transport.seek(22)
    transport.markLoop('to')

    transport.seek(50)
    expect(transport.timeSeconds).toBeCloseTo(22 - FRAME)
    transport.seek(12)
    expect(transport.timeSeconds).toBe(20)

    transport.clearLoop()
    transport.seek(50)
    expect(transport.timeSeconds).toBe(50)
  })

  it('steps onto the last frame that starts inside a loop whose end lies between two frames', () => {
    const transport = clock()
    transport.seek(12 + 0.5 * FRAME)
    transport.markLoop('to')
    transport.seek(12 - FRAME)

    transport.step(1)

    expect(transport.frame).toBe(12 * HZ)
  })

  it('drops a loop shorter than two frames', () => {
    const transport = clock()
    transport.seek(20)
    transport.markLoop('from')
    transport.seek(20 + FRAME)
    transport.markLoop('to')
    expect(transport.loop).toBeNull()
  })
})

describe('scene timing', () => {
  const run = { hz: HZ, frames: 4200, scoredFrom: 10 }

  it('plays the scored part of the recording on the recording\'s clock', () => {
    expect(sceneTiming(run)).toEqual({ span: { from: 10, to: 70 }, hz: HZ, referenceOffsetSeconds: 0 })
  })

  it('starts both scored parts together and ends with the shorter one', () => {
    const shortRun = { hz: HZ, frames: 1200, scoredFrom: 5 }
    expect(sceneTiming(shortRun, run)).toEqual({ span: { from: 5, to: 20 }, hz: HZ, referenceOffsetSeconds: 5 })
    expect(sceneTiming(run, shortRun)).toEqual({ span: { from: 10, to: 25 }, hz: HZ, referenceOffsetSeconds: -5 })
  })

  it('plays a whole run from its first frame, warm-up included, when a replay asks', () => {
    expect(sceneTiming(run, run, true)).toEqual({ span: { from: 0, to: 70 }, hz: HZ, referenceOffsetSeconds: 0 })
  })
})
