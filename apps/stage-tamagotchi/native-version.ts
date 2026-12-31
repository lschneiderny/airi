/**
 * What only an installer can change. The feed serves a bundle to every install with the same number, so raise it in the
 * change that alters {@link installerModules}.
 *
 * 3: requires an installer with Electron 43.8.4 to fix CVE-2026-111497. Bundle updates cannot replace Electron.
 * 4: requires an installer whose launcher announces a rollback of the pages before it begins, see `patches/README.md`.
 * A live inspection would go on during the rollback under an older launcher.
 */
export const nativeVersion = 4

/**
 * The versions that installers with {@link nativeVersion} hold of Electron and of each registry package that the build
 * leaves out of the bundle, which are the `dependencies` and `optionalDependencies` of `package.json`.
 * `pnpm publish-update` compares them with the lockfile and publishes nothing when they differ.
 */
export const installerModules: Record<string, string> = {
  '@auv-js/cli': '0.0.43',
  '@auv-js/sdk': '0.0.43',
  '@ergosphere-it/electron': '0.0.17(patch_hash=8a5661f7f47071d247ca4cecd5310df3923dfe98dd4ac3d1efd22621eef9e119)',
  '@node-macos-disclaim/darwin-arm64': '0.0.1',
  '@node-macos-disclaim/darwin-x64': '0.0.1',
  '@xsai-apple-speech/transcription-native': '0.1.3',
  '@xsai-apple-speech/transcription-native-darwin-arm64': '0.1.3',
  '@xsai-apple-speech/transcription-native-darwin-x64': '0.1.3',
  '@xsai-apple-vision/vision-native': '0.1.0',
  '@xsai-apple-vision/vision-native-darwin-arm64': '0.1.0',
  'dbus-native': '0.16.3',
  'electron': '43.8.13',
  'electron-click-drag-plugin': '2.0.2',
  'electron-updater': '6.8.9',
  'koffi': '3.3.8',
  'node-macos-disclaim': '0.0.1',
  'node-pty': '@lydell/node-pty@1.2.0-beta.15',
  'uiohook-napi': '1.5.5(patch_hash=012c5e5ad881d5ae40fc0af58832e31a0772ab0a74c038c8f4dfe51efaf398dd)',
}
