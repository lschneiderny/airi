import type { AlertTone } from '@proj-airi/ui'

import type { WindowHistoryLoss, WindowHistoryState } from '../../../../shared/eventa'

/** What a button of a notice does. `save-off` and `stop` both turn recording off, and differ in what the user reads. */
export type WindowHistoryNoticeAction = 'start' | 'stop' | 'save-off' | 'clear' | 'retry' | 'reload'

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

/** Failures of an action that the user has to know of or repeat, or a recording that can come back unasked. */
function offNotice({ failure, choice, unreported }: WindowHistoryState): WindowHistoryNotice | null {
  const stillOn = choice === 'still-on'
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
      body: stillOn ? [description, STILL_ON] : [description],
      loss,
      actions: stillOn ? ['save-off'] : [],
    }
  }
  if (failure?.during === 'start' || failure?.during === 'restart' || choice === 'start-not-saved') {
    let reason = { textKey: 'tamagotchi.settings.devtools.pages.window-history.notice.start-failed.not-saved' }
    if (failure?.during === 'start' || failure?.during === 'restart') {
      reason = failure.reason === 'storage-limit'
        ? { textKey: 'tamagotchi.settings.devtools.pages.window-history.notice.start-failed.storage-limit' }
        : { textKey: 'tamagotchi.settings.devtools.pages.window-history.notice.start-failed.write-failed' }
    }
    return {
      tone: 'danger',
      titleKey: failure?.during === 'restart'
        ? 'tamagotchi.settings.devtools.pages.window-history.notice.restart-failed.title'
        : 'tamagotchi.settings.devtools.pages.window-history.notice.start-failed.title',
      body: stillOn ? [reason, STILL_ON] : [reason],
      actions: stillOn ? ['start', 'save-off'] : ['start'],
    }
  }
  if (stillOn) {
    return {
      tone: 'warning',
      titleKey: 'tamagotchi.settings.devtools.pages.window-history.notice.still-on.title',
      body: [STILL_ON],
      actions: ['save-off'],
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

  const { failure, enabled, choice } = state
  if (failure?.during === 'clear') {
    const body = [{ textKey: 'tamagotchi.settings.devtools.pages.window-history.notice.clear-failed.description' }]
    if (choice === 'still-on')
      body.push(STILL_ON)
    return {
      tone: 'danger',
      titleKey: 'tamagotchi.settings.devtools.pages.window-history.notice.clear-failed.title',
      body,
      actions: choice === 'still-on' ? ['clear', 'save-off'] : ['clear'],
    }
  }
  const off = enabled ? null : offNotice(state)
  if (off)
    return off

  if (failure?.during === 'retention' || (enabled && failure?.reason === 'storage-limit')) {
    return {
      tone: 'warning',
      titleKey: 'tamagotchi.settings.devtools.pages.window-history.notice.limit.title',
      body: [{
        textKey: enabled
          ? 'tamagotchi.settings.devtools.pages.window-history.notice.limit.recording'
          : 'tamagotchi.settings.devtools.pages.window-history.notice.limit.off',
      }],
      // The hourly cleanup has no retry of its own.
      actions: failure.during === 'retention' ? [] : ['retry'],
    }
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
