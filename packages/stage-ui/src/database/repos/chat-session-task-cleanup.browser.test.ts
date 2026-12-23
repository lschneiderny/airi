import type { ChatSessionMeta } from '../../types/chat-session'

import { getBootProfileId, profileDatabase } from '@proj-airi/stage-shared/storage'
import { expect, it } from 'vitest'

import { storage } from '../storage'
import { CardLedgerRepo } from './card-ledger.repo'
import { chatSessionsRepo } from './chat-sessions.repo'

const sidecarState = JSON.stringify({
  version: 1,
  enabled: true,
  incarnation: 'fixture-incarnation',
  selectionEpoch: 'fixture-selection',
  selectedId: 'fixture-task',
  tasks: [{ id: 'fixture-task', label: 'Fixture task', handoff: 'Keep the fixture local.' }],
  members: [],
})

function sessionFixture() {
  const sessionId = crypto.randomUUID()
  const meta: ChatSessionMeta = { sessionId, userId: 'local', characterId: 'fixture-character', createdAt: 1, updatedAt: 1 }
  const sidecars = new Set<string>()

  // Use the persisted format so the regression can run before the shared key is extracted.
  function key(owner: ChatSessionMeta) {
    return `airi.experimental.task-context.v1:${JSON.stringify([JSON.stringify([owner.userId, owner.characterId]), owner.sessionId, owner.createdAt])}`
  }

  function putSidecar(owner: ChatSessionMeta) {
    const id = key(owner)
    localStorage.setItem(id, sidecarState)
    sidecars.add(id)
    return id
  }

  async function save() {
    await chatSessionsRepo.saveSession(sessionId, { meta, messages: [] })
  }

  async function clean() {
    for (const id of sidecars)
      localStorage.removeItem(id)
    await storage.removeItem(`local:chat/task-scope/${sessionId}`)
    await storage.removeItem(`local:chat/sessions/${sessionId}`)
  }

  return { sessionId, meta, save, clean, putSidecar }
}

/** Gives a card in each of the chats every kind of record that the ledger of the timers keeps. */
async function keepCards(...sessionIds: string[]) {
  const places = sessionIds.map(sessionId => ({ sessionId, messageId: 'reply', partId: 'part', kind: 'recipe/fixture/timer' }))
  await new CardLedgerRepo().transact((ledger) => {
    ledger.entries = places.map(place => ({ ...place, name: 'due', at: 1, data: 'private', text: 'private', budget: place.sessionId }))
    ledger.questions = places.map(place => ({ ...place, id: place.sessionId, event: 'due', purpose: '', module: '', use: { kind: 'model' as const, prompt: 'private', text: '' }, askedAt: 1 }))
    ledger.work = places.map(place => ({ ...place, id: place.sessionId, operation: 'ask' as const, context: 'fixture' }))
    ledger.parts = places.map(place => ({ ...place, state: 'private', text: 'private', rev: '1' }))
    ledger.budgets = Object.fromEntries(sessionIds.map(sessionId => [sessionId, ['ask' as const]]))
  })
}

/** The chats that the ledger still names, by the kind of the record. */
async function keptCards() {
  const { entries, questions = [], work = [], parts = [], budgets = {} } = await new CardLedgerRepo().read()
  const chats = (records: { sessionId: string }[]) => records.map(record => record.sessionId)
  return { entries: chats(entries), questions: chats(questions), work: chats(work), parts: chats(parts), budgets: Object.keys(budgets) }
}

const cardsOf = (...ids: string[]) => ({ entries: ids, questions: ids, work: ids, parts: ids, budgets: ids })

// https://github.com/moeru-ai/airi/pull/3853#discussion_r4962611515
// ROOT CAUSE:
//
// Deleting the session discarded the IndexedDB marker without removing its localStorage sidecar.
// Delete the exact key that the stored session owns before removing the marker.
it('deletes only the task sidecar bound to the stored session for PR #3853', async () => {
  const fixture = sessionFixture()
  const { sessionId, meta } = fixture
  try {
    await fixture.save()
    const key = fixture.putSidecar(meta)
    const otherKeys = [
      fixture.putSidecar({ ...meta, userId: 'fixture-account' }),
      fixture.putSidecar({ ...meta, characterId: 'other-fixture-character' }),
      fixture.putSidecar({ ...meta, createdAt: 2 }),
    ]
    const marker = { version: 1 as const, key, incarnation: 'fixture-incarnation', enabled: true }
    await chatSessionsRepo.saveTaskScope(sessionId, marker)

    await chatSessionsRepo.deleteSession(sessionId, meta)

    expect(localStorage.getItem(key)).toBeNull()
    expect(await chatSessionsRepo.getTaskScope(sessionId)).toBeNull()
    expect(await chatSessionsRepo.getSession(sessionId)).toBeNull()
    for (const otherKey of otherKeys)
      expect(localStorage.getItem(otherKey)).toBe(sidecarState)
  }
  finally {
    await fixture.clean()
  }
})

// ROOT CAUSE:
// The marker went before the record. When the record could not be deleted, the chat stayed without its marker, so the
// next send carried its whole history instead of its task.
// The timers of its cards stayed for good, with the data and the text of the cards.
it.each(['sessions', 'task-scope'])('keeps the chat, its marker, and the timers of its cards together when the removal of its %s row fails', async (row) => {
  const fixture = sessionFixture()
  const { sessionId, meta } = fixture
  const { sync_meta } = profileDatabase(getBootProfileId())
  const refuse = (key: string) => {
    if (key === `local:chat:${row}:${sessionId}`)
      throw new Error('The database refused the deletion')
  }
  try {
    await fixture.save()
    const key = fixture.putSidecar(meta)
    const marker = { version: 1 as const, key, incarnation: 'fixture-incarnation', enabled: true }
    await chatSessionsRepo.saveTaskScope(sessionId, marker)
    await keepCards(sessionId, 'other-chat')
    sync_meta.hook('deleting', refuse)

    await expect(chatSessionsRepo.deleteSession(sessionId, meta)).rejects.toThrow('The database refused the deletion')

    expect((await chatSessionsRepo.getSession(sessionId))?.meta).toEqual(meta)
    expect(await chatSessionsRepo.getTaskScope(sessionId)).toEqual(marker)
    expect(await keptCards()).toEqual(cardsOf(sessionId, 'other-chat'))

    sync_meta.hook('deleting').unsubscribe(refuse)
    await chatSessionsRepo.deleteSession(sessionId, meta)
    expect(await chatSessionsRepo.getSession(sessionId)).toBeNull()
    expect(await chatSessionsRepo.getTaskScope(sessionId)).toBeNull()
    expect(await keptCards()).toEqual(cardsOf('other-chat'))
  }
  finally {
    await keepCards()
    sync_meta.hook('deleting').unsubscribe(refuse)
    await fixture.clean()
  }
})

it('keeps the session and sidecar when the same ID belongs to a different owner', async () => {
  const fixture = sessionFixture()
  const { sessionId, meta } = fixture
  try {
    await fixture.save()
    const key = fixture.putSidecar(meta)
    const marker = { version: 1 as const, key, incarnation: 'fixture-incarnation', enabled: true }
    await chatSessionsRepo.saveTaskScope(sessionId, marker)

    await expect(chatSessionsRepo.deleteSession(sessionId, { ...meta, userId: 'another-fixture-account' })).rejects.toThrow()
    await expect(chatSessionsRepo.deleteSession(sessionId, { ...meta, characterId: 'another-fixture-character' })).rejects.toThrow()

    expect(localStorage.getItem(key)).toBe(sidecarState)
    expect(await chatSessionsRepo.getTaskScope(sessionId)).toEqual(marker)
    expect((await chatSessionsRepo.getSession(sessionId))?.meta).toEqual(meta)
  }
  finally {
    await fixture.clean()
  }
})

it('does not follow a marker that names another working set', async () => {
  const fixture = sessionFixture()
  const { sessionId, meta } = fixture
  try {
    await fixture.save()
    const key = fixture.putSidecar(meta)
    const otherKey = fixture.putSidecar({ ...meta, characterId: 'another-fixture-character' })
    const marker = { version: 1 as const, key: otherKey, incarnation: 'fixture-incarnation', enabled: true }
    await chatSessionsRepo.saveTaskScope(sessionId, marker)

    await expect(chatSessionsRepo.deleteSession(sessionId, meta)).rejects.toThrow()

    expect(localStorage.getItem(key)).toBe(sidecarState)
    expect(localStorage.getItem(otherKey)).toBe(sidecarState)
    expect(await chatSessionsRepo.getTaskScope(sessionId)).toEqual(marker)
    expect((await chatSessionsRepo.getSession(sessionId))?.meta).toEqual(meta)
  }
  finally {
    await fixture.clean()
  }
})

it('removes the exact sidecar of an owned conversation that has no marker', async () => {
  const fixture = sessionFixture()
  const { sessionId, meta } = fixture
  try {
    await fixture.save()
    const key = fixture.putSidecar(meta)
    const otherKey = fixture.putSidecar({ ...meta, createdAt: 2 })

    await chatSessionsRepo.deleteSession(sessionId, meta)

    expect(localStorage.getItem(key)).toBeNull()
    expect(localStorage.getItem(otherKey)).toBe(sidecarState)
    expect(await chatSessionsRepo.getSession(sessionId)).toBeNull()
  }
  finally {
    await fixture.clean()
  }
})

it('keeps the sidecar and marker if the indexed chat does not exist', async () => {
  const fixture = sessionFixture()
  const { sessionId, meta } = fixture
  try {
    const key = fixture.putSidecar(meta)
    const marker = { version: 1 as const, key, incarnation: 'fixture-incarnation', enabled: true }
    await storage.setItemRaw(`local:chat/task-scope/${sessionId}`, marker)

    await chatSessionsRepo.deleteSession(sessionId, meta)

    expect(localStorage.getItem(key)).toBe(sidecarState)
    expect(await chatSessionsRepo.getTaskScope(sessionId)).toEqual(marker)
  }
  finally {
    await fixture.clean()
  }
})

it('deletes an ordinary session without requiring local task storage', async () => {
  const fixture = sessionFixture()
  const { sessionId, meta } = fixture
  try {
    await fixture.save()

    await chatSessionsRepo.deleteSession(sessionId, meta)

    expect(await chatSessionsRepo.getSession(sessionId)).toBeNull()
  }
  finally {
    await fixture.clean()
  }
})
