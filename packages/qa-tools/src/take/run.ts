import type { ScriptedUserStep } from './plan'
import type { TakeEvent, TakeStateSample, TakeTimeline } from './timeline'

import process from 'node:process'

import { spawnSync } from 'node:child_process'
import { appendFileSync, copyFileSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'

import { errorMessageFrom } from '@moeru/std'

import { eventGap } from '../app/turn'
import { AppSessionCore } from '../session/app-session'
import { playMacPointer, warpSteps } from '../t3/pointer-macos'
import { recordStage } from '../t3/screencast'
import { movePath, planScriptedUser, takeInputIdleSeconds } from './plan'
import { formatTakeReview, summarizeTake } from './timeline'

export interface TakeOptions {
  model: string
  kind: 'live2d' | 'mmd' | 'vrm'
  watchSeconds: number
  idleSeconds: number
  seed: number
  out: string
}

export interface TakeResult {
  ok: boolean
  timeline?: TakeTimeline
  error?: string
}

/** Pointer moves need a backend that moves the real cursor the main process polls; only the macOS warp is wired. */
function pointerBackend(): ((path: { atMs: number, point: { x: number, y: number } }[]) => Promise<unknown>) | null {
  if (process.platform !== 'darwin')
    return null
  return async path => await playMacPointer(path.flatMap(({ atMs, point }) => warpSteps(point).map(step => ({ ...step, atMs }))))
}

/**
 * Records one unforced desktop take: the model in the stage window at its default size, `watchSeconds` of a scripted
 * user working beside her, then `idleSeconds` without input, as one continuous screencast in real time. Only desktop
 * input is controlled: the input idle time and a quiet, unlocked desktop through the bridge's `holdDesktopInput`, and
 * the real cursor through the platform's warp. Nothing is requested or overridden; Natural, idle activities, cursor
 * and chat attention stay on. Writes `take.mp4`, `states.jsonl`, `events.jsonl`, `user.jsonl`, `timeline.json`,
 * `review.md`, `page-errors.json` and `app.log` to `out`.
 */
export async function runTake(options: TakeOptions, repoRoot: string, signal?: AbortSignal): Promise<TakeResult> {
  mkdirSync(options.out, { recursive: true })
  const log = (line: string) => appendFileSync(join(options.out, 'take.log'), `${new Date().toISOString()} ${line}\n`)
  const total = options.watchSeconds + options.idleSeconds
  const states: TakeStateSample[] = []
  const events: TakeEvent[] = []
  const warp = pointerBackend()
  const session = await AppSessionCore.open({ repoRoot, run: { tool: 'app', label: 'take' }, signal })
  // Ends the desktop, poll and user loops once the recording has its frames, or when the take fails or is cancelled.
  const done = new AbortController()
  const pause = (ms: number) => sleep(ms, undefined, { signal: done.signal }).catch(() => {})
  // The loops, observed the moment they start: a loop that throws (a failed write) never becomes an unhandled rejection.
  let loops: Promise<PromiseSettledResult<unknown>[]> = Promise.resolve([])
  let releaseHold: (() => Promise<unknown>) | null = null
  let stopNavigations: (() => void) | null = null
  try {
    // A dev build opens a detached DevTools window for the stage. When the scripted pointer rests on its element tree,
    // Chromium paints the hovered node's highlight over her page, and the screencast records it.
    const { stage, bridge, initialState } = await session.start({ launch: { env: { APP_DEBUG: '0' } }, bridge: { step: 'ready', timeoutMs: 240_000 }, collectPageErrors: true })
    log(`defaults cursorAttention=${initialState?.cursorAttention} chatAttention=${initialState?.chatAttention} idleActivities=${initialState?.idleActivities}`)
    log(`import ${JSON.stringify(await session.importModel(options.model, options.kind))}`)
    const configured = await bridge.call('configure', { driver: 'natural', idleActivities: true, cursorAttention: true, chatAttention: true }, 30_000)
    log(`configured driver=${configured.driver} modelLoaded=${configured.modelLoaded}`)
    const geometry = await stage.evaluate<{ x: number, y: number, width: number, height: number, display: { x: number, y: number, width: number, height: number } }>(
      `({ x: screenX, y: screenY, width: outerWidth, height: outerHeight, display: { x: screen.availLeft ?? 0, y: screen.availTop ?? 0, width: screen.width, height: screen.height } })`,
    )
    log(`stage window ${JSON.stringify(geometry)}; pointer ${warp ? 'warped' : 'not moved on this platform'}`)
    const { start, steps } = planScriptedUser({ seed: options.seed, watchSeconds: options.watchSeconds, display: geometry.display, avoid: geometry })
    if (warp)
      await warp([{ atMs: 0, point: start }])

    releaseHold = () => bridge.call('holdDesktopInput', { idleSeconds: null }, 5_000).catch(() => {})
    let lastInputMs = 0
    // A main-frame navigation or a refused hold means the page reloaded or lost its bridge: the take is no longer one
    // continuous run.
    let refusedHolds = 0
    let navigations = 0
    await stage.send('Page.enable', {})
    stopNavigations = stage.on('Page.frameNavigated', (params) => {
      if (!(params.frame as { parentId?: string } | undefined)?.parentId)
        navigations++
    })
    let lastSeq = (await bridge.call('events', {}, 10_000)).lastSeq
    const t0 = Date.now()
    const elapsed = () => Date.now() - t0

    // The desktop input the stage reads, every 250 ms: the producer samples at 1 Hz, so each sample carries a fresh value.
    const desktop = (async () => {
      while (!done.signal.aborted) {
        const idleSeconds = takeInputIdleSeconds({ elapsedMs: elapsed(), watchSeconds: options.watchSeconds, idleSeconds: options.idleSeconds, lastInputMs })
        await bridge.call('holdDesktopInput', { idleSeconds }, 5_000).catch((error) => {
          refusedHolds++
          log(`holdDesktopInput failed: ${errorMessageFrom(error)}`)
        })
        await pause(250)
      }
    })()
    const poll = (async () => {
      while (!done.signal.aborted) {
        const state = await bridge.call('state', undefined, 5_000).catch(() => null)
        const row = { t: elapsed() / 1000, state }
        states.push(row)
        appendFileSync(join(options.out, 'states.jsonl'), `${JSON.stringify(row)}\n`)
        const batch = await bridge.call('events', { sinceSeq: lastSeq }, 5_000).catch(() => null)
        if (batch) {
          const gap = eventGap(batch, lastSeq)
          if (gap)
            log(`events lost between ${gap.from} and ${gap.to}`)
          for (const event of batch.events) {
            const row = { ...event, t: (event.time - t0) / 1000 }
            events.push(row)
            appendFileSync(join(options.out, 'events.jsonl'), `${JSON.stringify(row)}\n`)
          }
          lastSeq = batch.lastSeq
        }
        await pause(1_000)
      }
    })()
    const user = (async () => {
      for (const step of steps as ScriptedUserStep[]) {
        await pause(Math.max(0, step.atMs - elapsed()))
        if (done.signal.aborted)
          return
        if (step.kind === 'move' && warp)
          await warp(movePath(step)).catch(error => log(`pointer move failed: ${errorMessageFrom(error)}`))
        lastInputMs = elapsed()
        appendFileSync(join(options.out, 'user.jsonl'), `${JSON.stringify({ t: lastInputMs / 1000, ...step })}\n`)
      }
    })()

    loops = Promise.allSettled([desktop, poll, user])
    log('recording')
    const recording = await recordStage(stage, join(options.out, 'frames'), total, signal)
    done.abort()
    await loops
    await releaseHold()
    log(`recorded ${JSON.stringify(recording)}`)

    // The uncut take at the compositor's frame timing, as constant 60 fps; the frames go once the video holds them.
    const video = join(options.out, 'take.mp4')
    const encode = spawnSync('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', join(options.out, 'frames/recording.ffconcat'), '-fps_mode', 'cfr', '-r', '60', '-c:v', 'libx264', '-crf', '16', '-pix_fmt', 'yuv420p', video], { stdio: 'inherit' })
    const probe = spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', video], { encoding: 'utf8' })
    const duration = probe.status === 0 ? Number((probe.stdout ?? '').trim()) : Number.NaN
    log(`encoded status=${encode.status} duration=${duration}`)
    // The frames stay when the video is missing or short, so the take can be encoded again.
    const encoded = encode.status === 0 && Number.isFinite(duration) && duration > total - 2
    if (encoded)
      rmSync(join(options.out, 'frames'), { recursive: true, force: true })

    const timeline = summarizeTake({ watchSeconds: options.watchSeconds, idleSeconds: options.idleSeconds, states, events })
    writeFileSync(join(options.out, 'timeline.json'), `${JSON.stringify(timeline, null, 2)}\n`)
    const interrupted = navigations > 0 || refusedHolds > 0 ? `\n**Retake.** The stage page navigated ${navigations} times and refused ${refusedHolds} desktop holds (see \`take.log\`): it reloaded or lost the bridge during the take.\n` : ''
    writeFileSync(join(options.out, 'review.md'), `${formatTakeReview(`Take of ${options.model.split('/').at(-1)}`, timeline)}${interrupted}`)
    writeFileSync(join(options.out, 'page-errors.json'), `${JSON.stringify({ errors: session.collector?.errors ?? [], attachErrors: session.collector?.attachErrors ?? [] }, null, 2)}\n`)
    return encoded ? { ok: true, timeline } : { ok: false, timeline, error: `take.mp4 is missing or shorter than ${total} s; the frames are kept` }
  }
  catch (error) {
    const message = errorMessageFrom(error) ?? 'unknown error'
    log(`failed: ${message}`)
    return { ok: false, error: message }
  }
  finally {
    done.abort()
    stopNavigations?.()
    const settled = await loops
    await releaseHold?.()
    const report = await session.teardown()
    for (const loop of settled) {
      if (loop.status === 'rejected')
        log(`take loop failed: ${errorMessageFrom(loop.reason)}`)
    }
    log(`teardown ok=${report.ok}`)
    const appLog = session.run.path('app.log')
    if (existsSync(appLog))
      copyFileSync(appLog, join(options.out, 'app.log'))
  }
}
