import process from 'node:process'

import { basename } from 'node:path'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

import { fitWalkHead } from '../cli/walk-head'
import { readManifest } from '../reference/manifest'
import { readWalkHeadBands, WALK_HEAD_KEYS, walkHeadBands } from './walk-head'

const manifestPath = fileURLToPath(new URL('../../../fixtures/motion3d/realism-clips.json', import.meta.url))
const mocapDir = process.env.AIRI_QA_MOCAP_DIR

describe('the committed walk head bands', () => {
  it('are the P5 and P95 of the listed styles, one style for each walk clip of the realism manifest', async () => {
    const committed = readWalkHeadBands()
    const manifest = await readManifest(manifestPath)
    const walks = manifest.clips.filter(clip => clip.class === 'walk')
    expect(committed.styles.map(style => style.clip)).toEqual(walks.map(clip => `${clip.dataset}:${basename(clip.file, '.bvh')}`))
    expect(committed.bands).toEqual(walkHeadBands(committed.styles))
  })

  it.runIf(mocapDir)('are what the capture walks read', async () => {
    const committed = readWalkHeadBands()
    const rebuilt = await fitWalkHead(mocapDir ?? '', await readManifest(manifestPath), new AbortController().signal)
    expect(rebuilt.styles.map(style => style.clip)).toEqual(committed.styles.map(style => style.clip))
    for (const [i, style] of rebuilt.styles.entries()) {
      expect(style.strides, style.clip).toBe(committed.styles[i].strides)
      for (const key of WALK_HEAD_KEYS)
        expect(style.values[key], `${style.clip} ${key}`).toBeCloseTo(committed.styles[i].values[key], 9)
    }
  }, 300000)
})
