import type { LiveAudioSource, PcmBlock, PlaybackClip, PlaybackGate, PlayedAudio } from './index'

import { createPushStream } from '@proj-airi/stream-kit'
import { describe, expect, it, vi } from 'vitest'

import { observeLevel, Playback } from './index'

describe('playback', () => {
  it('releases readable audio when the playback driver cannot start', async () => {
    const cancelled = vi.fn()
    const playback = new Playback({ nowMs: () => 0, play: () => {
      throw new Error('Audio device unavailable')
    } })
    const group = playback.openGroup('voice')
    expect(await group.enqueue({ id: 'clip', audio: new ReadableStream({ cancel: cancelled }) })).toBe('failed')
    expect(await group.finish()).toMatchObject({ status: 'failed', error: new Error('Audio device unavailable') })
    expect(group.label).toBe('voice')
    expect(cancelled).toHaveBeenCalledOnce()
  })

  it('cancels readable audio when a group rejects or discards a clip', async () => {
    const cancelled = vi.fn()
    const rejected = new ReadableStream({ cancel: cancelled })
    const queued = new ReadableStream({ cancel: cancelled })
    const playback = new Playback({ nowMs: () => 0, play: () => ({ done: new Promise(() => {}), stop: async () => ({ throughMs: 0 }) }) })
    const group = playback.openGroup('voice')
    void group.enqueue({ id: 'active', audio: new Blob() })
    void group.enqueue({ id: 'queued', audio: queued })
    await group.stop({ fadeMs: 0 })
    expect(await group.enqueue({ id: 'late', audio: rejected })).toBe('stopped')
    expect(cancelled).toHaveBeenCalledTimes(2)
  })

  it('waits for actual silence while dropping queued clips and isolating other groups', async () => {
    const silence = Promise.withResolvers<PlayedAudio>()
    const ended = Promise.withResolvers<PlayedAudio>()
    const play = vi.fn(() => ({ done: ended.promise, stop: () => silence.promise }))
    const playback = new Playback({ nowMs: () => 0, play })
    const group = playback.openGroup('alice')
    const first = group.enqueue({ id: 'one', audio: new Blob(['a']) })
    const second = group.enqueue({ id: 'two', audio: new Blob(['b']) })
    await expect.poll(() => play.mock.calls.length).toBe(1)
    const stopping = group.stop({ fadeMs: 100 })
    let silent = false
    void stopping.then(() => {
      silent = true
    })
    expect(await second).toBe('stopped')
    expect(await group.enqueue({ id: 'late', audio: new Blob() })).toBe('stopped')
    expect(silent).toBe(false)
    const other = playback.openGroup('bob')
    void other.enqueue({ id: 'other', audio: new Blob(['c']) })
    await expect.poll(() => play.mock.calls.length).toBe(2)
    silence.resolve({ throughMs: 125 })
    expect(await stopping).toEqual({ groupId: group.id, status: 'silent', played: [{ clipId: 'one', throughMs: 125 }] })
    expect(await first).toBe('stopped')
    ended.resolve({ throughMs: 500 })
    expect((await other.finish()).status).toBe('silent')
  })

  it('reports each clip on the driver clock so callers can align later output', async () => {
    const play = vi.fn((clip: PlaybackClip) => ({
      done: Promise.resolve({ throughMs: 500, interval: { startMs: clip.startAtMs ?? 1000, endMs: (clip.startAtMs ?? 1000) + 500 } }),
      stop: async () => ({ throughMs: 0 }),
    }))
    const playback = new Playback({ nowMs: () => 1000, play })
    const group = playback.openGroup('voice')
    const first = group.enqueue({ id: 'first', audio: new Blob(['a']) })
    expect(await first).toBe('ended')

    const receipt = await group.finish()
    const firstEnd = receipt.played[0].interval!.endMs
    const second = playback.openGroup('voice')
    void second.enqueue({ id: 'second', audio: new Blob(['b']), startAtMs: firstEnd + 2000 })

    expect(playback.nowMs()).toBe(1000)
    expect(receipt.played).toEqual([{ clipId: 'first', throughMs: 500, interval: { startMs: 1000, endMs: 1500 } }])
    expect(play).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'second', startAtMs: 3500 }), undefined)
    expect((await second.finish()).played).toEqual([{ clipId: 'second', throughMs: 500, interval: { startMs: 3500, endMs: 4000 } }])
  })

  it('starts the next clip of the same signal at the end of the one ahead, plus its pause, before that one ends', async () => {
    const ends: Array<ReturnType<typeof Promise.withResolvers<PlayedAudio>>> = []
    const play = vi.fn((clip: PlaybackClip) => {
      const done = Promise.withResolvers<PlayedAudio>()
      ends.push(done)
      const startMs = clip.startAtMs ?? 1000
      return { done: done.promise, scheduled: Promise.resolve(startMs + 500), stop: async () => ({ throughMs: 0 }) }
    })
    const group = new Playback({ nowMs: () => 1000, play }).openGroup('voice')
    const speech = new AbortController()
    void group.enqueue({ id: 'one', audio: new Blob(['a']), signal: speech.signal })
    void group.enqueue({ id: 'two', audio: new Blob(['b']), signal: speech.signal, pauseBeforeMs: 250 })
    void group.enqueue({ id: 'three', audio: new Blob(['c']), signal: speech.signal })
    // Another producer's clip is not stopped with these, so it waits for their end.
    void group.enqueue({ id: 'other', audio: new Blob(['d']) })

    await expect.poll(() => play.mock.calls.map(([clip]) => [clip.id, clip.startAtMs])).toEqual([['one', undefined], ['two', 1750], ['three', 2250]])
    ends.forEach(end => end.resolve({ throughMs: 500 }))
    await expect.poll(() => play.mock.calls.length).toBe(4)
    expect(play).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'other' }), undefined)
  })

  it('stops the clip scheduled behind the playing one when the group stops', async () => {
    const stops: string[] = []
    const play = vi.fn((clip: PlaybackClip) => ({
      done: new Promise<PlayedAudio>(() => {}),
      scheduled: Promise.resolve(1500),
      stop: async (options: { fadeMs: number }) => {
        stops.push(`${clip.id}:${options.fadeMs}`)
        return { throughMs: 0 }
      },
    }))
    const group = new Playback({ nowMs: () => 1000, play }).openGroup('voice')
    const one = group.enqueue({ id: 'one', audio: new Blob(['a']) })
    const two = group.enqueue({ id: 'two', audio: new Blob(['b']) })
    await expect.poll(() => play.mock.calls.length).toBe(2)

    expect((await group.stop({ fadeMs: 80 })).status).toBe('silent')
    expect([await one, await two]).toEqual(['stopped', 'stopped'])
    expect(stops).toEqual(['one:80', 'two:80'])
  })

  it('does not hold the next producer\'s clip for a clip stopped before its first sample', async () => {
    const play = vi.fn((clip: PlaybackClip) => {
      const done = Promise.withResolvers<PlayedAudio>()
      return { done: done.promise, scheduled: Promise.resolve((clip.startAtMs ?? 1000) + 5000), stop: async () => ({ throughMs: 0 }) }
    })
    const group = new Playback({ nowMs: () => 1050, play }).openGroup('voice')
    const speech = new AbortController()
    const stopped = group.enqueue({ id: 'one', audio: new Blob(['a']), signal: speech.signal })
    await expect.poll(() => play.mock.calls.length).toBe(1)
    speech.abort()
    expect(await stopped).toBe('stopped')
    void group.enqueue({ id: 'next', audio: new Blob(['b']), pauseBeforeMs: 100 })

    await expect.poll(() => play.mock.calls.length).toBe(2)
    expect(play).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'next', startAtMs: 1150 }), undefined)
  })

  // A long main-thread task can run a short clip's start timer after the next clip's (#443).
  it('delivers clip starts in play order when the driver reports them out of order', async () => {
    const started: string[] = []
    const starts = new Map<string, () => void>()
    const play = vi.fn((clip: PlaybackClip) => {
      starts.set(clip.id, () => clip.onStart?.(0))
      return { done: new Promise<PlayedAudio>(() => {}), scheduled: Promise.resolve(1500), stop: async () => ({ throughMs: 0 }) }
    })
    const group = new Playback({ nowMs: () => 1000, play }).openGroup('voice')
    const speech = new AbortController()
    for (const id of ['one', 'two'])
      void group.enqueue({ id, audio: new Blob([id]), signal: speech.signal, onStart: () => started.push(id) })
    await expect.poll(() => starts.size).toBe(2)

    starts.get('two')!()
    expect(started).toEqual([])
    starts.get('one')!()
    expect(started).toEqual(['one', 'two'])
  })

  it('plays a group into its own gate, withdraws it before the clips take a stop, and releases it once silent', async () => {
    const order: string[] = []
    const gate = (name: string): PlaybackGate<string> => ({
      node: name,
      decided: new Promise(() => {}),
      withdraw: async () => {
        order.push(`${name}:withdraw`)
        return 'withdrawn'
      },
      check: async () => 'open',
      close: () => order.push(`${name}:close`),
    })
    const play = vi.fn((clip: PlaybackClip, _gate?: PlaybackGate<string>) => ({
      done: new Promise<PlayedAudio>(() => {}),
      stop: async () => {
        order.push(`${clip.id}:stop`)
        return { throughMs: 0 }
      },
    }))
    const playback = new Playback<string>({ nowMs: () => 0, play })
    const alice = playback.openGroup('alice', { gate: gate('alice') })
    const bob = playback.openGroup('bob', { gate: gate('bob') })
    void alice.enqueue({ id: 'one', audio: new Blob(['a']) })
    void bob.enqueue({ id: 'two', audio: new Blob(['b']) })
    await expect.poll(() => play.mock.calls.length).toBe(2)

    expect(play.mock.calls.map(([clip, gate]) => [clip.id, gate?.node])).toEqual([['one', 'alice'], ['two', 'bob']])
    await alice.stop({ fadeMs: 100 })
    // The other group's gate is untouched.
    expect(order).toEqual(['alice:withdraw', 'one:stop', 'alice:close'])
  })

  it('withdraws the gate of a group whose clip failed', async () => {
    const withdraw = vi.fn(async () => 'withdrawn' as const)
    const close = vi.fn()
    const playback = new Playback<string>({ nowMs: () => 0, play: () => ({ done: Promise.reject(new Error('device lost')), stop: async () => ({ throughMs: 0 }) }) })
    const group = playback.openGroup('voice', { gate: { node: 'voice', decided: new Promise(() => {}), withdraw, check: async () => 'open', close } })
    void group.enqueue({ id: 'clip', audio: new Blob(['a']) })

    expect((await group.finish()).status).toBe('failed')
    expect(withdraw).toHaveBeenCalledOnce()
    expect(close).toHaveBeenCalledOnce()
  })

  it('rejects a clip start time that is not on the clock and releases its audio', () => {
    const cancelled = vi.fn()
    const group = new Playback({ nowMs: () => 0, play: vi.fn() }).openGroup('voice')

    expect(() => group.enqueue({ id: 'clip', audio: new ReadableStream({ cancel: cancelled }), startAtMs: Number.NaN })).toThrow('Clip start time must be finite')
    expect(cancelled).toHaveBeenCalledOnce()
  })

  it('exposes the driver output as a shared input that opens only while observed', async () => {
    let opened = 0
    let pushed: ReturnType<typeof createPushStream<PcmBlock>> | undefined
    const output: LiveAudioSource = {
      live: true,
      open: (signal) => {
        opened += 1
        pushed = createPushStream<PcmBlock>()
        signal.addEventListener('abort', () => pushed?.close(), { once: true })
        return pushed.stream
      },
    }
    const play = () => ({ done: new Promise<never>(() => {}), stop: async () => ({ throughMs: 0 }) })

    expect(new Playback({ nowMs: () => 0, play }).output).toBeUndefined()

    const playback = new Playback({ nowMs: () => 0, play, output })
    expect(opened).toBe(0)

    const abort = new AbortController()
    const levels: number[] = []
    const observer = observeLevel(playback.output!, abort.signal, level => levels.push(level))
    expect(opened).toBe(1)
    pushed!.write({ range: { sourceId: 'speech', startFrame: 0, endFrame: 50 }, sampleRate: 1000, channels: [new Float32Array(50).fill(1)] })
    await expect.poll(() => levels).toEqual([1])

    abort.abort()
    await observer.done
  })

  it('forwards graph connections to the driver', () => {
    const disconnect = vi.fn()
    const connect = vi.fn((_node: string) => disconnect)
    const play = () => ({ done: new Promise<never>(() => {}), stop: async () => ({ throughMs: 0 }) })

    expect(new Playback({ nowMs: () => 0, play }).connect).toBeUndefined()

    const playback = new Playback<string>({ nowMs: () => 0, play, connect })
    playback.connect!('lip-sync')()

    expect(connect).toHaveBeenCalledWith('lip-sync')
    expect(disconnect).toHaveBeenCalledOnce()
  })
})
