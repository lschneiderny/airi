import type { MotionQaEvent } from '@proj-airi/stage-shared/motion-scenario'

import type { MemorySummary } from '../host-memory/sampler'
import type { AppOptions } from './args'
import type { SendPath } from './summary'

import process from 'node:process'

import { existsSync, readFileSync, writeFileSync } from 'node:fs'

import { errorMessageFrom } from '@moeru/std'

import { memoryReport, SystemMemorySampler } from '../host-memory/sampler'
import { loadScript } from '../llm/script'
import { AppSessionCore } from '../session/app-session'
import { captureFailureEvidence } from '../session/run-evidence'
import { recordStage } from '../t3/screencast'
import { captureStagePng } from '../t3/screenshot'
import { appLaunchEnv, buildPlan } from './plan'
import { sendMessage } from './send'
import { buildSummary, runFailed } from './summary'
import { TurnEvents } from './turn'

/** One disposable experience session. The CLI owns the interrupt signal. */
export async function runApp(options: AppOptions, repoRoot: string, signal: AbortSignal) {
  const script = await loadScript(options, repoRoot)
  const session = await AppSessionCore.open({ repoRoot, run: { tool: 'app', label: 'experience', outDir: options.out }, replay: { script, seedTimeoutMs: options.timeoutMs }, signal })
  const { run } = session
  const memory = new SystemMemorySampler({ outFile: run.path('memory.jsonl') })
  let memorySummary: MemorySummary | undefined
  const events: MotionQaEvent[] = []
  const sendPaths: SendPath[] = []
  const missing: string[] = []
  const details: Record<string, unknown> = { plan: buildPlan(options, run.dir), turns: [] }
  const turns: Record<string, unknown>[] = []
  details.turns = turns
  const startedAt = Date.now()
  let screenshot: string | null = null
  let failed = false
  let keepingOpen = false
  let exitCode = 1
  const bounded = <T>(work: Promise<T>): Promise<T> => session.bounded(work)
  const json = (name: string, value: unknown) => writeFileSync(run.path(name), `${JSON.stringify(value, null, 2)}\n`)

  memory.start()
  try {
    details.replay = session.replay
    const started = await session.start({
      stageHost: options.stageHost,
      stageRenderer: options.kind,
      launch: { env: appLaunchEnv(options) },
      collectPageErrors: true,
      // Recorded before the seed, so a failed seed still shows the launch it ran in.
      beforeOnboarding: async ({ app, targetUrl }) => {
        details.launch = { env: app.env, targetUrl }
      },
      bridge: { step: 'the seeded bridge', timeoutMs: 300_000 },
    })
    const { app, stage: page } = started
    details.initialState = started.initialState

    details.import = await session.importModel(options.model, options.kind)
    const client = started.bridge
    for (const text of options.say) {
      signal.throwIfAborted()
      const before = await bounded(client.call('events', {}, options.timeoutMs))
      const sinceSeq = before.lastSeq
      const turnStart = Date.now()
      const sendPath = await bounded(sendMessage({ port: app.port, bridge: client, text, timeoutMs: options.timeoutMs }))
      sendPaths.push(sendPath)
      // A completed turn is always required before another message can begin.
      const turn = new TurnEvents(sinceSeq, [...new Set([...options.expect, 'turn' as const])])
      try {
        await turn.wait({
          poll: (since, timeoutMs) => session.whileRunning('expected events', client.call('events', { sinceSeq: since }, timeoutMs)),
          deadline: turnStart + options.timeoutMs,
          pauseMs: 100,
          signal,
          refuseGap: true,
        })
        if (turn.missing.length)
          throw new Error(`Expected events timed out: ${turn.missing.join(', ')}`)
      }
      finally {
        events.push(...turn.events)
        missing.push(...turn.missing)
        turns.push({ text, sendPath, sinceSeq, lastSeq: turn.lastSeq, dropped: turn.dropped, missing: turn.missing, durationMs: Date.now() - turnStart })
      }
    }
    details.state = await bounded(client.call('state', undefined, options.timeoutMs))
    await bounded(captureStagePng(page, run.path('stage.png')))
    screenshot = run.path('stage.png')
    if (options.recordSeconds)
      details.recording = await session.whileRunning('stage recording', recordStage(page, run.path('recording'), options.recordSeconds, signal))
    exitCode = 0
    if (options.keepOpen) {
      keepingOpen = true
      process.stderr.write('qa:app: keeping the app open; interrupt to tear down\n')
      await bounded(app.exited.then(() => {
        throw new Error('App closed during --keep-open')
      }))
    }
  }
  catch (error) {
    failed = runFailed({ keepingOpen, interrupted: signal.aborted })
    exitCode = signal.aborted ? 130 : 1
    if (failed)
      details.error = errorMessageFrom(error) ?? 'unknown run failure'
    else
      details.ended = 'interrupted while keeping the app open'
    // Failure evidence is best effort; neither diagnostics nor screenshots may prevent teardown.
    if (session.stage && !signal.aborted) {
      try {
        details.state = await session.bridge?.call('state', undefined, 5_000)
        const evidence = await captureFailureEvidence(session, run.path('stage.png'), signal)
        screenshot = evidence.screenshot ?? screenshot
        if (evidence.captureError !== undefined)
          details.captureError = evidence.captureError
      }
      catch (stateError) {
        // A state read that fails skips the screenshot.
        details.captureError = errorMessageFrom(stateError)
      }
    }
  }
  finally {
    // Stop before teardown, so the end-of-run swap figure describes the app still loaded.
    memorySummary = await memory.stop()
    // memory.jsonl holds every sample; the diagnostics keep only the figures.
    const { samples: _samples, ...memoryFigures } = memorySummary
    details.memory = memoryFigures
    try {
      const teardown = await session.teardown()
      details.teardown = teardown
      if (!teardown.ok) {
        failed = true
        exitCode = exitCode === 0 ? 1 : exitCode
      }
      if (teardown.replayCloseError !== undefined) {
        failed = true
        exitCode = exitCode === 0 ? 1 : exitCode
        details.serverCloseError = teardown.replayCloseError
      }
    }
    catch (error) {
      failed = true
      exitCode = exitCode === 0 ? 1 : exitCode
      details.teardownError = errorMessageFrom(error)
    }
  }
  const collector = session.collector
  details.events = events
  details.sendPaths = sendPaths
  details.pageErrors = collector?.errors ?? []
  details.pageErrorWindows = collector?.targets ?? []
  details.durationMs = Date.now() - startedAt
  details.requests = existsSync(run.path('requests.jsonl')) ? readFileSync(run.path('requests.jsonl'), 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line)) : []
  json('diagnostics.json', details)
  const summary = buildSummary({ runDir: run.dir, model: options.model, sendPaths, events, missing, screenshot, diagnostics: run.path('diagnostics.json'), durationMs: Date.now() - startedAt, failed, pageErrors: collector?.errors.length ?? 0, memory: memorySummary ? memoryReport(memorySummary) : null })
  json('summary.json', summary)
  for (const name of ['diagnostics.json', 'summary.json', 'requests.jsonl', 'stage.png', 'app.log', 'memory.jsonl']) {
    if (existsSync(run.path(name)))
      run.addArtifact(name, name.endsWith('.png') ? 'screenshot' : 'diagnostics')
  }
  run.finish({ exitCode, summary: summary.ok ? 'Experience expectations passed' : 'Experience run failed; see diagnostics.json' })
  return { exitCode, summary }
}
