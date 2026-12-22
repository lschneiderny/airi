import type { AiriCard, AiriExtension } from '@proj-airi/stage-ui/types'

import type { AudioInputSession } from '../../../src/types'

import { readClientRowsExpression, readClientSettingsExpression, writeClientRowsExpression } from '@proj-airi/stage-shared/client-rows'

type ActiveCardModules = Partial<Pick<AiriExtension['modules'], 'consciousness' | 'speech'>>

/** A stored character. Its other fields belong to the storage engine and are written back as they are. */
export interface StoredCard {
  id: string
  card: AiriCard
  updatedAt: number
}

const characters = { database: 'profile', store: 'characters' } as const

/** Reads the ID of the character that the runtime selected at its first start. */
export async function readActiveCardId(runtime: AudioInputSession): Promise<string> {
  const settings = await runtime.runtimePage.evaluate<Record<string, unknown>>(readClientSettingsExpression())
  const activeCardId = settings['card.active-id']
  if (typeof activeCardId !== 'string' || !activeCardId)
    throw new Error('The AIRI Card store has no active card.')
  return activeCardId
}

/** Reads every stored character and the active one. */
export async function readStoredCards(runtime: AudioInputSession): Promise<{ active: StoredCard, cards: StoredCard[] }> {
  const activeCardId = await readActiveCardId(runtime)
  const cards = await runtime.runtimePage.evaluate<StoredCard[]>(readClientRowsExpression(characters))
  const active = cards.find(row => row.id === activeCardId)
  if (!active)
    throw new Error(`The active AIRI Card "${activeCardId}" does not exist.`)
  return { active, cards }
}

export async function writeStoredCards(runtime: AudioInputSession, cards: StoredCard[]): Promise<void> {
  const updatedAt = Date.now()
  await runtime.runtimePage.evaluate(writeClientRowsExpression(characters, cards.map(row => ({ ...row, updatedAt }))))
}

/** Updates Provider selections that the active AIRI Card reapplies during application startup. */
export async function configureActiveCardModules(
  runtime: AudioInputSession,
  modules: ActiveCardModules,
): Promise<void> {
  // Audio test sessions configure the Character that the first start selected,
  // before the application creates its stores.
  const { active } = await readStoredCards(runtime)
  const currentModules = active.card.extensions.airi.modules
  active.card.extensions.airi.modules = {
    ...currentModules,
    ...(modules.consciousness ? { consciousness: modules.consciousness } : {}),
    ...(modules.speech ? { speech: { ...currentModules.speech, ...modules.speech } } : {}),
  }
  await writeStoredCards(runtime, [active])
}
