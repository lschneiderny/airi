import type { HostLoad } from './wait'

import { describe, expect, it } from 'vitest'

import { formatHostLoad, logHostWait, sampleHost, waitForHostQuiet } from './wait'

const calm: HostLoad = { load1: 1, cores: 8, externalCpuPct: 5, psiCpuSomeAvg10: 0.5 }
const busy: HostLoad = { load1: 7, cores: 8, externalCpuPct: 60, psiCpuSomeAvg10: 25 }

/** Replays host readings in order, one per sample, on a clock that the injected sleep advances. */
function replay(readings: HostLoad[]) {
  let clock = 0
  let samples = 0
  return {
    sample: async () => readings[Math.min(samples++, readings.length - 1)],
    now: () => clock,
    sleep: async (ms: number) => {
      clock += ms
    },
    samples: () => samples,
  }
}

describe('waitForHostQuiet', () => {
  it('is quiet after one sample on a calm host', async () => {
    const host = replay([calm])

    expect(await waitForHostQuiet({ ...host, waitSeconds: 60 })).toEqual({ quiet: true, waitedSeconds: 0, sample: calm })
    expect(host.samples()).toBe(1)
  })

  it('refuses at once without a wait', async () => {
    const host = replay([busy])

    expect(await waitForHostQuiet({ ...host, waitSeconds: 0 })).toEqual({ quiet: false, waitedSeconds: 0, sample: busy })
    expect(host.samples()).toBe(1)
  })

  it('waits until the host calms down, within the wait', async () => {
    const host = replay([busy, busy, calm])

    expect(await waitForHostQuiet({ ...host, waitSeconds: 60, pollMs: 2_000 })).toEqual({ quiet: true, waitedSeconds: 4, sample: calm })
  })

  it('gives up after the wait with the last reading', async () => {
    const host = replay([busy])

    expect(await waitForHostQuiet({ ...host, waitSeconds: 5, pollMs: 2_000 })).toEqual({ quiet: false, waitedSeconds: 5, sample: busy })
  })

  it('counts a host busy on load alone, without PSI', async () => {
    const host = replay([{ load1: 6, cores: 8, externalCpuPct: 0, psiCpuSomeAvg10: null }])

    expect((await waitForHostQuiet({ ...host, waitSeconds: 0 })).quiet).toBe(false)
  })
})

describe('logHostWait', () => {
  it('logs the wait when it starts and once a minute, with the reading and the time left', async () => {
    const lines: string[] = []

    await waitForHostQuiet({ ...replay([busy]), waitSeconds: 150, pollMs: 2_000, onBusy: logHostWait('to launch window pair 1', 150, line => lines.push(line)) })

    expect(lines).toHaveLength(3)
    expect(lines[0]).toBe('waiting for a calm host to launch window pair 1: load 7.00 on 8 cores, CPU PSI some avg10 25.0, machine CPU 60% busy; 150 s left')
    expect(lines[1]).toContain('; 90 s left')
    expect(lines[2]).toContain('; 30 s left')
  })

  it('logs nothing on a calm host', async () => {
    const lines: string[] = []

    await waitForHostQuiet({ ...replay([calm]), waitSeconds: 150, onBusy: logHostWait('to capture', 150, line => lines.push(line)) })

    expect(lines).toEqual([])
  })
})

describe('sampleHost', () => {
  it('leaves the named app\'s own CPU out of the machine\'s busy share', async () => {
    // Far more CPU than the machine has, so the remainder clamps to zero whatever else runs.
    const reads = [0, 10_000]
    const sample = await sampleHost({ intervalMs: 50, appCpuSeconds: async () => reads.shift()! })

    expect(sample.externalCpuPct).toBe(0)
    expect(sample.appCpuPct).toBeGreaterThan(100)
  })

  it('ends early over the time that did pass, and still rejects on its signal', async () => {
    const reads = [0, 10_000]
    const sample = await sampleHost({ intervalMs: 60_000, endEarly: AbortSignal.timeout(50), appCpuSeconds: async () => reads.shift()! })

    // 10,000 CPU seconds over the whole minute would be 16,667% of one core; over the time that passed they are far more.
    expect(sample.appCpuPct! * sample.cores).toBeGreaterThan(100_000)
    await expect(sampleHost({ intervalMs: 60_000, endEarly: new AbortController().signal, signal: AbortSignal.abort() })).rejects.toThrow('aborted')
  })

  it('names no app share when no app was named', async () => {
    expect(await sampleHost({ intervalMs: 10 })).not.toHaveProperty('appCpuPct')
  })
})

describe('formatHostLoad', () => {
  it('names the load, the CPU pressure and the machine CPU', () => {
    expect(formatHostLoad(busy)).toBe('load 7.00 on 8 cores, CPU PSI some avg10 25.0, machine CPU 60% busy')
    expect(formatHostLoad({ ...calm, psiCpuSomeAvg10: null })).toBe('load 1.00 on 8 cores, PSI unavailable, machine CPU 5% busy')
    expect(formatHostLoad({ ...calm, appCpuPct: 12.4 })).toBe('load 1.00 on 8 cores, CPU PSI some avg10 0.5, machine CPU 5% busy besides the app\'s 12%')
  })
})
