import type { CapturedLibraryFile } from './library'

import { describe, expect, it } from 'vitest'

import { defaultCapturedLibrary } from './default'
import { CAPTURED_CHANNELS, CAPTURED_SCALE, CapturedLibraryError, decodeCapturedLibrary, encodeCaptured, mirrorCapturedFrame } from './library'

const COUNT = CAPTURED_CHANNELS.length
const at = (channel: typeof CAPTURED_CHANNELS[number]) => CAPTURED_CHANNELS.indexOf(channel)

/** A library of one idle clip and one stride whose value in every frame is `frame + channel / 100`. */
function file(samples = 8): CapturedLibraryFile {
  const values = (frames: number) => Float32Array.from({ length: frames * COUNT }, (_, i) => Math.floor(i / COUNT) * 0.01 + (i % COUNT) * 0.0001)
  return {
    version: 1,
    source: { dataset: 'test', license: 'none', attribution: 'none', url: 'https://example.com' },
    channels: [...CAPTURED_CHANNELS],
    idle: [{ id: 'stand', hz: 15, frames: 6, data: encodeCaptured(values(6)) }],
    walk: { id: 'walk', samples, strides: 1, strideSeconds: 1.2, speed: 1, data: encodeCaptured(values(samples)) },
  }
}

describe('captured library', () => {
  it('stores values to one quantisation step and refuses a value outside its range', () => {
    const values = Float32Array.from({ length: COUNT * 4 }, (_, i) => Math.sin(i) * 3)
    const library = decodeCapturedLibrary({ ...file(), idle: [{ id: 'stand', hz: 15, frames: 4, data: encodeCaptured(values) }] })
    library.idle[0].values.forEach((value, i) => expect(Math.abs(value - values[i])).toBeLessThanOrEqual(CAPTURED_SCALE / 2 + 1e-6))
    expect(() => encodeCaptured(Float32Array.of(4))).toThrow(CapturedLibraryError)
  })

  it('mirrors a frame by swapping the arms and negating the sideways offset and the trunk\'s yaw and roll', () => {
    const frame = Float32Array.from({ length: COUNT }, (_, c) => c + 1)
    const mirrored = new Float32Array(COUNT)
    mirrorCapturedFrame(frame, 0, mirrored, 0)
    expect(mirrored[at('pelvisSide')]).toBe(-frame[at('pelvisSide')])
    expect(mirrored[at('pelvisY')]).toBe(frame[at('pelvisY')])
    expect(mirrored[at('upperYaw')]).toBe(-frame[at('upperYaw')])
    expect(mirrored[at('upperPitch')]).toBe(frame[at('upperPitch')])
    expect(mirrored[at('headRoll')]).toBe(-frame[at('headRoll')])
    expect(mirrored[at('leftElbow')]).toBe(frame[at('rightElbow')])
    expect(mirrored[at('rightAbduct')]).toBe(frame[at('leftAbduct')])
    const back = new Float32Array(COUNT)
    mirrorCapturedFrame(mirrored, 0, back, 0)
    expect([...back]).toEqual([...frame])
  })

  it('follows each idle clip and each stride with its mirror image, the mirrored stride starting at its own left heel strike', () => {
    const library = decodeCapturedLibrary(file())
    expect(library.idle.map(clip => clip.id)).toEqual(['stand', 'stand-mirrored'])
    expect(library.idle[1].mean[at('pelvisSide')]).toBeCloseTo(-library.idle[0].mean[at('pelvisSide')], 6)
    expect(library.idle[0].mean[at('leftFlex')]).toBeCloseTo(library.idle[1].mean[at('rightFlex')], 6)
    expect(library.walk.strides).toBe(2)
    // Row 0 of the mirrored stride is row 4 of the stored one, half a stride on, where the stored right heel strikes.
    const { values } = library.walk
    expect(values[8 * COUNT + at('pelvisY')]).toBeCloseTo(values[4 * COUNT + at('pelvisY')], 6)
    expect(values[8 * COUNT + at('hipsYaw')]).toBeCloseTo(-values[4 * COUNT + at('hipsYaw')], 6)
  })

  it('refuses a file built for other channels, another version, or with nothing to play', () => {
    expect(() => decodeCapturedLibrary({ ...file(), channels: CAPTURED_CHANNELS.slice(1) })).toThrow('rebuild it')
    expect(() => decodeCapturedLibrary({ ...file(), version: 2 as 1 })).toThrow(CapturedLibraryError)
    expect(() => decodeCapturedLibrary({ ...file(), idle: [] })).toThrow('no idle clip')
    expect(() => decodeCapturedLibrary(file(7))).toThrow('no walk stride')
  })

  it('ships stands on both feet and on each, and strides at a walking pace', () => {
    const library = defaultCapturedLibrary()
    const sides = library.idle.map(clip => clip.mean[at('pelvisSide')])
    expect(sides.some(side => side > 0.15)).toBe(true)
    expect(sides.some(side => side < -0.15)).toBe(true)
    expect(sides.some(side => Math.abs(side) < 0.08)).toBe(true)
    expect(library.walk.strides).toBeGreaterThanOrEqual(8)
    expect(library.walk.strideSeconds).toBeGreaterThan(0.9)
    expect(library.walk.strideSeconds).toBeLessThan(1.6)
    // A person's arms hang within a few degrees of their sides.
    expect(library.hangAbduct * 180 / Math.PI).toBeGreaterThan(0)
    expect(library.hangAbduct * 180 / Math.PI).toBeLessThan(8)
  })
})
