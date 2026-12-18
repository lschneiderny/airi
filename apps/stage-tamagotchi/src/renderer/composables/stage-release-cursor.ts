/** Where a drag let her go: the release point in window DIP, and when, in epoch milliseconds from `Date.now()`. */
export interface StageRelease {
  point: { x: number, y: number }
  at: number
}

/** The cursor the stage hands the scene: window DIP, and when its source read it, in epoch milliseconds, when known. */
export interface StageCursor {
  x: number
  y: number
  sampledAt?: number
}

/**
 * The cursor the stage sees: the reading with the time its source took it, except after a drag release, where it is the
 * release point, stamped with the release, until a reading its source took after the release arrives. A reading from
 * before it can still be current after the release, because main publishes only changes, the Linux bridge holds its
 * last reading and a compositor message can arrive late, so the stage would read it as a cursor that moved after the
 * drop.
 */
export function cursorAfterRelease(release: StageRelease | null, cursor: { x: number, y: number } | undefined, sampledAt: number | null): StageCursor | undefined {
  if (cursor === undefined)
    return undefined
  if (release && (sampledAt === null || sampledAt <= release.at))
    return { ...release.point, sampledAt: release.at }
  return sampledAt === null ? { x: cursor.x, y: cursor.y } : { x: cursor.x, y: cursor.y, sampledAt }
}
