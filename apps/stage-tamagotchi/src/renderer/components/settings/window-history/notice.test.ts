import type { WindowHistoryLoss, WindowHistoryState } from '../../../../shared/eventa'

import { describe, expect, it } from 'vitest'

import { windowHistoryLabel, windowHistoryNotice, windowHistorySwitch } from './notice'

const KEYS = 'tamagotchi.settings.devtools.pages.window-history.'
const off: WindowHistoryState = { state: 'off', enabled: false, failure: null, unreported: [], lost: 0, choice: 'saved', startNotSaved: false, marker: null, markersRevision: 0, markerRemovals: 0 }
const recording: WindowHistoryState = { ...off, state: 'recording', enabled: true }

const at = (elapsedMs: number) => ({ at: `2026-12-28T09:00:0${elapsedMs}.000Z`, elapsedMs })
const loss = (reason: WindowHistoryLoss['reason'], dropped: number, from: number, to: number): WindowHistoryLoss => ({ reason, dropped, from: at(from), to: at(to) })

/** What the user reads and can press, without the common part of the keys. */
function read(state: WindowHistoryState | undefined, unreachable = false) {
  const notice = windowHistoryNotice(state, unreachable)
  return notice && {
    tone: notice.tone,
    text: [notice.titleKey, ...notice.body.map(({ textKey }) => textKey)].map(key => key.replace(`${KEYS}notice.`, '')),
    actions: notice.actions,
  }
}

describe('window history state', () => {
  it('names a choice that is not saved yet, and keeps the switch where the user put it', () => {
    const show = (state: WindowHistoryState) => [windowHistorySwitch(state), windowHistoryLabel(state).labelKey.replace(`${KEYS}state.`, '')]
    expect(show(off)).toEqual([false, 'off'])
    expect(show({ ...off, choice: 'saving-off' })).toEqual([false, 'off-saving'])
    // Nothing records yet, and a second press has to take the start back.
    expect(show({ ...off, choice: 'saving-on' })).toEqual([true, 'off-saving'])
    expect(show({ ...off, state: 'stopping', choice: 'saving-off' })).toEqual([false, 'stopping'])
    expect(show(recording)).toEqual([true, 'recording'])
    expect(windowHistorySwitch(undefined)).toBe(false)
  })
})

describe('window history notice', () => {
  it('stays away while nothing needs the user', () => {
    expect([read(undefined), read(off), read(recording), read({ ...recording, lost: 3 })]).toEqual([null, null, null, null])
  })

  it('warns that recording can come back after every way to end up off with the choice still on', () => {
    const stillOn: WindowHistoryState = { ...off, choice: 'still-on' }
    expect(read(stillOn)).toEqual({ tone: 'warning', text: ['still-on.title', 'still-on.description'], actions: ['save-off'] })
    expect(read({ ...stillOn, state: 'stopping' })?.actions).toEqual(['save-off'])
    expect(read({ ...stillOn, failure: { during: 'clear', reason: 'write-failed', retrying: false } }))
      .toEqual({ tone: 'danger', text: ['clear-failed.title', 'clear-failed.description', 'still-on.description'], actions: ['save-off'] })
    expect(read({ ...stillOn, failure: { during: 'start', reason: 'write-failed', retrying: false } }))
      .toEqual({ tone: 'danger', text: ['start-failed.title', 'start-failed.write-failed', 'still-on.description'], actions: ['start', 'save-off'] })
    expect(read({ ...stillOn, failure: { during: 'retention', reason: 'storage-limit', retrying: true } }))
      .toEqual({ tone: 'warning', text: ['limit.title', 'limit.off', 'still-on.description'], actions: ['save-off'] })
    expect(read({ ...stillOn, startNotSaved: true }))
      .toEqual({ tone: 'danger', text: ['start-failed.title', 'start-failed.not-saved', 'still-on.description'], actions: ['start', 'save-off'] })
  })

  // ROOT CAUSE:
  // "Try again" on a failed clear deleted the history without the confirmation of the Clear button.
  it('never offers to delete the history, which only the confirmed Clear button does', () => {
    expect(read({ ...off, failure: { during: 'clear', reason: 'write-failed', retrying: false } }))
      .toEqual({ tone: 'danger', text: ['clear-failed.title', 'clear-failed.description'], actions: [] })
  })

  it('says that the end may be missing after a stop that failed, also without a lost change', () => {
    const failed: WindowHistoryState = { ...off, failure: { during: 'stop', reason: 'write-failed', retrying: false } }
    expect(read(failed)).toEqual({ tone: 'warning', text: ['stop-failed.title', 'stop-failed.description'], actions: [] })
    expect(read({ ...failed, choice: 'still-on' }))
      .toEqual({ tone: 'warning', text: ['stop-failed.title', 'stop-failed.description', 'still-on.description'], actions: ['save-off'] })

    const lossy: WindowHistoryState = { ...failed, unreported: [loss('write-failed', 2, 1, 3)], lost: 2 }
    expect(read(lossy)).toEqual({ tone: 'warning', text: ['write-failed.title', 'end-lost.description'], actions: [] })
    expect(read({ ...lossy, choice: 'still-on' }))
      .toEqual({ tone: 'warning', text: ['write-failed.title', 'end-lost.description', 'still-on.description'], actions: ['save-off'] })
    expect(windowHistoryNotice({ ...lossy, choice: 'still-on' }, false)?.loss).toMatchObject({ dropped: 2, from: at(1), to: at(3) })
  })

  it('offers to record again, not to clear again, when only the start after a clear failed', () => {
    const failed: WindowHistoryState = { ...off, failure: { during: 'restart', reason: 'write-failed', retrying: false } }
    expect(read({ ...failed, choice: 'still-on' }))
      .toEqual({ tone: 'danger', text: ['restart-failed.title', 'start-failed.write-failed', 'still-on.description'], actions: ['start', 'save-off'] })
    expect(read(failed)).toEqual({ tone: 'danger', text: ['restart-failed.title', 'start-failed.write-failed'], actions: ['start'] })
  })

  it('says why recording did not start', () => {
    const reasonOf = (state: WindowHistoryState) => read(state)?.text[1]
    expect(reasonOf({ ...off, startNotSaved: true })).toBe('start-failed.not-saved')
    expect(reasonOf({ ...off, failure: { during: 'start', reason: 'storage-limit', retrying: false } })).toBe('start-failed.storage-limit')
  })

  // ROOT CAUSE:
  // The notice of an earlier failure was returned before the start that could not be saved was looked at.
  it('says that the choice was not saved next to an earlier failure that still matters', () => {
    const failed = (during: NonNullable<WindowHistoryState['failure']>['during']): WindowHistoryState =>
      ({ ...off, failure: { during, reason: 'write-failed', retrying: false }, startNotSaved: true })
    expect(read(failed('stop')))
      .toEqual({ tone: 'danger', text: ['stop-failed.title', 'stop-failed.description', 'start-failed.not-saved'], actions: ['start'] })
    expect(read({ ...failed('stop'), unreported: [loss('write-failed', 2, 1, 3)], lost: 2, choice: 'still-on' }))
      .toEqual({ tone: 'danger', text: ['write-failed.title', 'end-lost.description', 'start-failed.not-saved', 'still-on.description'], actions: ['start', 'save-off'] })
    expect(read(failed('clear')))
      .toEqual({ tone: 'danger', text: ['clear-failed.title', 'clear-failed.description', 'start-failed.not-saved'], actions: ['start'] })
    expect(read({ ...failed('clear'), choice: 'still-on' }))
      .toEqual({ tone: 'danger', text: ['clear-failed.title', 'clear-failed.description', 'start-failed.not-saved', 'still-on.description'], actions: ['start', 'save-off'] })
    expect(read(failed('restart')))
      .toEqual({ tone: 'danger', text: ['restart-failed.title', 'start-failed.write-failed', 'start-failed.not-saved'], actions: ['start'] })
    expect(read(failed('retention')))
      .toEqual({ tone: 'danger', text: ['limit.title', 'limit.off', 'start-failed.not-saved'], actions: ['start'] })
  })

  it('offers a retry only while the recorder waits to try again', () => {
    const failing: WindowHistoryState = { ...recording, failure: { during: 'write', reason: 'write-failed', retrying: true }, unreported: [loss('write-failed', 2, 1, 3)], lost: 2 }
    expect(read(failing)).toEqual({ tone: 'warning', text: ['write-failed.title', 'write-failed.description'], actions: ['retry'] })
    expect(read({ ...recording, state: 'starting', failure: { during: 'start', reason: 'write-failed', retrying: true } }))
      .toEqual({ tone: 'warning', text: ['write-failed.title-waiting', 'write-failed.description-waiting'], actions: ['retry'] })
    expect(read({ ...recording, failure: { during: 'write', reason: 'storage-limit', retrying: true } })?.actions).toEqual(['retry'])
    expect(read({ ...off, failure: { during: 'retention', reason: 'storage-limit', retrying: true } }))
      .toEqual({ tone: 'warning', text: ['limit.title', 'limit.off'], actions: [] })
    expect(read({ ...recording, unreported: [loss('queue-full', 1, 1, 1)], lost: 1 }))
      .toEqual({ tone: 'warning', text: ['write-failed.title', 'overload.description'], actions: [] })
  })

  it('counts losses with different reasons as one, over their whole range', () => {
    const notice = windowHistoryNotice({ ...recording, unreported: [loss('queue-full', 340, 4, 6), loss('write-failed', 2, 1, 5)], lost: 342 }, false)
    expect(notice?.loss).toMatchObject({ dropped: 342, from: at(1), to: at(6) })
  })

  it('offers to stop when the state cannot be read', () => {
    expect(read(recording, true)?.actions).toEqual(['stop', 'reload'])
    expect(windowHistoryLabel(undefined).labelKey).toBe(`${KEYS}state.unknown`)
  })
})
