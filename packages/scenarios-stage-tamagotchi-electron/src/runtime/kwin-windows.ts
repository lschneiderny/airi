import { execFile } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

import { assertQaScriptDisplay } from '../../../../scripts/dev-tools/qa-display-guard'

const kwinPointerHelper = fileURLToPath(new URL('../../../qa-tools/scripts/linux/kwin-pointer.py', import.meta.url))

export interface KwinWindow {
  minimized: boolean
  client: { x: number, y: number, width: number, height: number }
}

export async function queryKwinWindows() {
  assertQaScriptDisplay()
  const { stdout } = await promisify(execFile)('python3', ['-I', kwinPointerHelper, 'query'], { timeout: 20_000 })
  const report = JSON.parse(stdout) as { windows: (KwinWindow & { pid: number })[] }
  return report.windows
}

/** Match the visible client by size because Wayland hides its screen position and stage windows have no distinct titles. */
export function kwinWindowOrigin(windows: readonly KwinWindow[], page: { width: number, height: number }): { x: number, y: number } {
  const matches = windows.filter(window => !window.minimized
    && Math.abs(window.client.width - page.width) <= 1 && Math.abs(window.client.height - page.height) <= 1)
  if (matches.length !== 1)
    throw new Error(`${matches.length} KWin windows have the page's ${page.width}x${page.height} client size (${windows.map(window => `${window.client.width}x${window.client.height}`).join(', ')}). Expected exactly one.`)
  return { x: matches[0].client.x, y: matches[0].client.y }
}
