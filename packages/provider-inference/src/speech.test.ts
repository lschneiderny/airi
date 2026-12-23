import type { SpeechModel } from '@xsai/audio'

import type { SpeechProvider } from './types'

import groqData from '@xsai-ext/providers-data/groq'

import { generateSpeech } from '@xsai/audio'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { providerIndexTtsVllm } from './providers/local/index-tts-vllm'
import { speech } from './speech'
import { adaptLegacySpeechProvider, createCatalogProvider, createOpenAICompatibleProvider } from './xsai'

const baseURL = 'https://speech.example.com/v1/'
const clip = new Uint8Array([0x52, 0x49, 0x46, 0x46])

function server(contentType: string, status = 200) {
  return vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response(clip, { headers: { 'Content-Type': contentType }, status }))
}

afterEach(() => vi.unstubAllGlobals())

describe('speech', () => {
  it.each(['audio/wav', 'audio/x-m4a', 'audio/ogg; codecs=opus', 'audio/webm', 'application/ogg'])('keeps a %s clip that answers a request for MP3', async (contentType) => {
    const audio = await generateSpeech(speech({ baseURL, fetch: server(contentType), model: 'tts-1' }), { input: 'Hello.', voice: 'alloy' })

    expect(audio.type.replaceAll(' ', '')).toBe(contentType.replaceAll(' ', ''))
    expect(new Uint8Array(await audio.arrayBuffer())).toEqual(clip)
  })

  it.each(['application/json', 'application/problem+json', 'application/xml', 'text/html; charset=utf-8', 'audio/pcm', 'audio/L16; rate=24000', 'audio/L24'])('rejects a %s response to a request for MP3', async (contentType) => {
    const audio = generateSpeech(speech({ baseURL, fetch: server(contentType), model: 'tts-1' }), { input: 'Hello.', voice: 'alloy' })

    await expect(audio).rejects.toMatchObject({ code: 'invalid-response' })
  })

  it('rejects a file that answers a request for raw PCM', async () => {
    const audio = generateSpeech(speech({ baseURL, fetch: server('audio/wav'), model: 'tts-1' }), {
      input: 'Hello.',
      providerOptions: { speech: { outputFormat: 'pcm' } },
      voice: 'alloy',
    })

    await expect(audio).rejects.toMatchObject({ code: 'invalid-response' })
  })

  it('reports the HTTP error of the server', async () => {
    const audio = generateSpeech(speech({ baseURL, fetch: server('audio/wav', 503), model: 'tts-1' }), { input: 'Hello.', voice: 'alloy' })

    await expect(audio).rejects.toMatchObject({ status: 503 })
  })
})

describe('speech of each provider adapter', () => {
  const models: [string, () => Promise<SpeechModel> | SpeechModel][] = [
    ['OpenAI-compatible', () => createOpenAICompatibleProvider({ baseURL }).speech('tts-1')],
    ['catalog', () => createCatalogProvider(groqData, { baseURL }).speech('playai-tts')],
    ['legacy', () => adaptLegacySpeechProvider({ speech: (model: string) => ({ baseURL, model }) }).speech('tts-1')],
    ['Index-TTS', async () => (await providerIndexTtsVllm.createProvider({ baseUrl: baseURL }) as SpeechProvider).speech('tts-1')],
  ]

  it.each(models)('plays the WAV clip of a server that ignores the requested format: %s', async (_name, model) => {
    vi.stubGlobal('fetch', server('audio/wav'))

    const audio = await generateSpeech(await model(), { input: 'Hello.', voice: 'alloy' })

    expect(audio.type).toBe('audio/wav')
  })
})
