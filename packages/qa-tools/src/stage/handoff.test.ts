import type { HandOffDeps, StageHandOffRecord } from './handoff'

import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runInThisContext } from 'node:vm'

import { afterEach, describe, expect, it } from 'vitest'

import { createRun } from '../evidence/run'
import { handOffFormatOf, legExpression, runHandOff, settledShort } from './handoff'
import { diagnosticsChannel } from './measure'

interface Frame {
  mode: string
  goalX: number | null
  weight?: number
  feet?: boolean
}

/**
 * A stage that answers the leg's goal request with `frames`, one snapshot every 5 ms, then repeats the last frame. The
 * leg reads them over the same BroadcastChannel the app uses.
 */
function stage(frames: readonly Frame[]) {
  const channel = new BroadcastChannel(diagnosticsChannel)
  let timer: ReturnType<typeof setInterval> | undefined
  channel.addEventListener('message', (event: MessageEvent) => {
    if (event.data?.type !== 'command' || event.data.name !== 'requestGoal' || timer)
      return
    let index = 0
    timer = setInterval(() => {
      const frame = frames[Math.min(index++, frames.length - 1)]!
      channel.postMessage({ type: 'snapshot', snapshot: {
        loadedModelKey: 'model',
        locomotion: { mode: frame.mode, skate: 0.01, skateContact: 0.01, skateContactPeak: 0.02, position: { x: 1, z: 0 }, yaw: 0, speed: 0, weight: frame.weight ?? 1, source: 'library', arrivalTolerance: 0.2, goalEnd: null },
        feet: frame.feet === false ? null : { maxError: 0.03, errorL: 0.03, errorR: 0, contact: 1, pivots: { left: 'heel', right: null } },
        world: { originX: 0 },
        director: { goalX: frame.goalX, pendingGoal: null, reason: frame.goalX === null ? 'stay' : 'debug', urgency: 0.5 },
        characterPlacement: { x: 10, width: 100 },
      } })
    }, 5)
  })
  return { close: () => {
    clearInterval(timer)
    channel.close()
  } }
}

/** Runs the page side of one leg here, as the app's page would. */
function leg(limitMs: number, format: 'mmd' | 'vrm') {
  return runInThisContext(legExpression(1, limitMs, format)) as Promise<{ timedOut: boolean, settledAt: number | null, unmeasured: number, rows: unknown[][], details: unknown[][], final: { mode: string } | null }>
}

const stages: { close: () => void }[] = []
afterEach(() => {
  stages.splice(0).forEach(running => running.close())
})

describe('hand-off leg', () => {
  // The page reads the window width for the record.
  Object.assign(globalThis, { innerWidth: 1920 })

  it('keeps recording through the arrival turn and ends only once she has settled', async () => {
    stages.push(stage([
      { mode: 'walking', goalX: 1 },
      { mode: 'walking', goalX: 1 },
      // The director has let the goal go; the arrival turn is still to come, so this idle is no settle.
      { mode: 'idle', goalX: 1 },
      { mode: 'turning', goalX: null },
      { mode: 'turning', goalX: null },
      { mode: 'idle', goalX: null },
    ]))
    const result = await leg(2_000, 'vrm')
    expect(result.timedOut).toBe(false)
    expect(result.settledAt).not.toBeNull()
    expect(result.final?.mode).toBe('idle')
    expect(result.rows.map(row => row[1])).toEqual(['walking', 'walking', 'idle', 'turning', 'turning', 'idle'])
    expect(result.details).toHaveLength(result.rows.length)
  })

  it('waits on MMD for the library to hand her legs back', async () => {
    stages.push(stage([
      { mode: 'walking', goalX: 1 },
      { mode: 'idle', goalX: null, weight: 0.5 },
      { mode: 'idle', goalX: null, weight: 0.2 },
      { mode: 'idle', goalX: null, weight: 0 },
    ]))
    const result = await leg(2_000, 'mmd')
    expect(result.timedOut).toBe(false)
    expect(result.rows).toHaveLength(4)
  })

  it('fails a leg in which she never settles, keeping every sample, and counts unmeasured snapshots', async () => {
    stages.push(stage([
      { mode: 'walking', goalX: 1 },
      { mode: 'walking', goalX: 1, feet: false },
      { mode: 'turning', goalX: null },
    ]))
    const result = await leg(200, 'vrm')
    expect(result.timedOut).toBe(true)
    expect(result.settledAt).toBeNull()
    expect(result.unmeasured).toBe(1)
    expect(result.final?.mode).toBe('turning')
    expect(result.rows.length).toBeGreaterThan(10)
    expect(result.rows.every(row => row[1] !== 'idle')).toBe(true)
    expect(result.details).toHaveLength(result.rows.length + 1)
    expect(result.details.find(row => row[10] === null)?.slice(10, 15)).toEqual([null, null, null, null, null])
  })

  it('keeps the samples of a leg whose walk never starts', async () => {
    stages.push(stage([{ mode: 'idle', goalX: null }]))
    const result = await leg(200, 'vrm')
    expect(result.timedOut).toBe(true)
    expect(result.settledAt).toBeNull()
    expect(result.rows.length).toBeGreaterThan(10)
  })
})

describe('settledShort', () => {
  const final = (rootX: number) => ({ rootX, originX: 0, mode: 'idle', placementX: 10, placementWidth: 100, viewWidth: 1920 })

  it('passes a leg that settled within the arrival limit and names one that settled elsewhere', () => {
    expect(settledShort(3, final(3.1))).toBeNull()
    expect(settledShort(3, final(2.5))).toMatch(/settled 0\.5000 from goal 3\.000/)
    expect(settledShort(3, null)).toMatch(/no measured root/)
  })
})

describe('runHandOff', () => {
  it('writes its record before the teardown, so a teardown that throws does not lose it', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'qa-handoff-'))
    try {
      const run = createRun({ repoRoot: dir, tool: 'stage', label: 'handoff', readGitState: () => ({ gitSha: 'c0ffee', dirty: false }) })
      let written: StageHandOffRecord | undefined
      let writtenAtTeardown: { given?: StageHandOffRecord, file: unknown } | undefined
      const deps: HandOffDeps = {
        openSession: async () => ({
          run,
          app: undefined,
          tracked: [],
          profileDir: run.profileDir,
          start: async () => { throw new Error('fake launch failure') },
          importModel: async () => ({ modelId: 'imported' }),
          whileRunning: async (_step, work) => await work,
          bounded: async work => await work,
          teardown: async () => {
            writtenAtTeardown = { given: written, file: JSON.parse(readFileSync(run.path('handoff.json'), 'utf8')) }
            throw new Error('fake teardown failure')
          },
        }),
        listProcesses: async () => [],
        sleep: async () => {},
      }

      const result = await runHandOff({ repoRoot: dir, model: '/home/user/avatar.vrm', limitSeconds: 1, signal: new AbortController().signal, log: () => {}, onRecord: (record) => {
        written = record
      } }, deps)

      expect(writtenAtTeardown?.given).toMatchObject({ kind: 'stage-handoff', refusal: 'fake launch failure' })
      expect(writtenAtTeardown?.file).toMatchObject({ kind: 'stage-handoff', refusal: 'fake launch failure' })
      expect(result.teardownOk).toBe(false)
    }
    finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('writes the --out record when the copy in the run folder fails, and throws that failure after the teardown', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'qa-handoff-'))
    try {
      const run = createRun({ repoRoot: dir, tool: 'stage', label: 'handoff', readGitState: () => ({ gitSha: 'c0ffee', dirty: false }) })
      // A folder in the copy's place fails its write.
      mkdirSync(run.path('handoff.json'))
      const steps: string[] = []
      const deps: HandOffDeps = {
        openSession: async () => ({
          run,
          app: undefined,
          tracked: [],
          profileDir: run.profileDir,
          start: async () => { throw new Error('fake launch failure') },
          importModel: async () => ({ modelId: 'imported' }),
          whileRunning: async (_step, work) => await work,
          bounded: async work => await work,
          teardown: async () => {
            steps.push('teardown')
            throw new Error('fake teardown failure')
          },
        }),
        listProcesses: async () => [],
        sleep: async () => {},
      }

      await expect(runHandOff({ repoRoot: dir, model: '/home/user/avatar.vrm', limitSeconds: 1, signal: new AbortController().signal, log: () => {}, onRecord: record => steps.push(`record: ${record.refusal}`) }, deps)).rejects.toThrow('EISDIR')

      expect(steps).toEqual(['record: fake launch failure', 'teardown'])
    }
    finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('handOffFormatOf', () => {
  it('walks a .vrm file on the VRM stage and anything else as MMD', () => {
    expect(handOffFormatOf('/home/user/a.VRM')).toBe('vrm')
    expect(handOffFormatOf('/home/user/model.pmx')).toBe('mmd')
    expect(handOffFormatOf('/home/user/model-folder')).toBe('mmd')
  })
})
