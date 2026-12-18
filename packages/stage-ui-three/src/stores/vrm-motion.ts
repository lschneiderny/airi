import type { BroadcastChannelEmitOptions } from '@moeru/eventa/adapters/broadcast-channel'
import type { LibraryStyle } from '@proj-airi/motion-driver-humanoid/acting'
import type { TravelStatus } from '@proj-airi/motion-driver-humanoid/library'
import type { SettingsDocument } from '@proj-airi/stage-shared/composables'
import type {} from 'pinia-plugin-synced'

import { createContext, defineEventa } from '@moeru/eventa'
import { createContext as createBroadcastChannelContext } from '@moeru/eventa/adapters/broadcast-channel'
import { clampStyle, DEFAULT_STYLE } from '@proj-airi/motion-driver-humanoid/acting'
import { useSettingsDocument } from '@proj-airi/stage-shared/composables'
import { isEqual, omit } from 'es-toolkit'
import { defineStore } from 'pinia'
import { onScopeDispose, ref } from 'vue'

import * as v from 'valibot'

/**
 * How a VRM moves: `natural` plays the motion library through the shared performer and the model's calibrated rig;
 * `animation` plays the library idle as a clip on the animation mixer, as VRM did before Natural.
 */
export type VRMMotionMode = 'natural' | 'animation'

const modeSchema = v.picklist(['natural', 'animation'])

function sanitizeModes(value: unknown): Record<string, VRMMotionMode> {
  if (value === null || typeof value !== 'object' || Array.isArray(value))
    return {}
  return Object.fromEntries(Object.entries(value).flatMap(([id, mode]) => {
    const result = v.safeParse(modeSchema, mode)
    return result.success ? [[id, result.output]] : []
  }))
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isStyle(value: unknown): value is LibraryStyle {
  return isRecord(value) && typeof value.energy === 'number' && typeof value.armCarry === 'number'
}

function sanitizeStyles(value: unknown): Record<string, LibraryStyle> {
  if (!isRecord(value))
    return {}
  return Object.fromEntries(Object.entries(value).flatMap(([id, style]) => isStyle(style) ? [[id, clampStyle(style)]] : []))
}

const entries = {
  /** The choice per display model. A model without one, such as a new import, plays Natural. */
  motionModes: v.optional(v.pipe(v.unknown(), v.transform(sanitizeModes)), {}),
  /** Natural's optional style per display model. A model without one plays its calibrated default. */
  libraryStyles: v.optional(v.pipe(v.unknown(), v.transform(sanitizeStyles)), {}),
}
export type VRMMotionSettings = SettingsDocument<typeof entries>

/** Durable VRM motion choices. Read projections; await the leader-routed commands to change them. */
export const useVRMMotionSettings = defineStore('vrm-motion-settings', () => {
  const settings = useSettingsDocument('settings/vrm/motion', entries, { label: 'vrm-motion-settings' })

  function modeFor(modelId: string): VRMMotionMode {
    const modes = settings.document.value.motionModes
    return Object.hasOwn(modes, modelId) ? modes[modelId] : 'natural'
  }

  async function setMotionMode(modelId: string, mode: VRMMotionMode) {
    if (!modelId || !v.safeParse(modeSchema, mode).success)
      return false
    if (settings.document.value.motionModes[modelId] === mode)
      return true
    return (await settings.update({ motionModes: { ...settings.document.value.motionModes, [modelId]: mode } })).success
  }

  function styleFor(modelId: string): LibraryStyle {
    const styles = settings.document.value.libraryStyles
    return Object.hasOwn(styles, modelId) ? styles[modelId] : DEFAULT_STYLE
  }

  /** Sets the model's Natural style; null returns it to the calibrated default. */
  async function setStyle(modelId: string, style: LibraryStyle | null) {
    if (!modelId)
      return false
    const styles = settings.document.value.libraryStyles
    if (style === null)
      return Object.hasOwn(styles, modelId) ? (await settings.update({ libraryStyles: omit(styles, [modelId]) })).success : true
    if (!isStyle(style))
      return false
    const next = clampStyle(style)
    if (Object.hasOwn(styles, modelId) && isEqual(styles[modelId], next))
      return true
    return (await settings.update({ libraryStyles: { ...styles, [modelId]: next } })).success
  }

  async function removeModel(modelId: string) {
    const { motionModes, libraryStyles } = settings.document.value
    if (!Object.hasOwn(motionModes, modelId) && !Object.hasOwn(libraryStyles, modelId))
      return
    await settings.update({ motionModes: omit(motionModes, [modelId]), libraryStyles: omit(libraryStyles, [modelId]) })
  }

  async function reset() {
    await settings.reset()
  }

  return { document: settings.document, modeFor, setMotionMode, styleFor, setStyle, removeModel, reset }
}, {
  synced: { state: true, actions: ['setMotionMode', 'setStyle', 'removeModel', 'reset'] },
})

/**
 * Why a mode cannot play. `library` is the loader's message. `unreachable` means a library file did not arrive; the
 * browser keeps that failure for the page's life, so only a reload of the stage can fetch it again. `rig` means the
 * model lacks hips.
 */
export type VRMMotionFailure
  = | { reason: 'library' | 'unreachable', message: string }
    | { reason: 'rig' }

/** What the stage's VRM is doing. Published by the stage; any window reads it. */
export interface VRMMotionStatus {
  modelId: string
  mode: VRMMotionMode
  state: 'loading' | 'ready' | 'failed'
  /** Set while `state` is `failed`: the model holds a safe standing pose instead. */
  failure: VRMMotionFailure | null
  /** Whether the calibrated rig can walk, or why not. Null until the rig is read. */
  travel: TravelStatus | null
}

/** Asks the stage that shows `modelId` to load its motion again. */
export const vrmMotionRetryEvent = defineEventa<{ modelId: string }>('eventa:event:vrm:motion:retry')

/**
 * Tier 5 runtime memory, never persisted. The stage publishes its VRM motion status; settings windows read it and ask
 * for a retry over the Eventa contract, which also reaches a stage in the same window.
 */
export const useVRMMotionStatus = defineStore('vrm-motion-status', () => {
  const status = ref<VRMMotionStatus | null>(null)
  const retryHandlers = new Set<(modelId: string) => void>()

  const channel = typeof BroadcastChannel === 'undefined' ? undefined : new BroadcastChannel('airi-stores-stage-ui-three-vrm-motion')
  const { context, dispose } = channel
    ? createBroadcastChannelContext(channel)
    : { context: createContext<undefined, BroadcastChannelEmitOptions>(), dispose: () => {} }
  context.on(vrmMotionRetryEvent, ({ body }) => {
    if (body)
      retryHandlers.forEach(handler => handler(body.modelId))
  })
  onScopeDispose(() => {
    dispose()
    channel?.close()
  })

  function publish(next: VRMMotionStatus) {
    if (!isEqual(status.value, next))
      status.value = next
  }

  /** A retiring stage must not clear a status that a replacement stage already published. */
  function clear(modelId: string) {
    if (status.value?.modelId === modelId)
      status.value = null
  }

  /** Reaches the stage in this window and in every other window: the Eventa context also delivers its own emits. */
  function retry(modelId: string) {
    void context.emit(vrmMotionRetryEvent, { modelId })
  }

  /** Registers the stage's retry; returns the removal. */
  function onRetry(handler: (modelId: string) => void) {
    retryHandlers.add(handler)
    return () => retryHandlers.delete(handler)
  }

  return { status, publish, clear, retry, onRetry }
}, {
  synced: { state: true },
})
