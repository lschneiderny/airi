import { describe, expect, it } from 'vitest'

import { hangFromAddress } from './sides'

describe('hangFromAddress', () => {
  it('takes the default hang, or the one the address gives', () => {
    expect(hangFromAddress('')).toBe(8)
    expect(hangFromAddress('?hang=0')).toBe(0)
    expect(hangFromAddress('?hang=17')).toBe(17)
  })

  it('holds the hang to whole degrees from 0 to 30', () => {
    expect(hangFromAddress('?hang=45')).toBe(30)
    expect(hangFromAddress('?hang=-3')).toBe(0)
    expect(hangFromAddress('?hang=12.6')).toBe(13)
    expect(hangFromAddress('?hang=soft')).toBe(8)
  })
})
