import type { CatalogEntry, SlotCommand } from '@proj-airi/stage-shared/expression-performance'

import type { ActiveExpression, ExposedAction, ExposedExpression, ExposedExpressionGroup } from '../../features/performance/runtime-state'
import type { ActionToolPort, ExposedToolAction } from '../../tools/action'
import type { BodyToolPort } from '../../tools/body'
import type { ExpressionToolPort } from '../../tools/expression'

import { errorMessageFrom } from '@moeru/std'
import { isLlmEligible } from '@proj-airi/stage-shared/expression-performance'
import { computed, onScopeDispose, watch } from 'vue'

import { useLlmToolsStore } from '../../stores/ai/chat-llm/tools'
import { createActionToolRegistration } from '../../tools/action'
import { createBodyToolRegistration } from '../../tools/body'
import { createExpressionToolRegistration } from '../../tools/expression'

type SlotName = SlotCommand['slot']

const slotNames: readonly SlotName[] = ['face', 'effect', 'prop']

/** The performer slot each LLM-reachable kind occupies; outfit and system kinds have none. */
const slotOfKind: Partial<Record<CatalogEntry['kind'], SlotName>> = { face: 'face', effect: 'effect', prop: 'prop' }

/**
 * Resolves an LLM-provided expression name among LLM-eligible entries only: an exact id,
 * else an exact case-insensitive label after trimming. There is no fuzzy matching.
 */
export function resolveExpressionName(name: string, eligible: readonly CatalogEntry[]): CatalogEntry | undefined {
  const byId = eligible.find(entry => entry.id === name)
  if (byId)
    return byId
  const wanted = name.trim().toLowerCase()
  return wanted ? eligible.find(entry => entry.label.trim().toLowerCase() === wanted) : undefined
}

/** The group the LLM sees an entry in: its slot kind, or `combo` when it spans slots. No group means no exposure. */
function exposedGroupOf(entry: CatalogEntry): ExposedExpressionGroup | undefined {
  if (entry.kind === 'combo')
    return entry.slots?.length ? 'combo' : undefined
  return slotOfKind[entry.kind]
}

/** The labels and kinds the LLM may see: exposed face, effect, prop, and combo entries only. */
export function toExposedExpressions(catalog: readonly CatalogEntry[]): ExposedExpression[] {
  return catalog.flatMap((entry) => {
    const kind = exposedGroupOf(entry)
    return isLlmEligible(entry) && kind ? [{ label: entry.label, kind }] : []
  })
}

/** The slots whose lease must hold the entry for it to count as shown: a combo's spanned slots, else its own. */
function shownSlotsOf(entry: CatalogEntry): SlotName[] {
  if (entry.kind === 'combo')
    return entry.slots ?? []
  const slot = slotOfKind[entry.kind]
  return slot ? [slot] : []
}

/** A labeled clip of the active scene's library as the scene lists it; `kind` is the effective clip kind. */
export interface ListedAction {
  label: string
  kind: string
  exposed: boolean
}

const exposedActionKinds = ['gesture', 'action', 'dance'] as const satisfies readonly ExposedAction['kind'][]

/** The clips the LLM may name: exposed gestures, actions, and dances, labels and kinds only. */
export function toExposedActions(clips: readonly ListedAction[]): ExposedAction[] {
  return clips.flatMap(({ label, kind, exposed }) => {
    const exposedKind = exposed ? exposedActionKinds.find(value => value === kind) : undefined
    return exposedKind ? [{ label, kind: exposedKind }] : []
  })
}

/** The expression store surface the tool port reads; leases are the performer's slot occupants. */
export interface ExpressionToolPerformer {
  readonly llmEligibleEntries: readonly CatalogEntry[]
  readonly leases: Readonly<Record<SlotName, { expressionId: string } | null>>
}

/** Exposed expressions that occupy a slot now. Auto picks of unexposed entries stay hidden. */
export function activeExpressionsOf(performer: ExpressionToolPerformer): ActiveExpression[] {
  return slotNames.flatMap((slot) => {
    const id = performer.leases[slot]?.expressionId
    const entry = id === undefined ? undefined : performer.llmEligibleEntries.find(candidate => candidate.id === id)
    return entry ? [{ slot, label: entry.label }] : []
  })
}

/** The stage calls the expression tools make; `StagePerformanceConductor` implements them. */
export interface ExpressionToolStage {
  /** Shows a named expression; returns the resolved entry, or `undefined` when the request was dropped. */
  expression: (name: string, holdSeconds: number | undefined, source: 'tool') => CatalogEntry | undefined
  clearExpression: (slot: SlotName | undefined, source: 'tool') => void
}

/** Implements the expression tools over the stage; results report the performer's real slots. */
export function createExpressionToolPort(stage: ExpressionToolStage, performer: ExpressionToolPerformer): ExpressionToolPort {
  return {
    list: () => performer.llmEligibleEntries.flatMap((entry) => {
      const kind = exposedGroupOf(entry)
      return kind ? [{ label: entry.label, kind, active: shownSlotsOf(entry).some(slot => performer.leases[slot]?.expressionId === entry.id) }] : []
    }),
    set: (name, holdSeconds) => {
      const entry = stage.expression(name, holdSeconds, 'tool')
      if (!entry)
        return { success: false, error: `"${name}" is not an exposed expression.`, available: toExposedExpressions(performer.llmEligibleEntries).map(item => item.label) }
      // The performer can refuse a slot, for example to protect a saved default in its group.
      if (!shownSlotsOf(entry).some(slot => performer.leases[slot]?.expressionId === entry.id))
        return { success: false, error: `"${entry.label}" cannot be shown now.`, active: activeExpressionsOf(performer) }
      return { success: true, active: activeExpressionsOf(performer) }
    },
    clear: (slot) => {
      stage.clearExpression(slot, 'tool')
      return { success: true, active: activeExpressionsOf(performer) }
    },
  }
}

export interface StageToolsOptions {
  stage: ExpressionToolStage
  performer: ExpressionToolPerformer
  /** The expressions the model may name; empty without face declared. */
  exposed: () => readonly ExposedExpression[]
  /** The clips the model may name; empty without body declared. */
  exposedActions: () => readonly ExposedAction[]
  /** The body tool port of the active scene; undefined without body declared or without body support. */
  bodyPort: () => BodyToolPort | undefined
  /** The action tool port of the active scene; undefined without body declared. */
  actionPort: () => ActionToolPort | undefined
}

/**
 * Keeps the stage's model-facing tools registered in the LLM tools store for as long as the calling scope lives: the
 * expression tools while any expression is exposed, the body tools while a body port is offered, and `perform_action`
 * while a port is offered and an action or dance is exposed. Each set registers under its own id prefix
 * (`expression:`, `body:`, `action:`) and leaves when the scope is disposed.
 */
export function useStageTools(options: StageToolsOptions) {
  const expressionRegistration = createExpressionToolRegistration(useLlmToolsStore(), createExpressionToolPort(options.stage, options.performer))
  watch(() => JSON.stringify(options.exposed()), () => {
    expressionRegistration.sync(options.exposed()).catch(error => console.error('[performance-conductor] Expression tools failed to register:', errorMessageFrom(error)))
  }, { immediate: true })
  const bodyRegistration = createBodyToolRegistration(useLlmToolsStore())
  watch(options.bodyPort, (port) => {
    bodyRegistration.sync(port).catch(error => console.error('[performance-conductor] Body tools failed to register:', errorMessageFrom(error)))
  }, { immediate: true })
  // The tool enum names actions and dances only; the key changes whenever that set does.
  const toolActionsKey = computed(() => JSON.stringify(options.exposedActions().filter((entry): entry is ExposedToolAction => entry.kind !== 'gesture')))
  const actionRegistration = createActionToolRegistration(useLlmToolsStore())
  watch([options.actionPort, toolActionsKey], ([port, key]) => {
    actionRegistration.sync(port, key).catch(error => console.error('[performance-conductor] Action tools failed to register:', errorMessageFrom(error)))
  }, { immediate: true })

  onScopeDispose(() => {
    expressionRegistration.dispose()
    bodyRegistration.dispose()
    actionRegistration.dispose()
  })
}
