import type { PcmBlock, PlayedAudio, TtsRequest } from '@proj-airi/pipelines-audio'

import type { SpeechAudio, SpeechOutputEvent, StreamingTranscriber, TranscriptionEvent } from '../../index'

import { AudioInput, Playback } from '@proj-airi/pipelines-audio'
import { createPushStream } from '@proj-airi/stream-kit'
import { describe, expect, it, vi } from 'vitest'

import { SPEECH_LEAD_LIMIT_MS, VoiceController, VoiceResponse } from '../../index'
import { keepOpen, pcmSource } from '../../testing/audio'

describe('voiceController output', () => {
  it('exposes pipeline sentence starts and resets alignment for each response', async () => {
    const started = vi.fn()
    const ended = vi.fn()
    const playback = new Playback({ nowMs: () => 0, play: (clip) => {
      clip.onStart?.(0)
      return { done: Promise.resolve({ throughMs: 1 }), stop: async () => ({ throughMs: 0 }) }
    } })
    const controller = new VoiceController({ speech: () => ({
      playback,
      synthesize: async () => new Blob(['speech']),
      onPlaybackStart: started,
      onPlaybackEnd: ended,
    }) })
    for (const turnId of ['first', 'second']) {
      const response = controller.openResponse({ sessionId: 'alice', turnId })
      const speech = response.openSpeech({ purpose: 'answer' })
      speech.write('One two three four, five six. Next sentence.')
      speech.end()
      expect(await response.finish()).toBe('finished')
    }
    const clips = started.mock.calls.map(([clip]) => [clip.text, clip.sentenceIndex, clip.sentenceStart])
    const expected = [['One two three four,', 0, true], ['five six.', 0, false], ['Next sentence.', 1, true]]
    expect(clips).toEqual([...expected, ...expected])
    expect(ended.mock.calls.map(([clip]) => clip)).toEqual(started.mock.calls.map(([clip]) => clip))
    await controller.close()
  })

  it('shows a face alone in a segment after the clip before it and never synthesizes it', async () => {
    const shown: string[] = []
    const requested: string[] = []
    const playback = new Playback({ nowMs: () => 0, play: (clip) => {
      clip.onStart?.(0)
      return { done: Promise.resolve({ throughMs: 1 }), stop: async () => ({ throughMs: 0 }) }
    } })
    const controller = new VoiceController({ speech: () => ({
      playback,
      synthesize: async (request) => {
        requested.push(request.text)
        return new Blob(['speech'])
      },
      onPlaybackStart: clip => shown.push(`clip:${clip.text}`),
      onDisplayText: text => shown.push(`display:${text}`),
    }) })
    const response = controller.openResponse({ sessionId: 'alice', turnId: 'face' })
    const speech = response.openSpeech({ purpose: 'answer' })
    speech.write('That was fun! :3')
    speech.end()
    expect(await response.finish()).toBe('finished')
    expect(shown).toEqual(['clip:That was fun!', 'display::3'])
    expect(requested).toEqual(['That was fun!'])
    await controller.close()
  })

  it('leaves streaming-provider sentence alignment undefined', async () => {
    const started = vi.fn()
    const playback = new Playback({ nowMs: () => 0, play: (clip) => {
      clip.onStart?.(0)
      return { done: Promise.resolve({ throughMs: 1 }), stop: async () => ({ throughMs: 0 }) }
    } })
    const controller = new VoiceController({ speech: () => ({
      playback,
      onPlaybackStart: started,
      stream: async (text) => {
        let input = ''
        for await (const part of text)
          input += part
        expect(input).toBe('Hello.')
        return new ReadableStream<SpeechAudio>({ start(controller) {
          controller.enqueue({ text: 'Hello.', audio: new Blob(['speech']) })
          controller.close()
        } })
      },
    }) })
    const response = controller.openResponse({ sessionId: 'alice', turnId: 'streaming' })
    const speech = response.openSpeech({ purpose: 'answer' })
    speech.write('Hello.')
    speech.end()
    expect(await response.finish()).toBe('finished')
    expect(started).toHaveBeenCalledTimes(1)
    expect(started.mock.calls[0][0].sentenceIndex).toBeUndefined()
    expect(started.mock.calls[0][0].sentenceStart).toBeUndefined()
    await controller.close()
  })

  it('offers the opening lead-in once per turn, capped, on buffered and streamed speech', async () => {
    const leads: number[] = []
    const openings: boolean[] = []
    // A driver that reports one buffer per clip, as a decoded blob is, and records the lead each clip asked for.
    const playback = new Playback({ nowMs: () => 0, play: (clip) => {
      const lead = clip.onReady?.({ samples: new Float32Array(4), sampleRate: 4, offsetMs: 0, playableAtMs: 0, first: true })
      leads.push(Math.min(typeof lead === 'number' ? lead : 0, clip.maxLeadMs ?? 0))
      clip.onStart?.(0)
      return { done: Promise.resolve({ throughMs: 1 }), stop: async () => ({ throughMs: 0 }) }
    } })
    const onPlaybackReady = vi.fn((_clip, audio: { opening: boolean }) => {
      openings.push(audio.opening)
      return 400
    })
    const buffered = new VoiceController({ speech: () => ({ playback, synthesize: async () => new Blob(['speech']), onPlaybackReady }) })
    for (const turnId of ['first', 'second']) {
      const response = buffered.openResponse({ sessionId: 'alice', turnId })
      const speech = response.openSpeech({ purpose: 'answer' })
      speech.write('One two three four, five six. Next sentence.')
      speech.end()
      expect(await response.finish()).toBe('finished')
    }
    // Three clips per turn: only each turn's first takes a lead, and never more than the limit.
    expect(openings).toEqual([true, false, false, true, false, false])
    expect(leads).toEqual([SPEECH_LEAD_LIMIT_MS, 0, 0, SPEECH_LEAD_LIMIT_MS, 0, 0])
    await buffered.close()

    leads.length = 0
    openings.length = 0
    const streamed = new VoiceController({ speech: () => ({ playback, onPlaybackReady, stream: async (text) => {
      for await (const _part of text) {
        // Consume the text before the parts are produced.
      }
      return new ReadableStream<SpeechAudio>({ start(controller) {
        controller.enqueue({ text: 'Hello.', audio: new Blob(['a']) })
        controller.enqueue({ text: 'Again.', audio: new Blob(['b']) })
        controller.close()
      } })
    } }) })
    const response = streamed.openResponse({ sessionId: 'alice', turnId: 'streamed' })
    const speech = response.openSpeech({ purpose: 'answer' })
    speech.write('Hello. Again.')
    speech.end()
    expect(await response.finish()).toBe('finished')
    expect(openings).toEqual([true, false])
    expect(leads).toEqual([SPEECH_LEAD_LIMIT_MS, 0])
    await streamed.close()
  })

  it('withdraws a clip stopped during its lead-in without announcing it', async () => {
    const started = vi.fn()
    const ended = vi.fn()
    const withdrawn = vi.fn()
    // The driver schedules the first sample later and never reaches it: the clip waits in its lead-in.
    const playback = new Playback({ nowMs: () => 0, play: (clip) => {
      clip.onReady?.({ samples: new Float32Array(4), sampleRate: 4, offsetMs: 0, playableAtMs: 0, first: true })
      return { done: new Promise<{ throughMs: number }>(() => {}), stop: async () => ({ throughMs: 0 }) }
    } })
    const controller = new VoiceController({ speech: () => ({
      playback,
      synthesize: async () => new Blob(['speech']),
      onPlaybackReady: () => 120,
      onPlaybackStart: started,
      onPlaybackEnd: ended,
      onPlaybackWithdrawn: withdrawn,
    }) })
    const response = controller.openResponse({ sessionId: 'alice', turnId: 'withdrawn' })
    const speech = response.openSpeech({ purpose: 'answer' })
    await speech.write('Hello.')
    speech.end()
    await expect.poll(() => withdrawn.mock.calls.length + started.mock.calls.length).toBe(0)
    await new Promise(resolve => setTimeout(resolve, 0))
    speech.cancel('Interrupted')
    await response.finish()
    await expect.poll(() => withdrawn.mock.calls.length).toBe(1)
    expect(started).not.toHaveBeenCalled()
    expect(ended).not.toHaveBeenCalled()
    await controller.close()
  })

  it('ends the speaking indicator only after cancelled audio becomes silent', async () => {
    const silence = Promise.withResolvers<{ throughMs: number }>()
    const started = vi.fn()
    const ended = vi.fn()
    const playback = new Playback({ nowMs: () => 0, play: (clip) => {
      clip.onStart?.(0)
      return { done: new Promise<{ throughMs: number }>(() => {}), stop: () => silence.promise }
    } })
    const controller = new VoiceController({
      speech: () => ({ playback, synthesize: async () => new Blob(['speech']), onPlaybackStart: started, onPlaybackEnd: ended }),
    })
    const response = controller.openResponse({ sessionId: 'alice', turnId: 'indicator' })
    const speech = response.openSpeech({ purpose: 'answer' })
    await speech.write('Hello.')
    speech.end()
    await expect.poll(() => started.mock.calls.length).toBe(1)
    speech.cancel('Acknowledgment replaced')
    expect(ended).not.toHaveBeenCalled()
    silence.resolve({ throughMs: 10 })
    await response.finish()
    await expect.poll(() => ended.mock.calls.length).toBe(1)
    await controller.close()
  })

  it('reports a finished response as silent when a later input interrupts it', async () => {
    const playback = new Playback({ nowMs: () => 0, play: () => ({ done: Promise.resolve({ throughMs: 1 }), stop: async () => ({ throughMs: 0 }) }) })
    const controller = new VoiceController({ speech: () => ({ playback, synthesize: async () => new Blob(['speech']) }) })
    const turn = { sessionId: 'alice', turnId: 'finished' }
    const response = controller.openResponse(turn)
    const speech = response.openSpeech({ purpose: 'answer' })
    speech.write('Done.')
    speech.end()
    expect(await response.finish()).toBe('finished')

    const interruption = controller.interrupt({ turns: [turn], cause: 'speech-input' })

    expect(await interruption.silenced).toEqual([{ turn, status: 'silent' }])
    expect(await interruption.done).toEqual({ status: 'recorded', notifications: [] })
    await controller.close()
  })

  it('preserves earlier reserved speech when an intermediate producer is cancelled', async () => {
    const firstAudio = Promise.withResolvers<Blob>()
    const played: string[] = []
    const requested: string[] = []
    const playback = new Playback({ nowMs: () => 0, play: clip => ({
      done: (clip.audio as Blob).text().then((text) => {
        played.push(text)
        return { throughMs: 1 }
      }),
      stop: async () => ({ throughMs: 0 }),
    }) })
    const controller = new VoiceController({ transcriber: vi.fn(), submit: vi.fn(), speech: () => ({ playback, synthesize: async (request) => {
      requested.push(request.text)
      return request.text === 'First.' ? firstAudio.promise : new Blob([request.text])
    } }) })
    const response = controller.openResponse({ sessionId: 'alice', turnId: 'ordered' })
    const first = response.openSpeech({ purpose: 'first' })
    const middle = response.openSpeech({ purpose: 'middle' })
    const last = response.openSpeech({ purpose: 'last' })
    await first.write('First.')
    first.end()
    await last.write('Last.')
    last.end()
    middle.cancel('Skipped')
    await expect.poll(() => requested).toContain('Last.')
    expect(played).toEqual([])
    firstAudio.resolve(new Blob(['First.']))
    expect(await response.finish()).toBe('finished')
    expect(played).toEqual(['First.', 'Last.'])
    await controller.close()
  })

  it('plays a response that opens after another one only once that one closes', async () => {
    const firstDone = Promise.withResolvers<{ throughMs: number }>()
    const played: string[] = []
    const requested: string[] = []
    const playback = new Playback({ nowMs: () => 0, play: clip => ({
      done: (clip.audio as Blob).text().then((text) => {
        played.push(text)
        return text === 'First.' ? firstDone.promise : { throughMs: 1 }
      }),
      stop: async () => ({ throughMs: 0 }),
    }) })
    const controller = new VoiceController({ transcriber: vi.fn(), submit: vi.fn(), speech: () => ({ playback, synthesize: async (request) => {
      requested.push(request.text)
      return new Blob([request.text])
    } }) })
    const first = { sessionId: 'alice', turnId: 'first' }
    const firstResponse = controller.openResponse(first)
    const firstSpeech = firstResponse.openSpeech({ purpose: 'answer' })
    await firstSpeech.write('First.')
    firstSpeech.end()
    await expect.poll(() => played).toEqual(['First.'])

    const later = controller.openResponse({ sessionId: 'alice', turnId: 'later' }, { after: [first] })
    const laterSpeech = later.openSpeech({ purpose: 'answer' })
    await laterSpeech.write('Later.')
    laterSpeech.end()
    await expect.poll(() => requested).toContain('Later.')
    expect(played).toEqual(['First.'])

    const firstFinished = firstResponse.finish()
    firstDone.resolve({ throughMs: 1 })
    expect(await firstFinished).toBe('finished')
    expect(await later.finish()).toBe('finished')
    expect(played).toEqual(['First.', 'Later.'])
    await controller.close()
  })

  it('skips a single failed segment and plays the rest of the speech stream', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const played: string[] = []
    const playback = new Playback({ nowMs: () => 0, play: clip => ({
      done: (clip.audio as Blob).text().then((text) => {
        played.push(text)
        return { throughMs: 1 }
      }),
      stop: async () => ({ throughMs: 0 }),
    }) })
    const controller = new VoiceController({ speech: () => ({ playback, synthesize: async (request) => {
      if (request.text.includes('Two'))
        throw new Error('rate limit exceeded(RPM)')
      return new Blob([request.text.trim()])
    } }) })
    const response = controller.openResponse({ sessionId: 'alice', turnId: 'rate-limited' })
    const speech = response.openSpeech({ purpose: 'answer' })
    await speech.write('One.\n\nTwo.\n\nThree.\n\n')
    speech.end()
    expect((await speech.done).status).toBe('finished')
    expect(await response.finish()).toBe('finished')
    expect(played.join(' ')).toContain('One.')
    expect(played.join(' ')).toContain('Three.')
    expect(played.join(' ')).not.toContain('Two.')
    expect(warn).toHaveBeenCalled()
    warn.mockRestore()
    await controller.close()
  })

  it('keeps the played part of a failed streamed segment and plays the rest of the speech stream', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const played: string[] = []
    const block = (sourceId: string) => ({ range: { sourceId, startFrame: 0, endFrame: 1 }, sampleRate: 24000, channels: [new Float32Array(1)] })
    const playback = new Playback({ nowMs: () => 0, play: clip => ({
      done: (async () => {
        const reader = (clip.audio as ReadableStream<PcmBlock>).getReader()
        let blocks = 0
        let sourceId = ''
        for (let result = await reader.read(); !result.done; result = await reader.read()) {
          blocks += 1
          sourceId = result.value.range.sourceId
        }
        played.push(`${sourceId}:${blocks}`)
        return { throughMs: 1 }
      })(),
      stop: async () => ({ throughMs: 0 }),
    }) })
    const controller = new VoiceController({ speech: () => ({ playback, synthesize: async (request) => {
      const text = request.text.trim()
      let sent = false
      // The second read fails for "Two.", after its first block played, as a connection that resets mid-body.
      return new ReadableStream<PcmBlock>({ pull(output) {
        if (!sent) {
          sent = true
          output.enqueue(block(text))
        }
        else if (text === 'Two.') {
          output.error(new Error('Connection reset'))
        }
        else {
          output.close()
        }
      } }, { highWaterMark: 0 })
    } }) })
    const response = controller.openResponse({ sessionId: 'alice', turnId: 'stream-failed' })
    const speech = response.openSpeech({ purpose: 'answer' })
    await speech.write('One.\n\nTwo.\n\nThree.\n\n')
    speech.end()
    expect((await speech.done).status).toBe('finished')
    expect(await response.finish()).toBe('finished')
    expect(played).toEqual(['One.:1', 'Two.:1', 'Three.:1'])
    expect(warn).toHaveBeenCalled()
    warn.mockRestore()
    await controller.close()
  })

  it('fails the speech when every streamed segment fails before its first block', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const playback = new Playback({ nowMs: () => 0, play: clip => ({
      done: (async () => {
        const reader = (clip.audio as ReadableStream<PcmBlock>).getReader()
        let result = await reader.read()
        while (!result.done)
          result = await reader.read()
        return { throughMs: 0 }
      })(),
      stop: async () => ({ throughMs: 0 }),
    }) })
    const controller = new VoiceController({ speech: () => ({ playback, synthesize: async () => new ReadableStream<PcmBlock>({ pull(output) {
      output.error(new Error('Connection reset'))
    } }, { highWaterMark: 0 }) }) })
    const response = controller.openResponse({ sessionId: 'alice', turnId: 'stream-no-audio' })
    const speech = response.openSpeech({ purpose: 'answer' })
    await speech.write('One.\n\nTwo.\n\n')
    speech.end()
    expect((await speech.done).status).toBe('failed')
    warn.mockRestore()
    await controller.close()
  })

  it('holds a synthesis slot until playback reads the streamed segment to its end', async () => {
    const requested: string[] = []
    const sources: ReadableStreamDefaultController<PcmBlock>[] = []
    const playback = new Playback({ nowMs: () => 0, play: clip => ({
      done: (async () => {
        const reader = (clip.audio as ReadableStream<PcmBlock>).getReader()
        let result = await reader.read()
        while (!result.done)
          result = await reader.read()
        return { throughMs: 1 }
      })(),
      stop: async () => ({ throughMs: 0 }),
    }) })
    const controller = new VoiceController({ speech: () => ({ playback, synthesize: async (request) => {
      requested.push(request.text.trim())
      return new ReadableStream<PcmBlock>({ start(output) {
        sources.push(output)
      } })
    } }) })
    const response = controller.openResponse({ sessionId: 'alice', turnId: 'stream-slots' })
    const speech = response.openSpeech({ purpose: 'answer' })
    await speech.write('One.\n\nTwo.\n\nThree.\n\nFour.\n\nFive.\n\nSix.\n\n')
    speech.end()
    await expect.poll(() => requested.length).toBe(4)
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(requested).toHaveLength(4)
    sources[0]!.close()
    await expect.poll(() => requested).toContain('Five.')
    for (let index = 1; index < 6; index++) {
      await expect.poll(() => sources.length).toBeGreaterThan(index)
      sources[index]!.close()
    }
    expect((await speech.done).status).toBe('finished')
    expect(await response.finish()).toBe('finished')
    await controller.close()
  })

  it('fails the speech when no segment could be synthesized', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const playback = new Playback({ nowMs: () => 0, play: () => ({ done: Promise.resolve({ throughMs: 1 }), stop: async () => ({ throughMs: 0 }) }) })
    const controller = new VoiceController({ speech: () => ({ playback, synthesize: async () => {
      throw new Error('invalid api key')
    } }) })
    const response = controller.openResponse({ sessionId: 'alice', turnId: 'no-audio' })
    const speech = response.openSpeech({ purpose: 'answer' })
    await speech.write('One.\n\nTwo.\n\n')
    speech.end()
    const outcome = await speech.done
    expect(outcome.status).toBe('failed')
    warn.mockRestore()
    await controller.close()
  })

  it('plays bidirectional synthesis output before the provider ends', async () => {
    const words: string[] = []
    const samples: number[] = []
    const captions: string[] = []
    const output = createPushStream<SpeechAudio>()
    const playback = new Playback({ nowMs: () => 0, play: (clip) => {
      if (!(clip.audio instanceof ReadableStream))
        throw new Error('Expected streaming PCM')
      clip.onStart?.(0)
      const reader = clip.audio.getReader()
      const done = (async () => {
        while (true) {
          const result = await reader.read()
          if (result.done)
            break
          samples.push(...result.value.channels[0])
        }
        reader.releaseLock()
        return { throughMs: samples.length }
      })()
      return { done, stop: async () => {
        await reader.cancel()
        return { throughMs: samples.length }
      } }
    } })
    const controller = new VoiceController({ transcriber: vi.fn(), submit: vi.fn(), speech: () => ({ playback, onPlaybackStart: clip => captions.push(clip.text), stream: async (text) => {
      void (async () => {
        for await (const part of text)
          words.push(part)
      })()
      return output.stream
    } }) })
    const response = controller.openResponse({ sessionId: 'alice', turnId: 'answer' })
    const speech = response.openSpeech({ purpose: 'answer' })
    await speech.write('**Hello**')
    await speech.write(' there')
    speech.end()
    await expect.poll(() => words).toEqual(['Hello there'])
    output.write({ text: 'Hello there', audio: new ReadableStream({ start(controller) {
      controller.enqueue({ range: { sourceId: 'tts', startFrame: 0, endFrame: 2 }, sampleRate: 1000, channels: [new Float32Array([0.25, 0.5])] })
      controller.close()
    } }) })
    await expect.poll(() => samples).toEqual([0.25, 0.5])
    expect(captions).toEqual(['Hello there'])
    output.close()
    expect(await response.finish()).toBe('finished')
    await controller.close()
  })

  describe('authored pauses in streamed speech (#481)', () => {
    /**
     * A driver on a test clock: each clip lasts one second from its requested start and is fully scheduled at once, so
     * the group places the next clip on the clock without waiting for an end. A clip starts only once the clock
     * reaches it, and `endAll` ends every clip.
     */
    function clockedPlayback() {
      const clock = { nowMs: 0 }
      const starts: number[] = []
      const pending: (() => void)[] = []
      const playback = new Playback({ nowMs: () => clock.nowMs, play: (clip) => {
        const startMs = clip.startAtMs ?? clock.nowMs
        starts.push(startMs)
        if (startMs <= clock.nowMs)
          clip.onStart?.(startMs)
        const done = Promise.withResolvers<PlayedAudio>()
        pending.push(() => done.resolve({ throughMs: 1000, interval: { startMs, endMs: startMs + 1000 } }))
        return { done: done.promise, scheduled: Promise.resolve(startMs + 1000), stop: async () => ({ throughMs: 0 }) }
      } })
      return { clock, starts, playback, endAll: () => pending.splice(0).forEach(end => end()) }
    }

    /**
     * A provider that returns its whole input as one part without text, once its input ends, or nothing for `silent`
     * input. `closed` lists the calls whose input ended.
     */
    function mergingProvider(inputs: string[], silent = new Set<string>(), closed: number[] = []) {
      return async (text: ReadableStream<string>) => {
        const index = inputs.push('') - 1
        return new ReadableStream<SpeechAudio>({ async start(controller) {
          for await (const part of text)
            inputs[index] += part
          closed.push(index)
          if (!silent.has(inputs[index]!.trim()))
            controller.enqueue({ audio: new Blob([inputs[index]!]) })
          controller.close()
        } })
      }
    }

    it('plays a DELAY between sentences on the playback clock whatever parts the provider returns', async () => {
      const { starts, playback, endAll } = clockedPlayback()
      const inputs: string[] = []
      const specials: string[] = []
      const controller = new VoiceController({ speech: () => ({ playback, onSpecial: special => specials.push(special), stream: mergingProvider(inputs) }) })
      const response = controller.openResponse({ sessionId: 'alice', turnId: 'pause' })
      const speech = response.openSpeech({ purpose: 'answer' })
      speech.write('First of all, the garden looks lovely. ')
      speech.special('<|DELAY 1|>')
      speech.special('<|ACT {"emotion":"happy"}|>')
      speech.write('Second, the tea is ready now.')
      speech.end()

      // The first part ends at 1000 ms; the second waits the written second after it.
      await expect.poll(() => starts).toEqual([0, 2000])
      expect(specials).toEqual(['<|DELAY 1|>', '<|ACT {"emotion":"happy"}|>'])
      expect(inputs.map(input => input.trim())).toEqual(['First of all, the garden looks lovely.', 'Second, the tea is ready now.'])
      endAll()
      expect(await response.finish()).toBe('finished')
      await controller.close()
    })

    it('waits an opening pause from when it was written and adds consecutive pauses', async () => {
      const { clock, starts, playback, endAll } = clockedPlayback()
      const inputs: string[] = []
      const controller = new VoiceController({ speech: () => ({ playback, stream: mergingProvider(inputs) }) })
      const response = controller.openResponse({ sessionId: 'alice', turnId: 'opening' })
      const speech = response.openSpeech({ purpose: 'answer' })
      clock.nowMs = 500
      speech.special('<|DELAY 1|>')
      speech.write('Hello there. ')
      speech.special('<|DELAY 1|>')
      speech.special('<|BREAK 2|>')
      speech.write('Bye.')
      speech.special('<|DELAY 1|>')
      speech.end()

      await expect.poll(() => starts).toEqual([1500, 1500 + 1000 + 3000])
      // The pause at the end starts no provider call.
      expect(inputs.map(input => input.trim())).toEqual(['Hello there.', 'Bye.'])
      endAll()
      expect(await response.finish()).toBe('finished')
      await controller.close()
    })

    it('keeps the pauses around text that returned no audio', async () => {
      const { starts, playback, endAll } = clockedPlayback()
      const inputs: string[] = []
      const controller = new VoiceController({ speech: () => ({ playback, stream: mergingProvider(inputs, new Set(['B.'])) }) })
      const response = controller.openResponse({ sessionId: 'alice', turnId: 'silent-middle' })
      const speech = response.openSpeech({ purpose: 'answer' })
      speech.write('A. ')
      speech.special('<|DELAY 1|>')
      speech.write('B. ')
      speech.special('<|DELAY 2|>')
      speech.write('C.')
      speech.end()

      // A ends at 1000 ms; C waits both pauses, 3 s, after it.
      await expect.poll(() => starts).toEqual([0, 4000])
      expect(inputs.map(input => input.trim())).toEqual(['A.', 'B.', 'C.'])
      endAll()
      expect(await response.finish()).toBe('finished')
      await controller.close()
    })

    it('keeps opening pauses around text that returned no audio', async () => {
      const { clock, starts, playback, endAll } = clockedPlayback()
      const inputs: string[] = []
      const controller = new VoiceController({ speech: () => ({ playback, stream: mergingProvider(inputs, new Set(['A.'])) }) })
      const response = controller.openResponse({ sessionId: 'alice', turnId: 'silent-opening' })
      const speech = response.openSpeech({ purpose: 'answer' })
      clock.nowMs = 500
      speech.special('<|DELAY 1|>')
      speech.write('A. ')
      speech.special('<|DELAY 2|>')
      speech.write('C.')
      speech.end()

      // Written at 500 ms, the pauses end one after the other at 3500 ms.
      await expect.poll(() => starts).toEqual([3500])
      endAll()
      expect(await response.finish()).toBe('finished')
      await controller.close()
    })

    it('ends the provider input at a pause and starts the next call before the reply or the audio ends', async () => {
      const { starts, playback, endAll } = clockedPlayback()
      const inputs: string[] = []
      const closed: number[] = []
      const controller = new VoiceController({ speech: () => ({ playback, stream: mergingProvider(inputs, new Set(), closed) }) })
      const response = controller.openResponse({ sessionId: 'alice', turnId: 'prefetch' })
      const speech = response.openSpeech({ purpose: 'answer' })
      speech.write('One. ')
      speech.special('<|DELAY 1|>')
      speech.write('Two. And')

      // The reply is still open and no clip has ended: the first input ended at the pause and its part is placed.
      await expect.poll(() => closed).toEqual([0])
      await expect.poll(() => starts).toEqual([0])
      expect(inputs.map(input => input.trim())).toEqual(['One.', 'Two.'])
      speech.write(' three.')
      speech.end()
      await expect.poll(() => starts).toEqual([0, 2000])
      endAll()
      expect(await response.finish()).toBe('finished')
      await controller.close()
    })

    it('fails the speech when a provider cancels its input before the speech ends it', async () => {
      const { playback } = clockedPlayback()
      const merging = mergingProvider([])
      let calls = 0
      const gaveUp = Promise.withResolvers<void>()
      const controller = new VoiceController({ speech: () => ({ playback, stream: async (text) => {
        if (calls++ === 0)
          return merging(text)
        // The call after the pause gives up on its input while the audio before the pause still plays.
        await text.cancel('Provider closed')
        gaveUp.resolve()
        return new ReadableStream<SpeechAudio>({ start: controller => controller.close() })
      } }) })
      const response = controller.openResponse({ sessionId: 'alice', turnId: 'provider-closed' })
      const speech = response.openSpeech({ purpose: 'answer' })
      speech.write('One. ')
      speech.special('<|DELAY 1|>')
      speech.write('Two. And')
      await gaveUp.promise
      speech.end()

      expect(await speech.done).toMatchObject({ status: 'failed', error: { message: 'Speech provider completed before text input ended' } })
      await controller.close()
    })

    /** Follows `tts-request` and `tts-result` pairs as a consumer would, recording any result without its request. */
    function requestTracker() {
      const open = new Set<string>()
      const requested: string[] = []
      const orphans: string[] = []
      const listen = (event: SpeechOutputEvent) => {
        if (event.type === 'tts-request') {
          requested.push(event.segmentId)
          open.add(event.segmentId)
        }
        if (event.type === 'tts-result' && !open.delete(event.segmentId))
          orphans.push(event.segmentId)
      }
      return { open, requested, orphans, listen }
    }

    it.each(['cancel', 'finish'] as const)('pairs every request with one later result when a listener calls %s during a request', async (action) => {
      const { starts, playback, endAll } = clockedPlayback()
      const inputs: string[] = []
      const controller = new VoiceController({ speech: () => ({ playback, stream: mergingProvider(inputs) }) })
      const response = controller.openResponse({ sessionId: 'alice', turnId: `reentrant-${action}` })
      let requests = 0
      response.subscribe((event) => {
        if (event.type !== 'tts-request' || ++requests !== 2)
          return
        if (action === 'cancel') {
          response.cancel('Stop speaking')
          return
        }
        void response.finish()
        // The ended speech takes no more input, even while the write that announced the request still delivers.
        speech.flush()
      })
      const tracker = requestTracker()
      response.subscribe(tracker.listen)
      const speech = response.openSpeech({ purpose: 'answer' })
      speech.write('One. ')
      speech.special('<|DELAY 1|>')
      speech.write('Two')
      speech.special('<|DELAY 1|>')
      speech.write('Three. And')
      expect(speech.write(' Late.')).toEqual({ status: 'closed' })

      await expect.poll(() => tracker.open.size).toBe(0)
      // Finishing ends the speech after the write that announced the request, so all of its text and pauses keep their
      // order; cancelling starts no provider.
      await expect.poll(() => starts).toEqual(action === 'finish' ? [0, 2000, 4000] : [])
      expect(inputs.map(input => input.trim())).toEqual(action === 'finish' ? ['One.', 'Two', 'Three. And'] : [])
      endAll()
      await response.finish()
      expect(tracker.requested).toHaveLength(action === 'finish' ? 3 : 2)
      expect(tracker.orphans).toEqual([])
      expect(tracker.open.size).toBe(0)
      await controller.close()
    })

    it.each(['cancel', 'finish'] as const)('closes a finishing response once when a listener calls %s during its last text', async (action) => {
      const { starts, playback, endAll } = clockedPlayback()
      const closed = vi.fn()
      const response = new VoiceResponse({ sessionId: 'alice', turnId: `closing-${action}` }, { playback, stream: mergingProvider([]) }, closed)
      let requests = 0
      response.subscribe((event) => {
        if (event.type === 'tts-request' && ++requests === 2)
          action === 'cancel' ? response.cancel('Stop speaking') : void response.finish()
      })
      const speech = response.openSpeech({ purpose: 'answer' })
      speech.write('One. ')
      speech.special('<|DELAY 1|>')
      speech.write('Two')

      // Finishing releases the held text, whose request event a listener answers.
      const finished = response.finish()
      expect(requests).toBe(2)
      await expect.poll(() => starts).toEqual(action === 'cancel' ? [] : [0, 2000])
      endAll()
      expect(await finished).toBe(action === 'cancel' ? 'cancelled' : 'finished')
      expect(closed).toHaveBeenCalledTimes(1)
    })

    it('delivers all accepted text and settles when a callback throws during a write that a listener ended', async () => {
      const { starts, playback, endAll } = clockedPlayback()
      const closed = vi.fn()
      const inputs: string[] = []
      let delays = 0
      const onSpecial = () => {
        if (++delays === 2)
          throw new Error('Special handler failed')
      }
      const response = new VoiceResponse({ sessionId: 'alice', turnId: 'throwing' }, { playback, onSpecial, stream: mergingProvider(inputs) }, closed)
      let requests = 0
      response.subscribe((event) => {
        if (event.type === 'tts-request' && ++requests === 2)
          void response.finish()
      })
      const speech = response.openSpeech({ purpose: 'answer' })
      speech.write('One. ')
      speech.special('<|DELAY 1|>')
      speech.write('Two')
      speech.special('<|DELAY 1|>')
      // The write raises the callback's error only after delivering its text, and the end that waited for it runs.
      expect(() => speech.write('Three. And')).toThrow('Special handler failed')
      expect(speech.write(' Late.')).toEqual({ status: 'closed' })

      await expect.poll(() => starts).toEqual([0, 2000, 4000])
      expect(inputs.map(input => input.trim())).toEqual(['One.', 'Two', 'Three. And'])
      endAll()
      expect(await response.finish()).toBe('finished')
      expect(closed).toHaveBeenCalledTimes(1)
    })

    it('ends every producer of a finishing response before raising a callback error from a final flush', async () => {
      const { starts, playback, endAll } = clockedPlayback()
      const closed = vi.fn()
      const inputs: string[] = []
      let specials = 0
      const onSpecial = () => {
        if (++specials === 1)
          throw new Error('Special handler failed')
      }
      const response = new VoiceResponse({ sessionId: 'alice', turnId: 'two-producers' }, { playback, onSpecial, stream: mergingProvider(inputs) }, closed)
      const first = response.openSpeech({ purpose: 'answer' })
      first.write('One')
      first.special('<|DELAY 1|>')
      const second = response.openSpeech({ purpose: 'answer' })
      second.write('Two')

      // The first producer's final flush throws; the second still ends, and then the error reaches the caller.
      expect(() => response.finish()).toThrow('Special handler failed')
      expect(second.write(' Late.')).toEqual({ status: 'closed' })
      await expect.poll(() => inputs.map(input => input.trim())).toEqual(['One', 'Two'])
      // The second producer plays after the first.
      await expect.poll(() => starts).toEqual([0])
      endAll()
      await expect.poll(() => starts).toEqual([0, 1000])
      endAll()
      expect(await response.finish()).toBe('finished')
      expect(closed).toHaveBeenCalledTimes(1)
    })

    it('stops delivering a write once a callback cancels the response, and raises its error', async () => {
      const { playback } = clockedPlayback()
      const closed = vi.fn()
      const specials: string[] = []
      const onSpecial = (special: string) => {
        specials.push(special)
        response.cancel('Stop speaking')
        throw new Error('Special handler failed')
      }
      const response = new VoiceResponse({ sessionId: 'alice', turnId: 'cancelling-callback' }, { playback, onSpecial, stream: mergingProvider([]) }, closed)
      const speech = response.openSpeech({ purpose: 'answer' })
      speech.write('One. ')
      speech.special('<|DELAY 1|>')
      speech.special('<|ACT {"emotion":"happy"}|>')

      expect(() => speech.write('Two. And')).toThrow('Special handler failed')
      // The control after the cancelling one in the same segment is never sent.
      expect(specials).toEqual(['<|DELAY 1|>'])
      expect(await response.finish()).toBe('cancelled')
      expect(closed).toHaveBeenCalledTimes(1)
    })

    it.each(['write', 'finish'] as const)('keeps the clock failure during %s when a cancelled request listener writes and cancels again', async (action) => {
      const { starts, playback } = clockedPlayback()
      const closed = vi.fn()
      const inputs: string[] = []
      const stream = mergingProvider(inputs, new Set(['Other']))
      const response = new VoiceResponse({ sessionId: 'alice', turnId: `clock-failure-${action}` }, { playback, stream }, closed)
      const tracker = requestTracker()
      response.subscribe(tracker.listen)
      const speech = response.openSpeech({ purpose: 'answer' })
      const other = response.openSpeech({ purpose: 'other' })
      other.write('Other')

      const writes: string[] = []
      speech.signal.addEventListener('abort', () => writes.push(speech.write(' Late.').status))
      response.subscribe((event) => {
        if (event.type === 'tts-result' && event.status === 'cancelled') {
          writes.push(speech.write(' Late.').status)
          speech.cancel('cleanup')
        }
      })
      speech.write('One')
      speech.special('<|DELAY 1|>')
      if (action === 'finish')
        speech.write('Two')

      const error = new Error('Clock failed')
      const clock = vi.spyOn(playback, 'nowMs').mockImplementationOnce(() => {
        throw error
      })
      try {
        expect(() => action === 'write' ? speech.write('Two. And') : response.finish()).toThrow(error)
      }
      finally {
        clock.mockRestore()
      }

      expect(writes).toEqual(['closed', 'closed'])
      expect(speech.write(' Late.')).toEqual({ status: 'closed' })
      expect(speech.signal.reason).toBe(error)
      expect(await speech.done).toEqual({ status: 'failed', error })
      expect(await response.finish()).toBe('failed')
      expect((await other.done).status).toBe('finished')
      expect(inputs).toContain('Other')
      expect(tracker.requested).toHaveLength(2)
      expect(tracker.open.size).toBe(0)
      expect(tracker.orphans).toEqual([])
      expect(inputs.join('')).not.toMatch(/Two|And|Late/)
      expect(starts).toEqual([])
      expect(closed).toHaveBeenCalledTimes(1)
    })

    it('raises a clock failure in a nested write over an earlier callback error, and delivers no held text after it', async () => {
      const { starts, playback } = clockedPlayback()
      const closed = vi.fn()
      const inputs: string[] = []
      let specials = 0
      const onSpecial = () => {
        if (++specials === 1)
          throw new Error('Special handler failed')
        if (specials > 2)
          return
        // The second special writes a pause and more text while the clock fails, then finishes the response.
        const clock = vi.spyOn(playback, 'nowMs').mockImplementation(() => {
          throw new Error('Clock failed')
        })
        try {
          speech.special('<|DELAY 1|>')
          speech.write('Nested. More')
        }
        finally {
          clock.mockRestore()
          void response.finish()
        }
      }
      const response = new VoiceResponse({ sessionId: 'alice', turnId: 'nested-clock-failure' }, { playback, onSpecial, stream: mergingProvider(inputs) }, closed)
      const speech = response.openSpeech({ purpose: 'answer' })
      speech.signal.addEventListener('abort', () => speech.cancel('cleanup'))
      speech.write('One. ')
      speech.special('<|ACT {"emotion":"happy"}|>')
      speech.write('Two')
      speech.special('<|ACT {"emotion":"calm"}|>')

      // One write delivers both specials: the first callback throws, the second one's nested write hits the clock.
      expect(() => speech.write('Three. And')).toThrow('Clock failed')
      expect(specials).toBe(2)
      expect(await response.finish()).toBe('failed')
      expect(inputs.join('')).not.toMatch(/Nested|More|And/)
      expect(starts).toEqual([])
      expect(closed).toHaveBeenCalledTimes(1)
    })

    it('settles every queued request of a cancelled response before its listeners close', async () => {
      const { playback } = clockedPlayback()
      const controller = new VoiceController({ speech: () => ({ playback, stream: async (text) => {
        void (async () => {
          for await (const _ of text) {}
        })()
        return new ReadableStream<SpeechAudio>()
      } }) })
      const response = controller.openResponse({ sessionId: 'alice', turnId: 'queued' })
      const tracker = requestTracker()
      const settled = Promise.withResolvers<void>()
      response.subscribe((event) => {
        tracker.listen(event)
        if (event.type === 'tts-result')
          settled.resolve()
      })
      const speech = response.openSpeech({ purpose: 'answer' })
      for (const word of ['One', 'Two', 'Three', 'Four', 'Five']) {
        speech.write(`${word}. `)
        speech.special('<|DELAY 1|>')
      }
      speech.write('Six. More')

      await settled.promise
      response.cancel('Stop speaking')
      await response.finish()
      expect(tracker.requested).toHaveLength(6)
      expect(tracker.orphans).toEqual([])
      expect(tracker.open.size).toBe(0)
      await controller.close()
    })

    it('never starts the audio after a pause that a stop interrupts, and the next turn starts without it', async () => {
      const { clock, starts, playback, endAll } = clockedPlayback()
      const started = vi.fn()
      const inputs: string[] = []
      const controller = new VoiceController({ speech: () => ({ playback, onPlaybackStart: started, stream: mergingProvider(inputs) }) })
      const response = controller.openResponse({ sessionId: 'alice', turnId: 'stopped' })
      const speech = response.openSpeech({ purpose: 'answer' })
      speech.write('One. ')
      speech.special('<|DELAY 1|>')
      speech.write('Two.')
      speech.end()
      await expect.poll(() => starts).toEqual([0, 2000])
      clock.nowMs = 1500
      speech.signal.addEventListener('abort', () => speech.cancel('cleanup'))
      speech.cancel('Stop speaking')
      expect(await speech.done).toEqual({ status: 'cancelled', reason: 'Stop speaking' })
      expect(await response.finish()).toBe('finished')
      expect(started).toHaveBeenCalledTimes(1)

      endAll()
      const next = controller.openResponse({ sessionId: 'alice', turnId: 'next' })
      const reply = next.openSpeech({ purpose: 'answer' })
      reply.write('Three.')
      reply.end()
      await expect.poll(() => starts).toEqual([0, 2000, 1500])
      endAll()
      expect(await next.finish()).toBe('finished')
      await controller.close()
    })
  })

  it('sends speech text without markdown and keeps special tokens in order', async () => {
    const requested: string[] = []
    const specials: string[] = []
    const playback = new Playback({ nowMs: () => 0, play: () => ({ done: Promise.resolve({ throughMs: 1 }), stop: async () => ({ throughMs: 0 }) }) })
    const controller = new VoiceController({ speech: () => ({ playback, onSpecial: special => specials.push(special), synthesize: async (request) => {
      requested.push(request.text)
      return new Blob([request.text])
    } }) })
    const response = controller.openResponse({ sessionId: 'alice', turnId: 'markdown' })
    const speech = response.openSpeech({ purpose: 'answer' })
    speech.write('**Hel')
    speech.special('<|ACT happy|>')
    speech.write('lo** there.\n\n```ts\n')
    speech.special('<|ACT code|>')
    speech.write('const a = 1\n```\n\n- See [docs](https://example.com).')
    speech.end()

    expect(await response.finish()).toBe('finished')
    expect(requested).toEqual(['Hel', 'lo there.', 'See docs.'])
    expect(specials).toEqual(['<|ACT happy|>', '<|ACT code|>'])
    await controller.close()
  })

  it('reads a formula that two writes split as one formula in the voice language', async () => {
    const requested: string[] = []
    const playback = new Playback({ nowMs: () => 0, play: () => ({ done: Promise.resolve({ throughMs: 1 }), stop: async () => ({ throughMs: 0 }) }) })
    const controller = new VoiceController({ speech: () => ({ playback, language: 'zh-CN', synthesize: async (request) => {
      requested.push(request.text)
      return new Blob([request.text])
    } }) })
    const response = controller.openResponse({ sessionId: 'alice', turnId: 'formula' })
    const speech = response.openSpeech({ purpose: 'answer' })
    // A model streams tokens, so the closing `$` and the `\\to` arrive in later writes.
    speech.write('结果是 $\\lim_{n \\t')
    speech.write('o \\infty} \\frac{1}{n} = 0$。\n\n$$\n')
    speech.write('x \\in A\n$$')
    speech.end()

    expect(await response.finish()).toBe('finished')
    expect(requested).toEqual(['结果是 当n趋于无穷大时 n分之1的极限 等于 0。', 'x 属于 A'])
    await controller.close()
  })

  it('synthesizes the first sentence before the model ends, and holds an open formula', async () => {
    const requested: string[] = []
    const playback = new Playback({ nowMs: () => 0, play: () => ({ done: Promise.resolve({ throughMs: 1 }), stop: async () => ({ throughMs: 0 }) }) })
    const controller = new VoiceController({ speech: () => ({ playback, language: 'en-US', synthesize: async (request) => {
      requested.push(request.text)
      return new Blob([request.text])
    } }) })
    const response = controller.openResponse({ sessionId: 'alice', turnId: 'stream' })
    const speech = response.openSpeech({ purpose: 'answer' })
    speech.write('The answer is ready. The area is $x^')
    await vi.waitFor(() => expect(requested).toEqual(['The answer is ready.']))

    // The formula is still open, so its source does not reach TTS.
    speech.write('2$. Done')
    speech.end()

    expect(await response.finish()).toBe('finished')
    expect(requested).toEqual(['The answer is ready.', 'The area is x squared.', 'Done'])
    await controller.close()
  })

  it('retains speech-onset samples while waiting for playback silence', async () => {
    const source = createPushStream<import('@proj-airi/pipelines-audio').PcmBlock>()
    const audio = new AudioInput(pcmSource(source.stream), { historyMs: 4 })
    const release = keepOpen(audio)
    const playing = Promise.withResolvers<void>()
    const faded = Promise.withResolvers<{ throughMs: number }>()
    const playback = new Playback({ nowMs: () => 0, play: () => {
      playing.resolve()
      return { done: new Promise<{ throughMs: number }>(() => {}), stop: () => faded.promise }
    } })
    const samples: number[] = []
    const output = createPushStream<TranscriptionEvent>()
    const transcribe = vi.fn<StreamingTranscriber['transcribe']>((request) => {
      const stream = request.audio
      void (async () => {
        for await (const block of stream) samples.push(...block.channels[0])
      })().catch(() => {})
      return output.stream
    })
    const controller = new VoiceController({ audio, transcriber: () => ({ transcribe }), submit: vi.fn(), speech: () => ({ playback, synthesize: async () => new Blob(['speech']) }), recordInterruption: async () => ({ status: 'queued' }) })
    const turn = { sessionId: 'alice', turnId: 'answer' }
    const speech = controller.openResponse(turn).openSpeech({ purpose: 'answer' })
    await speech.write('Current answer.')
    speech.end()
    await playing.promise
    source.write({ range: { sourceId: 'mic', startFrame: 0, endFrame: 4 }, sampleRate: 1000, channels: [new Float32Array([1, 2, 3, 4])] })
    await expect.poll(() => audio.position?.frame).toBe(4)
    const attempt = controller.beginInput({ sessionId: 'alice', interruptTurns: [turn], start: { kind: 'speech-onset', at: { sourceId: 'mic', frame: 0 } } })
    source.write({ range: { sourceId: 'mic', startFrame: 4, endFrame: 8 }, sampleRate: 1000, channels: [new Float32Array([5, 6, 7, 8])] })
    await expect.poll(() => audio.position?.frame).toBe(8)
    expect(transcribe).not.toHaveBeenCalled()
    faded.resolve({ throughMs: 20 })
    await expect.poll(() => samples).toEqual([1, 2, 3, 4, 5, 6, 7, 8])
    expect(attempt.state.phase).toBe('capturing')
    attempt.cancel('done')
    release()
    await controller.close()
  })

  it('retries a failed interruption record with the original event identity', async () => {
    const recordInterruption = vi.fn().mockResolvedValueOnce({ status: 'failed' }).mockResolvedValue({ status: 'queued' })
    const playback = new Playback({ nowMs: () => 0, play: () => {
      throw new Error('No audio expected')
    } })
    const controller = new VoiceController({ transcriber: vi.fn(), submit: vi.fn(), speech: () => ({ playback, synthesize: async () => null }), recordInterruption })
    const turn = { sessionId: 'alice', turnId: 'reasoning' }
    controller.openResponse(turn)
    const first = controller.interrupt({ turns: [turn], cause: 'button' })
    expect((await first.done).status).toBe('failed')
    const retry = await controller.interrupt({ turns: [turn], cause: 'retry' }).done
    expect(retry.status).toBe('recorded')
    expect(retry.notifications).toHaveLength(1)
    expect(recordInterruption).toHaveBeenCalledTimes(2)
    expect(recordInterruption.mock.calls[1][0].eventId).toBe(recordInterruption.mock.calls[0][0].eventId)
    expect(recordInterruption.mock.calls[1][0].cause).toBe('button')
    await controller.close()
  })

  it('shows pending input until playback confirms silence and fails admission when fade fails', async () => {
    const faded = Promise.withResolvers<{ throughMs: number }>()
    const playing = Promise.withResolvers<void>()
    const playback = new Playback({ nowMs: () => 0, play: () => {
      playing.resolve()
      return { done: new Promise<{ throughMs: number }>(() => {}), stop: () => faded.promise }
    } })
    const audio = new AudioInput(pcmSource(createPushStream<import('@proj-airi/pipelines-audio').PcmBlock>().stream, async () => {}))
    const transcriber = vi.fn()
    const controller = new VoiceController({ audio, transcriber, submit: vi.fn(), speech: () => ({ playback, synthesize: async () => new Blob(['speech']) }), recordInterruption: async () => ({ status: 'queued' }) })
    const turn = { sessionId: 'alice', turnId: 'talking' }
    const response = controller.openResponse(turn)
    const speech = response.openSpeech({ purpose: 'answer' })
    await speech.write('The current answer.')
    speech.end()
    await playing.promise
    const attempt = controller.beginInput({ sessionId: 'alice', interruptTurns: [turn], start: { kind: 'after-silence' } })
    expect(attempt.state).toEqual({ phase: 'pending', waitingFor: 'silence' })
    expect(transcriber).not.toHaveBeenCalled()
    faded.reject(new Error('Playback host lost'))
    expect(await attempt.done).toEqual({ status: 'failed', stage: 'admission', error: expect.any(Error) })
    expect(transcriber).not.toHaveBeenCalled()
    await controller.close()
  })

  it('reserves speech order and interrupts only the named response with a durable control record', async () => {
    const acknowledgment = Promise.withResolvers<Blob>()
    const firstPlayed = Promise.withResolvers<void>()
    const silence = Promise.withResolvers<{ throughMs: number }>()
    const played: string[] = []
    const playback = new Playback({
      nowMs: () => 0,
      play(clip) {
        void (clip.audio as Blob).text().then(text => played.push(text))
        firstPlayed.resolve()
        return { done: new Promise<{ throughMs: number }>(() => {}), stop: () => silence.promise }
      },
    })
    const requests: TtsRequest[] = []
    const recordInterruption = vi.fn(async () => ({ status: 'queued' as const }))
    const controller = new VoiceController({
      transcriber: () => {
        throw new Error('No transcriber')
      },
      submit: async () => ({ status: 'drafted', draftId: 'unused' }),
      speech: () => ({ playback, async synthesize(request) {
        requests.push(request)
        return request.text === 'Let me think.' ? acknowledgment.promise : new Blob([request.text])
      } }),
      recordInterruption,
    })
    const turn = { sessionId: 'alice', turnId: 'reply-1' }
    const response = controller.openResponse(turn)
    expect(controller.openResponse(turn)).toBe(response)
    const early = response.openSpeech({ purpose: 'acknowledgment' })
    const answer = response.openSpeech({ purpose: 'answer' })
    await early.write('Let me think.')
    early.end()
    await answer.write('Here is my answer.')
    answer.end()
    await expect.poll(() => requests.length).toBe(2)
    expect(played).toEqual([])
    acknowledgment.resolve(new Blob(['Let me think.']))
    await firstPlayed.promise
    const unrelated = controller.openResponse({ sessionId: 'bob', turnId: 'reply-2' })
    const interruption = controller.interrupt({ turns: [turn], cause: 'button' })
    expect(response.signal.aborted).toBe(true)
    expect(unrelated.signal.aborted).toBe(false)
    expect(await answer.write('late text')).toEqual({ status: 'closed' })
    expect(recordInterruption).not.toHaveBeenCalled()
    silence.resolve({ throughMs: 120 })
    expect((await interruption.silenced)[0].status).toBe('silent')
    expect((await interruption.done).status).toBe('recorded')
    expect(recordInterruption).toHaveBeenCalledWith(expect.objectContaining({ eventId: expect.any(String), turn, cause: 'button', playback: expect.objectContaining({ played: [expect.objectContaining({ throughMs: 120 })] }) }))
    expect(await response.finish()).toBe('interrupted')
    expect(played).toEqual(['Let me think.'])
    expect(() => controller.openResponse(turn)).toThrow('already used')
    unrelated.cancel('No longer needed')
    expect(recordInterruption).toHaveBeenCalledTimes(1)
    await controller.close()
  })
})
