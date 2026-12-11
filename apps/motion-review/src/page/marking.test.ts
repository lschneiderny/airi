import type { Mark } from '@proj-airi/lab-tools/t2-3d/review/store'

import { describe, expect, it } from 'vitest'

import { allRows, nextOrder, reviewSessions } from './marking'

const MONDAY = '2026-12-07T18:00:00.000Z'
const FRIDAY = '2026-12-11T18:00:00.000Z'

function mark(session: string, order: number, over: Partial<Mark> = {}): Mark {
  return { kind: 'mark', at: session, session, order, time: 10 + order, part: 'head', word: null, note: null, ...over }
}

describe('reviewSessions', () => {
  it('lists the latest session first and each session\'s marks in the order they were made', () => {
    const sessions = reviewSessions([mark(MONDAY, 2), mark(FRIDAY, 1), mark(MONDAY, 1)])

    expect(sessions.map(session => session.session)).toEqual([FRIDAY, MONDAY])
    expect(sessions[1].rows.map(row => [row.mark.order, row.place])).toEqual([[1, 1], [2, 2]])
  })

  it('keeps a mark that was taken back in its place, without a number', () => {
    const [session] = reviewSessions([mark(FRIDAY, 1), mark(FRIDAY, 3)], [mark(FRIDAY, 2)])

    expect(session.rows.map(row => [row.mark.order, row.place])).toEqual([[1, 1], [2, undefined], [3, 2]])
  })

  it('keeps a session whose every mark was taken back', () => {
    expect(reviewSessions([], [mark(FRIDAY, 1)])).toEqual([{ session: FRIDAY, rows: [{ mark: mark(FRIDAY, 1), place: undefined }] }])
  })
})

describe('nextOrder', () => {
  it('starts a session at 1', () => {
    expect(nextOrder(undefined)).toBe(1)
  })

  it('does not give the order of a mark that was taken back to a new mark', () => {
    const [session] = reviewSessions([mark(FRIDAY, 1)], [mark(FRIDAY, 2)])

    expect(nextOrder(session)).toBe(3)
  })
})

describe('allRows', () => {
  it('lists the marks of every session in the order they were made, and numbers the listed ones through', () => {
    const rows = allRows(reviewSessions([mark(FRIDAY, 1), mark(MONDAY, 1), mark(MONDAY, 3)], [mark(MONDAY, 2)]))

    expect(rows.map(row => [row.mark.session, row.mark.order, row.place])).toEqual([[MONDAY, 1, 1], [MONDAY, 2, undefined], [MONDAY, 3, 2], [FRIDAY, 1, 3]])
  })
})
