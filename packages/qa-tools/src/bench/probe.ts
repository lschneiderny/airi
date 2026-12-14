import type { CdpClient } from '@proj-airi/scenarios-stage-tamagotchi-electron/runtime/remote-debug'
import type { MeasuredIntervals } from '@proj-airi/stage-ui-mmd/composables/mmd/frame-metrics'
import type { MMDMotionSnapshot } from '@proj-airi/stage-ui-mmd/stores'

import { setTimeout } from 'node:timers/promises'

import { captureSnapshot, postCaptureCommand } from '../stage/capture-channel'

export type MMDPhysicsSnapshot = NonNullable<MMDMotionSnapshot['animation']['physics']>
export type MMDPhysicsBackend = MMDPhysicsSnapshot['backend']

/**
 * The stage side of a matched secondary-solver bench run, over the motion diagnostics channel of the stage window:
 * the QA physics backend, the exact frame intervals of the measured span, and the walk.
 */

/** Asks the stage to install `backend` on the next model load; development builds only. Post it before the import. */
export async function requestPhysicsBackend(stage: CdpClient, backend: MMDPhysicsBackend): Promise<void> {
  await postCaptureCommand(stage, { type: 'command', name: 'setDebugFlag', value: { flag: 'physicsBackend', value: backend } })
}

async function mountedSnapshot(stage: CdpClient): Promise<MMDMotionSnapshot> {
  const { snapshot } = await captureSnapshot(stage)
  if (!snapshot?.loadedModelKey)
    throw new Error('the stage published no snapshot of a mounted MMD model')
  return snapshot
}

/** The installed physics service; throws unless it is `backend`, so a run on the wrong solver never counts. */
export async function readPhysics(stage: CdpClient, backend: MMDPhysicsBackend): Promise<MMDPhysicsSnapshot> {
  const { physics } = (await mountedSnapshot(stage)).animation
  if (!physics)
    throw new Error('the stage reports no installed physics service; the app predates the QA backend flag or physics never started')
  if (physics.backend !== backend)
    throw new Error(`the stage runs ${physics.backend} physics, not ${backend}`)
  return physics
}

export async function startFrameMeasurement(stage: CdpClient): Promise<void> {
  await postCaptureCommand(stage, { type: 'command', name: 'startMeasurement' })
}

/** Stops the frame measurement and returns its frame count and exact intervals. */
export async function stopFrameMeasurement(stage: CdpClient): Promise<MeasuredIntervals & { frames: number }> {
  await postCaptureCommand(stage, { type: 'command', name: 'stopMeasurement' })
  // The next snapshot (10 Hz) carries the stopped measurement.
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const { measurement } = await mountedSnapshot(stage)
    if (measurement?.state === 'done') {
      if (!measurement.intervals)
        throw new Error('the stopped frame measurement has no intervals; the app predates them')
      return { frames: measurement.frames, ...measurement.intervals }
    }
    await setTimeout(100)
  }
  throw new Error('the frame measurement did not stop')
}

export interface WalkResult {
  /** Goals the bench requested. */
  readonly goals: number
  /** Polls that saw her walking. */
  readonly walkingPolls: number
  readonly polls: number
}

/** Whether she stands with no goal pending, the condition for requesting the next one. */
function standing(snapshot: MMDMotionSnapshot): boolean {
  return (!snapshot.locomotion || snapshot.locomotion.mode === 'idle') && !snapshot.director?.pendingGoal && snapshot.director?.goalX == null
}

/**
 * Walks her between two goals `legLengths` leg lengths either side of where she starts, clamped to the ground, for
 * `seconds`: each time she stands with no goal pending, it requests the other end. Polls every 500 ms.
 */
export async function walkBackAndForth(stage: CdpClient, options: { seconds: number, legLengths: number, signal: AbortSignal }): Promise<WalkResult> {
  const start = await mountedSnapshot(stage)
  if (!start.world || !start.locomotion || !start.rig?.legLength)
    throw new Error('the stage cannot walk: its snapshot has no world, locomotion or leg length')
  const { minX, maxX } = start.world.ground
  const reach = options.legLengths * start.rig.legLength
  const ends = [start.locomotion.position.x - reach, start.locomotion.position.x + reach].map(x => Math.max(minX, Math.min(maxX, x)))
  if (ends[1] - ends[0] < start.rig.legLength)
    throw new Error('the ground is narrower than one leg length; she cannot walk')
  const deadline = Date.now() + options.seconds * 1000
  let goals = 0
  let walkingPolls = 0
  let polls = 0
  let next = 0
  while (Date.now() < deadline) {
    const snapshot = await mountedSnapshot(stage)
    polls += 1
    if (snapshot.locomotion && snapshot.locomotion.mode !== 'idle')
      walkingPolls += 1
    if (standing(snapshot)) {
      await postCaptureCommand(stage, { type: 'command', name: 'requestGoal', value: { x: ends[next], urgency: 0.5 } })
      next = 1 - next
      goals += 1
    }
    await setTimeout(Math.max(0, Math.min(500, deadline - Date.now())), undefined, { signal: options.signal })
  }
  return { goals, walkingPolls, polls }
}
