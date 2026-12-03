import type { VoiceLine } from '@proj-airi/character-mind'
import type { GateOutcome } from '@proj-airi/stage-shared/situation'

import type { ChatUnpromptedResult } from '../chat'

import { describe, expect, it } from 'vitest'

import { LINE_BUSY_ERROR, VoiceLineSlot } from './voice-line'

const widget: VoiceLine = { kind: 'widget', topicKey: 'notify:qa:evt-1', topicText: 'QA widget', supplement: null }

function openLine(chatTurnId: string) {
  return { chatTurnId, sessionId: 'session-1', line: widget }
}

/** A chat turn whose result the test hands over, and the effects the slot called, in order. */
function heldTurn() {
  const turn = Promise.withResolvers<ChatUnpromptedResult>()
  const calls: string[] = []
  const effects = {
    start: () => calls.push('start'),
    outcome: (outcome: GateOutcome | 'refused') => calls.push(`outcome:${outcome}`),
    result: (result: ChatUnpromptedResult) => calls.push(`result:${result.status}`),
  }
  const submit = () => {
    calls.push('submit')
    return turn.promise
  }
  return { submit, effects, calls, finish: turn.resolve, fail: turn.reject }
}

/** Runs a first line whose turn stays pending until the test finishes it. */
function occupy(slot: VoiceLineSlot, chatTurnId = 'first') {
  const first = heldTurn()
  const settled = slot.run(openLine(chatTurnId), first.submit, first.effects)
  return { ...first, settled }
}

/** The answer of the caller waiting under `turnId`, which the slot gives after it read the turn's result. */
function answerOf(slot: VoiceLineSlot, turnId: string) {
  return new Promise<ChatUnpromptedResult>(resolve => slot.wait(turnId, resolve))
}

describe('voiceLineSlot', () => {
  it('stays free for the next line when a line\'s start effect throws', async () => {
    const slot = new VoiceLineSlot()
    const failing = heldTurn()

    const start = () => {
      throw new Error('mark failed')
    }

    expect(() => slot.run(openLine('first'), failing.submit, { start })).toThrow('mark failed')

    expect(slot.pending).toBe(false)
    expect(failing.calls).toEqual([])
    const next = heldTurn()
    void slot.run(openLine('second'), next.submit, next.effects)
    expect(next.calls).toEqual(['start', 'submit'])
  })

  it('refuses a line that a start effect runs, because the slot already holds the starting line', async () => {
    const slot = new VoiceLineSlot()
    const first = heldTurn()
    const nested = heldTurn()
    let nestedOutcome: Promise<GateOutcome | 'refused'> | undefined

    void slot.run(openLine('first'), first.submit, {
      start: () => {
        nestedOutcome = slot.run(openLine('nested'), nested.submit, nested.effects)
      },
    })

    expect(nested.calls).toEqual(['outcome:refused'])
    expect(slot.open?.chatTurnId).toBe('first')
    await expect(nestedOutcome).resolves.toBe('refused')
  })

  it('refuses a line while another line\'s turn is pending, before any of its effects but its outcome', async () => {
    const slot = new VoiceLineSlot()
    occupy(slot)
    const second = heldTurn()

    await expect(slot.run(openLine('second'), second.submit, second.effects)).resolves.toBe('refused')

    expect(second.calls).toEqual(['outcome:refused'])
    expect(slot.open?.chatTurnId).toBe('first')
  })

  it('answers the waiting caller of a refused line once, with the busy error', async () => {
    const slot = new VoiceLineSlot()
    occupy(slot)
    const answers: ChatUnpromptedResult[] = []
    slot.wait('second', result => answers.push(result))

    await slot.run(openLine('second'), heldTurn().submit)
    slot.answer('second', { status: 'cancelled' })

    expect(answers).toEqual([{ status: 'failed', error: LINE_BUSY_ERROR }])
  })

  it('runs start before the send, and is pending from the send until the result', async () => {
    const slot = new VoiceLineSlot()
    const { calls, finish, settled } = occupy(slot)
    expect(calls).toEqual(['start', 'submit'])
    expect(slot.pending).toBe(true)

    finish({ status: 'cancelled' })

    await expect(settled).resolves.toBe('cancelled')
    expect(calls).toEqual(['start', 'submit', 'outcome:cancelled', 'result:cancelled'])
    expect(slot.pending).toBe(false)
    expect(slot.open).toBeUndefined()
  })

  it('settles spoken at the first literal, and stays pending until the result', async () => {
    const slot = new VoiceLineSlot()
    const answered = answerOf(slot, 'first')
    const { calls, finish, settled } = occupy(slot)

    expect(slot.spoke('first')).toBe(true)

    await expect(settled).resolves.toBe('spoken')
    expect(slot.open?.spoken).toBe(true)
    expect(slot.pending).toBe(true)
    finish({ status: 'spoken', text: 'Hi.' })
    await answered
    expect(calls).toEqual(['start', 'submit', 'outcome:spoken', 'result:spoken'])
    expect(slot.pending).toBe(false)
  })

  it('settles declined at the decline, and the result counts no second outcome', async () => {
    const slot = new VoiceLineSlot()
    const answered = answerOf(slot, 'first')
    const { calls, finish, settled } = occupy(slot)

    slot.declined('first')
    finish({ status: 'declined' })

    await expect(settled).resolves.toBe('declined')
    await answered
    expect(calls).toEqual(['start', 'submit', 'outcome:declined', 'result:declined'])
  })

  it('settles spoken on a spoken result that arrives without a literal', async () => {
    const slot = new VoiceLineSlot()
    const { finish, settled } = occupy(slot)

    finish({ status: 'spoken', text: 'Hi.' })

    await expect(settled).resolves.toBe('spoken')
  })

  it('settles failed when the send throws, and answers the caller with the error', async () => {
    const slot = new VoiceLineSlot()
    const answers: ChatUnpromptedResult[] = []
    slot.wait('first', result => answers.push(result))
    const { fail, settled } = occupy(slot)

    fail(new Error('provider down'))

    await expect(settled).resolves.toBe('failed')
    expect(answers).toEqual([{ status: 'failed', error: 'provider down' }])
  })

  it('ignores a literal or a decline of a turn it does not track', async () => {
    const slot = new VoiceLineSlot()
    const { calls } = occupy(slot)

    expect(slot.spoke('other')).toBe(false)
    slot.declined('other')

    expect(calls).toEqual(['start', 'submit'])
  })

  it('after the end of leadership, answers every caller, stays pending, and drops the result without its effects', async () => {
    const slot = new VoiceLineSlot()
    const answers: Array<[string, ChatUnpromptedResult]> = []
    slot.wait('first', result => answers.push(['first', result]))
    slot.wait('waiting', result => answers.push(['waiting', result]))
    const { calls, finish, settled } = occupy(slot)

    slot.end('The leader stepped down')

    expect(answers).toEqual([
      ['first', { status: 'failed', error: 'The leader stepped down' }],
      ['waiting', { status: 'failed', error: 'The leader stepped down' }],
    ])
    expect(slot.open).toBeUndefined()
    expect(slot.pending).toBe(true)
    expect(slot.spoke('first')).toBe(false)
    const refused = heldTurn()
    await expect(slot.run(openLine('second'), refused.submit, refused.effects)).resolves.toBe('refused')

    finish({ status: 'spoken', text: 'Hi.' })

    await expect(settled).resolves.toBe('failed')
    expect(calls).toEqual(['start', 'submit'])
    expect(answers).toHaveLength(2)
    expect(slot.pending).toBe(false)
  })

  it('answers a caller once across a cancel and the turn\'s result', async () => {
    const slot = new VoiceLineSlot()
    const answers: ChatUnpromptedResult[] = []
    slot.wait('first', result => answers.push(result))
    const { finish, settled } = occupy(slot)

    slot.answer('first', { status: 'cancelled' })
    finish({ status: 'cancelled' })
    await settled

    expect(answers).toEqual([{ status: 'cancelled' }])
  })

  it('fails every waiting caller but the open line\'s, which answers with its result', async () => {
    const slot = new VoiceLineSlot()
    const answers: Array<[string, ChatUnpromptedResult]> = []
    slot.wait('first', result => answers.push(['first', result]))
    slot.wait('waiting', result => answers.push(['waiting', result]))
    const { finish, settled } = occupy(slot)

    slot.failWaiting('The mind is gone')
    expect(answers).toEqual([['waiting', { status: 'failed', error: 'The mind is gone' }]])

    finish({ status: 'spoken', text: 'Hi.' })
    await settled
    expect(answers).toEqual([
      ['waiting', { status: 'failed', error: 'The mind is gone' }],
      ['first', { status: 'spoken', text: 'Hi.' }],
    ])
  })
})
