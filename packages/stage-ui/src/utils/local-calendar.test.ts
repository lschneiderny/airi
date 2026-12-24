import { LOGICAL_DAY_ROLLOVER_HOUR } from '@proj-airi/stage-shared/situation'
import { afterEach, describe, expect, it } from 'vitest'

import { localLogicalDayKey } from '../features/situation/inner-state'
import { characterStateContext, localLogicalDayStart } from '../stores/character-state'

// These four readings have no export yet. Each function holds today's expression, copied exactly from its site.

// `components/scenes/Stage.vue` (occasions) and `composables/performance/use-stage-performance-conductor.ts` (idle drive).
function localHourOf(ms: number): number {
  const now = new Date(ms)
  return now.getHours() + now.getMinutes() / 60
}

// `stores/situation/index.ts`, `localTimeFor`.
function localMinuteOfDay(ms: number): number {
  const date = new Date(ms)
  return date.getHours() * 60 + date.getMinutes()
}

// `components/scenes/Stage.vue` (occasions).
function localDayNumber(ms: number): number {
  const now = new Date(ms)
  return Math.floor((now.getTime() - now.getTimezoneOffset() * 60_000) / 86_400_000)
}

// `stores/situation/index.ts`, `nextLogicalDayEndsAtMs`.
function nextLogicalDayEnd(nowMs: number): number {
  const [year, month, day] = localLogicalDayKey(nowMs).split('-').map(Number)
  return new Date(year, month - 1, day + 2, LOGICAL_DAY_ROLLOVER_HOUR).getTime()
}

/** The readings of one instant. Times are written in the zone's local offset, so each reads as the wall clock. */
interface Pin {
  label: string
  at: string
  hour: number
  minuteOfDay: number
  dayNumber: number
  dayKey: string
  dayStart: string
  nextDayEnd: string
}

// Every expected value was taken from today's code. The zones cover a one-hour change (New York), a 30-minute change
// (Lord Howe), and a change at midnight (Nuuk), where a date two days on can land in the skipped hour.
const pins: Record<string, Pin[]> = {
  'America/New_York': [
    { label: 'before the rollover', at: '2026-01-15T03:59:59.999-05:00', hour: 3.9833333333333334, minuteOfDay: 239, dayNumber: 20468, dayKey: '2026-01-14', dayStart: '2026-01-14T04:00:00.000-05:00', nextDayEnd: '2026-01-16T04:00:00.000-05:00' },
    { label: 'at the rollover', at: '2026-01-15T04:00:00.000-05:00', hour: 4, minuteOfDay: 240, dayNumber: 20468, dayKey: '2026-01-15', dayStart: '2026-01-15T04:00:00.000-05:00', nextDayEnd: '2026-01-17T04:00:00.000-05:00' },
    { label: 'noon before the spring-forward day', at: '2026-03-07T12:00:00.000-05:00', hour: 12, minuteOfDay: 720, dayNumber: 20519, dayKey: '2026-03-07', dayStart: '2026-03-07T04:00:00.000-05:00', nextDayEnd: '2026-03-09T04:00:00.000-04:00' },
    { label: 'last instant before the skipped hour', at: '2026-03-08T01:59:59.999-05:00', hour: 1.9833333333333334, minuteOfDay: 119, dayNumber: 20520, dayKey: '2026-03-07', dayStart: '2026-03-07T04:00:00.000-05:00', nextDayEnd: '2026-03-09T04:00:00.000-04:00' },
    { label: 'first instant after the skipped hour', at: '2026-03-08T03:00:00.000-04:00', hour: 3, minuteOfDay: 180, dayNumber: 20520, dayKey: '2026-03-07', dayStart: '2026-03-07T04:00:00.000-05:00', nextDayEnd: '2026-03-09T04:00:00.000-04:00' },
    { label: 'the instant a skipped 02:30 resolves to', at: '2026-03-08T03:30:00.000-04:00', hour: 3.5, minuteOfDay: 210, dayNumber: 20520, dayKey: '2026-03-07', dayStart: '2026-03-07T04:00:00.000-05:00', nextDayEnd: '2026-03-09T04:00:00.000-04:00' },
    { label: 'before the rollover on the spring-forward day', at: '2026-03-08T03:59:59.999-04:00', hour: 3.9833333333333334, minuteOfDay: 239, dayNumber: 20520, dayKey: '2026-03-07', dayStart: '2026-03-07T04:00:00.000-05:00', nextDayEnd: '2026-03-09T04:00:00.000-04:00' },
    { label: 'at the rollover on the spring-forward day', at: '2026-03-08T04:00:00.000-04:00', hour: 4, minuteOfDay: 240, dayNumber: 20520, dayKey: '2026-03-08', dayStart: '2026-03-08T04:00:00.000-04:00', nextDayEnd: '2026-03-10T04:00:00.000-04:00' },
    { label: 'in the first hour after the rollover on the spring-forward day', at: '2026-03-08T04:30:00.000-04:00', hour: 4.5, minuteOfDay: 270, dayNumber: 20520, dayKey: '2026-03-08', dayStart: '2026-03-08T04:00:00.000-04:00', nextDayEnd: '2026-03-10T04:00:00.000-04:00' },
    { label: 'noon before the fall-back day', at: '2026-10-31T12:00:00.000-04:00', hour: 12, minuteOfDay: 720, dayNumber: 20757, dayKey: '2026-10-31', dayStart: '2026-10-31T04:00:00.000-04:00', nextDayEnd: '2026-11-02T04:00:00.000-05:00' },
    { label: 'first pass of the repeated hour', at: '2026-11-01T01:30:00.000-04:00', hour: 1.5, minuteOfDay: 90, dayNumber: 20758, dayKey: '2026-10-31', dayStart: '2026-10-31T04:00:00.000-04:00', nextDayEnd: '2026-11-02T04:00:00.000-05:00' },
    { label: 'second pass of the repeated hour', at: '2026-11-01T01:30:00.000-05:00', hour: 1.5, minuteOfDay: 90, dayNumber: 20758, dayKey: '2026-10-31', dayStart: '2026-10-31T04:00:00.000-04:00', nextDayEnd: '2026-11-02T04:00:00.000-05:00' },
    { label: 'before the rollover on the fall-back day', at: '2026-11-01T03:59:59.999-05:00', hour: 3.9833333333333334, minuteOfDay: 239, dayNumber: 20758, dayKey: '2026-10-31', dayStart: '2026-10-31T04:00:00.000-04:00', nextDayEnd: '2026-11-02T04:00:00.000-05:00' },
    { label: 'at the rollover on the fall-back day', at: '2026-11-01T04:00:00.000-05:00', hour: 4, minuteOfDay: 240, dayNumber: 20758, dayKey: '2026-11-01', dayStart: '2026-11-01T04:00:00.000-05:00', nextDayEnd: '2026-11-03T04:00:00.000-05:00' },
  ],
  'Australia/Lord_Howe': [
    { label: 'before the rollover', at: '2026-01-15T03:59:59.999+11:00', hour: 3.9833333333333334, minuteOfDay: 239, dayNumber: 20468, dayKey: '2026-01-14', dayStart: '2026-01-14T04:00:00.000+11:00', nextDayEnd: '2026-01-16T04:00:00.000+11:00' },
    { label: 'at the rollover', at: '2026-01-15T04:00:00.000+11:00', hour: 4, minuteOfDay: 240, dayNumber: 20468, dayKey: '2026-01-15', dayStart: '2026-01-15T04:00:00.000+11:00', nextDayEnd: '2026-01-17T04:00:00.000+11:00' },
    { label: 'noon before the fall-back day', at: '2026-04-04T12:00:00.000+11:00', hour: 12, minuteOfDay: 720, dayNumber: 20547, dayKey: '2026-04-04', dayStart: '2026-04-04T04:00:00.000+11:00', nextDayEnd: '2026-04-06T04:00:00.000+10:30' },
    { label: 'first pass of the repeated half hour', at: '2026-04-05T01:45:00.000+11:00', hour: 1.75, minuteOfDay: 105, dayNumber: 20548, dayKey: '2026-04-04', dayStart: '2026-04-04T04:00:00.000+11:00', nextDayEnd: '2026-04-06T04:00:00.000+10:30' },
    { label: 'second pass of the repeated half hour', at: '2026-04-05T01:45:00.000+10:30', hour: 1.75, minuteOfDay: 105, dayNumber: 20548, dayKey: '2026-04-04', dayStart: '2026-04-04T04:00:00.000+11:00', nextDayEnd: '2026-04-06T04:00:00.000+10:30' },
    { label: 'noon before the spring-forward day', at: '2026-10-03T12:00:00.000+10:30', hour: 12, minuteOfDay: 720, dayNumber: 20729, dayKey: '2026-10-03', dayStart: '2026-10-03T04:00:00.000+10:30', nextDayEnd: '2026-10-05T04:00:00.000+11:00' },
    { label: 'last instant before the skipped half hour', at: '2026-10-04T01:59:59.999+10:30', hour: 1.9833333333333334, minuteOfDay: 119, dayNumber: 20730, dayKey: '2026-10-03', dayStart: '2026-10-03T04:00:00.000+10:30', nextDayEnd: '2026-10-05T04:00:00.000+11:00' },
    { label: 'first instant after the skipped half hour', at: '2026-10-04T02:30:00.000+11:00', hour: 2.5, minuteOfDay: 150, dayNumber: 20730, dayKey: '2026-10-03', dayStart: '2026-10-03T04:00:00.000+10:30', nextDayEnd: '2026-10-05T04:00:00.000+11:00' },
    { label: 'before the rollover on the spring-forward day', at: '2026-10-04T03:59:59.999+11:00', hour: 3.9833333333333334, minuteOfDay: 239, dayNumber: 20730, dayKey: '2026-10-03', dayStart: '2026-10-03T04:00:00.000+10:30', nextDayEnd: '2026-10-05T04:00:00.000+11:00' },
    { label: 'at the rollover on the spring-forward day', at: '2026-10-04T04:00:00.000+11:00', hour: 4, minuteOfDay: 240, dayNumber: 20730, dayKey: '2026-10-04', dayStart: '2026-10-04T04:00:00.000+11:00', nextDayEnd: '2026-10-06T04:00:00.000+11:00' },
    { label: 'in the first hour after the rollover on the spring-forward day', at: '2026-10-04T04:30:00.000+11:00', hour: 4.5, minuteOfDay: 270, dayNumber: 20730, dayKey: '2026-10-04', dayStart: '2026-10-04T04:00:00.000+11:00', nextDayEnd: '2026-10-06T04:00:00.000+11:00' },
  ],
  'America/Nuuk': [
    { label: 'before the rollover', at: '2026-01-15T03:59:59.999-02:00', hour: 3.9833333333333334, minuteOfDay: 239, dayNumber: 20468, dayKey: '2026-01-14', dayStart: '2026-01-14T04:00:00.000-02:00', nextDayEnd: '2026-01-16T04:00:00.000-02:00' },
    { label: 'at the rollover', at: '2026-01-15T04:00:00.000-02:00', hour: 4, minuteOfDay: 240, dayNumber: 20468, dayKey: '2026-01-15', dayStart: '2026-01-15T04:00:00.000-02:00', nextDayEnd: '2026-01-17T04:00:00.000-02:00' },
    // Two days on is 23:30 on 28 March, inside the skipped hour; the next day still ends at 04:00 on 28 March.
    { label: 'two days before the skipped hour, at 23:30', at: '2026-03-26T23:30:00.000-02:00', hour: 23.5, minuteOfDay: 1410, dayNumber: 20538, dayKey: '2026-03-26', dayStart: '2026-03-26T04:00:00.000-02:00', nextDayEnd: '2026-03-28T04:00:00.000-02:00' },
    { label: 'last instant before the skipped hour', at: '2026-03-28T22:59:59.999-02:00', hour: 22.983333333333334, minuteOfDay: 1379, dayNumber: 20540, dayKey: '2026-03-28', dayStart: '2026-03-28T04:00:00.000-02:00', nextDayEnd: '2026-03-30T04:00:00.000-01:00' },
    { label: 'first instant after the skipped hour', at: '2026-03-29T00:00:00.000-01:00', hour: 0, minuteOfDay: 0, dayNumber: 20541, dayKey: '2026-03-28', dayStart: '2026-03-28T04:00:00.000-02:00', nextDayEnd: '2026-03-30T04:00:00.000-01:00' },
    { label: 'at the rollover on the spring-forward day', at: '2026-03-29T04:00:00.000-01:00', hour: 4, minuteOfDay: 240, dayNumber: 20541, dayKey: '2026-03-29', dayStart: '2026-03-29T04:00:00.000-01:00', nextDayEnd: '2026-03-31T04:00:00.000-01:00' },
    { label: 'in the first hour after the rollover on the spring-forward day', at: '2026-03-29T04:30:00.000-01:00', hour: 4.5, minuteOfDay: 270, dayNumber: 20541, dayKey: '2026-03-29', dayStart: '2026-03-29T04:00:00.000-01:00', nextDayEnd: '2026-03-31T04:00:00.000-01:00' },
    { label: 'first pass of the repeated hour', at: '2026-10-24T23:30:00.000-01:00', hour: 23.5, minuteOfDay: 1410, dayNumber: 20750, dayKey: '2026-10-24', dayStart: '2026-10-24T04:00:00.000-01:00', nextDayEnd: '2026-10-26T04:00:00.000-02:00' },
    { label: 'second pass of the repeated hour', at: '2026-10-24T23:30:00.000-02:00', hour: 23.5, minuteOfDay: 1410, dayNumber: 20750, dayKey: '2026-10-24', dayStart: '2026-10-24T04:00:00.000-01:00', nextDayEnd: '2026-10-26T04:00:00.000-02:00' },
  ],
}

// Node applies a change of `process.env.TZ` at run time, so each case sets its zone and the hook puts the old one back.
const machineZone = process.env.TZ

afterEach(() => {
  if (machineZone === undefined)
    delete process.env.TZ
  else
    process.env.TZ = machineZone
})

describe.each(Object.entries(pins))('the local calendar in %s', (zone, zonePins) => {
  it.each(zonePins)('$label', (pin) => {
    process.env.TZ = zone
    const ms = Date.parse(pin.at)

    expect(localHourOf(ms)).toBe(pin.hour)
    expect(localMinuteOfDay(ms)).toBe(pin.minuteOfDay)
    expect(localDayNumber(ms)).toBe(pin.dayNumber)
    expect(localLogicalDayKey(ms)).toBe(pin.dayKey)
    expect(localLogicalDayStart(ms)).toBe(Date.parse(pin.dayStart))
    expect(nextLogicalDayEnd(ms)).toBe(Date.parse(pin.nextDayEnd))

    const context = characterStateContext(ms)
    expect(context.nowMs).toBe(ms)
    expect(context.logicalDayKeyOf(ms)).toBe(pin.dayKey)
    expect(context.logicalDayStartOf(ms)).toBe(Date.parse(pin.dayStart))
  })
})
