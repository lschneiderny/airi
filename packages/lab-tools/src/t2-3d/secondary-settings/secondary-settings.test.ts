import type { SavedReport } from './compare'
import type { Settings, SettingsConfig } from './settings'

import { describe, expect, it } from 'vitest'

import { rigDigest } from '../secondary-profile/replay'
import { digestOf } from '../secondary-stress/report'
import { buildRig, RIGS } from '../secondary-stress/rigs'
import { buildSettingsReport, mergeSettingsReports } from './compare'
import { applySettings, parseConfig } from './settings'

const FROZEN = { name: 'frozen', settings: { damping: 1 } }
const DAMPED = { name: 'damped', settings: { damping: 0.99 } }
const THICK = { name: 'thick', settings: { radius: 1.25 } }

/** A clock that runs at a random pace, so a digest that read the timings would change between runs. */
function noisyClock() {
  let now = 0
  return () => (now += Math.random())
}

const BUILD = { revision: 'abc123', dirty: false }
const saved = (path: string, report: SavedReport['report']): SavedReport => ({ path, report })

describe('secondary settings comparison', { timeout: 20_000 }, () => {
  it('flags a clearance won by freezing the hair as a false win', () => {
    const { report } = buildSettingsReport({ seed: 1, rates: [60], only: ['ponytail/turn/3'], configs: [FROZEN, THICK], repeats: 1 })
    const baseline = report.rows.find(row => row.key === '')!
    expect(baseline.readings.contact.penetratingPairStates).toBeGreaterThan(0)
    const [frozen, thick] = report.comparisons[0].configs
    expect(frozen.highlights).toEqual(expect.arrayContaining(['false-win', 'motion-lost', 'contact-better']))
    expect(frozen.against.swingRetained).toBeLessThan(0.01)
    // Thicker samples clear the same contact while the tail keeps swinging: no false win.
    expect(thick.highlights).toContain('contact-better')
    expect(thick.highlights).not.toContain('false-win')
    expect(report.review.find(entry => entry.config === 'frozen')).toMatchObject({ highlights: expect.arrayContaining(['false-win']), replay: expect.stringContaining('--config frozen:damping=1') })
  })

  it('keeps every row the same whatever the order of the configurations, alone or together, and leaves timings out', () => {
    const only = ['twin-braids/reversal/3', 'ponytail/control']
    const forward = buildSettingsReport({ seed: 2, rates: [144], only, configs: [FROZEN, DAMPED], repeats: 2, clock: noisyClock() })
    const backward = buildSettingsReport({ seed: 2, rates: [144], only, configs: [DAMPED, FROZEN], repeats: 2, clock: noisyClock() })
    const alone = buildSettingsReport({ seed: 2, rates: [144], only: ['twin-braids/reversal/3'], configs: [DAMPED], repeats: 1 })
    const digests = (rows: typeof alone.report.rows) => new Map(rows.map(row => [`${row.case}@${row.hz}@${row.key}`, row.digest]))
    expect(digests(backward.report.rows)).toEqual(digests(forward.report.rows))
    for (const row of alone.report.rows)
      expect(digests(forward.report.rows).get(`${row.case}@${row.hz}@${row.key}`)).toBe(row.digest)
    expect(forward.report.determinism).toMatchObject({ checked: true, identical: true })
    const timing = forward.timings['twin-braids/reversal/3@144@damped']
    expect(timing.repeats).toHaveLength(2)
    expect(Number.isFinite(timing.spread)).toBe(true)
    // The worst interval is part of the row, so it repeats with it.
    const row = alone.report.rows.find(entry => entry.key === 'damping=0.99')!
    expect(row.readings.worstInterval.end).toBeGreaterThanOrEqual(row.readings.worstInterval.start)
    expect(row.replay).toBe('pnpm lab:motion3d secondary-settings --case twin-braids/reversal/3 --seed 2 --rates 144 --config damped:damping=0.99 --repeats 2')
  })

  it('merges separately run configurations and refuses rows fed different inputs', () => {
    const only = ['long-coat/crouch/3']
    const run = (configs: SettingsConfig[], seed = 1, build = BUILD) => buildSettingsReport({ seed, rates: [60], only, configs, repeats: 1, build }).report
    const a = run([FROZEN])
    const b = run([DAMPED])
    expect(mergeSettingsReports([saved('a', a), saved('b', b)]).comparisons).toEqual(run([FROZEN, DAMPED]).comparisons)

    expect(() => mergeSettingsReports([saved('a', a), saved('c', run([DAMPED], 4))])).toThrow(/input mismatch in long-coat\/crouch\/3 at 60 Hz: .* differ in seed .*recipe .*frames/)
    expect(() => mergeSettingsReports([saved('a', a), saved('b', run([DAMPED], 1, { revision: 'def456', dirty: false }))])).toThrow(/different builds/)
    expect(() => mergeSettingsReports([saved('a', a), saved('b', run([DAMPED], 1, { revision: 'abc123', dirty: true }))])).toThrow(/uncommitted/)
    const damaged = structuredClone(b)
    damaged.rows[1].readings.contact.episodes += 1
    expect(() => mergeSettingsReports([saved('a', a), saved('b', damaged)])).toThrow(/digest/)
    const moved = structuredClone(b)
    moved.build.revision = 'def456'
    expect(() => mergeSettingsReports([saved('a', a), saved('b', moved)])).toThrow(/digest/)
    const { digest: _digest, ...body } = structuredClone(b)
    body.determinism = { ...body.determinism, identical: false, disagreements: [{ case: only[0], hz: 60, config: 'damped', repeat: 1 }] }
    expect(() => mergeSettingsReports([saved('a', a), saved('b', { ...body, digest: digestOf(body) })])).toThrow(/repeats that read differently/)
  })

  it('reads the same settings alike whatever order their keys were given in', () => {
    const run = (settings: Settings) => buildSettingsReport({ seed: 1, rates: [60], only: ['ponytail/control'], configs: [{ name: 'both', settings }], repeats: 1, build: BUILD }).report
    const typed = run({ radius: 1.25, damping: 0.99 })
    const replayed = run(parseConfig('both:damping=0.99,radius=1.25').settings)
    expect(typed.rows.map(row => row.digest)).toEqual(replayed.rows.map(row => row.digest))
    expect(mergeSettingsReports([saved('typed', typed), saved('replayed', replayed)]).rows).toHaveLength(2)
  })

  it('states missing and inapplicable readings instead of dropping them', () => {
    const { report } = buildSettingsReport({ seed: 1, rates: [60], only: ['ponytail/control', 'ponytail/turn/3'], configs: [DAMPED], repeats: 1 })
    const [control, turn] = report.comparisons
    expect(control.configs[0].against.swingRetained).toBeNull()
    expect(control.configs[0].missing.map(entry => entry.reading)).toContain('swingRetained, tipSpeedRetained')
    const baselineTurn = report.rows.find(row => row.case === 'ponytail/turn/3' && row.key === '')!
    expect(baselineTurn.readings.settling.slowest).toBeNull()
    expect(baselineTurn.readings.missing).toContainEqual({ reading: 'settling.slowest', reason: expect.stringMatching(/never settled/) })
    expect(baselineTurn.readings.inapplicable).toContainEqual({ reading: 'motion.narrowestHem', reason: 'ponytail has no sheet' })
    expect(turn.configs[0].against.settleLater).toBeNull()
  })

  it('applies settings to a copy and refuses settings outside the bounded set', () => {
    const built = buildRig(RIGS.find(rig => rig.id === 'wide-skirt')!)
    const before = rigDigest(built.rig)
    const changed = applySettings(built.rig, { damping: 1, hang: 8, radius: 2 })
    expect(rigDigest(built.rig)).toBe(before)
    expect(rigDigest(changed)).not.toBe(before)
    expect(() => parseConfig('baseline:damping=1')).toThrow(/unchanged rig/)
    expect(() => parseConfig('stiff:damping=2')).toThrow(/from 0 to 1/)
    expect(() => parseConfig('stiff:gravity=0')).toThrow(/not one of/)
    expect(() => buildSettingsReport({ seed: 1, rates: [60], only: ['ponytail/control'], configs: [FROZEN, { name: 'also-frozen', settings: { damping: 1 } }], repeats: 1 })).toThrow(/same values/)
  })
})
