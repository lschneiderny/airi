import { describe, expect, it, vi } from 'vitest'

import { useCaptionItems } from './useCaptionItems'

describe('useCaptionItems', () => {
  it('expires each caption event without cancelling earlier events of the same type', () => {
    vi.useFakeTimers()

    try {
      const captions = useCaptionItems({ ttlMs: 1000 })

      captions.add({ type: 'caption-speaker', text: 'first' })
      vi.advanceTimersByTime(500)
      captions.add({ type: 'caption-speaker', text: 'second' })

      expect(captions.items.value.map(item => item.text)).toEqual(['first', 'second'])

      vi.advanceTimersByTime(500)

      expect(captions.items.value.map(item => item.text)).toEqual(['second'])

      vi.advanceTimersByTime(500)

      expect(captions.items.value).toEqual([])
    }
    finally {
      vi.useRealTimers()
    }
  })

  it('clears caption items of the matching type when an empty event arrives', () => {
    vi.useFakeTimers()

    try {
      const captions = useCaptionItems({ ttlMs: 1000 })

      captions.add({ type: 'caption-speaker', text: 'speaker' })
      captions.add({ type: 'caption-assistant', text: 'assistant' })
      captions.add({ type: 'caption-speaker', text: '' })

      expect(captions.items.value.map(item => item.text)).toEqual(['assistant'])

      vi.advanceTimersByTime(1000)

      expect(captions.items.value).toEqual([])
    }
    finally {
      vi.useRealTimers()
    }
  })

  it('removes only the text of a stopped turn', () => {
    vi.useFakeTimers()

    try {
      const captions = useCaptionItems({ ttlMs: 1000 })
      const texts = () => captions.items.value.map(item => item.text)
      const say = (turnKey: string, text: string) => captions.add({ type: 'caption-assistant', text, turnKey })

      // The stopped turn showed no text, so the finished turn before it stays readable.
      say('ended', 'finished')
      say('silent', '')
      expect(texts()).toEqual(['finished'])

      captions.add({ type: 'caption-assistant', text: '' })
      expect(texts()).toEqual([])

      // Two chats share the caption. The text of the chat that was not stopped stays for the rest of its time.
      say('alice', 'from alice')
      vi.advanceTimersByTime(500)
      say('bob', 'from bob')
      say('alice', '')
      expect(texts()).toEqual(['from bob'])
      vi.advanceTimersByTime(999)
      expect(texts()).toEqual(['from bob'])
      vi.advanceTimersByTime(1)
      expect(texts()).toEqual([])

      // A replaced text belongs to the turn that wrote it last.
      captions.add({ operation: 'replace', type: 'caption-assistant', text: 'from alice', turnKey: 'alice' })
      captions.add({ operation: 'replace', type: 'caption-assistant', text: 'from bob', turnKey: 'bob' })
      say('alice', '')
      expect(texts()).toEqual(['from bob'])
      say('bob', '')
      expect(texts()).toEqual([])
    }
    finally {
      vi.useRealTimers()
    }
  })

  // ROOT CAUSE:
  //
  // Streaming providers send a complete volatile sentence on each update.
  // The caption overlay appended every correction as a separate item.
  it('replaces volatile speaker captions without accumulating corrections', () => {
    vi.useFakeTimers()

    try {
      const captions = useCaptionItems({ ttlMs: 1000 })

      captions.add({ operation: 'replace', type: 'caption-speaker', text: '今天天气很号' })
      vi.advanceTimersByTime(500)
      captions.add({ operation: 'replace', type: 'caption-speaker', text: '今天天气很好' })

      expect(captions.items.value).toHaveLength(1)
      expect(captions.items.value[0]?.text).toBe('今天天气很好')

      vi.advanceTimersByTime(500)

      expect(captions.items.value).toHaveLength(1)

      vi.advanceTimersByTime(500)

      expect(captions.items.value).toEqual([])
    }
    finally {
      vi.useRealTimers()
    }
  })
})
