import type { IdleView } from '@proj-airi/motion-driver-natural/idle-schedule'

import type { PerformerCapabilities } from './capabilities'
import type { MindStage, MindStageIntent, MindStageSeed } from './host'

import { describe, expect, it } from 'vitest'

import { NO_CAPABILITIES } from './capabilities'
import { MindHost } from './host'
import { nextIdleWakeAt } from './idle'
import { CharacterMind } from './mind'

const natural: PerformerCapabilities = { posture: true, face: true, gaze: true, gestures: [], body: true }
const idleView: IdleView = {
  drive: { energy: 0, valence: 0, tension: 0, sleepiness: 0, solitude: 0, rate: 1 },
  active: true,
  mode: 'idle',
  away: false,
  blocked: false,
  current: null,
  errand: null,
}

function stage(capabilities: () => PerformerCapabilities = () => natural) {
  const performed: MindStageIntent[] = []
  const seeds: MindStageSeed[] = []
  const lent: MindStage = { capabilities, perform: intent => performed.push(intent), seed: seed => seeds.push(seed) }
  return { lent, performed, seeds }
}

/** A host on a manual clock whose one armed wake the test fires. */
function hosted() {
  let nowMs = 10_000
  const mind = new CharacterMind({ seed: 7, clock: () => nowMs })
  let armed: { atMs: number, wake: () => void } | null = null
  const host = new MindHost(mind, (atMs, wake) => {
    const entry = { atMs, wake }
    armed = entry
    return () => {
      if (armed === entry)
        armed = null
    }
  })
  const heard: unknown[] = []
  mind.onStep(({ stimuli }) => heard.push(...stimuli.map(stimulus => stimulus.kind === 'idle' ? stimulus.reports : stimulus.kind)))
  return {
    mind,
    host,
    heard,
    armedAt: () => armed?.atMs ?? null,
    fire() {
      const due = armed!
      armed = null
      nowMs = due.atMs
      due.wake()
    },
  }
}

describe('mind host', () => {
  it('routes idle acts to every stage whoever stepped the mind, and takes idle reports only from the newest', () => {
    const { mind, host } = hosted()
    const older = stage()
    const newer = stage()
    const olderHandle = host.attach(older.lent)
    const newerHandle = host.attach(newer.lent)
    expect(host.newest()).toBe(newer.lent)

    olderHandle.report([{ kind: 'view', view: idleView }])
    expect(mind.state.idle.view).toBeNull()
    newerHandle.report([{ kind: 'view', view: idleView }])
    expect(mind.state.idle.view).toEqual(idleView)

    const [intent] = mind.receive({ kind: 'idle-play', act: 'yawn' })
    expect(intent).toMatchObject({ kind: 'idle-act', act: 'yawn' })
    expect(older.performed).toEqual([intent])
    expect(newer.performed).toEqual([intent])
  })

  it('seeds a stage on attach and when it regains posture or a body, and holds the view dormant while posture is lost', () => {
    const { mind, host, heard } = hosted()
    let capabilities = natural
    const lent = stage(() => capabilities)
    const handle = host.attach(lent.lent)
    expect(lent.seeds).toEqual([{ away: false, refractories: mind.refractories(), moodLevel: expect.any(Function), settled: false }])
    expect(heard).toEqual(['performer'])
    handle.report([{ kind: 'view', view: idleView }])

    capabilities = { ...natural, posture: false }
    handle.sync()
    // Reports under another driver keep the latest view but do not reach the mind.
    handle.report([{ kind: 'view', view: { ...idleView, mode: 'listening' } }])
    capabilities = natural
    handle.sync()

    expect(heard).toEqual([
      'performer',
      [{ kind: 'view', view: idleView }],
      'performer',
      [{ kind: 'view', view: expect.objectContaining({ drive: null }) }],
      'performer',
      [{ kind: 'view', view: { ...idleView, mode: 'listening' } }],
    ])
    expect(lent.seeds.slice(1)).toEqual([{ moodLevel: expect.any(Function), settled: false }])

    // A new scene is seeded again with what the stage declares.
    handle.sync({ reseed: true })
    expect(lent.seeds).toHaveLength(3)
  })

  it('replays the view of an older stage that lost posture, became the newest, and got posture back', () => {
    const { mind, host } = hosted()
    let olderCapabilities = natural
    const older = host.attach(stage(() => olderCapabilities).lent)
    older.report([{ kind: 'view', view: idleView }])
    const newer = host.attach(stage().lent)
    olderCapabilities = { ...natural, posture: false }
    older.sync()
    newer.detach()
    expect(mind.state.idle.view).toEqual(expect.objectContaining({ drive: null }))

    olderCapabilities = natural
    older.sync()
    expect(mind.state.idle.view).toEqual(idleView)
  })

  it('hands a reset no view while a newer stage has yet to report, even one that attached without posture', () => {
    const { host, heard } = hosted()
    host.attach(stage().lent).report([{ kind: 'view', view: idleView }])
    host.attach(stage().lent)
    heard.length = 0
    host.reset({ pacing: null })
    expect(heard).toEqual(['performer'])

    let capabilities: PerformerCapabilities = { ...natural, posture: false }
    const handle = host.attach(stage(() => capabilities).lent)
    capabilities = natural
    handle.sync()
    heard.length = 0
    host.reset({ pacing: null })
    expect(heard).toEqual(['performer'])
  })

  it('starts a reset mind from the stages\' capabilities, the replayed stimuli, an open away span, and the latest view', () => {
    const { mind, host, heard } = hosted()
    const lent = stage()
    host.attach(lent.lent).report([{ kind: 'view', view: idleView }])
    mind.receive({ kind: 'presence', away: true, wake: null })
    heard.length = 0

    host.reset({ pacing: null }, [{ kind: 'music', playing: true }])

    expect(heard).toEqual(['performer', 'music', 'presence', [{ kind: 'view', view: idleView }]])
    expect(lent.seeds.at(-1)).toEqual({ settled: false, refractories: mind.refractories() })
    expect(mind.state.presence.away).toBe(true)
  })

  it('wakes the mind at its idle deadline, hands the decided act to the stages, and tells the mind the dormant view when the newest stage detaches', () => {
    const { mind, host, heard, armedAt, fire } = hosted()
    const lent = stage()
    const handle = host.attach(lent.lent)
    handle.report([{ kind: 'view', view: idleView }])
    expect(armedAt()).toBe(nextIdleWakeAt(mind.state.idle))

    fire()
    expect(heard.at(-1)).toBe('idle-wake')
    expect(lent.performed).toEqual([expect.objectContaining({ kind: 'idle-act', requested: false })])

    handle.detach()
    expect(host.newest()).toBeUndefined()
    expect(mind.state.performer).toEqual(NO_CAPABILITIES)
    expect(mind.state.idle.view).toEqual(expect.objectContaining({ drive: null }))
    host.dispose()
    expect(armedAt()).toBeNull()
  })
})
