import { describe, expect, it } from 'vitest'

import { secondaryFromAddress } from './sides'

describe('secondaryFromAddress', () => {
  it('asks for nothing without the option', () => {
    expect(secondaryFromAddress('')).toBeUndefined()
    expect(secondaryFromAddress('?hang=12')).toBeUndefined()
  })

  it('takes the default hang, or the one the address gives', () => {
    expect(secondaryFromAddress('?secondary')).toEqual({ solver: 'secondary', hangDegrees: 8 })
    expect(secondaryFromAddress('?secondary&hang=0')).toEqual({ solver: 'secondary', hangDegrees: 0 })
    expect(secondaryFromAddress('?secondary&hang=17')).toEqual({ solver: 'secondary', hangDegrees: 17 })
  })

  it('holds the hang to whole degrees from 0 to 30', () => {
    expect(secondaryFromAddress('?secondary&hang=45')?.hangDegrees).toBe(30)
    expect(secondaryFromAddress('?secondary&hang=-3')?.hangDegrees).toBe(0)
    expect(secondaryFromAddress('?secondary&hang=12.6')?.hangDegrees).toBe(13)
    expect(secondaryFromAddress('?secondary&hang=soft')?.hangDegrees).toBe(8)
  })
})
