import type { WorkspacePackage } from './lib/recorded-motion'

import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

import { findRecordedMotion, numericTableIn } from './lib/recorded-motion'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..')

/** `pnpm verify` runs this test when a body-motion package, a package manifest, or a motion file changes (`fileGuards` in `verify-plan.ts`). */
function workspacePackages(): WorkspacePackage[] {
  return ['packages', 'apps'].flatMap(parent => readdirSync(join(repoRoot, parent)).map(child => `${parent}/${child}`)).filter(dir => existsSync(join(repoRoot, dir, 'package.json'))).map((dir) => {
    const manifest = JSON.parse(readFileSync(join(repoRoot, dir, 'package.json'), 'utf8')) as Record<string, unknown> & { name: string }
    const fields = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'] as const
    return { dir, name: manifest.name, dependencies: fields.flatMap(field => Object.keys((manifest[field] as Record<string, string> | undefined) ?? {})) }
  })
}

function repositoryFiles(): string[] {
  const result = spawnSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '--', 'packages', 'apps'], { cwd: repoRoot, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
  if (result.status !== 0)
    throw new Error(`git ls-files failed: ${result.stderr || result.error?.message}`)
  return result.stdout.split('\n').filter(path => path && existsSync(join(repoRoot, path)))
}

describe('recorded motion in the shipped app', () => {
  it('finds no recorded take, lab dependency, or motion file', { timeout: 30_000 }, () => {
    const findings = findRecordedMotion(workspacePackages(), repositoryFiles(), path => readFileSync(join(repoRoot, path), 'utf8'))
    expect(findings).toEqual([])
  })

  it('tells a fitted table from a take', () => {
    const percentiles = 'export const FIT = { p5: 0.12, p25: 0.3, p50: 0.41, p75: 0.52, p95: 0.8, weights: [1, 0.5, 0.25, 0.125] }'
    expect(numericTableIn(percentiles)).toBeUndefined()
    const frames = `export const TAKE = [${Array.from({ length: 300 }, (_, index) => (index / 7).toFixed(4)).join(', ')}]`
    expect(numericTableIn(frames)).toMatch(/run of 300 numbers/)
    const nested = `export const TAKE = [${Array.from({ length: 300 }, (_, index) => `[${index / 300}, 0.2, 0.3, 0.9]`).join(', ')}]`
    expect(numericTableIn(nested)).toMatch(/run of 1200 numbers/)
    const keyed = `export const TAKE = [${Array.from({ length: 1500 }, (_, index) => `{ x: ${index}.1, y: 0.2, z: 0.3 }`).join(', ')}]`
    expect(numericTableIn(keyed)).toMatch(/holds 4500 numbers/)
  })
})
