import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { runMotion3d } from '../cli/run'
import { parseRunArguments } from './arguments'

const directories: string[] = []
// A model named in the caller's shell would turn the missing-model case into a real run.
beforeEach(() => vi.stubEnv('AIRI_QA_MMD_MODEL', undefined))
afterEach(() => {
  vi.unstubAllEnvs()
  directories.splice(0).forEach(path => rmSync(path, { recursive: true, force: true }))
})

function fixture() {
  const cwd = mkdtempSync(join(tmpdir(), 'motion3d-arguments-'))
  directories.push(cwd)
  writeFileSync(join(cwd, 'model.pmx'), 'external model bytes')
  return { cwd, repoRoot: cwd, signal: new AbortController().signal }
}

it('resolves paths against the caller and applies scenario defaults', () => {
  const context = fixture()
  const options = parseRunArguments(['--model', 'model.pmx', '--scenario', 'idle', '--seed', '2', '--out', 'capture', '--verify-determinism'], context.cwd)
  expect(options.model).toBe(join(context.cwd, 'model.pmx'))
  expect(options.out).toBe(join(context.cwd, 'capture'))
  expect([options.seed, options.seconds, options.warmupSeconds, options.verifyDeterminism]).toEqual([2, 60, 10, true])
})

it('reads the model from AIRI_QA_MMD_MODEL unless --model names one', () => {
  const context = fixture()
  writeFileSync(join(context.cwd, 'other.pmx'), 'external model bytes')
  vi.stubEnv('AIRI_QA_MMD_MODEL', join(context.cwd, 'model.pmx'))
  const parse = (extra: string[]) => parseRunArguments(['--scenario', 'idle', '--out', 'capture', ...extra], context.cwd)
  expect(parse([]).model).toBe(join(context.cwd, 'model.pmx'))
  expect(parse(['--model', 'other.pmx']).model).toBe(join(context.cwd, 'other.pmx'))
})

it.each([
  ['missing model', ['--scenario', 'idle', '--out', 'capture']],
  ['unreadable model', ['--model', 'missing.pmx', '--scenario', 'idle', '--out', 'capture']],
  ['unknown scenario', ['--model', 'model.pmx', '--scenario', 'missing', '--out', 'capture']],
  ['existing output', ['--model', 'model.pmx', '--scenario', 'idle', '--out', '.']],
  ['unknown flag', ['--model', 'model.pmx', '--scenario', 'idle', '--swagger', '--out', 'capture']],
  ['knob out of range', ['--model', 'model.pmx', '--scenario', 'speak', '--pep', '1.5', '--out', 'capture']],
  ['unknown solver', ['--model', 'model.pmx', '--scenario', 'idle', '--solver', 'ammo', '--out', 'capture']],
])('refuses %s with exit 2 before a run starts', async (_, args) => {
  expect(await runMotion3d(args, fixture())).toBe(2)
})

it('takes the clearance measure, and refuses it for a scenario in which a clip claims an arm', () => {
  const context = fixture()
  const parse = (scenario: string, extra: string[]) => parseRunArguments(['--model', 'model.pmx', '--scenario', scenario, '--out', 'capture', ...extra], context.cwd)
  expect([parse('idle', []).clearance, parse('idle', ['--clearance']).clearance]).toEqual([false, true])
  expect(parse('gesture-under-clip', []).clearance).toBe(false)
  expect(() => parse('gesture-under-clip', ['--clearance'])).toThrow('clip-driven arms')
})

it('takes the secondary motion measure only when asked', () => {
  const context = fixture()
  const parse = (extra: string[]) => parseRunArguments(['--model', 'model.pmx', '--scenario', 'settle', '--out', 'capture', ...extra], context.cwd)
  expect([parse([]).secondary, parse(['--secondary']).secondary]).toEqual([false, true])
})

it('runs Bullet unless the secondary solver is asked for', () => {
  const context = fixture()
  const parse = (extra: string[]) => parseRunArguments(['--model', 'model.pmx', '--scenario', 'walk', '--out', 'capture', ...extra], context.cwd)
  expect([parse([]).solver, parse(['--solver', 'secondary']).solver]).toEqual(['bullet', 'secondary'])
})

it('takes the secondary report where a clip claims an arm, refuses the clearance there, and takes a baseline only with the report', () => {
  const context = fixture()
  const parse = (scenario: string, extra: string[]) => parseRunArguments(['--model', 'model.pmx', '--scenario', scenario, '--out', 'capture', ...extra], context.cwd)
  expect([parse('idle', []).secondaryReport, parse('idle', ['--secondary-report']).secondaryReport]).toEqual([false, true])
  expect(parse('idle', ['--secondary-report', '--baseline', 'main']).baseline).toBe('main')
  expect(() => parse('idle', ['--baseline', 'main'])).toThrow('needs --secondary-report')
  expect(parse('gesture-under-clip', ['--secondary-report']).secondaryReport).toBe(true)
  expect(() => parse('gesture-under-clip', ['--secondary-report', '--clearance'])).toThrow('clip-driven arms')
})

it('takes tracked bones and injected faults only with the secondary report, in scored frames', () => {
  const context = fixture()
  const parse = (extra: string[]) => parseRunArguments(['--model', 'model.pmx', '--scenario', 'jump', '--out', 'capture', ...extra], context.cwd)
  const options = parse(['--secondary-report', '--track-bone', '左袖_1_4', '--track-bone', 'Q_0_12', '--inject-fault', 'flip:左Fhair@2.5', '--inject-fault', 'freeze:DressB_1@1-3.5'])
  expect(options.trackBones).toEqual(['左袖_1_4', 'Q_0_12'])
  expect(options.faults).toEqual([{ kind: 'flip', bone: '左Fhair', frame: 150 }, { kind: 'freeze', bone: 'DressB_1', from: 60, to: 210 }])
  expect(() => parse(['--track-bone', 'Q_0_12'])).toThrow('needs --secondary-report')
  expect(() => parse(['--inject-fault', 'flip:a@1'])).toThrow('needs --secondary-report')
  expect(() => parse(['--secondary-report', '--inject-fault', 'freeze:a@3-1'])).toThrow('--inject-fault takes')
})
