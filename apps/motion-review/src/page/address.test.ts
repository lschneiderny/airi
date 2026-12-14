import { describe, expect, it } from 'vitest'

import { itemAddress, parseItemAddress } from './address'

describe('parseItemAddress', () => {
  it('reads an item without a moment', () => {
    expect(parseItemAddress('#speak-s3-06e07a6fd30c')).toEqual({ id: 'speak-s3-06e07a6fd30c', startAt: null })
  })

  it('reads a frame and a loop, and round-trips them', () => {
    const address = itemAddress('speak-s3-06e07a6fd30c', { frame: 2044, loop: [1984, 2336] })
    expect(address).toBe('#speak-s3-06e07a6fd30c@2044/1984-2336')
    expect(parseItemAddress(address)).toEqual({ id: 'speak-s3-06e07a6fd30c', startAt: { frame: 2044, loop: [1984, 2336] } })
  })

  it('drops an empty loop but keeps the frame', () => {
    expect(parseItemAddress('#x@10/20-20')).toEqual({ id: 'x', startAt: { frame: 10, loop: null } })
  })
})
