import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'

import { describe, expect, it } from 'vitest'

import { fileGuards, fixedWaitProblems, followUpChecks, gateRefusal, lintAllFixable, parseVerifyArgs, planVerify, protectedFileProblems, relatedTestCommand, staleBuildPackagePaths } from './verify-plan'

const packages = ['packages/stage-ui', 'apps/stage-tamagotchi']
const file = (path: string, deleted = false) => ({ path, status: deleted ? 'deleted' : 'modified' } as const)

describe('planVerify', () => {
  it('typechecks affected packages when only package files changed', () => {
    const plan = planVerify([file('packages/stage-ui/src/a.ts'), file('docs/readme.md')], packages)
    expect(plan.typecheck).toEqual({ kind: 'affected' })
    expect(plan.lintFiles).toEqual(['packages/stage-ui/src/a.ts', 'docs/readme.md'])
    expect(plan.testFiles).toEqual(['packages/stage-ui/src/a.ts', 'scripts/dev-tools/storage-writes.test.ts', 'scripts/dev-tools/recorded-motion.test.ts'])
    expect(plan.testPackagePaths).toEqual(['packages/stage-ui'])
  })

  it('lists each package with a changed code file once', () => {
    const plan = planVerify([file('packages/stage-ui/src/a.ts'), file('packages/stage-ui/src/b.vue'), file('apps/stage-tamagotchi/src/c.ts'), file('apps/stage-tamagotchi/README.md')], packages)
    expect(plan.testPackagePaths).toEqual(['packages/stage-ui', 'apps/stage-tamagotchi'])
  })

  it('runs no test for a documentation-only change in a package', () => {
    const plan = planVerify([file('packages/stage-ui/README.md'), file('apps/stage-tamagotchi/docs/notes.mdx')], packages)
    expect(plan.testFiles).toEqual([])
    expect(plan.testPackagePaths).toEqual([])
  })

  it('typechecks every package when a root config file changed', () => {
    expect(planVerify([file('tsconfig.json')], packages).typecheck).toEqual({ kind: 'all', reason: 'tsconfig.json changed' })
    expect(planVerify([file('pnpm-lock.yaml')], packages).typecheck.kind).toBe('all')
  })

  it('plans the directory scope when the change is confined to a root dependency', () => {
    const withSlots = [...packages, 'packages/root-dependency']
    expect(planVerify([file('packages/root-dependency/src/index.ts')], withSlots, ['packages/root-dependency']).typecheck)
      .toEqual({ kind: 'all', reason: 'packages/root-dependency/src/index.ts is in a root dependency' })
  })

  it('keeps the affected scope for a package the root does not depend on', () => {
    expect(planVerify([file('packages/stage-ui/src/a.ts')], [...packages, 'packages/root-dependency'], ['packages/root-dependency']).typecheck)
      .toEqual({ kind: 'affected' })
  })

  it('treats a nested package.json as a package change, not a root change', () => {
    expect(planVerify([file('packages/stage-ui/package.json')], packages).typecheck).toEqual({ kind: 'affected' })
  })

  it('skips typecheck and package tests for root-only code', () => {
    const plan = planVerify([file('scripts/dev-tools/verify.ts')], packages)
    expect(plan.typecheck).toEqual({ kind: 'none' })
    // The verify test starts the CLI as a process, and the Turbo input check reads its imports, so no import links them.
    expect(plan.testFiles).toEqual(['scripts/dev-tools/verify.ts', 'scripts/dev-tools/verify.test.ts', 'scripts/dev-tools/turbo-inputs.test.ts'])
    expect(plan.testPackagePaths).toEqual([])
  })

  it('keeps deleted files out of lint and test while still selecting typecheck', () => {
    const plan = planVerify([file('packages/stage-ui/src/gone.ts', true)], packages)
    expect(plan.typecheck).toEqual({ kind: 'affected' })
    expect(plan.lintFiles).toEqual([])
    expect(plan.testFiles).toEqual([])
  })

  it('runs the verify test when a CLI it starts, or a check that the CLI loads, is deleted, unless the test is deleted too', () => {
    const cli = file('scripts/dev-tools/verify.ts', true)
    for (const deleted of [cli, file('scripts/dev-tools/utility-groups.ts', true), file('scripts/dev-tools/lib/vue-attributes.ts', true)])
      expect(planVerify([deleted], packages).testFiles).toEqual(['scripts/dev-tools/verify.test.ts', 'scripts/dev-tools/turbo-inputs.test.ts'])
    expect(planVerify([cli, file('scripts/dev-tools/verify.test.ts', true)], packages).testFiles).toEqual(['scripts/dev-tools/turbo-inputs.test.ts'])
  })

  it('runs the verify, boundary and Turbo input tests, which read the support table, when the root README or its parser changes or is deleted', () => {
    const readers = ['scripts/dev-tools/verify.test.ts', 'scripts/dev-tools/lint/project-boundaries.test.ts', 'scripts/dev-tools/turbo-inputs.test.ts']
    for (const path of ['README.md', 'scripts/dev-tools/project-policy.ts']) {
      expect(planVerify([file(path)], packages).testFiles).toEqual(expect.arrayContaining(readers))
      expect(planVerify([file(path, true)], packages).testFiles).toEqual(readers)
    }
    expect(planVerify([file('scripts/dev-tools/README.md')], packages).testFiles).toEqual([])
  })

  it('skips typecheck for a documentation-only change, even in a root dependency', () => {
    const plan = planVerify([file('packages/stage-ui/README.md'), file('packages/root-dependency/docs/notes.mdx')], [...packages, 'packages/root-dependency'], ['packages/root-dependency'])
    expect(plan.typecheck).toEqual({ kind: 'none' })
    expect(plan.typecheckPackagePaths).toEqual([])
    expect(plan.lintFiles).toEqual(['packages/stage-ui/README.md', 'packages/root-dependency/docs/notes.mdx'])
  })

  it('checks translation keys when code or an English source string changes', () => {
    expect(planVerify([file('packages/stage-ui/src/a.vue')], packages).i18nCheck).toBe(true)
    expect(planVerify([file('packages/i18n/src/locales/en/settings.yaml')], packages).i18nCheck).toBe(true)
    expect(planVerify([file('packages/i18n/src/locales/fr/settings.yaml'), file('packages/stage-ui/src/a.test.ts'), file('docs/readme.md')], packages).i18nCheck).toBe(false)
  })

  it('runs the storage write scan when a renderer source changes', () => {
    expect(planVerify([file('apps/stage-tamagotchi/src/renderer/pages/chat.vue')], packages).testFiles)
      .toEqual(['apps/stage-tamagotchi/src/renderer/pages/chat.vue', 'scripts/dev-tools/storage-writes.test.ts', 'scripts/dev-tools/recorded-motion.test.ts'])
    expect(planVerify([file('apps/stage-tamagotchi/src/main/index.ts')], packages).testFiles).toEqual(['apps/stage-tamagotchi/src/main/index.ts', 'scripts/dev-tools/recorded-motion.test.ts'])
  })

  it('runs the Turbo input check when a package test or a file that decides what Turbo hashes changes, or a package turbo.json is deleted', () => {
    const check = 'scripts/dev-tools/turbo-inputs.test.ts'
    for (const path of ['packages/stage-ui/src/a.browser.test.ts', 'turbo.json', 'packages/stage-ui/package.json', 'pnpm-workspace.yaml'])
      expect(planVerify([file(path)], packages).testFiles).toContain(check)
    expect(planVerify([file('packages/stage-ui/turbo.json', true)], packages).testFiles).toEqual([check])
    for (const path of ['packages/stage-ui/src/a.ts', 'packages/qa-tools-extra/src/a.ts', 'scripts/dev.mjs', 'scripts/dev-tools/wt-plan.test.ts', 'scripts/dev-tools/lib/git.test.ts', 'packages/stage-ui/README.md', 'packages/qa-tools/README.md', 'packages/qa-tools/fixtures/smoke/allowed-errors.json']) {
      for (const deleted of [false, true])
        expect(planVerify([file(path, deleted)], packages).testFiles).not.toContain(check)
    }
  })

  it.each([
    'packages/qa-tools/src/mcp/session.ts',
    'packages/qa-tools/src/t2-3d/runner/new-stage.mts',
    'packages/qa-tools/bin/mcp.ts',
    'packages/qa-tools/src/session.test.helper.ts',
    'scripts/dev-tools/qa-display-guard.ts',
    'scripts/dev-tools/lib/subject.test.fixture.ts',
    'scripts/dev-tools/lib/nested/new-helper.js',
  ])('runs the Turbo input check when %s, whose imports can decide which root tools the qa-tools tests load, changes or is deleted', (path) => {
    for (const deleted of [false, true])
      expect(planVerify([file(path, deleted)], packages).testFiles).toContain('scripts/dev-tools/turbo-inputs.test.ts')
  })

  it('runs the policy doc guard when a context doc changes', () => {
    const plan = planVerify([file('docs/ai/context/glossary.md'), file('docs/ai/adr/2026-01-01-example.md')], packages)
    expect(plan.testFiles).toEqual(['scripts/dev-tools/policy-docs.test.ts'])
    expect(plan.typecheck.kind).toBe('none')
  })

  it('runs the project boundary test when the ESLint config or a local rule changes or is deleted, which no import links to it', () => {
    const boundaries = 'scripts/dev-tools/lint/project-boundaries.test.ts'
    expect(planVerify([file('eslint.config.ts')], packages).testFiles).toEqual(['eslint.config.ts', boundaries, 'scripts/dev-tools/lint/live2d-touch.test.ts'])
    expect(planVerify([file('scripts/dev-tools/lint/single-feature-switch.ts')], packages).testFiles).toContain(boundaries)
    expect(planVerify([file('scripts/dev-tools/verify-plan.ts')], packages).testFiles).not.toContain(boundaries)
    expect(planVerify([file('eslint.config.ts', true)], packages).testFiles).toEqual([boundaries, 'scripts/dev-tools/lint/live2d-touch.test.ts'])
    expect(planVerify([file('scripts/dev-tools/lint/single-feature-switch.ts', true)], packages).testFiles).toEqual([boundaries, 'scripts/dev-tools/turbo-inputs.test.ts'])
    expect(planVerify([file('eslint.config.ts', true), file(boundaries, true)], packages).testFiles).not.toContain(boundaries)
  })

  it.each([
    'packages/stage-ui-live2d/src/components/scenes/Live2D.vue',
    'packages/stage-ui-live2d/src/components/scenes/live2d/Model.vue',
    'scripts/dev-tools/lint/live2d-touch.ts',
    'eslint.config.ts',
  ])('runs the Live2D touch test, which lints the components from disk, when %s changes or is deleted', (path) => {
    const touch = 'scripts/dev-tools/lint/live2d-touch.test.ts'
    expect(planVerify([file(path)], packages).testFiles).toContain(touch)
    expect(planVerify([file(path, true)], packages).testFiles).toContain(touch)
  })

  it.each([
    'electron-builder.config.ts',
    'electron.vite.config.ts',
    'ergo.config.ts',
    'scripts/build-launcher.ts',
    'scripts/check-launcher.ts',
    'src/launcher/index.ts',
    'src/shared/update-source.ts',
  ])('runs the launcher check test in the app when %s, which decides what the launcher holds or whether it ships, changes or is deleted', (path) => {
    for (const deleted of [false, true]) {
      const plan = planVerify([file(`apps/stage-tamagotchi/${path}`, deleted)], packages)
      expect(plan.testFiles).toContain('apps/stage-tamagotchi/scripts/check-launcher.test.ts')
      expect(plan.testPackagePaths).toEqual(['apps/stage-tamagotchi'])
    }
  })

  it.each([
    'build/airi-diagnostics',
    'electron-builder.config.ts',
    'electron.vite.config.ts',
    'scripts/build-diagnostics-wrapper.ts',
    'scripts/check-launcher.ts',
    'scripts/diagnostics-imports.ts',
    'scripts/diagnostics-wrapper-guard.mjs',
    'src/diagnostics-wrapper/selection.ts',
    'src/launcher/index.ts',
    'src/main/diagnostics.ts',
    'src/main/diagnostics/command.ts',
    'src/shared/diagnostics-command.ts',
    'src/shared/diagnostics-profile.ts',
    'src/shared/eventa/window-inspection.ts',
    'src/shared/utils/closed-schema.ts',
    'src/shared/window-history/recording.ts',
    'src/shared/window-inspection/protocol.ts',
  ])('runs the diagnostic wrapper test in the app when %s, which it builds or loads outside its imports, changes or is deleted', (path) => {
    for (const deleted of [false, true])
      expect(planVerify([file(`apps/stage-tamagotchi/${path}`, deleted)], packages).testFiles).toContain('apps/stage-tamagotchi/scripts/build-diagnostics-wrapper.test.ts')
  })

  it.each([
    ['apps/stage-tamagotchi/src/main/services/linux-desktop/backends/kwin/bridge-script.js', ['apps/stage-tamagotchi/src/main/services/linux-desktop/backends/kwin/scripts.test.ts']],
    ['apps/stage-tamagotchi/src/main/services/linux-desktop/backends/kwin/cursor-script.js', ['apps/stage-tamagotchi/src/main/services/linux-desktop/backends/kwin/scripts.test.ts']],
    ['integrations/minecraft/src/cognitive/conscious/js-planner-worker.ts', ['integrations/minecraft/src/cognitive/conscious/js-planner-worker.test.ts', 'integrations/minecraft/src/cognitive/conscious/js-planner.test.ts', 'integrations/minecraft/src/cognitive/brain-teardown.test.ts']],
  ])('runs the tests of %s, which Vitest does not link to it, when the file changes or is deleted', (path, tests) => {
    const workspaces = [...packages, 'integrations/minecraft']
    const testPackage = workspaces.filter(workspace => path.startsWith(`${workspace}/`))
    expect(planVerify([file(path)], workspaces)).toMatchObject({ testFiles: expect.arrayContaining(tests), testPackagePaths: testPackage })
    expect(planVerify([file(path, true)], workspaces)).toMatchObject({ testFiles: tests, testPackagePaths: testPackage })
    // A test that is deleted with the file leaves the others, and the Turbo input check, which runs for every deleted package test.
    for (const test of tests) {
      const others = tests.filter(other => other !== test)
      expect(planVerify([file(path, true), file(test, true)], workspaces)).toMatchObject({
        testFiles: ['scripts/dev-tools/turbo-inputs.test.ts', ...others],
        testPackagePaths: others.length ? testPackage : [],
      })
    }
  })

  it('runs the Minecraft status replay test, which loads the server runtime by path, when that runtime changes', () => {
    const replay = 'integrations/minecraft/src/airi/status-replay.test.ts'
    const workspaces = [...packages, 'packages/server-runtime', 'integrations/minecraft']
    for (const deleted of [false, true])
      expect(planVerify([file('packages/server-runtime/src/middlewares/route/match-expression.ts', deleted)], workspaces)).toMatchObject({ testFiles: expect.arrayContaining([replay]), testPackagePaths: expect.arrayContaining(['integrations/minecraft']) })
    expect(planVerify([file('packages/server-runtime/src/server.test.ts')], workspaces).testFiles).not.toContain(replay)
  })

  it('runs the Stage test of the Minecraft service, which loads the server runtime by path, when that runtime changes', () => {
    const service = 'packages/stage-ui/src/stores/modules/gaming-minecraft.test.ts'
    const workspaces = [...packages, 'packages/server-runtime']
    for (const deleted of [false, true])
      expect(planVerify([file('packages/server-runtime/src/index.ts', deleted)], workspaces)).toMatchObject({ testFiles: expect.arrayContaining([service]), testPackagePaths: expect.arrayContaining(['packages/stage-ui']) })
    expect(planVerify([file('packages/server-runtime/src/server.test.ts')], workspaces).testFiles).not.toContain(service)
  })

  it('runs both Minecraft status tests, which load the server SDK from its build, when the source of that SDK changes', () => {
    const tests = ['integrations/minecraft/src/airi/status-replay.test.ts', 'packages/stage-ui/src/stores/modules/gaming-minecraft.test.ts']
    const workspaces = [...packages, 'packages/server-sdk', 'integrations/minecraft']
    for (const path of ['client.ts', 'codec.ts', 'extension-peer.ts']) {
      for (const deleted of [false, true])
        expect(planVerify([file(`packages/server-sdk/src/${path}`, deleted)], workspaces)).toMatchObject({ testFiles: expect.arrayContaining(tests), testPackagePaths: expect.arrayContaining(['integrations/minecraft', 'packages/stage-ui']) })
    }
    expect(planVerify([file('packages/server-sdk/src/client.test.ts')], workspaces).testFiles).not.toEqual(expect.arrayContaining([expect.stringMatching(/status-replay|gaming-minecraft/)]))
  })

  it('runs the Stage test of the Minecraft service, which loads the status sender by path, when that sender changes', () => {
    const service = 'packages/stage-ui/src/stores/modules/gaming-minecraft.test.ts'
    const workspaces = [...packages, 'integrations/minecraft']
    for (const path of ['airi/airi-bridge.ts', 'airi/minecraft-context-service.ts', 'airi/stage-registrations.ts', 'cognitive/event-bus.ts']) {
      for (const deleted of [false, true])
        expect(planVerify([file(`integrations/minecraft/src/${path}`, deleted)], workspaces)).toMatchObject({ testFiles: expect.arrayContaining([service]), testPackagePaths: expect.arrayContaining(['packages/stage-ui']) })
    }
    expect(planVerify([file('integrations/minecraft/src/airi/start-background-client.ts')], workspaces).testFiles).not.toContain(service)
  })

  it.each([
    'apps/stage-tamagotchi/src/main/services/linux-desktop/backends/kwin/actuator-scripts.ts',
    'apps/stage-tamagotchi/src/main/services/linux-desktop/backends/sway/bridge-script.js',
    'integrations/minecraft/src/cognitive/conscious/js-planner-worker-test-support.ts',
  ])('adds no test when %s, which no guard names, is deleted', (path) => {
    expect(planVerify([file(path, true)], [...packages, 'integrations/minecraft']).testFiles).toEqual([])
  })

  it('runs tests related to changed JSON and YAML data, but not to manifests', () => {
    const plan = planVerify([
      file('packages/stage-ui/src/fixtures/bands.json'),
      file('packages/stage-ui/locales/en.yaml'),
      file('packages/stage-ui/package.json'),
      file('apps/stage-tamagotchi/tsconfig.node.json'),
    ], packages)
    // A manifest runs no related test, only the recorded-motion and Turbo input checks, which reads every package's dependencies.
    expect(plan.testFiles).toEqual(['packages/stage-ui/src/fixtures/bands.json', 'packages/stage-ui/locales/en.yaml', 'scripts/dev-tools/recorded-motion.test.ts', 'scripts/dev-tools/turbo-inputs.test.ts'])
    expect(plan.testPackagePaths).toEqual(['packages/stage-ui'])
  })

  it('runs the sources that name a changed fixture, which a test reads from disk', () => {
    const sources = [
      { path: 'packages/stage-ui/src/fit.ts', text: `export const FIT_FILE = new URL('../fixtures/fit-v2.json', import.meta.url)` },
      { path: 'packages/stage-ui/src/old-fit.ts', text: `readFileSync('fixtures/old-fit-v2.json')` },
      { path: 'packages/stage-ui/src/other.ts', text: `export const OTHER = 'fit-v20.json'` },
    ]
    const plan = planVerify([file('packages/stage-ui/fixtures/fit-v2.json')], packages, [], () => sources)
    expect(plan.testFiles).toEqual(['packages/stage-ui/fixtures/fit-v2.json', 'packages/stage-ui/src/fit.ts'])
    expect(plan.testPackagePaths).toEqual(['packages/stage-ui'])
  })

  it('does not lint binary assets', () => {
    expect(planVerify([file('apps/stage-tamagotchi/resources/icon.png')], packages).lintFiles).toEqual([])
  })

  it('does not match a package that only shares a name prefix', () => {
    expect(planVerify([file('packages/stage-ui-three/src/a.ts')], packages).typecheck).toEqual({ kind: 'none' })
  })
})

describe('fileGuards', () => {
  // The root run passes `--passWithNoTests` to `vitest related`, which exits 0 for a path that does not exist, so a
  // renamed guard test would stop running without a message.
  it('names test files that exist', () => {
    const repoRoot = resolve(import.meta.dirname, '../..')
    expect(fileGuards.map(guard => guard.test).filter(test => !existsSync(join(repoRoot, test)))).toEqual([])
  })
})

describe('perf follow-ups', () => {
  it('lists the perf follow-up for render-loop code and for a work budget file', () => {
    expect(followUpChecks([file('packages/motion-driver-humanoid/src/x.ts')]).some(line => line.endsWith('(render-loop code changed)'))).toBe(true)
    expect(followUpChecks([file('packages/stage-ui-mmd/src/composables/mmd/work-budget.json')]).some(line => line.endsWith('(a headless work budget changed)'))).toBe(true)
  })
})

describe('relatedTestCommand', () => {
  it('keeps the config and project selection of the package script', () => {
    expect(relatedTestCommand('vitest run')).toEqual({ env: {}, args: ['related', '--run', '--passWithNoTests'] })
    expect(relatedTestCommand('vitest run --config ./vitest.config.ts')).toEqual({ env: {}, args: ['related', '--run', '--passWithNoTests', '--config', './vitest.config.ts'] })
    expect(relatedTestCommand('vitest run --project unit')).toEqual({ env: {}, args: ['related', '--run', '--passWithNoTests', '--project', 'unit'] })
  })

  it('keeps the variables the script sets before Vitest', () => {
    expect(relatedTestCommand('NODE_OPTIONS=--no-node-snapshot vitest run')).toEqual({ env: { NODE_OPTIONS: '--no-node-snapshot' }, args: ['related', '--run', '--passWithNoTests'] })
  })

  it.each(['pnpm run build:targets && vitest run', 'vitest', 'vitest run; echo done', 'dotnet test'])('refuses a script that is not a plain vitest run: %s', (script) => {
    expect(relatedTestCommand(script)).toBeNull()
  })
})

describe('parseVerifyArgs', () => {
  it('defaults to every step against the default base', () => {
    expect(parseVerifyArgs([])).toEqual({ ok: true, args: { base: null, steps: ['lint', 'typecheck', 'test'], dryRun: false, gate: false, detach: false } })
  })

  it('keeps step order canonical whatever order --only lists', () => {
    expect(parseVerifyArgs(['--only', 'test,lint', '--base', 'origin/main', '--gate'])).toEqual({ ok: true, args: { base: 'origin/main', steps: ['lint', 'test'], dryRun: false, gate: true, detach: false } })
  })

  it('rejects unknown steps, missing values, and stray arguments', () => {
    expect(parseVerifyArgs(['--only', 'build']).ok).toBe(false)
    expect(parseVerifyArgs(['--base']).ok).toBe(false)
    expect(parseVerifyArgs(['--base', '--gate']).ok).toBe(false)
    expect(parseVerifyArgs(['--no-cache']).ok).toBe(false)
    expect(parseVerifyArgs(['extra']).ok).toBe(false)
    expect(parseVerifyArgs(['--dry-run', '--detach'])).toMatchObject({ ok: false, message: expect.stringContaining('drop --detach') })
  })

  it('takes an optional run id and a timeout for --wait, and nothing else', () => {
    expect(parseVerifyArgs(['--wait'])).toMatchObject({ ok: true, args: { wait: { id: null, timeoutMs: 540_000 } } })
    expect(parseVerifyArgs(['--wait', '17-42', '--timeout', '30'])).toMatchObject({ ok: true, args: { wait: { id: '17-42', timeoutMs: 30_000 } } })
    expect(parseVerifyArgs(['--wait', '--gate']).ok).toBe(false)
    expect(parseVerifyArgs(['--wait', '--timeout', 'soon']).ok).toBe(false)
  })
})

describe('branch lint', () => {
  it('keeps baseline edits and deletions exclusive to upstream syncs', () => {
    for (const deleted of [false, true]) {
      const changed = [file('.x18n/check-baseline.json', deleted)]
      expect(protectedFileProblems(changed, null)).toHaveLength(1)
      expect(protectedFileProblems(changed, 'user/chore/upstream-sync')).toEqual([])
    }
  })

  it('flags fixed browser waits without rejecting bounded event waits or task yields', () => {
    const lines = [
      '  await new Promise<void>(resolve => setTimeout(resolve, 50))',
      'await page.waitForTimeout(100)',
      'await new Promise(resolve => setTimeout(resolve, 0))',
      'await Promise.race([done, delay(1000)])',
      'await vi.waitFor(() => expect(state.ready).toBe(true))',
    ].map((text, index) => ({ path: 'packages/stage-ui/src/example.browser.test.ts', line: index + 1, text }))
    expect(fixedWaitProblems(lines)).toEqual([expect.stringContaining(':1:'), expect.stringContaining(':2:')])
  })
})

describe('gateRefusal', () => {
  it('allows only an upstream-sync branch', () => {
    expect(gateRefusal('user/chore/upstream-sync')).toBeNull()
    expect(gateRefusal('user/feat/upstream-sync')).toContain('upstream-sync branch')
    expect(gateRefusal('user/chore/upstream-sync-notes')).toContain('user/chore/upstream-sync-notes')
    expect(gateRefusal('main')).toContain('main')
    expect(gateRefusal(null)).toContain('detached HEAD')
  })
})

describe('staleBuildPackagePaths', () => {
  it('lists the packages whose newest dist file is older than their newest src file', () => {
    const mtimes: Record<string, number> = {
      'packages/stale/dist': 100,
      'packages/stale/src': 200,
      'packages/current/dist': 200,
      'packages/current/src': 100,
      'packages/unbuilt/src': 200,
      'packages/no-src/dist': 100,
      'apps/app/dist': 100,
      'apps/app/src': 200,
    }
    const paths = ['packages/stale', 'packages/current', 'packages/unbuilt', 'packages/no-src', 'apps/app']
    expect(staleBuildPackagePaths(paths, path => mtimes[path])).toEqual(['packages/stale'])
  })
})

describe('lintAllFixable', () => {
  const summary = (problems: number, errors: number, warnings: number) => `\u001B[31m✖ ${problems} problems (${errors} errors, ${warnings} warnings)\u001B[39m\n`
  const fixable = (errors: number, warnings: number) => `  ${errors} errors and ${warnings} warnings potentially fixable with the \`--fix\` option.\n`

  it('is true only when every problem of every batch is fixable', () => {
    expect(lintAllFixable(summary(3, 2, 1) + fixable(2, 1) + summary(2, 2, 0) + fixable(2, 0))).toBe(true)
    expect(lintAllFixable(summary(3, 2, 1) + fixable(2, 1) + summary(2, 2, 0) + fixable(1, 0))).toBe(false)
    expect(lintAllFixable(summary(1, 1, 0))).toBe(false)
  })

  it('gives no hint without an ESLint summary', () => {
    expect(lintAllFixable('Found 0 warnings and 2 errors.\n')).toBe(false)
  })
})
