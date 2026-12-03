import { safeParse } from 'valibot'
import { describe, expect, it } from 'vitest'

import { CharacterProfileSchema, DEFAULT_CHARACTER_PROFILE, normalizeHabits } from '.'

describe('idle habits', () => {
  it('clamps the odds, keeps them as stored, and drops what keeps Natural\'s weights', () => {
    expect(normalizeHabits({ families: { 'self-touch': 1.54, 'play': 3, 'tired': -1, 'looking': 1 } })).toEqual({ families: { 'self-touch': 1.54, 'play': 2, 'tired': 0 } })
    expect(normalizeHabits({ families: { upkeep: 1 }, signature: ['', ''] })).toBeUndefined()
    expect(normalizeHabits({})).toBeUndefined()
  })

  it('keeps at most two signature acts, without repeats', () => {
    expect(normalizeHabits({ signature: ['hand-inspect', 'hand-inspect', 'clap', 'thigh-drum'] })).toEqual({ signature: ['hand-inspect', 'clap'] })
  })

  it('stores habits on the card profile', () => {
    const profile = { ...DEFAULT_CHARACTER_PROFILE, habits: { families: { postures: 2 }, signature: ['hands-behind'] } }
    expect(safeParse(CharacterProfileSchema, profile).success).toBe(true)
    expect(safeParse(CharacterProfileSchema, { ...profile, habits: { families: { postures: 2.5 } } }).success).toBe(false)
    expect(safeParse(CharacterProfileSchema, { ...profile, habits: { signature: ['a', 'b', 'c'] } }).success).toBe(false)
  })
})
