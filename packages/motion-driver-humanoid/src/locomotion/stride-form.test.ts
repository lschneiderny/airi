import type { StridePart } from './stride-form'

import { describe, expect, it } from 'vitest'

import { stepDraws, StrideForm, strideReading, WALK_PACE_FIT, WALK_STRIDE_FIT } from './stride-form'

const PARTS = Object.keys(WALK_STRIDE_FIT) as StridePart[]
/** Samples of each step the tests read. */
const SAMPLES = 16

/** A walk of `strides` strides: each stride's mean of `read`, over the two steps from a heel strike to the next of the same foot. */
function strideMeans(form: StrideForm, strides: number, read: (form: StrideForm) => number): number[] {
  const means: number[] = []
  for (let stride = 0; stride < strides; stride++) {
    let sum = 0
    for (let k = 0; k < 2 * SAMPLES; k++) {
      form.follow(2 * stride + k / SAMPLES)
      sum += read(form)
    }
    means.push(sum / (2 * SAMPLES))
  }
  return means
}

/** `change` and `carry` as `lab:motion3d walk-strides` reads them, from each stride's value. */
function reading(values: readonly number[], difference: (a: number, b: number) => number) {
  const meanSquare = (apart: number) => values.slice(apart).reduce((sum, value, k) => sum + difference(values[k]!, value) ** 2, 0) / (values.length - apart)
  return { change: Math.sqrt(meanSquare(1) / 2), carry: meanSquare(2) / meanSquare(1) - 1 }
}

describe('the walk\'s form from stride to stride', () => {
  it('draws for each step what a stride reads as the fit', () => {
    for (const part of PARTS) {
      for (const kind of ['size', 'timing'] as const) {
        const fit = WALK_STRIDE_FIT[part][kind]
        const draws = stepDraws(fit)
        const read = strideReading(draws.carry)
        expect(draws.spread * read.share, `${part} ${kind} change`).toBeCloseTo(fit.change, 9)
        // A carry under what independent draws read is taken as independent draws.
        expect(read.carry, `${part} ${kind} carry`).toBeCloseTo(Math.max(fit.carry, 0.2), 6)
      }
    }
  })

  it('reads back the fitted change and carry over a long walk, with no size larger on average', () => {
    const form = new StrideForm(7, 1, 1)
    const strides = 20000
    const relative = (a: number, b: number) => 2 * (b - a) / (a + b)
    const apart = (a: number, b: number) => b - a
    for (const part of PARTS) {
      const swing = (walk: StrideForm) => part === 'chest' || part === 'travel' ? walk[part] : walk.arms.left[part]
      const gains = strideMeans(new StrideForm(7, 1, 1), strides, walk => swing(walk).gain / swing(walk).keep)
      const shifts = strideMeans(new StrideForm(7, 1, 1), strides, walk => swing(walk).shift)
      const size = reading(gains, relative)
      const timing = reading(shifts, apart)
      const fit = WALK_STRIDE_FIT[part]
      // A size's change is read as a share of two sizes' mean, which reads a wide spread a little under its deviation.
      expect(size.change / fit.size.change, `${part} size change`).toBeGreaterThan(0.9)
      expect(size.change / fit.size.change, `${part} size change`).toBeLessThan(1.05)
      expect(timing.change / fit.timing.change, `${part} timing change`).toBeGreaterThan(0.95)
      expect(timing.change / fit.timing.change, `${part} timing change`).toBeLessThan(1.05)
      expect(Math.abs(size.carry - Math.max(fit.size.carry, 0.2)), `${part} size carry`).toBeLessThan(0.05)
      expect(Math.abs(timing.carry - Math.max(fit.timing.carry, 0.2)), `${part} timing carry`).toBeLessThan(0.05)
      expect(gains.reduce((sum, value) => sum + value, 0) / strides, `${part} mean size`).toBeCloseTo(1, 1)
      expect(Math.min(...gains), `${part} smallest size`).toBeGreaterThan(0)
    }
    form.follow(0)
    expect(form.chest.gain).toBeGreaterThan(0)
  })

  it('reads back the stride\'s fitted time and length over a long walk, at the cadence law\'s pace on average', () => {
    const strides = 20000
    for (const kind of ['time', 'length'] as const) {
      // A stride's time is its steps' times together, and its length their lengths: each step's is exp of its draw.
      const values = strideMeans(new StrideForm(7, 1, 1), strides, walk => Math.exp(walk[kind].value))
      const read = reading(values, (a, b) => 2 * (b - a) / (a + b))
      const fit = WALK_PACE_FIT[kind]
      expect(read.change / fit.change, `${kind} change`).toBeGreaterThan(0.95)
      expect(read.change / fit.change, `${kind} change`).toBeLessThan(1.05)
      // Each fit's carry is under what independent draws read, so the steps draw independently. Between two heel
      // strikes a step eases between two draws, a little narrower than either, so the mean is a little under 1.
      expect(Math.abs(read.carry - Math.max(fit.carry, 0.2)), `${kind} carry`).toBeLessThan(0.05)
      expect(values.reduce((sum, value) => sum + value, 0) / strides, `${kind} mean`).toBeCloseTo(1, 2)
    }
  })

  it('keeps each part\'s mean stride at its fitted size, whatever the strides\' own timing', () => {
    for (const part of PARTS) {
      const cycles = part === 'chest' || part === 'travel' ? 2 : 1
      const form = new StrideForm(7, 1, 1)
      const swing = () => part === 'chest' || part === 'travel' ? form[part] : form.arms.left[part]
      // The mean stride of a sinusoid of size 1 and, for the elbow, whose bend holds one, of the one at twice its rate,
      // each with the stride's size and shift. A part with a wide timing spread holds a large `keep ** 4`, whose mean
      // takes more strides to settle than this test walks.
      const mean = Array.from({ length: 2 * SAMPLES }, () => ({ first: 0, second: 0 }))
      const strides = 20000
      for (let stride = 0; stride < strides; stride++) {
        for (let k = 0; k < 2 * SAMPLES; k++) {
          form.follow(2 * stride + k / SAMPLES)
          const { gain, shift, keep } = swing()
          const angle = 2 * Math.PI * cycles * (k / (2 * SAMPLES) - shift)
          mean[k]!.first += gain * Math.cos(angle) / strides
          mean[k]!.second += gain * keep ** 3 * Math.cos(2 * angle) / strides
        }
      }
      mean.forEach(({ first, second }, k) => {
        const angle = 2 * Math.PI * cycles * k / (2 * SAMPLES)
        expect(first, `${part} at ${k}`).toBeCloseTo(Math.cos(angle), 1)
        if (part === 'elbow')
          expect(second, `${part} twice at ${k}`).toBeCloseTo(Math.cos(2 * angle), 1)
      })
    }
  })

  it('draws each part and each arm on its own stream, replays from its seed and differs between seeds', () => {
    const walk = (seed: number) => {
      const form = new StrideForm(seed, 1, 1)
      return Array.from({ length: 400 }, (_, k) => {
        form.follow(k)
        return [form.arms.left.upperArm.gain, form.arms.right.upperArm.gain, form.arms.left.elbow.gain, form.arms.left.upperArm.shift, form.chest.gain, form.travel.shift, form.arms.left.armTurn.shift, form.arms.left.forearmTurn.shift]
      })
    }
    const first = walk(7)
    expect(walk(7)).toEqual(first)
    expect(walk(8)).not.toEqual(first)
    const column = (k: number) => first.map(row => row[k]!)
    const correlation = (a: readonly number[], b: readonly number[]) => {
      const mean = (x: readonly number[]) => x.reduce((sum, value) => sum + value, 0) / x.length
      const [ma, mb] = [mean(a), mean(b)]
      const cross = a.reduce((sum, value, k) => sum + (value - ma) * (b[k]! - mb), 0)
      return cross / Math.sqrt(a.reduce((sum, value) => sum + (value - ma) ** 2, 0) * b.reduce((sum, value) => sum + (value - mb) ** 2, 0))
    }
    // The two arms, and the upper arm and the elbow, go their own way, as the capture walks' do.
    expect(Math.abs(correlation(column(0), column(1)))).toBeLessThan(0.3)
    expect(Math.abs(correlation(column(0), column(2)))).toBeLessThan(0.3)
    // The palm's two turns keep their own timing, apart from the upper arm's swing and from each other.
    expect(Math.abs(correlation(column(3), column(6)))).toBeLessThan(0.3)
    expect(Math.abs(correlation(column(6), column(7)))).toBeLessThan(0.3)
  })

  it('eases from one heel strike to the next, and holds where it is when the steps are counted afresh', () => {
    const form = new StrideForm(7, 1, 1)
    let last: number | null = null
    let largest = 0
    for (let k = 0; k <= 4000; k++) {
      form.follow(k / 100)
      const gain = form.arms.left.upperArm.gain
      if (last !== null)
        largest = Math.max(largest, Math.abs(gain - last))
      last = gain
    }
    // A hundredth of a step moves a size by at most 1.5 hundredths of the difference between two draws.
    expect(largest).toBeLessThan(0.05)
    // A new walk counts its steps from 0 again: the size stays put until that walk's first heel strike.
    form.follow(0.1)
    expect(form.arms.left.upperArm.gain).toBe(last)
    form.follow(0.9)
    expect(form.arms.left.upperArm.gain).toBe(last)
    form.follow(1.5)
    expect(form.arms.left.upperArm.gain).not.toBe(last)
  })

  it('repeats one form when its share is 0', () => {
    const form = new StrideForm(7, 0, 0)
    for (let k = 0; k < 200; k++) {
      form.follow(k / 8)
      for (const swing of [form.arms.left.upperArm, form.arms.right.elbow, form.arms.left.clavicle, form.chest, form.travel]) {
        expect(swing.gain).toBe(1)
        expect(swing.keep).toBe(1)
        expect(swing.shift === 0).toBe(true)
      }
      expect(form.time.value === 0 && form.length.value === 0).toBe(true)
    }
  })
})
