import type { LibraryStyle } from './index'

import { describe, expect, it } from 'vitest'

import { DEFAULT_STYLE, libraryStyleOf, nextLibraryStyles, sanitizeLibraryStyles } from './index'

describe('sanitizeLibraryStyles', () => {
  it('reads a stored value that is not a plain object as no styles', () => {
    for (const value of [undefined, null, 1, 'styles', [{ energy: 0.5, armCarry: 2 }]])
      expect(sanitizeLibraryStyles(value)).toStrictEqual({})
  })

  it('drops entries without numeric fields and clamps the rest', () => {
    expect(sanitizeLibraryStyles({
      'kept': { energy: 0.5, armCarry: -2 },
      'string-field': { energy: '0.5', armCarry: 2 },
      'missing-field': { energy: 0.5 },
      'null': null,
      'array': [0.5, 2],
      'number': 0.5,
      'not-finite': { energy: Number.NaN, armCarry: Number.POSITIVE_INFINITY },
      'out-of-range': { energy: -3, armCarry: 40 },
      'extra-keys': { energy: 0.25, armCarry: 1, speed: 3 },
    })).toStrictEqual({
      'kept': { energy: 0.5, armCarry: -2 },
      'not-finite': { energy: 0, armCarry: 0 },
      'out-of-range': { energy: -1, armCarry: 6 },
      'extra-keys': { energy: 0.25, armCarry: 1 },
    })
  })
})

describe('libraryStyleOf', () => {
  it('reads the calibrated default for a model without a style, including an inherited property name', () => {
    const styles = { a: { energy: 0.5, armCarry: 1 } }
    expect(libraryStyleOf(styles, 'a')).toStrictEqual({ energy: 0.5, armCarry: 1 })
    expect(libraryStyleOf(styles, 'b')).toBe(DEFAULT_STYLE)
    expect(libraryStyleOf(styles, 'constructor')).toBe(DEFAULT_STYLE)
  })
})

describe('nextLibraryStyles', () => {
  const styles: Record<string, LibraryStyle> = { a: { energy: 0.5, armCarry: 1 }, b: { energy: -1, armCarry: 6 } }

  it('refuses an empty model id or a style without numeric fields', () => {
    // A synced action carries whatever another window sent.
    const stringField: unknown = { energy: '1', armCarry: 0 }
    const array: unknown = [1, 0]
    expect(nextLibraryStyles(styles, '', { energy: 0, armCarry: 0 })).toBe('invalid')
    expect(nextLibraryStyles(styles, '', null)).toBe('invalid')
    expect(nextLibraryStyles(styles, 'a', stringField as LibraryStyle)).toBe('invalid')
    expect(nextLibraryStyles(styles, 'a', array as LibraryStyle)).toBe('invalid')
  })

  it('reports no change when the map already holds the result', () => {
    expect(nextLibraryStyles(styles, 'c', null)).toBe('unchanged')
    expect(nextLibraryStyles(styles, 'a', { energy: 0.5, armCarry: 1 })).toBe('unchanged')
    expect(nextLibraryStyles(styles, 'b', { energy: -4, armCarry: 30 })).toBe('unchanged')
  })

  it('returns a new map with the clamped style set or the model removed', () => {
    expect(nextLibraryStyles(styles, 'c', { energy: 2, armCarry: Number.NaN })).toStrictEqual({ ...styles, c: { energy: 1, armCarry: 0 } })
    expect(nextLibraryStyles(styles, 'a', { energy: 0.25, armCarry: 1 })).toStrictEqual({ a: { energy: 0.25, armCarry: 1 }, b: styles.b })
    expect(nextLibraryStyles(styles, 'a', null)).toStrictEqual({ b: styles.b })
    expect(styles).toStrictEqual({ a: { energy: 0.5, armCarry: 1 }, b: { energy: -1, armCarry: 6 } })
  })
})
