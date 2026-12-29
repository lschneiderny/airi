/* eslint-disable no-template-curly-in-string */

import type { Configuration } from 'electron-builder'

import { execSync } from 'node:child_process'
import { readdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { env } from 'node:process'

import { isMacOS } from 'std-env'

import { buildDiagnosticsWrapper } from './scripts/build-diagnostics-wrapper'
import { releaseRepository } from './src/shared/release-repository'

function hasXcode26OrAbove() {
  if (!isMacOS)
    return false
  try {
    const output = execSync('xcodebuild -version')
      .toString()

      .match(/Xcode (\d+)/)
    if (!output)
      return false
    return Number.parseInt(output[1], 10) >= 26
  }
  catch {
    return false
  }
}

/**
 * Determine whether to use the .icon format for the macOS app icon based on the
 * Xcode version while building.
 * This is friendly to developers whose macOS and/or Xcode versions are below 26.
 */
const useIconFormattedMacAppIcon = hasXcode26OrAbove()
if (!useIconFormattedMacAppIcon) {
  console.warn('[electron-builder/config] Warning: Xcode version is below 26. Using .icns format for macOS app icon.')
}
else {
  console.info('[electron-builder/config] Xcode version is 26 or above. Using .icon format for macOS app icon.')
}

// NOTICE:
// electron-builder only logs a missing extraResources source and exits 0, so a package
// can silently lack the Godot sidecar. `pnpm release` sets AIRI_REQUIRE_GODOT_STAGE=true to fail.
// Remove when electron-builder fails on missing sources.
const godotStageOutDirByPlatform: Record<string, string> = {
  win32: 'win',
  darwin: 'mac',
  linux: 'linux',
}

function checkGodotStageOutput(platformName: string, projectDir: string) {
  const osDir = godotStageOutDirByPlatform[platformName]
  if (!osDir)
    return

  const outDir = resolve(projectDir, '../../engines/stage-tamagotchi-godot/out', osDir)
  let hasOutput = false
  try {
    hasOutput = readdirSync(outDir).length > 0
  }
  catch {}
  if (hasOutput)
    return

  const message = `Godot stage sidecar output is missing or empty: ${outDir}. `
    + 'Export it first (godot --headless --export-release, see engines/stage-tamagotchi-godot/README.md); '
    + 'without it the packaged app cannot start the Godot renderer.'

  if (env.AIRI_REQUIRE_GODOT_STAGE === 'true')
    throw new Error(`[electron-builder/config] ${message}`)

  console.warn(`[electron-builder/config] Warning: ${message} Continuing without it; set AIRI_REQUIRE_GODOT_STAGE=true to fail instead.`)
}

/** The shell command that starts the diagnostic command. Windows has none, because it is not a checked platform. */
const diagnosticsShellCommand = { from: 'build/airi-diagnostics', to: 'airi-diagnostics' }
/** Installs the command of the package in the `PATH`. The default install script links only the app itself. */
const diagnosticsPathEntry = `${resolve(import.meta.dirname, 'build/linux/airi-diagnostics')}=/usr/bin/airi-diagnostics`

export default {
  beforePack: async (context) => {
    // Every packaging command runs this hook, so no installer can hold a launcher that trusts upstream's updates.
    // The diagnostic command gets its wrapper from the settings of the launcher that passed the check.
    await buildDiagnosticsWrapper(context.packager.projectDir)
    checkGodotStageOutput(context.electronPlatformName, context.packager.projectDir)
  },
  // `build.appId` in `package.json` sets the app ID, and it overrides this file. The ergosphere-it CLI reads its product
  // ID only from there, and the release store channels belong to `ai.moeru.airi`.
  productName: 'AIRI',
  directories: {
    output: 'dist',
    buildResources: 'build',
  },
  files: [
    'out/**',
    'resources/**',
    'package.json',
    // NOTICE: Exclude npm `electron` package from app payload.
    // Electron runtime is already provided by the outer app bundle; bundling a nested
    // `node_modules/electron/dist/Electron.app` makes electron-builder deep-sign it and
    // fails on non-code resources (for example `locale.pak`) with timestamp/signing errors.
    '!**/node_modules/electron{,/**}',
    // Workspace hoisting exposes build tools to electron-builder's file walk.
    // The packaged app has no runtime import of these tools.
    '!**/node_modules/@rolldown{,/**}',
    '!**/node_modules/rolldown{,/**}',
    '!**/node_modules/lightningcss{,/**}',
    '!**/node_modules/lightningcss-*{,/**}',
    '!**/node_modules/fsevents{,/**}',
    // Transformers runs inside browser workers in the desktop app. Sharp is its
    // Node-only image backend and has no packaged main-process consumer.
    '!**/node_modules/sharp{,/**}',
    '!**/node_modules/@img/sharp-*{,/**}',
    // uiohook-napi loads the selected prebuild. Its bundled libuiohook C source is
    // only used to build that binary and does not participate in runtime loading.
    '!**/node_modules/uiohook-napi/libuiohook{,/**}',
    '!**/.vscode/*',
    '!src/**/*',
    '!**/node_modules/**/{CHANGELOG.md,README.md,README,readme.md,readme}',
    '!**/node_modules/**/{.turbo,test,src,__tests__,tests,example,examples}',
    '**/node_modules/debug/**/*',
    '**/node_modules/superjson/**/*',
    '!electron.vite.config.{js,ts,mjs,cjs}',
    '!vite.config.{js,ts,mjs,cjs}',
    '!uno.config.{js,ts,mjs,cjs}',
    '!{.eslintcache,eslint.config.ts,.yaml,CHANGELOG.md,README.md}',
    '!{.env,.env.*,.npmrc,pnpm-lock.yaml}',
    '!{tsconfig.json}',
  ],
  asar: true,
  asarUnpack: [
    '**/*.node',
    '**/node_modules/@auv-js/cli-*/bin/**',
  ],
  extraResources: [
    {
      from: '../../engines/stage-tamagotchi-godot/out/${os}',
      to: 'godot-stage',
      filter: ['**/*'],
    },
  ],
  extraMetadata: {
    // CI names each build in `ERGOSPHERE_IT_VERSION`, for example `0.13.1-nightly.45.1bf946f`. The installer and its
    // electron-updater feed must have the version of the installer manifest, so the app takes the installer.
    ...(env.ERGOSPHERE_IT_VERSION ? { version: env.ERGOSPHERE_IT_VERSION } : {}),
    name: 'ai.moeru.airi',
    main: 'out/launcher/index.mjs',
    homepage: 'https://github.com/lschneiderny/airi',
    repository: `https://github.com/${releaseRepository.owner}/${releaseRepository.repo}`,
    license: 'MIT',
  },
  win: {
    executableName: 'airi',
    // NOTICE: Keep `channel: 'latest-${arch}'` for architecture-aware updater metadata.
    // electron-builder expands `${arch}` at publish-time (for example: `latest-x64`, `latest-arm64`),
    // and electron-updater later consumes that expanded channel to resolve platform-specific *.yml files.
    // This prevents cross-arch lookups such as arm64 clients reading x64 metadata.
    publish: {
      provider: 'github',
      ...releaseRepository,
      channel: 'latest-${arch}',
    },
  },
  nsis: {
    artifactName: '${productName}-${version}-windows-${arch}-setup.${ext}',
    shortcutName: '${productName}',
    uninstallDisplayName: '${productName}',
    createDesktopShortcut: 'always',
    deleteAppDataOnUninstall: true,
    oneClick: false,
    allowToChangeInstallationDirectory: true,
    runAfterFinish: true,
  },
  mac: {
    extraResources: [diagnosticsShellCommand],
    entitlements: 'build/entitlements.mac.plist',
    entitlementsInherit: 'build/entitlements.mac.plist',
    // NOTICE: Same channel rule as Windows. Keep `${arch}` here so generated metadata resolves
    // to architecture-specific update feeds on macOS (for example: `latest-x64-mac.yml`, `latest-arm64-mac.yml`).
    publish: {
      provider: 'github',
      ...releaseRepository,
      // NOTICE: `channel: 'latest-${arch}'` matters because electron-builder expands
      // `${arch}` before it writes any publish metadata, and electron-updater later
      // reuses that expanded channel string when deciding which `*.yml` file to fetch.
      //
      // Without this, the updater would look for `latest-mac.yml` for both x64 and arm64 macOS builds,
      // which means the x64 build would be used for arm64 (Apple Silicon) users, causing suboptimal performance and higher resource usage. By embedding `${arch}`
      // into the channel name, we ensure that the updater looks for `latest-x64-mac.yml` and `latest-arm64-mac.yml` respectively.
      //
      // This is how channel name was constructed:
      //
      // 1. `expandPublishConfig(...)` expands string values in the publish config.
      //    That is where `latest-${arch}` becomes `latest-x64` or `latest-arm64`.
      //    https://github.com/electron-userland/electron-builder/blob/ed422f36540a93e9bd2a19bc7a5e729bf2b033ea/packages/app-builder-lib/src/publish/PublishManager.ts#L521-L532
      //
      // 2. The expanded publish config is written into `app-update.yml`.
      //    The packaged app therefore carries `channel: latest-x64` or
      //    `channel: latest-arm64`, not the literal template string.
      //    https://github.com/electron-userland/electron-builder/blob/ed422f36540a93e9bd2a19bc7a5e729bf2b033ea/packages/app-builder-lib/src/publish/PublishManager.ts#L93-L96
      //
      // 3. electron-builder also uses that expanded channel when generating update
      //    metadata files. `getUpdateInfoFileName(channel, packager, arch)` builds the
      //    filename as:
      //      `${channel}${osSuffix}${getArchPrefixForUpdateFile(arch, packager)}.yml`
      //    https://github.com/electron-userland/electron-builder/blob/ed422f36540a93e9bd2a19bc7a5e729bf2b033ea/packages/app-builder-lib/src/publish/updateInfoBuilder.ts#L65-L68
      //
      // 4. For macOS, `osSuffix` is `-mac` and `getArchPrefixForUpdateFile(...)`
      //    returns an empty string. So:
      //      `latest-x64`   -> `latest-x64-mac.yml`
      //      `latest-arm64` -> `latest-arm64-mac.yml`
      //    This is the publish-time side of the behavior.
      //
      // 5. At runtime, electron-updater reads the embedded `app-update.yml` and takes
      //    its `channel` value. It does not reconstruct `latest-${arch}` itself; it
      //    consumes the already-expanded value from step 2.
      //
      // 6. `Provider.getChannelFilePrefix()` appends the platform suffix:
      //    - macOS -> `-mac`
      //    - Windows -> ``
      //    - Linux x64 -> `-linux`
      //    - Linux non-x64 -> `-linux-${arch}`
      //    https://github.com/electron-userland/electron-builder/blob/ed422f36540a93e9bd2a19bc7a5e729bf2b033ea/packages/electron-updater/src/providers/Provider.ts#L44-L52
      //
      // 7. `getCustomChannelName(channel)` then returns:
      //      `${channel}${this.getChannelFilePrefix()}`
      //    So the updater turns:
      //      `latest-x64`   -> `latest-x64-mac`
      //      `latest-arm64` -> `latest-arm64-mac`
      //    https://github.com/electron-userland/electron-builder/blob/ed422f36540a93e9bd2a19bc7a5e729bf2b033ea/packages/electron-updater/src/providers/Provider.ts#L58-L60
      //
      // 8. GitHubProvider passes that channel name into `getChannelFilename(channel)`,
      //    which simply appends `.yml`, so the final lookup becomes:
      //      `latest-x64-mac.yml`
      //      `latest-arm64-mac.yml`
      //    https://github.com/electron-userland/electron-builder/blob/ed422f36540a93e9bd2a19bc7a5e729bf2b033ea/packages/electron-updater/src/util.ts#L27-L29
      //    https://github.com/electron-userland/electron-builder/blob/ed422f36540a93e9bd2a19bc7a5e729bf2b033ea/packages/electron-updater/src/providers/GitHubProvider.ts#L132-L145
      //
      // Resulting filenames with this config:
      // - macOS x64 -> `latest-x64-mac.yml`
      // - macOS arm64 -> `latest-arm64-mac.yml`
      // - Windows x64 -> `latest-x64.yml`
      // - Linux x64 -> `latest-x64-linux.yml`
      // - Linux arm64 -> `latest-arm64-linux-arm64.yml`
      channel: 'latest-${arch}',
    },
    extendInfo: {
      NSAppleEventsUsageDescription: 'AIRI uses Automation to control apps for computer-use tasks.',
      NSMicrophoneUsageDescription: 'AIRI requires microphone access for voice interaction',
      NSSpeechRecognitionUsageDescription: 'AIRI uses Apple Speech to transcribe voice interactions on this device',
      NSCameraUsageDescription: 'AIRI requires camera access for vision understanding',
      NSBluetoothAlwaysUsageDescription: 'AIRI uses Bluetooth to read game controller input',
    },
    // No Apple Developer ID: ad-hoc sign so Apple Silicon launches the app, and skip notarization.
    // Hardened runtime needs notarization to matter, and its library validation would reject
    // ad-hoc signed frameworks.
    identity: '-',
    hardenedRuntime: false,
    notarize: false,
    executableName: 'airi',
    icon: useIconFormattedMacAppIcon ? 'icon.icon' : 'icon.icns',
  },
  dmg: {
    artifactName: '${productName}-${version}-darwin-${arch}.${ext}',
  },
  linux: {
    extraResources: [diagnosticsShellCommand],
    target: [
      'deb',
      'rpm',
    ],
    // NOTICE: Same channel rule as Windows/macOS. Keep `${arch}` to avoid x64/arm64 feed collisions on Linux.
    publish: {
      provider: 'github',
      ...releaseRepository,
      channel: 'latest-${arch}',
    },
    category: 'Utility',
    synopsis: 'AI VTuber/Waifu chatbot app inspired by Neuro-sama.',
    description: 'AIRI is an AI VTuber/Waifu chatbot supporting Live2D/VRM avatars, featuring human-like interactions and modular stage-based rendering.',
    executableName: 'airi',
    // The XDG portals identify AIRI by the desktop file basename, which must equal the app id.
    // This installs `desktopName` from package.json as /usr/share/applications/ai.moeru.airi.desktop.
    syncDesktopName: true,
    artifactName: '${productName}-${version}-linux-${arch}.${ext}',
    // electron-builder converts the icns into a 16-256 px PNG set for the hicolor icon theme. build/icon.png
    // would install as one 1024 px icon, a size hicolor 0.18 has no directory for.
    icon: 'icon.icns',
  },
  deb: {
    fpm: [diagnosticsPathEntry],
  },
  rpm: {
    // NOTICE:
    // Two Electron rpm packages conflict on the same `/usr/lib/.build-id` links, so one of them fails to install.
    // rpmbuild creates these links for each ELF file. Electron ships the same Chromium binaries in each app.
    // https://github.com/jordansissel/fpm/issues/1503, https://github.com/jgraph/drawio-desktop/issues/259
    // Remove it when fpm stops the creation of build-id links by default.
    fpm: ['--rpm-rpmbuild-define', '_build_id_links none', diagnosticsPathEntry],
  },
  npmRebuild: false,

} satisfies Configuration
