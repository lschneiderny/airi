import type { Page } from 'playwright'

import { readClientSettingsExpression } from '@proj-airi/stage-shared/client-rows'

import { describe, expect, it } from '../../src'
import { configureModuleHearing, configureOnboarding } from '../shared/configurations'
import { enableHearingPlaygroundMicrophone, openHearingPlayground, readHearingPlaygroundTranscriptions } from '../shared/interactions'
import { appleSpeechAsr } from '../shared/providers'

// ROOT CAUSE:
//
// Chromium starts the non-looping fake microphone as soon as getUserMedia opens.
// Hearing requests microphone permission before the test starts monitoring, so a
// short fixture can finish before the Provider receives a speech segment. This
// fixture keeps 20 seconds of leading silence before the native transcription.
const input = new URL('../long-leading-silence/input.test.wav', import.meta.url)
const preflight = [
  configureOnboarding(() => ({ completed: true })),
  configureModuleHearing(async (context) => {
    const isMacOS = await context.runtime.runtimePage.evaluate(() => 'platform' in window && window.platform === 'darwin')
    context.skip(!isMacOS, 'Apple Speech requires macOS 26 or later.')
    if (!isMacOS)
      return undefined

    return {
      provider: appleSpeechAsr({ locale: 'en-US' }),
    }
  }),
]

function readHearingSettings(page: Page) {
  return page.evaluate<Record<string, unknown>>(readClientSettingsExpression(['hearing.active-model', 'hearing.active-provider', 'providers.configured']))
}

async function waitForStoredLocale(page: Page, locale: string) {
  await expect.poll(async () => {
    const settings = await page.evaluate<Record<string, Record<string, { config?: { locale?: string } }> | undefined>>(readClientSettingsExpression())
    return settings['providers.configured']?.['apple-speech-transcription']?.config?.locale
  }, { timeout: 30_000 }).toBe(locale)
}

describe('Apple Speech audio input', () => {
  it('configures the native locale and transcribes through the Electron Provider', { input, preflight }, async ({ audio }) => {
    const page = await openHearingPlayground(audio)
    audio.activatePage(page)
    const localeCombobox = page.getByTestId('apple-speech-locale').getByRole('combobox')
    try {
      await localeCombobox.waitFor({ state: 'visible', timeout: 10_000 })
    }
    catch (error) {
      const diagnostics = await page.evaluate(() => ({
        localeFieldCount: document.querySelectorAll('[data-testid="apple-speech-locale"]').length,
        localeTextVisible: document.body.textContent?.includes('Locale') ?? false,
      }))
      throw new Error(`Apple Speech locale field is unavailable: ${JSON.stringify({ ...diagnostics, settings: await readHearingSettings(page) })}`, { cause: error })
    }
    await localeCombobox.click()
    const localeOptions = await page.getByRole('option').allTextContents()
    expect(localeOptions.some(option => option.includes('en-US'))).toBe(true)

    const zhCNOption = page.getByRole('option').filter({ hasText: 'zh-CN' }).first()
    await zhCNOption.click()
    await waitForStoredLocale(page, 'zh-CN')

    await localeCombobox.click()
    const enUSOption = page.getByRole('option').filter({ hasText: 'en-US' }).first()
    await enUSOption.click()
    await waitForStoredLocale(page, 'en-US')

    await enableHearingPlaygroundMicrophone(page)
    try {
      await readHearingPlaygroundTranscriptions(page, 1)
    }
    catch (error) {
      const diagnostics = await page.evaluate(() => ({
        piniaActionEvents: window.__airiAudioInputE2E?.piniaActionEvents ?? [],
        probeInstalled: Boolean(window.__airiAudioInputE2E),
        streamingTranscriptionReady: window.__airiAudioInputE2E?.streamingTranscriptionReady ?? false,
        streamingTranscriptionUpdates: window.__airiAudioInputE2E?.streamingTranscriptionUpdates ?? [],
      }))
      throw new Error(`Apple Speech did not produce a transcript: ${JSON.stringify({ ...diagnostics, settings: await readHearingSettings(page) })}`, { cause: error })
    }

    await expect.poll(async () => (
      await page.getByTestId('hearing-playground-transcript').allTextContents()
    ).join(' '), { timeout: 60_000 }).toMatch(/Just let go[.!?]?/i)
  })
})
