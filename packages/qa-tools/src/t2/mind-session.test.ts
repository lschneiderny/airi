import type { MindActivityEvent } from './mind-activity'
import type { MindSession, MindSessionOptions } from './mind-session'
import type { T2Runtime } from './runner'

import process from 'node:process'

import { existsSync } from 'node:fs'

import { beforeAll, describe, expect, it } from 'vitest'

import { defaultCorePath } from './core-node'
import { anchorDeviation, runMindSession } from './mind-session'
import { loadT2Runtime } from './runner'
import { measureRigScreenProfile } from './screen-motion'

const rigRoot = process.env.AIRI_QA_RIG_FORBOOTH
const corePath = process.env.AIRI_QA_CUBISM_CORE ?? defaultCorePath
const skipReason = !rigRoot
  ? 'AIRI_QA_RIG_FORBOOTH is not set; rigs are local-only and never committed'
  : !existsSync(corePath) ? `the Cubism core is missing at ${corePath}; set AIRI_QA_CUBISM_CORE` : undefined
if (skipReason)
  console.info(`[qa-tools] T2 mind tests skipped: ${skipReason}`)

/** The kind, origin, act and ending of every event but the opening mode, for comparing timelines. */
function outline(events: readonly MindActivityEvent[]) {
  return events.flatMap(event => event.kind === 'mode'
    ? []
    : [[event.kind, 'origin' in event ? event.origin : null, 'act' in event ? event.act : null, 'how' in event ? event.how : null]])
}

function starts(session: MindSession, origin: 'autonomous' | 'manual') {
  return session.events.filter((event): event is Extract<MindActivityEvent, { kind: 'start' }> => event.kind === 'start' && event.origin === origin)
}

describe.skipIf(skipReason)('t2 mind session on the ForBOOTH rig', () => {
  let runtime: T2Runtime
  /** The first two minutes of seed 1 idle without requests: the plain timeline the other cases change. */
  let plain: MindSession
  const run = (options: Partial<MindSessionOptions> = {}) => runMindSession(runtime, { seed: 1, seconds: 120, mode: 'idle', ...options })
  const firstStart = () => starts(plain, 'autonomous')[0]

  beforeAll(async () => {
    runtime = await loadT2Runtime({ rigRoot, corePath })
    plain = run()
  }, 60_000)

  it('replays the same seed and inputs to the same timeline and trace, and another seed to another', () => {
    const again = run()

    expect(again.events).toEqual(plain.events)
    expect(JSON.stringify(again.trace)).toBe(JSON.stringify(plain.trace))
    expect(outline(run({ seed: 2 }).events)).not.toEqual(outline(plain.events))
  }, 60_000)

  it('starts an act on the mind\'s own deadline, finishes it and releases it to the next', () => {
    const autonomous = starts(plain, 'autonomous')
    expect(autonomous.length).toBeGreaterThanOrEqual(2)
    const first = autonomous[0]
    const order = plain.events.find(event => event.kind === 'order' && event.intentId === first.intentId)
    const end = plain.events.find(event => event.kind === 'end' && event.seq === first.seq)

    expect(order).toMatchObject({ requested: false })
    expect(end).toMatchObject({ how: 'finished' })
    expect(autonomous[1].at).toBeGreaterThan(end!.at)
  })

  it('lets an emotion interrupt a running act and goes on scheduling after it', () => {
    const at = firstStart().at + 1
    // The held emotion keeps her busy for a while, so the session runs long enough to see the schedule resume.
    const session = run({ seconds: 300, events: [{ kind: 'emotion', at, emotion: 'happy', band: 'clear', source: 'act' }] })
    const end = session.events.find(event => event.kind === 'end' && event.seq === firstStart().seq)

    expect(end).toMatchObject({ how: 'released' })
    expect(end!.at).toBeLessThan(at + 0.1)
    expect(starts(session, 'autonomous').some(start => start.at > at)).toBe(true)
  }, 60_000)

  it('plays a manual request in place of a running autonomous act and keeps their origins apart', () => {
    const at = firstStart().at + 1
    const session = run({ script: [{ at, kind: 'play', act: 'check-in' }] })

    expect(session.events.find(event => event.kind === 'end' && event.seq === firstStart().seq)).toMatchObject({ how: 'released' })
    expect(starts(session, 'manual')).toEqual([expect.objectContaining({ act: 'check-in' })])
    expect(starts(session, 'autonomous').every(start => start.act !== 'check-in' || start.at !== starts(session, 'manual')[0].at)).toBe(true)
  }, 60_000)

  it('reports a request she is too busy for as refused, not started', () => {
    const session = run({ seconds: 40, events: [{ kind: 'mode', at: 20, mode: 'talking' }], script: [{ at: 30, kind: 'play', act: 'check-in' }] })

    expect(session.events.filter(event => event.kind === 'refused')).toEqual([expect.objectContaining({ origin: 'manual', act: 'check-in' })])
    expect(starts(session, 'manual')).toEqual([])
  }, 60_000)

  it('decides nothing while idle activities are off, declines requests then, and recovers when they return', () => {
    const session = run({
      seconds: 300,
      script: [{ at: 0, kind: 'idle-activities', enabled: false }, { at: 30, kind: 'play', act: 'check-in' }, { at: 150, kind: 'idle-activities', enabled: true }],
    })
    const before = session.events.filter(event => event.at < 150 && event.kind !== 'mode')

    expect(before).toEqual([
      expect.objectContaining({ kind: 'request', act: 'check-in', at: 30 }),
      expect.objectContaining({ kind: 'declined', intentKind: 'idle-act', reason: 'disabled', at: 30 }),
    ])
    expect(starts(session, 'autonomous').length).toBeGreaterThan(0)
  }, 60_000)

  it.each(['check-in', 'peer', 'look-up', 'fly-follow'] as const)('moves the head anchor away from the paired base idle during %s, less while the user works', (act) => {
    const profile = measureRigScreenProfile(runtime)
    const deviation = (mode: 'idle' | 'watching') => {
      const common = { seconds: 30, mode, profile, hz: 60 }
      const played = run({ ...common, script: [{ at: 3, kind: 'play', act }] })
      const start = starts(played, 'manual')[0]
      const end = played.events.find(event => event.kind === 'end' && event.seq === start.seq)!
      return anchorDeviation(played, run({ ...common, mind: false }), start.at, end.at, 60)!
    }
    const idle = deviation('idle')
    const watching = deviation('watching')

    // ForBOOTH passes every head control, so its anchor follows the head and not the face.
    expect(idle).toBeGreaterThan(0.3)
    expect(watching).toBeGreaterThan(0.15)
    expect(watching).toBeLessThan(idle)
  }, 120_000)

  it.each(['check-in', 'peer', 'look-up', 'fly-follow'] as const)('releases %s at once when an emotion interrupts it and gives the head back', (act) => {
    const profile = measureRigScreenProfile(runtime)
    const at = 4.5
    const common = { seconds: 30, mode: 'idle' as const, profile, hz: 60, events: [{ kind: 'emotion' as const, at, emotion: 'happy' as const, band: 'clear' as const, source: 'act' as const }] }
    const played = run({ ...common, script: [{ at: 3, kind: 'play', act }] })
    const base = run({ ...common, mind: false })
    const start = starts(played, 'manual')[0]
    const end = played.events.find(event => event.kind === 'end' && event.seq === start.seq)!
    const apart = (time: number) => {
      const frame = Math.round(time * 60)
      return Math.hypot(played.anchor!.x[frame] - base.anchor!.x[frame], played.anchor!.y[frame] - base.anchor!.y[frame])
    }

    expect(end).toMatchObject({ how: 'released' })
    expect(end.at).toBeLessThan(at + 0.1)
    // The act had moved the head when the emotion came, and 3 s later the head is where the base idle has it.
    expect(apart(end.at)).toBeGreaterThan(0.1)
    expect(apart(end.at + 3)).toBeLessThan(0.05)
  }, 120_000)

  it('starts no idle act in the paired base idle of the same scenario', () => {
    const base = run({ mind: false })

    expect(outline(base.events)).toEqual([])
  }, 60_000)
})
