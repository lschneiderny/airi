import type { WebSocketEvent } from '@proj-airi/server-sdk'
import type { Pinia } from 'pinia'
import type { SyncedPiniaRuntime } from 'pinia-plugin-synced'

import { ContextUpdateStrategy } from '@proj-airi/server-sdk'
import { createPinia, disposePinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'

import { useSituationStore } from '..'
import { endTenures, holdTenure } from '../../../test/leader-tenure'
import { ModuleRegistry } from '../../mods/api/module-registrations'
import { useMinecraftStore } from '../../modules/gaming-minecraft'
import { MINECRAFT_CONTEXT_SOURCE_KEY, minecraftContextText, startMinecraftSensor } from './minecraft'

// The situation store feeds the character state, whose store reads the active card id and its profile from the card
// store. The real card store's setup needs an i18n application context.
vi.mock('../../modules/airi-card', async () => {
  const { defineStore } = await import('pinia')
  return {
    useAiriCardStore: defineStore('airi-card', {
      state: () => ({ activeCardId: 'default', cards: new Map<string, unknown>() }),
    }),
  }
})

type Listener = (event: unknown) => void

const T0 = Date.UTC(2026, 9, 20, 9, 0, 0)
const listeners = new Map<string, Set<Listener>>()
const moduleRegistry = new ModuleRegistry()

function listen(eventName: string, listener: Listener) {
  const set = listeners.get(eventName) ?? new Set<Listener>()
  listeners.set(eventName, set)
  set.add(listener)
  return () => set.delete(listener)
}

function emit(eventName: string, event: unknown) {
  moduleRegistry.receive(event as WebSocketEvent)
  for (const listener of listeners.get(eventName) ?? [])
    listener(event)
}

// The server channel is the network boundary of the Minecraft store.
vi.mock('../../mods/api/channel-server', () => ({
  useModsServerChannelStore: () => ({
    onContextUpdate: (listener: Listener) => listen('context:update', listener),
    onEvent: (eventName: string, listener: Listener) => listen(eventName, listener),
    onDisconnect: () => () => {},
    getModuleRegistrations: () => moduleRegistry.current,
  }),
}))

function createLeadership(initiallyLeader: boolean) {
  let isLeader = initiallyLeader
  const subscribers = new Set<(isLeader: boolean) => void>()
  const runtime: SyncedPiniaRuntime = {
    addRole: vi.fn(() => vi.fn()),
    dispose: vi.fn(),
    getLeaderId: vi.fn(),
    getParticipantCount: vi.fn(() => 1),
    getParticipants: vi.fn(() => []),
    getRoles: vi.fn(() => []),
    isLeader: () => isLeader,
    onCoordinationChange: vi.fn(() => vi.fn()),
    onLeadershipChange: vi.fn((listener: (isLeader: boolean) => void) => {
      subscribers.add(listener)
      listener(isLeader)
      return () => subscribers.delete(listener)
    }),
    participantId: 'minecraft-sensor-test',
    plugin: vi.fn(),
  }
  return {
    runtime,
    set(next: boolean) {
      isLeader = next
      for (const listener of subscribers)
        listener(next)
    },
  }
}

const minecraftSource = { source: { id: 'minecraft-bot' } }

function botContext(text: string) {
  return {
    type: 'context:update',
    source: 'minecraft-bot',
    metadata: minecraftSource,
    data: { id: 'mc-1', contextId: 'mc-1', strategy: ContextUpdateStrategy.ReplaceSelf, text },
  }
}

describe('minecraft sensor', () => {
  let pinia: Pinia

  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(T0)
    listeners.clear()
    moduleRegistry.clear()
    pinia = createPinia()
    setActivePinia(pinia)
  })

  afterEach(() => {
    endTenures()
    useMinecraftStore().dispose()
    disposePinia(pinia)
    vi.useRealTimers()
  })

  it('describes the integration in one short line', () => {
    expect(minecraftContextText({ configured: false, serviceConnected: false, latestRuntimeContextText: 'x' })).toBe('')
    expect(minecraftContextText({ configured: true, serviceConnected: true, latestRuntimeContextText: ' Mining iron. ' }))
      .toBe('Minecraft bot (online): Mining iron.')
    expect(minecraftContextText({ configured: true, serviceConnected: false, latestRuntimeContextText: '' }))
      .toBe('Minecraft bot (offline): no live context yet.')
    expect(minecraftContextText({ configured: true, serviceConnected: true, latestRuntimeContextText: '<|ACT happy|> hi' }))
      .toBe('Minecraft bot (online): (ACT happy) hi')
  })

  it('feeds bot context into the leader situation and clears it when the service leaves', async () => {
    const situation = useSituationStore()
    holdTenure(createLeadership(true).runtime, situation)
    const stop = startMinecraftSensor()
    expect(situation.state.contexts).toEqual({})

    emit('registry:modules:sync', { type: 'registry:modules:sync', data: { modules: [{ name: 'minecraft-bot', identity: { id: 'minecraft-1', extension: { id: 'minecraft-bot' } } }] } })
    emit('context:update', botContext('Mining iron at y=12.'))
    await nextTick()

    expect(situation.state.contexts[MINECRAFT_CONTEXT_SOURCE_KEY]?.text).toBe('Minecraft bot (online): Mining iron at y=12.')
    expect(situation.renderForRequest(T0)).toContain('- Minecraft bot (online): Mining iron at y=12.')

    useMinecraftStore().resetState()
    await nextTick()
    expect(situation.state.contexts[MINECRAFT_CONTEXT_SOURCE_KEY]).toBeUndefined()

    stop()
  })

  it('ingests the current status when this window becomes the leader', async () => {
    const leadership = createLeadership(false)
    const situation = useSituationStore()
    holdTenure(leadership.runtime, situation)
    const stop = startMinecraftSensor()

    emit('context:update', botContext('Building a house.'))
    await nextTick()
    expect(situation.state.contexts).toEqual({})

    leadership.set(true)
    await nextTick()
    expect(situation.state.contexts[MINECRAFT_CONTEXT_SOURCE_KEY]?.text).toBe('Minecraft bot (offline): Building a house.')

    stop()
  })

  it('stops feeding after stop while the Minecraft store keeps running', async () => {
    const situation = useSituationStore()
    holdTenure(createLeadership(true).runtime, situation)
    const stop = startMinecraftSensor()
    stop()

    emit('context:update', botContext('Fighting a creeper.'))
    await nextTick()

    expect(useMinecraftStore().latestRuntimeContextText).toBe('Fighting a creeper.')
    expect(situation.state.contexts).toEqual({})
  })
})
