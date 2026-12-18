import type { Vec3 } from '@proj-airi/motion-library'

import type { ContactPivot } from './contact-meter'

import { describe, expect, it } from 'vitest'

import { createContactMeter } from './contact-meter'

const FEET = ['left', 'right'] as const

/** Heel and ball points per foot, which the test moves as a skeleton would. */
function skeleton() {
  const points: Record<'left' | 'right', Record<ContactPivot, Vec3>> = {
    left: { heel: [0.1, 0, -0.05], ball: [0.1, 0, 0.12] },
    right: { heel: [-0.1, 0, -0.05], ball: [-0.1, 0, 0.12] },
  }
  return { points, pointOf: (foot: 'left' | 'right', pivot: ContactPivot): Vec3 => [...points[foot][pivot]] }
}

describe('createContactMeter', () => {
  it('reads a slipping planted foot as skate and drift, and a still one as neither', () => {
    const meter = createContactMeter()
    const { points, pointOf } = skeleton()
    const contacts = { left: { pivot: 'flat' as const, id: 1 }, right: { pivot: 'heel' as const, id: 2 } }
    expect(meter.measure(contacts, FEET, pointOf)).toEqual({ skate: 0, errorL: 0, errorR: 0, contact: 1, pivots: { left: 'heel', right: 'heel' } })
    points.left.heel = [0.13, 0.04, -0.05]
    const slipped = meter.measure(contacts, FEET, pointOf)
    // Skate is horizontal; the error from where it landed counts the lift too.
    expect(slipped.skate).toBeCloseTo(0.03)
    expect(slipped.errorL).toBeCloseTo(0.05)
    expect(slipped.errorR).toBe(0)
    points.left.heel = [0.14, 0.04, -0.05]
    expect(meter.measure(contacts, FEET, pointOf).errorL).toBeCloseTo(Math.hypot(0.04, 0.04))
  })

  it('starts a new landing on a heel-to-ball roll and on a new landing id, and drops a foot in the air', () => {
    const meter = createContactMeter()
    const { points, pointOf } = skeleton()
    meter.measure({ left: { pivot: 'heel', id: 1 }, right: null }, FEET, pointOf)
    // The roll moves the heel up and forward while the ball comes down: no skate, no error on the ball.
    points.left.heel = [0.1, 0.05, 0.02]
    const rolled = meter.measure({ left: { pivot: 'ball', id: 1 }, right: null }, FEET, pointOf)
    expect(rolled).toEqual({ skate: 0, errorL: 0, errorR: 0, contact: 0.5, pivots: { left: 'ball', right: null } })
    points.left.ball = [0.1, 0, 0.5]
    const lifted = meter.measure({ left: null, right: null }, FEET, pointOf)
    expect(lifted).toEqual({ skate: 0, errorL: 0, errorR: 0, contact: 0, pivots: { left: null, right: null } })
    expect(meter.measure({ left: { pivot: 'ball', id: 3 }, right: null }, FEET, pointOf).errorL).toBe(0)
  })

  it('forgets every landing on clear, as after a placement', () => {
    const meter = createContactMeter()
    const { points, pointOf } = skeleton()
    const contacts = { left: { pivot: 'heel' as const, id: 1 }, right: null }
    meter.measure(contacts, FEET, pointOf)
    points.left.heel = [5, 0, 0]
    meter.clear()
    expect(meter.measure(contacts, FEET, pointOf)).toMatchObject({ skate: 0, errorL: 0 })
  })
})
