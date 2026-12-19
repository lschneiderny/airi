import type { PcmBlock } from '@proj-airi/pipelines-audio'

import { AudioInput, capture, observeLevel, Playback } from '@proj-airi/pipelines-audio'
import { createPushStream } from '@proj-airi/stream-kit'
import { expect, it, onTestFinished, vi } from 'vitest'

import { BrowserPlayback, mediaStreamSource, microphoneSource, toMediaStream } from './browser'
import { encodeWav, toWav } from './encoding'

it('fails native output and releases its tracks when the audio context closes', async () => {
  const context = new AudioContext()
  await context.resume()
  const frames = createPushStream<PcmBlock>()
  const output = toMediaStream(frames.stream, context)
  const failed = output.done.then(() => false, () => true)
  await context.close()

  await expect.poll(() => output.media.getAudioTracks()[0].readyState).toBe('ended')
  expect(await failed).toBe(true)
})

it('keeps microphone tracks alive until the last subscriber leaves', async () => {
  const microphone = microphoneSource({ audio: true })
  const input = new AudioInput(microphone)
  const first = new AbortController()
  const second = new AbortController()
  const firstReader = input.subscribe({ signal: first.signal }).getReader()
  input.subscribe({ signal: second.signal })
  await firstReader.read()
  const track = microphone.stream!.getAudioTracks()[0]

  first.abort()
  expect(track.readyState).toBe('live')
  second.abort()

  await expect.poll(() => track.readyState).toBe('ended')
  expect(microphone.stream).toBeUndefined()
})

// Each connection created an AudioContext and loaded the capture worklet again. While other pages used the CPU, the
// load took up to 1 s. The device was already open, so the audio of that time was lost.
it('loads the capture worklet once and resumes the idle context for a later connection', async () => {
  const addModule = vi.spyOn(AudioWorklet.prototype, 'addModule')
  const suspend = vi.spyOn(AudioContext.prototype, 'suspend')
  // These options are not used by other tests in this file, so this test owns the shared context.
  const microphone = microphoneSource({ audio: true }, { contextOptions: { sampleRate: 22050 } })
  const input = new AudioInput(microphone)

  for (const connection of [1, 2]) {
    const subscription = new AbortController()
    const reader = input.subscribe({ signal: subscription.signal }).getReader()
    expect((await reader.read()).done, `connection ${connection} receives audio`).toBe(false)
    subscription.abort()
    await expect.poll(() => microphone.stream).toBeUndefined()
    await expect.poll(() => suspend.mock.calls.length).toBe(connection)
  }

  expect(addModule).toHaveBeenCalledOnce()
  addModule.mockRestore()
  suspend.mockRestore()
})

it('stops a late permission result when the only subscriber already left', async () => {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
  const permission = Promise.withResolvers<MediaStream>()
  const getUserMedia = vi.spyOn(navigator.mediaDevices, 'getUserMedia').mockReturnValueOnce(permission.promise)
  onTestFinished(() => {
    getUserMedia.mockRestore()
    stream.getTracks().forEach(track => track.stop())
  })
  const microphone = microphoneSource({ audio: true })
  const subscription = new AbortController()
  const input = new AudioInput(microphone)
  input.subscribe({ signal: subscription.signal })
  subscription.abort()
  permission.resolve(stream)

  await expect.poll(() => stream.getAudioTracks()[0].readyState).toBe('ended')
  expect(microphone.stream).toBeUndefined()
})

it('fades real playback on the audio clock before confirming silence', async () => {
  const context = new AudioContext()
  await context.resume()
  const playback = new Playback(new BrowserPlayback(context))
  const group = playback.openGroup('voice')
  const onStart = vi.fn()
  const clip = group.enqueue({ id: 'tone', audio: new Blob([toWav(new Float32Array(48000).fill(0.1).buffer, 48000)]), onStart })
  await vi.waitFor(() => expect(onStart).toHaveBeenCalledOnce())
  const stoppedAt = context.currentTime
  const result = await group.stop({ fadeMs: 50 })

  expect(result.status).toBe('silent')
  expect(context.currentTime).toBeGreaterThanOrEqual(stoppedAt + 0.045)
  expect(result.played[0].throughMs).toBeGreaterThan(0)
  expect(result.played[0].interval!.endMs).toBeGreaterThanOrEqual(stoppedAt * 1000 + 45)
  expect(await clip).toBe('stopped')
  await context.close()
})

it('reports the level of what the playback plays through its output', async () => {
  const context = new AudioContext()
  await context.resume()
  const playback = new Playback(new BrowserPlayback(context))
  const abort = new AbortController()
  const levels: number[] = []
  const observer = observeLevel(playback.output!, abort.signal, level => levels.push(level))

  // Silence before the clip, then a tone at -20 dBFS, which is level 2/3.
  await expect.poll(() => levels.length).toBeGreaterThan(2)
  expect(Math.max(...levels)).toBe(0)
  const group = playback.openGroup('voice')
  void group.enqueue({ id: 'tone', audio: new Blob([toWav(new Float32Array(24000).fill(0.1).buffer, 48000)]) })
  await expect.poll(() => Math.max(...levels), { timeout: 2000 }).toBeCloseTo(2 / 3, 1)

  abort.abort()
  await observer.done
  await group.stop({ fadeMs: 10 })
  await context.close()
})

it('connects a graph node to the played audio until it disconnects', async () => {
  const context = new AudioContext()
  await context.resume()
  const playback = new Playback(new BrowserPlayback(context))
  const analyser = context.createAnalyser()
  const samples = new Float32Array(analyser.fftSize)
  const peak = () => {
    analyser.getFloatTimeDomainData(samples)
    return Math.max(...samples.map(Math.abs))
  }
  const disconnect = playback.connect!(analyser)

  const group = playback.openGroup('voice')
  void group.enqueue({ id: 'tone', audio: new Blob([toWav(new Float32Array(24000).fill(0.1).buffer, 48000)]) })
  await expect.poll(peak, { timeout: 2000 }).toBeCloseTo(0.1, 2)

  disconnect()
  await expect.poll(peak, { timeout: 2000 }).toBe(0)
  await group.stop({ fadeMs: 10 })
  await context.close()
})

// https://github.com/moeru-ai/airi/actions/runs/43420891596/job/131870346892
// ROOT CAUSE:
//
// Chromium can fire `ended` before `currentTime` passes the end of the clip.
// `onended` measured with `currentTime`, so the clip reported 98.96 ms, not 100 ms.
//
// We fixed this by giving a node that no fade stopped its whole duration.
it('starts a clip at a later time on the audio clock and reports its rendered interval', async () => {
  const context = new AudioContext()
  await context.resume()
  const playback = new Playback(new BrowserPlayback(context))
  const group = playback.openGroup('voice')
  const startAtMs = playback.nowMs() + 200
  // 4800 frames at 48 kHz is 100 ms of audio.
  void group.enqueue({ id: 'tone', audio: new Blob([toWav(new Float32Array(4800).fill(0.1).buffer, 48000)]), startAtMs })
  const receipt = await group.finish()
  const played = receipt.played[0]

  expect(receipt.status).toBe('silent')
  expect(played.interval!.startMs).toBeCloseTo(startAtMs, 0)
  expect(played.interval!.endMs - played.interval!.startMs).toBeCloseTo(100, 0)
  expect(played.throughMs).toBeCloseTo(100, 0)
  await context.close()
})

it('waits the lead-in a ready buffer asks for, within the cap, and announces the start when the sample plays', async () => {
  const context = new AudioContext()
  await context.resume()
  const playback = new Playback(new BrowserPlayback(context))
  const group = playback.openGroup('voice')
  let playableAtMs = 0
  let startedAtMs = 0
  let announcedAt = 0
  const ready = vi.fn((audio: { playableAtMs: number }) => {
    playableAtMs = audio.playableAtMs
    // Asks for more than the clip allows.
    return 400
  })
  void group.enqueue({
    id: 'tone',
    audio: new Blob([toWav(new Float32Array(4800).fill(0.1).buffer, 48000)]),
    maxLeadMs: 150,
    onReady: ready,
    onStart: (at) => {
      startedAtMs = at
      announcedAt = context.currentTime * 1000
    },
  })
  const receipt = await group.finish()

  expect(ready).toHaveBeenCalledOnce()
  expect(startedAtMs - playableAtMs).toBeCloseTo(150, 0)
  expect(receipt.played[0].interval!.startMs).toBeCloseTo(startedAtMs, 0)
  // The start is announced on the audio clock once the sample plays, never while it is only scheduled.
  expect(announcedAt).toBeGreaterThanOrEqual(startedAtMs)
  await context.close()
})

it('keeps a clip stopped during its lead-in silent and never announces it', async () => {
  const context = new AudioContext()
  await context.resume()
  const playback = new Playback(new BrowserPlayback(context))
  const group = playback.openGroup('voice')
  const scheduled = Promise.withResolvers<void>()
  const started = vi.fn()
  let startAtMs = 0
  const result = group.enqueue({
    id: 'tone',
    audio: new Blob([toWav(new Float32Array(4800).fill(0.1).buffer, 48000)]),
    maxLeadMs: 150,
    onReady: (audio) => {
      startAtMs = audio.playableAtMs + 150
      scheduled.resolve()
      return 150
    },
    onStart: started,
  })
  await scheduled.promise
  const receipt = await group.stop({ fadeMs: 100 })

  expect(await result).toBe('stopped')
  expect(started).not.toHaveBeenCalled()
  expect(receipt.played[0]?.throughMs ?? 0).toBe(0)
  expect(receipt.played[0]?.interval).toBeUndefined()
  // The announcement timer must not fire after the stop, once the audio clock is past where the sample would have played.
  while (context.currentTime * 1000 < startAtMs + 50)
    await new Promise(resolve => setTimeout(resolve, 10))
  expect(started).not.toHaveBeenCalled()
  await context.close()
})

it('announces and fades a clip stopped after its first sample played but before the announcement', async () => {
  const context = new AudioContext()
  await context.resume()
  const playback = new Playback(new BrowserPlayback(context))
  const group = playback.openGroup('voice')
  const scheduled = Promise.withResolvers<void>()
  const started = vi.fn()
  let startAtMs = 0
  const result = group.enqueue({
    id: 'tone',
    audio: new Blob([toWav(new Float32Array(48000).fill(0.1).buffer, 48000)]),
    maxLeadMs: 150,
    onReady: (audio) => {
      startAtMs = audio.playableAtMs + 150
      scheduled.resolve()
      return 150
    },
    onStart: started,
  })
  await scheduled.promise
  // Hold the main thread past onset, so the announcement timer cannot run before the stop.
  while (context.currentTime * 1000 < startAtMs + 20) {
    // The audio clock advances on its own thread.
  }
  const receipt = await group.stop({ fadeMs: 50 })

  expect(await result).toBe('stopped')
  expect(started).toHaveBeenCalledExactlyOnceWith(startAtMs)
  expect(receipt.played[0]!.interval!.startMs).toBeCloseTo(startAtMs, 0)
  await context.close()
})

it('still fades a clip out when its late start announcement throws during the stop', async () => {
  const context = new AudioContext()
  await context.resume()
  const output = new BrowserPlayback(context)
  const scheduled = Promise.withResolvers<void>()
  let startAtMs = 0
  const started = vi.fn(() => {
    throw new Error('observer failed')
  })
  const clip = output.play({
    id: 'tone',
    audio: new Blob([toWav(new Float32Array(48000).fill(0.1).buffer, 48000)]),
    maxLeadMs: 150,
    onReady: (audio) => {
      startAtMs = audio.playableAtMs + 150
      scheduled.resolve()
      return 150
    },
    onStart: started,
  })
  await scheduled.promise
  while (context.currentTime * 1000 < startAtMs + 20) {
    // Hold the main thread past onset, as above.
  }
  expect(() => clip.stop({ fadeMs: 50 })).toThrow('observer failed')
  const played = await clip.done

  expect(started).toHaveBeenCalledOnce()
  // The fade ran: the clip ended about 50 ms after the stop, not after its full second.
  expect(played.interval!.endMs - played.interval!.startMs).toBeLessThan(300)
  await context.close()
})

// On a busy MMD stage the ready callback took up to 11 ms, and the first block started that much before the clock,
// so the clip placed after it overlapped it (#443).
it('starts a block no earlier than the clock when its ready callback is slow, so the next block does not overlap it', async () => {
  const context = new AudioContext()
  await context.resume()
  const group = new Playback(new BrowserPlayback(context)).openGroup('voice')
  const frames = createPushStream<PcmBlock>()
  let readyEndedMs = 0
  void group.enqueue({
    id: 'stream',
    audio: frames.stream,
    onReady: (audio) => {
      if (audio.first) {
        while (context.currentTime * 1000 < audio.playableAtMs + 30) {
          // Busy, as an accent scan on a loaded main thread is.
        }
        readyEndedMs = context.currentTime * 1000
      }
      return 0
    },
  })
  const block = (startFrame: number): PcmBlock => ({ range: { sourceId: 'tts', startFrame, endFrame: startFrame + 2400 }, sampleRate: 48000, channels: [new Float32Array(2400).fill(0.1)] })
  frames.write(block(0))
  frames.write(block(2400))
  frames.close()
  const receipt = await group.finish()

  expect(receipt.played[0].interval!.startMs).toBeGreaterThanOrEqual(readyEndedMs)
  expect(receipt.played[0].interval!.endMs - receipt.played[0].interval!.startMs).toBeCloseTo(100, 0)
  await context.close()
})

it('streams blocks back to back after the opening lead-in, without a gap', async () => {
  const context = new AudioContext()
  await context.resume()
  const playback = new Playback(new BrowserPlayback(context))
  const group = playback.openGroup('voice')
  const frames = createPushStream<PcmBlock>()
  const ready: { first: boolean, offsetMs: number, playableAtMs: number }[] = []
  void group.enqueue({
    id: 'stream',
    audio: frames.stream,
    maxLeadMs: 150,
    onReady: (audio) => {
      ready.push({ first: audio.first, offsetMs: audio.offsetMs, playableAtMs: audio.playableAtMs })
      return 100
    },
  })
  const block = (startFrame: number): PcmBlock => ({ range: { sourceId: 'tts', startFrame, endFrame: startFrame + 2400 }, sampleRate: 48000, channels: [new Float32Array(2400).fill(0.1)] })
  frames.write(block(0))
  frames.write(block(2400))
  frames.close()
  const receipt = await group.finish()

  expect(ready.map(entry => entry.first)).toEqual([true, false])
  expect(ready[1].offsetMs).toBeCloseTo(50, 3)
  // The second block plays where the first ends: the lead-in delays the first only, and adds no gap.
  expect(ready[1].playableAtMs - ready[0].playableAtMs).toBeCloseTo(100 + 50, 0)
  expect(receipt.played[0].interval!.endMs - receipt.played[0].interval!.startMs).toBeCloseTo(100, 0)
  await context.close()
})

// A busy MMD stage delayed each clip's end callback, so the next sentence started 80-140 ms late (#443).
it.each([
  ['buffered', (seconds: number) => new Blob([toWav(new Float32Array(Math.round(48000 * seconds)).fill(0.1).buffer, 48000)])],
  ['streamed', (seconds: number) => {
    const frames = createPushStream<PcmBlock>()
    const length = Math.round(48000 * seconds / 2)
    for (const startFrame of [0, length])
      frames.write({ range: { sourceId: 'tts', startFrame, endFrame: startFrame + length }, sampleRate: 48000, channels: [new Float32Array(length).fill(0.1)] })
    frames.close()
    return frames.stream
  }],
])('plays %s clips of one speech back to back on the audio clock while the main thread is busy', async (_label, audio) => {
  const context = new AudioContext()
  await context.resume()
  const group = new Playback(new BrowserPlayback(context)).openGroup('voice')
  const speech = new AbortController()
  // Long tasks like a heavy render loop's, which delay every JavaScript callback.
  const busy = setInterval(() => {
    const until = performance.now() + 60
    while (performance.now() < until) {
      // Busy, as a frame of physics and skinning is.
    }
  }, 70)
  onTestFinished(() => clearInterval(busy))
  const started: string[] = []
  for (const [id, pauseBeforeMs] of [['one', undefined], ['two', undefined], ['three', 300]] as const)
    void group.enqueue({ id, audio: audio(0.3), signal: speech.signal, pauseBeforeMs, onStart: () => started.push(id) })
  const { played } = await group.finish()

  const gaps = played.slice(1).map((clip, index) => clip.interval!.startMs - played[index]!.interval!.endMs)
  expect(played.map(clip => clip.clipId)).toEqual(['one', 'two', 'three'])
  expect(gaps[0]).toBeCloseTo(0, 3)
  expect(gaps[1]).toBeCloseTo(300, 3)
  expect(started).toEqual(['one', 'two', 'three'])
  await context.close()
})

it('keeps the clip queued behind the playing one silent and unannounced when the speech stops', async () => {
  const context = new AudioContext()
  await context.resume()
  const group = new Playback(new BrowserPlayback(context)).openGroup('voice')
  const speech = new AbortController()
  const tone = () => new Blob([toWav(new Float32Array(9600).fill(0.1).buffer, 48000)])
  const started: string[] = []
  const behindScheduled = Promise.withResolvers<void>()
  void group.enqueue({ id: 'one', audio: tone(), signal: speech.signal, onStart: () => started.push('one') })
  void group.enqueue({ id: 'two', audio: tone(), signal: speech.signal, onReady: () => behindScheduled.resolve(), onStart: () => started.push('two') })
  await behindScheduled.promise
  const receipt = await group.stop({ fadeMs: 20 })
  const stoppedAtMs = context.currentTime * 1000
  while (context.currentTime * 1000 < stoppedAtMs + 300)
    await new Promise(resolve => setTimeout(resolve, 10))

  expect(started).toEqual(['one'])
  expect(receipt.played.find(clip => clip.clipId === 'two')?.throughMs ?? 0).toBe(0)
  await context.close()
})

it('records real Web Audio into WAV without stopping borrowed tracks', async () => {
  const context = new AudioContext()
  await context.resume()
  const oscillator = context.createOscillator()
  const destination = context.createMediaStreamDestination()
  oscillator.connect(destination)
  oscillator.start()
  const input = new AudioInput(mediaStreamSource(destination.stream, context))
  const recording = capture(input)
  const wav = encodeWav(recording.stream, { sampleRate: 16000, channels: 1 })
  expect(await recording.started).toBe(true)

  expect((await recording.finish()).status).toBe('finished')
  const decoded = await new OfflineAudioContext(1, 1, 16000).decodeAudioData(await (await wav).arrayBuffer())
  expect(decoded.numberOfChannels).toBe(1)
  expect(decoded.length).toBeGreaterThan(0)
  expect(destination.stream.getAudioTracks()[0].readyState).toBe('live')
  oscillator.stop()
  destination.stream.getTracks().forEach(track => track.stop())
  await context.close()
})
