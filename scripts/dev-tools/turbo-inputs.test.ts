import type { TurboTask } from './lib/turbo-inputs'

import process from 'node:process'

import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, posix, resolve } from 'node:path'

import { beforeAll, describe, expect, it } from 'vitest'

import { runnerClosure } from '../../packages/qa-tools/src/t2-3d/affected'
import { testFile } from '../../packages/qa-tools/src/track/paths'
import { capture } from './lib/exec'
import { uncoveredTestReads } from './lib/turbo-inputs'
import { inFork, upstreamPaths } from './project-policy'

const repoRoot = resolve(import.meta.dirname, '../..')

/** Turbo's own resolution of every `test:run` task, with the hashed files of each task. Nothing runs, and no shared or remote cache is read. */
function resolvedTasks(): TurboTask[] {
  const cacheDir = mkdtempSync(join(tmpdir(), 'airi-turbo-inputs-'))
  try {
    const args = ['run', 'test:run', '--dry=json', '--cache=local:r', `--cache-dir=${cacheDir}`, '--no-update-notifier']
    const output = capture(process.execPath, [join(repoRoot, 'node_modules/turbo/bin/turbo'), ...args], { cwd: repoRoot, env: { ...process.env, TURBO_TELEMETRY_DISABLED: '1' } })
    return (JSON.parse(output) as { tasks: TurboTask[] }).tasks
  }
  finally {
    rmSync(cacheDir, { recursive: true, force: true })
  }
}

const probe = 'packages/app/src/probe.test.ts'
/** `app` depends on `direct`, which depends on `indirect`. `stranger` is a workspace package outside that graph. */
const repository = [
  'fixtures/root.json',
  'packages/app/src/own.json',
  'packages/direct/src/data.json',
  'packages/direct/src/value.ts',
  'packages/direct/unhashed.json',
  'packages/indirect/src/data.json',
  'packages/stranger/data/a.json',
  'packages/stranger/data/b.json',
  'packages/stranger/data/deep/c.json',
  'packages/stranger/src/both.js',
  'packages/stranger/src/both.ts',
  'packages/stranger/src/folder/index.js',
  'packages/stranger/src/folder/index.ts',
  'packages/stranger/src/module.mts',
  'packages/stranger/src/panel.tsx',
  'packages/stranger/src/value.ts',
  'packages/stranger/src/view.vue',
]

function problems(source: string, inputs: string[] = [], kept: string[] = []): string[] {
  const task = (name: string, script: string, dependencies: string[], files: string[]): TurboTask =>
    ({ taskId: `${name}#${script}`, task: script, directory: `packages/${name}`, dependencies, inputs: Object.fromEntries(files.map(file => [file, 'hash'])) })
  const tasks = [
    task('app', 'test:run', ['direct#build'], ['src/own.json', ...inputs]),
    task('direct', 'build', ['indirect#build'], ['src/data.json', 'src/value.ts']),
    task('indirect', 'build', [], ['src/data.json']),
    task('stranger', 'test:run', [], ['data/a.json', 'data/b.json', 'data/deep/c.json', 'src/view.vue']),
  ]
  return uncoveredTestReads(tasks, [...repository, probe], () => source, test => inFork(test, kept)).map(({ line, path }) => `${line} ${path}`)
}

const fs = `import { readFileSync, readdirSync } from 'node:fs'\nimport { join, resolve } from 'node:path'\n`

describe('uncoveredTestReads', () => {
  it('needs the file itself in the hash of the task or of a task it depends on', () => {
    const read = (path: string) => `${fs}readFileSync(join(import.meta.dirname, '../../${path}'), 'utf8')`

    expect(problems(read('stranger/data/a.json'))).toEqual(['3 packages/stranger/data/a.json'])
    expect(problems(read('stranger/data/a.json'), ['../stranger/data/a.json'])).toEqual([])
    expect(problems(read('direct/src/data.json'))).toEqual([])
    expect(problems(read('indirect/src/data.json'))).toEqual([])
    // The dependency is declared, but its task does not hash this file.
    expect(problems(read('direct/unhashed.json'))).toEqual(['3 packages/direct/unhashed.json'])
    expect(problems(read('app/src/own.json'))).toEqual([])
  })

  it('leaves out the tests of a path kept from upstream, but not the kept files that a fork test reads', () => {
    const read = (path: string) => `${fs}readFileSync(join(import.meta.dirname, '../../${path}'), 'utf8')`

    expect(problems(read('stranger/data/a.json'), [], ['packages/app'])).toEqual([])
    expect(problems(read('stranger/data/a.json'), [], ['packages/app/src'])).toEqual([])
    expect(problems(read('stranger/data/a.json'), [], ['packages/app/src/pages/v2', 'packages/ap'])).toEqual(['3 packages/stranger/data/a.json'])
    expect(problems(read('stranger/data/a.json'), [], ['packages/stranger'])).toEqual(['3 packages/stranger/data/a.json'])
    // The task of a kept dependency still counts for the test that depends on it.
    expect(problems(read('direct/src/data.json'), [], ['packages/direct'])).toEqual([])
    expect(problems(read('indirect/src/data.json'), [], ['packages/direct', 'packages/indirect'])).toEqual([])
  })

  it.each([
    [`import { readFile } from 'node:fs/promises'\nawait readFile(new URL('../../stranger/data/a.json', import.meta.url))`, 2],
    [`import fs from 'node:fs'\nimport path from 'node:path'\nconst root = path.resolve(__dirname, '..', '..', '..')\nfs.promises.readFile(path.join(root, \`packages/stranger/data/a.json\`))`, 4],
    [`import * as fs from 'fs'\nimport { dirname } from 'path'\nimport { fileURLToPath as toPath } from 'node:url'\nconst here = dirname(toPath(import.meta.url))\nfs.existsSync(here + '/../../stranger/data/a.json')`, 5],
    [`import { readFileSync as load } from 'node:fs'\nload('../stranger/data/a.json')`, 2],
    [`import data from '../../stranger/data/a.json'`, 1],
    [`const text = await import('../../stranger/data/a.json?raw')`, 1],
    [`const file = '../../stranger/data/a.json?raw'\nconst text = await import(file)`, 2],
    [`const up = '..'\nconst text = await import(\`\${up}/\${up}/stranger/data/a.json\`)`, 2],
    [`const text = await import(new URL('../../stranger/data/a.json', import.meta.url).href)`, 1],
  ])('resolves the path in %j', (source, line) => {
    expect(problems(source)).toEqual([`${line} packages/stranger/data/a.json`])
  })

  it('reads a listed directory as the files it lists', () => {
    const list = (options = '') => `${fs}readdirSync(resolve(import.meta.dirname, '../../stranger/data')${options})`

    expect(problems(list(), ['../stranger/data/a.json'])).toEqual(['3 packages/stranger/data/b.json'])
    expect(problems(list(`, { recursive: true }`), ['../stranger/data/a.json', '../stranger/data/b.json'])).toEqual(['3 packages/stranger/data/deep/c.json'])
    expect(problems(`${fs}readdirSync(new URL('../../stranger/data/deep/', import.meta.url))`)).toEqual(['3 packages/stranger/data/deep/c.json'])
  })

  it.each([
    [`{ recursive: true }`, true],
    [`{ ...base, 'recursive': true } as const`, true],
    [`options`, true, `const flag = true; const options = { recursive: flag } as const`],
    [`{ recursive }`, true, `const recursive = true`],
    [`{ recursive: false }`, false],
    [`{ encoding: 'utf8' /* not recursive */ }`, false],
    // Whether these descend is unknown, so only the files that either listing holds are reads.
    [`{ recursive: deep() }`, false],
    [`{ recursive: true, ...base }`, false],
    [`options`, false, `const options = options`],
  ])('descends for the options %s: %s', (options, descends, setup = '') => {
    const source = `${fs}${setup}\nreaddirSync('../stranger/data', ${options})`

    expect(problems(source, ['../stranger/data/a.json', '../stranger/data/b.json'])).toEqual(descends ? ['4 packages/stranger/data/deep/c.json'] : [])
    expect(problems(source, ['../stranger/data/a.json', '../stranger/data/deep/c.json'])).toEqual(['4 packages/stranger/data/b.json'])
  })

  // The resolution and the elided imports were measured with Vitest 4.1.
  it.each([
    [`import { value } from '../../direct/src/value'`, []],
    [`export { default } from '../../stranger/src/view.vue'`, ['src/view.vue']],
    [`import { value } from '../../stranger/src/value.js'`, ['src/value.ts']],
    [`import { value } from '../../stranger/src/panel.js'`, ['src/panel.tsx']],
    [`import { value } from '../../stranger/src/panel.jsx'`, ['src/panel.tsx']],
    [`import { value } from '../../stranger/src/module.mjs'`, ['src/module.mts']],
    [`import { value } from '../../stranger/src/both.js'`, ['src/both.js']],
    [`import { value } from '../../stranger/src/both'`, ['src/both.js']],
    [`import { value } from '../../stranger/src/folder'`, ['src/folder/index.js']],
    [`import { value } from '../../stranger/src/module.js'`, []],
    [`import { type Value } from '../../stranger/src/value'`, []],
    [`export { type Value } from '../../stranger/src/value'`, []],
    [`import { type Value, value } from '../../stranger/src/value'`, ['src/value.ts']],
    [`import value, { type Value } from '../../stranger/src/value'`, ['src/value.ts']],
    [`import '../../stranger/src/value'`, ['src/value.ts']],
    [`import {} from '../../stranger/src/value'`, ['src/value.ts']],
  ])('finds the module that Vitest loads for %s', (source, loaded) => {
    expect(problems(source)).toEqual(loaded.map(path => `1 packages/stranger/${path}`))
  })

  it('reports no path that is not read, and none it cannot resolve', () => {
    const path = `join(import.meta.dirname, '../../stranger/data/a.json')`

    expect(problems(`${fs}expect(${path}).toContain('a.json')`)).toEqual([])
    expect(problems(`import type { Data } from '../../stranger/data/a.json'`)).toEqual([])
    expect(problems(`import { join } from 'node:path'\nconst readFileSync = (path: string) => path\nreadFileSync(${path})`)).toEqual([])
    expect(problems(`${fs}for (const name of names) readFileSync(join(import.meta.dirname, '../../stranger/data', name))`)).toEqual([])
    // The parameter hides the constant of the same name.
    expect(problems(`${fs}const file = ${path}\nconst load = (file: string) => readFileSync(file)`)).toEqual([])
    expect(problems(`${fs}let file = ${path}\nfile = 'other'\nreadFileSync(file)`)).toEqual([])
    expect(problems(`${fs}const file = file\nconst first = join(second, 'a')\nconst second = join(first, 'b')\nreadFileSync(file)\nreadFileSync(first)`)).toEqual([])
    // Node throws for a URL with an encoded slash, and reads a string that holds a URL as a relative path.
    const malformed = `new URL('../../stranger/data%2Fa.json', import.meta.url)`
    expect(problems(`${fs}try { readFileSync(${malformed}) } catch {}`)).toEqual([])
    expect(problems(`${fs}import { fileURLToPath } from 'node:url'\ntry { readFileSync(fileURLToPath(${malformed})) } catch {}`)).toEqual([])
    expect(problems(`${fs}readFileSync(new URL('../../stranger/data/a.json', import.meta.url).href)`)).toEqual([])
    // Four levels leave the repository.
    expect(problems(`${fs}readFileSync(join(import.meta.dirname, '../../../../packages/stranger/data/a.json'))`)).toEqual([])
  })
})

describe('the repository', () => {
  const files = capture('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd: repoRoot }).split('\0').filter(path => path && existsSync(join(repoRoot, path)))
  const read = (path: string) => readFileSync(join(repoRoot, path), 'utf8')
  const owned = (test: string) => inFork(test, upstreamPaths(read('README.md')))
  const transcripts = 'packages/lab-tools/model-eval/sets/legacy-2026-10-27-mac-m2/transcripts.jsonl'

  let tasks: TurboTask[]
  beforeAll(() => {
    tasks = resolvedTasks()
  }, 60_000)

  it('gives Turbo every file outside its package that a package test is seen to read', () => {
    // Add a file named here to the test:run inputs of its test's package in turbo.json.
    expect(uncoveredTestReads(tasks, files, read, owned).map(({ test, line, path }) => `${test}:${line} reads ${path}`)).toEqual([])

    // An empty scan or an empty dry run would pass above, so one known reader has to fail once its input is gone.
    const reader = 'packages/qa-tools/src/llm/server.test.ts'
    const undeclared = tasks.map(task => ({ ...task, inputs: Object.fromEntries(Object.entries(task.inputs).filter(([path]) => !path.endsWith(transcripts.replace('packages/', '')))) }))
    expect(uncoveredTestReads(undeclared, [reader, transcripts], read, owned).map(({ path }) => path)).toEqual([transcripts])
  }, 60_000)

  it('gives Turbo exactly the root developer tools that the qa-tools tests load, directly or through another module', () => {
    const task = tasks.find(({ taskId }) => taskId === '@proj-airi/qa-tools#test:run')!
    const hashed = Object.keys(task.inputs).map(path => posix.join(task.directory, path)).filter(path => path.startsWith('scripts/dev-tools/'))
    const source = { paths: new Set(files), read: (paths: readonly string[]) => new Map(paths.map(path => [path, read(path)])) }
    const loaded = runnerClosure(source, files.filter(path => path.startsWith(`${task.directory}/`) && testFile.test(path))).files

    // Add or remove a file named here in the test:run inputs of qa-tools in turbo.json. Every test task hashes the setup file.
    expect(hashed.sort()).toEqual([...loaded, 'scripts/dev-tools/vitest-isolate-host-session.ts'].filter(path => path.startsWith('scripts/dev-tools/')).sort())
  })
})
