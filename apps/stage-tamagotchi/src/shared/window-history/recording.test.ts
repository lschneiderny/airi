import type { WindowHistoryRecord } from './recording'

import { describe, expect, it } from 'vitest'

import { encodeWindowHistoryRecord, parseSegmentFileName, segmentFileName } from './recording'
import { BASELINE_LINE, HEADER_LINE, HISTORY_LINES, LATER_LINES, MARKER_SEGMENT_LINES } from './recording.fixtures'

/** Passes a value the compiler would refuse, as a caller with a widened type can. */
function encodeUnchecked(value: unknown): string {
  return encodeWindowHistoryRecord(value as WindowHistoryRecord)
}

describe('window history format 1 at the collection boundary', () => {
  it('writes each record of the format as the documented line', () => {
    for (const line of [HEADER_LINE, BASELINE_LINE, ...HISTORY_LINES, ...LATER_LINES, ...MARKER_SEGMENT_LINES])
      expect(encodeUnchecked(JSON.parse(line))).toBe(`${line}\n`)
  })

  it('refuses private or unknown content without repeating it', () => {
    const canary = 'canary-private-text'
    const [created, loaded, changed, crashed, requested, , geometry] = HISTORY_LINES.map(line => JSON.parse(line))
    const header = JSON.parse(HEADER_LINE)
    const refused: unknown[] = [
      { ...loaded, title: canary },
      { ...loaded, constructor: canary },
      JSON.parse(HISTORY_LINES[1]!.replace('{', `{"__proto__":"${canary}",`)),
      { ...loaded, outcome: canary },
      { ...created, window: { ...created.window, url: canary } },
      { ...created, window: { ...created.window, role: canary } },
      { ...changed, change: canary },
      { ...changed, window: { id: canary, role: 'settings' } },
      { ...crashed, reason: canary },
      { ...requested, target: { property: 'display', display: canary } },
      { ...geometry, to: { ...geometry.to, position: { x: 1, y: 2, pointer: canary } } },
      { ...header, session: canary },
      { ...header, build: { ...header.build, version: `1.0.0-${canary}` } },
      { ...header, build: { ...header.build, commit: canary } },
      { ...header, build: { ...header.build, branch: canary } },
      { ...header, displayBackend: 'kwin' },
      { ...changed, type: canary },
      { ...changed, at: `2026-12-20T10:00:03.000Z ${canary}` },
    ]
    for (const value of refused) {
      expect(() => encodeUnchecked(value)).toThrow('The record does not match window history format 1.')
    }
  })

  it('accepts success only when the host confirmed what it reports', () => {
    const finished = JSON.parse(HISTORY_LINES[5]!)
    expect(() => encodeUnchecked({ ...finished, outcome: 'succeeded' })).toThrow('format 1')
    expect(encodeUnchecked({ ...finished, outcome: 'succeeded', observed: { property: 'display', display: 2 } })).toContain('"succeeded"')
    const geometry = JSON.parse(HISTORY_LINES[6]!)
    expect(() => encodeUnchecked({ ...geometry, to: { size: 'unavailable', position: 'unavailable' } })).toThrow('format 1')
  })

  it('names files by session, segment and state only', () => {
    const active = { session: '0123456789abcdef', segment: 12, state: 'active' } as const
    expect(segmentFileName(active)).toBe('0123456789abcdef-000012.active.jsonl')
    expect(parseSegmentFileName('0123456789abcdef-000012.active.jsonl')).toEqual(active)
    expect(parseSegmentFileName('0123456789abcdef-000012.jsonl')).toEqual({ ...active, state: 'completed' })
    expect(parseSegmentFileName('0123456789abcdef-000012.interrupted.jsonl')).toEqual({ ...active, state: 'interrupted' })
    for (const name of ['0123456789abcdef-12.jsonl', '0123456789abcdef-000000.jsonl', 'notes.jsonl', '0123456789abcdef-000012.jsonl.bak'])
      expect(parseSegmentFileName(name)).toBeNull()
  })
})
