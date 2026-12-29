import type { ProfileSource } from './diagnostics-profile'

/** The file of the diagnostic command in a desktop bundle. The build must list it, and everything it imports, in `bundle.json`. */
export const diagnosticsCommandPath = 'main/diagnostics.mjs'

/** Why the updater would not run a downloaded bundle. */
export type BundleRejection
  = | 'altered'
    | 'blocked'
    | 'incompatible'
    | 'not-marked-healthy'
    | 'not-newer'
    | 'unverified'
    | 'withdrawn'

/** The bundle that the installed wrapper chose and verified. */
export interface CommandSelection {
  fromInstaller: boolean
  releaseId: number
  /** As the manifest says it, so it can hold a branch name. Show it only as `windowHistoryBuildOf` returns it. */
  version: string
  /** Bundles that the updater would try before this one, and why it cannot run them. */
  rejected: { releaseId: number, reason: BundleRejection }[]
  /**
   * Whether AIRI may be running another bundle. During the last launch that an unconfirmed update gets, the files on
   * disk are the same as after that launch failed. Only the running app can tell.
   */
  uncertain: boolean
}

export interface CommandInvocation {
  /** The arguments of the command, unchanged. They still hold `--profile`. */
  args: string[]
  /** The absolute path of the profile whose bundle was selected. */
  profileDir: string
  profileSource: ProfileSource
  selection: CommandSelection
}

/** JSON output also covers refused arguments and a refused selection, so this cannot wait for the parser of the command. */
export function wantsJson(args: readonly string[]): boolean {
  return args.includes('--json')
}

/**
 * The `run` export of {@link diagnosticsCommandPath}, which returns the exit code. The installer holds the caller, so
 * a bundle update can meet an older one: add only optional fields.
 */
export type RunCommand = (invocation: CommandInvocation) => number | Promise<number>
