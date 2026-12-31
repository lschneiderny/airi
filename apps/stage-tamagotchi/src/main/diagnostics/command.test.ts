import type { Buffer } from 'node:buffer'

import { appendFile, chmod, mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { Writable } from 'node:stream'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { BASELINE_LINE, FIXTURE_SESSION, HEADER_LINE, HISTORY_LINES, LATER_LINES, MARKER_SEGMENT_LINES } from '../../shared/window-history/recording.fixtures'
import { FIXTURE_NOW_MS, headerLine, runCommand, temporaryDirectory, writeSegment } from './command.test-helper'

/** Text output of `history` and `summary` starts with it on stderr. */
const SELECTION_LINE = 'airi-diagnostics: release 7, version 2026.12.0, from the installed AIRI.\n'

let directory: string

beforeEach(async () => {
  directory = await temporaryDirectory()
})

afterEach(async () => {
  await rm(directory, { recursive: true, force: true })
})

describe('airi-diagnostics history', () => {
  it('prints every record of a supplied recording as JSON, also the records of later releases', async () => {
    await writeSegment(directory, 1, [HEADER_LINE, BASELINE_LINE, ...LATER_LINES])
    await writeSegment(directory, 2, MARKER_SEGMENT_LINES)

    const result = await runCommand(['history', '--recording', directory, '--json'])

    expect(result.stderr).toBe('')
    expect(result.code).toBe(0)
    const output = JSON.parse(result.stdout)
    expect(output.command).toBe('history')
    expect(output.errors).toEqual([])
    expect(output.notices).toEqual([])
    expect(output.entries).toEqual([
      ...[HEADER_LINE, BASELINE_LINE, ...LATER_LINES].map(line => ({ session: FIXTURE_SESSION, segment: 1, record: JSON.parse(line) })),
      ...MARKER_SEGMENT_LINES.map(line => ({ session: FIXTURE_SESSION, segment: 2, record: JSON.parse(line) })),
    ])
  })

  it('prints a readable line for each record', async () => {
    const signaled = JSON.stringify({ ...JSON.parse(HISTORY_LINES[6]!), seq: 17, at: '2026-12-20T10:00:12.000Z', endedBy: 'signal' })
    const pinLost = JSON.stringify({ ...JSON.parse(HISTORY_LINES[2]!), seq: 18, at: '2026-12-20T10:00:13.000Z', change: 'always-on-top-unavailable' })
    await writeSegment(directory, 1, [HEADER_LINE, BASELINE_LINE, ...HISTORY_LINES, signaled, pinLost])

    const result = await runCommand(['history', '--recording', directory])

    expect(result.code).toBe(0)
    const lines = result.stdout.trimEnd().split('\n')
    expect(lines).toContain('2026-12-20T10:00:00.000Z  segment 1 of session 0123456789abcdef starts (recording-enabled), AIRI 2026.12.0-nightly.20261228.03b70720d, release 1766916000000, commit 03b70720d603b70720d603b70720d603b70720d6, Electron 43.8.13, linux, linux-wayland, stage mode window')
    expect(lines).toContain('  settings #2: visible, not focused, size 960x720, position unavailable, loaded, always on top unavailable, showing developers, dialog bug-report')
    expect(lines).toContain('  display #2: 1920x1080 at -1920,0, work area unavailable, scale unavailable')
    expect(lines).toContain('2026-12-20T10:00:03.000Z  floating-chat #3 blurred')
    expect(lines).toContain('2026-12-20T10:00:13.000Z  floating-chat #3 always-on-top-unavailable')
    expect(lines).toContain('2026-12-20T10:00:06.000Z  main #1 display-hand-off timed-out after 1000 ms, observed unavailable (operation 1)')
    expect(lines).toContain('2026-12-20T10:00:07.000Z  main #1 drag succeeded after 640 ms, from 450x600 at -1200.5,80 to 450x600 at 40,80, end inferred from a quiet period')
    expect(lines).toContain('2026-12-20T10:00:12.000Z  main #1 drag succeeded after 640 ms, from 450x600 at -1200.5,80 to 450x600 at 40,80, end signaled')
    expect(lines).toContain('  floating-chat #3: hidden, not focused, size 420x640, position unavailable, loading, always on top, dialogs unavailable')
    expect(lines).toContain('  main #1: visible, focused, size 450x600 at -1200.5,80, loaded, always on top, showing stage')
    expect(lines).toContain('2026-12-20T10:00:10.000Z  gap: 3 records lost (queue-full) from 2026-12-20T10:00:09.100Z to 2026-12-20T10:00:09.900Z')
  })
})

describe('airi-diagnostics on imperfect recordings', () => {
  it('keeps the valid records around malformed ones and exits with their code', async () => {
    const [created, loaded, changed, crashed] = HISTORY_LINES as [string, string, string, string]
    await writeSegment(directory, 1, [
      HEADER_LINE,
      BASELINE_LINE,
      created,
      '{"type":"window-changed"',
      loaded.replace('"failed"', '"exploded"'),
      changed,
      changed,
      HEADER_LINE.replace('"seq":1,', '"seq":6,'),
      crashed.replace('10:00:04', '09:59:59'),
      `"${'x'.repeat(1024 * 1024)}"`,
      crashed,
    ])

    const result = await runCommand(['history', '--recording', directory, '--json'])

    const output = JSON.parse(result.stdout)
    expect(output.entries.map(({ record }: { record: unknown }) => record)).toEqual([HEADER_LINE, BASELINE_LINE, created, changed, crashed].map(line => JSON.parse(line)))
    expect(output.errors).toEqual([
      { code: 'malformed-record', session: FIXTURE_SESSION, segment: 1, reason: 'invalid-record', count: 2, firstLine: 4 },
      { code: 'malformed-record', session: FIXTURE_SESSION, segment: 1, reason: 'out-of-order', count: 2, firstLine: 7 },
      { code: 'malformed-record', session: FIXTURE_SESSION, segment: 1, reason: 'unexpected-record', count: 1, firstLine: 8 },
      { code: 'malformed-record', session: FIXTURE_SESSION, segment: 1, reason: 'oversized-line', count: 1, firstLine: 10 },
    ])
    expect(result.code).toBe(4)

    const text = await runCommand(['history', '--recording', directory])
    expect(text.code).toBe(4)
    expect(text.stderr).toContain(`error malformed-record: Segment 1 of session ${FIXTURE_SESSION} has 2 malformed lines (invalid-record), the first at line 4.`)
  })

  it('reports a segment that no header or baseline explains', async () => {
    await writeSegment(directory, 1, [BASELINE_LINE])
    await writeSegment(directory, 2, [headerLine(3), BASELINE_LINE])
    await writeSegment(directory, 3, [headerLine(3), HISTORY_LINES[0]!])
    await writeSegment(directory, 4, [])
    await writeSegment(directory, 5, [headerLine(5), BASELINE_LINE], { tail: HISTORY_LINES[0]!.slice(0, 40) })
    await writeSegment(directory, 6, [headerLine(6, { startedBy: 'marker' }), BASELINE_LINE])
    // Neither the baseline nor the change is evidence here, and their numbers do not hide the marker behind them.
    const marker = MARKER_SEGMENT_LINES[1]!.replace('"seq":21', '"seq":3')
    await writeSegment(directory, 7, [headerLine(7, { startedBy: 'marker' }), BASELINE_LINE, HISTORY_LINES[2]!, marker])

    const result = await runCommand(['history', '--recording', directory, '--json'])

    expect(result.code).toBe(4)
    const { entries, errors } = JSON.parse(result.stdout)
    expect(entries.filter(({ segment }: { segment: number }) => segment >= 6).map(({ segment, record }: { segment: number, record: { type: string } }) => [segment, record.type])).toEqual([[6, 'header'], [7, 'header'], [7, 'marker']])
    expect(errors.find(({ segment }: { segment: number }) => segment === 6)).toMatchObject({ count: 1, firstLine: 2 })
    expect(errors.map(({ segment, reason }: { segment: number, reason: string }) => [segment, reason])).toEqual([
      [1, 'invalid-header'],
      [2, 'identity-mismatch'],
      [3, 'missing-baseline'],
      [4, 'invalid-header'],
      [5, 'unterminated-line'],
      [6, 'missing-baseline'],
      [7, 'missing-baseline'],
    ])
  })

  it('reports an open or interrupted segment that ends before its baseline or marker', async () => {
    await writeSegment(directory, 1, [HEADER_LINE], { state: 'interrupted' })
    await writeSegment(directory, 2, [headerLine(2, { startedBy: 'marker' })], { state: 'interrupted' })
    await writeSegment(directory, 3, [headerLine(3)], { state: 'interrupted', tail: BASELINE_LINE.slice(0, 40) })
    await writeSegment(directory, 4, [], { state: 'interrupted' })
    await writeSegment(directory, 5, [headerLine(5)], { state: 'active' })

    const json = await runCommand(['history', '--recording', directory, '--json'])

    const output = JSON.parse(json.stdout)
    expect(json.code).toBe(0)
    expect(output.errors).toEqual([])
    expect(output.notices.map(({ code, segment }: { code: string, segment: number }) => [segment, code])).toEqual([
      [1, 'interrupted-segment'],
      [1, 'incomplete-segment'],
      [2, 'interrupted-segment'],
      [2, 'incomplete-segment'],
      [3, 'interrupted-segment'],
      [3, 'incomplete-segment'],
      [3, 'incomplete-tail'],
      [4, 'interrupted-segment'],
      [4, 'incomplete-segment'],
      [5, 'incomplete-segment'],
    ])

    const text = await runCommand(['history', '--recording', directory])
    expect(text.stderr).toContain(`notice incomplete-segment: Segment 1 of session ${FIXTURE_SESSION} has no baseline or marker, so it does not show the windows at its start.\n`)
  })

  it('names an unsupported version before it looks at the rest, and still reads the other segments', async () => {
    await writeSegment(directory, 1, ['{"format":"airi-window-history","version":2,"payload":{"future":true}}', '{"type":"from-the-future"}'])
    await writeSegment(directory, 2, [headerLine(2), BASELINE_LINE])

    const json = await runCommand(['history', '--recording', directory, '--json'])

    const output = JSON.parse(json.stdout)
    expect(json.code).toBe(5)
    expect(output.errors).toEqual([{ code: 'unsupported-recording-version', session: FIXTURE_SESSION, segment: 1, encountered: 2, supported: [1] }])
    expect(output.entries).toHaveLength(2)

    const text = await runCommand(['history', '--recording', directory])
    expect(text.code).toBe(5)
    expect(text.stderr).toBe(`${SELECTION_LINE}error unsupported-recording-version: Segment 1 of session ${FIXTURE_SESSION} uses recording format 2. This command supports 1.\n`)
  })

  it('bounds the listed problems, counts the rest and still names a version that comes last', async () => {
    const faulty = Array.from({ length: 1026 }, (_, index) => 2 * (index + 1))
    await Promise.all(faulty.map(segment => writeSegment(directory, segment, ['damaged'])))
    await writeSegment(directory, 2054, ['{"format":"airi-window-history","version":2}'])

    const json = await runCommand(['summary', '--recording', directory, '--json'])

    const output = JSON.parse(json.stdout)
    expect(json.code).toBe(5)
    expect(output.notices).toHaveLength(1024)
    expect(output.errors).toHaveLength(1025)
    expect(output.errors.at(-1)).toEqual({ code: 'unsupported-recording-version', session: FIXTURE_SESSION, segment: 2054, encountered: 2, supported: [1] })
    expect(output.omitted).toEqual({ notices: { 'missing-segments': 3 }, errors: { 'malformed-record': 2 } })

    const text = await runCommand(['summary', '--recording', directory])
    expect(text.code).toBe(5)
    expect(text.stderr).toContain('notice missing-segments: 3 more are not listed.\n')
    expect(text.stderr).toContain('error malformed-record: 2 more are not listed.\n')
    expect(text.stderr).toContain('uses recording format 2. This command supports 1.\n')

    const lookup = await runCommand(['history', '--recording', directory, '--marker', `${FIXTURE_SESSION}-9`, '--json'])
    const { errors, omitted } = JSON.parse(lookup.stdout)
    expect(lookup.code).toBe(5)
    expect(errors).toHaveLength(1026)
    expect(errors.at(-1)).toEqual({ code: 'marker-not-found' })
    expect(omitted.errors).toEqual({ 'malformed-record': 2 })
  })

  it('reports missing segments and accepts the incomplete last line of an open or interrupted segment', async () => {
    const tail = HISTORY_LINES[1]!.slice(0, 50)
    await writeSegment(directory, 3, [headerLine(3), BASELINE_LINE, HISTORY_LINES[0]!], { state: 'interrupted', tail })
    await writeSegment(directory, 6, [headerLine(6), BASELINE_LINE], { state: 'active', tail })

    const json = await runCommand(['history', '--recording', directory, '--json'])

    const output = JSON.parse(json.stdout)
    expect(json.code).toBe(0)
    expect(output.entries).toHaveLength(5)
    expect(output.errors).toEqual([])
    expect(output.notices).toEqual([
      { code: 'missing-segments', session: FIXTURE_SESSION, first: 1, last: 2 },
      { code: 'interrupted-segment', session: FIXTURE_SESSION, segment: 3 },
      { code: 'incomplete-tail', session: FIXTURE_SESSION, segment: 3 },
      { code: 'missing-segments', session: FIXTURE_SESSION, first: 4, last: 5 },
      { code: 'incomplete-tail', session: FIXTURE_SESSION, segment: 6 },
    ])

    const text = await runCommand(['history', '--recording', directory])
    expect(text.stderr).toContain(`notice missing-segments: Segments 1 to 2 of session ${FIXTURE_SESSION} are not in this recording.`)
  })

  it('reads only regular files, whatever else has the name of a segment', async () => {
    await writeSegment(directory, 1, [HEADER_LINE, BASELINE_LINE], { state: 'active' })
    await mkdir(join(directory, `${FIXTURE_SESSION}-000001.jsonl`))
    await mkdir(join(directory, `${FIXTURE_SESSION}-000002.jsonl`))

    const { code, stdout } = await runCommand(['history', '--recording', directory, '--json'])

    const output = JSON.parse(stdout)
    expect(output.errors).toEqual([])
    expect(output.notices).toEqual([])
    expect(output.entries).toHaveLength(2)
    expect(code).toBe(0)
  })

  it('refuses a recording that it cannot read or that holds no segment', async () => {
    await writeFile(join(directory, 'canary-notes.jsonl'), 'canary')
    for (const recording of [directory, join(directory, 'canary-missing')]) {
      const json = await runCommand(['history', '--recording', recording, '--json'])
      expect(json.code).toBe(3)
      expect(JSON.parse(json.stdout).errors).toEqual([{ code: 'recording-not-found' }])
      const text = await runCommand(['history', '--recording', recording])
      expect(text.code).toBe(3)
      expect(text.stderr).toBe(`${SELECTION_LINE}error recording-not-found: There is no window history in the selected location.\n`)
    }
  })
})

describe('airi-diagnostics while AIRI writes', () => {
  /** Enough records that the command prints its first chunk before it reaches the end of the file. */
  function manyChanges(firstSeq: number, count = 2000): string[] {
    return Array.from({ length: count }, (_, index) => HISTORY_LINES[2]!.replace('"seq":5', `"seq":${firstSeq + index}`))
  }

  /** Runs `change` when the first text reaches the reader, so the files change in the middle of the read. */
  function duringRead(change: () => Promise<void>): { stdout: Writable, text: () => string } {
    let text = ''
    let changed = false
    const stdout = new Writable({
      write(chunk: Buffer, _encoding, done) {
        text += chunk.toString('utf8')
        const step = changed ? Promise.resolve() : change()
        changed = true
        void step.then(() => done(), done)
      },
    })
    return { stdout, text: () => text }
  }

  it('follows a segment that grows, completes and rotates during the read', async () => {
    const late = HISTORY_LINES[2]!.replace('"seq":5', '"seq":5000')
    const active = await writeSegment(directory, 1, [HEADER_LINE, BASELINE_LINE, ...manyChanges(3)], { state: 'active', tail: late.slice(0, 60) })
    const { stdout, text } = duringRead(async () => {
      await appendFile(active, `${late.slice(60)}\n`)
      await rename(active, active.replace('.active.', '.'))
      await writeSegment(directory, 2, [headerLine(2, { seq: 5001 }), BASELINE_LINE.replace('"seq":2', '"seq":5002')], { state: 'active', tail: late.slice(0, 60) })
    })

    const { code } = await runCommand(['history', '--recording', directory, '--json'], { stdout })

    const output = JSON.parse(text())
    expect(code).toBe(0)
    expect(output.entries.map(({ record }: { record: { seq: number } }) => record.seq)).toEqual([1, 2, ...Array.from({ length: 2000 }, (_, index) => index + 3), 5000, 5001, 5002])
    expect(output.notices).toEqual([{ code: 'incomplete-tail', session: FIXTURE_SESSION, segment: 2 }])
    expect(output.errors).toEqual([])
  })

  it('finds segments that were renamed or listed late, and reports one that retention removed', async () => {
    await writeSegment(directory, 1, [HEADER_LINE, BASELINE_LINE, ...manyChanges(3)])
    const removed = await writeSegment(directory, 3, [headerLine(3), BASELINE_LINE])
    const active = await writeSegment(directory, 4, [headerLine(4), BASELINE_LINE], { state: 'active' })
    const { stdout, text } = duringRead(async () => {
      await writeSegment(directory, 2, [headerLine(2), BASELINE_LINE])
      await rm(removed)
      await rename(active, active.replace('.active.', '.'))
    })

    const { code } = await runCommand(['history', '--recording', directory, '--json'], { stdout })

    const output = JSON.parse(text())
    expect(code).toBe(0)
    expect(output.entries.filter(({ record }: { record: { type: string } }) => record.type === 'header').map(({ segment }: { segment: number }) => segment)).toEqual([1, 2, 4])
    expect(output.notices).toEqual([{ code: 'removed-segment', session: FIXTURE_SESSION, segment: 3 }])
  })

  it('reads on after a clear that leaves a gap behind the listed segments', async () => {
    const later = 'aaaaaaaaaaaaaaaa'
    const at = '2026-12-20T11:00:00.000Z'
    await writeSegment(directory, 1, [HEADER_LINE, BASELINE_LINE, ...manyChanges(3)])
    await writeSegment(directory, 1, [headerLine(1, { session: later, at }), BASELINE_LINE.replace('2026-12-20T10:00:00.000Z', at)], { session: later })
    const { stdout, text } = duringRead(async () => {
      const cleared = await writeSegment(directory, 2, [headerLine(2), BASELINE_LINE], { state: 'active' })
      await rm(cleared)
      await writeSegment(directory, 3, [headerLine(3, { startedBy: 'history-cleared' }), BASELINE_LINE], { state: 'active' })
    })

    const { code } = await runCommand(['history', '--recording', directory, '--json'], { stdout })

    const output = JSON.parse(text())
    expect(code).toBe(0)
    expect(output.entries.filter(({ record }: { record: { type: string } }) => record.type === 'header').map(({ session, segment }: { session: string, segment: number }) => [session, segment])).toEqual([[FIXTURE_SESSION, 1], [FIXTURE_SESSION, 3], [later, 1]])
    expect(output.notices).toEqual([{ code: 'missing-segments', session: FIXTURE_SESSION, first: 2, last: 2 }])
  })

  it('orders sessions by their start, reads a doubled segment once and keeps going after an unreadable one', async () => {
    const later = 'aaaaaaaaaaaaaaaa'
    const earlier = 'ffffffffffffffff'
    await writeSegment(directory, 1, [headerLine(1, { session: later, at: '2026-12-20T11:00:00.000Z' }), BASELINE_LINE.replace('10:00:00', '11:00:00')], { session: later })
    await writeSegment(directory, 1, [headerLine(1, { session: earlier }), BASELINE_LINE], { session: earlier })
    await writeSegment(directory, 1, [headerLine(1, { session: earlier })], { session: earlier, state: 'active' })
    await chmod(await writeSegment(directory, 2, [headerLine(2, { session: earlier }), BASELINE_LINE], { session: earlier }), 0)

    const result = await runCommand(['history', '--recording', directory, '--json'])

    const output = JSON.parse(result.stdout)
    expect(output.entries.map(({ session }: { session: string }) => session)).toEqual([earlier, earlier, later, later])
    expect(output.errors).toEqual([{ code: 'segment-unreadable', session: earlier, segment: 2 }])
    expect(result.code).toBe(3)
  })
})

describe('airi-diagnostics profiles', () => {
  async function profile(path: string, session: string): Promise<string> {
    const history = join(directory, path, 'window-history')
    await mkdir(history, { recursive: true })
    await writeSegment(history, 1, [headerLine(1, { session }), BASELINE_LINE], { session })
    return join(directory, path)
  }

  async function sessionsOf(args: string[], options: Parameters<typeof runCommand>[1] = {}): Promise<string[]> {
    const { stdout } = await runCommand(['summary', '--json', ...args], options)
    return JSON.parse(stdout).sessions.map(({ session }: { session: string }) => session)
  }

  it('resolves the default, overridden and explicit profile, and lets a recording folder win over the override', async () => {
    const linux = '1111111111111111'
    const xdg = '2222222222222222'
    const mac = '3333333333333333'
    const overridden = '4444444444444444'
    const explicit = '5555555555555555'
    const copied = '6666666666666666'
    await profile('.config/ai.moeru.airi', linux)
    await profile('xdg/ai.moeru.airi', xdg)
    await profile('Library/Application Support/ai.moeru.airi', mac)
    const overridePath = await profile('override', overridden)
    await profile('explicit', explicit)
    const recording = join(await profile('copy', copied), 'window-history')
    const env = { APP_USER_DATA_PATH: ` ${overridePath} ` }

    expect(await sessionsOf([], { homedir: directory })).toEqual([linux])
    expect(await sessionsOf([], { homedir: directory, env: { XDG_CONFIG_HOME: join(directory, 'xdg'), APP_USER_DATA_PATH: ' ' } })).toEqual([xdg])
    expect(await sessionsOf([], { homedir: directory, platform: 'darwin' })).toEqual([mac])
    expect(await sessionsOf([], { homedir: directory, env })).toEqual([overridden])
    expect(await sessionsOf(['--profile', 'explicit'], { cwd: directory, env })).toEqual([explicit])
    expect(await sessionsOf(['--recording', recording], { homedir: directory, env })).toEqual([copied])
  })

  it('leaves local segments out once they are 14 days old, and reads a copy of any age', async () => {
    const path = await profile('local', FIXTURE_SESSION)
    const history = join(path, 'window-history')
    await writeSegment(history, 2, [headerLine(2, { at: '2026-12-20T10:00:00.001Z' }), BASELINE_LINE.replace('00.000Z', '00.001Z')])
    const nowMs = Date.parse('2027-01-03T10:00:00.000Z')

    const local = JSON.parse((await runCommand(['history', '--profile', path, '--json'], { nowMs })).stdout)
    const copy = JSON.parse((await runCommand(['history', '--recording', history, '--json'], { nowMs })).stdout)

    expect(local.entries.map(({ segment }: { segment: number }) => segment)).toEqual([2, 2])
    expect(local.notices).toEqual([{ code: 'expired-segments', session: FIXTURE_SESSION, count: 1 }])
    expect(copy.entries.map(({ segment }: { segment: number }) => segment)).toEqual([1, 1, 2, 2])
    expect(copy.notices).toEqual([])
  })

  it('changes nothing in a profile or a recording', async () => {
    const path = await profile('local', FIXTURE_SESSION)
    const history = join(path, 'window-history')
    await writeSegment(history, 2, [headerLine(2), BASELINE_LINE, 'damaged'], { state: 'active', tail: '{"type"' })
    const read = async (): Promise<unknown> => Promise.all((await readdir(path, { recursive: true })).sort().map(async (name) => {
      const file = join(path, name)
      const { mtimeMs, ctimeMs, mode, size } = await stat(file)
      return { name, mtimeMs, ctimeMs, mode, size, content: name.endsWith('.jsonl') ? await readFile(file, 'utf8') : null }
    }))
    const before = await read()
    for (const source of [['--profile', path], ['--recording', history]]) {
      for (const nowMs of [FIXTURE_NOW_MS, Date.parse('2030-01-01T00:00:00.000Z')]) {
        await runCommand(['history', ...source], { nowMs })
        await runCommand(['summary', ...source, '--json'], { nowMs })
      }
    }
    expect(await read()).toEqual(before)
  })
})

describe('airi-diagnostics filters', () => {
  async function typesOf(args: string[]): Promise<string[]> {
    const { stdout } = await runCommand(['history', '--recording', directory, '--json', ...args])
    return JSON.parse(stdout).entries.map(({ record }: { record: { type: string } }) => record.type)
  }

  it('selects records that overlap the time range and keeps the header that identifies their build', async () => {
    await writeSegment(directory, 1, [HEADER_LINE, BASELINE_LINE, ...HISTORY_LINES])

    // The move ran from 06.360 to 07.000, the lost records lie between 09.100 and 09.900, and the end is exclusive.
    expect(await typesOf(['--since', '2026-12-20T10:00:06.500Z', '--until', '2026-12-20T10:00:07Z'])).toEqual(['header', 'geometry-changed'])
    expect(await typesOf(['--since', '2026-12-20T12:00:09.500+02:00', '--until', '2026-12-20T10:00:09.600Z'])).toEqual(['header', 'gap'])
    expect(await typesOf(['--since', '2026-12-20T10:00:11Z'])).toEqual(['header', 'recording-stopped'])
    expect(await typesOf(['--since', '2026-12-20T10:01:00Z'])).toEqual([])
  })

  it('selects windows by role, and keeps the records that concern no single window', async () => {
    await writeSegment(directory, 1, [HEADER_LINE, BASELINE_LINE, ...HISTORY_LINES])

    const { stdout } = await runCommand(['history', '--recording', directory, '--json', '--role', 'settings', '--role', 'chat'])

    const records = JSON.parse(stdout).entries.map(({ record }: { record: unknown }) => record)
    expect(records.map(({ type }: { type: string }) => type)).toEqual(['header', 'baseline', 'displays-changed', 'external-stage-changed', 'gap', 'recording-stopped'])
    expect(records[1].windows.map(({ role }: { role: string }) => role)).toEqual(['settings'])
  })

  it('reads one session without the faults of the others', async () => {
    const other = 'aaaaaaaaaaaaaaaa'
    await writeSegment(directory, 1, [HEADER_LINE, BASELINE_LINE])
    await writeSegment(directory, 1, ['damaged'], { session: other })

    const chosen = await runCommand(['history', '--recording', directory, '--session', FIXTURE_SESSION, '--json'])
    expect(chosen.code).toBe(0)
    expect(JSON.parse(chosen.stdout).entries).toHaveLength(2)

    const unknown = await runCommand(['history', '--recording', directory, '--session', 'bbbbbbbbbbbbbbbb'])
    expect(unknown.code).toBe(3)
    expect(unknown.stderr).toContain('error session-not-found:')
  })
})

describe('airi-diagnostics summary', () => {
  it('explains one session in JSON and text', async () => {
    await writeSegment(directory, 1, [HEADER_LINE, BASELINE_LINE, ...HISTORY_LINES])
    await writeSegment(directory, 2, MARKER_SEGMENT_LINES)

    const json = await runCommand(['summary', '--recording', directory, '--json'])

    expect(json.code).toBe(0)
    const { sessions } = JSON.parse(json.stdout)
    const header = JSON.parse(HEADER_LINE)
    expect(sessions).toEqual([{
      session: FIXTURE_SESSION,
      firstAt: '2026-12-20T10:00:00.000Z',
      lastAt: '2026-12-20T10:00:11.000Z',
      segments: 2,
      runs: [{ build: header.build, os: 'linux', displayBackend: 'linux-wayland', stageMode: 'window' }],
      windows: [
        { id: 1, role: 'main', records: 5, closed: false },
        { id: 2, role: 'settings', records: 2, closed: false },
        { id: 3, role: 'floating-chat', records: 4, closed: false },
      ],
      records: {
        'baseline': 1,
        'window-created': 1,
        'window-loaded': 1,
        'window-changed': 1,
        'window-crashed': 1,
        'operation-requested': 1,
        'operation-finished': 1,
        'geometry-changed': 1,
        'displays-changed': 1,
        'external-stage-changed': 1,
        'gap': 1,
        'recording-stopped': 1,
        'marker': 1,
      },
      outcomes: { 'failed': 1, 'timed-out': 1, 'succeeded': 1 },
      lostRecords: 3,
      markers: [{ segment: 2, seq: 21, at: '2026-12-20T10:00:00.000Z', source: 'developers' }],
      omitted: { runs: 0, windowRecords: 0, markers: 0 },
    }])

    const text = await runCommand(['summary', '--recording', directory])
    expect(text.code).toBe(0)
    expect(text.stdout).toContain(`session ${FIXTURE_SESSION}\n  2026-12-20T10:00:00.000Z to 2026-12-20T10:00:11.000Z, 2 segments\n`)
    expect(text.stdout).toContain('  windows: main #1 (5 records), settings #2 (2 records), floating-chat #3 (4 records)\n')
    expect(text.stdout).toContain('  outcomes: failed 1, timed-out 1, succeeded 1\n')
    expect(text.stdout).toContain('  lost records: 3\n')
    expect(text.stdout).toContain('  marker 2026-12-20T10:00:00.000Z from developers (segment 2, record 21)\n')
  })

  it('bounds the details of a session, counts the rest and keeps the totals exact', async () => {
    const other = 'ffffffffffffffff'
    const emptyBaseline = JSON.stringify({ ...JSON.parse(BASELINE_LINE), windows: [] })
    const changed = JSON.parse(HISTORY_LINES[2]!)
    const marker = JSON.parse(LATER_LINES[4]!)
    // Windows 1025 and 1026 are past the limit. The second one has two records.
    const windowIds = [...Array.from({ length: 1026 }, (_, index) => index + 1), 1026, 1]
    await writeSegment(directory, 1, [
      HEADER_LINE,
      emptyBaseline,
      ...windowIds.map((id, index) => JSON.stringify({ ...changed, seq: 10 + index, window: { id, role: 'widget' } })),
      ...Array.from({ length: 1025 }, (_, index) => JSON.stringify({ ...marker, seq: 2000 + index, windows: [] })),
    ])
    await Promise.all(Array.from({ length: 1026 }, (_, index) => index + 2).map((segment) => {
      const header = { ...JSON.parse(headerLine(segment)), stageMode: segment % 2 ? 'window' : 'desktop' }
      return writeSegment(directory, segment, [JSON.stringify(header), emptyBaseline])
    }))
    await writeSegment(directory, 1, [headerLine(1, { session: other }), BASELINE_LINE], { session: other })

    const json = await runCommand(['summary', '--recording', directory, '--json'])

    expect(json.code).toBe(0)
    const [session, next] = JSON.parse(json.stdout).sessions
    expect(session.omitted).toEqual({ runs: 3, windowRecords: 3, markers: 1 })
    expect(session.segments).toBe(1027)
    expect(session.runs).toHaveLength(1024)
    expect(session.windows).toHaveLength(1024)
    expect(session.windows[0]).toEqual({ id: 1, role: 'widget', records: 2, closed: false })
    expect(session.markers).toHaveLength(1024)
    expect(session.records).toEqual({ 'baseline': 1027, 'window-changed': 1028, 'marker': 1025 })
    expect(next.session).toBe(other)
    expect(next.windows.map(({ id }: { id: number }) => id)).toEqual([1, 2])

    const text = await runCommand(['summary', '--recording', directory])
    expect(text.stdout).toContain('  3 more runs are not listed\n')
    expect(text.stdout).toContain('  3 more records concern windows that are not listed\n')
    expect(text.stdout).toContain('  1 more marker is not listed\n')
  })
})

describe('airi-diagnostics markers', () => {
  const OTHER = 'aaaaaaaaaaaaaaaa'
  const marker = (seq: number, at: string, source = 'tray'): string => JSON.stringify({ ...JSON.parse(MARKER_SEGMENT_LINES[1]!), seq, at, source })
  const blurred = (seq: number, at: string): string => JSON.stringify({ ...JSON.parse(HISTORY_LINES[2]!), seq, at })

  /** A recording with a marker in it, and a later app session that only marked a problem. */
  async function writeMarkers(): Promise<void> {
    await writeSegment(directory, 1, [HEADER_LINE, BASELINE_LINE, blurred(3, '2026-12-20T10:01:00.000Z'), marker(4, '2026-12-20T10:10:00.000Z'), blurred(5, '2026-12-20T10:14:00.000Z')])
    await writeSegment(directory, 1, [headerLine(1, { session: OTHER, at: '2026-12-20T10:16:00.000Z', startedBy: 'marker' }), marker(2, '2026-12-20T10:16:00.000Z', 'developers')], { session: OTHER })
  }

  it('lists the markers of every session in JSON and text, within the filters', async () => {
    await writeMarkers()
    const first = { id: `${FIXTURE_SESSION}-4`, session: FIXTURE_SESSION, segment: 1, seq: 4, at: '2026-12-20T10:10:00.000Z', source: 'tray' }
    const second = { id: `${OTHER}-2`, session: OTHER, segment: 1, seq: 2, at: '2026-12-20T10:16:00.000Z', source: 'developers' }

    const { code, stdout } = await runCommand(['markers', '--recording', directory, '--json'])
    expect(code).toBe(0)
    expect(JSON.parse(stdout)).toMatchObject({ command: 'markers', markers: [first, second], notices: [], errors: [] })
    expect((await runCommand(['markers', '--recording', directory])).stdout).toBe(`2026-12-20T10:10:00.000Z  ${first.id}  from tray\n2026-12-20T10:16:00.000Z  ${second.id}  from developers\n`)

    const late = await runCommand(['markers', '--recording', directory, '--since', '2026-12-20T10:12:00Z', '--json'])
    expect(JSON.parse(late.stdout).markers).toEqual([second])
  })

  it('prints the history around one marker, also from another session', async () => {
    await writeMarkers()
    const around = async (...args: string[]): Promise<string[]> => {
      const { code, stdout } = await runCommand(['history', '--recording', directory, '--marker', `${FIXTURE_SESSION}-4`, '--json', ...args])
      expect(code).toBe(0)
      return JSON.parse(stdout).entries.map(({ record }: { record: { type: string, at: string } }) => `${record.type} ${record.at.slice(11, 16)}`)
    }

    // The header comes along, because it names the build.
    expect(await around()).toEqual(['header 10:00', 'marker 10:10', 'window-changed 10:14'])
    expect(await around('--minutes', '7')).toEqual(['header 10:00', 'marker 10:10', 'window-changed 10:14', 'header 10:16', 'marker 10:16'])
    expect(await around('--minutes', '7', '--session', FIXTURE_SESSION)).toEqual(['header 10:00', 'marker 10:10', 'window-changed 10:14'])
    expect(await around('--minutes', '1', '--role', 'widget')).toEqual(['header 10:00', 'marker 10:10'])
  })

  it('refuses a marker that is not there, and arguments that do not fit together', async () => {
    await writeMarkers()
    const failure = async (...args: string[]): Promise<unknown> => {
      const { code, stdout } = await runCommand([...args, '--recording', directory, '--json'])
      return [code, JSON.parse(stdout).errors.map(({ code }: { code: string }) => code)]
    }
    const known = ['--marker', `${FIXTURE_SESSION}-4`]
    // Record 3 is no marker.
    expect(await failure('history', '--marker', `${FIXTURE_SESSION}-3`)).toEqual([3, ['marker-not-found']])
    expect(await failure('history', '--marker', 'bbbbbbbbbbbbbbbb-4')).toEqual([3, ['marker-not-found']])
    expect(await failure('history', '--marker', 'canary')).toEqual([2, ['invalid-marker']])
    expect(await failure('history', ...known, '--since', '2026-12-20T10:00:00Z')).toEqual([2, ['conflicting-ranges']])
    expect(await failure('history', '--minutes', '5')).toEqual([2, ['invalid-minutes']])
    expect(await failure('history', ...known, '--minutes', '0')).toEqual([2, ['invalid-minutes']])

    // The evidence that is damaged can be the marker itself.
    await writeSegment(directory, 2, [headerLine(2), BASELINE_LINE, '{"type":"marker"}'])
    expect(await failure('history', '--marker', `${FIXTURE_SESSION}-9`)).toEqual([4, ['malformed-record', 'marker-not-found']])

    // The damage comes before the marker, and both the lookup and the read after it find it.
    await writeSegment(directory, 3, [headerLine(3), BASELINE_LINE, marker(9, '2026-12-20T10:20:00.000Z')])
    expect(await failure('history', '--marker', `${FIXTURE_SESSION}-9`)).toEqual([4, ['malformed-record']])
  })
})

describe('airi-diagnostics usage', () => {
  it('prints help and its version in text and JSON', async () => {
    for (const args of [[], ['help'], ['--help'], ['history', '--help'], ['layout', '--help']]) {
      const help = await runCommand(args)
      expect(help.code).toBe(0)
      expect(help.stdout).toContain('Usage: airi-diagnostics <command> [options]')
    }
    const help = JSON.parse((await runCommand(['help', '--json'])).stdout)
    expect(help.commands.map(({ name }: { name: string }) => name)).toEqual(['history', 'summary', 'markers', 'status', 'windows', 'layout', 'capture', 'version', 'help'])
    expect(help.options.map(({ name }: { name: string }) => name)).toEqual(['--profile', '--recording', '--since', '--until', '--role', '--session', '--marker', '--minutes', '--window', '--output', '--json', '--help'])

    expect((await runCommand(['version'])).stdout).toBe('airi-diagnostics 2026.12.0, release 7, commit unavailable\nRuns from the installed AIRI.\nReads recording format 1.\nSpeaks live inspection protocol 1.\n')
    expect(JSON.parse((await runCommand(['version', '--json'])).stdout)).toEqual({ command: 'version', selection: { fromInstaller: true, releaseId: 7, version: '2026.12.0', rejected: [], uncertain: false }, build: { version: '2026.12.0', releaseId: 7, commit: null }, recordingVersions: [1], inspectionProtocols: [1] })
  })

  it('names its build only in a form that a release has, in every output', async () => {
    await writeSegment(directory, 1, [HEADER_LINE, BASELINE_LINE])
    const commit = '03b70720d603b70720d603b70720d603b70720d6'
    const nightly = '2026.12.0-nightly.20261228.03b70720d'
    const otherNightly = '2026.12.0-nightly.20261228.deadbeefa'
    const builds = [
      { version: nightly, commit, shown: { version: nightly, commit } },
      { version: otherNightly, commit, shown: { version: 'unavailable', commit } },
      { version: otherNightly, commit: null, shown: { version: 'unavailable', commit: null } },
      { version: '2026.12.0-canary-branch', commit: 'canary-branch', shown: { version: 'unavailable', commit: null } },
    ]
    for (const { version, commit, shown } of builds) {
      const options = { commit, selection: { fromInstaller: true, releaseId: 7, version, rejected: [], uncertain: false } }
      for (const args of [['version'], ['help'], ['history', '--recording', directory], ['summary', '--recording', directory], ['wrong']]) {
        const text = await runCommand(args, options)
        const json = await runCommand([...args, '--json'], options)
        expect(JSON.parse(json.stdout).selection.version).toBe(shown.version)
        const output = text.stdout + text.stderr + json.stdout + json.stderr
        expect(output).not.toContain('canary-branch')
        expect(output).not.toContain('deadbeefa')
      }
      expect((await runCommand(['version'], options)).stdout).toContain(`airi-diagnostics ${shown.version}, release 7, commit ${shown.commit ?? 'unavailable'}\n`)
      expect(JSON.parse((await runCommand(['version', '--json'], options)).stdout).build).toEqual({ ...shown, releaseId: 7 })
    }
  })

  it('names the release that read the history once on stderr, and nowhere else in the output', async () => {
    await writeSegment(directory, 1, [HEADER_LINE, BASELINE_LINE])
    const selection = { releaseId: 7, version: '2026.12.0', rejected: [], uncertain: false }
    for (const command of ['history', 'summary']) {
      const installed = await runCommand([command, '--recording', directory], { selection: { ...selection, fromInstaller: true } })
      const downloaded = await runCommand([command, '--recording', directory], { selection: { ...selection, fromInstaller: false } })
      expect(installed.stderr).toBe(SELECTION_LINE)
      expect(downloaded.stderr).toBe('airi-diagnostics: release 7, version 2026.12.0, from a downloaded update.\n')
      expect(downloaded.stdout).toBe(installed.stdout)
      expect(installed.stdout).not.toContain('airi-diagnostics')
      expect((await runCommand([command, '--recording', directory, '--json'])).stderr).toBe('')
    }
  })

  it('refuses wrong arguments with a code and never repeats them', async () => {
    const wrong: [string[], string][] = [
      [['canary'], 'unknown-command'],
      [['history', 'canary'], 'unexpected-argument'],
      [['history', '--canary'], 'unknown-option'],
      [['history', '--session'], 'invalid-option-value'],
      [['history', '--profile', ''], 'invalid-option-value'],
      [['status', '--recording', 'canary'], 'unsupported-option'],
      [['status', '--since', 'canary'], 'unsupported-option'],
      [['history', '--window', '3'], 'unsupported-option'],
      [['windows', '--window', '3'], 'unsupported-option'],
      [['layout'], 'invalid-window'],
      [['layout', '--window', 'canary'], 'invalid-window'],
      [['layout', '--window', '0'], 'invalid-window'],
      [['layout', '--window', '9999999999999999'], 'invalid-window'],
      [['layout', '--window', '3', '--output', 'canary'], 'unsupported-option'],
      [['capture', '--output', 'canary'], 'invalid-window'],
      [['capture', '--window', '3'], 'invalid-output'],
      [['capture', '--window', '3', '--output', ''], 'invalid-output'],
      [['capture', '--window', '3', '--output', 'canary/'], 'invalid-output'],
      [['capture', '--window', '3', '--output', 'canary/.'], 'invalid-output'],
      [['capture', '--window', '3', '--output', '..'], 'invalid-output'],
      [['capture', '--window', '3', '--output', 'canary', '--session', 'canary'], 'unsupported-option'],
      [['history', '--profile', 'canary', '--recording', 'canary'], 'conflicting-sources'],
      [['history', '--role', 'canary'], 'invalid-role'],
      [['history', '--session', 'canary'], 'invalid-session'],
      [['history', '--since', 'canary'], 'invalid-time'],
      [['history', '--since', '2026-12-20T10:00:00'], 'invalid-time'],
      [['history', '--until', '2026-02-30T10:00:00Z'], 'invalid-time'],
      [['history', '--since', '2026-12-20T10:00:00Z', '--until', '2026-12-20T10:00:00Z'], 'invalid-time-range'],
    ]
    for (const [args, code] of wrong) {
      const text = await runCommand(args)
      expect(text.code, code).toBe(2)
      expect(text.stdout).toBe('')
      expect(text.stderr).toMatch(new RegExp(`^error ${code}: .+\\n$`))
      expect(text.stderr).not.toContain('canary')
      const json = await runCommand([...args, '--json'])
      expect(json.code, code).toBe(2)
      expect(json.stderr).toBe('')
      expect(JSON.parse(json.stdout).errors).toEqual([{ code }])
    }
  })
})

describe('airi-diagnostics output', () => {
  it('never prints private content from a recording, its folder or the arguments', async () => {
    const canaries = ['canary-app-title', 'canary-widget-id', 'https://canary.example.com/?q=1', 'canary-chat-text', 'canary-typed-input', 'canary-secret', 'canary-raw-error', 'canary-branch', 'canary-monitor', 'canary-sensor', 'canary-file-name']
    const [title, widget, url, chat, input, secret, rawError, branch, monitor, sensor, fileName] = canaries as [string, string, string, string, string, string, string, string, string, string, string]
    const found = (text: string): string[] => canaries.filter(canary => text.includes(canary))
    const history = join(directory, secret, 'window-history')
    await mkdir(history, { recursive: true })
    const changed = JSON.parse(HISTORY_LINES[2]!)
    const crashed = JSON.parse(HISTORY_LINES[3]!)
    const baseline = JSON.parse(BASELINE_LINE)
    const files = [
      await writeSegment(history, 1, [
        HEADER_LINE,
        BASELINE_LINE,
        JSON.stringify({ ...changed, title }),
        JSON.stringify({ ...changed, window: { id: 1, role: widget } }),
        JSON.stringify({ ...changed, url }),
        JSON.stringify({ ...changed, type: chat }),
        JSON.stringify({ ...changed, constructor: input }),
        JSON.stringify({ ...crashed, reason: rawError }),
        JSON.stringify({ ...baseline, seq: 9, displays: [{ ...baseline.displays[0], name: monitor }] }),
        `not json ${sensor}`,
        HISTORY_LINES[10]!,
      ], { state: 'active', tail: `{"text":"${chat}` }),
      await writeSegment(history, 2, [JSON.stringify({ ...JSON.parse(headerLine(2)), build: { branch } })]),
      await writeSegment(history, 3, [`{"format":"airi-window-history","version":2,"note":"${secret}"}`]),
      join(history, `${fileName}.jsonl`),
    ]
    await writeFile(files[3]!, fileName)

    // The control: the same search finds every canary in what the command reads.
    const read = await Promise.all(files.map(file => readFile(file, 'utf8')))
    expect(found(read.join('\n'))).toEqual(canaries)

    const profile = join(directory, secret)
    for (const args of [['history', '--profile', profile], ['summary', '--profile', profile], ['history', '--recording', history], ['history', '--recording', join(history, `${fileName}.jsonl`)], [chat], ['history', `--${chat}`], ['history', '--role', input]]) {
      for (const json of [[], ['--json']]) {
        const result = await runCommand([...args, ...json], { env: { APP_USER_DATA_PATH: secret } })
        expect(result.code).toBeGreaterThan(0)
        expect(result.stdout + result.stderr).not.toBe('')
        expect(found(result.stdout + result.stderr)).toEqual([])
      }
    }
    const valid = await runCommand(['history', '--recording', history])
    expect(valid.stdout).toContain('recording stopped (disabled)')
  })

  it('ends quietly when the reader of a pipe leaves, and fails when the output cannot be written', async () => {
    await writeSegment(directory, 1, [HEADER_LINE, BASELINE_LINE])
    for (const [code, exitCode] of [['EPIPE', 0], ['ENOSPC', 1]] as const) {
      const stdout = new Writable({ write: (_chunk, _encoding, done) => done(Object.assign(new Error('write failed'), { code })) })
      expect(await runCommand(['history', '--recording', directory], { stdout })).toEqual({ code: exitCode, stdout: '', stderr: SELECTION_LINE })
    }
    const stderr = new Writable({ write: (_chunk, _encoding, done) => done(Object.assign(new Error('write failed'), { code: 'EPIPE' })) })
    const { code, stdout } = await runCommand(['history', '--recording', directory], { stderr })
    expect(code).toBe(0)
    expect(stdout).toBe((await runCommand(['history', '--recording', directory])).stdout)
  })
})
