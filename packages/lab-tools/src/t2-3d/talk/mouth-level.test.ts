import type { Profile } from 'wlipsync'

import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'

import { wlipsyncProfile } from '@proj-airi/model-driver-lipsync/shared/wlipsync'
import { describe, expect, it } from 'vitest'

import { mouthLevel } from './mouth-level'

const RATE = 16_000
const HZ = 60

/** A buzz like a held vowel: a 140 Hz pulse train through two resonances, at `gain`, between `from` and `to` seconds. */
function buzz(seconds: number, from: number, to: number, gain: number): Float32Array {
  return Float32Array.from({ length: seconds * RATE }, (_, i) => {
    const t = i / RATE
    if (t < from || t >= to)
      return 0
    const phase = (t * 140) % 1
    return gain * Math.exp(-phase * 6) * (Math.sin(2 * Math.PI * 700 * t) + 0.5 * Math.sin(2 * Math.PI * 1200 * t))
  })
}

async function level(samples: Float32Array): Promise<Float64Array> {
  const wasm = await readFile(createRequire(import.meta.url).resolve('wlipsync/wlipsync.wasm'))
  return mouthLevel(samples, RATE, HZ, Math.floor(samples.length / RATE * HZ), wasm, wlipsyncProfile as Profile)
}

describe('mouthLevel', () => {
  it('keeps the mouth closed in silence', async () => {
    const read = await level(new Float32Array(RATE))
    expect(Math.max(...read)).toBe(0)
  })

  it('opens the mouth for a loud voice up to the lip-sync\'s cap and closes it after', async () => {
    const read = await level(buzz(3, 0.5, 2, 0.5))
    expect(Math.max(...read.subarray(0, 0.5 * HZ))).toBe(0)
    expect(Math.max(...read.subarray(1 * HZ, 2 * HZ))).toBeGreaterThan(0.5)
    expect(Math.max(...read)).toBeLessThanOrEqual(0.7)
    expect(read[read.length - 1]).toBeLessThan(0.01)
  })

  it('opens the mouth less for a voice under the volume gate\'s upper edge', async () => {
    const loud = await level(buzz(2, 0.5, 2, 0.5))
    const quiet = await level(buzz(2, 0.5, 2, 0.02))
    expect(Math.max(...quiet)).toBeGreaterThan(0)
    expect(Math.max(...quiet)).toBeLessThan(Math.max(...loud))
  })
})
