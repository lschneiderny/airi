import { CdpClient, waitForRemoteDebug } from '@proj-airi/scenarios-stage-tamagotchi-electron/runtime/remote-debug'

import * as v from 'valibot'

const processInfoResponse = v.object({
  result: v.object({ processInfo: v.array(v.object({ id: v.number(), cpuTime: v.number() })) }),
})

/** An open connection that reads the cumulative CPU seconds of an app's own processes. */
export interface AppCpuReader {
  /**
   * CPU seconds of every process seen so far. The value never falls: a process that exits keeps what it had added,
   * and only the time it used after the last read is missed.
   */
  readSeconds: () => Promise<number>
  close: () => void
}

/**
 * Connects to the browser target of the app behind a CDP port and reads the cumulative CPU seconds of all of its
 * processes (browser, renderers, GPU, utilities) through `SystemInfo.getProcessInfo`. It sees only the app's own
 * processes, never the host's process table.
 */
export async function connectAppCpu(port: number): Promise<AppCpuReader> {
  const client = await CdpClient.connect(await waitForRemoteDebug(port))
  const lastCpuTimes = new Map<number, number>()
  let totalSeconds = 0
  return {
    readSeconds: async () => {
      const { processInfo } = v.parse(processInfoResponse, await client.send('SystemInfo.getProcessInfo')).result
      for (const { id, cpuTime } of processInfo) {
        totalSeconds += Math.max(0, cpuTime - (lastCpuTimes.get(id) ?? 0))
        lastCpuTimes.set(id, cpuTime)
      }
      return totalSeconds
    },
    close: () => client.close(),
  }
}
