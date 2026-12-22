import type { AudioCaptureFormat } from '@proj-airi/vitest-plugin-fakemic'

import type { AudioInputPreflightCallback, AudioInputPreflightContext } from '../../../src/types'
import type { ProviderConfiguration } from './provider'

import { configureProvider } from './provider'
import { configureStorage } from './storage'

export interface HearingModuleConfiguration {
  /** @default undefined */
  captureFormat?: AudioCaptureFormat
  /** @default false */
  microphoneEnabled?: boolean
  /**
   * Sends each accepted transcript to chat. Without it, AIRI keeps the transcript as a voice draft.
   * @default false
   */
  autoSend?: boolean
  /**
   * Lets an LLM clean up each transcript before it is sent. When unset, the case keeps the application setting.
   * @default undefined
   */
  rephrase?: boolean
  provider: ProviderConfiguration
}

type HearingModuleResolver = (context: AudioInputPreflightContext) => HearingModuleConfiguration | undefined | Promise<HearingModuleConfiguration | undefined>

/** Configures the hearing module with the ASR Provider selected by one case. */
export function configureModuleHearing(resolve: HearingModuleResolver): AudioInputPreflightCallback {
  return async (context) => {
    const configuration = await resolve(context)
    if (!configuration)
      return

    await configureProvider(context.runtime, configuration.provider)
    const microphoneInput = await context.runtime.runtimePage.evaluate(async () => {
      const devices = await navigator.mediaDevices.enumerateDevices()
      return devices.find(device => device.kind === 'audioinput' && device.label.includes('Fake'))?.deviceId
    })
    if (!microphoneInput)
      throw new Error('Chromium did not expose the file-backed fake microphone.')

    await configureStorage(context.runtime, {
      device: { 'audio.input': microphoneInput, 'audio.input-enabled': configuration.microphoneEnabled ?? false },
      profile: {
        'hearing.active-provider': configuration.provider.id,
        'hearing.active-model': configuration.provider.model,
        'hearing.auto-send-enabled': configuration.autoSend ?? false,
        ...(configuration.rephrase === undefined ? {} : { 'hearing.rephrase-enabled': configuration.rephrase }),
      },
    })
    context.runtime.transcriptionCaptureFormat = configuration.captureFormat
  }
}
