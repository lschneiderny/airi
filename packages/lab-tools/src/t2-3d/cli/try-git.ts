import { execFileSync } from 'node:child_process'

/** Runs git in `cwd` for a report's provenance: trimmed stdout, or `null` when git fails for any reason. */
export function tryGit(cwd: string, args: string[]): string | null {
  try {
    return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
  }
  catch {
    return null
  }
}
