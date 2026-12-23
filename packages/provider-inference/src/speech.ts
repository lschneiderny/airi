import type { SpeechModel } from '@xsai/audio'
import type { HttpOptions } from '@xsai/shared'

import { speech as xsaiSpeech } from '@xsai/audio'

/** Media types of an audio file. Raw samples, such as `audio/L24`, have no header to play them by. */
const AUDIO_FILE = /^(?:audio\/(?!(?:x-)?(?:pcm|raw|basic|l\d+)\b)|application\/ogg\b)/i

/**
 * The xsAI speech adapter, for servers that choose the format of a clip themselves.
 *
 * A request for raw PCM keeps the check of xsAI, because nothing in such a body tells samples from a file.
 */
export function speech(options: HttpOptions): SpeechModel {
  return async (modelOptions) => {
    if (modelOptions.providerOptions?.speech?.outputFormat === 'pcm')
      return xsaiSpeech(options)(modelOptions)

    // NOTICE:
    // Hides the media type of a clip from xsAI, then restores it.
    // xsAI v1 rejects any format but the requested one, and many local servers always send WAV.
    // Source: `speech` in @xsai/audio 1.0.0-beta.15.
    // Remove when xsAI accepts any audio format for a request that is not PCM.
    let clipType: string | undefined
    const response = await xsaiSpeech({
      ...options,
      fetch: async (request) => {
        const response = await (options.fetch ?? globalThis.fetch)(request)
        const contentType = response.headers.get('Content-Type')
        if (!response.ok || !contentType || !AUDIO_FILE.test(contentType))
          return response

        clipType = contentType
        const headers = new Headers(response.headers)
        headers.delete('Content-Type')
        return new Response(response.body, { headers, status: response.status, statusText: response.statusText })
      },
    })(modelOptions)
    if (clipType)
      response.headers.set('Content-Type', clipType)
    return response
  }
}
