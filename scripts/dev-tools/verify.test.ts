import process from 'node:process'

import { execFile, execFileSync, spawnSync } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { nodeCommandChunkLimitsFor } from './lib/exec'
import { readLastPass, writeLastPass } from './verify-last-pass'

const exec = promisify(execFile)

const syncBranch = 'user/chore/upstream-sync'

describe('verify step execution', () => {
  let root: string

  beforeEach(() => {
    // Resolved, because the receipts compare it with the commands' working directory, and macOS's tmpdir is a symlink.
    root = realpathSync(mkdtempSync(join(tmpdir(), 'verify-runner-')))
    const git = (...args: string[]) => execFileSync('git', args, { cwd: root, stdio: 'pipe' })
    git('init', '--initial-branch=main')
    git('-c', 'user.name=Verify test', '-c', 'user.email=verify@example.invalid', '-c', 'commit.gpgSign=false', '-c', `core.hooksPath=${join(root, '.git/hooks')}`, 'commit', '--allow-empty', '-m', 'fixture')
    // `--gate` runs only on an upstream-sync branch; `main` stays as the default base.
    git('switch', '--quiet', '--create', syncBranch)
    writeFileSync(join(root, '.gitignore'), 'node_modules/\nreceipts.jsonl\n')
    writeFileSync(join(root, 'package.json'), '{"type":"module"}')
    writeFileSync(join(root, 'change.ts'), 'export const changed = true\n')
    mkdirSync(join(root, 'pkg'))
    writeFileSync(join(root, 'pkg/package.json'), '{"name":"pkg","scripts":{"test:run":"FIXTURE_FLAG=on vitest run --config vitest.config.ts"}}')
    writeFileSync(join(root, 'pkg/change.ts'), 'export const changed = true\n')
    const command = `
      import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
      import { join, relative } from 'node:path'
      const fixtureRoot = ${JSON.stringify(root)}
      if (process.argv.includes('ls')) {
        const packages = ['pkg', 'app', 'packages/lib'].filter(path => existsSync(join(fixtureRoot, path, 'package.json')))
          .map(path => ({ path, manifest: JSON.parse(readFileSync(join(fixtureRoot, path, 'package.json'), 'utf8')) }))
        const filtered = process.argv.filter(arg => arg.startsWith('--filter=...{./')).map(arg => arg.slice('--filter=...{./'.length, -1))
        const selected = packages.filter(({ path, manifest }) => !filtered.length || filtered.includes(path) || filtered.some(name => manifest.dependencies?.[name]))
        const items = selected.map(({ path, manifest }) => ({ name: manifest.name, path }))
        console.log(JSON.stringify({ packages: { items } }))
        process.exit(0)
      }
      const force = process.argv.includes('--force')
      appendFileSync(join(fixtureRoot, 'receipts.jsonl'), JSON.stringify({
        command: process.argv.includes('build') ? (force ? 'force-build' : 'build') : 'related',
        filters: force ? process.argv.filter(arg => arg.startsWith('-F=')) : undefined,
        directory: relative(fixtureRoot, process.cwd()),
        config: process.argv.includes('--config') ? process.argv[process.argv.indexOf('--config') + 1] : null,
        flag: process.env.FIXTURE_FLAG ?? null,
      }) + '\\n')
      const [action, failing] = (process.env.VERIFY_FIXTURE_ACTION ?? '').split(' ')
      // 'fail' fails every command; 'fail <text>' fails the build ('build') or the related tests whose directory or files hold the text.
      const subject = process.argv.includes('related') ? \`[\${relative(fixtureRoot, process.cwd())}] \${process.argv.join(' ')}\` : 'build'
      if (action === 'fail' && (!failing || failing.split(',').some(text => subject.includes(text)))) {
        console.log('All tests passed')
        process.exit(1)
      }
      if (action === 'mutate') {
        appendFileSync('change.ts', '// changed during command\\n')
      }
      // The build changes the file and the root projects' tests put it back.
      if (action === 'mutate-restore') {
        if (subject === 'build')
          appendFileSync('change.ts', '// changed during command\\n')
        else
          writeFileSync('change.ts', readFileSync('change.ts', 'utf8').replace('// changed during command\\n', ''))
      }
    `
    for (const entry of ['turbo/bin/turbo', 'vitest/vitest.mjs']) {
      const path = join(root, 'node_modules', entry)
      mkdirSync(join(path, '..'), { recursive: true })
      writeFileSync(path, command)
    }
  })

  afterEach(() => {
    rmSync(root, { recursive: true, force: true })
    expect(existsSync(root)).toBe(false)
    console.info(`verify fixture cleanup: ${root} absent=true`)
  })

  function verifyFails(args: string[], action = '') {
    return verify(args, action).then(
      () => { throw new Error(`verify ${args.join(' ')} passed`) },
      (error: { code: number, stdout: string }) => error,
    )
  }

  function verify(args: string[], action = '') {
    return exec(process.execPath, ['--import', import.meta.resolve('tsx'), fileURLToPath(new URL('./verify.ts', import.meta.url)), ...args], {
      cwd: root,
      env: { ...process.env, VERIFY_FIXTURE_ACTION: action },
      timeout: 15_000,
    })
  }

  /** A second package, `app`, that depends on `pkg`. */
  function addDependent() {
    mkdirSync(join(root, 'app'))
    writeFileSync(join(root, 'app/package.json'), '{"name":"app","dependencies":{"pkg":"workspace:^"},"scripts":{"test:run":"vitest run"}}')
    writeFileSync(join(root, 'app/main.ts'), 'export const app = true\n')
  }

  function receipts(): { command: string, filters?: string[], directory: string, config: string | null, flag: string | null }[] {
    return JSON.parse(`[${readFileSync(join(root, 'receipts.jsonl'), 'utf8').trim().split('\n').join(',')}]`)
  }

  it('runs the build, the root related tests, and each package\'s related tests in order, in their own directories', async () => {
    await verify(['--only', 'test'])
    expect(receipts()).toEqual([
      { command: 'build', directory: '', config: null, flag: null },
      { command: 'related', directory: '', config: 'vitest.config.ts', flag: null },
      { command: 'related', directory: 'pkg', config: 'vitest.config.ts', flag: 'on' },
    ])
  }, 20_000)

  it('runs every test command after one fails and names each failed one', async () => {
    addDependent()
    const failure = await verifyFails(['--only', 'test'], 'fail [],[pkg]')
    expect(failure.code).toBe(1)
    expect(receipts().map(({ command, directory }) => [command, directory])).toEqual([['build', ''], ['related', ''], ['related', 'pkg'], ['related', 'app']])
    const summary = /verify summary\n(.*)/.exec(failure.stdout)?.[1]
    expect(summary).toContain('tests related to changes (root projects) exited 1')
    expect(summary).toContain('tests related to changes (pkg) exited 1')
    expect(summary).not.toContain('(app)')
  }, 20_000)

  describe('test labels that already passed', () => {
    const rootLabel = 'tests related to changes (root projects)'
    const pkgLabel = 'tests related to changes (pkg)'
    const appLabel = 'tests related to changes (app)'

    /** The commands of one verify run, as the directories of its related tests; the build is checked and left out. */
    async function relatedDirectories(started: Promise<unknown>): Promise<string[]> {
      rmSync(join(root, 'receipts.jsonl'), { force: true })
      await started
      const [build, ...related] = receipts()
      expect(build.command).toBe('build')
      return related.map(({ directory }) => directory)
    }

    function recordedLabels(): string[] {
      return Object.keys(readLastPass(join(root, '.git/airi-verify'), syncBranch)?.testLabels ?? {})
    }

    it('skips them in a rerun and names them in the summary', async () => {
      addDependent()
      await verifyFails(['--only', 'test'], 'fail [pkg]')
      expect(recordedLabels()).toEqual([rootLabel, appLabel])

      const planned = await verify(['--only', 'test', '--dry-run'])
      expect(planned.stdout).not.toContain('(in app)')

      const rerun = verify(['--only', 'test'])
      expect(await relatedDirectories(rerun)).toEqual(['pkg'])
      const summary = /verify summary\n(.*)/.exec((await rerun).stdout)?.[1]
      expect(summary).toContain('passed')
      expect(summary).toContain(`already passed, not run again: ${rootLabel}; ${appLabel}`)
      expect(readLastPass(join(root, '.git/airi-verify'), syncBranch)?.steps.test).toBeDefined()
    }, 20_000)

    it('reruns a changed package and its dependents, and still skips a package the change cannot reach', async () => {
      addDependent()
      await verifyFails(['--only', 'test'], 'fail []')
      expect(recordedLabels()).toEqual([pkgLabel, appLabel])

      writeFileSync(join(root, 'app/main.ts'), 'export const app = false\n')
      expect(await relatedDirectories(verifyFails(['--only', 'test'], 'fail []'))).toEqual(['', 'app'])

      writeFileSync(join(root, 'pkg/change.ts'), 'export const changed = false\n')
      expect(await relatedDirectories(verify(['--only', 'test']))).toEqual(['', 'pkg', 'app'])
    }, 20_000)

    it('runs every label again after a dependency change', async () => {
      writeFileSync(join(root, 'pnpm-lock.yaml'), 'lockfileVersion: 1\n')
      await verifyFails(['--only', 'test'], 'fail [pkg]')
      expect(recordedLabels()).toEqual([rootLabel])

      writeFileSync(join(root, 'pnpm-lock.yaml'), 'lockfileVersion: 2\n')
      expect(await relatedDirectories(verify(['--only', 'test']))).toEqual(['', 'pkg'])
    }, 20_000)

    it('does not record a label when one of its commands failed, and runs all of them again', async () => {
      // Just enough files to pass the length limit once, so every label gets two commands wherever the fixture lives.
      const longFile = (index: number) => join(root, `${String(index).padStart(4, '0')}${'x'.repeat(230)}.ts`)
      const fileCount = Math.ceil(nodeCommandChunkLimitsFor(process.platform).maxLength / longFile(0).length)
      for (let index = 0; index < fileCount; index++)
        writeFileSync(longFile(index), '')
      expect(await relatedDirectories(verifyFails(['--only', 'test'], 'fail /0000x'))).toEqual(['', '', 'pkg', 'pkg'])
      expect(recordedLabels()).toEqual([])
      expect(await relatedDirectories(verify(['--only', 'test']))).toEqual(['', '', 'pkg', 'pkg'])
    }, 40_000)

    it('does not record a label that ran after a failed rebuild', async () => {
      await verifyFails(['--only', 'test'], 'fail build')
      expect(recordedLabels()).toEqual([])
    }, 20_000)

    it('runs everything at the gate', async () => {
      await verifyFails(['--only', 'test'], 'fail [pkg]')
      expect(recordedLabels()).toEqual([rootLabel])
      expect(await relatedDirectories(verify(['--gate', '--only', 'test']))).toEqual(['', 'pkg'])
    }, 20_000)
  })

  it('force-rebuilds a package whose dist is older than its src after the build, before the related tests', async () => {
    mkdirSync(join(root, 'packages/lib/src'), { recursive: true })
    mkdirSync(join(root, 'packages/lib/dist'))
    writeFileSync(join(root, 'packages/lib/package.json'), '{"name":"lib"}')
    writeFileSync(join(root, 'packages/lib/src/index.ts'), 'export const lib = true\n')
    writeFileSync(join(root, 'packages/lib/dist/index.mjs'), 'export const lib = true\n')
    // The state a Turbo cache hit leaves after a rebase rewrote the source with content it built before.
    utimesSync(join(root, 'packages/lib/dist/index.mjs'), 0, 0)
    await verify(['--only', 'test'])
    expect(receipts().map(({ command, filters, directory }) => ({ command, filters, directory }))).toEqual([
      { command: 'build', directory: '' },
      { command: 'force-build', filters: ['-F=./packages/lib'], directory: '' },
      { command: 'related', directory: '' },
      { command: 'related', directory: 'pkg' },
    ])
  }, 20_000)

  it('records a gate pass and includes an unverified commit in the next scope', async () => {
    await verify(['--gate', '--only', 'test'])
    const cache = join(root, '.git/airi-verify')
    const record = readLastPass(cache, syncBranch)
    expect(record?.steps.test).toBeDefined()
    writeFileSync(join(root, 'unverified.ts'), 'export const unchecked = true\n')
    execFileSync('git', ['add', '.'], { cwd: root })
    execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgSign=false', '-c', `core.hooksPath=${join(root, '.git/hooks')}`, 'commit', '-m', 'unverified'], { cwd: root, stdio: 'pipe' })
    // Keep the merge base fixed while HEAD advances on the feature branch.
    execFileSync('git', ['branch', 'base', 'HEAD~1'], { cwd: root })
    const result = await verify(['--base', 'base', '--only', 'test', '--dry-run'])
    expect(result.stdout).toContain('scope: incremental')
    expect(result.stdout).toContain('M unverified.ts')
    expect(result.stdout).not.toContain('M change.ts')
    expect(readLastPass(cache, syncBranch)).toEqual(record)
  }, 20_000)

  it.each(['fail', 'mutate', 'mutate-restore'])('never advances the record when a command does %s', async (action) => {
    await verify(['--gate', '--only', 'test'])
    const cache = join(root, '.git/airi-verify')
    const record = readLastPass(cache, syncBranch)
    writeFileSync(join(root, 'change.ts'), 'export const changed = false\n')
    if (action === 'fail')
      await expect(verify(['--only', 'test'], action)).rejects.toMatchObject({ code: 1, stdout: expect.stringContaining('All tests passed') })
    else
      expect((await verify(['--only', 'test'], action)).stdout).toContain('not recorded: files changed during the step')
    expect(readLastPass(cache, syncBranch)).toEqual(record)
  }, 20_000)

  it('runs lint first and stops on its failure, naming lint:fix when every problem is fixable', async () => {
    const lint = join(root, 'node_modules/@moeru/eslint-config/src/moeru-lint.js')
    mkdirSync(join(lint, '..'), { recursive: true })
    writeFileSync(lint, `console.log('\\u2716 2 problems (2 errors, 0 warnings)\\n  2 errors and 0 warnings potentially fixable with the --fix option.')\nprocess.exit(1)\n`)
    await expect(verify([])).rejects.toMatchObject({
      code: 1,
      stdout: expect.stringMatching(/hint: every lint problem above is auto-fixable: run pnpm lint:fix[\s\S]*typecheck skipped not run: lint failed[\s\S]*test\s+skipped not run: lint failed/),
    })
    expect(existsSync(join(root, 'receipts.jsonl'))).toBe(false)
  }, 20_000)

  describe('project policy', () => {
    const branch = 'user/feat/demo'
    const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim()
    const lintArgs = () => readFileSync(join(root, 'node_modules/lint-args.json'), 'utf8')

    function write(path: string, text: string) {
      mkdirSync(join(root, path, '..'), { recursive: true })
      writeFileSync(join(root, path), text)
    }

    function commit(subject: string) {
      git('add', '.')
      git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgSign=false', '-c', `core.hooksPath=${join(root, '.git/hooks')}`, 'commit', '-m', subject)
    }

    function history(): { step: string, status: string }[] {
      return JSON.parse(`[${readFileSync(join(root, '.git/airi-verify/runs.jsonl'), 'utf8').trim().split('\n').join(',')}]`)
    }

    beforeEach(() => {
      // Every tool of the lint step passes, so only the policy can fail it.
      write('node_modules/@moeru/eslint-config/src/moeru-lint.js', `import { writeFileSync } from 'node:fs'\nwriteFileSync('node_modules/lint-args.json', JSON.stringify(process.argv.slice(2)))\n`)
      write('node_modules/@x18n/cli/bin.mjs', '')
      write('node_modules/tsx/package.json', '{"name":"tsx","type":"module","exports":"./index.js"}')
      write('node_modules/tsx/index.js', '')
      write('scripts/dev-tools/private-data.ts', '')
      write('README.md', '| `packages/kept` | Kept | example |\n')
      write('packages/ui/package.json', '{"name":"ui"}')
      write('packages/ui/README.md', '# ui\n')
      write('packages/ui/AGENTS.md', '# rules\n')
      write('packages/ui/CLAUDE.md', '@AGENTS.md\n')
      write('packages/kept/AGENTS.md', '# rules\n')
      write('packages/kept/CLAUDE.md', '@AGENTS.md\n')
      git('switch', '--quiet', 'main')
      commit('chore: fixture')
      git('switch', '--quiet', '--create', branch)
    })

    it('fails the lint step, records it, skips the later steps and prints the summary', async () => {
      write('scripts/package.json', '{}')
      const failure = await verifyFails([])
      expect(failure.code).toBe(1)
      expect(failure.stdout).toContain('Remove scripts/package.json.')
      expect(failure.stdout).toMatch(/verify summary\n {2}lint {6}failed .*project policy: 1 problem\n {2}typecheck skipped not run: lint failed\n {2}test {6}skipped not run: lint failed\n/)
      expect(history().map(({ step, status }) => [step, status])).toEqual([['lint', 'fail'], ['typecheck', 'skipped'], ['test', 'skipped']])
      expect(readLastPass(join(root, '.git/airi-verify'), branch)).toBeNull()
      expect(existsSync(join(root, 'receipts.jsonl'))).toBe(false)
    }, 20_000)

    it('passes a clean branch, and then rejects a companion and a README that a later change deletes', async () => {
      write('packages/ui/src/card.ts', 'export const card = true\n')
      expect((await verify(['--only', 'lint'])).stdout).toMatch(/ {2}lint {6}passed/)

      rmSync(join(root, 'packages/ui/CLAUDE.md'))
      rmSync(join(root, 'packages/ui/README.md'))
      rmSync(join(root, 'packages/kept/CLAUDE.md'))
      const failure = await verifyFails(['--only', 'lint'])
      expect(failure.stdout).toContain('[lint] scope: incremental')
      expect(failure.stdout).toContain('packages/ui needs both AGENTS.md and a CLAUDE.md')
      expect(failure.stdout).toContain('packages/ui needs a README.md.')
      expect(failure.stdout).toContain('packages/kept needs both AGENTS.md and a CLAUDE.md')
    }, 20_000)

    it.each(['AGENTS.md', 'CLAUDE.md'])('rejects a linked %s without its companion, and accepts deleting both', async (name) => {
      const link = join(root, 'packages/ui', name)
      rmSync(join(root, 'packages/ui/AGENTS.md'))
      rmSync(join(root, 'packages/ui/CLAUDE.md'))
      symlinkSync(`../kept/${name}`, link)
      const { stdout } = await verifyFails(['--only', 'lint'])
      expect(stdout).toContain('packages/ui needs both AGENTS.md and a CLAUDE.md')
      expect(stdout).toContain('project policy: 1 problem')

      rmSync(link)
      // Only deletions remain, so the lint step has no file left to lint.
      expect((await verify(['--only', 'lint'])).stdout).toMatch(/ {2}lint {6}skipped no lintable file changed/)
    }, 20_000)

    it('accepts a linked AGENTS.md beside its companion', async () => {
      rmSync(join(root, 'packages/ui/AGENTS.md'))
      symlinkSync('../kept/AGENTS.md', join(root, 'packages/ui/AGENTS.md'))
      expect((await verify(['--only', 'lint'])).stdout).toMatch(/ {2}lint {6}passed/)
    }, 20_000)

    it('applies the repository support table to kept paths, but not to neighbors that share their prefix', async () => {
      write('README.md', readFileSync(new URL('../../README.md', import.meta.url), 'utf8'))
      const divider = '// ===== section\n'
      for (const path of ['packages/agents/src/sampleCard.ts', 'packages/stage-pages/src/pages/v2/sampleCard.ts', 'packages/stage-ui/src/stores/modules/artistry.ts'])
        write(path, divider)
      expect((await verify(['--only', 'lint'])).stdout).toMatch(/ {2}lint {6}passed/)

      const neighbors = ['packages/agents-next/src/sample.ts', 'packages/stage-pages/src/pages/v2-next/sample.ts', 'packages/stage-ui/src/stores/modules/artistry-panel.ts']
      for (const path of neighbors)
        write(path, divider)
      const { stdout } = await verifyFails(['--only', 'lint'])
      for (const path of neighbors)
        expect(stdout).toContain(`${path}:1 remove the divider comment.`)
      expect(stdout).toContain('project policy: 3 problems')
    }, 20_000)

    it('rejects WXT output once Git tracks it, and cannot see it while Git ignores it', async () => {
      const path = 'plugins/airi-plugin-web-extension/.wxt/types.ts'
      write('.gitignore', `${readFileSync(join(root, '.gitignore'), 'utf8')}.wxt\n`)
      write(path, 'export {}\n')
      expect((await verify(['--only', 'lint'])).stdout).toMatch(/ {2}lint {6}passed/)

      git('add', '--force', path)
      expect((await verifyFails(['--only', 'lint'])).stdout).toContain(`${path} is generated by WXT.`)
    }, 20_000)

    it('checks the whole branch when the last lint pass already holds the deletion', async () => {
      rmSync(join(root, 'packages/ui/CLAUDE.md'))
      commit('fix: drop the companion')
      const entry = { tree: git('rev-parse', 'HEAD^{tree}'), head: git('rev-parse', 'HEAD'), recordedAt: '2026-01-01T00:00:00.000Z' }
      writeLastPass(join(root, '.git/airi-verify'), branch, { mergeBase: git('rev-parse', 'main'), steps: { lint: entry }, testLabels: {} })
      const failure = await verifyFails(['--only', 'lint'])
      expect(failure.stdout).toContain('[lint] 0 changed file(s)')
      expect(failure.stdout).toContain('packages/ui needs both AGENTS.md and a CLAUDE.md')
    }, 20_000)

    it('accepts an edit to a page that already lacks the settings layout, and rejects a new page without it', async () => {
      const pages = 'packages/stage-pages/src/pages/settings'
      const page = (text: string) => `<template><p>${text}</p></template>\n`
      git('switch', '--quiet', 'main')
      write(`${pages}/card.vue`, page('before'))
      commit('chore: add the card')
      git('switch', '--quiet', '--force-create', branch)

      write(`${pages}/card.vue`, page('after'))
      write(`${pages}/components/row.vue`, page('row'))
      write(`${pages}/account.vue`, `${page('account')}<route lang="yaml">\nmeta:\n  layout: settings\n</route>\n`)
      expect((await verify(['--only', 'lint'])).stdout).toMatch(/ {2}lint {6}passed/)

      write(`${pages}/account.vue`, page('account'))
      const failure = await verifyFails(['--only', 'lint'])
      expect(failure.stdout).toContain(`${pages}/account.vue needs a <route lang="yaml"> block`)
      expect(failure.stdout).toContain('project policy: 1 problem')
    }, 20_000)

    it('counts UnoCSS attribute groups over the whole branch, across a move, a split, a rename and a deletion', async () => {
      const row = (attributes: string) => `<template>\n  <div ${attributes} />\n</template>\n`
      const [card, first, second] = ['card', 'first', 'second'].map(name => `packages/ui/src/${name}.vue`)
      git('switch', '--quiet', 'main')
      write(card, `<template>\n  <div px="2" />\n  <div px="2" />\n</template>\n`)
      commit('chore: add the card')
      git('switch', '--quiet', '--force-create', branch)

      rmSync(join(root, card))
      write(first, row('px=" 2 "'))
      write(second, row('px="2"'))
      expect((await verify(['--only', 'lint'])).stdout).toMatch(/ {2}lint {6}passed/)

      // The pass above narrows this run to the new copy, which only the whole branch shows to be a third one.
      write('packages/ui/src/third.vue', row('px="2"'))
      const failure = await verifyFails(['--only', 'lint'])
      expect(failure.stdout).toContain('[lint] scope: incremental')
      expect(failure.stdout).toMatch(/packages\/ui\/src\/\w+\.vue:2 <div px="2"> adds a UnoCSS attribute group\./)
      expect(failure.stdout).toContain('project policy: 1 problem')

      // A kept path may add groups, and its copy is not the fork's.
      rmSync(join(root, 'packages/ui/src/third.vue'))
      write('packages/kept/src/card.vue', row('py="1"'))
      expect((await verify(['--only', 'lint'])).stdout).toMatch(/ {2}lint {6}passed/)
    }, 60_000)

    it('checks the branch name and commit subjects in the lint step only', async () => {
      git('switch', '--quiet', '--create', 'demo')
      write('notes.md', 'notes\n')
      commit('wip')
      const failure = await verifyFails(['--only', 'lint'])
      expect(failure.stdout).toContain('Branch demo: use username/type/short-name')
      expect(failure.stdout).toContain('Commit "wip": use a Conventional Commit subject')
      await verify(['--only', 'test'])
    }, 20_000)

    it('exempts an upstream sync', async () => {
      git('branch', '--force', syncBranch, 'main')
      git('switch', '--quiet', syncBranch)
      write('scripts/package.json', '{}')
      expect((await verify(['--only', 'lint'])).stdout).toMatch(/ {2}lint {6}passed/)
    }, 20_000)

    it('leaves a tracked link out of ESLint, which would walk the directory behind it', async () => {
      symlinkSync('packages', join(root, 'linked'))
      write('notes.md', 'notes\n')
      await verify(['--only', 'lint'])
      expect(JSON.parse(lintArgs())).toEqual(['notes.md'])
    }, 20_000)
  })

  describe('private data', () => {
    const privateData = fileURLToPath(new URL('./private-data.ts', import.meta.url))
    // Built from parts so this file never adds a line the check would flag.
    const windowsHome = ['C:', 'Users', 'user two', 'src'].join('\\')
    const email = ['sample', 'mail.test'].join('@')
    const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim()

    function check(...args: string[]) {
      const { status, stderr } = spawnSync(process.execPath, ['--import', import.meta.resolve('tsx'), privateData, ...args], { cwd: root, encoding: 'utf8' })
      return { status, stderr }
    }

    beforeEach(() => {
      git('config', 'user.name', 'Sample')
      git('config', 'user.email', email)
      git('config', 'commit.gpgSign', 'false')
      git('config', 'core.hooksPath', join(root, '.git/hooks'))
    })

    it('protects the index, a commit message, and a branch diff the same way', () => {
      git('add', '.gitignore')
      expect(check('--staged')).toEqual({ status: 0, stderr: '' })

      const text = `++ /dev/null\n${windowsHome}\n${email}\n`
      writeFileSync(join(root, 'notes.md'), text)
      git('add', 'notes.md')
      const staged = check('--staged')
      expect(staged.status).toBe(1)
      expect(staged.stderr).toContain('notes.md:2: names a home folder')
      expect(staged.stderr).toContain('notes.md:3: names this machine')
      expect(check('--diff', 'HEAD', git('write-tree'))).toEqual(staged)

      writeFileSync(join(root, '.git/MESSAGE'), `fix: sample\n\n${text}`)
      const message = check('--message', '.git/MESSAGE')
      expect(message.status).toBe(1)
      expect(message.stderr).toContain('commit message:4: names a home folder')
      expect(message.stderr).toContain('commit message:5: names this machine')
    }, 20_000)

    it('keeps only the identity check while a merge stages upstream content', () => {
      git('add', '.gitignore')
      git('commit', '-m', 'chore: fixture')
      git('switch', '--quiet', '--create', 'upstream', 'main')
      writeFileSync(join(root, 'notes.md'), `${windowsHome}\n`)
      git('add', 'notes.md')
      git('commit', '-m', 'docs: notes')
      git('switch', '--quiet', syncBranch)
      git('merge', '--quiet', '--no-commit', '--no-ff', 'upstream')
      expect(check('--staged')).toEqual({ status: 0, stderr: '' })

      writeFileSync(join(root, 'notes.md'), `${windowsHome}\n${email}\n`)
      git('add', 'notes.md')
      const { status, stderr } = check('--staged')
      expect(status).toBe(1)
      expect(stderr).toContain('notes.md:2: names this machine')
      expect(stderr).not.toContain('names a home folder')
    }, 20_000)

    it('runs in verify on kept paths too, with only the identity check on an upstream sync', async () => {
      // The fixture's own tools stand in for the linters; tsx and the private data check are the real ones.
      for (const tool of ['@moeru/eslint-config/src/moeru-lint.js', '@x18n/cli/bin.mjs']) {
        mkdirSync(join(root, 'node_modules', tool, '..'), { recursive: true })
        writeFileSync(join(root, 'node_modules', tool), '')
      }
      mkdirSync(join(root, 'node_modules/tsx'))
      writeFileSync(join(root, 'node_modules/tsx/package.json'), '{"name":"tsx","type":"module","exports":"./index.js"}')
      writeFileSync(join(root, 'node_modules/tsx/index.js'), `import ${JSON.stringify(import.meta.resolve('tsx'))}\n`)
      // Ignored, because the import below holds this checkout's path.
      appendFileSync(join(root, '.gitignore'), 'scripts/\n')
      mkdirSync(join(root, 'scripts/dev-tools'), { recursive: true })
      writeFileSync(join(root, 'scripts/dev-tools/private-data.ts'), `import ${JSON.stringify(new URL('./private-data.ts', import.meta.url).href)}\n`)
      writeFileSync(join(root, 'README.md'), '| `packages/kept` | Kept | example |\n')
      mkdirSync(join(root, 'packages/kept'), { recursive: true })
      writeFileSync(join(root, 'packages/kept/notes.md'), `${windowsHome}\n`)
      expect((await verify(['--only', 'lint'])).stdout).toMatch(/ {2}lint {6}passed/)

      git('switch', '--quiet', '--create', 'user/feat/demo')
      expect((await verifyFails(['--only', 'lint'])).stdout).toContain('packages/kept/notes.md:1: names a home folder')

      git('switch', '--quiet', syncBranch)
      writeFileSync(join(root, 'packages/kept/notes.md'), `${windowsHome}\n${email}\n`)
      const { stdout } = await verifyFails(['--only', 'lint'])
      expect(stdout).toContain('packages/kept/notes.md:2: names this machine')
      expect(stdout).not.toContain('names a home folder')
    }, 40_000)
  })

  it('compares with local main without origin/main, with origin/main once it exists, and says how far main is behind', async () => {
    const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim()
    expect((await verify(['--only', 'test', '--dry-run'])).stdout).toContain('merge base with main ')

    // The branch holds a commit that was pushed to origin's main while local main stayed.
    git('add', 'change.ts')
    git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgSign=false', '-c', `core.hooksPath=${join(root, '.git/hooks')}`, 'commit', '-m', 'landed')
    git('update-ref', 'refs/remotes/origin/main', 'HEAD')
    const { stdout } = await verify(['--only', 'test', '--dry-run'])
    expect(stdout).toContain(`merge base with origin/main ${git('rev-parse', 'HEAD').slice(0, 9)}`)
    expect(stdout).not.toContain('M change.ts')
    expect(stdout).toMatch(/^local main is 1 commit\(s\) behind origin\/main; .*origin\/main$/m)

    const overridden = await verify(['--only', 'test', '--dry-run', '--base', 'main'])
    expect(overridden.stdout).toContain('M change.ts')
  }, 20_000)

  it('prints only its own lines and a failing command\'s tail when output is not a terminal, and --wait replays them', async () => {
    const failure = await verifyFails(['--only', 'test'], 'fail')
    expect(failure.code).toBe(1)
    expect(failure.stdout).not.toMatch(/^\[test\] rebuild stale workspace packages$/m)
    expect(failure.stdout).toMatch(/\[test\] rebuild stale workspace packages exited 1:\nAll tests passed\n[\s\S]*verify summary[\s\S]*full log: /)
    const log = /full log: (.+)/.exec(failure.stdout)?.[1] ?? ''
    expect(readFileSync(log, 'utf8')).toContain('All tests passed')

    const replay = await verifyFails(['--wait', '--timeout', '0'])
    expect(replay.code).toBe(1)
    expect(replay.stdout).toContain(failure.stdout.trim())
  }, 20_000)

  it('exits 1 from --wait for a waited run that exited 2, so 2 stays a usage error', async () => {
    const broken = await verifyFails(['--base', 'no-such-ref'])
    expect(broken.code).toBe(2)

    const waited = await verifyFails(['--wait', '--timeout', '0'])
    expect(waited.code).toBe(1)
    expect(waited.stdout).toContain('Cannot find the merge base with no-such-ref')
  }, 20_000)

  it('runs in the background with --detach and hands the result to --wait', async () => {
    const started = await verify(['--only', 'test', '--detach'])
    const id = /verify run (\S+) started in the background/.exec(started.stdout)?.[1]
    expect(id).toBeDefined()
    const waited = await verify(['--wait', id!, '--timeout', '15'])
    expect(waited.stdout).toMatch(/verify summary\n {2}test {6}passed/)
  }, 20_000)

  it('runs the smoke at the gate when app runtime changed, and then lists no smoke follow-up', async () => {
    mkdirSync(join(root, 'apps/stage-tamagotchi/src'), { recursive: true })
    writeFileSync(join(root, 'apps/stage-tamagotchi/src/main.ts'), 'export const app = true\n')
    // Verify puts the root's node_modules/.bin first on PATH, so this stands in for pnpm.
    const pnpm = join(root, 'node_modules/.bin/pnpm')
    mkdirSync(join(pnpm, '..'), { recursive: true })
    writeFileSync(pnpm, `#!/bin/sh\necho "$*" >> ${JSON.stringify(join(root, 'pnpm-receipts.txt'))}\n`, { mode: 0o755 })
    const result = await verify(['--gate', '--only', 'test'])
    const calls = readFileSync(join(root, 'pnpm-receipts.txt'), 'utf8').trim().split('\n')
    expect(calls[0]).toMatch(/qa:smoke$/)
    expect(result.stdout).toMatch(/ {2}qa {8}passed .*qa:smoke/)
    expect(result.stdout).not.toContain('also needed')
  }, 20_000)

  it('uses branch coverage on detached HEAD without creating a last record', async () => {
    execFileSync('git', ['checkout', '--detach'], { cwd: root, stdio: 'pipe' })
    const result = await verify(['--only', 'test'])
    expect(result.stdout).toContain('scope: branch (detached HEAD)')
    expect(existsSync(join(root, '.git/airi-verify/last'))).toBe(false)
  }, 20_000)
})
