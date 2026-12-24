import { Buffer } from 'node:buffer'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { addExistingArtifacts, captureFailureEvidence } from './run-evidence'

let dir: string

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'qa-run-evidence-'))
})

afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

/** A stage that answers `Page.captureScreenshot` with `reply` and records each call's timeout. */
function stageReplying(reply: () => Record<string, unknown>) {
  const calls: { method: string, timeoutMs?: number }[] = []
  return {
    calls,
    stage: {
      send: async (method: string, _params?: Record<string, unknown>, timeoutMs?: number) => {
        calls.push({ method, timeoutMs })
        return reply()
      },
    },
  }
}

const png = () => ({ result: { data: Buffer.from('png').toString('base64') } })

describe('captureFailureEvidence', () => {
  it('captures the stage with a 5 s timeout', async () => {
    const { stage, calls } = stageReplying(png)
    const path = join(dir, 'stage.png')

    await expect(captureFailureEvidence({ stage }, path, new AbortController().signal)).resolves.toEqual({ screenshot: path })

    expect(calls).toEqual([{ method: 'Page.captureScreenshot', timeoutMs: 5_000 }])
    expect(readFileSync(path, 'utf8')).toBe('png')
  })

  it('skips the capture without a stage', async () => {
    await expect(captureFailureEvidence({ stage: undefined }, join(dir, 'stage.png'), new AbortController().signal)).resolves.toEqual({ screenshot: null })
  })

  it('skips the capture once the run was interrupted', async () => {
    const { stage, calls } = stageReplying(png)
    const controller = new AbortController()
    controller.abort()

    await expect(captureFailureEvidence({ stage }, join(dir, 'stage.png'), controller.signal)).resolves.toEqual({ screenshot: null })

    expect(calls).toEqual([])
  })

  it('returns a capture error instead of throwing it', async () => {
    const { stage } = stageReplying(() => ({ result: {} }))
    const path = join(dir, 'stage.png')

    await expect(captureFailureEvidence({ stage }, path, new AbortController().signal)).resolves.toEqual({ screenshot: null, captureError: 'Page.captureScreenshot returned no image data' })

    expect(existsSync(path)).toBe(false)
  })
})

describe('addExistingArtifacts', () => {
  it('adds only the files that exist, a .png as a screenshot and the rest as diagnostics', () => {
    writeFileSync(join(dir, 'summary.json'), '{}\n')
    writeFileSync(join(dir, 'stage.png'), 'png')
    const added: [string, string][] = []
    const run = {
      path: (name: string) => join(dir, name),
      addArtifact: (name: string, kind: string) => {
        added.push([name, kind])
        return { path: name, kind, sha256: '' }
      },
    }

    addExistingArtifacts(run, ['summary.json', 'errors.json', 'stage.png', 'app.log'])

    expect(added).toEqual([['summary.json', 'diagnostics'], ['stage.png', 'screenshot']])
  })
})
