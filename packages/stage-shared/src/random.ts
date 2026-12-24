/** Uniform source in [0, 1). Seeded code takes one of these and never calls `Math.random`. */
export type RandomStream = () => number

const MULBERRY32_INCREMENT = 0x6D2B79F5

/** The Mulberry32 output for the state after a draw, in [0, 1). */
function mulberry32Value(state: number): number {
  let bits = Math.imul(state ^ (state >>> 15), state | 1)
  bits ^= bits + Math.imul(bits ^ (bits >>> 7), bits | 61)
  return ((bits ^ (bits >>> 14)) >>> 0) / 2 ** 32
}

/** Normalize a seed to the complete uint32 checkpoint used by Mulberry32. */
export function seedRng(seed: number): number {
  return seed >>> 0
}

/**
 * Advance a Mulberry32 checkpoint once, returning a ticket in [0, 1) and the next checkpoint. The checkpoint is the
 * uint32 state after the draw, so a stored checkpoint resumes the same stream.
 */
export function nextRandom(state: number): readonly [value: number, next: number] {
  const next = (state + MULBERRY32_INCREMENT) >>> 0
  return [mulberry32Value(next), next]
}

/** A Mulberry32 random source from `seed` over `nextRandom`: each call advances the stream once and returns a ticket in [0, 1). */
export function randomSource(seed: number): RandomStream {
  let state = seedRng(seed)
  return () => {
    const [value, next] = nextRandom(state)
    state = next
    return value
  }
}

/**
 * Deterministic Mulberry32 stream; equal seeds replay equal sequences, the same that `randomSource` gives. It keeps
 * its state in the closure, so a draw allocates nothing.
 */
export function createRandomStream(seed: number): RandomStream {
  let state = seedRng(seed)
  return () => {
    state = (state + MULBERRY32_INCREMENT) >>> 0
    return mulberry32Value(state)
  }
}

/**
 * Derives the seed of one indexed stream, so streams stay statistically independent and adding draws to one never
 * shifts another's sequence. Keep indices stable and append new ones.
 */
export function deriveSeed(seed: number, index: number): number {
  // SplitMix32-style finalizer over (seed, index).
  let h = (seed ^ Math.imul(index + 1, 0x9E3779B9)) >>> 0
  h = Math.imul(h ^ (h >>> 16), 0x85EBCA6B)
  h = Math.imul(h ^ (h >>> 13), 0xC2B2AE35)
  return (h ^ (h >>> 16)) >>> 0
}

/** Standard normal draw (Box-Muller); always consumes two uniforms from `random`. */
export function gaussian(random: RandomStream): number {
  const u = 1 - random()
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * random())
}
