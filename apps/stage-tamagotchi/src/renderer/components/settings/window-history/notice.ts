import type { AlertTone } from '@proj-airi/ui'

import type { WindowHistoryLoss, WindowHistoryState } from '../../../../shared/eventa'

/**
 * What a button of a notice does. `save-off` and `stop` both turn recording off, and differ in what the user reads.
 * Clearing is not one of them, because a notice button asks for no confirmation.
 */
export type WindowHistoryNoticeAction = 'start' | 'stop' | 'save-off' | 'retry' | 'reload'

export interface WindowHistoryNotice {
  tone: Extract<AlertTone, 'warning' | 'danger'>
  titleKey: string
  /** Sentences of the body. Each can use the time range of `loss`. */
  body: { textKey: string }[]
  /** The changes that the notice counts. */
  loss?: Pick<WindowHistoryLoss, 'dropped' | 'from' | 'to'>
  /** Only what can change the outcome. */
  actions: WindowHistoryNoticeAction[]
}

const NOT_SAVED = { textKey: 'tamagotchi.settings.devtools.pages.window-history.notice.start-failed.not-saved' }
const STILL_ON = { textKey: 'tamagotchi.settings.devtools.pages.window-history.notice.still-on.description' }

/** All unreported losses as one, because the user reads one count and one range. */
function sumLosses(losses: WindowHistoryLoss[]): WindowHistoryNotice['loss'] {
  if (!losses.length)
    return undefined
  return losses.reduce((sum, loss) => ({
    reason: sum.reason,
    dropped: sum.dropped + loss.dropped,
    from: loss.from.elapsedMs < sum.from.elapsedMs ? loss.from : sum.from,
    to: loss.to.elapsedMs > sum.to.elapsedMs ? loss.to : sum.to,
  }))
}

/** Adds what happened to the user's choice, which no failure of the recorder may hide. */
function withChoice(notice: WindowHistoryNotice, { choice, startNotSaved }: WindowHistoryState): WindowHistoryNotice {
  const body = [...notice.body]
  const actions = [...notice.actions]
  if (startNotSaved) {
    body.push(NOT_SAVED)
    // A recorder that failed to start already offers this.
    if (!actions.length)
      actions.push('start')
  }
  if (choice === 'still-on') {
    body.push(STILL_ON)
    actions.push('save-off')
  }
  return { ...notice, tone: startNotSaved ? 'danger' : notice.tone, body, actions }
}

/** Failures of a stop or a start that left recording off. */
function offNotice({ failure, unreported }: WindowHistoryState): WindowHistoryNotice | null {
  if (failure?.during === 'stop') {
    const loss = sumLosses(unreported)
    const description = loss
      ? { textKey: 'tamagotchi.settings.devtools.pages.window-history.notice.end-lost.description' }
      : { textKey: 'tamagotchi.settings.devtools.pages.window-history.notice.stop-failed.description' }
    return {
      tone: 'warning',
      titleKey: loss
        ? 'tamagotchi.settings.devtools.pages.window-history.notice.write-failed.title'
        : 'tamagotchi.settings.devtools.pages.window-history.notice.stop-failed.title',
      body: [description],
      loss,
      actions: [],
    }
  }
  if (failure?.during === 'start' || failure?.during === 'restart') {
    const reason = failure.reason === 'storage-limit'
      ? { textKey: 'tamagotchi.settings.devtools.pages.window-history.notice.start-failed.storage-limit' }
      : { textKey: 'tamagotchi.settings.devtools.pages.window-history.notice.start-failed.write-failed' }
    return {
      tone: 'danger',
      titleKey: failure.during === 'restart'
        ? 'tamagotchi.settings.devtools.pages.window-history.notice.restart-failed.title'
        : 'tamagotchi.settings.devtools.pages.window-history.notice.start-failed.title',
      body: [reason],
      actions: ['start'],
    }
  }
  return null
}

/** The one notice under the switch, the most severe first, or `null` when nothing needs the user. */
export function windowHistoryNotice(state: WindowHistoryState | undefined, unreachable: boolean): WindowHistoryNotice | null {
  if (unreachable) {
    return {
      tone: 'danger',
      titleKey: 'tamagotchi.settings.devtools.pages.window-history.notice.unreachable.title',
      body: [{ textKey: 'tamagotchi.settings.devtools.pages.window-history.notice.unreachable.description' }],
      actions: ['stop', 'reload'],
    }
  }
  if (!state)
    return null

  const { failure, enabled, choice, startNotSaved } = state
  if (failure?.during === 'clear') {
    return withChoice({
      tone: 'danger',
      titleKey: 'tamagotchi.settings.devtools.pages.window-history.notice.clear-failed.title',
      body: [{ textKey: 'tamagotchi.settings.devtools.pages.window-history.notice.clear-failed.description' }],
      actions: [],
    }, state)
  }
  const off = enabled ? null : offNotice(state)
  if (off)
    return withChoice(off, state)

  if (failure?.during === 'retention' || (enabled && failure?.reason === 'storage-limit')) {
    return withChoice({
      tone: 'warning',
      titleKey: 'tamagotchi.settings.devtools.pages.window-history.notice.limit.title',
      body: [{
        textKey: enabled
          ? 'tamagotchi.settings.devtools.pages.window-history.notice.limit.recording'
          : 'tamagotchi.settings.devtools.pages.window-history.notice.limit.off',
      }],
      // The hourly cleanup has no retry of its own.
      actions: failure.during === 'retention' ? [] : ['retry'],
    }, state)
  }
  if (startNotSaved || choice === 'still-on') {
    return withChoice({
      tone: 'warning',
      titleKey: startNotSaved
        ? 'tamagotchi.settings.devtools.pages.window-history.notice.start-failed.title'
        : 'tamagotchi.settings.devtools.pages.window-history.notice.still-on.title',
      body: [],
      actions: [],
    }, state)
  }

  const loss = sumLosses(state.unreported)
  if (failure && enabled) {
    return {
      tone: 'warning',
      titleKey: loss
        ? 'tamagotchi.settings.devtools.pages.window-history.notice.write-failed.title'
        : 'tamagotchi.settings.devtools.pages.window-history.notice.write-failed.title-waiting',
      body: [{
        textKey: loss
          ? 'tamagotchi.settings.devtools.pages.window-history.notice.write-failed.description'
          : 'tamagotchi.settings.devtools.pages.window-history.notice.write-failed.description-waiting',
      }],
      loss,
      actions: failure.retrying ? ['retry'] : [],
    }
  }
  if (loss) {
    return {
      tone: 'warning',
      titleKey: 'tamagotchi.settings.devtools.pages.window-history.notice.write-failed.title',
      body: [{
        textKey: enabled
          ? 'tamagotchi.settings.devtools.pages.window-history.notice.overload.description'
          : 'tamagotchi.settings.devtools.pages.window-history.notice.end-lost.description',
      }],
      loss,
      actions: [],
    }
  }
  return null
}

/** Where the switch stands: what the user chose, also while that choice is still being saved. */
export function windowHistorySwitch(state: WindowHistoryState | undefined): boolean {
  return state !== undefined && (state.enabled || state.choice === 'saving-on')
}

/** The state in words, next to the section title. It says what the recorder does, and never that a choice is saved early. */
export function windowHistoryLabel(state: WindowHistoryState | undefined): { labelKey: string } {
  switch (state?.state) {
    case undefined: return { labelKey: 'tamagotchi.settings.devtools.pages.window-history.state.unknown' }
    case 'off': return state.choice === 'saving-on' || state.choice === 'saving-off'
      ? { labelKey: 'tamagotchi.settings.devtools.pages.window-history.state.off-saving' }
      : { labelKey: 'tamagotchi.settings.devtools.pages.window-history.state.off' }
    case 'starting': return { labelKey: 'tamagotchi.settings.devtools.pages.window-history.state.starting' }
    case 'stopping': return { labelKey: 'tamagotchi.settings.devtools.pages.window-history.state.stopping' }
    case 'clearing': return { labelKey: 'tamagotchi.settings.devtools.pages.window-history.state.clearing' }
    case 'recording': return state.failure || state.unreported.length
      ? { labelKey: 'tamagotchi.settings.devtools.pages.window-history.state.recording-with-gaps' }
      : { labelKey: 'tamagotchi.settings.devtools.pages.window-history.state.recording' }
  }
}

/** What became of the newest marker, from this page or the tray. `null` before the first one. */
export function windowMarkerResult(marker: WindowHistoryState['marker'] | undefined): { textKey: string } | null {
  switch (marker?.state) {
    case undefined: return null
    case 'saving': return { textKey: 'tamagotchi.settings.devtools.pages.window-history.marker.result.saving' }
    case 'saved': return { textKey: 'tamagotchi.settings.devtools.pages.window-history.marker.result.saved' }
    case 'failed': return { textKey: 'tamagotchi.settings.devtools.pages.window-history.marker.result.failed' }
  }
}
