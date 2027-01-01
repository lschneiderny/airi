import process from 'node:process'

import { execFileSync } from 'node:child_process'
import { readdirSync } from 'node:fs'
import { dirname } from 'node:path'

import { processAlive } from '../../../../scripts/dev-tools/lib/processes'
import { qaDisplayPaths } from '../../../../scripts/dev-tools/qa-display-guard'
import { AppSession } from '../session/scripted-app'

/**
 * The QA display a server process uses on Linux when it was not itself started inside one. Each server gets its own,
 * so a second server (another worktree or client) that fails to start or stops never takes down the first one's.
 */
export function mcpDisplayName(pid: number): string {
  return `mcp-${pid}`
}

/** The server pid an `mcpDisplayName` holds, or null for any other display name. */
function mcpDisplayPid(name: string): number | null {
  const match = /^mcp-(\d+)$/.exec(name)
  return match ? Number(match[1]) : null
}

/** The answer to `McpSession.widgetReaction`: the reaction text, or `fallback` when she gave none, or no response at all. */
export type WidgetReactionResult = { text: string | null, fallback: boolean, elapsedMs: number } | { timedOut: true, elapsedMs: number }

export class McpSession extends AppSession {
  protected override prepareLaunch() {
    if (process.platform !== 'linux' || process.env.AIRI_QA_DISPLAY)
      return { tool: 'mcp' }

    this.reapDeadServerDisplays()
    const display = mcpDisplayName(process.pid)
    try {
      return { tool: 'mcp', baseEnv: this.displayEnv(display), releaseDisplay: () => this.displayDown(display) }
    }
    catch (error) {
      // The display can start even when reading its environment fails.
      try {
        this.displayDown(display)
      }
      catch {}
      throw error
    }
  }

  private displayEnv(display: string): NodeJS.ProcessEnv {
    const output = execFileSync('pnpm', ['--silent', '--dir', this.repoRoot, 'qa:display', 'run', '--name', display, '--', 'node', '-p', 'JSON.stringify(process.env)'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 60_000 })
    return JSON.parse(output.trim().split('\n').at(-1) ?? '{}') as NodeJS.ProcessEnv
  }

  private displayDown(display: string): void {
    execFileSync('pnpm', ['--silent', '--dir', this.repoRoot, 'qa:display', 'down', '--name', display], { stdio: 'ignore', timeout: 60_000 })
  }

  /**
   * Stops the displays that crashed servers left running: each `mcp-<pid>` session whose pid no live process holds.
   * A live server's display is never stopped. A pid that another process has taken since keeps its display until that
   * process exits. Best effort: a display that does not stop stays for the next start.
   */
  private reapDeadServerDisplays(): void {
    const runtimeDir = process.env.XDG_RUNTIME_DIR
    if (!runtimeDir)
      return
    let names: string[]
    try {
      names = readdirSync(dirname(qaDisplayPaths(mcpDisplayName(process.pid), runtimeDir).dir))
    }
    catch {
      return
    }
    for (const name of names) {
      const pid = mcpDisplayPid(name)
      if (pid === null || pid === process.pid || processAlive(pid))
        continue
      try {
        this.displayDown(name)
      }
      catch {}
    }
  }

  async state(): Promise<unknown> {
    return await this.bridge.call('state', undefined, 30_000)
  }

  async events(sinceSeq?: number): Promise<unknown> {
    return await this.bridge.call('events', sinceSeq === undefined ? {} : { sinceSeq }, 30_000)
  }

  /** Runs devtools "Evaluate now" in the leader window: one forced gate tick, answered with its decision or skip reason. */
  async evaluateVoice(): Promise<unknown> {
    return await this.bridge.call('voiceEvaluate', undefined, 30_000)
  }

  /**
   * Posts one widget reaction request on the `airi-spark-notify-bridge` channel from a fresh channel object in the
   * stage window, as a widget window would, and awaits the `response` addressed to it. The leader's own channel
   * object is a different instance, so it receives the request even when the stage window is the leader. The fallback
   * text is empty, so an empty reaction means she declined, no mind was connected, or the deadline passed.
   */
  async widgetReaction(options: { headline: string, note?: string, timeoutMs?: number }): Promise<WidgetReactionResult> {
    const timeoutMs = options.timeoutMs ?? 45_000
    const payload = { headline: options.headline, fallbackResponseText: '', ...(options.note !== undefined && { note: options.note }) }
    return await this.stage.evaluate<WidgetReactionResult>(`new Promise((resolve) => {
      const channel = new BroadcastChannel('airi-spark-notify-bridge')
      const requestId = 'qa-' + crypto.randomUUID()
      const fromInstanceId = 'qa-widget-' + crypto.randomUUID()
      const startedAt = performance.now()
      const finish = (result) => { clearTimeout(timer); channel.close(); resolve({ ...result, elapsedMs: Math.round(performance.now() - startedAt) }) }
      const timer = setTimeout(() => finish({ timedOut: true }), ${timeoutMs})
      channel.onmessage = ({ data }) => {
        if (data?.type !== 'response' || data.toInstanceId !== fromInstanceId || data.requestId !== requestId)
          return
        finish({ text: data.reaction || null, fallback: !data.reaction })
      }
      channel.postMessage({ type: 'request', requestId, fromInstanceId, payload: ${JSON.stringify(payload)} })
    })`, timeoutMs + 10_000)
  }
}
