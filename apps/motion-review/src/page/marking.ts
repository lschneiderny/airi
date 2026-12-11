import type { Mark } from '@proj-airi/lab-tools/t2-3d/review/store'

import { compareDesc } from 'date-fns'

/** One line of a review session's list. */
export interface ReviewRow {
  mark: Mark
  /** The mark's place among the session's listed marks, from 1. Undefined for a mark that was taken back. */
  place: number | undefined
}

/** The marks of one review session, worst first. */
export interface ReviewSession {
  /** The session's name, which is the time it started. */
  session: string
  rows: ReviewRow[]
}

/** True when both name the same mark: a mark is known by its session and its order in it. */
export function sameMark(a: Pick<Mark, 'session' | 'order'>, b: Pick<Mark, 'session' | 'order'>): boolean {
  return a.session === b.session && a.order === b.order
}

/**
 * A scene's review sessions, the latest first, each with its marks in the order the owner made them. `takenBack` are
 * the marks the store keeps as taken back. The page shows them where they were, so each can be put back.
 */
export function reviewSessions(marks: readonly Mark[], takenBack: readonly Mark[] = []): ReviewSession[] {
  const all = [...marks.map(mark => ({ mark, listed: true })), ...takenBack.map(mark => ({ mark, listed: false }))]
  return [...new Set(all.map(({ mark }) => mark.session))]
    .sort((a, b) => compareDesc(a, b))
    .map((session) => {
      let place = 0
      const rows = all
        .filter(({ mark }) => mark.session === session)
        .sort((a, b) => a.mark.order - b.mark.order)
        .map(({ mark, listed }) => ({ mark, place: listed ? ++place : undefined }))
      return { session, rows }
    })
}

/**
 * The order of the session's next mark: one past the highest order any of its rows has. A mark that was taken back
 * keeps its order, so putting it back never lands on a mark made after it.
 */
export function nextOrder(session: ReviewSession | undefined): number {
  return Math.max(0, ...(session?.rows ?? []).map(row => row.mark.order)) + 1
}

/**
 * Every mark of an item in one list, in the order the owner made them, whatever session each was made in. A fix
 * review lists its marks so: all of them count for its answer, and no session replaces another.
 */
export function allRows(sessions: readonly ReviewSession[]): ReviewRow[] {
  let place = 0
  return sessions.toReversed().flatMap(known => known.rows).map(row => ({ mark: row.mark, place: row.place === undefined ? undefined : ++place }))
}
