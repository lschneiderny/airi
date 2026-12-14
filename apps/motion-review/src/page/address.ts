/** Where the address opens a replay: a run frame to pause on, and a loop of run frames, first and last inclusive. */
export interface StartAt {
  readonly frame: number
  readonly loop: readonly [number, number] | null
}

/**
 * Reads the item and the moment from the address's hash: `#<id>`, `#<id>@<frame>` or `#<id>@<frame>/<from>-<to>`.
 * Frames are run frames, warm-up included, as a replay's clock counts them. A moment that does not parse is dropped and
 * the item opens as it would without one.
 */
export function parseItemAddress(hash: string): { id: string, startAt: StartAt | null } {
  const text = decodeURIComponent(hash.replace(/^#/, ''))
  const match = /^(.*)@(\d+)(?:\/(\d+)-(\d+))?$/.exec(text)
  if (!match)
    return { id: text, startAt: null }
  const [, id, frame, from, to] = match
  const loop = from !== undefined && Number(to) > Number(from) ? [Number(from), Number(to)] as const : null
  return { id, startAt: { frame: Number(frame), loop } }
}

/** The hash that opens `id` at `startAt`, the inverse of `parseItemAddress`. */
export function itemAddress(id: string, startAt: StartAt | null = null): string {
  const moment = startAt ? `@${startAt.frame}${startAt.loop ? `/${startAt.loop[0]}-${startAt.loop[1]}` : ''}` : ''
  return `#${encodeURIComponent(id)}${moment}`
}
