// The modules that `scripts/build-diagnostics-wrapper.ts` provides.

declare module 'virtual:airi-diagnostics/settings' {
  /** Settings of the launcher in the same installer. */
  const settings: {
    disabled: boolean
    installers: { linux: string | false }
    maxLaunchAttempts: number
    nativeVersion: number
    product: string
    trustedKeys: { keyId: string, publicKey: string }[]
  }
  export default settings
}

/**
 * The part of the pinned updater's `@ergosphere-it/client` and `@ergosphere-it/protocol` 0.0.17 that the wrapper uses.
 * The app cannot import their types, because it does not depend on them.
 */
declare module 'virtual:airi-diagnostics/updater' {
  export interface BundleComponent {
    entry?: string
    files: { path: string, sha256: string, size: number }[]
    type: string
  }

  export interface InstallerBundle {
    components: BundleComponent[]
    dir: string
    releaseId: number
    version: string
  }

  export interface BootSelection extends InstallerBundle {
    fromInstaller: boolean
    rejected: { problem: string, releaseId: number }[]
  }

  export interface UpdateFileSystem {
    appendFile: (path: string, data: Uint8Array) => Promise<void>
    copyFile: (from: string, to: string) => Promise<void>
    fileSize: (path: string) => Promise<number | undefined>
    hashFile: (path: string) => Promise<string | undefined>
    join: (...parts: string[]) => string
    list: (path: string) => Promise<string[]>
    mkdir: (path: string) => Promise<void>
    readFile: (path: string) => Promise<Uint8Array<ArrayBuffer> | undefined>
    remove: (path: string) => Promise<void>
    rename: (from: string, to: string) => Promise<void>
    writeFileAtomic: (path: string, data: Uint8Array) => Promise<void>
  }

  export class UpdateClient {
    constructor(options: {
      channel: string
      dataDir: string
      feedUrl: string
      fetch: () => Promise<Response>
      fs: UpdateFileSystem
      host: 'electron'
      installedApp?: { formats: string[], releaseId: number }
      installerBundle: InstallerBundle
      maxBootAttempts: number
      nativeVersion: number
      platform: string
      product: string
      trustedKeys: { keyId: string, publicKey: string }[]
    })

    boot(options: { readOnly: true }): Promise<BootSelection>
    state(): Promise<object>
  }

  export function createNodeFileSystem(): UpdateFileSystem
  export function isSafeManifestPath(path: string): boolean
}
