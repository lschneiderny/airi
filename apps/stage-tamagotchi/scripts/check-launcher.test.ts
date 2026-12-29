import type { AfterPackContext } from 'electron-builder'

import process from 'node:process'

import { Buffer } from 'node:buffer'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import electronBuilderConfig from '../electron-builder.config'

import { launcherProblems } from './check-launcher'

const root = await mkdtemp(join(tmpdir(), 'airi-launcher-'))
afterAll(() => rm(root, { recursive: true, force: true }))

/** The DER form of a public key that nobody has a private key for: its 32 key bytes are a digest. */
function syntheticDer(seed: string) {
  return Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), createHash('sha256').update(seed).digest()])
}

function syntheticKey(seed: string) {
  return `-----BEGIN PUBLIC KEY-----\n${syntheticDer(seed).toString('base64')}\n-----END PUBLIC KEY-----\n`
}

function keyIdOf(seed: string) {
  return createHash('sha256').update(syntheticDer(seed)).digest('hex').slice(0, 16)
}

/** Builds the launcher from the app's production configs, in a new project directory and with no other update setting. */
async function buildLauncher(name: string, settings: Record<string, string>) {
  const project = join(root, name)
  await mkdir(project)
  // The build inherits only what a program needs to start, so no setting or credential of the caller reaches it.
  const { PATH, HOME, TMPDIR } = process.env
  await promisify(execFile)(process.execPath, ['scripts/build-launcher.ts', project], { cwd: resolve(import.meta.dirname, '..'), env: { PATH, HOME, ...(TMPDIR && { TMPDIR }), ...settings }, timeout: 60_000 })
  return project
}

function readLauncher(project: string) {
  return readFile(join(project, 'out/launcher/index.mjs'), 'utf8')
}

/** Runs the hook that electron-builder calls before it packages `out/`. */
function beforePack(projectDir: string) {
  return electronBuilderConfig.beforePack({ electronPlatformName: 'test', packager: { projectDir } } as AfterPackContext)
}

const ownUpdates = { AIRI_UPDATE_FEED_URL: 'https://updates.example.com', AIRI_UPDATE_PUBLIC_KEY: syntheticKey('own') }

describe('beforePack', () => {
  it.each([
    { name: 'no update settings', project: 'default', settings: {}, disabled: true, feedUrl: 'https://updates.invalid', keyId: keyIdOf('airi fork: updates are off, no release key exists') },
    { name: 'its own feed and key', project: 'own', settings: ownUpdates, disabled: false, feedUrl: 'https://updates.example.com', keyId: keyIdOf('own') },
  ])('packages the launcher of the production build with $name', async ({ project, settings, disabled, feedUrl, keyId }) => {
    const directory = await buildLauncher(project, settings)

    await expect(beforePack(directory)).resolves.toBeUndefined()
    const code = await readLauncher(directory)
    // The launcher that the plugin writes when the config names none does not ask the app whether updates are off.
    expect(code).toContain('disabled: isUpdaterDisabled(config_default.disabled, process)')
    expect(code).toContain(`"disabled": ${disabled}`)
    expect(code).toContain(`"feedUrl": "${feedUrl}"`)
    expect(code.match(/"keyId": "\w+"/g)).toEqual([`"keyId": "${keyId}"`])
    // The installer also gets the wrapper of the diagnostic command, with the same key.
    const wrapper = await readFile(join(directory, 'out/diagnostics/index.mjs'), 'utf8')
    expect(wrapper.match(/"?keyId"?: "\w{16}"/g)).toEqual([expect.stringContaining(`"${keyId}"`)])
  }, 60_000)

  it.each<{ name: string, settings: Record<string, string> }>([
    { name: 'enabled', settings: {} },
    { name: 'disabled', settings: { VITE_DISTRIBUTION: 'steam' } },
  ])('refuses the upstream feed host while updates are $name', async ({ name, settings }) => {
    const project = await buildLauncher(`host-${name}`, { ...ownUpdates, ...settings, AIRI_UPDATE_FEED_URL: 'https://Release-Updates.airi.build./mirror' })

    await expect(beforePack(project)).rejects.toThrow('the feed host is upstream\'s')
    await expect(readFile(join(project, 'out/diagnostics/index.mjs'))).rejects.toThrow('ENOENT')
  }, 60_000)

  it('refuses a project without a launcher', async () => {
    await expect(beforePack(root)).rejects.toThrow('cannot read')
  })
})

describe('launcherProblems', () => {
  let code: string
  beforeAll(async () => {
    code = await readLauncher(await buildLauncher('subject', { ...ownUpdates, AIRI_UPDATE_PUBLIC_KEY: syntheticKey('subject') }))
  }, 60_000)
  const denied = { feedHosts: [], keyIds: [keyIdOf('subject')] }

  /** Changes the built launcher, and fails when the build no longer holds the text. */
  function edit(from: string | RegExp, to: string) {
    const edited = code.replace(from, () => to)
    expect(edited).not.toBe(code)
    return edited
  }

  it('refuses a denied key that declares its own ID', async () => {
    expect(await launcherProblems(code, denied)).toEqual(['a trusted key declares the ID of an upstream key', 'a trusted key is an upstream key'])
  })

  it('refuses a denied key behind another ID, and a denied ID on another key', async () => {
    expect(await launcherProblems(edit(keyIdOf('subject'), keyIdOf('other')), denied)).toEqual(['a trusted key is an upstream key', 'a trusted key does not match its ID'])
    expect(await launcherProblems(edit(syntheticDer('subject').toString('base64'), syntheticDer('other').toString('base64')), denied))
      .toEqual(['a trusted key declares the ID of an upstream key', 'a trusted key does not match its ID'])
  })

  it('refuses a denied key after an allowed one', async () => {
    const allowed = { keyId: keyIdOf('other'), publicKey: syntheticDer('other').toString('base64') }
    expect(await launcherProblems(edit('"trustedKeys": [', `"trustedKeys": [${JSON.stringify(allowed)}, `), denied)).toContain('a trusted key is an upstream key')
  })

  it.each([
    { name: 'broken code', from: /^/, to: 'var = ;' },
    { name: 'no launch', from: 'await startLauncher(', to: 'void (' },
    { name: 'a second launch', from: /$/, to: '\nstartLauncher({})' },
    { name: 'a wrapper of the same name', from: '"@ergosphere-it/electron/launcher"', to: '"./wrapper.mjs"' },
    { name: 'a local function behind the real import', from: 'import { startLauncher }', to: 'const startLauncher = globalThis.launch;\nimport { startLauncher as launch }' },
    { name: 'a feed that replaces the config', from: 'launcherUrl:', to: 'feedUrl: process.env.FEED, launcherUrl:' },
    { name: 'a locator that replaces the feed', from: 'launcherUrl:', to: 'locate: globalThis.locate, launcherUrl:' },
    { name: 'a getter that can change the options', from: 'launcherUrl: import.meta.url', to: 'get launcherUrl() { return import.meta.url }' },
    { name: 'a method for an override', from: 'launcherUrl: import.meta.url', to: 'launcherUrl() { return import.meta.url }' },
    { name: 'the same override twice', from: 'launcherUrl:', to: 'launcherUrl: "", launcherUrl:' },
    { name: 'a second spread', from: 'launcherUrl:', to: '...globalThis.options, launcherUrl:' },
    { name: 'a config that changes before the launch', from: 'await startLauncher(', to: 'config_default.feedUrl = process.env.FEED\nawait startLauncher(' },
    { name: 'a config with a computed feed', from: '"https://updates.example.com"', to: 'process.env.FEED' },
    { name: 'a feed that is not a URL', from: '"https://updates.example.com"', to: '"updates"' },
    { name: 'no trusted key', from: /"trustedKeys": \[[^\]]*\]/, to: '"trustedKeys": []' },
    { name: 'a key that is not Ed25519', from: syntheticDer('subject').toString('base64'), to: 'AAAA' },
  ])('refuses a launcher with $name, and quotes none of it', async ({ from, to }) => {
    expect(await launcherProblems(edit(from, to))).toEqual([expect.stringMatching(/^the update config is not (?:certain|readable)$/)])
  })
})
