import { mkdirSync, mkdtempSync } from 'node:fs'
import { join } from 'node:path'
import { env } from 'node:process'
import { fileURLToPath } from 'node:url'

const repoTempDir = fileURLToPath(new URL('../../../../.temp/', import.meta.url))

/**
 * Sets `APP_USER_DATA_PATH` to a new empty directory when it is not set. Without it, the built app opens the user's real
 * profile, and a scenario writes into it. Vishot loads the scenario before it starts Electron, which inherits the value.
 */
export function ensureCaptureProfile(environment: Record<string, string | undefined> = env, tempDir = repoTempDir): void {
  // The app ignores a blank value too.
  if (environment.APP_USER_DATA_PATH?.trim())
    return

  mkdirSync(tempDir, { recursive: true })
  environment.APP_USER_DATA_PATH = mkdtempSync(join(tempDir, 'vishot-'))
  console.info(`Capture profile: ${environment.APP_USER_DATA_PATH}`)
}
