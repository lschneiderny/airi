import { spawnSync } from 'node:child_process'
import { lstatSync, mkdirSync, readdirSync, readlinkSync, rmdirSync, symlinkSync, unlinkSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import { execPath } from 'node:process'

import { isPathInside } from '../../../../scripts/dev-tools/lib/paths'

/** The `.env.qa` key naming this machine's QA store, for example a NAS folder. */
export const qaStoreVariable = 'AIRI_QA_STORE'

const probeTimeoutMs = 5_000

/** What `.temp/qa` is in a checkout. Read with `lstat` only, so it never touches the store. */
export type QaDirState
  = | { kind: 'missing' }
    | { kind: 'directory', entries: number }
    | { kind: 'link', target: string }
    | { kind: 'other' }

export function qaDir(repoRoot: string): string {
  return resolve(repoRoot, '.temp', 'qa')
}

export function readQaDir(repoRoot: string): QaDirState {
  const path = qaDir(repoRoot)
  try {
    const stat = lstatSync(path)
    if (stat.isSymbolicLink())
      return { kind: 'link', target: readlinkSync(path) }
    if (stat.isDirectory())
      return { kind: 'directory', entries: readdirSync(path).length }
    return { kind: 'other' }
  }
  catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT')
      return { kind: 'missing' }
    throw error
  }
}

/** `<store>/<machine>/<checkout>`. The machine label comes from the platform, so it names no host. */
export function qaStoreTarget(store: string, platform: string, repoRoot: string): string {
  return join(store, platform === 'darwin' ? 'mac' : platform, basename(resolve(repoRoot)))
}

/**
 * Why `dir` is not a writable directory, or `null` when it is. The check runs in a child process killed after
 * `timeoutMs`: the NAS mount is `hard`, so a call on a dead NAS would block this process forever.
 */
export function probeWritable(dir: string, timeoutMs = probeTimeoutMs): string | null {
  const script = 'const fs = require("node:fs"); try { if (!fs.statSync(process.argv[1]).isDirectory()) throw Object.assign(new Error(), { code: "ENOTDIR" }); fs.accessSync(process.argv[1], fs.constants.W_OK) } catch (error) { process.stderr.write(String(error.code ?? error.message)); process.exit(1) }'
  const result = spawnSync(execPath, ['-e', script, dir], { encoding: 'utf8', env: {}, timeout: timeoutMs, killSignal: 'SIGKILL' })
  if (result.error || result.signal)
    return `did not answer within ${timeoutMs / 1_000} s`
  if (result.status !== 0)
    return result.stderr.trim() || `the probe exited ${result.status}`
  return null
}

/**
 * Throws when `dir` lies under a `.temp/qa` that links to a store which does not answer or cannot be written. A local
 * `.temp/qa` is not checked.
 */
export function assertQaStoreReachable(repoRoot: string, dir: string, probe = probeWritable): void {
  if (!isPathInside(qaDir(repoRoot), dir))
    return
  const state = readQaDir(repoRoot)
  if (state.kind !== 'link')
    return
  const problem = probe(qaDir(repoRoot))
  if (problem)
    throw new Error(`.temp/qa links to ${state.target}, which is not writable (${problem}). Mount the QA store, or relink with pnpm qa:setup store.`)
}

/**
 * Points `.temp/qa` at this checkout's folder in `store`: creates the link, or repairs one that points elsewhere.
 * Refuses a local `.temp/qa` that holds files, because moving QA output is a separate, confirmed step.
 */
export function linkQaStore(repoRoot: string, store: string | undefined, platform: NodeJS.Platform, probe = probeWritable): string {
  if (!store)
    throw new Error(`${qaStoreVariable} is unset. Set it in .env.qa to the absolute path of the QA store folder on this machine.`)
  const storeProblem = probe(store)
  if (storeProblem)
    throw new Error(`The QA store ${store} is not writable (${storeProblem}). Mount it, or fix ${qaStoreVariable}.`)
  const target = qaStoreTarget(store, platform, repoRoot)
  const link = qaDir(repoRoot)
  const state = readQaDir(repoRoot)
  if (state.kind === 'link' && state.target === target)
    return `.temp/qa already links to ${target}`
  if (state.kind === 'other')
    throw new Error(`${link} is neither a folder nor a link; remove it and run again.`)
  if (state.kind === 'directory' && state.entries > 0)
    throw new Error(`${link} holds ${state.entries} entries. Copy them into ${target}, remove the local folder, and run again. Nothing was changed.`)
  mkdirSync(target, { recursive: true })
  if (state.kind === 'link')
    unlinkSync(link)
  else if (state.kind === 'directory')
    rmdirSync(link)
  else
    mkdirSync(join(link, '..'), { recursive: true })
  symlinkSync(target, link, 'dir')
  return state.kind === 'link' ? `.temp/qa relinked from ${state.target} to ${target}` : `.temp/qa links to ${target}`
}
