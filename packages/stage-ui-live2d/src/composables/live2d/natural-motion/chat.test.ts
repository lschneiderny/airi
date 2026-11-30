import type { NaturalMotionEvent } from '@proj-airi/motion-driver-natural/frame-types'
import type { NaturalChatInput } from '@proj-airi/motion-driver-natural/natural-motion'

import { mapCursor } from '@proj-airi/motion-driver-natural/cursor-attention'
import { NaturalMotion } from '@proj-airi/motion-driver-natural/natural-motion'
import { describe, expect, it } from 'vitest'

const dt = 1 / 120
const target = { x: -3, y: -1 }
const input: NaturalChatInput = { target, typing: false }
const sent = { cue: 'sent', words: 8 } as const
const unfold = { cue: 'unfold', words: 0 } as const

function fixture() {
  const motion = new NaturalMotion({ seed: 42 })
  const events: NaturalMotionEvent[] = []
  motion.setObserver(event => events.push(event))
  motion.advance(0)
  return { motion, events }
}

function advance(motion: NaturalMotion, from: number, to: number) {
  for (let frame = Math.round(from / dt) + 1; frame <= Math.round(to / dt); frame++)
    motion.advance(frame * dt)
}

describe('natural chat attention', () => {
  it.each([false, true])('keeps seeded chat fixation time in its typing share when typing=%s', (typing) => {
    const { motion, events } = fixture()
    motion.advance(0, { chat: { ...input, typing } })
    let chatFrames = 0
    for (let frame = 1; frame <= 300 / dt; frame++) {
      motion.advance(frame * dt)
      chatFrames += Number(motion.onChat)
    }
    const share = chatFrames / (300 / dt)
    if (typing) {
      expect(share).toBeGreaterThanOrEqual(0.25)
      expect(share).toBeLessThanOrEqual(0.45)
      expect(events.some(event => event.kind === 'glance' && event.cause === 'chat-typing' && (event.hold ?? 0) >= 0.18)).toBe(true)
    }
    else {
      expect(share).toBe(0)
      expect(events.filter(event => event.kind === 'glance')).toEqual([])
    }
  })

  it('starts one delayed sent reading glance with an explicit 2.5-second hold', () => {
    const { motion, events } = fixture()
    motion.advance(0, { chat: input })
    motion.chatRead(sent)
    motion.advance(1)
    advance(motion, 1, 5)
    const glances = events.filter(event => event.kind === 'glance' && event.cause === 'chat-sent')
    expect(glances).toHaveLength(1)
    expect(glances[0].at).toBeGreaterThanOrEqual(1.18)
    expect(glances[0].at).toBeLessThanOrEqual(1.30 + dt)
    expect(glances[0]).toMatchObject({ point: mapCursor(target).eye, hold: 2.5 })
    const end = glances[0].at + 2.4
    // Replaying the same seed verifies the held target rather than only its observer metadata.
    const replay = fixture().motion
    replay.advance(0, { chat: input })
    replay.chatRead(sent)
    replay.advance(1)
    expect(replay.advance(end).fixation).toEqual(mapCursor(target).eye)
  })

  it.each(['hidden', 'talking', 'pet', 'pet-camera-hold'] as const)('consumes a sent cue without a glance while %s', (blocked) => {
    const { motion, events } = fixture()
    motion.advance(0, { chat: input })
    let at = 1
    if (blocked === 'talking')
      motion.advance(0, { performance: { state: { mode: 'talking', attention: 'camera', away: false }, energy: 0.5 } })
    if (blocked === 'pet' || blocked === 'pet-camera-hold') {
      motion.advance(0, { pet: { x: 0, y: 0 } })
      advance(motion, 0, 4)
      at = 4
      if (blocked === 'pet-camera-hold') {
        motion.advance(at, { pet: null })
        advance(motion, at, at + dt)
        at += dt
      }
    }
    motion.advance(at, { chat: { ...input, target: blocked === 'hidden' ? null : target } })
    motion.chatRead(sent)
    motion.advance(at)
    advance(motion, at, at + 5)
    // A target that appears later does not replay the dropped read.
    motion.advance(at + 5, { chat: input })
    advance(motion, at + 5, at + 6)
    const reads = events.filter(event => event.kind === 'glance' && event.cause === 'chat-sent')
    // Hidden chat or talking starts no read; a pet or its camera hold refuses the read the gaze arbiter is asked for.
    expect(reads.filter(event => event.kind === 'glance' && event.outcome === 'started')).toEqual([])
    expect(reads).toHaveLength(blocked === 'pet' || blocked === 'pet-camera-hold' ? 1 : 0)
  })

  it('glances once 0.25 seconds after hidden-first unfold with a 0.8-second hold', () => {
    const { motion, events } = fixture()
    motion.advance(0, { chat: { ...input, target: null } })
    motion.advance(1, { chat: input })
    motion.chatRead(unfold)
    motion.advance(1)
    advance(motion, 1, 3)
    const glances = events.filter(event => event.kind === 'glance' && event.cause === 'chat-unfold')
    expect(glances).toHaveLength(1)
    expect(glances[0].at).toBeCloseTo(1.25, 10)
    expect(glances[0]).toMatchObject({ point: mapCursor(target).eye, hold: 0.8 })
  })

  it.each(['visible-first', 'null-first', 'null-between'] as const)('starts no read from the chat input alone for %s', (lifecycle) => {
    const { motion, events } = fixture()
    if (lifecycle === 'null-first')
      motion.advance(0, { chat: null })
    motion.advance(0, { chat: input })
    if (lifecycle === 'null-between') {
      motion.advance(1, { chat: null })
      motion.advance(2, { chat: input })
    }
    advance(motion, lifecycle === 'null-between' ? 2 : 0, 5)
    expect(events.filter(event => event.kind === 'glance')).toEqual([])
  })

  it('drops a read sent while chat is disabled, and does not replay it once chat is enabled', () => {
    const { motion, events } = fixture()
    motion.chatRead(sent)
    motion.advance(0.5)
    motion.advance(1, { chat: null })
    motion.chatRead(sent)
    motion.advance(1.5)
    motion.advance(2, { chat: input })
    advance(motion, 2, 6)
    expect(events.filter(event => event.kind === 'glance')).toEqual([])
  })

  it('suppresses typing fixations during talking', () => {
    const { motion, events } = fixture()
    motion.advance(0, { performance: { state: { mode: 'talking', attention: 'camera', away: false }, energy: 0.5 } })
    motion.advance(0, { chat: { ...input, typing: true } })
    advance(motion, 0, 30)
    expect(motion.onChat).toBe(false)
    expect(events.filter(event => event.kind === 'glance' && event.cause === 'chat-typing')).toEqual([])
  })

  it.each(['sent', 'unfold'] as const)('leaves an active %s read by the next grid step when talking starts', (cue) => {
    const { motion, events } = fixture()
    motion.advance(0, { chat: input })
    motion.chatRead(cue === 'sent' ? sent : unfold)
    motion.advance(1)
    const point = mapCursor(target).eye
    expect(motion.advance(1.5).fixation).toEqual(point)
    motion.advance(1.5, { performance: { state: { mode: 'talking', attention: 'camera', away: false }, energy: 0.5 } })
    expect(motion.advance(181 * dt).fixation).not.toEqual(point)
    let heldChatFrames = 0
    for (let frame = 182; frame <= 420; frame++) {
      const fixation = motion.advance(frame * dt).fixation
      heldChatFrames += Number(fixation.x === point.x && fixation.y === point.y)
    }
    expect(heldChatFrames).toBe(0)
    expect(events.filter(event => event.kind === 'glance' && event.cause.startsWith('chat-') && event.at >= 1.5)).toEqual([])
  })

  it('leaves a settled typing-branch fixation by the next grid step when talking starts', () => {
    const { motion, events } = fixture()
    motion.advance(0, { chat: { ...input, typing: true } })
    let frame = 0
    while (!motion.onChat && frame < 30 / dt)
      motion.advance(++frame * dt)
    expect(motion.onChat).toBe(true)
    advance(motion, frame * dt, (frame + 12) * dt)
    frame += 12
    expect(motion.onChat).toBe(true)
    const before = motion.advance(frame * dt).fixation
    const at = frame * dt
    motion.advance(at, { performance: { state: { mode: 'talking', attention: 'camera', away: false }, energy: 0.5 } })
    expect(motion.advance((++frame) * dt).fixation).not.toEqual(before)
    expect(motion.onChat).toBe(false)
    expect(motion.chatHeadFollow).toEqual({ x: 0, y: 0 })
    const endFrame = frame + 240
    for (; frame <= endFrame; frame++) {
      motion.advance(frame * dt)
      expect(motion.onChat).toBe(false)
    }
    expect(events.filter(event => event.kind === 'glance' && event.cause.startsWith('chat-') && event.at >= at)).toEqual([])
  })

  it('holds a chat read through an emotion impulse, whose glance it refuses', () => {
    const { motion, events } = fixture()
    motion.advance(0, { chat: input })
    motion.chatRead(sent)
    motion.advance(1)
    advance(motion, 1, 1.5)
    motion.impulse({ id: 'think', emotion: 'think', nominal: 0.6, intensity: 0.6, band: 'clear', escalation: false })
    motion.advance(1.5)
    advance(motion, 1.5, 2.5)
    const { fixation } = motion.advance(2.5)
    const eye = mapCursor(target).eye

    expect(events.filter(event => event.kind === 'glance').map(event => event.kind === 'glance' && [event.cause, event.outcome])).toEqual([['chat-sent', 'started'], ['emotion', 'refused']])
    expect(fixation.x).toBeCloseTo(eye.x, 6)
    expect(fixation.y).toBeCloseTo(eye.y, 6)
  })

  it('cancels a pending read when talking starts before its deadline', () => {
    const { motion, events } = fixture()
    motion.advance(0, { chat: input })
    motion.chatRead(sent)
    motion.advance(1)
    motion.advance(1.1, { performance: { state: { mode: 'talking', attention: 'camera', away: false }, energy: 0.5 } })
    advance(motion, 1.1, 6)
    expect(events.filter(event => event.kind === 'glance' && event.cause === 'chat-sent')).toEqual([])
  })

  it('moves mean head X toward the chat by at least 0.03 during typing fixations', () => {
    const { motion } = fixture()
    const baseline = fixture().motion
    motion.advance(0, { chat: { ...input, typing: true } })
    let difference = 0
    let count = 0
    for (let frame = 1; frame <= 300 / dt; frame++) {
      const chat = motion.advance(frame * dt)
      const idle = baseline.advance(frame * dt)
      if (frame * dt > 10 && motion.onChat) {
        difference += chat.pose.headX - idle.pose.headX
        count++
      }
    }
    expect(count).toBeGreaterThan(1000)
    expect(difference / count).toBeLessThanOrEqual(-0.03)
  })

  it.each(['disabled', 'hidden'] as const)('cancels active typing and a pending send deadline when %s', (reason) => {
    const { motion, events } = fixture()
    motion.advance(0, { chat: { ...input, typing: true } })
    let frame = 0
    while (!motion.onChat && frame < 30 / dt)
      motion.advance(++frame * dt)
    expect(motion.onChat).toBe(true)
    const at = frame * dt
    motion.chatRead(sent)
    motion.advance(at)
    motion.advance((++frame) * dt)
    motion.advance(frame * dt, { chat: reason === 'disabled' ? null : { ...input, target: null } })
    motion.advance((++frame) * dt)
    expect(motion.onChat).toBe(false)
    expect(motion.chatHeadFollow).toEqual({ x: 0, y: 0 })
    expect(motion.advance(frame * dt + 0.1).fixation.x).toBeGreaterThan(-0.3)
    advance(motion, frame * dt + 0.1, frame * dt + 5)
    expect(events.filter(event => event.kind === 'glance' && event.cause === 'chat-sent')).toEqual([])
  })
})
