import { runInThisContext } from 'node:vm'

import { afterEach, describe, expect, it } from 'vitest'

import { diagnosticsChannel, scenarioExpression } from './measure'

interface Posted { name: string, walkedMs: number | null, distance: number | null }

/**
 * A stage that answers the scenario's commands on the diagnostics channel the way the director and library travel do:
 * a goal walks her 21 units through `starting` and 1.4 s of `walking`, a full clip holds the goal and stops her on the
 * spot, and Stop clip issues the held goal. Every command is logged with how long she had walked and how far the goal
 * still was.
 */
function fakeStage() {
  const channel = new BroadcastChannel(diagnosticsChannel)
  const startedAt = performance.now()
  const state = { x: 0, mode: 'idle', goalEnd: null as null | { outcome: string, goalX: number, rootX: number }, goalX: null as number | null, pending: null as number | null, walkingSince: null as number | null, performing: null as null | { name: string, phase: string, since: number } }
  const posted: Posted[] = []
  channel.onmessage = (event: MessageEvent) => {
    const message = event.data as { type: string, name: string, value?: { x?: number, name?: string } }
    if (message.type !== 'command')
      return
    const now = performance.now()
    const goal = state.goalX ?? state.pending
    posted.push({ name: message.name, walkedMs: state.walkingSince === null ? null : now - state.walkingSince, distance: goal === null ? null : Math.abs(goal - state.x) })
    if (message.name === 'requestGoal') {
      if (state.performing)
        state.pending = message.value!.x!
      else
        state.goalX = message.value!.x!
    }
    else if (message.name === 'playClip') {
      state.pending = state.goalX
      state.goalX = null
      state.performing = { name: message.value!.name!, phase: 'settling', since: now }
    }
    else if (message.name === 'stopClip') {
      state.performing = null
      state.goalX = state.pending
      state.pending = null
    }
  }
  let last = startedAt
  const timer = setInterval(() => {
    const now = performance.now()
    const dt = now - last
    last = now
    if (state.performing?.phase === 'settling' && now - state.performing.since > 40)
      state.performing.phase = 'playing'
    if (state.performing || state.goalX === null) {
      state.mode = 'idle'
      state.walkingSince = null
    }
    else {
      if (state.mode === 'idle')
        state.mode = 'starting'
      else if (state.mode === 'starting')
        state.mode = 'walking'
      if (state.mode === 'walking')
        state.walkingSince ??= now
      // 21 units in 1.4 s of walking.
      const step = Math.sign(state.goalX - state.x) * Math.min(Math.abs(state.goalX - state.x), 15 * dt / 1000)
      state.x += state.mode === 'walking' ? step : 0
      if (Math.abs(state.goalX - state.x) < 1e-6) {
        state.goalEnd = { outcome: 'arrived', goalX: state.goalX, rootX: state.x }
        state.goalX = null
      }
    }
    channel.postMessage({
      type: 'snapshot',
      snapshot: {
        loadedModelKey: 'fake',
        world: { ground: { minX: 0, maxX: 30 }, unitsPerDip: 0.035 },
        locomotion: { mode: state.mode, enabled: !state.performing || state.performing.phase === 'settling', skate: 0, skateContactPeak: 0, position: { x: state.x } },
        director: { goalX: state.goalX, goalEnd: state.goalEnd, pendingGoal: state.pending === null ? null : { x: state.pending } },
        action: { performing: state.performing && { name: state.performing.name, layer: 'full', phase: state.performing.phase }, lastActionSeq: 0, refusal: null },
        feet: { maxError: 0 },
      },
    })
  }, 10)
  const close = () => {
    clearInterval(timer)
    channel.close()
  }
  return { posted, close }
}

describe('stage scenario action-preempt', () => {
  let stage: ReturnType<typeof fakeStage> | null = null
  afterEach(() => stage?.close())

  it('posts playClip on the first walking sample, so the goal it holds is still distant when the clip stops (issue 480)', async () => {
    stage = fakeStage()
    const collected = await runInThisContext(scenarioExpression('action-preempt', 'dance-long', 0.2)) as { timedOut: boolean, goal: { x: number }, resume: { heldX: number, goalX: number, fromX: number, end: { outcome: string, rootX: number } } }
    const play = stage.posted.find(entry => entry.name === 'playClip')!
    const stop = stage.posted.find(entry => entry.name === 'stopClip')!

    expect(collected.goal.x).toBeCloseTo(21)
    expect(play.walkedMs).toBeLessThan(100)
    expect(stop.distance).toBeGreaterThan(10)
    expect(collected.timedOut).toBe(false)
    // The record follows the resumed walk to its end.
    expect(collected.resume.heldX).toBe(collected.goal.x)
    expect(collected.resume.goalX).toBe(collected.goal.x)
    expect(collected.resume.fromX).toBeLessThan(11)
    expect(collected.resume.end).toMatchObject({ outcome: 'arrived', rootX: collected.goal.x })
  })
})
