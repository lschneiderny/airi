import { expect, it } from 'vitest'

import { screencastConcat } from './screencast'

it('shows each frame until the next one and repeats the last for the concat demuxer', () => {
  expect(screencastConcat([{ file: 'a.jpg', timestamp: 10 }, { file: 'b.jpg', timestamp: 10.05 }], 10.5)).toBe([
    'ffconcat version 1.0',
    'file \'a.jpg\'',
    'duration 0.050000',
    'file \'b.jpg\'',
    'duration 0.450000',
    'file \'b.jpg\'',
    '',
  ].join('\n'))
})
