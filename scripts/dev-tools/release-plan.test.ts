import type { ReleaseStep } from './release-plan'

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

import { describe, expect, it } from 'vitest'

import { checkExistingRelease, checkGitState, isReleaseArtifact, parseReleaseArgs, releaseBuildSteps, releaseChecks, releaseTarget, releaseUploadStep } from './release-plan'

describe('parseReleaseArgs', () => {
  it('accepts a calendar version and the dry-run flag', () => {
    expect(parseReleaseArgs(['2026.11.0', '--dry-run'])).toEqual({ version: '2026.11.0', dryRun: true })
  })

  it.each(['0.15.2', '2026.011.0', '2026.13.0', 'v2026.11.0', '2026.11.0-beta.1'])('rejects %s', (version) => {
    expect(parseReleaseArgs([version])).toHaveProperty('error')
  })

  it('rejects a missing version and unknown options', () => {
    expect(parseReleaseArgs([])).toHaveProperty('error')
    expect(parseReleaseArgs(['2026.11.0', '--publish'])).toHaveProperty('error')
  })
})

describe('checkGitState', () => {
  it('passes a clean main that matches origin', () => {
    expect(checkGitState({ branch: 'main', dirty: false, head: 'a', originHead: 'a' })).toEqual([])
  })

  it('reports every blocking condition', () => {
    expect(checkGitState({ branch: 'topic', dirty: true, head: 'a', originHead: 'b' })).toHaveLength(3)
  })
})

describe('checkExistingRelease', () => {
  it('lets a platform add files to a draft of the same commit', () => {
    expect(checkExistingRelease({ isDraft: true, targetCommitish: 'a' }, 'a')).toBeUndefined()
  })

  it('refuses a published release or a draft of another commit', () => {
    expect(checkExistingRelease({ isDraft: false, targetCommitish: 'a' }, 'a')).toBeDefined()
    expect(checkExistingRelease({ isDraft: true, targetCommitish: 'b' }, 'a')).toBeDefined()
  })
})

describe('isReleaseArtifact', () => {
  it('keeps installers and updater feeds, and skips build leftovers', () => {
    const files = ['AIRI-2026.11.0-linux-amd64.deb', 'AIRI-2026.11.0-mac-arm64.dmg.blockmap', 'latest-x64-linux.yml', 'builder-debug.yml', 'builder-effective-config.yaml', 'linux-unpacked']
    expect(files.filter(isReleaseArtifact)).toEqual(files.slice(0, 3))
  })
})

describe('releaseTarget', () => {
  it('picks the Godot preset for the Linux architecture and defers Windows', () => {
    expect(releaseTarget('linux', 'arm64')?.godotPreset).toBe('Linux arm64')
    expect(releaseTarget('darwin', 'arm64')?.builderFlag).toBe('--mac')
    expect(releaseTarget('win32', 'x64')).toBeUndefined()
  })
})

describe('releaseChecks', () => {
  it('runs the whole-repository checks, not the diff-scoped verify gate', () => {
    expect(releaseChecks('darwin').map(check => check.args)).toEqual([['lint'], ['typecheck'], ['test:run'], ['test:root'], ['qa:smoke']])
  })

  it('runs the Linux smoke inside a QA display session', () => {
    expect(releaseChecks('linux').at(-1)?.args).toEqual(['qa:display', 'run', '--', 'pnpm', 'qa:smoke'])
  })
})

describe('releaseBuildSteps', () => {
  const root = '/home/user/repo'
  const engine = '/home/user/repo/engines/stage-tamagotchi-godot'
  const godot = '/home/user/bin/godot'

  it('exports the sidecar, builds and checks the app, and packages the Linux installers in a temp directory on disk', () => {
    expect(releaseBuildSteps({ platform: 'linux', target: releaseTarget('linux', 'x64')!, version: '2026.12.0', godot, root })).toEqual([
      { title: 'Godot sidecar export', command: godot, args: ['--headless', '--path', engine, '--export-release', 'Linux x64', `${engine}/out/linux/godot-stage`], cwd: engine },
      { title: 'app build', command: 'pnpm', args: ['-F', '@proj-airi/stage-tamagotchi', 'run', 'build'], cwd: root },
      { title: 'bundle check', command: 'pnpm', args: ['exec', 'tsx', 'scripts/dev-tools/bundle-check.ts'], cwd: root },
      {
        title: 'installer packaging',
        command: 'pnpm',
        args: ['-F', '@proj-airi/stage-tamagotchi', 'exec', 'electron-builder', '--linux', '--publish', 'never', '-c.extraMetadata.version=2026.12.0'],
        cwd: root,
        env: { AIRI_REQUIRE_GODOT_STAGE: 'true', TMPDIR: '/home/user/repo/node_modules/.cache/release-tmp' },
      },
    ])
  })

  it('packages the macOS installers with the system temp directory', () => {
    expect(releaseBuildSteps({ platform: 'darwin', target: releaseTarget('darwin', 'arm64')!, version: '2026.12.0', godot, root })).toEqual([
      { title: 'Godot sidecar export', command: godot, args: ['--headless', '--path', engine, '--export-release', 'macOS', `${engine}/out/mac/godot-stage.app`], cwd: engine },
      { title: 'app build', command: 'pnpm', args: ['-F', '@proj-airi/stage-tamagotchi', 'run', 'build'], cwd: root },
      { title: 'bundle check', command: 'pnpm', args: ['exec', 'tsx', 'scripts/dev-tools/bundle-check.ts'], cwd: root },
      {
        title: 'installer packaging',
        command: 'pnpm',
        args: ['-F', '@proj-airi/stage-tamagotchi', 'exec', 'electron-builder', '--mac', '--publish', 'never', '-c.extraMetadata.version=2026.12.0'],
        cwd: root,
        env: { AIRI_REQUIRE_GODOT_STAGE: 'true' },
      },
    ])
  })
})

describe('releaseUploadStep', () => {
  const input = { tag: 'v2026.12.0', repo: 'owner/airi', head: 'abc123', artifacts: ['/home/user/repo/apps/stage-tamagotchi/dist/a.rpm', '/home/user/repo/apps/stage-tamagotchi/dist/latest-linux.yml'] }

  it('adds the installers to an existing draft', () => {
    expect(releaseUploadStep({ ...input, existing: true })).toEqual({
      title: 'draft upload',
      command: 'gh',
      args: ['release', 'upload', 'v2026.12.0', '--repo', 'owner/airi', '--clobber', ...input.artifacts],
    })
  })

  it('creates the draft at HEAD when none exists', () => {
    expect(releaseUploadStep({ ...input, existing: false })).toEqual({
      title: 'draft release',
      command: 'gh',
      args: ['release', 'create', 'v2026.12.0', '--repo', 'owner/airi', '--draft', '--target', 'abc123', '--title', 'v2026.12.0', '--notes', '', ...input.artifacts],
    })
  })
})

describe('the release pnpm steps', () => {
  const repoRoot = resolve(import.meta.dirname, '../..')
  const manifest = (dir: string) => JSON.parse(readFileSync(join(repoRoot, dir, 'package.json'), 'utf8')) as { name?: string, scripts?: Record<string, string>, dependencies?: Record<string, string>, devDependencies?: Record<string, string> }
  const workspaceDirs = ['apps', 'packages'].flatMap(group => readdirSync(join(repoRoot, group)).map(entry => `${group}/${entry}`)).filter(dir => existsSync(join(repoRoot, dir, 'package.json')))
  const workspaceDir = (name: string) => workspaceDirs.find(dir => manifest(dir).name === name) ?? `(no package ${name})`

  /**
   * What `pnpm <args>` names that its package lacks: a script, the binary `exec` runs, or the script file of a `tsx`
   * exec (its first operand), relative to the directory pnpm runs the step in. Follows `-- pnpm ...`.
   */
  function missing(args: readonly string[]): string[] {
    const dir = args[0] === '-F' ? workspaceDir(args[1]) : '.'
    const rest = args[0] === '-F' ? args.slice(2) : args
    if (!existsSync(join(repoRoot, dir, 'package.json')))
      return [dir]
    const { scripts = {}, dependencies = {}, devDependencies = {} } = manifest(dir)
    const [verb, name] = rest
    const separator = rest.indexOf('--')
    const nested = separator !== -1 && rest[separator + 1] === 'pnpm' ? missing(rest.slice(separator + 2)) : []
    if (verb === 'exec') {
      const file = name === 'tsx' ? rest.slice(2, separator === -1 ? undefined : separator).find(arg => !arg.startsWith('-')) : undefined
      return [
        ...(name in dependencies || name in devDependencies ? [] : [`${dir}: exec ${name}`]),
        ...(file === undefined || existsSync(join(repoRoot, dir, file)) ? [] : [`${dir}: file ${file}`]),
        ...nested,
      ]
    }
    const script = verb === 'run' ? name : verb
    return [...(script in scripts ? [] : [`${dir}: script ${script}`]), ...nested]
  }

  it('name scripts, binaries and files that exist in the package they run in', () => {
    const steps: ReleaseStep[] = (['linux', 'darwin'] as const).flatMap(platform => [
      ...releaseChecks(platform),
      ...releaseBuildSteps({ platform, target: releaseTarget(platform, 'x64')!, version: '2026.12.0', godot: 'godot', root: repoRoot }),
    ])
    const pnpmSteps = steps.filter(step => step.command === 'pnpm')

    expect(pnpmSteps).not.toHaveLength(0)
    expect(pnpmSteps.flatMap(step => missing(step.args))).toEqual([])
  })

  it('reports a script that does not exist', () => {
    expect(missing(['slots'])).toEqual(['.: script slots'])
    expect(missing(['-F', '@proj-airi/stage-tamagotchi', 'exec', 'no-such-binary'])).toEqual(['apps/stage-tamagotchi: exec no-such-binary'])
  })

  it('reports a script that a tsx exec step runs and that does not exist', () => {
    expect(missing(['exec', 'tsx', 'scripts/dev-tools/no-such-check.ts'])).toEqual(['.: file scripts/dev-tools/no-such-check.ts'])
  })
})
