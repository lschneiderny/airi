import type { ChatHookRegistry } from '@proj-airi/core-agent'
import type { AdvanceContext, CharacterEvent, CharacterProfile, CharacterReading, CharacterStateRecordV1 } from '@proj-airi/stage-shared/character-state'
import type { CharacterPacingMemory } from '@proj-airi/stage-shared/situation'

import { errorMessageFrom } from '@moeru/std'
import { advance, applyEvent, CharacterProfileSchema, DEFAULT_CHARACTER_PROFILE, initialCharacterState, migrateCharacterState, moodCueBody, parseMoodCue, readCharacter } from '@proj-airi/stage-shared/character-state'
import { LOGICAL_DAY_ROLLOVER_HOUR, repeatsHeldTitle } from '@proj-airi/stage-shared/situation'
import { isEqual } from 'es-toolkit'
import { defineStore } from 'pinia'
import { safeParse } from 'valibot'
import { computed, onScopeDispose, shallowRef, watch } from 'vue'

import { characterStateRepo } from '../database/repos/character-state.repo'
import { localLogicalDayKey } from '../features/situation/inner-state'
import { onPageHide } from '../libs/page-hide'
import { useAiriCardStore } from './modules/airi-card'

/**
 * How often the leader brings the active card's state forward and reads it again. The reading's time words (how long
 * ago a reason happened, how far a mood decayed) move without any event, so they need this tick.
 */
export const CHARACTER_STATE_ADVANCE_INTERVAL_MS = 60_000

/** How long the leader waits after the last change before it saves the record. */
export const CHARACTER_STATE_SAVE_DEBOUNCE_MS = 2_000

/** What every window holds of the active card's state. Replicated, so plain data, and never an event. */
export interface CharacterStateSnapshot {
  /** The card the reading belongs to, or `null` before a leader loaded one. */
  readonly cardId: string | null
  readonly reading: CharacterReading | null
  /** Rises with every leader publish; a window ignores a snapshot below the one it holds. */
  readonly revision: number
  /** `updatedAtMs` of the record the reading came from. */
  readonly updatedAtMs: number
}

/** The chat hooks the store listens to for MOOD cues. The chat store hands them over through `observeChat`. */
export type CharacterStateChatHooks = Pick<ChatHookRegistry, 'onTokenSpecial'>

/**
 * The id of the `model-cue` event of a turn. Every MOOD cue of a turn gets the same id, so the reducer applies the
 * first well-formed one and drops any later cue with that turn id as a replay while the id is in its applied-event list.
 * A UI retry starts a new turn with a new id, so its cue counts as a new turn.
 */
export function moodCueEventId(turnId: string): string {
  return `model-cue:${turnId}`
}

/** Which records {@link useCharacterStateStore} `forget` removes: one card's, or every card's. */
export type CharacterStateForgetTarget = string | 'everything'

const EMPTY_SNAPSHOT: CharacterStateSnapshot = { cardId: null, reading: null, revision: 0, updatedAtMs: 0 }

/** The start (04:00 rollover) of the logical day containing `ms`, in the host's local time zone. */
export function localLogicalDayStart(ms: number): number {
  const [year, month, day] = localLogicalDayKey(ms).split('-').map(Number)
  return new Date(year, month - 1, day, LOGICAL_DAY_ROLLOVER_HOUR).getTime()
}

/** The time inputs of the pure character-state calls at `nowMs`, with the situation store's 04:00 logical day. */
export function characterStateContext(nowMs: number): AdvanceContext {
  return { nowMs, logicalDayKeyOf: localLogicalDayKey, logicalDayStartOf: localLogicalDayStart }
}

/**
 * The character profile a card field `extensions.airi.modules.character` holds: the value, walking baseline and idle habits included,
 * when it is a valid profile, otherwise a copy of {@link DEFAULT_CHARACTER_PROFILE}. Always a new, unfrozen object, so
 * a card can store it.
 */
export function characterProfileOf(value: unknown): CharacterProfile {
  const result = safeParse(CharacterProfileSchema, value)
  const profile = result.success ? result.output : DEFAULT_CHARACTER_PROFILE
  return {
    resting: { ...profile.resting },
    startingStage: profile.startingStage,
    ...profile.gait === undefined ? {} : { gait: { ...profile.gait } },
    ...profile.pep === undefined ? {} : { pep: profile.pep },
    ...profile.habits === undefined
      ? {}
      : { habits: {
          ...profile.habits.families && { families: { ...profile.habits.families } },
          ...profile.habits.signature && { signature: [...profile.habits.signature] },
        } },
  }
}

/**
 * The character's slow state (mood, temperament, relationship) of the active card.
 *
 * Persistence tier 4 (`docs/ai/adr/2026-11-01-persistence-tiers.md`): one IndexedDB record per card in
 * `airi-character-state`, owned by the leader window. Each leader term ({@link lead}) loads the
 * active card's record through `migrateCharacterState`, brings it forward with `advance`, and every
 * {@link CHARACTER_STATE_ADVANCE_INTERVAL_MS} reads it again. It saves {@link CHARACTER_STATE_SAVE_DEBOUNCE_MS} after
 * each change and when the page hides. An active-card switch saves the old record and loads the new one, and a saved
 * edit of the active card's profile field (the card editor) is read again at once. A card that the card store deletes
 * loses its record (`onCardRemoval`). This store depends on the card store; the card store never calls this one.
 *
 * Only {@link CharacterStateSnapshot} replicates: the reading, never the record or its events. Every mutating action is
 * leader-routed; its body returns at once outside the leader, so a follower never writes storage. A window ignores a
 * replicated snapshot whose revision is below the one it holds, so a late snapshot from a demoted leader cannot move
 * the reading back. Leader work runs one task at a time, and a task that started under an earlier leadership is dropped.
 *
 * Use when:
 * - Reading how she feels (`reading`) in any window, for the prompt, the face, or the reach-out gate.
 * - Applying an event, importing, exporting, or forgetting a card's state; await every action.
 */
export const useCharacterStateStore = defineStore('character-state', () => {
  /** The replicated state. Only the leader writes it, and only by replacing the whole value. */
  const replicated = shallowRef<CharacterStateSnapshot>(EMPTY_SNAPSHOT)
  /** The newest snapshot this window accepted; consumers read this one. */
  const accepted = shallowRef<CharacterStateSnapshot>(EMPTY_SNAPSHOT)
  const leading = shallowRef(false)
  /** The leader's record of the active card, advanced to its last tick or change; `null` outside the leader. */
  const record = shallowRef<CharacterStateRecordV1 | null>(null)
  /** The devtools clock jump, kept in the leader's memory only. */
  const clockOffsetMs = shallowRef(0)
  /** Rises whenever the leader replaces the active record, so a writer can tell its record was swapped out. */
  const leaderEpoch = shallowRef(0)
  const cards = useAiriCardStore()

  /** The profile of a card: its resting disposition and starting stage, or the default one without a valid card field. */
  function profileFor(cardId: string): CharacterProfile {
    return characterProfileOf(cards.cards.get(cardId)?.extensions.airi.modules.character)
  }

  let profile: CharacterProfile = DEFAULT_CHARACTER_PROFILE
  /** Advances on every promotion and demotion, so a task queued under an earlier leadership is dropped. */
  let leadership = 0
  let queue: Promise<unknown> = Promise.resolve()
  let dirty = false
  let saveTimer: ReturnType<typeof setTimeout> | undefined
  let stopChatHooks: (() => void) | undefined

  // Writes only this window's unreplicated copy, so a remote snapshot never produces a proposal.
  watch(replicated, (next) => {
    if (next.revision >= accepted.value.revision)
      accepted.value = next
  }, { flush: 'sync' })

  function now() {
    return Date.now() + clockOffsetMs.value
  }

  /**
   * Runs `run` after the leader work queued before it. Outside the leader it resolves to `undefined` without running,
   * so a follower or an uninitialized window never writes storage. `run` checks `isCurrent` after each await.
   */
  function leaderTask<T>(run: (isCurrent: () => boolean) => Promise<T> | T): Promise<T | undefined> {
    if (!leading.value)
      return Promise.resolve(undefined)
    const epoch = leadership
    const isCurrent = () => epoch === leadership
    const task = queue.catch(() => {}).then(() => isCurrent() ? run(isCurrent) : undefined)
    queue = task
    return task
  }

  /** Replicates the reading of `current` at `nowMs`. `fresh` starts the reading without the previous one. */
  function publish(current: CharacterStateRecordV1, nowMs: number, fresh = false) {
    const held = accepted.value
    const previous = !fresh && held.cardId === current.cardId ? held.reading : null
    replicated.value = {
      cardId: current.cardId,
      reading: readCharacter(current, profile, previous, characterStateContext(nowMs)),
      // The wall clock keeps revisions rising across leader reloads, even when a new leader did not receive the last
      // committed snapshot; the increment keeps them rising within one millisecond.
      revision: Math.max(held.revision + 1, Date.now()),
      updatedAtMs: current.updatedAtMs,
    }
  }

  /** Brings the record forward to now and replicates its reading. */
  function refresh() {
    const current = record.value
    if (!current)
      return
    const nowMs = now()
    record.value = advance(current, profile, characterStateContext(nowMs))
    publish(record.value, nowMs)
  }

  /** Saves the record now when it changed since the last save. A failed save stays due for the next one. */
  function flushSave(): Promise<void> {
    clearTimeout(saveTimer)
    saveTimer = undefined
    const current = record.value
    if (!dirty || !current)
      return Promise.resolve()
    dirty = false
    return characterStateRepo.save(current).catch((error) => {
      dirty = true
      console.warn('[character-state] Failed to save the record:', errorMessageFrom(error) ?? 'unknown error')
    })
  }

  function scheduleSave() {
    dirty = true
    clearTimeout(saveTimer)
    saveTimer = setTimeout(() => void flushSave(), CHARACTER_STATE_SAVE_DEBOUNCE_MS)
  }

  /** Drops a pending save, for a record that is about to be removed or replaced in storage. */
  function cancelSave() {
    clearTimeout(saveTimer)
    saveTimer = undefined
    dirty = false
  }

  /** Loads the record of `cardId` as the active one, saving the previous card's record first. An empty id leaves none. */
  function activate(cardId: string) {
    return leaderTask(async (isCurrent) => {
      if (record.value?.cardId === cardId)
        return
      await flushSave()
      // A device can have no character, for example after the owner deleted the last one. Then nobody has a state.
      if (!cardId) {
        if (isCurrent()) {
          record.value = null
          leaderEpoch.value += 1
          replicated.value = { ...EMPTY_SNAPSHOT, revision: Math.max(accepted.value.revision + 1, Date.now()) }
        }
        return
      }
      const stored = await characterStateRepo.load(cardId)
      if (!isCurrent())
        return
      const nowMs = now()
      const context = characterStateContext(nowMs)
      profile = profileFor(cardId)
      const loaded = stored === null
        ? initialCharacterState(cardId, profile, context)
        : migrateCharacterState(stored, cardId, profile, context)
      record.value = advance(loaded, profile, context)
      leaderEpoch.value += 1
      // A fresh record needs no save until something happens to it, so deleting all data leaves storage empty.
      if (stored !== null)
        scheduleSave()
      publish(record.value, nowMs)
    })
  }

  /** Reads the active card's profile again after its card field changed, and brings the state forward under it. */
  function reloadProfile() {
    return leaderTask(() => {
      const current = record.value
      if (!current)
        return
      const next = profileFor(current.cardId)
      if (isEqual(next, profile))
        return
      profile = next
      refresh()
      scheduleSave()
    })
  }

  function applyNow(event: CharacterEvent) {
    return leaderTask(() => {
      const current = record.value
      if (!current)
        return false
      const nowMs = now()
      const context = characterStateContext(nowMs)
      const next = applyEvent(current, event, profile, context)
      // A rejected, replayed, or out-of-order event returns the same object.
      if (next === current)
        return false
      record.value = advance(next, profile, context)
      scheduleSave()
      publish(record.value, nowMs)
      return true
    }).then(applied => applied ?? false)
  }

  function forgetNow(target: CharacterStateForgetTarget) {
    return leaderTask(async (isCurrent) => {
      const current = record.value
      const hitsActive = current !== null && (target === 'everything' || target === current.cardId)
      if (hitsActive)
        cancelSave()
      if (target === 'everything')
        await characterStateRepo.clear()
      else
        await characterStateRepo.remove(target)
      if (!isCurrent() || !hitsActive || !current)
        return
      const nowMs = now()
      record.value = initialCharacterState(current.cardId, profile, characterStateContext(nowMs))
      leaderEpoch.value += 1
      publish(record.value, nowMs, true)
    })
  }

  /**
   * Stores her pacing memory in the active card's record and schedules the save. The write is dropped when `cardId` is
   * not the active card or `epoch` is not the current {@link leaderEpoch}, so a mind that read a replaced record cannot
   * write over its successor. Not a synced action: only the leader's character mind calls it, like `applyNow`.
   */
  function recordPacing(cardId: string, epoch: number, pacing: CharacterPacingMemory | null): Promise<void> {
    return leaderTask(() => {
      const current = record.value
      if (!current || current.cardId !== cardId || epoch !== leaderEpoch.value)
        return
      record.value = { ...current, pacing, updatedAtMs: now() }
      scheduleSave()
    }).then(() => {})
  }

  /** Applies one event to the active card. Resolves to whether it changed the state. Leader-routed. */
  async function apply(event: CharacterEvent): Promise<boolean> {
    return applyNow(event)
  }

  /**
   * Removes the stored state of one card, or of every card. A forgotten active card starts again from its profile and
   * is not saved until something happens to it. Leader-routed.
   */
  async function forget(target: CharacterStateForgetTarget): Promise<void> {
    await forgetNow(target)
  }

  /** Forgets every card's state for Delete all data. Leader-routed. */
  async function resetState(): Promise<void> {
    await forgetNow('everything')
  }

  /**
   * Stores the state of an imported card: `value` passes through `migrateCharacterState`, and `null` stores a fresh
   * state from the card's profile. An active card's state is replaced at once. Leader-routed.
   */
  async function importRecord(cardId: string, value: CharacterStateRecordV1 | null): Promise<void> {
    await leaderTask(async (isCurrent) => {
      const nowMs = now()
      const context = characterStateContext(nowMs)
      const cardProfile = profileFor(cardId)
      const imported = value === null
        ? initialCharacterState(cardId, cardProfile, context)
        : migrateCharacterState(value, cardId, cardProfile, context)
      const active = record.value?.cardId === cardId
      if (active)
        cancelSave()
      await characterStateRepo.save(imported)
      if (!isCurrent() || !active)
        return
      profile = cardProfile
      record.value = advance(imported, profile, context)
      leaderEpoch.value += 1
      publish(record.value, nowMs, true)
    })
  }

  /**
   * The current record of a card, for card export: the active card's live record, or the stored one through
   * `migrateCharacterState`. `null` when the card has none, or outside a leader. Leader-routed.
   */
  async function exportRecord(cardId: string): Promise<CharacterStateRecordV1 | null> {
    const exported = await leaderTask(async () => {
      if (record.value?.cardId === cardId) {
        refresh()
        return record.value
      }
      const stored = await characterStateRepo.load(cardId)
      return stored === null ? null : migrateCharacterState(stored, cardId, profileFor(cardId), characterStateContext(now()))
    })
    return exported ?? null
  }

  /**
   * Moves the leader's clock forward by `ms` for devtools and brings the state to the new time. The offset lives in
   * the leader's memory only and resets with leadership. Resolves to the total offset. Leader-routed.
   */
  async function devtoolsJump(ms: number): Promise<number> {
    const offset = await leaderTask(() => {
      if (Number.isFinite(ms) && ms > 0) {
        clockOffsetMs.value += ms
        refresh()
        scheduleSave()
      }
      return clockOffsetMs.value
    })
    return offset ?? 0
  }

  /** Applies a devtools test event at the leader's clock, jump included. Leader-routed. */
  async function devtoolsApply(event: CharacterEvent): Promise<boolean> {
    return applyNow({ ...event, atMs: now() })
  }

  /**
   * Applies the MOOD cues of the chat replies of this window: each `<|MOOD ...|>` special token that `parseMoodCue`
   * accepts in a stage session becomes one `model-cue` event, at most one per turn (see {@link moodCueEventId}). A malformed cue applies
   * nothing, and neither does a cue whose reason repeats one of `heldTitles()`, the window and page titles the
   * situation holds, because the reason is stored with the mood. The chat store calls it once from its setup; the first
   * source wins. The event goes straight to the leader queue (`applyNow`, not the synced `apply` action), so only a
   * leading window applies it and a follower drops it.
   */
  function observeChat(hooks: CharacterStateChatHooks, heldTitles: () => readonly string[], isStageSession: (sessionId: string) => boolean) {
    stopChatHooks ??= hooks.onTokenSpecial(async (special, context) => {
      // A background task or a scene reply does not speak to the owner, and a reply in a conversation that is not a
      // stage session is another character's, so its cue is no change of her mood here.
      if (context.speaks === false || !isStageSession(context.sessionId))
        return
      const body = moodCueBody(special)
      const cue = body === null ? null : parseMoodCue(body)
      if (!cue || repeatsHeldTitle(cue.reason, heldTitles()))
        return
      await applyNow({ kind: 'model-cue', id: moodCueEventId(context.turnId), atMs: now(), turnId: context.turnId, directions: cue.directions, reason: cue.reason })
    })
  }

  /** Resolves after the leader work queued before the call, for example the first load after gaining leadership. */
  function ready(): Promise<void> {
    return queue.then(() => {}, () => {})
  }

  /**
   * Leads for one term of the window's leader tenure: loads the active card's record and follows card switches,
   * profile edits, and card removals, advances the record on a ticker, and saves when the page hides. The term's end
   * queues the final save before a successor's load.
   */
  function lead() {
    leading.value = true
    leadership += 1
    watch(() => cards.activeCardId, (cardId) => {
      void activate(cardId)
    }, { immediate: true })
    // The card store replaces the card object on every update, so the getter's value changes with the field.
    watch(() => cards.cards.get(cards.activeCardId)?.extensions.airi.modules.character, () => {
      void reloadProfile()
    })
    // A deleted card takes its record with it. The card store awaits this before it drops the card, and the call goes
    // straight to the leader queue (`forgetNow`, not the synced `forget` action), like the MOOD cues of `observeChat`.
    onScopeDispose(cards.onCardRemoval(cardId => forgetNow(cardId)))
    const ticker = setInterval(refresh, CHARACTER_STATE_ADVANCE_INTERVAL_MS)
    onScopeDispose(() => clearInterval(ticker))
    if (typeof document !== 'undefined') {
      const onVisibility = () => {
        if (document.visibilityState === 'hidden')
          void flushSave()
      }
      document.addEventListener('visibilitychange', onVisibility)
      onScopeDispose(() => document.removeEventListener('visibilitychange', onVisibility))
      // Saves before the synced runtime closes, like the other leader hosts.
      onScopeDispose(onPageHide('release-host', () => void flushSave()))
    }
    onScopeDispose(() => {
      // The final save is queued on the storage lock before a successor's load, so the successor reads it. `ready`
      // waits for it too.
      const saving = flushSave()
      queue = queue.then(() => saving, () => saving)
      leading.value = false
      leadership += 1
      record.value = null
      profile = DEFAULT_CHARACTER_PROFILE
      clockOffsetMs.value = 0
    })
  }

  /** Stops the chat hooks that `observeChat` registered. */
  function dispose() {
    stopChatHooks?.()
    stopChatHooks = undefined
  }

  return {
    replicated,
    cardId: computed(() => accepted.value.cardId),
    reading: computed(() => accepted.value.reading),
    revision: computed(() => accepted.value.revision),
    updatedAtMs: computed(() => accepted.value.updatedAtMs),
    leading: computed(() => leading.value),
    /** The leader's live record of the active card for devtools; `null` in other windows. */
    leaderRecord: computed(() => record.value),
    /**
     * Whether the leader's record, which the character mind loads its pacing from, is that of the character on stage. It
     * is not from a stage switch until the next record has loaded. Without any record there is no other character's
     * pacing, so the answer is true.
     */
    holdsStageCharacter: computed(() => !record.value || record.value.cardId === cards.activeCardId),
    clockOffsetMs: computed(() => clockOffsetMs.value),
    /** The leader's count of active-record replacements: a card switch, a forget or an import of the active card. */
    leaderEpoch: computed(() => leaderEpoch.value),
    apply,
    forget,
    resetState,
    importRecord,
    exportRecord,
    devtoolsJump,
    devtoolsApply,
    observeChat,
    recordPacing,
    ready,
    lead,
    dispose,
  }
}, {
  synced: {
    state: true,
    actions: ['apply', 'forget', 'resetState', 'importRecord', 'exportRecord', 'devtoolsJump', 'devtoolsApply'],
  },
})
