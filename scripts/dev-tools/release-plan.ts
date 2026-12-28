import { join } from 'node:path'

/** One desktop platform the fork releases from: the machine that runs `pnpm release` builds for itself. */
export interface ReleaseTarget {
  /** Godot export preset name in `engines/stage-tamagotchi-godot/export_presets.cfg`. */
  godotPreset: string
  /** Directory under the engine's `out/` that electron-builder copies as `${os}`. */
  godotOutDir: string
  godotFile: string
  builderFlag: string
}

/** Windows is deferred, so it has no release target. */
export function releaseTarget(platform: NodeJS.Platform, arch: NodeJS.Architecture): ReleaseTarget | undefined {
  if (platform === 'linux' && (arch === 'x64' || arch === 'arm64'))
    return { godotPreset: `Linux ${arch}`, godotOutDir: 'linux', godotFile: 'godot-stage', builderFlag: '--linux' }
  if (platform === 'darwin')
    return { godotPreset: 'macOS', godotOutDir: 'mac', godotFile: 'godot-stage.app', builderFlag: '--mac' }
  return undefined
}

export interface ReleaseStep {
  title: string
  command: string
  args: string[]
  /** The repository root when unset. */
  cwd?: string
  /** Variables added to the environment `pnpm release` runs in. */
  env?: Record<string, string>
}

/** On Linux the smoke runs inside a `pnpm qa:display` session, so its app window stays off the user's desktop. */
export function smokeStep(platform: NodeJS.Platform): ReleaseStep {
  return { title: 'clean-start smoke', command: 'pnpm', args: platform === 'linux' ? ['qa:display', 'run', '--', 'pnpm', 'qa:smoke'] : ['qa:smoke'] }
}

/** The app build and the check that reads its output in `apps/stage-tamagotchi/out`. */
export function appBuildSteps(root: string): ReleaseStep[] {
  return [
    { title: 'app build', command: 'pnpm', args: ['-F', '@proj-airi/stage-tamagotchi', 'run', 'build'], cwd: root },
    { title: 'bundle check', command: 'pnpm', args: ['exec', 'tsx', 'scripts/dev-tools/bundle-check.ts'], cwd: root },
  ]
}

/**
 * Whole-repository checks that run before anything is built, on whatever commit is released. `pnpm verify --gate`
 * checks only the diff against origin/main, which a released main matches, so release runs the full checks instead.
 */
export function releaseChecks(platform: NodeJS.Platform): ReleaseStep[] {
  return [
    { title: 'lint', command: 'pnpm', args: ['lint'] },
    { title: 'typecheck', command: 'pnpm', args: ['typecheck'] },
    { title: 'package tests', command: 'pnpm', args: ['test:run'] },
    { title: 'root tests', command: 'pnpm', args: ['test:root'] },
    smokeStep(platform),
  ]
}

/** The installer packaging's temporary directory, on disk under `node_modules/.cache`. */
export function releasePackagingTmpDir(root: string): string {
  return join(root, 'node_modules', '.cache', 'release-tmp')
}

export interface ReleaseBuildInput {
  platform: NodeJS.Platform
  target: ReleaseTarget
  version: string
  /** The Godot .NET editor executable, from `GODOT4`. */
  godot: string
  root: string
}

/**
 * The commands that build the installers, in order: sidecar export, app build, bundle check, installer packaging.
 * `pnpm release` does the file-system work between them: it empties the sidecar output before the export, restores the
 * csproj after it, removes the old app output before the build, empties the Linux packaging `TMPDIR` before the packaging,
 * and removes {@link releasePackagingTmpDir} after it on every platform.
 */
export function releaseBuildSteps({ platform, target, version, godot, root }: ReleaseBuildInput): ReleaseStep[] {
  const engineDir = join(root, 'engines/stage-tamagotchi-godot')
  const packagingEnv: Record<string, string> = { AIRI_REQUIRE_GODOT_STAGE: 'true' }
  // The rpm step stages the unpacked app twice, about 4 GB, under the temporary directory. On Linux that is usually a
  // RAM-backed tmpfs with a per-user quota, and an interrupted run leaves its copies there, so the next run fails with
  // `Disk quota exceeded`.
  if (platform === 'linux')
    packagingEnv.TMPDIR = releasePackagingTmpDir(root)
  return [
    { title: 'Godot sidecar export', command: godot, args: ['--headless', '--path', engineDir, '--export-release', target.godotPreset, join(engineDir, 'out', target.godotOutDir, target.godotFile)], cwd: engineDir },
    ...appBuildSteps(root),
    {
      title: 'installer packaging',
      command: 'pnpm',
      args: ['-F', '@proj-airi/stage-tamagotchi', 'exec', 'electron-builder', target.builderFlag, '--publish', 'never', `-c.extraMetadata.version=${version}`],
      cwd: root,
      env: packagingEnv,
    },
  ]
}

/** Adds the installers to the draft another platform created, or creates the draft at `head`. */
export function releaseUploadStep({ existing, tag, repo, head, artifacts }: { existing: boolean, tag: string, repo: string, head: string, artifacts: string[] }): ReleaseStep {
  if (existing)
    return { title: 'draft upload', command: 'gh', args: ['release', 'upload', tag, '--repo', repo, '--clobber', ...artifacts] }
  return { title: 'draft release', command: 'gh', args: ['release', 'create', tag, '--repo', repo, '--draft', '--target', head, '--title', tag, '--notes', '', ...artifacts] }
}

export interface ReleaseArgs {
  version: string
  dryRun: boolean
}

/** Calendar versions such as `2026.11.0`: year, month without a leading zero, and a release counter. */
const releaseVersionPattern = /^20\d{2}\.(?:[1-9]|1[0-2])\.(?:0|[1-9]\d*)$/

export function releaseTag(version: string): string {
  return `v${version}`
}

export function parseReleaseArgs(argv: string[]): ReleaseArgs | { error: string } {
  const dryRun = argv.includes('--dry-run')
  const positional = argv.filter(arg => arg !== '--dry-run' && arg !== '--')
  const unknown = positional.filter(arg => arg.startsWith('-'))
  if (unknown.length)
    return { error: `unknown option ${unknown.join(', ')}` }
  if (positional.length !== 1)
    return { error: 'expected exactly one version, for example `pnpm release 2026.11.0`' }
  const [version] = positional
  if (!releaseVersionPattern.test(version))
    return { error: `${version} is not a release version; use <year>.<month>.<n>, for example 2026.11.0` }
  return { version, dryRun }
}

export interface GitState {
  branch: string
  /** Tracked files with changes; untracked files do not reach the build. */
  dirty: boolean
  head: string
  originHead: string
}

export function checkGitState(state: GitState): string[] {
  const errors: string[] = []
  if (state.branch !== 'main')
    errors.push(`release from main, not ${state.branch}`)
  if (state.dirty)
    errors.push('commit or stash tracked changes first')
  if (state.head !== state.originHead)
    errors.push('main must match origin/main; push or pull first')
  return errors
}

export interface ExistingRelease {
  isDraft: boolean
  targetCommitish: string
}

/**
 * The second platform adds its files to the draft the first one created, so both must build the same commit.
 * A published release is final.
 */
export function checkExistingRelease(existing: ExistingRelease | undefined, head: string): string | undefined {
  if (!existing)
    return undefined
  if (!existing.isDraft)
    return 'this release is already published; pick the next version'
  if (existing.targetCommitish !== head)
    return `the draft targets ${existing.targetCommitish}, but HEAD is ${head}; build every platform from the same commit`
  return undefined
}

/** Installers plus the `latest-*.yml` feeds and blockmaps that electron-updater reads. */
export function isReleaseArtifact(fileName: string): boolean {
  return /\.(?:deb|rpm|dmg|zip|blockmap)$/.test(fileName) || /^latest.*\.yml$/.test(fileName)
}
