import type { RenderTools } from './render-tools'

import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { parseBlenderProbe, setupBlender } from './render-tools'
import { setupCubism } from './setup'

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0))
    rmSync(root, { recursive: true, force: true })
})

describe('setupCubism', () => {
  it('downloads a missing app copy, skips a present copy, and replaces them with force', async () => {
    const root = mkdtempSync(join(tmpdir(), 'qa-setup-'))
    roots.push(root)
    const downloads: string[] = []
    const download = async (appRoot: string) => {
      downloads.push(appRoot)
      const core = join(appRoot, 'public/assets/js/CubismSdkForWeb-5-r.3/Core/live2dcubismcore.min.js')
      const cache = join(appRoot, '.cache/assets/js/CubismSdkForWeb-5-r.3')
      expect(existsSync(core)).toBe(false)
      expect(existsSync(cache)).toBe(false)
      mkdirSync(dirname(core), { recursive: true })
      mkdirSync(cache, { recursive: true })
      writeFileSync(core, `download ${downloads.length}`)
    }

    expect(await setupCubism(root, false, download)).toEqual([
      'downloaded apps/stage-tamagotchi',
    ])
    expect(existsSync(join(root, 'apps/stage-tamagotchi/public/assets/js/CubismSdkForWeb-5-r.3/Core/live2dcubismcore.min.js'))).toBe(true)
    expect(await setupCubism(root, false, download)).toEqual([
      'skip apps/stage-tamagotchi: Cubism Core already exists',
    ])
    expect(downloads).toHaveLength(1)
    await setupCubism(root, true, download)
    expect(downloads).toEqual([
      join(root, 'apps/stage-tamagotchi'),
      join(root, 'apps/stage-tamagotchi'),
    ])
  })
})

describe('setupBlender', () => {
  const tools = (blender: RenderTools['blender']): RenderTools => ({ blender, ffmpeg: { h264: 'libopenh264' } })

  it('skips the install when MMD Tools already loads', async () => {
    const install = vi.fn(async () => {})
    expect(await setupBlender(async () => tools({ version: '5.3.0', mmdTools: true }), install)).toBe('skip: MMD Tools already loads in Blender 5.3.0')
    expect(install).not.toHaveBeenCalled()
  })

  it('installs MMD Tools and reports success only when it then loads', async () => {
    const loads = [false, true]
    const probe = async () => tools({ version: '5.3.0', mmdTools: loads.shift() ?? false })
    expect(await setupBlender(probe, async () => {})).toBe('installed MMD Tools for Blender 5.3.0')
    await expect(setupBlender(async () => tools({ version: '5.3.0', mmdTools: false }), async () => {})).rejects.toThrow('still does not load in Blender 5.3.0')
  })

  it('reads an LTS version, whose version string holds a space', () => {
    expect(parseBlenderProbe('Blender 4.5.0 LTS\nAIRI_RENDER_TOOLS blender=4.5.0 LTS mmd_tools=no\n')).toEqual({ version: '4.5.0 LTS', mmdTools: false })
    expect(parseBlenderProbe('Blender quit\n')).toBeNull()
  })

  it('refuses when blender is not on PATH', async () => {
    await expect(setupBlender(async () => tools(null), async () => {})).rejects.toThrow('blender is not on PATH')
  })
})
