import type { WorkspacePackage } from './lib/recorded-motion'

import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

import { contentIdOf, findRecordedMotion, libraryDir, libraryManifest, numericTableIn } from './lib/recorded-motion'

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

const app: WorkspacePackage = { dir: 'apps/stage-tamagotchi', name: 'app', dependencies: ['@proj-airi/motion-library', '@proj-airi/stage-ui-three'] }
const library: WorkspacePackage = { dir: 'packages/motion-library', name: '@proj-airi/motion-library', dependencies: [] }
const three: WorkspacePackage = { dir: 'packages/stage-ui-three', name: '@proj-airi/stage-ui-three', dependencies: ['@proj-airi/motion-library'] }
const original = { source: 'original', authors: ['AIRI fork contributors'], method: 'authored key poses', license: 'MIT', attribution: 'Original motion.', permittedUses: ['transform', 'repository', 'package', 'redistribute'] }
const walk = JSON.stringify({ format: 'airi-motion-library/track@1', id: 'walk', root: Array.from({ length: 300 }, (_, index) => index / 7) })

/** Runs the check on a repository holding only the app, the library package, and `files`. */
function findIn(files: Record<string, string>): string[] {
  return findRecordedMotion([app, library, three], Object.keys(files), path => files[path]!).map(finding => `${finding.path}: ${finding.reason}`)
}

function manifest(...entries: Record<string, unknown>[]): string {
  return JSON.stringify({ format: 'airi-motion-library/manifest@1', version: 1, entries })
}

describe('the curated library', () => {
  it('ships an approved original entry, numbers and all', () => {
    expect(findIn({
      [libraryManifest]: manifest({ id: 'walk', file: 'v1/tracks/walk.json', contentId: contentIdOf(walk), provenance: original }),
      [`${libraryDir}/v1/tracks/walk.json`]: walk,
    })).toEqual([])
  })

  it('rejects an entry the manifest does not list, and one that changed after approval', () => {
    const changed = walk.replace('"id":"walk"', '"id":"walk2"')
    expect(findIn({
      [libraryManifest]: manifest({ id: 'walk', file: 'v1/tracks/walk.json', contentId: contentIdOf(walk), provenance: original }),
      [`${libraryDir}/v1/tracks/walk.json`]: changed,
      [`${libraryDir}/v1/tracks/extra.json`]: walk,
    })).toEqual([
      `${libraryDir}/v1/tracks/walk.json: has changed since it was approved: it is ${contentIdOf(changed)}, the manifest lists ${contentIdOf(walk)}`,
      `${libraryDir}/v1/tracks/extra.json: is in the motion library but not listed in its manifest`,
    ])
  })

  it('rejects private or research provenance and an entry that may not be redistributed', () => {
    const entry = (id: string, provenance: Record<string, unknown>) => ({ id, file: `v1/tracks/${id}.json`, contentId: contentIdOf(walk), provenance })
    expect(findIn({
      [libraryManifest]: manifest(
        entry('private', { ...original, source: 'private' }),
        entry('styled', { ...original, attribution: 'Solved from 100STYLE.' }),
        entry('borrowed', { ...original, source: 'redistributable' }),
        entry('local', { ...original, permittedUses: ['transform', 'repository'] }),
      ),
      [`${libraryDir}/v1/tracks/private.json`]: walk,
      [`${libraryDir}/v1/tracks/styled.json`]: walk,
      [`${libraryDir}/v1/tracks/borrowed.json`]: walk,
      [`${libraryDir}/v1/tracks/local.json`]: walk,
    })).toEqual([
      `${libraryDir}/v1/tracks/private.json: private comes from a private source; only original or verified redistributable motion ships`,
      `${libraryDir}/v1/tracks/styled.json: styled names the research dataset 100STYLE`,
      `${libraryDir}/v1/tracks/borrowed.json: borrowed is redistributable but names no licence, source address, or verification`,
      `${libraryDir}/v1/tracks/local.json: local does not permit package, redistribute`,
    ])
  })

  it('rejects a motion file anywhere in a shipped package, VRMA included, and a take embedded in its code', () => {
    const take = `export const TAKE = [${Array.from({ length: 300 }, (_, index) => (index / 7).toFixed(4)).join(', ')}]`
    expect(findIn({
      'apps/stage-tamagotchi/src/renderer/public/idle_loop.vrma': '',
      'packages/motion-library/src/walk.vmd': '',
      'packages/motion-library/src/take.ts': take,
      'packages/stage-ui-three/src/take.ts': take,
    })).toEqual([
      'apps/stage-tamagotchi/src/renderer/public/idle_loop.vrma: is a motion data file in a shipped package; ship motion through the curated library',
      'packages/motion-library/src/walk.vmd: is a motion data file in a shipped package; ship motion through the curated library',
      'packages/motion-library/src/take.ts: holds a run of 300 numbers (more than 64), which reads as a recorded take',
      'packages/stage-ui-three/src/take.ts: holds a run of 300 numbers (more than 64), which reads as a recorded take',
    ])
  })

  it('rejects a motion file in the library even when the manifest lists it', () => {
    expect(findIn({
      [libraryManifest]: manifest({ id: 'idle', file: 'v1/tracks/idle.vrma', contentId: contentIdOf(walk), provenance: original }),
      [`${libraryDir}/v1/tracks/idle.vrma`]: walk,
    })).toContain(`${libraryDir}/v1/tracks/idle.vrma: is a motion data file in a shipped package; ship motion through the curated library`)
  })
})

describe('recorded motion in the shipped app', () => {
  it('finds no unapproved motion, lab dependency, or motion file', { timeout: 30_000 }, () => {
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
