/**
 * The key of a press that is one of the page's shortcuts, a letter in lower case. Undefined while a modifier is held
 * or a field is typed in, so a note can hold a space or an "m". The scrubber is a field that takes no text.
 */
export function shortcutKey(event: KeyboardEvent): string | undefined {
  const target = event.target
  if (event.metaKey || event.ctrlKey || event.altKey)
    return undefined
  if ((target instanceof HTMLInputElement && target.type !== 'range') || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement)
    return undefined
  return event.key.length === 1 ? event.key.toLowerCase() : event.key
}
