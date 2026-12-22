import type { WakeWord } from '@proj-airi/stage-ui/libs/voice/wake-words'

import type { AudioInputPreflightCallback, AudioInputPreflightContext } from '../../../src/types'

import { kwsModel } from '@proj-airi/stage-ui/libs/voice/kws-model-info'

import { readStoredCards, writeStoredCards } from './active-card'
import { configureStorage } from './storage'

export interface WakeWordConfiguration {
  /** ID of a new AIRI Card that owns the wake word. The active card stays active. */
  targetCardId: string
  /** Written wake word, for example the character name. */
  text: string
  /** Pronunciations as token sequences of the pinned KWS model vocabulary. A match of any one wakes the card. */
  pronunciations: string[][]
}

type WakeWordResolver = (context: AudioInputPreflightContext) => WakeWordConfiguration[] | undefined | Promise<WakeWordConfiguration[] | undefined>

/**
 * Adds one AIRI Card with a wake word for each configuration, and selects the `wake-word` Hearing input mode with the microphone on.
 *
 * The case needs no ASR Provider. Electron loads the KWS model pack from its bundle.
 *
 * @example
 * configureWakeWord(() => [{ targetCardId: 'wake-target', text: 'Light up', pronunciations: [['L', 'AY1', 'T', 'AH1', 'P']] }])
 */
export function configureWakeWord(resolve: WakeWordResolver): AudioInputPreflightCallback {
  return async (context) => {
    const configurations = await resolve(context)
    if (!configurations)
      return

    const targets = configurations.map(configuration => ({
      cardId: configuration.targetCardId,
      wakeWord: { text: configuration.text, modelId: kwsModel.id, pronunciations: configuration.pronunciations } satisfies WakeWord,
    }))
    const { active, cards } = await readStoredCards(context.runtime)
    await writeStoredCards(context.runtime, targets.map((target) => {
      if (cards.some(row => row.id === target.cardId))
        throw new Error(`The AIRI Card "${target.cardId}" already exists.`)

      // The copy keeps valid Provider modules. Only the wake word separates the target from the active card.
      const card = structuredClone(active.card)
      card.extensions.airi.wakeWords = [target.wakeWord]
      return { ...active, id: target.cardId, card }
    }))

    const microphoneInput = await context.runtime.runtimePage.evaluate(async () => {
      const devices = await navigator.mediaDevices.enumerateDevices()
      return devices.find(device => device.kind === 'audioinput' && device.label.includes('Fake'))?.deviceId
    })
    if (!microphoneInput)
      throw new Error('Chromium did not expose the file-backed fake microphone.')

    await configureStorage(context.runtime, {
      device: { 'audio.input': microphoneInput, 'audio.input-enabled': true },
      profile: { 'hearing.input-mode': 'wake-word' },
    })
  }
}
