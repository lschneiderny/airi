import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import * as v from 'valibot'

import { PairwiseServer } from './server'

describe('pairwiseServer media', () => {
  let server: PairwiseServer<{ id: string }, { pairId: string }> | undefined
  let dir: string | undefined
  afterEach(async () => {
    await server?.close()
    if (dir)
      await rm(dir, { recursive: true, force: true })
  })

  async function serve() {
    dir = await mkdtemp(join(tmpdir(), 'pairwise-media-'))
    const clip = join(dir, 'clip.mp4')
    await writeFile(clip, Uint8Array.from({ length: 100 }, (_, i) => i))
    server = new PairwiseServer({
      pairs: [{ id: 'p1' }],
      page: '',
      state: {},
      view: pair => pair,
      input: v.strictObject({ pairId: v.string() }),
      record: pair => pair,
      out: () => join(dir!, 'out.jsonl'),
      reveal: () => null,
      media: (_, name) => name === 'left' ? clip : undefined,
    })
    return server.listen()
  }

  it('serves a queued pair\'s file whole or by byte range, so a video can seek', async () => {
    const url = await serve()
    const whole = await fetch(`${url}media/p1/left`)
    expect(whole.status).toBe(200)
    expect(whole.headers.get('content-type')).toBe('video/mp4')
    expect((await whole.arrayBuffer()).byteLength).toBe(100)

    const part = await fetch(`${url}media/p1/left`, { headers: { Range: 'bytes=10-19' } })
    expect(part.status).toBe(206)
    expect(part.headers.get('content-range')).toBe('bytes 10-19/100')
    expect([...new Uint8Array(await part.arrayBuffer())]).toEqual([10, 11, 12, 13, 14, 15, 16, 17, 18, 19])

    const tail = await fetch(`${url}media/p1/left`, { headers: { Range: 'bytes=-5' } })
    expect([...new Uint8Array(await tail.arrayBuffer())]).toEqual([95, 96, 97, 98, 99])
  })

  it('serves nothing for an unknown name or a pair that is not queued', async () => {
    const url = await serve()
    expect((await fetch(`${url}media/p1/right`)).status).toBe(404)
    expect((await fetch(`${url}media/p2/left`)).status).toBe(404)
  })
})
