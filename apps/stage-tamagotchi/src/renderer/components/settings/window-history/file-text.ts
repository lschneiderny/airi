/** The longest part of a text that the page lays out at once. A browser cannot scroll through millions of short lines. */
const MAX_PART_LENGTH = 256 * 1024

/** Splits a text into parts that are quick to show, at the end of a line where it can. Together they are the whole text. */
export function textParts(text: string, maxLength = MAX_PART_LENGTH): string[] {
  const parts: string[] = []
  let start = 0
  while (text.length - start > maxLength) {
    let end = text.lastIndexOf('\n', start + maxLength - 1) + 1
    if (end <= start) {
      end = start + maxLength
      // Keeps the two halves of a character, and those of a line end, together.
      if (/[\uD800-\uDBFF\r]/.test(text[end - 1]!) && end - start > 1)
        end -= 1
    }
    parts.push(text.slice(start, end))
    start = end
  }
  parts.push(text.slice(start))
  return parts
}

/** Control and format characters, and others that a browser draws as nothing. Tabs and line ends stay. */
const INVISIBLE = /\r(?!\n)|[^\P{Cc}\t\n\r]|[\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/gu

/** Writes each invisible character as its code, so that nothing hides in a text or changes its order. */
export function visibleText(text: string): string {
  return text.replace(INVISIBLE, character => `\\u{${character.codePointAt(0)!.toString(16).toUpperCase()}}`)
}
