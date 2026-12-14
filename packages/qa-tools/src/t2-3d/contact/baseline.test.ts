import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, expect, it } from 'vitest'

import { baselineRuntimeDiff } from './baseline'

const directories: string[] = []
afterEach(() => directories.splice(0).forEach(path => rmSync(path, { recursive: true, force: true })))

function repository() {
  const root = mkdtempSync(join(tmpdir(), 'motion3d-baseline-'))
  directories.push(root)
  const git = (...args: string[]) => execFileSync('git', ['-C', root, '-c', 'user.name=QA', '-c', 'user.email=user@example.com', ...args])
  git('init', '-q')
  const write = (path: string, text: string) => {
    mkdirSync(join(root, path, '..'), { recursive: true })
    writeFileSync(join(root, path), text)
  }
  write('packages/runtime/solver.ts', 'export const a = 1\n')
  git('add', '-A')
  git('commit', '-q', '-m', 'base')
  return { root, write }
}

it('accepts harness and documentation changes and names every runtime file that differs, untracked ones included', () => {
  const { root, write } = repository()
  write('packages/qa-tools/src/report.ts', 'export {}\n')
  write('packages/lab-tools/src/lab.ts', 'export {}\n')
  write('apps/motion-review/src/site.ts', 'export {}\n')
  write('docs/notes.md', 'notes\n')
  expect(baselineRuntimeDiff(root, 'HEAD').runtimeDiff).toEqual([])
  write('packages/runtime/solver.ts', 'export const a = 2\n')
  write('packages/runtime/extra.ts', 'export {}\n')
  expect(baselineRuntimeDiff(root, 'HEAD').runtimeDiff).toEqual(['packages/runtime/extra.ts', 'packages/runtime/solver.ts'])
})
