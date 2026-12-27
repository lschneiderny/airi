import type { GateResult, StageEvidence } from './gates'

import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import { formatGateResults, gateActionPreempt, gateArmPenetration, gateFrameBudget, gateGestureWalk, gateHandOff, gateWalkSkate, readStageEvidence, runStageGates, stageHandOffColumns, stageMeasureColumns, stageScenarioColumns } from './gates'

// Minimal copies of the plan's real evidence (`.omo/evidence/fullscreen-stage-locomotion/`); each records its `source`.
const fixtureDir = join(import.meta.dirname, '../../fixtures/stage')

function load(...names: string[]): StageEvidence[] {
  return names.flatMap(name => readStageEvidence(name, JSON.parse(readFileSync(join(fixtureDir, name), 'utf8'))))
}

function check(result: GateResult, name: string) {
  const found = result.checks.find(entry => entry.name === name)
  if (!found)
    throw new Error(`no check ${name} in ${formatGateResults([result])}`)
  return found
}

describe('stage-walk-skate', () => {
  it('passes the todo 10 Chisa walk', () => {
    const result = gateWalkSkate(load('task-10-chisa.json'))

    expect(result.verdict).toBe('PASS')
    expect(check(result, 'task-10-chisa.json skate').detail).toContain('max locomotion.skate 0.00003436 ')
  })

  it('fails a timeline whose planted foot slides 0.05', () => {
    const series = { columns: ['mode', 'skate', 'feetMaxError'], rows: [['walking', 0.01, 0.001], ['walking', 0.05, 0.001], ['idle', 0.2, 0.2]] }

    const result = gateWalkSkate(readStageEvidence('slide', { perFrameSeries: series }))

    expect(result.verdict).toBe('FAIL')
    expect(check(result, 'slide skate').pass).toBe(false)
    expect(check(result, 'slide feet').pass).toBe(true)
  })

  it('judges the contact-point skate when the series has it: a pinned ankle with a sliding toe fails, a correct roll passes', () => {
    const columns = ['mode', 'skate', 'feetMaxError', 'skateContact']
    const sliding = gateWalkSkate(readStageEvidence('toe-slide', { perFrameSeries: { columns, rows: [['walking', 0, 0.001, 0.08]] } }))
    const rolling = gateWalkSkate(readStageEvidence('roll', { perFrameSeries: { columns, rows: [['walking', 0.3, 0.001, 0]] } }))

    expect(check(sliding, 'toe-slide skate')).toMatchObject({ pass: false, detail: 'max locomotion.skateContact 0.08 over 1 frames (limit < 0.05)' })
    expect(check(rolling, 'roll skate')).toMatchObject({ pass: true, detail: 'max locomotion.skateContact 0 over 1 frames (limit < 0.05)' })
  })

  describe('on the record of qa:stage measure --mode (criterion C003)', () => {
    const result = { mode: 'desktop', fps: 60, p95StageMs: 3, p95FrameStageMs: 2, readbackMs: null, frames: 3600 }
    const measured = (rows: unknown[][] | null) => ({ kind: 'stage-measure', result, ...rows ? { perFrameSeries: { columns: [...stageMeasureColumns], rows } } : {} })

    it('reads no walk from a record without a series or in whose series she never walks: NO INPUT, not a pass', () => {
      expect(gateWalkSkate(readStageEvidence('old', measured(null))).verdict).toBe('NO INPUT')
      expect(gateWalkSkate(readStageEvidence('standing', measured([[0, 'idle', 0, 0, 0], [16, 'idle', 0, 0, 0]]))).verdict).toBe('NO INPUT')
      expect(gateWalkSkate(readStageEvidence('turned', measured([[0, 'idle', 0, 0, 0], [16, 'turning', 0, 0, 0]]))).verdict).toBe('NO INPUT')
    })

    it('judges the walk it records on the contact point: a planted roll passes, a sliding contact fails', () => {
      const rolling = gateWalkSkate(readStageEvidence('roll', measured([[0, 'walking', 0.3, 0.001, 0], [16, 'walking', 0.3, 0.001, 0.01]])))
      const sliding = gateWalkSkate(readStageEvidence('slide', measured([[0, 'walking', 0, 0.001, 0.08]])))

      expect(check(rolling, 'roll skate')).toMatchObject({ pass: true, detail: 'max locomotion.skateContact 0.01 over 2 frames (limit < 0.05)' })
      expect(check(sliding, 'slide skate').pass).toBe(false)
    })
  })

  it('fails a timeline without a walking frame', () => {
    const result = gateWalkSkate(readStageEvidence('still', { perFrameSeries: { columns: ['mode', 'skate', 'feetMaxError'], rows: [['idle', 0, 0]] } }))

    expect(result.verdict).toBe('FAIL')
    expect(check(result, 'still walk').detail).toBe('no frame in mode walking')
  })
})

describe('stage-arm-penetration', () => {
  it('passes the todo 11 standing runs of all four rigs, with cloth contact reported only', () => {
    const result = gateArmPenetration(load('task-11-chisa.json', 'task-11-ellen.json', 'task-11-vivian.json', 'task-11-elysia.json'))

    expect(result.verdict).toBe('PASS')
    expect(result.checks).toHaveLength(8)
    expect(check(result, 'vivian penetration').detail).toContain('clothContact max L 0.2766 R 0.3173 (information only)')
  })

  it('fails the todo 11 hang-90 override on every rig and names the depth', () => {
    const result = gateArmPenetration(load('task-11-penetration.json'))

    expect(result.verdict).toBe('FAIL')
    expect(check(result, 'ellen penetration')).toMatchObject({ pass: false, detail: expect.stringContaining('max arms.penetration 0.9252 (left)') })
    expect(check(result, 'chisa penetration')).toMatchObject({ pass: false, detail: expect.stringContaining('0.4711 (right)') })
    expect(['vivian', 'elysia'].every(model => !check(result, `${model} penetration`).pass)).toBe(true)
  })

  it('fails a clean run shorter than 30 s', () => {
    const result = gateArmPenetration(readStageEvidence('short', { model: 'short', perFrame: { t_ms: [0, 29_999], penL: [0, 0], penR: [0, 0] } }))

    expect(result.verdict).toBe('FAIL')
    expect(check(result, 'short standing span').detail).toBe('30 s (needs >= 30 s)')
  })
})

/** What the synthetic frame runs were measured on. */
const subject = { gitSha: 'c0ffee', dirty: false, platform: 'linux', arch: 'x64', cores: 16, model: 'sha256:a' }

/** One measured run inside every limit; without `n` it is a standalone attached record. */
function frameRecord(mode: 'window' | 'desktop', n?: number, extra: Record<string, unknown> = {}) {
  return { kind: 'stage-measure', ...n === undefined ? {} : { n }, seconds: 60, source: subject, valid: true, result: { mode, fps: 60, p95StageMs: 2, p95FrameStageMs: 1.5, readbackMs: { max: 1, mean: 0.3, windows: 50 }, frames: 3600 }, ...extra }
}

const bothModes = (n: number, extra?: Record<string, unknown>) => [frameRecord('window', n, extra), frameRecord('desktop', n, extra)]

/** Judges the frame budget over evidence files given as `[name, record]`. */
const frameBudget = (...files: [name: string, record: unknown][]) => gateFrameBudget(files.flatMap(([name, record]) => readStageEvidence(name, record)))

describe('stage-frame-budget', () => {
  /** Three pairs whose window and desktop results take the given figures, one entry per pair. */
  const pairsWith = (window: Record<string, unknown>[], desktop: Record<string, unknown>[]) => frameBudget(['a.json', { runs: [0, 1, 2].flatMap(index => [
    frameRecord('window', index + 1, { result: { ...frameRecord('window').result, ...window[index] } }),
    frameRecord('desktop', index + 1, { result: { ...frameRecord('desktop').result, ...desktop[index] } }),
  ]) }])

  it('judges the FPS ratio and the readback max by their median over the pairs, so one slow pair passes', () => {
    const readback = (max: number) => ({ readbackMs: { max, mean: 0.3, windows: 50 } })
    const window = { fps: 50, ...readback(5) }
    const result = pairsWith([window, window, window], [{ fps: 40, ...readback(4.8) }, { fps: 53, ...readback(4.9) }, { fps: 60, ...readback(9) }])

    expect(result.verdict).toBe('PASS')
    expect(check(result, 'fps-ratio').detail).toContain('median desktop/window FPS 1.06 (pairs 0.8, 1.06, 1.2;')
    expect(check(result, 'readback-max-delta').detail).toContain('median (desktop max - window max) -0.1 ms')
  })

  it('fails a median FPS ratio under the limit', () => {
    const result = pairsWith([{ fps: 100 }, { fps: 100 }, { fps: 100 }], [{ fps: 85 }, { fps: 87 }, { fps: 101 }])

    expect(result.verdict).toBe('FAIL')
    expect(check(result, 'fps-ratio')).toMatchObject({ pass: false, detail: expect.stringContaining('median desktop/window FPS 0.87 (pairs 0.85, 0.87, 1.01;') })
    expect(check(result, 'p95-frame-stage-ms').pass).toBe(true)
  })

  it('judges the per-frame p95 and prints the sum of the per-stage p95 for information', () => {
    const measured = (figures: { p95StageMs: number, p95FrameStageMs: number }) => pairsWith([], [figures, figures, figures])

    const overSum = measured({ p95StageMs: 4.5, p95FrameStageMs: 4 })
    expect(overSum.verdict).toBe('PASS')
    expect(check(overSum, 'p95-frame-stage-ms').detail).toBe('desktop per-frame p95 of AIRI stage time 4, 4, 4 ms (limit <= 4); sum of per-stage p95 4.5, 4.5, 4.5 ms, information only')
    expect(check(measured({ p95StageMs: 4.5, p95FrameStageMs: 4.1 }), 'p95-frame-stage-ms').pass).toBe(false)
  })

  it('fails fewer than three pairs', () => {
    const result = frameBudget(['one.json', { runs: bothModes(1) }])

    expect(check(result, 'pairs')).toMatchObject({ pass: false, detail: '1 window/desktop pairs (needs >= 3)' })
  })

  it('fails runs without hit-test readback', () => {
    const blind = { result: { mode: 'desktop', fps: 50, p95StageMs: 1, p95FrameStageMs: 1, readbackMs: null, frames: 3000 } }
    const result = frameBudget(['a.json', { runs: [1, 2, 3].flatMap(n => [frameRecord('window', n), frameRecord('desktop', n, blind)]) }])

    expect(check(result, 'readback').pass).toBe(false)
  })

  it('pairs each file on its own, so two collections with the same pair numbers gate together', () => {
    const result = frameBudget(['a.json', { runs: [...bothModes(1), ...bothModes(2)] }], ['b.json', { runs: bothModes(1) }])

    expect(result.verdict).toBe('PASS')
    expect(check(result, 'pairs').detail).toBe('3 window/desktop pairs (needs >= 3)')
  })

  it('never pairs runs of the same number across files', () => {
    const result = frameBudget(['a.json', { runs: [frameRecord('window', 1)] }], ['b.json', { runs: [frameRecord('desktop', 1)] }])

    expect(check(result, 'pairs')).toMatchObject({ pass: false, detail: '0 window/desktop pairs (needs >= 3); unpaired: a.json window 1, b.json desktop 1' })
  })

  it('pairs standalone records in the order given, beside a numbered file', () => {
    const result = frameBudget(['w.json', frameRecord('window')], ['pairs.json', { runs: [...bothModes(1), ...bothModes(2)] }], ['d.json', frameRecord('desktop')])

    expect(result.verdict).toBe('PASS')
    expect(check(result, 'pairs').detail).toBe('3 window/desktop pairs (needs >= 3)')
  })

  it('never pairs a standalone record with a numbered run', () => {
    const result = frameBudget(['w.json', frameRecord('window')], ['pairs.json', { runs: [frameRecord('desktop', 1)] }])

    expect(check(result, 'pairs').detail).toContain('0 window/desktop pairs (needs >= 3); unpaired: ')
  })

  it('judges the complete pairs of a file that lost one run, and names the unpaired run and the recorded failures', () => {
    const slow = { result: { ...frameRecord('desktop').result, p95FrameStageMs: 9 } }
    const record = { runs: [...bothModes(1), ...bothModes(2), frameRecord('desktop', 3, slow), ...bothModes(4)], failures: [{ mode: 'window', n: 3, error: 'lost' }] }
    const result = frameBudget(['a.json', record])

    expect(result.verdict).toBe('PASS')
    expect(check(result, 'pairs').detail).toBe('3 window/desktop pairs (needs >= 3); unpaired: a.json desktop 3; recorded failures: a.json 1')
    expect(check(result, 'p95-frame-stage-ms').detail).toContain('1.5, 1.5, 1.5 ms (limit')
  })

  it('fails two runs of one mode and number in a file', () => {
    const result = frameBudget(['a.json', { runs: [...bothModes(1), ...bothModes(2), ...bothModes(3), ...bothModes(4), frameRecord('desktop', 4)] }])

    expect(check(result, 'pairs')).toMatchObject({ pass: false, detail: expect.stringContaining('measured twice: a.json desktop 4') })
  })

  it('fails a standalone record given twice instead of counting it as two pairs', () => {
    const window: [string, unknown] = ['w.json', frameRecord('window')]
    const desktop: [string, unknown] = ['d.json', frameRecord('desktop')]
    const result = frameBudget(window, desktop, window, desktop, window, desktop)

    expect(check(result, 'pairs')).toMatchObject({ pass: false, detail: expect.stringContaining('1 window/desktop pairs (needs >= 3); measured twice: w.json window') })
  })

  const threePairs = (extra?: Record<string, unknown>) => [1, 2, 3].flatMap(n => bothModes(n, extra))

  it('fails judged runs measured under load, and accepts runs that do not say', () => {
    const invalid = frameBudget(['a.json', { runs: [...bothModes(1), ...bothModes(2), frameRecord('window', 3, { valid: false }), frameRecord('desktop', 3)] }])

    expect(invalid.verdict).toBe('FAIL')
    expect(check(invalid, 'load')).toMatchObject({ pass: false, detail: 'INVALID-CONCURRENT-LOAD: a.json window 3' })
    expect(frameBudget(['a.json', { runs: threePairs({ valid: false }) }]).verdict).toBe('FAIL')
    expect(frameBudget(['a.json', { runs: threePairs({ valid: undefined }) }]).verdict).toBe('PASS')
  })

  it('does not judge the load or the subject of an unpaired run', () => {
    const stray = frameRecord('window', 4, { valid: false, source: undefined })

    expect(frameBudget(['a.json', { runs: [...threePairs(), stray] }]).verdict).toBe('PASS')
  })

  it.each([
    ['commit', { source: { ...subject, gitSha: 'decade' } }, 'gitSha: c0ffee, decade'],
    ['platform', { source: { ...subject, platform: 'darwin' } }, 'platform: linux, darwin'],
    ['model', { source: { ...subject, model: 'sha256:b' } }, 'model: sha256:a, sha256:b'],
    ['window length', { seconds: 20 }, 'seconds: 60, 20'],
  ])('fails runs that differ in %s', (_, change, detail) => {
    const result = frameBudget(['a.json', { runs: [...bothModes(1), ...bothModes(2)] }], ['b.json', { runs: bothModes(1, change) }])

    expect(result.verdict).toBe('FAIL')
    expect(check(result, 'same-subject')).toMatchObject({ pass: false, detail: `the runs differ in ${detail}` })
  })

  it('accepts two imports of one model, whose loaded keys differ, and shows a dirty checkout', () => {
    const imported = (key: string, dirty: boolean) => ({ detail: { loadedModelKey: key }, source: { ...subject, dirty } })
    const result = frameBudget(['a.json', { runs: [...bothModes(1, imported('display-model-1', false)), ...bothModes(2, imported('display-model-2', false)), ...bothModes(3, imported('display-model-3', true))] }])

    expect(result.verdict).toBe('PASS')
    expect(check(result, 'same-subject').detail).toBe('commit c0ffee, linux, model sha256:a, 60 s; dirty checkout: a.json window 3, a.json desktop 3')
  })

  it.each([
    ['no source', { source: undefined }],
    ['the text source of an evidence copy', { source: 'evidence/run.json' }],
    ['a source without a model', { source: { ...subject, model: null } }],
    ['no window length', { seconds: undefined }],
  ])('fails a run with %s and says to measure again', (_, change) => {
    const result = frameBudget(['a.json', { runs: [...bothModes(1), ...bothModes(2), frameRecord('window', 3), frameRecord('desktop', 3, change)] }])

    expect(result.verdict).toBe('FAIL')
    expect(check(result, 'same-subject')).toMatchObject({ pass: false, detail: 'measure again: no source or seconds in a.json desktop 3' })
  })

  /** A pairs record in which every launch failed. */
  const allFailed = { runs: [], failures: [{ mode: 'window', n: 1, error: 'lost' }, { mode: 'desktop', n: 1, error: 'lost' }] }

  it('fails a file in which every launch failed, so it cannot pass beside another gate that does', () => {
    const result = frameBudget(['lost.json', allFailed])

    expect(result.verdict).toBe('FAIL')
    expect(result.checks).toEqual([{ name: 'pairs', pass: false, detail: '0 window/desktop pairs (needs >= 3); recorded failures: lost.json 2' }])
  })

  it('judges the pairs of another file beside one in which every launch failed, and names the failures', () => {
    const result = frameBudget(['a.json', { runs: threePairs() }], ['lost.json', allFailed])

    expect(result.verdict).toBe('PASS')
    expect(check(result, 'pairs').detail).toBe('3 window/desktop pairs (needs >= 3); recorded failures: lost.json 2')
  })
})

type Row = [t: number, mode: string, enabled: boolean, skate: number, feetMaxError: number, performingName: string | null, performingLayer: string | null, performingPhase: string | null, pendingGoal: boolean, goalX: number | null]

/** A synthetic `measure --scenario` record: one row per snapshot, `t` in ms since the playClip post, flat feet (`skateContact` is `skate`). */
function scenarioRecord(scenario: 'gesture-walk' | 'action-preempt', rows: readonly (readonly unknown[])[], extra: Record<string, unknown> = {}) {
  return {
    kind: 'stage-scenario',
    version: 1,
    scenario,
    clip: scenario === 'gesture-walk' ? 'arms-wave' : 'dance-long',
    seconds: 12,
    stopAtMs: (rows.at(-1)?.[0] ?? 13_000) as number,
    measurement: { fps: 60, frames: 1200, p95StageMs: 2.1, p95FrameStageMs: 1.8 },
    valid: true,
    series: { columns: [...stageScenarioColumns], rows: rows.map(row => [...row, row[3]]) },
    ...extra,
  }
}

/** 130 snapshots 100 ms apart, walking with arms-wave on the upper layer. */
function gestureRows(edit: (row: Row, index: number) => Row = row => row): Row[] {
  return Array.from({ length: 130 }, (_, index): Row => edit([(index + 1) * 100, index % 40 === 39 ? 'turning' : 'walking', true, 0.001, 0.002, 'arms-wave', 'upper', 'playing', false, 10], index))
}

/**
 * Walk lead-in, 5 settling samples (gait still on by the director's design), 100 playing samples with the gait off, the
 * clear at t 10.6 s, the held goal issued `resumeMs` later and walked for 1.5 s.
 */
function preemptRows(options: { resumeMs?: number | null, edit?: (row: Row, index: number) => Row } = {}): Row[] {
  const { resumeMs = 500, edit = row => row } = options
  const rows: Row[] = [[-200, 'walking', true, 0.001, 0.001, null, null, null, false, 10], [-100, 'walking', true, 0.001, 0.001, null, null, null, false, 10]]
  for (let index = 0; index < 5; index += 1)
    rows.push([index * 100, 'walking', true, 0.001, 0.001, 'dance-long', 'full', 'settling', true, null])
  for (let index = 0; index < 100; index += 1)
    rows.push([500 + index * 100, 'idle', false, 0, 0.001, 'dance-long', 'full', 'playing', true, null])
  for (let t = 10_600; t <= 14_000; t += 100) {
    const issued = resumeMs !== null && t >= 10_600 + resumeMs
    const arrived = issued && t >= 10_600 + resumeMs + 1_500
    rows.push([t, issued && !arrived ? 'walking' : 'idle', true, 0.001, 0.001, null, null, null, !issued, issued && !arrived ? 10 : null])
  }
  return rows.map(edit)
}

const gestureWalk = (rows: Row[], extra?: Record<string, unknown>) => gateGestureWalk(readStageEvidence('gw', scenarioRecord('gesture-walk', rows, extra)))
const arrivedResume = { heldX: 10, goalX: 10, fromX: 4, end: { outcome: 'arrived', goalX: 10, rootX: 10.02 } }
const actionPreempt = (rows: Row[], extra?: Record<string, unknown>) => gateActionPreempt(readStageEvidence('ap', scenarioRecord('action-preempt', rows, { stopAtMs: 10_500, resume: arrivedResume, ...extra })))

describe('stage-gesture-walk', () => {
  it('judges the contact-point skate of a record that has it, and the ankle skate of an older record without that column', () => {
    const rolling = gestureRows().map(row => [...row, 0.001])
    rolling.forEach(row => (row[3] = 0.3))
    const contact = gateGestureWalk(readStageEvidence('roll', scenarioRecord('gesture-walk', [], { series: { columns: [...stageScenarioColumns], rows: rolling } })))
    expect(check(contact, 'roll skate')).toMatchObject({ pass: true, detail: expect.stringContaining('locomotion.skateContact') })
    const older = gateGestureWalk(readStageEvidence('old', scenarioRecord('gesture-walk', [], { series: { columns: stageScenarioColumns.slice(0, -1), rows: gestureRows() } })))
    expect(check(older, 'old skate')).toMatchObject({ pass: true, detail: expect.stringContaining('locomotion.skate ') })
  })

  it('passes an arm clip kept over a 13 s walk', () => {
    const result = gestureWalk(gestureRows())

    expect(result.verdict).toBe('PASS')
    expect(check(result, 'gw walk span').detail).toContain('12.6 s walking with arms-wave on the upper layer')
    expect(check(result, 'gw presence').detail).toContain('130 of 130 samples')
  })

  it('fails a full clip that stops the gait and names the frames', () => {
    const result = gestureWalk(gestureRows((row, index) => index >= 40 && index < 46 ? [row[0], 'idle', false, 0, 0.001, 'legs-step', 'full', 'playing', true, null] : row))

    expect(result.verdict).toBe('FAIL')
    expect(check(result, 'gw gait enabled')).toMatchObject({ pass: false, detail: expect.stringContaining('6 of 130 samples with locomotion.enabled false: #40 (t 4.1 s), #41 (t 4.2 s)') })
  })

  it('fails when the clip is on the upper layer in fewer than 80 % of the samples', () => {
    const result = gestureWalk(gestureRows((row, index) => index % 4 === 0 ? [...row.slice(0, 5), null, null, null, false, 10] as Row : row))

    expect(check(result, 'gw presence')).toMatchObject({ pass: false, detail: expect.stringContaining('97 of 130 samples (74.62 %') })
    expect(check(result, 'gw gait enabled').pass).toBe(true)
  })

  it('fails a planted foot that slides 0.05 and a walk shorter than the scenario span', () => {
    const result = gestureWalk(gestureRows((row, index) => index === 7 ? [row[0], row[1], true, 0.05, row[4], ...row.slice(5)] as Row : row).slice(0, 60))

    expect(check(result, 'gw skate').pass).toBe(false)
    expect(check(result, 'gw feet').pass).toBe(true)
    expect(check(result, 'gw walk span')).toMatchObject({ pass: false, detail: expect.stringContaining('5.8 s walking') })
  })

  it('fails a record measured with a 3 s span whose walk is only 3 s long', () => {
    const result = gestureWalk(gestureRows().slice(0, 31), { seconds: 3 })

    expect(check(result, 'gw walk span')).toMatchObject({ pass: false, detail: expect.stringContaining('3 s walking') })
    expect(result.verdict).toBe('FAIL')
  })

  it('fails a record measured under concurrent load', () => {
    expect(check(gestureWalk(gestureRows(), { valid: false }), 'gw load')).toMatchObject({ pass: false, detail: 'INVALID-CONCURRENT-LOAD' })
  })
})

describe('stage-action-preempt', () => {
  it('passes a dance that holds the goal and resumes it, excluding settling samples from the gait check', () => {
    const result = actionPreempt(preemptRows())

    expect(result.verdict).toBe('PASS')
    expect(check(result, 'ap performance').detail).toBe('105 samples performing dance-long on the full layer: 100 playing, 5 settling (settling keeps the gait on and is not gated)')
    expect(check(result, 'ap goal resume').detail).toContain('goal issued 0.5 s after action.performing cleared')
    expect(check(result, 'ap resumed walk').detail).toBe('15 samples on the move from root 4 for the goal at 10; arrived at root 10.02')
  })

  it('fails a playing sample with the gait on and names it', () => {
    const result = actionPreempt(preemptRows({ edit: (row, index) => index === 7 ? [row[0], 'walking', true, ...row.slice(3)] as Row : row }))

    expect(result.verdict).toBe('FAIL')
    expect(check(result, 'ap gait off while playing')).toMatchObject({ pass: false, detail: expect.stringContaining('1 of 100 playing samples with locomotion.enabled true: #7 (t 0.5 s)') })
  })

  it('fails a playing sample without a pending goal', () => {
    const result = actionPreempt(preemptRows({ edit: (row, index) => index === 50 ? [...row.slice(0, 8), false, null] as Row : row }))

    expect(check(result, 'ap pending goal')).toMatchObject({ pass: false, detail: expect.stringContaining('#50') })
  })

  it('fails a goal resumed later than 3 s or never', () => {
    expect(check(actionPreempt(preemptRows({ resumeMs: 3_100 })), 'ap goal resume')).toMatchObject({ pass: false, detail: expect.stringContaining('3.1 s') })
    expect(check(actionPreempt(preemptRows({ resumeMs: null })), 'ap goal resume')).toMatchObject({ pass: false, detail: 'no goal issued after action.performing cleared at t 10.6 s' })
  })

  it('fails a held goal her stop already reached, which arrives on the update it is issued (issue 480)', () => {
    const reached = preemptRows({ edit: row => row[0] === 11_100 ? [row[0], 'idle', true, 0.001, 0.001, null, null, null, false, 10] as Row : row[0] > 11_100 ? [row[0], 'idle', true, 0.001, 0.001, null, null, null, false, null] as Row : row })
    const result = actionPreempt(reached, { resume: { ...arrivedResume, fromX: 10.01, end: { outcome: 'arrived', goalX: 10, rootX: 10.01 } } })

    expect(check(result, 'ap goal resume').pass).toBe(true)
    expect(check(result, 'ap resumed walk')).toMatchObject({ pass: false, detail: expect.stringContaining('she never left idle for it') })
    expect(result.verdict).toBe('FAIL')
  })

  it('fails a resumed walk that moves closer and is then cleared short of the goal', () => {
    const cancelled = actionPreempt(preemptRows(), { resume: { ...arrivedResume, end: { outcome: 'cancelled', goalX: 10, rootX: 5 } } })

    expect(check(cancelled, 'ap resumed walk')).toMatchObject({ pass: false, detail: expect.stringContaining('the director ended goal 10 as cancelled') })
  })

  it('fails a goal other than the held one, a walk that never ends, and a record without a resume', () => {
    expect(check(actionPreempt(preemptRows(), { resume: { ...arrivedResume, heldX: 12 } }), 'ap resumed walk').detail).toContain('the issued goal is not the held goal at 12')
    const otherGoal = preemptRows({ edit: row => row[9] === 10 && row[0] > 10_600 ? [...row.slice(0, 9), 12] as Row : row })
    expect(check(actionPreempt(otherGoal), 'ap resumed walk').detail).toContain('the samples issued goal 12')
    expect(check(actionPreempt(preemptRows(), { resume: { ...arrivedResume, end: null } }), 'ap resumed walk').detail).toContain('it did not end')
    expect(check(actionPreempt(preemptRows(), { resume: null }), 'ap resumed walk')).toMatchObject({ pass: false, detail: 'no resume record' })
  })

  it('fails a clip that ended on its own before Stop clip was posted, or a record without the stop time', () => {
    const result = actionPreempt(preemptRows(), { stopAtMs: 10_600 })

    expect(check(result, 'ap goal resume')).toMatchObject({ pass: false, detail: 'dance-long ended at t 10.6 s, before Stop clip was posted' })
    expect(check(actionPreempt(preemptRows(), { stopAtMs: null }), 'ap goal resume')).toMatchObject({ pass: false, detail: 'no Stop clip time recorded' })
  })

  it('fails the stage budget and a run in which the clip never played', () => {
    const budget = (figures: Record<string, number>) => check(actionPreempt(preemptRows(), { measurement: { fps: 60, frames: 1200, ...figures } }), 'ap p95-frame-stage-ms')
    expect(budget({ p95StageMs: 4.5, p95FrameStageMs: 4 }).pass).toBe(true)
    expect(budget({ p95StageMs: 5, p95FrameStageMs: 4.5 })).toMatchObject({ pass: false, detail: 'per-frame p95 of AIRI stage time 4.5 ms (limit <= 4); sum of per-stage p95 5 ms, information only' })
    expect(budget({ p95StageMs: 2 })).toMatchObject({ pass: false, detail: 'no p95FrameStageMs recorded; sum of per-stage p95 2 ms, information only' })
    expect(check(actionPreempt(preemptRows(), { measurement: null }), 'ap p95-frame-stage-ms')).toMatchObject({ pass: false, detail: 'no p95FrameStageMs recorded' })
    const refused = actionPreempt(preemptRows({ edit: row => [...row.slice(0, 5), null, null, null, false, row[9]] as Row }))
    expect(check(refused, 'ap performance')).toMatchObject({ pass: false, detail: 'no sample performing dance-long on the full layer' })
  })
})

describe('scenario records', () => {
  it('fail with the recorded refusal or timeout instead of the checks a run without a performance would fail', () => {
    const refused = gateGestureWalk(readStageEvidence('gw', scenarioRecord('gesture-walk', [], { refusal: 'asleep' })))
    const late = gateActionPreempt(readStageEvidence('ap', scenarioRecord('action-preempt', preemptRows({ resumeMs: null }), { refusal: null, timedOut: true })))

    expect(refused).toEqual({ id: 'stage-gesture-walk', verdict: 'FAIL', checks: [{ name: 'gw ran', pass: false, detail: 'the director refused arms-wave: asleep' }] })
    expect(late).toEqual({ id: 'stage-action-preempt', verdict: 'FAIL', checks: [{ name: 'ap ran', pass: false, detail: 'timed out: no goal followed the stop' }] })
  })

  it('feed only the scenario gates', () => {
    const results = runStageGates(readStageEvidence('gw', scenarioRecord('gesture-walk', gestureRows())))

    expect(results.map(result => `${result.id}: ${result.verdict}`)).toEqual([
      'stage-walk-skate: NO INPUT',
      'stage-arm-penetration: NO INPUT',
      'stage-frame-budget: NO INPUT',
      'stage-gesture-walk: PASS',
      'stage-action-preempt: NO INPUT',
      'stage-handoff: NO INPUT',
    ])
  })

  it('refuse an unknown scenario and a malformed row', () => {
    expect(() => readStageEvidence('x', scenarioRecord('gesture-walk', gestureRows(), { scenario: 'moonwalk' }))).toThrow('x: scenario must be gesture-walk or action-preempt')
    const rows: unknown[][] = gestureRows()
    rows[3] = [400, 'walking', 'yes', 0, 0, null, null, null, false, null]
    expect(() => readStageEvidence('x', scenarioRecord('gesture-walk', rows))).toThrow('x: series row 3 is malformed')
  })
})

describe('readStageEvidence', () => {
  it('refuses unknown and malformed evidence', () => {
    expect(() => readStageEvidence('empty', {})).toThrow('empty: no stage gate input')
    expect(() => readStageEvidence('bad', { result: { mode: 'desktop', fps: 'fast' } })).toThrow('bad: result is not a measured run')
    expect(() => readStageEvidence('old', { result: { ...frameRecord('desktop').result, p95FrameStageMs: undefined } })).toThrow('old: result is not a measured run (mode, fps, p95StageMs, p95FrameStageMs, readbackMs, frames); p95FrameStageMs is missing, measure again with a current build')
    expect(() => readStageEvidence('cols', { perFrameSeries: { columns: ['mode'], rows: [] } })).toThrow('needs the columns mode, skate and feetMaxError')
    expect(() => readStageEvidence('list', [])).toThrow('evidence must be a JSON object')
  })
})

describe('stage-handoff', () => {
  /**
   * A walk from x = 10 on a display with origin 0 to x = 70 on a display with origin 50 and back, one sample per unit.
   * The window follows at x = 46 on the way out and at x = 34 on the way back.
   */
  function record(patch: { final?: Record<string, unknown>, timedOut?: boolean } = {}) {
    const out = Array.from({ length: 60 }, (_, index) => ({ rootX: 11 + index, goalX: 70, originX: 11 + index < 46 ? 0 : 50 }))
    const back = Array.from({ length: 60 }, (_, index) => ({ rootX: 69 - index, goalX: 10, originX: 69 - index > 34 ? 50 : 0 }))
    const rows: unknown[][] = [...out, ...back].map((sample, index) =>
      [index * 100, sample.rootX === sample.goalX ? 'idle' : 'walking', 0.0001, 0.0002, sample.rootX, sample.originX, sample.goalX, 100, 300, 0.0001])
    return {
      kind: 'stage-handoff',
      refusal: null,
      from: { rootX: 10, originX: 0 },
      goals: [70, 10],
      timedOut: patch.timedOut ?? false,
      final: { rootX: 10, originX: 0, mode: 'idle', placementX: 400, placementWidth: 300, viewWidth: 1920, ...patch.final },
      perFrameSeries: { columns: [...stageHandOffColumns], rows },
    }
  }
  const originAt = stageHandOffColumns.indexOf('originX')
  const verdict = (results: GateResult[], id: string) => results.find(result => result.id === id)?.verdict

  it('passes a walk the window followed there and back, and feeds the same walk to stage-walk-skate', () => {
    const results = runStageGates(readStageEvidence('handoff', record()))

    expect(verdict(results, 'stage-handoff')).toBe('PASS')
    expect(verdict(results, 'stage-walk-skate')).toBe('PASS')
  })

  it('fails when the window never followed, or went back and forth on the way', () => {
    const stayed = record()
    stayed.perFrameSeries.rows.forEach((row) => {
      row[originAt] = 0
    })
    const flapped = record()
    flapped.perFrameSeries.rows[50]![originAt] = 0

    expect(check(gateHandOff(readStageEvidence('stayed', stayed)), 'stayed window followed').pass).toBe(false)
    expect(check(gateHandOff(readStageEvidence('flapped', flapped)), 'flapped window followed').detail).toContain('0 -> 50 -> 0 -> 50 -> 0')
  })

  it('fails a teleport on the way, a goal she did not reach, and a character left outside the window', () => {
    const teleported = record()
    teleported.perFrameSeries.rows.splice(20, 20)
    const stuck = record({ timedOut: true, final: { rootX: 52, originX: 50, mode: 'walking' } })
    stuck.perFrameSeries.rows.splice(40)

    expect(check(gateHandOff(readStageEvidence('teleported', teleported)), 'teleported root continuous').pass).toBe(false)
    expect(check(gateHandOff(readStageEvidence('stuck', stuck)), 'stuck arrived').detail).toContain('reached 0 of 2 goals')
    expect(check(gateHandOff(readStageEvidence('unseen', record({ final: { placementX: 1900 } }))), 'unseen seen').pass).toBe(false)
  })

  it('judges a hand-off walk on the contact point when the record carries skateContact, and an older record on the ankle', () => {
    const rolled = record()
    rolled.perFrameSeries = { columns: [...stageHandOffColumns], rows: rolled.perFrameSeries.rows.map(row => [...row.slice(0, 2), 0.3, ...row.slice(3, -1), 0.001]) }
    const older = record()
    older.perFrameSeries = { columns: stageHandOffColumns.slice(0, -1), rows: older.perFrameSeries.rows.map(row => row.slice(0, -1)) }

    expect(check(gateWalkSkate(readStageEvidence('rolled', rolled)), 'rolled skate')).toMatchObject({ pass: true, detail: expect.stringContaining('max locomotion.skateContact 0.001 ') })
    expect(check(gateWalkSkate(readStageEvidence('older', older)), 'older skate').detail).toContain('max locomotion.skate 0.0001 ')
    expect(verdict(runStageGates(readStageEvidence('older', older)), 'stage-handoff')).toBe('PASS')
  })

  it('fails a run the scenario refused, with its reason', () => {
    const refused = { kind: 'stage-handoff', refusal: 'hand-off is off', from: null, goals: [], timedOut: false, final: null, perFrameSeries: { columns: [...stageHandOffColumns], rows: [] } }

    const result = gateHandOff(readStageEvidence('refused', refused))

    expect(result.verdict).toBe('FAIL')
    expect(check(result, 'refused ran').detail).toBe('hand-off is off')
  })
})
