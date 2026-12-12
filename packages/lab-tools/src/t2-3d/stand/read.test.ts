import { describe, expect, it } from 'vitest'

import { plantedStretches, readStand, STAND_KEYS, standLegs } from './read'
import { STAND_HZ } from './take'
import { HALF, stand } from './test-take'

/** The weight 0.8 half ankle spacings to one side for ten seconds, then to the other, crossing in the second around each tenth. */
function shifting(t: number): number {
  const leg = Math.floor((t + 0.5) / 10)
  const sign = leg % 2 ? -1 : 1
  const into = t + 0.5 - 10 * leg
  return leg > 0 && into < 1 ? -0.8 * sign * Math.cos(Math.PI * into) : 0.8 * sign
}

describe('readStand', () => {
  it('reads where the weight parks, how long it stays and how it shifts', () => {
    const reading = readStand(stand(60, t => ({ side: shifting(t) })))
    expect(reading.stretches).toBe(1)
    expect(reading.seconds).toBeCloseTo(60, 0)
    expect(reading.values.stance).toBeCloseTo(2 * HALF, 6)
    expect(reading.values.parkedSide).toBeCloseTo(0.8, 2)
    expect(reading.values.parkedPelvis).toBeCloseTo(0.8 * HALF, 3)
    expect(reading.shifts).toBe(5)
    expect(reading.values.shiftsPerMinute).toBeCloseTo(5, 1)
    expect(reading.stays.map(stay => stay.sign)).toEqual([1, -1, 1, -1, 1, -1])
    // The cosine is inside 0.3 of the middle for 0.24 s; the averages the crossing is read under widen that a little.
    expect(reading.values.crossingSeconds).toBeGreaterThan(0.2)
    expect(reading.values.crossingSeconds).toBeLessThan(0.4)
    // From a tenth to nine tenths of the way a cosine takes 0.59 of its second.
    expect(reading.values.travelSeconds).toBeGreaterThan(0.5)
    expect(reading.values.travelSeconds).toBeLessThan(0.75)
    expect(reading.values.parkedShare).toBeGreaterThan(0.95)
    expect(reading.values.staySeconds).toBeGreaterThan(9)
    expect(reading.values.staySeconds).toBeLessThan(10)
  })

  it('reads which foot she favours, her returns toward the middle within a leg, her sway in a stay and her hips\' roll', () => {
    // Fifteen seconds on the left, five on the right, and in the middle of each left leg a return to 0.1 for 1 s.
    const side = (t: number) => {
      const into = t % 20
      if (into >= 15)
        return -0.8
      return Math.abs(into - 7.5) < 0.5 ? 0.1 : 0.8 + 0.05 * Math.sin(2 * Math.PI * t / 3)
    }
    const reading = readStand(stand(120, t => ({ side: side(t), hipsRoll: 9 * Math.sin(t) })))
    expect(reading.values.homeShare).toBeGreaterThan(0.7)
    expect(reading.values.homeShare).toBeLessThan(0.8)
    expect(reading.returns.length).toBe(6)
    // The calm low-pass the stays are read under rounds a dip of 1 s to 0.1 up to about 0.2.
    expect(reading.returns.every(back => back.nearest > 0.1 && back.nearest < 0.3)).toBe(true)
    expect(reading.values.returnsPerMinute).toBeGreaterThan(3)
    // A sine of 0.05 has a root mean square of 0.035, less under the calm low-pass.
    expect(reading.values.staySway).toBeGreaterThan(0.02)
    expect(reading.values.staySway).toBeLessThan(0.036)
    // The 95th percentile of a sine's size is its sine at 0.95 of a quarter turn.
    expect(reading.values.parkedHipsRoll).toBeCloseTo(9 * Math.sin(0.95 * Math.PI / 2), 1)
    expect(standLegs(reading.stays).map(leg => leg.sign).slice(0, 4)).toEqual([1, -1, 1, -1])
  })

  it('reads the hips\' roll and the favoured foot from the parked frames alone', () => {
    // Ten seconds square with the hips rolled 20 degrees, then parked with them rolled 5: ten seconds on the left
    // foot, then twenty on the right.
    const side = (t: number) => {
      const into = t % 40
      return into < 10 ? 0 : into < 20 ? 0.8 : -0.8
    }
    const reading = readStand(stand(120, t => ({ side: side(t), hipsRoll: Math.abs(side(t)) > 0.3 ? 5 : 20 })))
    expect(reading.values.parkedHipsRoll).toBeCloseTo(5, 6)
    expect(reading.parked.right / reading.parked.left).toBeCloseTo(2, 1)
    expect(reading.values.homeShare).toBeCloseTo(2 / 3, 1)
  })

  it('counts a stay that the take\'s end cuts as cut, and a leg as the stays between two shifts', () => {
    const { stays } = readStand(stand(60, t => ({ side: shifting(t) })))
    expect(stays[0].cut).toBe(true)
    expect(stays.at(-1)?.cut).toBe(true)
    expect(stays.slice(1, -1).every(stay => !stay.cut)).toBe(true)
    expect(standLegs(stays)).toHaveLength(6)
    // Two stays on one side with a return to the middle between them are one leg.
    const legs = standLegs([
      { stretch: 0, start: 0, seconds: 4, sign: 1, side: 0.8, cut: false },
      { stretch: 0, start: 150, seconds: 3, sign: 1, side: 0.8, cut: false },
      { stretch: 0, start: 270, seconds: 5, sign: -1, side: 0.8, cut: true },
    ])
    expect(legs.map(leg => leg.cut)).toEqual([false, true])
    expect(legs[0].seconds).toBeCloseTo(8, 6)
  })

  it('reads the free hip below the standing one, the shoulders against them, and a link for each half ankle spacing', () => {
    // On her left foot the hip line's left end is 6 degrees higher, the shoulder line's 3 degrees lower.
    const reading = readStand(stand(60, (t) => {
      const side = shifting(t)
      return { side, hipTilt: 7.5 * side, shoulderTilt: -3.75 * side, hipsRoll: 9 * side }
    }))
    expect(reading.values.freeHipDrop).toBeCloseTo(6, 1)
    expect(reading.values.shoulderCounter).toBeCloseTo(3, 1)
    expect(reading.values.sideHipCorr).toBeGreaterThan(0.99)
    // The link is read as it is and the pelvis under the calm low-pass, so the crossings' edges lift it a little.
    expect(reading.values.hipsRollAnswer).toBeGreaterThan(9)
    expect(reading.values.hipsRollAnswer).toBeLessThan(9.3)
    expect(reading.values.lowerRollAnswer).toBeCloseTo(0, 6)
  })

  it('reads a sway in the band of its rate', () => {
    const sway = (hz: number) => readStand(stand(120, t => ({ fore: 0.02 * Math.sin(2 * Math.PI * hz * t) }))).values
    const size = 0.02 / Math.SQRT2
    const slow = sway(0.02)
    expect(slow['pelvisFore.slow']).toBeGreaterThan(0.6 * size)
    expect(slow['pelvisFore.fast']).toBeLessThan(0.01 * size)
    const mid = sway(0.4)
    expect(mid['pelvisFore.mid']).toBeGreaterThan(0.85 * size)
    expect(mid['pelvisFore.slow']).toBeLessThan(0.05 * size)
    const fast = sway(4)
    expect(fast['pelvisFore.fast']).toBeGreaterThan(0.95 * size)
    expect(fast['pelvisFore.mid']).toBeLessThan(0.05 * size)
  })

  it('reads only stretches through which both feet stay planted', () => {
    // The left foot steps 0.2 leg lengths ahead between 30 and 31 s.
    const take = stand(60, t => ({ leftAnkleAhead: 0.2 * Math.max(0, Math.min(1, t - 30)) }))
    const stretches = plantedStretches(take)
    expect(stretches).toHaveLength(2)
    expect(stretches[0][1] / STAND_HZ).toBeCloseTo(30, 0)
    expect(stretches[1][0] / STAND_HZ).toBeCloseTo(31, 0)
    // A cut at a marked frame splits a stretch, and a piece shorter than the least is dropped.
    expect(plantedStretches(take, { marked: frame => frame === 5 * STAND_HZ })).toHaveLength(2)
    expect(plantedStretches(take, { marked: frame => frame === 15 * STAND_HZ })).toHaveLength(3)
  })

  it('has no values for a take that never stands planted', () => {
    const reading = readStand(stand(20, t => ({ leftAnkleAhead: 0.3 * t })))
    expect(reading.stretches).toBe(0)
    expect(STAND_KEYS.every(key => reading.values[key] === null)).toBe(true)
  })
})
