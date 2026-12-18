import { describe, expect, it } from 'vitest'

import { createSpeechAccentTracker } from './speech-accents'

const RATE = 16000

/** Syllables: each a 180 ms tone burst at its loudness, over a quiet floor. */
function speech(seconds: number, syllables: { at: number, gain: number }[]): Float32Array {
  const samples = new Float32Array(Math.round(seconds * RATE))
  for (let i = 0; i < samples.length; i++)
    samples[i] = 0.002 * Math.sin(i * 0.37)
  for (const { at, gain } of syllables) {
    const start = Math.round(at * RATE)
    for (let i = 0; i < 0.18 * RATE && start + i < samples.length; i++)
      samples[start + i] += gain * Math.sin(2 * Math.PI * 220 * i / RATE) * Math.min(1, i / (0.02 * RATE))
  }
  return samples
}

const SYLLABLES = [{ at: 0.2, gain: 0.5 }, { at: 0.65, gain: 0.25 }, { at: 1.1, gain: 0.45 }]

describe('createSpeechAccentTracker', () => {
  it('finds each syllable onset with its loudness against the loudest', () => {
    const accents = createSpeechAccentTracker().push(speech(1.5, SYLLABLES), RATE, 0)
    expect(accents.map(accent => accent.at)).toHaveLength(3)
    accents.forEach((accent, index) => expect(Math.abs(accent.at - SYLLABLES[index]!.at)).toBeLessThan(0.04))
    expect(accents[0]!.strength).toBeCloseTo(1, 1)
    expect(accents[1]!.strength).toBeLessThan(0.6)
  })

  it('finds no accent in silence', () => {
    expect(createSpeechAccentTracker().push(new Float32Array(RATE), RATE, 0)).toEqual([])
  })

  it('reads streamed buffers in order with their clip offsets', () => {
    const whole = speech(1.5, SYLLABLES)
    const tracker = createSpeechAccentTracker()
    const half = Math.round(0.5 * RATE)
    const first = tracker.push(whole.subarray(0, half), RATE, 0)
    const rest = tracker.push(whole.subarray(half), RATE, 0.5)
    // The first buffer knows only its own accent; later accents arrive with their buffer at clip times.
    expect(first).toHaveLength(1)
    expect(rest.map(accent => accent.at).every(at => at >= 0.5)).toBe(true)
    expect([...first, ...rest].map(accent => Math.round(accent.at * 10) / 10)).toEqual([0.2, 0.7, 1.1])
  })

  it('reads streamed blocks that split its 10 ms frames within a frame of the whole clip', () => {
    const whole = speech(1.5, SYLLABLES)
    const expected = createSpeechAccentTracker().push(whole, RATE, 0)
    const tracker = createSpeechAccentTracker()
    const found = []
    for (let start = 0; start < whole.length; start += 128)
      found.push(...tracker.push(whole.subarray(start, start + 128), RATE, start / RATE))
    // The reference is the loudest frame heard so far, so an early block may date a rise one frame apart.
    expect(found).toHaveLength(expected.length)
    found.forEach((accent, i) => expect(Math.abs(accent.at - expected[i]!.at)).toBeLessThanOrEqual(0.011))
  })
})
