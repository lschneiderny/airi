import type { MindIntent, MindStage, PerformerCapabilities } from '@proj-airi/character-mind'
import type { IdleReport, IdleView } from '@proj-airi/motion-driver-natural/idle-schedule'

import type { IdleRequestOutcome, IdleRequestReport, StagePerformerIdentity } from './idle-requests'

import { CharacterMind, MindHost } from '@proj-airi/character-mind'
import { describe, expect, it, vi } from 'vitest'

import { IDLE_REQUEST_CONFIRM_MS, IDLE_REQUEST_EXPIRE_MS, IdleRequestLedger, IdleRequestTracker } from './idle-requests'

const natural: PerformerCapabilities = { posture: true, face: true, gaze: true, gestures: [], body: false }
const idleView: IdleView = {
  drive: { energy: 0, valence: 0, tension: 0, sleepiness: 0, solitude: 0, rate: 1 },
  active: true,
  mode: 'idle',
  away: false,
  blocked: false,
  current: null,
  errand: null,
}

/** A window's mind and host, with stages whose performers the test swaps. */
function windowWithMind() {
  let nowMs = 10_000
  const mind = new CharacterMind({ seed: 7, clock: () => nowMs })
  const host = new MindHost(mind, () => () => {})
  const performers = new Map<MindStage, () => StagePerformerIdentity | null>()
  const tracker = new IdleRequestTracker(mind, () => {
    const stage = host.newest()
    return stage && { stage, performer: performers.get(stage)?.() ?? null }
  }, () => nowMs)

  function attach(model = 'rig') {
    const orders: MindIntent[] = []
    let performer: StagePerformerIdentity | null = { controller: {}, model }
    const lent: MindStage = { capabilities: () => natural, perform: intent => orders.push(intent), seed: () => {} }
    performers.set(lent, () => performer)
    const handle = host.attach(lent)
    handle.report([{ kind: 'view', view: idleView }])
    return {
      handle,
      /** The id of the newest requested act order this stage received. */
      lastOrder: () => orders.filter(order => order.kind === 'idle-act' && order.requested).at(-1)!.id,
      setPerformer: (next: StagePerformerIdentity | null) => {
        performer = next
      },
      report: (...reports: IdleReport[]) => handle.report(reports),
    }
  }

  function request(requestId: string, kind: 'yawn' | 'stretch' = 'yawn') {
    const outcomes: IdleRequestOutcome[] = []
    tracker.request({ requestId, kind }, outcome => outcomes.push(outcome))
    return outcomes
  }

  return {
    mind,
    host,
    tracker,
    attach,
    request,
    advance: (ms: number) => {
      nowMs += ms
    },
  }
}

describe('idle request tracker', () => {
  it('declines at once when the mind refuses before dispatch: idle activities off, or no stage', () => {
    const off = windowWithMind()
    off.attach()
    off.mind.receive({ kind: 'behavior', idleActivities: false, touchReactions: true, chatAttention: true })
    expect(off.request('a')).toEqual([{ kind: 'declined', reason: 'idle-activities-off' }])

    const empty = windowWithMind()
    expect(empty.request('a')).toEqual([{ kind: 'declined', reason: 'no-posture' }])
  })

  it('follows a dispatched request to its start and end, and ignores an unrelated autonomous act', () => {
    const { attach, request } = windowWithMind()
    const stage = attach('ForBOOTH')
    const outcomes = request('a')
    stage.report(
      { kind: 'started', intentId: 'autonomous', seq: 1, act: 'zone-out' },
      { kind: 'ended', seq: 1, act: 'zone-out', how: 'released' },
      { kind: 'started', intentId: stage.lastOrder(), seq: 2, act: 'yawn' },
    )
    stage.report({ kind: 'ended', seq: 2, act: 'yawn', how: 'finished' })
    expect(outcomes).toEqual([{ kind: 'dispatched', model: 'ForBOOTH' }, { kind: 'started' }, { kind: 'finished' }])
  })

  it('declines with the performer\'s reason when it refuses the order', () => {
    const { attach, request } = windowWithMind()
    const stage = attach()
    const outcomes = request('a')
    stage.report({ kind: 'refused', intentId: stage.lastOrder(), reason: 'blocked' })
    expect(outcomes.at(-1)).toEqual({ kind: 'declined', reason: 'blocked' })
  })

  it('ends the first of two rapid requests as interrupted when the second replaces it', () => {
    const { attach, request } = windowWithMind()
    const stage = attach()
    const first = request('a')
    stage.report({ kind: 'started', intentId: stage.lastOrder(), seq: 1, act: 'yawn' })
    const second = request('b', 'stretch')
    stage.report(
      { kind: 'ended', seq: 1, act: 'yawn', how: 'released' },
      { kind: 'started', intentId: stage.lastOrder(), seq: 2, act: 'stretch' },
    )
    expect(first.slice(1)).toEqual([{ kind: 'started' }, { kind: 'interrupted', reason: 'released' }])
    expect(second.slice(1)).toEqual([{ kind: 'started' }])
  })

  it('gives the outcome only to the newest stage and model at dispatch', () => {
    const { attach, request, tracker } = windowWithMind()
    const older = attach()
    const beforeStart = request('a')
    const orderId = older.lastOrder()
    // A newer stage takes over before the start; the older stage's late start is not heard.
    const newer = attach()
    older.report({ kind: 'started', intentId: orderId, seq: 1, act: 'yawn' })
    expect(beforeStart.slice(1)).toEqual([{ kind: 'unconfirmed', reason: 'stage-changed' }])

    const afterStart = request('b')
    newer.report({ kind: 'started', intentId: newer.lastOrder(), seq: 1, act: 'yawn' })
    newer.setPerformer({ controller: {}, model: 'reloaded' })
    tracker.check()
    expect(afterStart.slice(1)).toEqual([{ kind: 'started' }, { kind: 'interrupted', reason: 'model-changed' }])
    expect(tracker.watching).toBe(false)
  })

  it('gives up a dispatched request that neither starts nor is refused, so the window stops checking it', () => {
    const { attach, request, tracker, advance } = windowWithMind()
    attach()
    const outcomes = request('a')
    advance(IDLE_REQUEST_EXPIRE_MS - 1)
    tracker.check()
    expect(tracker.watching).toBe(true)
    advance(1)
    tracker.check()
    expect(outcomes.slice(1)).toEqual([{ kind: 'unconfirmed', reason: 'no-answer' }])
    expect(tracker.watching).toBe(false)
  })

  it('reports unconfirmed at once when no performer can take the order', () => {
    const { attach, request } = windowWithMind()
    const stage = attach()
    stage.setPerformer(null)
    expect(request('a')).toEqual([{ kind: 'unconfirmed', reason: 'no-performer' }])
  })
})

describe('idle request ledger', () => {
  function lab() {
    let now = 0
    const timers: { at: number, fire: () => void, cancelled: boolean }[] = []
    const ledger = new IdleRequestLedger({
      now: () => now,
      after: (ms, fire) => {
        const timer = { at: now + ms, fire, cancelled: false }
        timers.push(timer)
        return () => {
          timer.cancelled = true
        }
      },
      changed: vi.fn(),
      prefix: 'lab',
    })
    return {
      ledger,
      advance(ms: number) {
        now += ms
        for (const timer of timers.filter(each => !each.cancelled && each.at <= now)) {
          timer.cancelled = true
          timer.fire()
        }
      },
      report: (requestId: string, outcome: IdleRequestOutcome, source = 'main'): IdleRequestReport => ({ requestId, source, outcome }),
    }
  }

  it('marks a click unconfirmed after two seconds without a start or refusal, even once dispatched, and keeps later reports apart', () => {
    const { ledger, advance, report } = lab()
    const silent = ledger.click('yawn')
    const dispatched = ledger.click('stretch')
    ledger.report(report(dispatched.requestId, { kind: 'dispatched', model: 'rig' }))
    advance(IDLE_REQUEST_CONFIRM_MS - 1)
    expect(ledger.entries.map(entry => entry.status)).toEqual(['dispatched', 'waiting'])
    advance(1)
    expect(ledger.entries.map(entry => [entry.status, entry.reason])).toEqual([['unconfirmed', 'no-answer'], ['unconfirmed', 'no-answer']])

    ledger.report(report(silent.requestId, { kind: 'started' }))
    expect(ledger.entries[1]).toMatchObject({ status: 'unconfirmed', late: [{ kind: 'started' }] })
  })

  it('keeps a started request open past the deadline, and records how long it played', () => {
    const { ledger, advance, report } = lab()
    const { requestId } = ledger.click('yawn')
    ledger.report(report(requestId, { kind: 'dispatched', model: 'rig' }))
    advance(100)
    ledger.report(report(requestId, { kind: 'started' }))
    advance(5000)
    expect(ledger.entries[0].status).toBe('started')
    ledger.report(report(requestId, { kind: 'finished' }))
    expect(ledger.entries[0]).toMatchObject({ status: 'finished', model: 'rig', playedSeconds: 5 })
  })

  it('keeps to the first window that answers, ignores requests it did not send, and never reopens a final status', () => {
    const { ledger, report } = lab()
    const { requestId } = ledger.click('yawn')
    ledger.report(report('elsewhere', { kind: 'started' }))
    ledger.report(report(requestId, { kind: 'declined', reason: 'mode' }))
    ledger.report(report(requestId, { kind: 'dispatched', model: 'other' }, 'second-window'))
    ledger.report(report(requestId, { kind: 'started' }))
    expect(ledger.entries).toEqual([expect.objectContaining({
      status: 'declined',
      reason: 'mode',
      model: null,
      late: [{ kind: 'dispatched', model: 'other' }, { kind: 'started' }],
    })])
  })
})
