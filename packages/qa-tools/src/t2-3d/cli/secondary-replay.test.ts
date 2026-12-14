import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect, it, vi } from 'vitest'

import { secondaryReplayMotion3d } from './secondary-replay'

vi.mock(import('../../evidence/run'), () => ({
  readGitStateFromRepo: () => ({ gitSha: 'test', dirty: false }),
}))

it('keeps a Unicode model stem as the replay folder without allowing traversal or summary collisions', async ({ onTestFinished }) => {
  const cwd = mkdtempSync(join(tmpdir(), 'secondary-replay-'))
  onTestFinished(() => rmSync(cwd, { recursive: true, force: true }))
  const stem = 'モデル 2.0'
  writeFileSync(join(cwd, `${stem}.pmx`), '')
  const args = ['--model', `${stem}.pmx`, '--out', 'run', '--recording', 'missing']
  const context = { cwd, repoRoot: cwd, signal: new AbortController().signal }
  for (const label of ['..', '../run', 'nested\\run', 'Secondary-Replay.json'])
    expect(await secondaryReplayMotion3d([...args, '--label', label], context)).toBe(2)
  expect(existsSync(join(cwd, 'run'))).toBe(false)

  // A missing recording must leave a per-model failure in the summary, after folder creation.
  expect(await secondaryReplayMotion3d(args, context)).toBe(1)
  expect(existsSync(join(cwd, 'run', stem, 'replays'))).toBe(true)
})
