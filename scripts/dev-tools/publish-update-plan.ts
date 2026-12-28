import { format } from 'date-fns'

/** The channel that daily builds of `main` go to. `channelOfVersion` reads it back from the version. */
export const updateChannel = 'nightly'

/** The fields that this command reads of a channel file in the release store. */
export interface ChannelFile {
  bundle?: { releaseId: number }
  withdrawn?: number[]
}

/** The fields that this command reads of a bundle manifest in the release store. */
export interface PublishedBundle {
  releaseId: number
  version: string
}

export type UpdateAction = 'publish' | 'renew' | 'skip-withdrawn'

/** Names a build of `main`, for example `2026.12.0-nightly.20261228.03b70720d`. */
export function updateVersion(now: Date, head: string): string {
  // A prerelease identifier of digits only is a number to semver, and one that starts with 0 is invalid.
  const commit = /^.{8,}?[a-f]/.exec(head)?.[0] ?? head
  return `${format(now, 'yyyy.M')}.0-${updateChannel}.${format(now, 'yyyyMMdd')}.${commit}`
}

function isBuildOf(version: string, head: string): boolean {
  return head.startsWith(version.slice(version.lastIndexOf('.') + 1))
}

/**
 * Decides what the store needs for `head`.
 *
 * - `renew`: the channel serves this commit. A channel file is valid for 14 days, so it is signed again.
 * - `skip-withdrawn`: this commit was withdrawn. Publishing it again would bring the bad build back.
 * - `publish`: everything else, also a bundle of this commit that never reached the channel.
 */
export function updateAction(head: string, channel: ChannelFile | undefined, bundles: readonly PublishedBundle[]): UpdateAction {
  const builds = bundles.filter(bundle => isBuildOf(bundle.version, head)).map(bundle => bundle.releaseId)
  if (channel?.bundle && builds.includes(channel.bundle.releaseId))
    return 'renew'
  if (builds.some(releaseId => channel?.withdrawn?.includes(releaseId)))
    return 'skip-withdrawn'
  return 'publish'
}

type LockedDependencies = Record<string, { version: string }>

/** The part of `pnpm-lock.yaml` that this command reads. */
export interface Lockfile {
  importers: Record<string, { dependencies?: LockedDependencies, optionalDependencies?: LockedDependencies, devDependencies?: LockedDependencies } | undefined>
}

/** Drops the peer versions of a locked version, and keeps the hash of a pnpm patch. */
function ownVersion(locked: string): string {
  const [version] = locked.split('(', 1)
  return `${version}${/\(patch_hash=[^)]*\)/.exec(locked)?.[0] ?? ''}`
}

/**
 * Electron and the packages that the build leaves out of the bundle, with their locked versions. Workspace packages have
 * no locked version, so they are not in the result.
 */
export function lockedInstallerModules(lockfile: Lockfile, importer: string): Record<string, string> {
  const { dependencies, optionalDependencies, devDependencies } = lockfile.importers[importer] ?? {}
  const electron = devDependencies?.electron
  if (!electron)
    throw new Error(`the lockfile has no electron for ${importer}`)

  return Object.fromEntries(Object.entries({ electron, ...dependencies, ...optionalDependencies })
    .filter(([, { version }]) => !version.startsWith('link:'))
    .map(([name, { version }]) => [name, ownVersion(version)]))
}

/** One line for each module whose version differs, for example `electron: 43.8.13 in installers, 44.0.0 locked`. */
export function changedInstallerModules(recorded: Record<string, string>, locked: Record<string, string>): string[] {
  return [...new Set([...Object.keys(recorded), ...Object.keys(locked)])]
    .filter(name => recorded[name] !== locked[name])
    .map(name => `${name}: ${recorded[name] ?? 'none'} in installers, ${locked[name] ?? 'none'} locked`)
}
