/** Where a drag let her go: the release point in window DIP, and when, in epoch milliseconds from `Date.now()`. */
export interface StageRelease {
  point: { x: number, y: number }
  at: number
}

/**
 * The cursor the stage sees after a drag release: the release point until a reading its source took after the release
 * arrives. A reading from before it can still be current after the release, because main publishes only changes, the
 * Linux bridge holds its last reading and a compositor message can arrive late, so the stage would read it as a cursor
 * that moved after the drop.
 */
export function cursorAfterRelease<T extends { x: number, y: number }>(release: StageRelease | null, cursor: T | undefined, sampledAt: number | null): T | { x: number, y: number } | undefined {
  if (!release || cursor === undefined)
    return cursor
  return sampledAt !== null && sampledAt > release.at ? cursor : release.point
}
