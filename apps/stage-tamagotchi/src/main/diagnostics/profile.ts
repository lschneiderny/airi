import { join, resolve } from 'node:path'

import { DiagnosticsFailure } from './failure'

export interface ProfileHost {
  env: Readonly<Record<string, string | undefined>>
  platform: NodeJS.Platform
  homedir: string
  cwd: string
}

/** How the profile was chosen. Output names this instead of the path, which holds a user name. */
export type ProfileSelection = 'option' | 'environment' | 'default'

/**
 * Finds the profile folder of the installed app without Electron, by the rules of `src/launcher/index.ts`: the
 * `APP_USER_DATA_PATH` override, then the folder that Electron derives from the packaged name `ai.moeru.airi`. A
 * development build uses another folder, so name it with `--profile`.
 */
export function resolveProfile(option: string | undefined, { env, platform, homedir, cwd }: ProfileHost): { path: string, selection: ProfileSelection } {
  if (option !== undefined)
    return { path: resolve(cwd, option), selection: 'option' }
  const override = env.APP_USER_DATA_PATH?.trim()
  if (override)
    return { path: resolve(cwd, override), selection: 'environment' }
  switch (platform) {
    case 'darwin': return { path: join(homedir, 'Library', 'Application Support', 'ai.moeru.airi'), selection: 'default' }
    case 'linux': return { path: join(env.XDG_CONFIG_HOME?.trim() || join(homedir, '.config'), 'ai.moeru.airi'), selection: 'default' }
    default: throw new DiagnosticsFailure('unsupported-platform')
  }
}
