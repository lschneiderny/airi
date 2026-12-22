import type { Tool } from '@xsai/shared-chat'

import { createPinia, setActivePinia } from 'pinia'
import { describe, expect, it } from 'vitest'

import { useLlmToolsStore } from '../stores/ai/chat-llm/tools'
import { createToolSetRegistration } from './tool-set-registration'

/** One tool whose description names the key it was built for, so every key registers the same id. */
function toolFor(key: string): Tool {
  return { type: 'function', function: { name: 'a', description: key, parameters: { type: 'object', properties: {} } }, execute: async () => '' }
}

function setup(reuse?: (registered: string, next: string) => boolean) {
  setActivePinia(createPinia())
  const tools = useLlmToolsStore()
  const registration = createToolSetRegistration<string>(tools, {
    prefix: 'test',
    ids: ['test:a'],
    build: async key => [toolFor(key)],
    reuse,
  })
  const keys = () => tools.tools.map(tool => tool.function.description)
  return { tools, registration, keys }
}

describe('createToolSetRegistration', () => {
  it('registers the latest key under the prefix and removes the set on null', async () => {
    const { tools, registration, keys } = setup()
    await registration.sync('a')
    expect(tools.tools.map(tool => tool.id)).toEqual(['test:a'])
    expect(keys()).toEqual(['a'])
    // Every set acts on the character on stage, so only her requests carry it.
    expect(tools.tools.map(tool => tool.stageOnly)).toEqual([true])
    await registration.sync('b')
    expect(keys()).toEqual(['b'])
    await registration.sync(null)
    expect(tools.tools).toEqual([])
  })

  it('discards a build that a newer sync overtook', async () => {
    const { registration, keys } = setup()
    const overtaken = registration.sync('a')
    await registration.sync(null)
    await overtaken
    expect(keys()).toEqual([])

    const older = registration.sync('a')
    await registration.sync('b')
    await older
    expect(keys()).toEqual(['b'])
  })

  it('keeps a reused set, and a reused key still overtakes a build in flight', async () => {
    const { registration, keys } = setup((registered, next) => registered === next)
    await registration.sync('a')
    const overtaken = registration.sync('b')
    await registration.sync('a')
    await overtaken
    expect(keys()).toEqual(['a'])
  })

  it('removes the set for good on dispose', async () => {
    const { registration, keys } = setup()
    await registration.sync('a')
    const inFlight = registration.sync('b')
    registration.dispose()
    await inFlight
    await registration.sync('a')
    expect(keys()).toEqual([])
  })
})
