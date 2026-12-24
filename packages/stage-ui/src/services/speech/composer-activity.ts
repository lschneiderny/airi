import { defineEventa } from '@moeru/eventa'

/** A composer report expires this long after it arrived, so a closed window cannot hold the gate forever. */
export const COMPOSER_REPORT_EXPIRY_MS = 15_000

/** While a draft exists, its activity report repeats this often: three reports per expiry, so the leader's expiry never drops a live draft. */
export const COMPOSER_ACTIVITY_RESEND_MS = COMPOSER_REPORT_EXPIRY_MS / 3

/**
 * A chat composer reports that the user is writing. `sourceId` identifies one composer, so the leader can combine
 * every window. `hasDraft` is true while the draft holds text, and `lastInputAtMs` is the time of the last draft
 * change. A composer sends it on draft changes (at most once per second), again every {@link COMPOSER_ACTIVITY_RESEND_MS}
 * while a draft exists, and `hasDraft: false` when it closes. `sessionId` is the chat that the composer writes to; a
 * composer with a draft reports again when it changes. The leader's situation gate stays quiet while any composer
 * reports writing, whatever its chat, but her body follows only the composers of a stage session.
 */
export const chatComposerActivityChangedEvent = defineEventa<{ sourceId: string, sessionId: string, hasDraft: boolean, lastInputAtMs: number }>('eventa:chat:composer-activity-changed')

/** A typed message started sending to `sessionId`; this carries no text, only the message's word count. */
export const chatComposerSentEvent = defineEventa<{ sourceId: string, sessionId: string, words: number }>('eventa:chat:composer-sent')
