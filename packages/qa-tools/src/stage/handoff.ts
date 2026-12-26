import type { ProcessLister } from '../env/processes'
import type { AppSessionOpenOptions } from '../session/app-session'
import type { MeasuredSession, MeasuredStage } from './measure'

import process from 'node:process'

import { execFileSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'

import { errorMessageFrom } from '@moeru/std'
import { WALK_URGENCY } from '@proj-airi/motion-driver-humanoid/types'

import { listLiveProcesses } from '../env/processes'
import { AppSessionCore } from '../session/app-session'
import { addExistingArtifacts } from '../session/run-evidence'
import { captureStagePng } from '../t3/screenshot'
import { stageGateThresholds, stageHandOffColumns } from './gates'
import { exitDeadline } from './interrupt'
import { diagnosticsChannel } from './measure'
import { tearDownStage } from './teardown'

/**
 * Column order of a hand-off record's `detailSeries`, one row per measured snapshot, beside `perFrameSeries`: `t` as
 * there; who walks her, her gait mode, root x, z and heading (radians), speed (model units a second) and how much of
 * her pose the travel supplies; the frame's contact skate and the peak since the previous snapshot; each foot's error and
 * pivot (null in the air, or where the scene does not say); the share of feet planted; the director's goal, its reason
 * and urgency, a held goal, the arrival tolerance; and how the last goal ended (`TravelGoalEnd`). Distances are model
 * units; a value the scene does not report is null.
 */
export const stageHandOffDetailColumns = ['t', 'source', 'mode', 'rootX', 'rootZ', 'yaw', 'speed', 'weight', 'skate', 'skatePeak', 'errorL', 'errorR', 'pivotL', 'pivotR', 'contact', 'goalX', 'reason', 'urgency', 'pendingGoalX', 'arrivalTolerance', 'goalEndOutcome', 'goalEndGoalX', 'goalEndReason', 'goalEndDistance'] as const

/** The 3D formats the hand-off walks: the model's extension picks one. */
export type StageHandOffFormat = 'mmd' | 'vrm'

/** `.vrm` walks the VRM stage; anything else is imported as MMD. */
export function handOffFormatOf(model: string): StageHandOffFormat {
  return model.toLowerCase().endsWith('.vrm') ? 'vrm' : 'mmd'
}

export interface StageHandOffRecord {
  kind: 'stage-handoff'
  version: 2
  format: StageHandOffFormat
  model: string
  loadedModelKey: string | null
  /** Why the scenario could not run: one display, hand-off is off on this host, or the walk broke. `null` when it ran. */
  refusal: string | null
  /** Every display's ground line on the row, in model units. */
  reach: { minX: number, maxX: number }[]
  /** Where she stood and the camera origin before the walk. */
  from: { rootX: number, originX: number } | null
  /** The walk goals in order: the middle of the nearest ground line she was not on, then the spot she started from. */
  goals: number[]
  /** She did not settle after a goal within the time limit; the walk ended there. */
  timedOut: boolean
  /**
   * Each leg walked: its goal, the page time she settled (null when she did not), the snapshots that lacked a foot or
   * locomotion measurement and so are in neither series, and how the director's last goal had ended when she settled.
   */
  legs: { goalX: number, settledAt: number | null, unmeasured: number, goalEnd: unknown }[]
  /**
   * The state on the first snapshot she had settled after the last leg: idle with no goal or held goal, the arrival turn
   * made and, on MMD, the legs handed back. `viewWidth` is the stage window's width in DIP.
   */
  final: { rootX: number, originX: number, mode: string, placementX: number | null, placementWidth: number | null, viewWidth: number } | null
  /** A walk timeline in the shape the `stage-walk-skate` gate reads, plus the hand-off columns. */
  perFrameSeries: { columns: readonly string[], rows: unknown[][] }
  /** Every snapshot in `stageHandOffDetailColumns` order, unmeasured ones with nulls. */
  detailSeries: { columns: readonly string[], rows: unknown[][] }
}

interface Plan {
  loadedModelKey: string | null
  refusal: string | null
  reach: { minX: number, maxX: number }[]
  from: StageHandOffRecord['from']
  /** The middle of the nearest ground line she is not on. */
  awayX: number | null
}

interface Leg {
  timedOut: boolean
  settledAt: number | null
  unmeasured: number
  goalEnd: unknown
  /** Where she stands at the end, or null when the last snapshot measured no root. */
  final: StageHandOffRecord['final']
  /** One row per measured snapshot in `stageHandOffColumns` order, with `t` on the page's own clock. */
  rows: [number, ...unknown[]][]
  /** Every snapshot in `stageHandOffDetailColumns` order, unmeasured ones with nulls. */
  details: [number, ...unknown[]][]
}

/** The page-side helpers both expressions share: the diagnostics channel, its commands, and a wait for a snapshot. */
const pagePrelude = `
  const channel = new BroadcastChannel(${JSON.stringify(diagnosticsChannel)})
  const send = (name, value) => channel.postMessage(value === undefined ? { type: 'command', name } : { type: 'command', name, value })
  let latest = null
  let onSnapshot = null
  let record = null
  channel.addEventListener('message', (event) => {
    const snapshot = event.data?.type === 'snapshot' ? event.data.snapshot : null
    if (!snapshot)
      return
    latest = snapshot
    const now = performance.now()
    record?.(snapshot, now)
    onSnapshot?.(snapshot, now)
  })
  const until = (test, timeoutMs, what) => new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      onSnapshot = null
      reject(new Error('timed out after ' + timeoutMs + ' ms waiting for ' + what))
    }, timeoutMs)
    onSnapshot = (snapshot, now) => {
      if (!test(snapshot, now))
        return
      clearTimeout(timer)
      onSnapshot = null
      resolve(now)
    }
  })`

/**
 * The page side of the plan: it waits for her to stand still and for hand-off to turn on, then names where she stands
 * and the middle of the nearest ground line she is not on. That line belongs to a neighbour, so the window has to
 * follow her once each way.
 */
function planExpression(): string {
  return `(async () => {${pagePrelude}
  try {
    await until(s => s.loadedModelKey && s.world && s.locomotion && s.director, 60000, 'a mounted model on the stage world')
    await until(s => s.locomotion.mode === 'idle' && s.director.goalX === null && s.director.pendingGoal === null && s.action.performing === null, 60000, 'her to stand still')
    // The host turns hand-off on once it reports the window origin and the cursor as live, which can follow the mount.
    await until(s => Array.isArray(s.world.reach) && s.world.reach.length > 1, 30000, 'hand-off to turn on').catch(() => {})
    const reach = latest.world.reach ?? []
    const plan = { loadedModelKey: latest.loadedModelKey, reach, from: null, awayX: null }
    if (reach.length < 2)
      return { ...plan, refusal: 'hand-off is off: the row has one display, or the host does not report the window origin and the cursor as live' }
    const fromX = latest.locomotion.position.x
    const away = zone => Math.max(zone.minX - fromX, fromX - zone.maxX)
    const target = reach.filter(zone => away(zone) > 0).sort((a, b) => away(a) - away(b))[0]
    if (!target)
      return { ...plan, refusal: 'her root is on every ground line of the row' }
    return { ...plan, refusal: null, from: { rootX: fromX, originX: latest.world.originX }, awayX: (target.minX + target.maxX) / 2 }
  }
  finally {
    channel.close()
  }
})()`
}

/**
 * The page side of one leg: it requests a debug walk goal and records every snapshot until she has settled: idle with no
 * goal and no held goal, which also means her arrival turn is done, since a scene reports `turning` until then, and on
 * MMD with the library's legs handed back (weight 0). The VRM travel never hands her legs back. A leg that does not settle
 * within `limitMs`, or whose walk never starts, ends timed out with its samples. A snapshot without foot or locomotion
 * measurement is counted in `unmeasured` and left out of `rows`; `details` keeps it with nulls.
 */
export function legExpression(goalX: number, limitMs: number, format: StageHandOffFormat): string {
  return `(async () => {${pagePrelude}
  const goalX = ${JSON.stringify(goalX)}
  const WALK_URGENCY = ${JSON.stringify(WALK_URGENCY)}
  const releases = ${JSON.stringify(format === 'mmd')}
  const rows = []
  const details = []
  let unmeasured = 0
  record = (s, now) => {
    const l = s.locomotion ?? null
    const feet = s.feet ?? null
    const end = l?.goalEnd ?? null
    details.push([now, l?.source ?? null, l?.mode ?? null, l?.position.x ?? null, l?.position.z ?? null, l?.yaw ?? null, l?.speed ?? null, l?.weight ?? null, l?.skateContact ?? null, l?.skateContactPeak ?? null, feet?.errorL ?? null, feet?.errorR ?? null, feet?.pivots?.left ?? null, feet?.pivots?.right ?? null, feet?.contact ?? null, s.director?.goalX ?? null, s.director?.reason ?? null, s.director?.urgency ?? null, s.director?.pendingGoal?.x ?? null, l?.arrivalTolerance ?? null, end?.outcome ?? null, end?.goalX ?? null, end?.reason ?? null, end?.distance ?? null])
    if (!l || !s.world || !feet) {
      unmeasured++
      return
    }
    rows.push([now, l.mode, l.skate, feet.maxError, l.position.x, s.world.originX, goalX, s.characterPlacement?.x ?? null, s.characterPlacement?.width ?? null, l.skateContactPeak])
  }
  const settled = s => s.locomotion && s.director && s.locomotion.mode === 'idle' && s.director.goalX === null && s.director.pendingGoal === null && (!releases || s.locomotion.weight === 0)
  try {
    send('requestGoal', { x: goalX, urgency: WALK_URGENCY })
    let timedOut = false
    const started = await until(s => s.locomotion && s.locomotion.mode !== 'idle', ${Math.min(10_000, limitMs)}, 'the walk to start').then(() => true, () => false)
    const settledAt = started
      ? await until(settled, ${limitMs}, 'her to settle').catch(() => null)
      : null
    timedOut = settledAt === null
    const s = latest
    const final = s?.locomotion && s.world
      ? { rootX: s.locomotion.position.x, originX: s.world.originX, mode: s.locomotion.mode, placementX: s.characterPlacement?.x ?? null, placementWidth: s.characterPlacement?.width ?? null, viewWidth: innerWidth }
      : null
    return { timedOut, settledAt, unmeasured, goalEnd: s?.locomotion?.goalEnd ?? null, rows, details, final }
  }
  finally {
    record = null
    channel.close()
  }
})()`
}

/**
 * Why a leg that settled did not reach `goalX`, or null when she stands within the gate's arrival limit of it. A leg
 * settles once the director has no goal, which a dropped goal also gives, so its end is checked against the goal asked for.
 */
export function settledShort(goalX: number, final: StageHandOffRecord['final']): string | null {
  if (!final)
    return 'she settled with no measured root'
  const miss = Math.abs(final.rootX - goalX)
  return miss <= stageGateThresholds.handOffArrivalMax
    ? null
    : `she settled ${miss.toPrecision(4)} from goal ${goalX.toPrecision(4)} (limit <= ${stageGateThresholds.handOffArrivalMax})`
}

/**
 * Moves the pointer of the QA display session this process runs in to two positions away from her.
 *
 * A KWin session reports the cursor as live only after it has seen the pointer at two positions, and hand-off stays
 * off until then. A headless session has no hand on the mouse, so the scenario supplies the two positions.
 */
function wakeSessionPointer(repoRoot: string): void {
  const name = process.env.AIRI_QA_DISPLAY_SESSION
  if (process.platform !== 'linux' || !name)
    return
  for (const [x, y] of [[40, 40], [80, 60]])
    execFileSync('pnpm', ['--silent', '--dir', repoRoot, 'qa:display', 'pointer', String(x), String(y), '--name', name], { stdio: 'ignore', timeout: 30_000 })
}

/**
 * Captures every output of the QA display session into `file`, so the picture shows which display she is on. The stage
 * screenshot shows the window's content only. A session that cannot capture (no `spectacle`, not KWin) is skipped.
 */
function captureSessionDisplay(repoRoot: string, file: string): void {
  const name = process.env.AIRI_QA_DISPLAY_SESSION
  if (process.platform !== 'linux' || !name)
    return
  try {
    execFileSync('pnpm', ['--silent', '--dir', repoRoot, 'qa:display', 'shot', file, '--name', name], { stdio: 'ignore', timeout: 60_000 })
  }
  catch {
    // The record and the stage screenshot stand without it.
  }
}

/** The app session, process table and clock of a hand-off. Tests pass fakes. */
export interface HandOffDeps {
  openSession: (options: AppSessionOpenOptions) => Promise<MeasuredSession & Pick<AppSessionCore<MeasuredStage>, 'bounded'>>
  listProcesses: ProcessLister
  sleep: (ms: number, signal?: AbortSignal) => Promise<void>
}

const realDeps: HandOffDeps = {
  openSession: options => AppSessionCore.open(options),
  listProcesses: listLiveProcesses,
  sleep: (ms, signal) => delay(ms, undefined, { signal }),
}

/**
 * Walks her to another display and back in a fresh desktop stage session and records both crossings.
 *
 * Use when:
 * - The session has more than one display, as in `pnpm qa:display run --outputs 2 -- pnpm qa:stage handoff ...`
 *
 * Returns:
 * - The record `qa:stage gate` judges with `stage-handoff` and `stage-walk-skate`, and the run directory with the app
 *   log, a screenshot of the stage window after the walk, and, in a KWin QA display, a capture of every output
 *
 * `onRecord` receives the record before the app is torn down, so a teardown fault does not lose it. An abort of
 * `signal` ends the walk, and the teardown gets 45 s from it.
 */
export async function runHandOff(options: { repoRoot: string, model: string, limitSeconds: number, signal: AbortSignal, log: (line: string) => void, onRecord: (record: StageHandOffRecord) => void }, deps: HandOffDeps = realDeps): Promise<{ record: StageHandOffRecord, runDir: string, teardownOk: boolean }> {
  const selfPids = [process.pid, process.ppid]
  const deadline = exitDeadline(options.signal, deps.sleep)
  const session = await deps.openSession({ repoRoot: options.repoRoot, run: { tool: 'stage', label: 'handoff' }, selfPids, signal: options.signal })
  const { run } = session
  const format = handOffFormatOf(options.model)
  const record: StageHandOffRecord = { kind: 'stage-handoff', version: 2, format, model: options.model, loadedModelKey: null, refusal: 'the app did not reach the walk', reach: [], from: null, goals: [], timedOut: false, legs: [], final: null, perFrameSeries: { columns: stageHandOffColumns, rows: [] }, detailSeries: { columns: stageHandOffDetailColumns, rows: [] } }
  try {
    // The desktop stage is enabled the way the setting saves it, so the launch goes through `selectHostMode`.
    const { stage } = await session.start({
      stageHost: 'desktop',
      // The profile starts on the model's renderer, so the import does not switch the stage page to another one.
      stageRenderer: format,
      launch: { script: 'dev' },
      collectPageErrors: true,
      bridge: { step: 'the bridge', timeoutMs: 300_000 },
    })
    await session.importModel(options.model, format)
    wakeSessionPointer(options.repoRoot)
    const limitMs = options.limitSeconds * 1000
    try {
      const plan = await session.whileRunning('the hand-off plan', stage.evaluate<Plan>(planExpression(), 180_000))
      Object.assign(record, { loadedModelKey: plan.loadedModelKey, refusal: plan.refusal, reach: plan.reach, from: plan.from })
      if (plan.refusal === null && plan.from && plan.awayX !== null) {
        record.goals = [plan.awayX, plan.from.rootX]
        let startAt: number | null = null
        for (const [index, goalX] of record.goals.entries()) {
          const leg = await session.whileRunning('the hand-off walk', stage.evaluate<Leg>(legExpression(goalX, limitMs, format), limitMs + 60_000))
          startAt ??= leg.rows[0]?.[0] ?? 0
          const origin = startAt
          record.perFrameSeries.rows.push(...leg.rows.map(([t, ...rest]) => [Math.round(t - origin), ...rest]))
          record.detailSeries.rows.push(...leg.details.map(([t, ...rest]) => [Math.round(t - origin), ...rest]))
          record.legs.push({ goalX, settledAt: leg.settledAt === null ? null : Math.round(leg.settledAt - origin), unmeasured: leg.unmeasured, goalEnd: leg.goalEnd })
          record.final = leg.final
          record.timedOut = leg.timedOut
          // Every output of the session, taken while she stands on the display this leg walked to.
          captureSessionDisplay(options.repoRoot, run.path(index === 0 ? 'display-away.png' : 'display-back.png'))
          if (leg.timedOut)
            break
          const short = settledShort(goalX, leg.final)
          if (short !== null) {
            record.refusal = `leg ${index + 1}: ${short}`
            break
          }
        }
      }
    }
    catch (error) {
      // A walk that broke is evidence too: the record says why, and the screenshot shows where she is.
      record.refusal = errorMessageFrom(error) ?? 'the hand-off walk failed'
    }
    await session.bounded(captureStagePng(stage, run.path('stage.png')))
  }
  catch (error) {
    record.refusal = errorMessageFrom(error) ?? record.refusal
  }
  let teardownOk = false
  try {
    // Each write is attempted, so a full QA volume does not also lose the record the caller keeps elsewhere.
    const failures: unknown[] = []
    for (const write of [
      () => writeFileSync(run.path('handoff.json'), `${JSON.stringify(record, null, 1)}\n`),
      () => options.onRecord(record),
    ]) {
      try {
        write()
      }
      catch (error) {
        failures.push(error)
      }
    }
    if (failures.length > 0)
      throw failures[0]
  }
  finally {
    teardownOk = await tearDownStage(session, { repoRoot: options.repoRoot, selfPids, what: 'the hand-off', log: options.log, listProcesses: deps.listProcesses, deadline })
    deadline.dispose()
  }
  addExistingArtifacts(run, ['handoff.json', 'stage.png', 'display-away.png', 'display-back.png', 'app.log'])
  const ok = record.refusal === null && !record.timedOut && teardownOk
  run.finish({ exitCode: ok ? 0 : 1, summary: record.refusal ?? (record.timedOut ? 'She did not settle after a goal in time' : 'She walked to the other display and back') })
  return { record, runDir: run.dir, teardownOk }
}
