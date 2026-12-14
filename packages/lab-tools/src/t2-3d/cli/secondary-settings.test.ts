import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect, it, vi } from 'vitest'

import { secondarySettingsMotion3d } from './secondary-settings'

it('refuses incomplete merges, run options during merge and overwriting a source report before doing work', async ({ onTestFinished }) => {
  const cwd = mkdtempSync(join(tmpdir(), 'secondary-settings-'))
  onTestFinished(() => rmSync(cwd, { recursive: true, force: true }))
  const context = { cwd, repoRoot: cwd, signal: new AbortController().signal }
  const error = vi.spyOn(console, 'error').mockImplementation(() => {})
  const merge = ['--merge', 'a.json', 'b.json']
  expect(await secondarySettingsMotion3d(['--merge', '--case', 'ponytail/control', '--config', 'baseline', '--out', 'run.json'], context)).toBe(2)
  expect(existsSync(join(cwd, 'run.json'))).toBe(false)
  expect(await secondarySettingsMotion3d(['--merge', 'a.json'], context)).toBe(2)
  expect(error).toHaveBeenCalledWith(expect.stringContaining('at least two reports'))
  for (const flag of ['--seed', '--rates', '--repeats']) {
    expect(await secondarySettingsMotion3d([flag, '60', ...merge], context)).toBe(2)
    expect(error).toHaveBeenCalledWith(expect.stringContaining(flag))
  }
  expect(await secondarySettingsMotion3d([...merge, '--out', './a.json'], context)).toBe(2)
  expect(error).toHaveBeenCalledWith(expect.stringContaining('overwrite'))
})
