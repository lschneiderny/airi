import type { AppOptions } from './args'

import { join } from 'node:path'

import { buildSeedEntries, stageHostEnv } from '../session/app-session'
import { t3LaunchEnv } from '../t3/launch'

/** The launch options env of an app session: the stage host of `--stage-host`, plus perf recording when `--perf-dir` asks for it. It overrides `t3LaunchEnv`. */
export function appLaunchEnv(options: Pick<AppOptions, 'perfDir' | 'stageHost'>): Record<string, string> {
  return { ...stageHostEnv(options.stageHost), ...(options.perfDir ? { AIRI_PERF_RECORD: '1', AIRI_PERF_DIR: options.perfDir } : {}) }
}

/** Pure, inspectable launch plan. Port and replay URL placeholders are resolved only during a live run. */
export function buildPlan(options: AppOptions, runDir: string) {
  const env: Record<string, string> = { ...t3LaunchEnv(join(runDir, 'profile'), 0), APP_REMOTE_DEBUG_PORT: '<allocated at launch>', ...appLaunchEnv(options) }
  return {
    dryRun: options.dryRun,
    runDir,
    model: { path: options.model, kind: options.kind },
    replay: { script: options.script ?? null, set: options.set ?? null, defaultScript: !options.script && !options.set },
    env,
    seed: { onboarding: { completed: true, skipped: false }, entries: buildSeedEntries('<in-process replay baseURL>', true), mechanism: 'profile settings then reload leader before bridge import' },
    sendPath: 'chat-floating composer when open, otherwise stage chatSend',
    messages: options.say,
    expect: options.expect,
    timeoutMs: options.timeoutMs,
    keepOpen: options.keepOpen,
    steps: [
      'start replay server on loopback port 0',
      `launch T3 with temporary profile and ${options.stageHost} stage`,
      'connect CDP and seed settings then reload leader',
      'import model through bridge file input and await mounted renderer',
      'send each message and poll events with a fresh sequence cursor',
      'save screenshot diagnostics replay requests and timings',
      ...(options.recordSeconds ? [`record the stage for ${options.recordSeconds} s into recording/`] : []),
      ...(options.keepOpen ? ['wait for interrupt while retaining the app and replay server'] : []),
      'teardown owned processes and remove temporary profile',
    ],
  }
}
