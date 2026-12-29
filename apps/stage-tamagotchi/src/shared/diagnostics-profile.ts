import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'

export interface ProfileHost {
  env: Readonly<Record<string, string | undefined>>
  platform: NodeJS.Platform
  homedir: string
  cwd: string
}

/** How the profile was chosen. Output names this instead of the path, which holds a user name. */
export type ProfileSource = 'option' | 'environment' | 'default'

/**
 * Finds the profile folder of the installed app without Electron, by the rules of `src/launcher/index.ts`: `--profile`,
 * then the `APP_USER_DATA_PATH` override, then the folder that Electron derives from the packaged name `ai.moeru.airi`.
 * A development build uses another folder, so name it with `--profile`.
 *
 * Returns nothing when `--profile` lacks its directory, as in `--profile --json`. It ignores every other fault in the
 * arguments. The command reports those.
 */
export function selectProfile(args: string[], { env, platform, homedir, cwd }: ProfileHost): { path: string, source: ProfileSource } | undefined {
  const { tokens } = parseArgs({ allowPositionals: true, args, options: { profile: { type: 'string' } }, strict: false, tokens: true })
  let option: string | undefined
  for (const token of tokens) {
    if (token.kind !== 'option' || token.name !== 'profile')
      continue
    if (!token.value?.trim() || (!token.inlineValue && /^-./.test(token.value)))
      return undefined
    option = token.value
  }
  if (option !== undefined)
    return { path: resolve(cwd, option), source: 'option' }

  const override = env.APP_USER_DATA_PATH?.trim()
  if (override)
    return { path: resolve(cwd, override), source: 'environment' }

  const configDir = platform === 'darwin' ? join(homedir, 'Library/Application Support') : env.XDG_CONFIG_HOME || join(homedir, '.config')
  // Electron names the directory after the app name that `extraMetadata` of `electron-builder.config.ts` sets.
  return { path: join(configDir, 'ai.moeru.airi'), source: 'default' }
}
