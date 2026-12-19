import type { Foot, Vec3 } from '@proj-airi/motion-library'

import type { SupportFrame } from './reversal'

import { describe, expect, it } from 'vitest'

import { readReversal, strideTowardOldGoal } from './reversal'

const DT = 1 / 60

interface Plan {
  /** Root speed along +x on each frame, leg lengths per second. */
  speed: (index: number) => number
  /** Frames on which each foot swings, as [lift, landing) ranges, and where it lands, along x. */
  swings: Record<Foot, { from: number, to: number, land: number }[]>
  /** Frames on which a planted foot slips off its anchor. */
  slips?: number[]
  frames?: number
}

/** A walk on +x from the plan: the root integrates its speed, a swinging foot moves to its landing in a straight line. */
function walk(plan: Plan): SupportFrame[] {
  const frames: SupportFrame[] = []
  let x = 0
  const at: Record<Foot, number> = { left: 0, right: -0.3 }
  for (let index = 0; index < (plan.frames ?? 200); index++) {
    x += plan.speed(index) * DT
    const support = { left: null, right: null } as SupportFrame['support']
    const ankles = {} as Record<Foot, Vec3>
    for (const foot of ['left', 'right'] as const) {
      const swing = plan.swings[foot].find(range => index >= range.from && index < range.to)
      if (swing) {
        const start = at[foot]
        const t = (index - swing.from + 1) / (swing.to - swing.from)
        ankles[foot] = [start + (swing.land - start) * t, 0.1, 0]
        if (index === swing.to - 1)
          at[foot] = swing.land
      }
      else {
        ankles[foot] = [at[foot], 0, 0]
        support[foot] = { pivot: 'flat', grounded: !plan.slips?.includes(index) }
      }
    }
    frames.push({ root: [x, 0.9, 0], ankles, support })
  }
  return frames
}

/** Slows from `from` to `to` over frames [start, end), then holds `to`. */
function ramp(from: number, to: number, start: number, end: number) {
  return (index: number) => index < start ? from : index >= end ? to : from + (to - from) * (index - start) / (end - start)
}

describe('readReversal', () => {
  it('passes a cue that arrives during a brake whose free step closes the stance and stops the root', () => {
    // Already slowing at the cue; the right foot closes alongside the left and she stands until a turn much later.
    const frames = walk({ speed: ramp(1, 0, 0, 30), swings: { left: [{ from: 80, to: 100, land: -0.1 }], right: [{ from: 5, to: 30, land: 0 }] } })
    const reading = readReversal(frames, 1, [1, 0], DT)

    expect(reading).toMatchObject({ outcome: 'brake', free: 'right', support: 'left', lift: 5, landing: 30, supportPivot: 'flat', nextLift: 80 })
    expect(reading.landingLead).toBeCloseTo(0)
    expect(strideTowardOldGoal(reading)).toBe(false)
  })

  it('passes a free step that turns the root toward the new goal', () => {
    const frames = walk({ speed: ramp(1, -0.5, 0, 30), swings: { left: [{ from: 40, to: 60, land: -0.2 }], right: [{ from: 5, to: 30, land: 0.1 }] } })
    const reading = readReversal(frames, 1, [1, 0], DT)

    expect(reading.outcome).toBe('redirect')
    expect(reading.heading).not.toBeNull()
    expect(strideTowardOldGoal(reading)).toBe(false)
  })

  it('fails a free step that carries her a full stride on toward the discarded goal, past a pause at its landing', () => {
    const frames = walk({
      speed: index => index === 30 || index === 34 ? 0 : 1.5,
      swings: {
        left: [{ from: 35, to: 60, land: 0.9 }, { from: 95, to: 120, land: 1.8 }],
        right: [{ from: 5, to: 30, land: 0.45 }, { from: 65, to: 90, land: 1.35 }],
      },
    })
    const reading = readReversal(frames, 1, [1, 0], DT)

    expect(reading).toMatchObject({ outcome: 'extra-stride', free: 'right', checked: null, nextLift: 35 })
    expect(reading.landingLead).toBeCloseTo(0.45)
    expect(strideTowardOldGoal(reading)).toBe(true)
  })

  it('fails a brake that only checks the root on the step after the first free step', () => {
    const frames = walk({
      speed: ramp(1.5, 0, 40, 65),
      swings: { left: [{ from: 35, to: 65, land: 0.45 }, { from: 120, to: 140, land: 0.3 }], right: [{ from: 5, to: 30, land: 0.45 }] },
    })
    const reading = readReversal(frames, 1, [1, 0], DT)

    expect(reading).toMatchObject({ outcome: 'late-brake', landing: 30, checked: null, nextLift: 35 })
    expect(strideTowardOldGoal(reading)).toBe(true)
  })

  it('fails a brake during which the loaded foot slips off its anchor', () => {
    const frames = walk({ speed: ramp(1, 0, 0, 30), swings: { left: [{ from: 80, to: 100, land: -0.1 }], right: [{ from: 5, to: 30, land: 0 }] }, slips: [12] })
    const reading = readReversal(frames, 1, [1, 0], DT)

    expect(reading).toMatchObject({ outcome: 'lost-anchor', unanchored: 12 })
    expect(strideTowardOldGoal(reading)).toBe(true)
  })

  it('fails a stride whose root holds still through the next step and sets off again as it lands', () => {
    const frames = walk({
      speed: index => index >= 34 && index < 60 ? 0 : 1.5,
      swings: { left: [{ from: 35, to: 60, land: 0.45 }, { from: 95, to: 120, land: 1.35 }], right: [{ from: 5, to: 30, land: 0.45 }, { from: 65, to: 90, land: 0.9 }] },
    })

    expect(readReversal(frames, 1, [1, 0], DT).outcome).toBe('extra-stride')
  })

  it('fails a stride whose landing hands over to the next lift on the same frame, even when that step brakes', () => {
    const frames = walk({
      speed: ramp(1.5, 0, 30, 60),
      swings: { left: [{ from: 30, to: 60, land: 0.45 }, { from: 120, to: 140, land: 0.3 }], right: [{ from: 5, to: 30, land: 0.45 }] },
    })
    const reading = readReversal(frames, 1, [1, 0], DT)

    expect(reading).toMatchObject({ outcome: 'late-brake', landing: 30, nextLift: 30 })
  })

  it('fails a stride that lifts on the cue update itself, even when the step after it brakes', () => {
    const frames = walk({
      speed: ramp(1.5, 0, 35, 60),
      swings: { left: [{ from: 35, to: 60, land: 0.45 }, { from: 120, to: 140, land: 0.3 }], right: [{ from: 5, to: 30, land: 0.45 }] },
    })
    const reading = readReversal(frames, 5, [1, 0], DT)

    expect(reading).toMatchObject({ outcome: 'late-brake', free: 'right', lift: 5 })
  })
})
