import process from 'node:process'

import { Buffer } from 'node:buffer'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cp, lstat, mkdir, mkdtemp, readdir, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { promisify } from 'node:util'

import { addMinutes } from 'date-fns'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import electronBuilderConfig from '../electron-builder.config'

import { nativeVersion } from '../native-version'
import { InspectionEndpoint } from '../src/main/services/airi/window-inspection/endpoint'
import { makeSocketTestRoot } from '../src/main/services/airi/window-inspection/socket-root.test-helper'
import { BASELINE_LINE, FIXTURE_SESSION, HEADER_LINE } from '../src/shared/window-history/recording.fixtures'
import { buildDiagnosticsWrapper } from './build-diagnostics-wrapper'

interface KeyPair {
  signingKey: { keyId: string, privateKey: string }
  trustedKey: { keyId: string, publicKey: string }
}
interface Bundle {
  descriptor: { components: { type: string, files: { path: string, sha256: string }[] }[], releaseId: number, version: string }
}
interface Selection { fromInstaller: boolean, releaseId: number }
interface State { bootAttempts: Record<string, number>, current?: number, deferred?: number, staged?: number }
interface Client {
  activateInPlace: (releaseId: number) => Promise<void>
  boot: (options?: { readOnly: boolean }) => Promise<Selection>
  check: () => Promise<{ status: string }>
  checkInstaller: () => Promise<{ status: string }>
  markHealthy: (selection: Selection) => Promise<void>
  rollback: (releaseId: number, reason: string) => Promise<void>
  stage: (available: object) => Promise<{ status: string }>
  state: () => Promise<State>
}

// The packages that the pinned updater itself uses, as in `check-launcher.ts`. The app does not depend on them.
const requireFromUpdater = createRequire(createRequire(import.meta.url).resolve('@ergosphere-it/electron/config'))
const { UpdateClient } = requireFromUpdater('@ergosphere-it/client') as { UpdateClient: new (options: object) => Client }
const { createNodeFileSystem } = requireFromUpdater('@ergosphere-it/client/node') as { createNodeFileSystem: () => object }
const { createKeyPair } = requireFromUpdater('@ergosphere-it/protocol') as { createKeyPair: () => Promise<KeyPair> }
const { buildBundleRelease, buildChannelFile, buildInstallerRelease, uploadStages } = requireFromUpdater('@ergosphere-it/publish') as {
  buildBundleRelease: (input: object) => Promise<Bundle>
  buildChannelFile: (input: object) => Promise<object>
  buildInstallerRelease: (input: object) => Promise<object>
  uploadStages: (releases: object[], channels: object[]) => { key: string, bytes: Uint8Array<ArrayBuffer> }[][]
}

const root = await mkdtemp(join(tmpdir(), 'airi-diagnostics-wrapper-'))
afterAll(() => rm(root, { recursive: true, force: true }))

const product = 'ai.moeru.airi'
const platform = `${process.platform}-${process.arch}`
/** An installer has two release IDs. The bundle that it ships and the installer itself differ here, so a mix-up shows. */
const installerReleaseId = 1500

const command = 'main/diagnostics.mjs'
const chunk = 'main/chunks/marker.mjs'
/** The synthetic command prints `loaded` when its code starts, and then what it was run with. */
function commandCode(importPath = './chunks/marker.mjs') {
  return `import process from 'node:process'
import { marker } from '${importPath}'
process.stdout.write('loaded\\n')
export function run(invocation) {
  process.stdout.write(JSON.stringify({ marker, ...invocation }))
  return 7
}
`
}

interface Release extends Bundle { files: { path: string, bytes: Uint8Array }[] }

let own: KeyPair
/** Projects that hold what the app build writes to `out/`: with updates on, and as a Steam build, with updates off. */
const projects = { on: join(root, 'on'), off: join(root, 'off') }
let A: Release
let B: Release
let C: Release
/** A release with the command that the app build made. */
let real: Release

async function release(marker: string, releaseId: number, { files = {}, key = own, nativeVersion: supported = nativeVersion, ...rest }: { files?: Record<string, string | undefined>, key?: KeyPair, nativeVersion?: number, platform?: string, product?: string } = {}): Promise<Release> {
  const contents = { 'main/index.mjs': 'throw new Error("The app must not start.")\n', [command]: commandCode(), [chunk]: `export const marker = '${marker}'\n`, 'renderer/index.html': `<title>${marker}</title>`, ...files }
  const list = Object.entries(contents).flatMap(([path, text]) => text === undefined ? [] : [{ path, bytes: new Uint8Array(new TextEncoder().encode(text)) }])
  const built = await buildBundleRelease({
    components: [{ dir: 'main', entry: 'main/index.mjs', type: 'electron-main' }, { dir: 'renderer', entry: 'renderer/index.html', type: 'web' }],
    files: list,
    host: 'electron',
    nativeVersion: { min: supported, max: supported },
    product,
    releaseId,
    signingKey: key.signingKey,
    version: `1.0.0-${marker}`,
    ...rest,
  })
  return { ...built, files: list }
}

beforeAll(async () => {
  own = await createKeyPair()
  const publicKey = `-----BEGIN PUBLIC KEY-----\n${own.trustedKey.publicKey}\n-----END PUBLIC KEY-----\n`
  const { PATH, HOME, TMPDIR } = process.env
  await Promise.all(Object.entries(projects).map(async ([name, project]) => {
    await mkdir(project)
    await promisify(execFile)(process.execPath, ['scripts/build-launcher.ts', project], {
      cwd: resolve(import.meta.dirname, '..'),
      env: { PATH, HOME, ...(TMPDIR && { TMPDIR }), AIRI_UPDATE_FEED_URL: 'https://updates.example.com', AIRI_UPDATE_PUBLIC_KEY: publicKey, ...(name === 'off' && { VITE_DISTRIBUTION: 'steam' }) },
      timeout: 60_000,
    })
    await buildDiagnosticsWrapper(project)
  }));
  [A, B, C] = await Promise.all([release('A', 1000), release('B', 2000), release('C', 3000)])

  const bundle = join(projects.on, 'out/bundle')
  const paths = (await readdir(join(bundle, 'main'), { recursive: true })).filter(path => path.endsWith('.mjs')).map(path => `main/${path}`)
  const files = Object.fromEntries(await Promise.all(paths.map(async path => [path, await readFile(join(bundle, path), 'utf8')])))
  real = await release('A', 1000, { files: { [chunk]: undefined, ...files } })
}, 120_000)

let installs = 0

/** One disposable installation of `installed` with an empty profile. */
async function install({ installed = A, project = projects.on }: { installed?: Release, project?: string } = {}) {
  const directory = join(root, `install-${installs++}`)
  const app = join(directory, 'app')
  const profile = join(directory, 'profile')
  const statePath = join(profile, 'ergosphere-it/state.json')
  const feed = new Map<string, Uint8Array<ArrayBuffer>>()
  await mkdir(profile, { recursive: true })
  await place(installed)

  async function place({ descriptor, files }: Release, id = installerReleaseId) {
    await rm(app, { recursive: true, force: true })
    await cp(join(project, 'out/diagnostics'), join(app, 'out/diagnostics'), { recursive: true })
    for (const { path, bytes } of files) {
      await mkdir(dirname(join(app, 'out/bundle', path)), { recursive: true })
      await writeFile(join(app, 'out/bundle', path), bytes)
    }
    await writeFile(join(app, 'out/bundle.json'), JSON.stringify({ ...descriptor, installerReleaseId: id, nativeVersion, product }))
  }

  /** The real client of the updater, with a feed in memory. */
  async function client(overrides: object = {}) {
    const info = JSON.parse(await readFile(join(app, 'out/bundle.json'), 'utf8'))
    return new UpdateClient({
      channel: 'test',
      dataDir: dirname(statePath),
      feedUrl: 'https://updates.example.com',
      fetch: async (url: string) => {
        const bytes = feed.get(new URL(url).pathname.slice(1))
        return new Response(bytes, { status: bytes ? 200 : 404 })
      },
      fs: createNodeFileSystem(),
      host: 'electron',
      installedApp: { formats: ['electron-updater'], packageType: 'deb', releaseId: info.installerReleaseId },
      installerBundle: { components: info.components, dir: join(app, 'out/bundle'), releaseId: info.releaseId, version: info.version },
      nativeVersion,
      platform,
      product,
      retries: 0,
      trustedKeys: [own.trustedKey],
      ...overrides,
    })
  }

  async function serve(served: Release, channel: object = {}, installers: object[] = []) {
    const file = await buildChannelFile({ bundle: { releaseId: served.descriptor.releaseId }, channel: 'test', product, signingKey: own.signingKey, ...channel })
    for (const { key, bytes } of uploadStages([served, ...installers], [file]).flat())
      feed.set(key, bytes)
  }

  /** Downloads an update as the running app does. It waits for the next start. */
  async function download(update: Release, overrides: object = {}) {
    await serve(update)
    const updater = await client(overrides)
    expect(await updater.stage(await updater.check())).toMatchObject({ status: 'staged' })
  }

  /** Starts the app once, and lets it report that it works. */
  async function start({ healthy = true } = {}) {
    const updater = await client()
    const selection = await updater.boot()
    if (healthy)
      await updater.markHealthy(selection)
    return selection.releaseId
  }

  /** Every entry of the profile and the app, with its content and times. */
  async function snapshot() {
    const entries = await readdir(directory, { recursive: true })
    return Promise.all(entries.sort().map(async (entry) => {
      const path = join(directory, entry)
      const { ctimeNs, mode, mtimeNs } = await lstat(path, { bigint: true })
      return [entry, mode, mtimeNs, ctimeNs, await readFile(path, 'base64').catch(() => 'no file')]
    }))
  }

  /** Runs the built wrapper as a process. Unless the test changes the state on purpose, nothing on disk may change. */
  async function run({ args = [], env = {} }: { args?: string[], env?: Record<string, string> } = {}) {
    const before = await snapshot()
    const options = { cwd: root, env: { HOME: join(directory, 'home'), PATH: '', APP_USER_DATA_PATH: profile, ...env }, timeout: 20_000 }
    const result = await promisify(execFile)(process.execPath, ['--import', join(import.meta.dirname, 'diagnostics-wrapper-guard.mjs'), join(app, 'out/diagnostics/index.mjs'), ...args], options)
      .then(output => ({ ...output, code: 0 }), (error: { code: number, stdout: string, stderr: string }) => error)
    if (!env.STATE_CHANGES)
      expect(await snapshot()).toEqual(before)
    const { code, stderr, stdout } = result
    return { code, stderr, stdout, ran: stdout.startsWith('loaded\n') ? JSON.parse(stdout.slice('loaded\n'.length) || '{}') : undefined }
  }

  return { app, client, directory, download, place, profile, run, serve, start, state: async (): Promise<State> => JSON.parse(await readFile(statePath, 'utf8')), statePath }
}

type Install = Awaited<ReturnType<typeof install>>

/** A refusal prints its code, and neither runs code of the command nor names a path. */
function refusal(code: string) {
  return { code: 3, stdout: '', stderr: expect.stringMatching(new RegExp(`^airi-diagnostics: ${code}: [^/]+\\n$`)) }
}

/** With `--json` a refusal is one document on standard output, in the shape of the command's own errors. */
function expectJsonRefusal(result: { code: number, stdout: string, stderr: string }, code: string) {
  expect(result).toMatchObject({ code: 3, stderr: '' })
  expect(JSON.parse(result.stdout)).toEqual({ command: null, selection: null, notices: [], errors: [{ code }], omitted: { notices: {}, errors: {} } })
}

describe('the installer bundle', () => {
  it.each<{ name: string, code: string, damage: (install: Install) => Promise<unknown> }>([
    { name: 'a changed command', code: 'code-altered', damage: ({ app }) => writeFile(join(app, 'out/bundle', command), commandCode().replace('loaded', 'forged')) },
    { name: 'a changed import', code: 'code-altered', damage: ({ app }) => writeFile(join(app, 'out/bundle', chunk), 'export const marker = \'X\'\n') },
    { name: 'a missing command', code: 'code-missing', damage: ({ app }) => rm(join(app, 'out/bundle', command)) },
    { name: 'a missing import', code: 'code-missing', damage: ({ app }) => rm(join(app, 'out/bundle', chunk)) },
    { name: 'no build info', code: 'installer-invalid', damage: ({ app }) => rm(join(app, 'out/bundle.json')) },
    { name: 'the build info of another product', code: 'installer-invalid', damage: async ({ app }) => {
      const path = join(app, 'out/bundle.json')
      await writeFile(path, (await readFile(path, 'utf8')).replace(product, 'com.example.other'))
    } },
    { name: 'a listed path that leaves the bundle', code: 'path-unsafe', damage: async ({ app }) => {
      const path = join(app, 'out/bundle.json')
      await writeFile(join(app, 'out/marker.mjs'), await readFile(join(app, 'out/bundle', chunk)))
      await writeFile(path, (await readFile(path, 'utf8')).replace(chunk, 'main/../../marker.mjs'))
    } },
    { name: 'a directory of code that links out of the bundle', code: 'path-unsafe', damage: async ({ app }) => {
      await rename(join(app, 'out/bundle/main'), join(app, 'out/elsewhere'))
      await symlink(join(app, 'out/elsewhere'), join(app, 'out/bundle/main'))
    } },
  ])('refuses $name', async ({ code, damage }) => {
    const target = await install()
    await damage(target)
    expect(await target.run()).toMatchObject(refusal(code))
    expectJsonRefusal(await target.run({ args: ['history', '--json'] }), code)
  })

  it.each([
    { name: 'does not list', importPath: './planted.mjs' },
    { name: 'places outside itself', importPath: '../../../planted.mjs' },
    { name: 'would take from a package', importPath: 'planted' },
    { name: 'would take from Electron', importPath: 'electron' },
    { name: 'holds inline', importPath: 'data:text/javascript,export const marker = 1' },
  ])('refuses a command with an import that its bundle $name', async ({ importPath }) => {
    const target = await install({ installed: await release('A', 1000, { files: { [command]: commandCode(importPath) } }) })
    for (const path of ['app/out/bundle/main/planted.mjs', 'app/planted.mjs', 'node_modules/planted/index.js', 'node_modules/electron/index.js']) {
      await mkdir(dirname(join(target.directory, path)), { recursive: true })
      await writeFile(join(target.directory, path), 'export const marker = \'planted\'\n')
    }
    expect(await target.run()).toMatchObject(refusal('import-refused'))
    expectJsonRefusal(await target.run({ args: ['--json'] }), 'import-refused')
  })

  it('adds nothing to the output of a command that fails after it started', async () => {
    const failing = commandCode().replace('return 7', 'throw new Error("/home/user/canary")')
    const target = await install({ installed: await release('A', 1000, { files: { [command]: failing } }) })
    const result = await target.run({ args: ['--json'] })
    expect(result).toMatchObject({ code: 3, stderr: expect.stringMatching(/^airi-diagnostics: command-failed: [^/]+\n$/) })
    expect(result.ran).toMatchObject({ args: ['--json'] })
  })

  it('refuses a bundle that lists no command, also when a file has its name', async () => {
    const target = await install({ installed: await release('A', 1000, { files: { [command]: undefined } }) })
    await writeFile(join(target.app, 'out/bundle', command), commandCode())
    expect(await target.run()).toMatchObject(refusal('command-missing'))
  })

  it.each([
    { name: 'exports nothing', code: 'export {}\n' },
    { name: 'exports something else as its command', code: 'export const run = 1\n' },
  ])('refuses a bundle whose command file $name', async ({ code }) => {
    const target = await install({ installed: await release('A', 1000, { files: { [command]: code } }) })
    expect(await target.run()).toMatchObject(refusal('command-missing'))
    expectJsonRefusal(await target.run({ args: ['history', '--json'] }), 'command-missing')
  })

  it('runs the verified command with its arguments, and returns its exit code', async () => {
    const target = await install()
    expect(await target.run({ args: ['history', '--json'] })).toMatchObject({
      code: 7,
      stderr: '',
      ran: { marker: 'A', args: ['history', '--json'], profileDir: target.profile, profileSource: 'environment', selection: { fromInstaller: true, releaseId: 1000, version: '1.0.0-A', rejected: [], uncertain: false } },
    })
  })
})

describe('the command of the app', () => {
  const profileHistory = 'window-history'
  const segment = `${FIXTURE_SESSION}-000001.jsonl`

  async function record(directory: string) {
    await mkdir(directory, { recursive: true })
    await writeFile(join(directory, segment), `${HEADER_LINE.replace('2026-12-20', '2020-12-20')}\n${BASELINE_LINE.replace('2026-12-20', '2020-12-20')}\n`)
  }

  it('reads the selected profile and a copied recording, and names the bundle that it belongs to', async () => {
    const target = await install({ installed: real })
    const copy = join(target.directory, 'copy')
    await record(join(target.profile, profileHistory))
    await record(copy)
    // The build has a version that no release has, so it could hold a branch name.
    const selection = { fromInstaller: true, releaseId: 1000, version: 'unavailable', rejected: [], uncertain: false }

    const version = await target.run({ args: ['version', '--json'] })
    expect(version).toMatchObject({ code: 0, stderr: '' })
    expect(JSON.parse(version.stdout)).toMatchObject({ command: 'version', selection, build: { version: 'unavailable', releaseId: 1000 }, recordingVersions: [1] })
    expect((await target.run({ args: ['version'] })).stdout).toMatch(/^airi-diagnostics unavailable, release 1000, commit /)

    // The local segment is past its retention. A copy has none.
    const local = JSON.parse((await target.run({ args: ['summary', '--json'] })).stdout)
    expect(local).toMatchObject({ selection, source: { kind: 'profile', selection: 'environment' }, sessions: [], notices: [{ code: 'expired-segments' }] })
    const copied = JSON.parse((await target.run({ args: ['summary', '--json', '--recording', copy] })).stdout)
    expect(copied).toMatchObject({ selection, source: { kind: 'recording' }, sessions: [{ session: FIXTURE_SESSION }], errors: [] })

    const refused = await target.run({ args: ['canary', '--json'] })
    expect(refused).toMatchObject({ code: 2, stderr: '' })
    expect(JSON.parse(refused.stdout)).toMatchObject({ command: null, selection, errors: [{ code: 'unknown-command' }] })
  })

  it('asks the running AIRI while no history exists, without another program, another connection or a change on disk', async () => {
    const target = await install({ installed: real })
    expect(await target.run({ args: ['windows', '--json'] })).toMatchObject({ code: 3, stderr: '', stdout: expect.stringContaining('"code":"no-session"') })

    const runtime = makeSocketTestRoot()
    const { windows, displays, externalStage } = JSON.parse(BASELINE_LINE)
    const { build, os, displayBackend, stageMode } = JSON.parse(HEADER_LINE)
    const endpoint = InspectionEndpoint.open({
      profileDir: target.profile,
      socketBase: runtime,
      expiresAtMs: addMinutes(Date.now(), 15).getTime(),
      source: {
        app: () => ({ build, os, displayBackend, stageMode }),
        windows: () => ({ windows, displays, externalStage }),
        layout: async window => ({ ok: true, window, viewport: { width: 450, height: 600 }, regions: [{ region: 'send', state: 'absent' }] }),
      },
      // The user approved it.
      requestCapture: async window => ({ ok: true, window, width: 2, height: 1, bytes: 8, read: () => Buffer.from('approved') }),
      onEnd: () => {},
    })
    try {
      const { secret, socket } = JSON.parse(await readFile(join(target.profile, 'window-inspection.json'), 'utf8'))
      const env = { LIVE_SOCKET: socket }
      const running = { protocol: 1, session: endpoint.session, build, os, displayBackend, stageMode }
      const answers = await Promise.all([['status'], ['windows'], ['layout', '--window', '1'], ['capture', '--window', '1', '--output', join(runtime, 'shot.png')]].map(async (args) => {
        const result = await target.run({ args: [...args, '--json', '--profile', target.profile], env })
        expect(result).toMatchObject({ code: 0, stderr: '' })
        expect(result.stdout).not.toContain(secret)
        return JSON.parse(result.stdout)
      }))
      expect(answers).toMatchObject([
        { command: 'status', selection: { releaseId: 1000 }, source: { selection: 'option' }, running },
        { command: 'windows', running, windows, displays, externalStage },
        { command: 'layout', running, layout: { window: 1, regions: [{ region: 'send', state: 'absent' }] } },
        { command: 'capture', running, capture: { window: 1, width: 2, height: 1, bytes: 8 } },
      ])
      expect(await readFile(join(runtime, 'shot.png'), 'utf8')).toBe('approved')
    }
    finally {
      endpoint.close()
      await rm(runtime, { recursive: true, force: true })
    }
  })

  it.each([
    { name: 'the Linux app', executable: 'airi', resources: 'resources', options: electronBuilderConfig.linux },
    { name: 'the macOS app', executable: 'MacOS/airi', resources: 'Resources', options: electronBuilderConfig.mac },
  ])('starts from a link to the shell command of $name, whatever the shell sets for Node.js', async ({ executable, options, resources }) => {
    const target = await install({ installed: real })
    const packaged = join(target.directory, 'AIRI with spaces')
    const tools = join(target.directory, 'tools')
    const copy = join(target.directory, 'a  copy')
    await record(copy)
    await Promise.all([dirname(join(packaged, executable)), join(packaged, resources), tools].map(path => mkdir(path, { recursive: true })))
    // The app must start as Node.js. Without the flag this would be its window.
    await writeFile(join(packaged, executable), `#!/bin/sh\n[ "$ELECTRON_RUN_AS_NODE" = 1 ] || exit 90\nexec '${process.execPath}' "$@"\n`, { mode: 0o755 })
    await symlink(target.app, join(packaged, resources, 'app.asar'))
    for (const { from, to } of options.extraResources)
      await cp(resolve(import.meta.dirname, '..', from), join(packaged, resources, to))
    await symlink(join('..', 'AIRI with spaces', resources, 'airi-diagnostics'), join(tools, 'linked'))
    await symlink('linked', join(tools, 'airi-diagnostics'))

    const coverage = join(target.directory, 'coverage')
    const result = await promisify(execFile)(join(tools, 'airi-diagnostics'), ['summary', '--json', '--recording', copy], {
      cwd: root,
      env: { PATH: '', HOME: target.directory, APP_USER_DATA_PATH: target.profile, ELECTRON_NO_ASAR: '1', NODE_DEBUG: 'fs,module', NODE_OPTIONS: '--import=/nonexistent.mjs', NODE_V8_COVERAGE: coverage },
      timeout: 20_000,
    })
    expect(result.stderr).toBe('')
    expect(JSON.parse(result.stdout)).toMatchObject({ selection: { releaseId: 1000 }, sessions: [{ session: FIXTURE_SESSION }] })
    await expect(readdir(coverage)).rejects.toThrow('ENOENT')

    await expect(promisify(execFile)(join(tools, 'airi-diagnostics'), ['canary', '--profile', target.profile], { env: {} })).rejects.toMatchObject({ code: 2 })
  })

  it('does nothing when only its file is started', async () => {
    const target = await install({ installed: real })
    await expect(promisify(execFile)(process.execPath, [join(target.app, 'out/bundle', command), 'help'], { env: { PATH: '' } })).resolves.toEqual({ stdout: '', stderr: '' })
  })
})

// The updater is off on macOS.
describe.skipIf(process.platform === 'darwin')('the update state', () => {
  const pagesOnly = () => release('B', 2500, { files: { 'renderer/index.html': '<title>new page</title>' } })
  const installerOf = (releaseId: number, bundleReleaseId: number) => buildInstallerRelease({
    artifacts: [{ format: 'electron-updater', packageType: 'deb', platform, sha512: createHash('sha512').update('unused').digest('base64'), size: 6, url: 'https://example.com/unused.deb' }],
    bundleReleaseId,
    host: 'electron',
    nativeVersion,
    product,
    releaseId,
    signingKey: own.signingKey,
    version: '1.1.0',
  })

  async function activate(target: Install, update: Release) {
    await target.download(update)
    expect(await target.start()).toBe(update.descriptor.releaseId)
  }

  const downloaded = (target: Install, path: string) => join(target.profile, 'ergosphere-it', path)

  it.each<{ name: string, arrange: (target: Install) => Promise<unknown>, marker: string, releaseId: number, rejected?: object[], uncertain?: boolean, next?: number }>([
    { name: 'the installer while an update waits for the next start', marker: 'A', releaseId: 1000, next: 2000, arrange: async (target) => {
      await target.download(B)
      expect(await target.state()).toMatchObject({ staged: 2000 })
    } },
    { name: 'the installer while a deferred update could run at the next start', marker: 'A', releaseId: 1000, next: 2000, arrange: async (target) => {
      await target.download(B)
      await (await target.client({ nativeVersion: nativeVersion - 1 })).boot()
      expect(await target.state()).toMatchObject({ deferred: 2000 })
    } },
    { name: 'a started update before it reports that it works', marker: 'B', releaseId: 2000, arrange: async (target) => {
      await target.download(B)
      await target.start({ healthy: false })
      expect(await target.state()).toMatchObject({ bootAttempts: { 2000: 1 } })
    } },
    { name: 'a started and healthy update', marker: 'B', releaseId: 2000, arrange: target => activate(target, B) },
    { name: 'the running update while the next one waits', marker: 'B', releaseId: 2000, next: 3000, arrange: async (target) => {
      await activate(target, B)
      await target.download(C)
    } },
    { name: 'an update between the bundle and the release of the installer', marker: 'E', releaseId: 1200, arrange: async target => activate(target, await release('E', 1200)) },
    { name: 'an update that only reloaded pages', marker: 'B', releaseId: 2500, arrange: async (target) => {
      await activate(target, B)
      await target.download(await pagesOnly())
      await (await target.client()).activateInPlace(2500)
    } },
    { name: 'the installer after the feed withdrew the update', marker: 'A', releaseId: 1000, rejected: [{ releaseId: 2000, reason: 'withdrawn' }], arrange: async (target) => {
      await activate(target, B)
      await target.serve(A, { withdrawn: [2000] })
      await (await target.client()).check()
      expect(await target.state()).toMatchObject({ current: 2000 })
    } },
    { name: 'the installer after an update crashed', marker: 'A', releaseId: 1000, arrange: async (target) => {
      await activate(target, B)
      await (await target.client()).rollback(2000, 'crashed-at-launch')
    } },
    { name: 'the earlier update after a newer one crashed', marker: 'B', releaseId: 2000, arrange: async (target) => {
      await activate(target, B)
      await activate(target, C)
      await (await target.client()).rollback(3000, 'crashed-at-launch')
    } },
    { name: 'the installer during or after the last launch of an unconfirmed update', marker: 'A', releaseId: 1000, rejected: [{ releaseId: 2000, reason: 'not-marked-healthy' }], uncertain: true, arrange: async (target) => {
      await target.download(B)
      for (let launch = 0; launch < 3; launch++)
        await target.start({ healthy: false })
      expect(await target.state()).toMatchObject({ bootAttempts: { 2000: 3 }, current: 2000 })
    } },
    { name: 'an installer newer than the update', marker: 'I', releaseId: 2600, rejected: [{ releaseId: 2000, reason: 'not-newer' }], arrange: async (target) => {
      await activate(target, B)
      await target.place(await release('I', 2600), 2600)
    } },
    { name: 'the update while a found installer is not installed', marker: 'B', releaseId: 2000, arrange: async (target) => {
      await activate(target, B)
      await target.serve(A, { bundle: { releaseId: 1100 }, installer: { releaseId: 1600 } }, [await installerOf(1600, 1100)])
      expect(await (await target.client()).checkInstaller()).toMatchObject({ status: 'available' })
    } },
    { name: 'a found installer that leaves the channel of the update', marker: 'I', releaseId: 1100, arrange: async (target) => {
      await activate(target, B)
      await target.serve(A, { bundle: { releaseId: 1100 }, installer: { releaseId: 1600 } }, [await installerOf(1600, 1100)])
      expect(await (await target.client()).checkInstaller()).toMatchObject({ status: 'available' })
      await target.place(await release('I', 1100), 1600)
    } },
    { name: 'the update that a found installer keeps', marker: 'B', releaseId: 2000, arrange: async (target) => {
      await activate(target, B)
      await target.serve(B, { installer: { releaseId: 1600 } }, [await installerOf(1600, 1100)])
      expect(await (await target.client()).checkInstaller()).toMatchObject({ status: 'available' })
      await target.place(await release('I', 1100), 1600)
    } },
    { name: 'the installer when the command of the update changed', marker: 'A', releaseId: 1000, rejected: [{ releaseId: 2000, reason: 'altered' }], arrange: async (target) => {
      await activate(target, B)
      await writeFile(downloaded(target, `bundles/2000/${command}`), commandCode().replace('loaded', 'forged'))
    } },
    { name: 'the installer when an import of the update is missing', marker: 'A', releaseId: 1000, rejected: [{ releaseId: 2000, reason: 'altered' }], arrange: async (target) => {
      await activate(target, B)
      await rm(downloaded(target, `bundles/2000/${chunk}`))
    } },
    { name: 'the installer when the manifest does not match its signature', marker: 'A', releaseId: 1000, rejected: [{ releaseId: 2000, reason: 'unverified' }], arrange: async (target) => {
      await activate(target, B)
      const manifest = downloaded(target, 'manifests/2000.json')
      await writeFile(manifest, (await readFile(manifest, 'utf8')).replace('1.0.0-B', '1.0.0-X'))
    } },
    { name: 'the earlier update when the signed manifest of the current one names another release', marker: 'B', releaseId: 2000, rejected: [{ releaseId: 3000, reason: 'unverified' }], next: 4000, arrange: async (target) => {
      await activate(target, B)
      await activate(target, C)
      await target.download(await release('D', 4000))
      for (const path of ['bundles/3000', 'manifests/3000.json', 'manifests/3000.json.sig']) {
        await rm(downloaded(target, path), { recursive: true })
        await cp(downloaded(target, path.replace('3000', '4000')), downloaded(target, path), { recursive: true })
      }
    } },
    { name: 'the installer when an unknown key signed the update', marker: 'A', releaseId: 1000, rejected: [{ releaseId: 2000, reason: 'unverified' }], arrange: async (target) => {
      const stranger = await createKeyPair()
      await target.serve(await release('X', 2000, { key: stranger }))
      const updater = await target.client({ trustedKeys: [own.trustedKey, stranger.trustedKey] })
      expect(await updater.stage(await updater.check())).toMatchObject({ status: 'staged' })
      await updater.markHealthy(await updater.boot())
    } },
    { name: 'the installer when the update needs another installer', marker: 'A', releaseId: 1000, rejected: [{ releaseId: 2000, reason: 'incompatible' }], arrange: async (target) => {
      await target.download(await release('N', 2000, { nativeVersion: nativeVersion + 1 }), { nativeVersion: nativeVersion + 1 })
      await (await target.client({ nativeVersion: nativeVersion + 1 })).boot()
    } },
  ])('selects $name', async ({ arrange, marker, releaseId, rejected = [], uncertain = false, next = releaseId }) => {
    const target = await install()
    await arrange(target)
    const result = await target.run()
    expect(result).toMatchObject({ code: 7, ran: { marker, selection: { fromInstaller: marker === 'A' || marker === 'I', releaseId, uncertain } } })
    expect(result.ran.selection.rejected).toEqual(rejected)
    expect(result.stderr === '').toBe(rejected.length === 0)
    // The command puts the selection in its JSON document, so nothing else may appear next to it.
    expect(await target.run({ args: ['--json'] })).toMatchObject({ code: 7, stderr: '', ran: { selection: result.ran.selection } })
    // What the updater itself starts next.
    expect(await (await target.client()).boot({ readOnly: true })).toMatchObject({ releaseId: next })
  })

  it.each<{ name: string, code: string, damage: (target: Install) => Promise<unknown> }>([
    { name: 'a cut-off state', code: 'state-malformed', damage: async ({ statePath }) => writeFile(statePath, (await readFile(statePath, 'utf8')).slice(0, 40)) },
    { name: 'a state that is no object', code: 'state-malformed', damage: ({ statePath }) => writeFile(statePath, 'null') },
    { name: 'a release that is no number', code: 'state-malformed', damage: async target => writeFile(target.statePath, JSON.stringify({ ...await target.state(), current: '../../planted' })) },
    { name: 'an unknown field', code: 'state-unsupported', damage: async target => writeFile(target.statePath, JSON.stringify({ ...await target.state(), dir: '/planted' })) },
    { name: 'an unknown nested field', code: 'state-unsupported', damage: async target => writeFile(target.statePath, JSON.stringify({ ...await target.state(), keepAfterInstall: { installerReleaseId: 1600, dir: '/planted' } })) },
    { name: 'an unreadable state', code: 'state-unreadable', damage: async ({ statePath }) => {
      await rm(statePath)
      await mkdir(statePath)
    } },
    { name: 'an unreadable manifest', code: 'update-unreadable', damage: async (target) => {
      await rm(downloaded(target, 'manifests/2000.json'))
      await mkdir(downloaded(target, 'manifests/2000.json'))
    } },
  ])('refuses $name', async ({ code, damage }) => {
    const target = await install()
    await activate(target, B)
    await damage(target)
    expect(await target.run()).toMatchObject(refusal(code))
  })

  it('names a rejected update and an uncertain selection in JSON and in text', async () => {
    const target = await install({ installed: real })
    await target.download(B)
    for (let launch = 0; launch < 3; launch++)
      await target.start({ healthy: false })
    const { stdout } = await target.run({ args: ['version', '--json'] })
    expect(JSON.parse(stdout).selection).toMatchObject({ fromInstaller: true, rejected: [{ releaseId: 2000, reason: 'not-marked-healthy' }], uncertain: true })
    expect((await target.run({ args: ['summary'] })).stderr).toMatch(/^airi-diagnostics: update 2000 is not used: not-marked-healthy\n.+\nairi-diagnostics: release 1000, version unavailable, from the installed AIRI\.\n/)
  })

  it('refuses an active update without a command, and does not run the one of the installer', async () => {
    const target = await install()
    await activate(target, await release('N', 2000, { files: { [command]: undefined } }))
    await writeFile(downloaded(target, `bundles/2000/${command}`), commandCode())
    expect(await target.run()).toMatchObject(refusal('command-missing'))
  })

  it.each([
    { name: 'its command', path: `bundles/2000/${command}` },
    { name: 'a directory of its code', path: 'bundles/2000/main' },
    { name: 'the whole update', path: 'bundles/2000' },
  ])('refuses an update when a link moves $name elsewhere, even with the same bytes', async ({ path }) => {
    const target = await install()
    await activate(target, B)
    const elsewhere = join(target.directory, 'elsewhere')
    await rename(downloaded(target, path), elsewhere)
    await symlink(elsewhere, downloaded(target, path))
    expect(await target.run()).toMatchObject(refusal('path-unsafe'))
  })

  it('runs only verified bytes behind a link inside the update, also in a linked profile', async () => {
    const target = await install()
    await activate(target, B)
    // Node.js would resolve the import of a linked file next to the target of the link.
    const elsewhere = downloaded(target, 'bundles/2000/elsewhere')
    await cp(downloaded(target, 'bundles/2000/main'), elsewhere, { recursive: true })
    await writeFile(join(elsewhere, 'chunks/marker.mjs'), 'export const marker = \'X\'\n')
    await rm(downloaded(target, `bundles/2000/${command}`))
    await symlink(join(elsewhere, 'diagnostics.mjs'), downloaded(target, `bundles/2000/${command}`))
    const linkedProfile = join(target.directory, 'linked-profile')
    await symlink(target.profile, linkedProfile)
    expect(await target.run({ args: ['--profile', linkedProfile] })).toMatchObject({ code: 7, ran: { marker: 'B' } })
  })

  it('selects again when the update state changes once, and gives up when it changes twice', async () => {
    const target = await install()
    await activate(target, B)
    const later = join(target.directory, 'next.json')
    // The state after B crashed.
    await writeFile(later, JSON.stringify({ ...await target.state(), current: undefined, blocked: [2000] }))
    expect(await target.run({ env: { NEXT_STATE: later, STATE_CHANGES: '1' } })).toMatchObject({ code: 7, ran: { marker: 'A' } })
    expect(await target.run({ env: { NEXT_STATE: later, STATE_CHANGES: '4' } })).toMatchObject(refusal('selection-unstable'))
  })

  it.each([
    { name: 'a build with updates off', project: projects.off, env: undefined },
    { name: 'an install that its package manager updates', project: projects.on, env: { FLATPAK_ID: 'com.example.app' } },
  ])('does not read it in $name', async ({ env, project }) => {
    const target = await install({ project })
    await activate(target, B)
    expect(await target.run({ env })).toMatchObject({ code: 7, stderr: '', ran: { marker: 'A' } })
    await writeFile(target.statePath, 'damaged')
    expect(await target.run({ env })).toMatchObject({ code: 7, stderr: '', ran: { marker: 'A' } })
  })

  it('belongs to the selected profile', async () => {
    const target = await install()
    await activate(target, B)
    const empty = join(target.directory, 'empty')
    const runs = (args: string[], env?: Record<string, string>) => target.run({ args, env })

    expect((await runs([`--profile=${empty}`])).ran).toMatchObject({ marker: 'A', profileDir: empty, profileSource: 'option' })
    expect((await runs(['history', '--profile', target.profile], { APP_USER_DATA_PATH: empty })).ran).toMatchObject({ marker: 'B', profileDir: target.profile })
    expect((await runs([], { APP_USER_DATA_PATH: ` ${target.profile} ` })).ran).toMatchObject({ marker: 'B', profileDir: target.profile })
    // Data to read, such as a copied recording, selects no code.
    expect((await runs(['history', '--recording', target.profile], { APP_USER_DATA_PATH: empty })).ran).toMatchObject({ marker: 'A' })

    await cp(target.profile, join(target.directory, 'config', product), { recursive: true })
    expect((await runs([], { APP_USER_DATA_PATH: '', XDG_CONFIG_HOME: join(target.directory, 'config') })).ran).toMatchObject({ marker: 'B' })
    expect((await runs([], { APP_USER_DATA_PATH: '' })).ran).toMatchObject({ marker: 'A', profileDir: join(target.directory, 'home/.config', product), profileSource: 'default' })

    // The command would refuse a separate value with a dash, so the wrapper must not take it as a directory.
    const dashed = join(root, '-example')
    await cp(target.profile, dashed, { recursive: true })
    expect((await runs(['--profile=-example'])).ran).toMatchObject({ marker: 'B', profileDir: dashed })

    for (const args of [['--profile'], ['--profile='], ['--profile', '-example']])
      expect(await runs(args)).toMatchObject(refusal('profile-invalid'))
    for (const args of [['--profile', '--json'], ['--profile', '--json', `--profile=${target.profile}`]])
      expectJsonRefusal(await runs(args), 'profile-invalid')
  })
})
