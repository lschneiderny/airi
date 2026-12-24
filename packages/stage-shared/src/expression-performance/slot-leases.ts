import type { CatalogEntry, SlotName } from './catalog'
import type { ExpressionRefusal, SlotCommand } from './types'

import { resolveAlias } from './combos'

// Lease rules for every renderer: a slot lease (an expression a slot shows for a while) and an emotion hold
// (`EmotionHoldPerformer`) end by the same speech, hold, muted, and cap rules. `createSlotLeaseTable` runs one
// renderer's three slots by them.

export type SpeechEvent = 'clip-start' | 'clip-end' | 'clip-stopped' | 'turn-end'

export const slotNames: readonly SlotName[] = ['face', 'effect', 'prop']
export const speechEvents: readonly SpeechEvent[] = ['clip-start', 'clip-end', 'clip-stopped', 'turn-end']

/** The `settings.slots` members that bound a lease lifetime, in seconds. */
export interface SlotLeaseSettings {
  afterSpeechShare: number
  unstartedExpiry: number
  holdCap: number
}

/** A transient activation owned by one slot; times share the caller's monotonic clock. */
export interface SlotLease {
  expressionId: string
  claimSequence: number
  turnId: string | null
  activatedAt: number
  holdSeconds: number
  until: 'speech' | 'hold'
  lastClipEndAt: number | null
  sawClipStart: boolean
  /** First turn-end time; later turn-ends never move it. */
  turnEndedAt: number | null
}

export type SlotLeases = Record<SlotName, SlotLease | null>

export function emptyLeases(): SlotLeases {
  return { face: null, effect: null, prop: null }
}

export function createLease(expressionId: string, command: Pick<SlotCommand, 'turnId' | 'holdSeconds' | 'until'>, now: number, claimSequence = 0): SlotLease {
  return {
    expressionId,
    claimSequence,
    turnId: command.turnId ?? null,
    activatedAt: now,
    holdSeconds: command.holdSeconds,
    until: command.until,
    lastClipEndAt: null,
    sawClipStart: false,
    turnEndedAt: null,
  }
}

/** Returns the time the lease ends given its current facts; Infinity never occurs because the cap bounds it. */
export function leaseReleaseAt(lease: SlotLease, muted: boolean, settings: SlotLeaseSettings): number {
  const holdAt = lease.activatedAt + lease.holdSeconds
  let at: number
  if (lease.until === 'hold' || lease.turnId === null || muted)
    at = holdAt
  else if (!lease.sawClipStart)
    // An unmuted speech lease with no clip start
    // waits for speech until activatedAt + max(holdSeconds, unstartedExpiry); a muted lease uses holdSeconds.
    at = lease.turnEndedAt !== null ? holdAt : Math.max(holdAt, lease.activatedAt + settings.unstartedExpiry)
  else if (lease.turnEndedAt === null)
    at = Number.POSITIVE_INFINITY
  else
    // After its speech a lease stays a share of its own hold, so a longer hold also lingers longer.
    at = Math.max(holdAt, (lease.lastClipEndAt ?? lease.turnEndedAt) + settings.afterSpeechShare * lease.holdSeconds)
  return Math.min(at, lease.activatedAt + settings.holdCap)
}

export function isLeaseExpired(lease: SlotLease, now: number, muted: boolean, settings: SlotLeaseSettings): boolean {
  return now >= leaseReleaseAt(lease, muted, settings)
}

/**
 * Applies a speech event to a lease of the same turn; null means the lease is released.
 * An already expired lease is released first, so a late event can never extend it.
 * Terminal events are idempotent and clip-end without a seen clip-start is unrelated.
 */
export function applySpeechEvent(lease: SlotLease, event: SpeechEvent, now: number, muted: boolean, settings: SlotLeaseSettings): SlotLease | null {
  if (isLeaseExpired(lease, now, muted, settings) || event === 'clip-stopped')
    return null
  const ended = lease.turnEndedAt !== null
  switch (event) {
    case 'turn-end':
      return ended ? lease : { ...lease, turnEndedAt: now }
    case 'clip-start':
      return ended ? lease : { ...lease, sawClipStart: true }
    case 'clip-end':
      return ended || !lease.sawClipStart ? lease : { ...lease, lastClipEndAt: now }
  }
}

/** A slot command with an `expressionId` shows that expression; one with `null` releases its slot instead. */
function showsExpression(command: SlotCommand): command is SlotCommand & { expressionId: string } {
  return command.expressionId !== null
}

/** What a renderer gives the lease table. Each state cell is read and written through `value`, so a Vue `Ref` fits. */
export interface SlotLeaseTableContext {
  leases: { value: SlotLeases }
  muted: { value: boolean }
  slotSettings: { value: SlotLeaseSettings }
  catalog: { readonly value: readonly CatalogEntry[] }
  /**
   * Puts the command's expression on `slot`, or returns why it cannot. `batch` is shared by the commands of one
   * `applySlots` call. `release` is the table's own release, for an admission that first frees conflicting slots.
   */
  admit: (slot: SlotName, command: SlotCommand & { expressionId: string }, now: number, batch: Map<string, SlotLease>, release: (slot: SlotName) => boolean) => ExpressionRefusal['reason'] | null
  /** Sets the renderer's expression targets from the current claims. */
  reconcile: (now: number) => void
  setFades: (fadeInSeconds: number, fadeOutSeconds: number) => void
  /** The renderer's warning prefix, without brackets. */
  label: string
}

/**
 * The slot leases of one renderer: commands, speech events, and expiry. The renderer keeps admission, its claims,
 * and its fades. Applying commands, a speech event, and a tick reconcile once at the end; a release alone never does.
 */
export function createSlotLeaseTable(context: SlotLeaseTableContext) {
  const { leases, muted, slotSettings, catalog, admit, reconcile, setFades, label } = context

  /** A trigger owns every spanned slot until any of its leases releases. Returns whether `slot` held a lease. */
  function releaseSlot(slot: SlotName): boolean {
    const lease = leases.value[slot]
    if (!lease)
      return false
    const next = { ...leases.value }
    for (const other of slotNames) {
      if (next[other]?.expressionId === lease.expressionId)
        next[other] = null
    }
    leases.value = next
    return true
  }

  function expireLeases(now: number) {
    for (const slot of slotNames) {
      const lease = leases.value[slot]
      if (lease && isLeaseExpired(lease, now, muted.value, slotSettings.value))
        releaseSlot(slot)
    }
  }

  /** Executes decider output; invalid commands are dropped, never partially applied. */
  function applySlots(commands: readonly SlotCommand[], now: number): ExpressionRefusal[] {
    if (!Number.isFinite(now))
      return []
    const batch = new Map<string, SlotLease>()
    const refusals = new Map<string, ExpressionRefusal>()
    for (const command of commands) {
      const slot = command.slot
      if (!slotNames.includes(slot)) {
        console.warn(`[${label}] Unknown slot dropped:`, slot)
        continue
      }
      if (!showsExpression(command)) {
        releaseSlot(slot)
        continue
      }
      if (!Number.isFinite(command.holdSeconds) || command.holdSeconds < 0 || (command.until !== 'speech' && command.until !== 'hold')) {
        console.warn(`[${label}] Slot command with invalid lifetime dropped:`, command.expressionId)
        continue
      }
      const reason = admit(slot, command, now, batch, releaseSlot)
      if (reason) {
        const entryId = resolveAlias(command.expressionId, catalog.value)
        refusals.set(entryId, { entryId, reason })
      }
    }
    reconcile(now)
    return [...refusals.values()]
  }

  /** Releases every lease whose lifetime ended; the renderer calls it each frame before it composes. */
  function tickLeases(now: number) {
    if (!Number.isFinite(now))
      return
    expireLeases(now)
    reconcile(now)
  }

  /** Only leases of the same turn react; leases without a turn follow their hold rule. */
  function onSpeech(event: SpeechEvent, turnId: string, now: number) {
    if (!Number.isFinite(now) || !speechEvents.includes(event))
      return
    for (const slot of slotNames) {
      const lease = leases.value[slot]
      if (!lease || lease.turnId === null || lease.turnId !== turnId)
        continue
      const next = applySpeechEvent(lease, event, now, muted.value, slotSettings.value)
      if (next === null)
        releaseSlot(slot)
      else
        leases.value = { ...leases.value, [slot]: next }
    }
    expireLeases(now)
    reconcile(now)
  }

  function setMuted(value: boolean) {
    muted.value = value
  }

  function setSlotSettings(settings: SlotLeaseSettings & { fadeInSeconds: number, fadeOutSeconds: number }) {
    slotSettings.value = { afterSpeechShare: settings.afterSpeechShare, unstartedExpiry: settings.unstartedExpiry, holdCap: settings.holdCap }
    setFades(settings.fadeInSeconds, settings.fadeOutSeconds)
  }

  return { releaseSlot, applySlots, tickLeases, onSpeech, setMuted, setSlotSettings }
}
