import type { EffectScope } from 'vue'

import type { LeadershipSource, LeaderTenureHolder } from './leader-tenure'

import { afterEach, describe, expect, it, vi } from 'vitest'
import { nextTick, onScopeDispose, ref, watch } from 'vue'

import { LeaderTenure } from './leader-tenure'

/** A leadership source whose role the test flips. Like the synced runtime, it reports the current role on subscribe. */
function createLeadership(initiallyLeader: boolean) {
  let isLeader = initiallyLeader
  const listeners = new Set<(isLeader: boolean) => void>()
  const source: LeadershipSource = {
    onLeadershipChange(listener) {
      listeners.add(listener)
      listener(isLeader)
      return () => listeners.delete(listener)
    },
  }
  return {
    source,
    listeners,
    set(next: boolean) {
      isLeader = next
      for (const listener of listeners)
        listener(next)
    },
  }
}

/** A holder that logs its starts and stops under `name` and keeps the scope of each term it was given. */
function recordingHolder(name: string, log: string[]) {
  const terms: EffectScope[] = []
  const holder: LeaderTenureHolder = {
    lead(term) {
      terms.push(term)
      log.push(`start ${name}`)
      onScopeDispose(() => log.push(`stop ${name}`))
    },
  }
  return { holder, terms }
}

const tenures: LeaderTenure[] = []

afterEach(() => {
  for (const tenure of tenures.splice(0))
    tenure.dispose()
  vi.restoreAllMocks()
})

function hold(source: LeadershipSource, holders: readonly LeaderTenureHolder[]) {
  const tenure = new LeaderTenure(source, holders)
  tenures.push(tenure)
  return tenure
}

describe('leaderTenure', () => {
  it('starts the holders in the given order when the window already leads', () => {
    const log: string[] = []
    const leadership = createLeadership(true)

    hold(leadership.source, ['state', 'situation', 'mind'].map(name => recordingHolder(name, log).holder))

    expect(log).toEqual(['start state', 'start situation', 'start mind'])
  })

  it('stops the holders in the reverse order when the window stops leading', () => {
    const log: string[] = []
    const leadership = createLeadership(true)
    hold(leadership.source, ['state', 'situation', 'mind'].map(name => recordingHolder(name, log).holder))
    log.length = 0

    leadership.set(false)

    expect(log).toEqual(['stop mind', 'stop situation', 'stop state'])
  })

  it('starts nothing in a follower until it is elected', () => {
    const log: string[] = []
    const leadership = createLeadership(false)
    hold(leadership.source, [recordingHolder('state', log).holder])

    expect(log).toEqual([])
    leadership.set(true)
    expect(log).toEqual(['start state'])
  })

  it('gives each holder a new scope for each term, and ends the scope with its term', () => {
    const log: string[] = []
    const leadership = createLeadership(true)
    const state = recordingHolder('state', log)
    hold(leadership.source, [state.holder])

    leadership.set(false)
    leadership.set(true)

    expect(state.terms).toHaveLength(2)
    expect(state.terms[0]).not.toBe(state.terms[1])
    expect(state.terms[0]!.active).toBe(false)
    expect(state.terms[1]!.active).toBe(true)
    expect(log).toEqual(['start state', 'stop state', 'start state'])
  })

  it('ignores a repeated role, so a term starts and stops once', () => {
    const log: string[] = []
    const leadership = createLeadership(true)
    hold(leadership.source, [recordingHolder('state', log).holder])

    leadership.set(true)
    leadership.set(false)
    leadership.set(false)

    expect(log).toEqual(['start state', 'stop state'])
  })

  it('stops the watches a holder created during its term', async () => {
    const leadership = createLeadership(true)
    const source = ref(0)
    const seen: number[] = []
    hold(leadership.source, [{ lead: () => void watch(source, value => seen.push(value)) }])

    source.value = 1
    await nextTick()
    leadership.set(false)
    source.value = 2
    await nextTick()

    expect(seen).toEqual([1])
  })

  it('tells work that continues after an await that its term ended', async () => {
    const leadership = createLeadership(true)
    const ready = Promise.withResolvers<void>()
    const connected: boolean[] = []
    hold(leadership.source, [{
      async lead(term) {
        await ready.promise
        connected.push(term.active)
      },
    }])

    leadership.set(false)
    ready.resolve()
    await ready.promise
    await Promise.resolve()

    expect(connected).toEqual([false])
  })

  it('ends the term and stops listening when disposed', () => {
    const log: string[] = []
    const leadership = createLeadership(true)
    const tenure = hold(leadership.source, ['state', 'situation'].map(name => recordingHolder(name, log).holder))
    log.length = 0

    tenure.dispose()
    leadership.set(true)

    expect(log).toEqual(['stop situation', 'stop state'])
    expect(leadership.listeners.size).toBe(0)
  })

  it('stops the earlier holders when a later one fails to stop', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const log: string[] = []
    const leadership = createLeadership(true)
    hold(leadership.source, [
      recordingHolder('state', log).holder,
      { lead: () => onScopeDispose(() => { throw new Error('fixture failure') }) },
    ])

    leadership.set(false)

    expect(log).toEqual(['start state', 'stop state'])
  })

  it('starts the later holders when one fails, and stops the failed one with the term', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const log: string[] = []
    const leadership = createLeadership(true)
    hold(leadership.source, [
      recordingHolder('state', log).holder,
      {
        lead() {
          onScopeDispose(() => log.push('stop failing'))
          throw new Error('fixture failure')
        },
      },
      recordingHolder('mind', log).holder,
    ])

    expect(log).toEqual(['start state', 'start mind'])
    leadership.set(false)
    expect(log).toEqual(['start state', 'start mind', 'stop mind', 'stop failing', 'stop state'])
  })
})
