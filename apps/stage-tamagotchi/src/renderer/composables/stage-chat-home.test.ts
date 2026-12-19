import { describe, expect, it } from 'vitest'

import { chatCoversHome } from './stage-chat-home'

// Issue 431: home at x 688 DIP, her rectangle at home 502 to 874, a 520 DIP chat from 447 to 967.
const home = { x: 502, y: 513, width: 372, height: 558 }
function chat(patch: { x?: number, y?: number, height?: number, attached?: boolean, visible?: boolean } = {}) {
  return {
    visible: patch.visible ?? true,
    attached: patch.attached ?? false,
    bounds: { x: patch.x ?? 447, y: patch.y ?? 420, width: 520, height: patch.height ?? 640 },
  }
}

describe('chatCoversHome', () => {
  it('counts a free chat over her rectangle at home', () => {
    expect(chatCoversHome(chat(), home)).toBe(true)
    // 18 DIP of the chat still over her side: she would still walk into it.
    expect(chatCoversHome(chat({ x: 0 }), home)).toBe(true)
  })

  it('leaves her home clear beside the chat, above or below her, and for an attached or hidden chat', () => {
    expect(chatCoversHome(chat({ x: home.x + home.width }), home)).toBe(false)
    // Let go flush against her home by the magnet, a few DIP over the edge.
    expect(chatCoversHome(chat({ x: home.x + home.width - 3 }), home)).toBe(false)
    expect(chatCoversHome(chat({ x: home.x - 520 + 3 }), home)).toBe(false)
    expect(chatCoversHome(chat({ x: home.x - 520 }), home)).toBe(false)
    expect(chatCoversHome(chat({ y: 0, height: 513 }), home)).toBe(false)
    expect(chatCoversHome(chat({ attached: true }), home)).toBe(false)
    expect(chatCoversHome({ visible: false, attached: false, bounds: null }, home)).toBe(false)
    expect(chatCoversHome(chat(), null)).toBe(false)
  })
})
