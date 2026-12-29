import type { BootSelection, InstallerBundle, UpdateFileSystem } from 'virtual:airi-diagnostics/updater'

import type { BundleRejection, CommandSelection } from '../shared/diagnostics-command'
import type { VerifiedModules } from './verified-modules'

import process from 'node:process'

import { readFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'

import settings from 'virtual:airi-diagnostics/settings'

import { array, integer, literal, minLength, minValue, number, object, optional, parse, pipe, string } from 'valibot'
import { createNodeFileSystem, UpdateClient } from 'virtual:airi-diagnostics/updater'

import { isUpdaterDisabled } from '../shared/update-source'
import { Refusal } from './refusal'
import { readVerifiedModules } from './verified-modules'

const releaseIdSchema = pipe(number(), integer(), minValue(1))
/** `out/bundle.json`, which the app build writes. `releaseId` names the bundle, `installerReleaseId` the installer. */
const installerSchema = object({
  components: array(object({
    entry: optional(string()),
    files: array(object({ path: string(), sha256: string(), size: number() })),
    type: string(),
  })),
  installerReleaseId: releaseIdSchema,
  nativeVersion: literal(settings.nativeVersion),
  product: literal(settings.product),
  releaseId: releaseIdSchema,
  version: pipe(string(), minLength(1)),
})

export interface SelectedCommand {
  dir: string
  modules: VerifiedModules
  selection: CommandSelection
}

interface Installer extends InstallerBundle {
  installerReleaseId: number
}

/**
 * Chooses the bundle whose diagnostic command runs, and verifies its code. It writes nothing.
 *
 * With updates on, that is the bundle that the updater runs in this profile. An update that waits for the next start
 * does not count yet, and one that failed no longer does. With updates off, the update state is not even read.
 */
export async function selectCommand(outDir: string, profileDir: string): Promise<SelectedCommand> {
  const installer = await readInstaller(outDir)
  if (isUpdaterDisabled(settings.disabled, process))
    return verifySelection({ ...installer, fromInstaller: true, rejected: [] }, false)

  const dataDir = join(profileDir, 'ergosphere-it')
  const statePath = join(dataDir, 'state.json')
  // An update can activate, roll back, or lose its files during the checks. Then the first answer, or refusal, is void.
  for (let attempt = 0; attempt < 2; attempt++) {
    const before = await readState(statePath)
    const [result] = await Promise.allSettled([selectFromState(before, { dataDir, installer, statePath })])
    const after = await readState(statePath)
    if (!isDeepStrictEqual(before, after))
      continue
    if (result.status === 'rejected')
      throw result.reason
    return result.value
  }
  throw new Refusal('selection-unstable')
}

/** Returns nothing when this profile has no update state, as before the first start of the app. */
async function readState(path: string): Promise<Uint8Array<ArrayBuffer> | undefined> {
  try {
    return new Uint8Array(await readFile(path))
  }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT')
      return undefined
    throw new Refusal('state-unreadable')
  }
}

async function selectFromState(
  bytes: Uint8Array<ArrayBuffer> | undefined,
  { dataDir, installer, statePath }: { dataDir: string, installer: Installer, statePath: string },
): Promise<SelectedCommand> {
  if (!bytes)
    return verifySelection({ ...installer, fromInstaller: true, rejected: [] }, false)

  const createClient = (state: Uint8Array<ArrayBuffer>) => new UpdateClient({
    channel: 'unused',
    dataDir,
    feedUrl: 'https://updates.invalid',
    fetch: () => Promise.reject(new Error('A lookup has no network.')),
    fs: readOnlyFileSystem({ manifestsDir: join(dataDir, 'manifests'), state, statePath }),
    host: 'electron',
    // The client compares the release of the installer with the one in `keepAfterInstall`. It needs no format for that.
    installedApp: settings.installers.linux === false ? undefined : { formats: [], releaseId: installer.installerReleaseId },
    installerBundle: installer,
    maxBootAttempts: settings.maxLaunchAttempts,
    nativeVersion: settings.nativeVersion,
    platform: `${process.platform}-${process.arch}`,
    product: settings.product,
    trustedKeys: settings.trustedKeys,
  })

  const state = await parseState(bytes, createClient(bytes))
  // The client would start these next. The app has not started them yet.
  const { deferred: _deferred, staged: _staged, ...active } = state
  const selected = await createClient(new TextEncoder().encode(JSON.stringify(active))).boot({ readOnly: true })
  // The client then falls back to the installer, although the bundle may be intact.
  if (selected.rejected.some(({ problem }) => problem.startsWith('the update state is unavailable')))
    throw new Refusal('update-unreadable')

  const currentRejected = selected.rejected.some(({ releaseId }) => releaseId === state.current)
  return verifySelection(selected, currentRejected && (state.bootAttempts[String(state.current)] ?? 0) >= settings.maxLaunchAttempts)
}

/** The fields that the wrapper itself reads. The client checks the rest. */
interface UpdateState {
  bootAttempts: Record<string, number>
  current?: number
  deferred?: number
  installId: string
  staged?: number
}

/**
 * Accepts a state only when the client reads exactly what the file says. The client itself replaces a damaged state
 * with a fresh one, which has another install ID, and drops fields that it does not know.
 */
async function parseState(bytes: Uint8Array, client: UpdateClient): Promise<UpdateState> {
  let raw: unknown
  try {
    raw = JSON.parse(new TextDecoder().decode(bytes))
  }
  catch {
    throw new Refusal('state-malformed')
  }
  const state = await client.state() as UpdateState
  if (typeof raw !== 'object' || raw === null || (raw as Partial<UpdateState>).installId !== state.installId)
    throw new Refusal('state-malformed')
  if (!isDeepStrictEqual(raw, state))
    throw new Refusal('state-unsupported')
  return state
}

/**
 * The file system of the client, with the given state and without its writes.
 *
 * It hides a manifest that names another release than its file name. The client looks up health by the file name but
 * withdrawal by the signed release ID, and does not compare the two. It rejects a hidden manifest and tries the next
 * bundle. The check runs on the bytes that the client gets, so the file cannot change in between.
 */
function readOnlyFileSystem({ manifestsDir, state, statePath }: { manifestsDir: string, state: Uint8Array<ArrayBuffer>, statePath: string }): UpdateFileSystem {
  const fs = createNodeFileSystem()
  const refuse = () => Promise.reject(new Error('A lookup writes nothing.'))
  return {
    ...fs,
    readFile: async (path) => {
      if (path === statePath)
        return state
      const bytes = await fs.readFile(path)
      const isManifest = dirname(path) === manifestsDir && path.endsWith('.json')
      return bytes && isManifest && !namesRelease(bytes, basename(path, '.json')) ? undefined : bytes
    },
    appendFile: refuse,
    copyFile: refuse,
    mkdir: refuse,
    remove: refuse,
    rename: refuse,
    writeFileAtomic: refuse,
  }
}

function namesRelease(manifest: Uint8Array, releaseId: string): boolean {
  try {
    return String((JSON.parse(new TextDecoder().decode(manifest)) as { releaseId?: unknown }).releaseId) === releaseId
  }
  catch {
    return false
  }
}

async function verifySelection({ components, dir, fromInstaller, rejected, releaseId, version }: BootSelection, uncertain: boolean): Promise<SelectedCommand> {
  // An installer bundle is `bundle` in `out/`. A downloaded one is `bundles/<release>` next to the update state.
  const root = fromInstaller ? dirname(dir) : dirname(dirname(dir))
  return {
    dir,
    modules: await readVerifiedModules({ components, dir, root }),
    selection: {
      fromInstaller,
      rejected: rejected.map(({ problem, releaseId }) => ({ reason: rejectionOf(problem), releaseId })),
      releaseId,
      uncertain,
      version,
    },
  }
}

/** Reduces a problem of the client to a fixed word, because its text can name a file. */
function rejectionOf(problem: string): BundleRejection {
  switch (problem) {
    case 'blocked':
    case 'not-marked-healthy':
    case 'not-newer':
    case 'withdrawn':
      return problem
    case 'bundle-mismatch':
    case 'native-version-mismatch':
    case 'platform-mismatch':
      return 'incompatible'
    default:
      return problem.startsWith('file ') ? 'altered' : 'unverified'
  }
}

async function readInstaller(outDir: string): Promise<Installer> {
  try {
    return { ...parse(installerSchema, JSON.parse(await readFile(join(outDir, 'bundle.json'), 'utf8'))), dir: join(outDir, 'bundle') }
  }
  catch {
    throw new Refusal('installer-invalid')
  }
}
