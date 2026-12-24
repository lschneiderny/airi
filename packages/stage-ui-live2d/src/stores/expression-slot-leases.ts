import type { CatalogEntry, ExpressionRefusal, SlotCommand, SlotLease, SlotLeases, SlotLeaseSettings, SlotName } from '@proj-airi/stage-shared/expression-performance'
import type { ComputedRef, Ref } from 'vue'

import type { ExpressionComposer } from '../composables/live2d/expression/compose'

import { createLease, createSlotLeaseTable, entrySlots, expandEntry, resolveAlias, slotNames } from '@proj-airi/stage-shared/expression-performance'

export interface SlotLeaseContext {
  catalog: ComputedRef<CatalogEntry[]>
  manualActive: Ref<string[]>
  leases: Ref<SlotLeases>
  muted: Ref<boolean>
  slotSettings: Ref<SlotLeaseSettings>
  composer: ExpressionComposer
  nextClaimSequence: () => number
  reconcile: (now: number) => void
  /** Whether a lease on `expressionId` that replaces the slot's lease on `replacedId` would show too many stage items. */
  exceedsItemLimit: (expressionId: string, replacedId: string | undefined) => boolean
}

export function createSlotLeases(context: SlotLeaseContext) {
  const { catalog, manualActive, leases, muted, slotSettings, composer, nextClaimSequence, reconcile, exceedsItemLimit } = context

  /** Checks every conflicting owner before replacing the previous lease. */
  function admit(slot: SlotName, command: SlotCommand, now: number, batch: Map<string, SlotLease>, release: (slot: SlotName) => boolean): ExpressionRefusal['reason'] | null {
    const id = resolveAlias(command.expressionId!, catalog.value)
    const entry = catalog.value.find(entry => entry.id === id)
    if (!entry || !entrySlots(entry, catalog.value).includes(slot))
      return 'missing-asset'
    if (exceedsItemLimit(id, leases.value[slot]?.expressionId))
      return 'item-limit'
    if (entry.kind !== 'combo' && entry.group !== null) {
      const baseMembers = manualActive.value.flatMap((id) => {
        const base = catalog.value.find(entry => entry.id === id)!
        return expandEntry(base, catalog.value).map(member => catalog.value.find(entry => entry.id === member.expressionId)!)
      })
      const conflicts = baseMembers.filter(other => other.id !== id && other.group === entry.group)
      const conflictingSlots = slotNames.filter((otherSlot) => {
        const lease = leases.value[otherSlot]
        const owner = catalog.value.find(entry => entry.id === lease?.expressionId)
        return owner && expandEntry(owner, catalog.value).some((member) => {
          const other = catalog.value.find(entry => entry.id === member.expressionId)!
          return other.id !== id && other.group === entry.group
        })
      })
      if (conflicts.length || conflictingSlots.some((otherSlot) => {
        const owner = catalog.value.find(entry => entry.id === leases.value[otherSlot]!.expressionId)!
        return expandEntry(owner, catalog.value).some((member) => {
          const other = catalog.value.find(entry => entry.id === member.expressionId)!
          return other.id !== id && other.group === entry.group && other.kind !== slot
        })
      })) {
        console.warn('[expression-store] Slot activation skipped for protected group:', id)
        return conflicts.length ? 'masked-by-manual' : 'masked-by-expression'
      }
      for (const otherSlot of conflictingSlots)
        release(otherSlot)
    }
    const refresh = leases.value[slot]?.expressionId === id
    if (!refresh)
      release(slot)
    let lease = batch.get(id)
    if (!lease) {
      lease = createLease(id, command, now, nextClaimSequence())
      batch.set(id, lease)
    }
    leases.value = { ...leases.value, [slot]: { ...lease } }
    return null
  }

  const table = createSlotLeaseTable({
    leases,
    muted,
    slotSettings,
    catalog,
    admit,
    reconcile,
    setFades: (fadeInSeconds, fadeOutSeconds) => composer.setDefaultFades(fadeInSeconds, fadeOutSeconds),
    label: 'expression-store',
  })

  /** A trigger owns every spanned slot until any of its leases releases; a released lease reconciles unless told not to. */
  function releaseSlot(slot: SlotName, now: number, reconcileNow = true) {
    if (table.releaseSlot(slot) && reconcileNow)
      reconcile(now)
  }

  const { applySlots, tickLeases, onSpeech, setMuted, setSlotSettings } = table

  function activateFromSlot(slot: SlotName, command: SlotCommand, now = performance.now() / 1000): boolean {
    const admitted = admit(slot, command, now, new Map(), table.releaseSlot)
    reconcile(now)
    return admitted === null
  }

  return { activateFromSlot, releaseSlot, applySlots, tickLeases, onSpeech, setMuted, setSlotSettings }
}
