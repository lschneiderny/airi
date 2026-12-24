import type { ClipCodec } from './clip'

import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterAll, describe, expect, it } from 'vitest'

import { findClipEncoder, openRawFrameEncoder } from './encoder'

const dir = mkdtempSync(join(tmpdir(), 'lab-encoder-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

/**
 * A Node script given as `ffmpeg`. Each one kills itself after five seconds if nothing ended it, so a failing case ends
 * instead of leaving the encoder waiting on a process that never exits. A reader reads fd 0 directly, because
 * `process.stdin` can report the end of input without reading it. `process.exit` waits for a read of fd 0 that is in
 * progress, so the timeout sends SIGKILL.
 */
function standIn(name: string, body: string): string {
  const path = join(dir, name, 'ffmpeg')
  const script = `#!/usr/bin/env node
const fs = require('node:fs')
const out = process.argv.at(-1)
setTimeout(() => process.kill(process.pid, 'SIGKILL'), 5000)
${body}
`
  mkdirSync(join(dir, name))
  writeFileSync(path, script)
  chmodSync(path, 0o755)
  return path
}

const codec: ClipCodec = { encoder: 'libopenh264', args: ['-c:v', 'libopenh264'] }
/** More than a pipe holds on Linux or macOS, so a write of it waits. */
const BIG = 1024 * 1024

describe('findClipEncoder', () => {
  it('finds no ffmpeg on an empty PATH', () => {
    expect(findClipEncoder(join(dir, 'clip.mp4'), '')).toEqual({ kind: 'no-ffmpeg' })
  })
})

describe('openRawFrameEncoder', () => {
  it('passes every byte to an ffmpeg that reads all its input and exits 0', async () => {
    const ffmpeg = standIn('reads', `
const input = fs.createReadStream(null, { fd: 0, autoClose: false })
let bytes = 0
input.on('data', chunk => { bytes += chunk.length })
input.on('end', () => {
  fs.writeFileSync(out, JSON.stringify({ bytes, args: process.argv.slice(2) }))
  process.exit(0)
})
`)
    const out = join(dir, 'reads.mp4')
    const encoder = openRawFrameEncoder(ffmpeg, codec, out, 4, 2, 30)
    for (let i = 0; i < 3; i++)
      await encoder.write(new Uint8Array(BIG).fill(i))
    expect(await encoder.close()).toEqual({ code: 0, error: null })
    const received = JSON.parse(readFileSync(out, 'utf8'))
    expect(received.bytes).toBe(3 * BIG)
    expect(received.args).toEqual(['-hide_banner', '-loglevel', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', '4x2', '-r', '30', '-i', '-', '-c:v', 'libopenh264', out])
  })

  it('resolves every write and keeps the pipe error when ffmpeg exits at once', async () => {
    const ffmpeg = standIn('exits', 'process.exit(1)')
    const encoder = openRawFrameEncoder(ffmpeg, codec, join(dir, 'exits.mp4'), 4, 2, 30)
    for (let i = 0; i < 8; i++)
      await encoder.write(new Uint8Array(BIG))
    expect(encoder.broken).toBe(true)
    const { code, error } = await encoder.close()
    expect(code).toBe(1)
    expect(error).toMatchObject({ code: 'EPIPE' })
  })

  it('waits for the pipe to drain while ffmpeg reads slowly', async () => {
    // The stand-in reads nothing until the gate file exists, so the pipe stays full until the test opens it. It polls
    // because the encoder hides the process, so the test cannot signal it.
    const ffmpeg = standIn('slow', `
const gate = out + '.gate'
let bytes = 0
const start = () => {
  if (!fs.existsSync(gate))
    return setTimeout(start, 5)
  const input = fs.createReadStream(null, { fd: 0, autoClose: false })
  input.on('data', chunk => { bytes += chunk.length })
  input.on('end', () => process.exit(bytes === ${BIG} ? 0 : 2))
}
start()
`)
    const out = join(dir, 'slow.mp4')
    const encoder = openRawFrameEncoder(ffmpeg, codec, out, 4, 2, 30)
    let opened = false
    const written = encoder.write(new Uint8Array(BIG)).then(() => opened)
    // A write that did not wait would have resolved by the next turn of the event loop.
    await new Promise(resolve => setImmediate(resolve))
    opened = true
    writeFileSync(`${out}.gate`, '')
    expect(await written).toBe(true)
    expect(await encoder.close()).toEqual({ code: 0, error: null })
  })
})
