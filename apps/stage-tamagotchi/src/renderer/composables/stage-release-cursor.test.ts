import { describe, expect, it } from 'vitest'

import { cursorAfterRelease } from './stage-release-cursor'

describe('cursorAfterRelease', () => {
  const release = { point: { x: 1200, y: 700 }, at: 10_000 }
  const released = { ...release.point, sampledAt: release.at }

  it('shows the release point while the reading predates the release, however late it is read', () => {
    // The press reading, and one taken mid-drag, stay current after the release while the pointer rests.
    expect(cursorAfterRelease(release, { x: 800, y: 700 }, 9_000)).toEqual(released)
    expect(cursorAfterRelease(release, { x: 1070, y: 700 }, 9_990)).toEqual(released)
    expect(cursorAfterRelease(release, { x: 1070, y: 700 }, 10_000)).toEqual(released)
    expect(cursorAfterRelease(release, { x: 800, y: 700 }, null)).toEqual(released)
  })

  it('passes a reading taken after the release, resting or moved', () => {
    expect(cursorAfterRelease(release, { x: 1200, y: 700 }, 10_001)).toEqual({ x: 1200, y: 700, sampledAt: 10_001 })
    expect(cursorAfterRelease(release, { x: 1600, y: 700 }, 10_040)).toEqual({ x: 1600, y: 700, sampledAt: 10_040 })
  })

  it('passes the cursor with its reading time without a release, and nothing without a trusted cursor', () => {
    expect(cursorAfterRelease(null, { x: 800, y: 700 }, 9_000)).toEqual({ x: 800, y: 700, sampledAt: 9_000 })
    expect(cursorAfterRelease(null, { x: 800, y: 700 }, null)).toEqual({ x: 800, y: 700 })
    expect(cursorAfterRelease(release, undefined, 10_040)).toBeUndefined()
  })
})
