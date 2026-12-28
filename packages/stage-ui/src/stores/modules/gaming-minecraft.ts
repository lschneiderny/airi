import type { MetadataEventSource, WebSocketBaseEvent, WebSocketEvents } from '@proj-airi/server-sdk'

import type { ModuleRegistration } from '../mods/api/module-registrations'

import { defineStore } from 'pinia'
import { computed, ref } from 'vue'

import { getMetadataSourceLabel } from '../../utils/event-source'
import { useModsServerChannelStore } from '../mods/api/channel-server'
import { followModuleRegistrations, MINECRAFT_STATUS_LANE } from '../mods/api/module-registrations'

export interface MinecraftTrafficEntry {
  id: string
  type: 'context:update' | 'spark:command'
  summary: string
  source: string
  receivedAt: number
  payload: unknown
}

const RUNTIME_CONTEXT_TICK_MS = 1_000
const MAX_TRAFFIC_ENTRIES = 50
const MINECRAFT_SERVICE_NAME = 'minecraft-bot'

function getEventSourceLabel(event: { metadata?: { source?: MetadataEventSource } }) {
  return getMetadataSourceLabel(event.metadata?.source) ?? 'unknown'
}

function isMinecraftSource(event: { metadata?: { source?: MetadataEventSource } }) {
  const sourceLabel = getMetadataSourceLabel(event.metadata?.source)
  const sourceId = event.metadata?.source?.id

  return sourceLabel === MINECRAFT_SERVICE_NAME || sourceId === MINECRAFT_SERVICE_NAME
}

function summarizeContextUpdate(event: WebSocketBaseEvent<'context:update', WebSocketEvents['context:update']>) {
  const lane = event.data.lane ?? 'general'
  const text = typeof event.data.text === 'string' ? event.data.text.trim() : ''
  const preview = text ? `: ${text.slice(0, 120)}` : ''
  return `${lane}${preview}`
}

function summarizeSparkCommand(event: WebSocketBaseEvent<'spark:command', WebSocketEvents['spark:command']>) {
  const destinations = Array.isArray(event.data.destinations) && event.data.destinations.length > 0
    ? event.data.destinations.join(', ')
    : 'broadcast'

  return `${event.data.intent} -> ${destinations}`
}

function isMinecraftModuleIdentity(value: { name?: string, identity?: MetadataEventSource }) {
  return value.name === MINECRAFT_SERVICE_NAME || getMetadataSourceLabel(value.identity) === MINECRAFT_SERVICE_NAME
}

export const useMinecraftStore = defineStore('minecraft', () => {
  const serverChannelStore = useModsServerChannelStore()

  const latestRuntimeContextText = ref('')
  const lastRuntimeContextAt = ref(0)
  const trafficEntries = ref<MinecraftTrafficEntry[]>([])
  const initialized = ref(false)
  const now = ref(Date.now())
  /** Whether each registered service is healthy, by source key. */
  const services = ref(new Map<string, boolean>())

  let disposeContextUpdate: (() => void) | null = null
  let disposeSparkCommand: (() => void) | null = null
  let disposeDisconnect: (() => void) | null = null
  let registrations: ReturnType<typeof followModuleRegistrations> | null = null
  let runtimeTickTimer: ReturnType<typeof setInterval> | null = null
  let trafficSequence = 0

  const serviceConnected = computed(() => [...services.value.values()].some(healthy => healthy))
  const hasObservedRuntime = computed(() => {
    return services.value.size > 0 || lastRuntimeContextAt.value > 0
  })
  const runtimeContextAgeMs = computed(() => {
    if (!lastRuntimeContextAt.value)
      return 0

    return Math.max(0, now.value - lastRuntimeContextAt.value)
  })
  const configured = computed(() => hasObservedRuntime.value)

  function pushTrafficEntry(entry: Omit<MinecraftTrafficEntry, 'id'>) {
    trafficSequence += 1
    trafficEntries.value.push({
      id: String(trafficSequence),
      ...entry,
    })

    if (trafficEntries.value.length > MAX_TRAFFIC_ENTRIES) {
      trafficEntries.value.splice(0, trafficEntries.value.length - MAX_TRAFFIC_ENTRIES)
    }
  }

  function handleRuntimeContextUpdate(event: WebSocketBaseEvent<'context:update', WebSocketEvents['context:update']>) {
    if (!isMinecraftSource(event))
      return

    if (event.data.lane === MINECRAFT_STATUS_LANE)
      return

    latestRuntimeContextText.value = event.data.text ?? ''
    lastRuntimeContextAt.value = Date.now()

    pushTrafficEntry({
      type: 'context:update',
      summary: summarizeContextUpdate(event),
      source: getEventSourceLabel(event),
      receivedAt: Date.now(),
      payload: event.data,
    })
  }

  function handleRegistration({ key, connections, healthy, ...module }: ModuleRegistration) {
    if (!isMinecraftModuleIdentity(module))
      return

    if (connections > 0)
      services.value.set(key, healthy)
    else
      services.value.delete(key)
  }

  function handleSparkCommand(event: WebSocketBaseEvent<'spark:command', WebSocketEvents['spark:command']>) {
    const destinations = Array.isArray(event.data.destinations) ? event.data.destinations : []
    const isMinecraftTraffic = destinations.includes(MINECRAFT_SERVICE_NAME)

    if (!isMinecraftTraffic)
      return

    pushTrafficEntry({
      type: 'spark:command',
      summary: summarizeSparkCommand(event),
      source: getEventSourceLabel(event),
      receivedAt: Date.now(),
      payload: event.data,
    })
  }

  function initialize() {
    if (initialized.value)
      return

    initialized.value = true
    disposeContextUpdate = serverChannelStore.onContextUpdate(handleRuntimeContextUpdate as any)
    disposeSparkCommand = serverChannelStore.onEvent('spark:command', handleSparkCommand as any)
    registrations = followModuleRegistrations(serverChannelStore, handleRegistration)
    disposeDisconnect = serverChannelStore.onDisconnect(clearServices)
    runtimeTickTimer = setInterval(() => {
      now.value = Date.now()
    }, RUNTIME_CONTEXT_TICK_MS)
  }

  function dispose() {
    disposeContextUpdate?.()
    disposeSparkCommand?.()
    disposeDisconnect?.()
    registrations?.stop()
    disposeContextUpdate = null
    disposeSparkCommand = null
    disposeDisconnect = null
    registrations = null

    if (runtimeTickTimer) {
      clearInterval(runtimeTickTimer)
      runtimeTickTimer = null
    }

    // Nothing reports a departure from here on. The next start gets the registry again.
    services.value.clear()
    initialized.value = false
  }

  /** Forgets every service. The next change of the registry reports them again. */
  function clearServices() {
    services.value.clear()
    registrations?.forget()
  }

  function clearRuntimeState() {
    latestRuntimeContextText.value = ''
    lastRuntimeContextAt.value = 0
    clearServices()
    trafficEntries.value = []
    trafficSequence = 0
  }

  function resetState() {
    clearRuntimeState()
  }

  return {
    latestRuntimeContextText,
    lastRuntimeContextAt,
    trafficEntries,
    configured,
    serviceConnected,
    runtimeContextAgeMs,

    initialize,
    dispose,
    resetState,

    _handleRuntimeContextUpdate: handleRuntimeContextUpdate,
  }
})
