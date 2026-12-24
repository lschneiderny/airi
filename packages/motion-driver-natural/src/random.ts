import type { RandomStream } from '@proj-airi/stage-shared/random'

import { gaussian } from '@proj-airi/stage-shared/random'

// Layers receive their own stream from `deriveSeed(seed, layer)` and never call `Math.random`.
export type { RandomStream } from '@proj-airi/stage-shared/random'
export { createRandomStream, deriveSeed, gaussian } from '@proj-airi/stage-shared/random'

/** Lognormal draw rejected outside [min, max]; clamps after 64 rejections so a bad range cannot hang. */
export function truncatedLognormal(random: RandomStream, median: number, logSd: number, min: number, max: number) {
  for (let attempt = 0; attempt < 64; attempt++) {
    const value = median * Math.exp(logSd * gaussian(random))
    if (value >= min && value <= max)
      return value
  }
  return Math.min(max, Math.max(min, median))
}

/** Uniformly distributed direction on the unit sphere. */
export function unitVector3(random: RandomStream): [number, number, number] {
  for (;;) {
    const v: [number, number, number] = [gaussian(random), gaussian(random), gaussian(random)]
    const length = Math.hypot(...v)
    if (length > 1e-9)
      return [v[0] / length, v[1] / length, v[2] / length]
  }
}
