import type { ReviewPair, ReviewSide } from './pair'

import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { findPairs, JUDGMENTS_FILE, outcomeOf, PAIR_FILE, REVIEW_DIRECTORY } from './pair'

describe('outcomeOf', () => {
  it('credits the run that was on the chosen side', () => {
    expect(outcomeOf('left', 'tip')).toBe('tip-better')
    expect(outcomeOf('right', 'tip')).toBe('base-better')
    expect(outcomeOf('left', 'base')).toBe('base-better')
    expect(outcomeOf('right', 'base')).toBe('tip-better')
  })

  it('keeps verdicts that name no side', () => {
    expect(outcomeOf('same', 'base')).toBe('same')
    expect(outcomeOf('both-wrong', 'tip')).toBe('both-wrong')
  })
})

describe('findPairs', () => {
  let store: string | undefined
  afterEach(async () => {
    if (store)
      await rm(store, { recursive: true, force: true })
  })

  const side = (clip: string): ReviewSide => ({ commit: null, dirty: null, run: '/home/user/run', clip, vmd: `${clip}.vmd`, realism: null })
  const pair = (id: string, createdAt: string): ReviewPair => ({
    schema: 'airi.motion-review-pair/v1',
    id,
    createdAt,
    subject: 'Arms swing less',
    scenario: 'speak',
    seed: 1,
    rig: { id: 'qa-1', sha256: 'abc' },
    window: { from: 2, to: 22 },
    render: { blender: '5.3.0', fps: 30, physics: true, notes: '' },
    base: side('base.mp4'),
    tip: side('tip.mp4'),
  })

  async function writePair(dir: string, value: ReviewPair, judgments = '') {
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, PAIR_FILE), JSON.stringify(value))
    if (judgments)
      await writeFile(join(dir, JUDGMENTS_FILE), judgments)
  }

  /** A QA store with pairs from two machines; the later pair is judged. */
  async function makeStore() {
    store = await mkdtemp(join(tmpdir(), 'motion-review-'))
    const linux = join(store, 'linux', 'main', REVIEW_DIRECTORY)
    const mac = join(store, 'mac', 'main', REVIEW_DIRECTORY)
    await writePair(join(linux, 'b'), pair('b', '2026-01-02T00:00:00.000Z'), '{"verdict":"same"}\n')
    await writePair(join(mac, 'a'), pair('a', '2026-01-01T00:00:00.000Z'))
    await mkdir(join(store, 'linux', 'main', 'unrelated-run'), { recursive: true })
    return { store, linux, mac }
  }

  it('finds every machine\'s pairs under a store root, oldest first, with whether each is judged', async () => {
    const { store } = await makeStore()
    const found = await findPairs([store])
    expect(found.map(({ pair, judged }) => [pair.id, judged])).toEqual([['a', false], ['b', true]])
  })

  it('accepts a motion-review directory or a single pair directory', async () => {
    const { linux, mac } = await makeStore()
    expect((await findPairs([linux])).map(({ pair }) => pair.id)).toEqual(['b'])
    expect((await findPairs([join(mac, 'a')])).map(({ dir }) => dir)).toEqual([join(mac, 'a')])
  })

  it('lists a pair once when roots overlap', async () => {
    const { store, mac } = await makeStore()
    expect(await findPairs([store, mac])).toHaveLength(2)
  })
})
