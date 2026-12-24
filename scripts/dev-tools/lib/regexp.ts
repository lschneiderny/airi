/** `text` with every character that a regular expression reads as syntax escaped, so the pattern matches it literally. */
export function escapeRegExp(text: string): string {
  return text.replaceAll(/[.*+?^${}()|[\]\\]/g, '\\$&')
}
