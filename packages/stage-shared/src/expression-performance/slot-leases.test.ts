import type { CatalogEntry } from './catalog'
import type { SlotLease, SlotLeases, SlotLeaseSettings } from './slot-leases'
import type { ExpressionRefusal, SlotCommand } from './types'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { applySpeechEvent, createLease, createSlotLeaseTable, emptyLeases, isLeaseExpired, leaseReleaseAt } from './slot-leases'

const settings: SlotLeaseSettings = { afterSpeechShare: 0.5, unstartedExpiry: 10, holdCap: 15 }

function speechLease(holdSeconds = 1.2, turnId = 'A'): SlotLease {
  return createLease('smile', { turnId, holdSeconds, until: 'speech' }, 0)
}

function apply(lease: SlotLease | null, event: Parameters<typeof applySpeechEvent>[1], now: number, muted = false) {
  return lease && applySpeechEvent(lease, event, now, muted, settings)
}

describe('slot lease lifetimes', () => {
  it('keeps a long speech lease until its speech ends, plus half of its hold', () => {
    let lease = apply(speechLease(), 'clip-start', 0.1)
    lease = apply(lease, 'clip-end', 5)
    lease = apply(lease, 'clip-start', 5.1)
    expect(isLeaseExpired(lease!, 9, false, settings)).toBe(false)
    lease = apply(lease, 'clip-end', 9.8)
    expect(isLeaseExpired(lease!, 9.9, false, settings)).toBe(false)
    lease = apply(lease, 'turn-end', 10)
    expect(leaseReleaseAt(lease!, false, settings)).toBeCloseTo(10.4)
    expect(isLeaseExpired(lease!, 10.39, false, settings)).toBe(false)
    expect(isLeaseExpired(lease!, 10.41, false, settings)).toBe(true)
  })

  it('respects the minimum hold for short speech', () => {
    let lease = apply(speechLease(1.2), 'clip-start', 0.1)
    lease = apply(lease, 'clip-end', 0.5)
    lease = apply(lease, 'turn-end', 0.6)
    expect(leaseReleaseAt(lease!, false, settings)).toBe(1.2)
  })

  it('releases a muted lease after the hold', () => {
    const lease = speechLease(1.2)
    expect(leaseReleaseAt(lease, true, settings)).toBe(1.2)
    expect(isLeaseExpired(lease, 1.19, true, settings)).toBe(false)
    expect(isLeaseExpired(lease, 1.2, true, settings)).toBe(true)
  })

  it('does not release a fresh unstarted lease on an unrelated clip end', () => {
    const lease = speechLease(1.2)
    expect(apply(lease, 'clip-end', 2)).toBe(lease)
    expect(isLeaseExpired(lease, 2, false, settings)).toBe(false)
  })

  it('applies the hold rule once the unstarted expiry passes', () => {
    const lease = speechLease(1.2)
    expect(leaseReleaseAt(lease, false, settings)).toBe(10)
    expect(isLeaseExpired(lease, 9.99, false, settings)).toBe(false)
    expect(isLeaseExpired(lease, 10, false, settings)).toBe(true)
  })

  it('ignores a repeated turn end', () => {
    let lease = apply(speechLease(), 'clip-start', 0.1)
    lease = apply(lease, 'clip-end', 4)
    const first = apply(lease, 'turn-end', 4.1)
    const second = apply(first, 'turn-end', 4.2)
    expect(second).toBe(first)
    expect(leaseReleaseAt(second!, false, settings)).toBeCloseTo(4.6)
  })

  it('releases immediately on clip-stopped', () => {
    const lease = apply(speechLease(), 'clip-start', 0.1)
    expect(apply(lease, 'clip-stopped', 0.2)).toBeNull()
  })

  it('never extends a lease that already ended', () => {
    const lease = apply(speechLease(), 'clip-start', 0.1)
    const ended = apply(lease, 'turn-end', 3)
    expect(apply(ended, 'clip-start', 4)).toBeNull()
    expect(apply(lease, 'clip-start', 15)).toBeNull()
  })

  it('caps every lifetime', () => {
    const lease = apply(speechLease(), 'clip-start', 0.1)
    expect(leaseReleaseAt(lease!, false, settings)).toBe(15)
    expect(leaseReleaseAt(createLease('smile', { holdSeconds: 40, until: 'hold' }, 2), false, settings)).toBe(17)
  })

  it('makes leases without a turn follow the hold rule', () => {
    const lease = createLease('smile', { holdSeconds: 3, until: 'speech' }, 2)
    expect(leaseReleaseAt(lease, false, settings)).toBe(5)
  })
})

describe('slot lease table', () => {
  afterEach(() => vi.restoreAllMocks())

  /** A renderer whose admission puts a fresh lease on the commanded slot, as MMD's does. */
  function table(catalog: CatalogEntry[] = []) {
    const leases = { value: emptyLeases() }
    const reconcile = vi.fn<(now: number) => void>()
    const admit = vi.fn((slot: SlotCommand['slot'], command: SlotCommand & { expressionId: string }, now: number): ExpressionRefusal['reason'] | null => {
      leases.value = { ...leases.value, [slot]: createLease(command.expressionId, command, now) }
      return null
    })
    const subject = createSlotLeaseTable({
      leases,
      muted: { value: false },
      slotSettings: { value: settings },
      catalog: { value: catalog },
      admit,
      reconcile,
      setFades: () => {},
      label: 'test-store',
    })
    return { leases, reconcile, admit, subject }
  }

  function spanned(): SlotLeases {
    const trigger = createLease('wink-combo', { turnId: 'A', holdSeconds: 2, until: 'speech' }, 0)
    return { face: trigger, effect: { ...trigger }, prop: createLease('hat', { holdSeconds: 2, until: 'hold' }, 0) }
  }

  it('releases every slot its trigger spans and leaves reconciling to the caller', () => {
    const { leases, reconcile, subject } = table()
    leases.value = spanned()
    expect(subject.releaseSlot('effect')).toBe(true)
    expect(leases.value.face).toBeNull()
    expect(leases.value.effect).toBeNull()
    expect(leases.value.prop?.expressionId).toBe('hat')
    expect(subject.releaseSlot('effect')).toBe(false)
    expect(reconcile).not.toHaveBeenCalled()
  })

  it('releases a lease on a tick once its hold ends, then reconciles', () => {
    const { leases, reconcile, subject } = table()
    subject.applySlots([{ slot: 'prop', expressionId: 'hat', holdSeconds: 2, until: 'hold' }], 0)
    subject.tickLeases(1.9)
    expect(leases.value.prop?.expressionId).toBe('hat')
    subject.tickLeases(2)
    expect(leases.value.prop).toBeNull()
    expect(reconcile).toHaveBeenLastCalledWith(2)
  })

  it.each([
    ['an unknown slot', JSON.parse('{"slot":"hair","expressionId":"smile","holdSeconds":1,"until":"hold"}'), 'Unknown slot dropped:', 'hair'],
    ['a negative hold', { slot: 'face', expressionId: 'smile', holdSeconds: -1, until: 'hold' }, 'Slot command with invalid lifetime dropped:', 'smile'],
    ['a non-finite hold', { slot: 'face', expressionId: 'smile', holdSeconds: Number.NaN, until: 'hold' }, 'Slot command with invalid lifetime dropped:', 'smile'],
    // Deliberately malformed boundary data, not a production type escape.
    ['an unknown until', JSON.parse('{"slot":"face","expressionId":"smile","holdSeconds":1,"until":"forever"}'), 'Slot command with invalid lifetime dropped:', 'smile'],
  ] satisfies [string, SlotCommand, string, string][])('drops a command with %s and warns with the renderer label', (_name, command, message, value) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { leases, admit, subject } = table()
    expect(subject.applySlots([command], 0)).toEqual([])
    expect(admit).not.toHaveBeenCalled()
    expect(leases.value).toEqual(emptyLeases())
    expect(warn).toHaveBeenCalledExactlyOnceWith(`[test-store] ${message}`, value)
  })

  it('returns one refusal per entry its admission refuses, under the entry id an alias names', () => {
    const smile: CatalogEntry = { id: 'smile', label: 'smile', kind: 'face', group: null, confirmed: true, exposedToLlm: true, mappings: [], fileName: 'smile.exp3.json', parameterIds: ['smile'], aliases: ['grin'] }
    const { admit, subject } = table([smile])
    admit.mockReturnValue('missing-asset')
    expect(subject.applySlots([
      { slot: 'face', expressionId: 'grin', holdSeconds: 1, until: 'hold' },
      { slot: 'effect', expressionId: 'smile', holdSeconds: 1, until: 'hold' },
    ], 0)).toEqual([{ entryId: 'smile', reason: 'missing-asset' }])
  })

  it('ignores a non-finite time without a warning or a change', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { leases, reconcile, admit, subject } = table()
    leases.value = spanned()
    const before = leases.value
    for (const now of [Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(subject.applySlots([{ slot: 'face', expressionId: null, holdSeconds: 0, until: 'hold' }, JSON.parse('{"slot":"hair","expressionId":"smile","holdSeconds":1,"until":"hold"}')], now)).toEqual([])
      subject.tickLeases(now)
      subject.onSpeech('clip-stopped', 'A', now)
    }
    expect(leases.value).toBe(before)
    expect(admit).not.toHaveBeenCalled()
    expect(reconcile).not.toHaveBeenCalled()
    expect(warn).not.toHaveBeenCalled()
  })

  it('applies a speech event to the leases of its own turn only', () => {
    const { leases, reconcile, subject } = table()
    leases.value = spanned()
    subject.onSpeech('clip-stopped', 'B', 0.5)
    expect(leases.value).toEqual(spanned())
    subject.onSpeech('clip-stopped', 'A', 0.5)
    expect(leases.value.face).toBeNull()
    expect(leases.value.effect).toBeNull()
    expect(leases.value.prop?.expressionId).toBe('hat')
    expect(reconcile).toHaveBeenLastCalledWith(0.5)
  })
})
