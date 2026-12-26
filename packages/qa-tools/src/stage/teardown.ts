import type { ProcessLister } from '../env/processes'
import type { AppSessionCore, SessionStage } from '../session/app-session'

import { errorMessageFrom } from '@moeru/std'

import { findRunProcesses } from '../t3/teardown'

/** What a stage command needs of its app session to tear it down. */
export type StageSessionTeardown = Pick<AppSessionCore<SessionStage>, 'app' | 'tracked' | 'profileDir' | 'teardown'>

export interface StageTeardownOptions {
  repoRoot: string
  selfPids: readonly number[]
  /** Names the launch in the log, for example `window pair 1`. */
  what: string
  log: (line: string) => void
  listProcesses: ProcessLister
}

/**
 * Tears a stage launch down and returns whether nothing of it is left. A teardown that throws counts as failed, so the
 * caller keeps what it measured. A failed teardown logs the processes it left.
 */
export async function tearDownStage(session: StageSessionTeardown, options: StageTeardownOptions): Promise<boolean> {
  const { what, log } = options
  try {
    const report = await session.teardown()
    const waited = report.runGroupExit
    const remaining = waited?.remaining ?? []
    if (waited)
      log(`qa-tools stage: ${what}: waited ${waited.waitedMs} ms for the run's process group to exit${remaining.length ? `; still present: ${remaining.map(member => `${member.pid} (${member.state})`).join(', ')}` : ''}`)
    if (report.ok)
      return remaining.length === 0
    log([
      `qa-tools stage: the teardown of ${what} left ${report.leftovers.length} processes${report.refused.length ? `; ${report.refused.join('; ')}` : ''}`,
      ...report.leftovers.map(entry => `  ${entry.pid} ${entry.commandLine}`),
    ].join('\n'))
  }
  catch (error) {
    log(`qa-tools stage: the teardown of ${what} failed: ${errorMessageFrom(error) ?? 'unknown error'}`)
    await logPresentProcesses(session, options)
  }
  return false
}

/** Logs the live processes of the launch, for a teardown that could not report them itself. */
async function logPresentProcesses(session: StageSessionTeardown, options: StageTeardownOptions): Promise<void> {
  const { what, log } = options
  try {
    const present = findRunProcesses(await options.listProcesses(), { repoRoot: options.repoRoot, profileDir: session.profileDir, root: session.app?.root, tracked: session.tracked, selfPids: options.selfPids })
    log([`qa-tools stage: ${present.length} processes of ${what} are still present`, ...present.map(entry => `  ${entry.pid} ${entry.commandLine}`)].join('\n'))
  }
  catch (error) {
    log(`qa-tools stage: could not list the processes of ${what}: ${errorMessageFrom(error) ?? 'unknown error'}`)
  }
}
