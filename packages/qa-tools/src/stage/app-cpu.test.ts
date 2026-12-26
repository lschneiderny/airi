import { CdpClient, waitForRemoteDebug } from '@proj-airi/scenarios-stage-tamagotchi-electron/runtime/remote-debug'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { connectAppCpu } from './app-cpu'

vi.mock('@proj-airi/scenarios-stage-tamagotchi-electron/runtime/remote-debug', () => ({
  CdpClient: { connect: vi.fn() },
  waitForRemoteDebug: vi.fn(),
}))

/** Connects a reader to an app that answers each `SystemInfo.getProcessInfo` with the next of `results`. */
async function connectTo(...results: unknown[]) {
  const send = vi.fn()
  for (const [index, result] of results.entries())
    send.mockResolvedValueOnce({ id: index + 1, result })
  vi.mocked(CdpClient.connect).mockResolvedValue({ send, close: vi.fn() } as unknown as CdpClient)
  return await connectAppCpu(9222)
}

describe('connectAppCpu', () => {
  beforeEach(() => {
    vi.mocked(waitForRemoteDebug).mockResolvedValue('ws://127.0.0.1:9222/devtools/browser/example')
  })

  it('keeps the growth of the surviving processes when a helper exits between two reads', async () => {
    const reader = await connectTo(
      { processInfo: [{ type: 'renderer', id: 2, cpuTime: 10 }, { type: 'utility', id: 3, cpuTime: 30 }] },
      { processInfo: [{ type: 'renderer', id: 2, cpuTime: 13 }] },
    )

    const before = await reader.readSeconds()
    const after = await reader.readSeconds()

    expect(before).toBe(40)
    expect(after - before).toBe(3)
  })

  it('adds the whole counter of a process that starts between two reads', async () => {
    const reader = await connectTo(
      { processInfo: [{ type: 'browser', id: 1, cpuTime: 5 }] },
      { processInfo: [{ type: 'browser', id: 1, cpuTime: 6 }, { type: 'renderer', id: 2, cpuTime: 2 }] },
    )

    const before = await reader.readSeconds()
    const after = await reader.readSeconds()

    expect(after - before).toBe(3)
  })

  it('throws on a response without process info', async () => {
    const reader = await connectTo({})

    await expect(reader.readSeconds()).rejects.toThrow()
  })
})
