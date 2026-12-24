import type { ExistingRelease, ReleaseStep } from './release-plan'

import process from 'node:process'

import { existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'

import { releaseRepository } from '../../apps/stage-tamagotchi/src/shared/release-repository'
import { capture, run } from './lib/exec'
import { git, repoRoot } from './lib/git'
import { checkExistingRelease, checkGitState, isReleaseArtifact, parseReleaseArgs, releaseBuildSteps, releaseChecks, releasePackagingTmpDir, releaseTag, releaseTarget, releaseUploadStep } from './release-plan'

const repo = `${releaseRepository.owner}/${releaseRepository.repo}`

function fail(message: string): never {
  console.error(`release: ${message}`)
  process.exit(1)
}

function findExistingRelease(root: string, tag: string): ExistingRelease | undefined {
  try {
    return JSON.parse(capture('gh', ['release', 'view', tag, '--repo', repo, '--json', 'isDraft,targetCommitish'], { cwd: root })) as ExistingRelease
  }
  catch {
    return undefined
  }
}

async function step({ title, command, args, cwd, env }: ReleaseStep, root: string) {
  console.info(`\nrelease: ${title}\n  $ ${[command, ...args].join(' ')}`)
  const code = await run(command, args, { cwd: cwd ?? root, env: env && { ...process.env, ...env } })
  if (code !== 0)
    fail(`${title} failed with exit code ${code}`)
}

async function main() {
  const args = parseReleaseArgs(process.argv.slice(2))
  if ('error' in args)
    fail(args.error)

  const target = releaseTarget(process.platform, process.arch)
  if (!target)
    fail(`${process.platform}-${process.arch} has no release target; run it on Linux or macOS`)

  const root = repoRoot(process.cwd())
  const tag = releaseTag(args.version)
  const godot = process.env.GODOT4
  if (!godot || !existsSync(godot))
    fail('set GODOT4 to the Godot .NET editor executable that exports the stage sidecar')
  const engineDir = join(root, 'engines/stage-tamagotchi-godot')
  try {
    // Run in the engine directory so `dotnet` resolves the SDK that its global.json pins.
    capture('dotnet', ['--version'], { cwd: engineDir })
  }
  catch {
    fail('no .NET SDK matches engines/stage-tamagotchi-godot/global.json; the Godot export needs one (Fedora: `sudo dnf install dotnet-sdk-10.0`)')
  }
  try {
    capture('gh', ['auth', 'status'], { cwd: root })
  }
  catch {
    fail('gh is not signed in; run `gh auth login`')
  }

  git(root, ['fetch', '--quiet', 'origin', 'main'])
  const head = git(root, ['rev-parse', 'HEAD'])
  const errors = checkGitState({
    branch: git(root, ['branch', '--show-current']),
    dirty: git(root, ['status', '--porcelain', '--untracked-files=no']) !== '',
    head,
    originHead: git(root, ['rev-parse', 'origin/main']),
  })
  const existing = findExistingRelease(root, tag)
  const releaseError = checkExistingRelease(existing, head)
  if (releaseError)
    errors.push(releaseError)
  if (errors.length)
    fail(errors.join('\n  '))

  const appDir = join(root, 'apps/stage-tamagotchi')
  const distDir = join(appDir, 'dist')
  const godotOutDir = join(engineDir, 'out', target.godotOutDir)

  console.info(`release: ${tag} from ${head.slice(0, 12)} for ${process.platform}-${process.arch}, ${existing ? 'adding to the existing draft' : 'creating a draft'} on ${repo}`)
  if (args.dryRun)
    return

  for (const check of releaseChecks(process.platform))
    await step(check, root)

  const [sidecarExport, appBuild, bundleCheck, packaging] = releaseBuildSteps({ platform: process.platform, target, version: args.version, godot, root })
  rmSync(godotOutDir, { recursive: true, force: true })
  mkdirSync(godotOutDir, { recursive: true })
  await step(sidecarExport, root)
  // NOTICE:
  // The export rewrites the csproj to `Sdk="Godot.NET.Sdk/<version>"` and leaves a `.csproj.old` backup.
  // The repository pins the SDK version in global.json instead, so the rewrite would leave main dirty.
  // Observed with Godot 4.7.2 .NET on 2026-11-11.
  // Remove when a Godot export leaves an unversioned Sdk attribute unchanged.
  const csproj = join(engineDir, 'stage-tamagotchi-godot.csproj')
  git(root, ['restore', '--', csproj])
  rmSync(`${csproj}.old`, { force: true })

  rmSync(distDir, { recursive: true, force: true })
  await step(appBuild, root)
  await step(bundleCheck, root)
  // On Linux the packaging gets its own TMPDIR on disk (see releaseBuildSteps), emptied before. Every platform removes it after.
  const packagingTmpDir = releasePackagingTmpDir(root)
  if (packaging.env?.TMPDIR) {
    rmSync(packagingTmpDir, { recursive: true, force: true })
    mkdirSync(packagingTmpDir, { recursive: true })
  }
  await step(packaging, root)
  rmSync(packagingTmpDir, { recursive: true, force: true })

  const artifacts = readdirSync(distDir).filter(isReleaseArtifact).map(file => join(distDir, file))
  if (!artifacts.length)
    fail(`electron-builder wrote no installers to ${distDir}`)

  await step(releaseUploadStep({ existing: existing !== undefined, tag, repo, head, artifacts }), root)

  console.info(`\nrelease: ${tag} is a draft. Install it on a real display, then publish it with \`gh release edit ${tag} --repo ${repo} --draft=false\`.`)
}

await main()
