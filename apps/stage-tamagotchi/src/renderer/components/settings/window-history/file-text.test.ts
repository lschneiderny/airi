import { describe, expect, it } from 'vitest'

import { textParts, visibleText } from './file-text'

describe('text of a private file', () => {
  it.each<[string, string, string[]]>([
    ['ends a part with its last whole line', 'ab\ncd\nefg', ['ab\n', 'cd\n', 'efg']],
    ['splits a longer line', 'abcdefghij', ['abcde', 'fghij']],
    ['keeps a character of two code units whole', 'abcd😀e', ['abcd', '😀e']],
    ['keeps a line end whole', 'abcd\r\ne', ['abcd', '\r\ne']],
    ['shows a short text at once', 'ab\nc', ['ab\nc']],
  ])('%s', (_, text, parts) => {
    expect(textParts(text, 5)).toEqual(parts)
  })

  it('shows what a browser hides, and leaves the rest', () => {
    expect(visibleText('\uFEFFa\u202Eb\u200Dc\0\x1B[31m\rd\u2028\uFE0F\u{E0041}')).toBe('\\u{FEFF}a\\u{202E}b\\u{200D}c\\u{0}\\u{1B}[31m\\u{D}d\\u{2028}\\u{FE0F}\\u{E0041}')
    expect(visibleText('<b>é 漢\t😀</b>\r\n')).toBe('<b>é 漢\t😀</b>\r\n')
  })
})
