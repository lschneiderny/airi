import { AWAY_INPUT_IDLE_SECONDS, WATCHING_INPUT_IDLE_SECONDS } from '@proj-airi/stage-shared/performance-state'
import { describe, expect, it } from 'vitest'

import { movePath, planScriptedUser, takeInputIdleSeconds } from './plan'

const display = { x: 0, y: 0, width: 1440, height: 900 }
const avoid = { x: 1215, y: 244, width: 225, height: 300 }

describe('planScriptedUser', () => {
  it('replays the same user for the same seed and another for a different seed', () => {
    const first = planScriptedUser({ seed: 3, watchSeconds: 300, display, avoid })
    expect(planScriptedUser({ seed: 3, watchSeconds: 300, display, avoid })).toEqual(first)
    expect(planScriptedUser({ seed: 4, watchSeconds: 300, display, avoid })).not.toEqual(first)
  })

  it('keeps the input idle time under the watching threshold for the whole watching span', () => {
    const { steps } = planScriptedUser({ seed: 1, watchSeconds: 300, display, avoid })
    const inputs = steps.map(step => step.kind === 'move' ? step.atMs + step.durationMs : step.atMs)
    let last = 0
    for (const at of [...inputs, 300_000]) {
      expect((at - last) / 1000).toBeLessThan(WATCHING_INPUT_IDLE_SECONDS)
      last = at
    }
    expect(steps.at(-1)!.atMs).toBeLessThan(300_000)
  })

  it('moves the pointer only beside the stage window, never over it', () => {
    const { start, steps } = planScriptedUser({ seed: 7, watchSeconds: 300, display, avoid })
    const moves = steps.filter(step => step.kind === 'move')
    expect(moves.length).toBeGreaterThan(5)
    for (const point of [start, ...moves.map(move => move.to)]) {
      const inside = point.x >= avoid.x - 30 && point.x <= avoid.x + avoid.width + 30 && point.y >= avoid.y - 30 && point.y <= avoid.y + avoid.height + 30
      expect(inside).toBe(false)
    }
  })
})

describe('takeInputIdleSeconds', () => {
  it('counts from the last input while watching', () => {
    expect(takeInputIdleSeconds({ elapsedMs: 12_500, watchSeconds: 300, idleSeconds: 300, lastInputMs: 10_000 })).toBe(2.5)
  })

  it('starts the idle span at the watching threshold and ends it before the away threshold', () => {
    expect(takeInputIdleSeconds({ elapsedMs: 300_000, watchSeconds: 300, idleSeconds: 300, lastInputMs: 299_000 })).toBe(WATCHING_INPUT_IDLE_SECONDS)
    const end = takeInputIdleSeconds({ elapsedMs: 600_000, watchSeconds: 300, idleSeconds: 300, lastInputMs: 299_000 })
    expect(end).toBeLessThan(AWAY_INPUT_IDLE_SECONDS)
    expect(end).toBe(AWAY_INPUT_IDLE_SECONDS - 10)
  })

  it('runs at real time when the idle span fits before the away threshold', () => {
    expect(takeInputIdleSeconds({ elapsedMs: 160_000, watchSeconds: 100, idleSeconds: 120, lastInputMs: 0 })).toBe(WATCHING_INPUT_IDLE_SECONDS + 60)
  })
})

describe('movePath', () => {
  it('starts at the origin and lands exactly on the target', () => {
    const path = movePath({ atMs: 0, kind: 'move', from: { x: 10, y: 20 }, to: { x: 410, y: 620 }, durationMs: 500 })
    expect(path[0].point).toEqual({ x: 10, y: 20 })
    expect(path.at(-1)).toEqual({ atMs: 500, point: { x: 410, y: 620 } })
  })
})
