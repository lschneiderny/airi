import type { ChannelFile, Lockfile, PublishedBundle } from './publish-update-plan'
import type { ReleaseStep } from './release-plan'

import process from 'node:process'

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'

import { parse } from 'yaml'

import { installerModules, nativeVersion } from '../../apps/stage-tamagotchi/native-version'
import { updateSourceFromEnv } from '../../apps/stage-tamagotchi/src/shared/update-source'
import { run } from './lib/exec'
import { git, repoRoot } from './lib/git'
import { changedInstallerModules, lockedInstallerModules, updateAction, updateChannel, updateVersion } from './publish-update-plan'
import { appBuildSteps, smokeStep } from './release-plan'

const appDir = 'apps/stage-tamagotchi'

function fail(message: string): never {
  console.error(`publish-update: ${message}`)
  process.exit(1)
}

function readJson<T>(path: string): T {
  return JSON.parse(readFileSync(path, 'utf8')) as T
}

function readStore(store: string) {
  const channelPath = join(store, 'channels', `${updateChannel}.json`)
  const bundlesDir = join(store, 'bundles')
  return {
    channel: existsSync(channelPath) ? readJson<ChannelFile>(channelPath) : undefined,
    bundles: existsSync(bundlesDir) ? readdirSync(bundlesDir).map(id => readJson<PublishedBundle>(join(bundlesDir, id, 'bundle.json'))) : [],
  }
}

async function step({ title, command, args, cwd }: ReleaseStep, root: string, env: NodeJS.ProcessEnv) {
  console.info(`\npublish-update: ${title}\n  $ ${[command, ...args].join(' ')}`)
  const code = await run(command, args, { cwd: cwd ?? root, env })
  if (code !== 0)
    fail(`${title} failed with exit code ${code}`)
}

async function main() {
  const { values } = parseArgs({ options: { 'store': { type: 'string' }, 'dry-run': { type: 'boolean', default: false } } })
  if (!values.store)
    fail('usage: pnpm publish-update --store <directory> [--dry-run]')
  const store = resolve(values.store)

  // Only the signing steps get the key. The build runs the code of every build dependency.
  const { ERGOSPHERE_IT_SIGNING_KEY: signingKey, ...env } = process.env
  if (updateSourceFromEnv(env).disabled)
    fail('set AIRI_UPDATE_FEED_URL and AIRI_UPDATE_PUBLIC_KEY to the feed that installed apps read')
  if (!signingKey && !values['dry-run'])
    fail('set ERGOSPHERE_IT_SIGNING_KEY to the private key of AIRI_UPDATE_PUBLIC_KEY')

  const root = repoRoot(process.cwd())
  git(root, ['fetch', '--quiet', 'origin', 'main'])
  const head = git(root, ['rev-parse', 'HEAD'])
  if (head !== git(root, ['rev-parse', 'origin/main']))
    fail('HEAD must match origin/main; the feed carries only what landed')
  if (git(root, ['status', '--porcelain', '--untracked-files=no']) !== '')
    fail('commit or stash tracked changes first')

  const lockfile = parse(readFileSync(join(root, 'pnpm-lock.yaml'), 'utf8')) as Lockfile
  const changed = changedInstallerModules(installerModules, lockedInstallerModules(lockfile, appDir))
  if (changed.length)
    fail(`installed apps lack what this commit needs, and a bundle cannot bring it:\n  ${changed.join('\n  ')}\nRaise nativeVersion (now ${nativeVersion}) and update installerModules in ${appDir}/native-version.ts, then build and install a new installer.`)

  const { channel, bundles } = readStore(store)
  const action = updateAction(head, channel, bundles)
  const version = updateVersion(new Date(), head)
  console.info(`publish-update: ${action} ${action === 'publish' ? version : head.slice(0, 12)} on ${updateChannel}`)
  if (values['dry-run'] || action === 'skip-withdrawn')
    return

  const sign = (title: string, args: string[]) => step({ title, command: 'pnpm', args: ['-F', '@proj-airi/stage-tamagotchi', 'exec', 'ergosphere-it', ...args, '--store', store] }, root, { ...env, ERGOSPHERE_IT_SIGNING_KEY: signingKey, ERGOSPHERE_IT_VERSION: version })

  if (action === 'renew')
    return sign('channel renewal', ['rollout', '--channel', updateChannel, '100'])

  // `pnpm install` builds the workspace packages only when it changes dependencies, so a kept checkout has old builds.
  await step({ title: 'package builds', command: 'pnpm', args: ['build:packages'] }, root, env)
  // The smoke starts the development build from a fresh profile, so it runs without the feed.
  const { AIRI_UPDATE_FEED_URL: _feedUrl, AIRI_UPDATE_PUBLIC_KEY: _publicKey, ...smokeEnv } = env
  await step(smokeStep(process.platform), root, smokeEnv)
  for (const buildStep of appBuildSteps(root))
    await step(buildStep, root, { ...env, ERGOSPHERE_IT_VERSION: version })
  await sign('bundle publication', ['publish', 'bundle', '--channel', updateChannel])
}

await main()
