import type { ChatSessionRecord } from '../../types/chat-session'
import type { ChatContextComposition } from './chat-sessions.repo'

import { afterEach, expect, it, vi } from 'vitest'

import { delivered, liveReply } from '../../stores/fixtures/computer-use'
import { storage } from '../storage'
import { chatAssetsRepo } from './chat-assets.repo'
import { chatSessionsRepo } from './chat-sessions.repo'

afterEach(async () => {
  vi.restoreAllMocks()
  await chatAssetsRepo.clear()
})

/** Stores a chat as an older release did, with the bytes of its image in the message. */
async function saveOldChat() {
  const sessionId = crypto.randomUUID()
  const key = `local:chat/sessions/${sessionId}`
  await storage.setItemRaw<ChatSessionRecord>(key, {
    meta: { sessionId, userId: 'local', characterId: 'luna', createdAt: 0, updatedAt: 0 },
    messages: [{ id: 'photo', role: 'user', content: [{ type: 'image_url', image_url: { url: `data:image/png;base64,${btoa(sessionId)}` } }] }],
  })
  return { sessionId, key, owner: { userId: 'local', characterId: 'luna', createdAt: 0 } }
}

const assetIds = () => storage.getKeys('chat-assets')

it('restores the desktop transcript from IndexedDB without its live delivery', async () => {
  const sessionId = crypto.randomUUID()
  const meta = { sessionId, userId: 'test-user', characterId: 'default', createdAt: 0, updatedAt: 0 }
  const reply = liveReply()
  expect(delivered(reply)).toBe(true)
  try {
    await chatSessionsRepo.saveSession(sessionId, {
      meta,
      messages: [reply],
    })
    const saved = await chatSessionsRepo.getSession(sessionId)
    const restored = saved?.messages[0]
    expect(restored).toMatchObject({ id: reply.id, tool_results: reply.tool_results, generationTranscript: reply.generationTranscript })
    if (restored?.role !== 'assistant')
      throw new Error('Expected the stored assistant reply.')
    expect(delivered(restored)).toBe(false)
  }
  finally {
    await chatSessionsRepo.deleteSession(sessionId, meta)
  }
})

// ROOT CAUSE:
// Reading an old chat moves its images into the asset store and saves the chat again. A deletion that ran in between
// was undone by that save.
it('does not bring back a chat that is deleted while its images move into the asset store', async () => {
  const { sessionId, key, owner } = await saveOldChat()
  const moving = Promise.withResolvers<void>()
  const move = Promise.withResolvers<void>()
  const put = chatAssetsRepo.put
  vi.spyOn(chatAssetsRepo, 'put').mockImplementationOnce(async (...asset) => {
    moving.resolve()
    await move.promise
    await put(...asset)
  })

  const reading = chatSessionsRepo.getSession(sessionId)
  await moving.promise
  const deleting = chatSessionsRepo.deleteSession(sessionId, owner)
  // Without the lock, the deletion ends while the images still move.
  await Promise.race([deleting, vi.waitFor(async () => expect((await navigator.locks.query()).pending?.some(lock => lock.name?.includes(sessionId))).toBe(true))])
  move.resolve()
  await Promise.all([reading, deleting])

  expect(await storage.getItemRaw(key)).toBeNull()
  expect(await assetIds()).toEqual([])

  // What a reply or a task of the chat still writes, also from a window that does not know the deletion yet.
  const sections = [{ key: 'system', label: 'Prompt', tokens: 1, preview: 'private' }]
  await chatSessionsRepo.saveContextComposition(sessionId, { roundId: 'round', breakdown: { sections } } as unknown as ChatContextComposition)
  await expect(chatSessionsRepo.saveTaskScope(sessionId, { version: 1, key: 'key', incarnation: 'fixture', enabled: true })).rejects.toThrow('deleted')
  expect((await storage.getKeys('local:chat')).filter(stored => stored.includes(sessionId))).toEqual([])
})

// ROOT CAUSE:
// The record went before its assets. When the assets failed, nothing named the session any more, so they stayed for good.
it('keeps the chat when its images cannot be deleted, so a second deletion removes both', async () => {
  const { sessionId, owner } = await saveOldChat()
  await chatSessionsRepo.getSession(sessionId)
  expect(await assetIds()).toHaveLength(1)
  vi.spyOn(chatAssetsRepo, 'releaseOwner').mockRejectedValueOnce(new Error('The storage failed'))

  await expect(chatSessionsRepo.deleteSession(sessionId, owner)).rejects.toThrow('The storage failed')
  expect(await chatSessionsRepo.getSession(sessionId)).not.toBeNull()

  await chatSessionsRepo.deleteSession(sessionId, owner)
  expect(await chatSessionsRepo.getSession(sessionId)).toBeNull()
  expect(await assetIds()).toEqual([])
})
