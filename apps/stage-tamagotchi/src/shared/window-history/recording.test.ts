import type { WindowHistoryRecord } from './recording'

import { describe, expect, it } from 'vitest'

import { encodeWindowHistoryRecord, parseSegmentFileName, parseWindowHistoryRecord, segmentFileName } from './recording'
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

  it('names a version only in a form that a release has, and a nightly only with the commit it was built from', () => {
    const header = JSON.parse(HEADER_LINE)
    const { commit } = header.build
    const accepts = (build: object) => parseWindowHistoryRecord({ ...header, build: { ...header.build, ...build } }) !== null

    for (const version of ['0.16.2', '2026.12.0', '0.9.0-beta.7', '0.14.0-rc.1', '0.13.1-dev.821'])
      expect(accepts({ version, commit: 'unavailable' }), version).toBe(true)
    // The commit of a nightly runs to its first letter after eight characters, or to its end without one.
    expect(accepts({ version: '2026.12.0-nightly.20261228.0123456789012f', commit: '0123456789012f456789012345678901234567ab' })).toBe(true)
    expect(accepts({ version: `2026.12.0-nightly.20261228.${'1'.repeat(40)}`, commit: '1'.repeat(40) })).toBe(true)

    for (const version of [
      '2026.12.0-beta.cafe',
      '2026.12.0-dev.821.13eef81',
      '2026.12.0-nightly.cafe',
      '2026.12.0-nightly.20261228.deadbeefa',
      '2026.12.0-nightly.20261228.03b70720d6',
      '2026.12.0-nightly.20261328.03b70720d',
      '2026.11.0-nightly.20261228.03b70720d',
      '2026.12.1-nightly.20261228.03b70720d',
    ])
      expect(accepts({ version, commit }), version).toBe(false)
    expect(accepts({ commit: 'unavailable' })).toBe(false)
    expect(accepts({ version: 'unavailable', commit: 'unavailable' })).toBe(true)
  })

  it('takes only the lifecycle of the window that reviews a capture', () => {
    const [navigation, dialog, action, created, marker] = LATER_LINES.map(line => JSON.parse(line))
    const preview = { id: 9, role: 'capture-preview' }
    for (const line of [HISTORY_LINES[1]!, HISTORY_LINES[2]!, HISTORY_LINES[3]!])
      expect(encodeUnchecked({ ...JSON.parse(line), window: preview })).toContain('"capture-preview"')

    for (const record of [navigation, dialog, action, JSON.parse(HISTORY_LINES[4]!), JSON.parse(HISTORY_LINES[5]!)])
      expect(() => encodeUnchecked({ ...record, window: preview }), record.type).toThrow('format 1')
    for (const ui of [{ destination: 'developers' }, { dialogs: [] }, { dialogs: ['bug-report'] }]) {
      const window = { ...created.window, ...ui }
      expect(() => encodeUnchecked({ ...created, window })).toThrow('format 1')
      expect(() => encodeUnchecked({ ...JSON.parse(BASELINE_LINE), windows: [window] })).toThrow('format 1')
      expect(() => encodeUnchecked({ ...marker, windows: [window] })).toThrow('format 1')
    }
  })

  it('accepts success only when the host confirmed what it reports', () => {
    const finished = JSON.parse(HISTORY_LINES[5]!)
    expect(() => encodeUnchecked({ ...finished, outcome: 'succeeded' })).toThrow('format 1')
    expect(encodeUnchecked({ ...finished, outcome: 'succeeded', observed: { property: 'display', display: 2 } })).toContain('"succeeded"')
    const geometry = JSON.parse(HISTORY_LINES[6]!)
    expect(() => encodeUnchecked({ ...geometry, to: { size: 'unavailable', position: 'unavailable' } })).toThrow('format 1')
  })

  it('ties an operation to the properties that its action sets', () => {
    const values = {
      'position': { property: 'position', x: 1, y: 2 },
      'size': { property: 'size', width: 3, height: 4 },
      'bounds': { property: 'bounds', x: 1, y: 2, width: 3, height: 4 },
      'display': { property: 'display', display: 2 },
      'fullscreen': { property: 'fullscreen', enabled: true },
      'always-on-top': { property: 'always-on-top', enabled: true },
    }
    const geometry = ['position', 'size', 'bounds']
    /** What each action can ask for and confirm, and what a read can find when it did not succeed. */
    const actions = {
      'place': { sets: ['position', 'bounds'], reads: geometry },
      'floating-chat-move': { sets: ['position', 'bounds'], reads: geometry },
      'resize': { sets: ['size', 'bounds'], reads: geometry },
      'tray-layout': { sets: geometry, reads: geometry },
      'display-hand-off': { sets: ['display'], reads: ['display'] },
      'fullscreen': { sets: ['fullscreen'], reads: ['fullscreen'] },
      'pin': { sets: ['always-on-top'], reads: ['always-on-top'] },
    }
    const requested = JSON.parse(HISTORY_LINES[4]!)
    const finished = JSON.parse(HISTORY_LINES[5]!)
    const accepted = (record: object) => Object.entries(values)
      .filter(([, value]) => parseWindowHistoryRecord({ ...record, ...('target' in record ? { target: value } : { observed: value }) }))
      .map(([property]) => property)

    for (const [action, { sets, reads }] of Object.entries(actions)) {
      expect(accepted({ ...requested, action }), `${action} target`).toEqual(sets)
      expect(accepted({ ...finished, action, outcome: 'succeeded' }), `${action} success`).toEqual(sets)
      expect(accepted({ ...finished, action, outcome: 'failed' }), `${action} failure`).toEqual(reads)
    }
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
