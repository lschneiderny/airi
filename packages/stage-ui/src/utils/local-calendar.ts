import type { AdvanceContext } from '@proj-airi/stage-shared/character-state'

import { LOGICAL_DAY_ROLLOVER_HOUR, logicalDayKey } from '@proj-airi/stage-shared/situation'
import { getDate, getHours, getMinutes, getMonth, getYear } from 'date-fns'
import { millisecondsInDay, millisecondsInMinute, minutesInHour } from 'date-fns/constants'

// The character's local calendar: what an instant reads on this host's wall clock, in its time zone. Each function
// takes the instant in epoch ms and reads no clock. The logical day rolls over at `LOGICAL_DAY_ROLLOVER_HOUR` local.

/** The local hour of `ms` with the minutes as a fraction, 0 <= hour < 24 in steps of 1/60. Seconds are dropped. */
export function localHourOf(ms: number): number {
  return getHours(ms) + getMinutes(ms) / minutesInHour
}

/** The local wall minute of the day of `ms`, 0 to 1439. Across a daylight-saving change it is not the time elapsed. */
export function localMinuteOfDay(ms: number): number {
  return getHours(ms) * minutesInHour + getMinutes(ms)
}

/**
 * Days from 1970-01-01 to the local calendar date of `ms`: the local wall clock read as UTC, floored. Only a change of
 * this number means anything. `differenceInCalendarDays` would differ before 1900, where offsets have seconds.
 */
export function localDayNumber(ms: number): number {
  const date = new Date(ms)
  return Math.floor((date.getTime() - date.getTimezoneOffset() * millisecondsInMinute) / millisecondsInDay)
}

/** The logical day (04:00 rollover) of `nowMs` in the host's local time zone. */
export function localLogicalDayKey(nowMs: number): string {
  return logicalDayKey({ year: getYear(nowMs), month: getMonth(nowMs) + 1, day: getDate(nowMs), hour: getHours(nowMs) })
}

// The day start and the next day's end pass the key's calendar parts and the rollover hour to the `Date` constructor.
// The `date-fns` forms (`setHours`, `addHours`, `subHours`, `set` after `addDays`) give another instant on some days
// with a daylight-saving change.

/** The start (04:00 rollover) of the logical day containing `ms`, in the host's local time zone. */
export function localLogicalDayStart(ms: number): number {
  const [year, month, day] = localLogicalDayKey(ms).split('-').map(Number)
  return new Date(year, month - 1, day, LOGICAL_DAY_ROLLOVER_HOUR).getTime()
}

/** The end of the logical day after the one of `nowMs`, in the host's local time zone. */
export function nextLogicalDayEnd(nowMs: number): number {
  const [year, month, day] = localLogicalDayKey(nowMs).split('-').map(Number)
  // Logical day `day` ends at the rollover on calendar day `day + 1`, so the next logical day ends on `day + 2`.
  return new Date(year, month - 1, day + 2, LOGICAL_DAY_ROLLOVER_HOUR).getTime()
}

/** The time inputs of the pure character-state calls at `nowMs`, with the situation store's 04:00 logical day. */
export function characterStateContext(nowMs: number): AdvanceContext {
  return { nowMs, logicalDayKeyOf: localLogicalDayKey, logicalDayStartOf: localLogicalDayStart }
}
