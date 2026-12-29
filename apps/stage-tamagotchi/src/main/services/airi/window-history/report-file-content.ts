import type { WindowReportFileKind, WindowReportFileReview } from '../../../../shared/eventa'

import { Buffer, isUtf8 } from 'node:buffer'
import { extname } from 'node:path'
import { crc32, inflateSync } from 'node:zlib'

/** The largest private file, and the most bytes that all the hidden data of one image can have, unpacked. */
export const MAX_FILE_BYTES = 16 * 1024 * 1024

/** A picture of 8192 × 8192 takes 256 MiB to draw. A small file can claim a much larger one. */
const MAX_IMAGE_PIXELS = 8192 * 8192

/**
 * The most parts of one PNG. Encoders write parts of a few KiB, so an image of 16 MiB has some thousands. Without a limit,
 * a file of empty parts turns into more than a million objects.
 */
const MAX_CHUNKS = 16 * 1024

const KINDS: Record<string, WindowReportFileKind> = { '.png': 'image', '.log': 'log', '.txt': 'log', '.jsonl': 'trace' }

type HiddenData = Extract<WindowReportFileReview, { status: 'review' }>['hidden']
type Content = { status: 'ok', kind: WindowReportFileKind, hidden: HiddenData } | { status: 'too-large' | 'unsupported' }

/** Checks that `bytes` are what the extension of `path` says, and that a review can show all of them. */
export function inspectReportFile(path: string, bytes: Buffer): Content {
  const kind = KINDS[extname(path).toLowerCase()]
  try {
    if (kind === 'image')
      return inspectPng(bytes)
    if (kind && isText(bytes, kind))
      return { status: 'ok', kind, hidden: [] }
  }
  catch {
    // The decoder, the parser and the reads outside the buffer all throw for damaged content.
  }
  return { status: 'unsupported' }
}

function isText(bytes: Buffer, kind: WindowReportFileKind): boolean {
  // Text holds no NUL, and most binary formats do.
  if (!bytes.length || bytes.includes(0) || !isUtf8(bytes))
    return false
  if (kind === 'trace')
    parseLines(bytes)
  return true
}

const BYTE_ORDER_MARK = Buffer.from([0xEF, 0xBB, 0xBF])
const LINE_FEED = 0x0A

/** Throws when a line is not JSON. It holds one line at a time, because 16 MiB can be millions of lines. */
function parseLines(bytes: Buffer): void {
  let start = bytes.subarray(0, BYTE_ORDER_MARK.length).equals(BYTE_ORDER_MARK) ? BYTE_ORDER_MARK.length : 0
  for (let end = start; end <= bytes.length; end += 1) {
    if (end < bytes.length && bytes[end] !== LINE_FEED)
      continue
    const line = bytes.toString('utf8', start, end)
    if (line.trim())
      JSON.parse(line)
    start = end + 1
  }
}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A])
/** The chunks that say only how to draw the picture. */
const PICTURE_CHUNKS = new Set(['IHDR', 'PLTE', 'IDAT', 'IEND', 'tRNS', 'gAMA', 'cHRM', 'sRGB', 'sBIT', 'bKGD', 'pHYs', 'hIST', 'cICP', 'mDCV', 'cLLI'])
/** The frames of an animation. A review could miss one of them. */
const ANIMATION_CHUNKS = new Set(['acTL', 'fcTL', 'fdAT'])

/** Accepts one still PNG with nothing before or after it, and collects what the picture does not show. */
function inspectPng(bytes: Buffer): Content {
  if (!bytes.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE))
    return { status: 'unsupported' }

  const hidden: HiddenData = []
  let hiddenBytes = 0
  let chunks = 0
  let hasPixels = false
  let type = ''
  let offset = PNG_SIGNATURE.length
  while (type !== 'IEND') {
    const first = !type
    chunks += 1
    if (chunks > MAX_CHUNKS)
      return { status: 'unsupported' }
    const dataStart = offset + 8
    const dataEnd = dataStart + bytes.readUInt32BE(offset)
    type = bytes.toString('latin1', offset + 4, dataStart)
    if (!/^[a-z]{4}$/i.test(type) || (type === 'IHDR') !== first || ANIMATION_CHUNKS.has(type))
      return { status: 'unsupported' }
    if (bytes.readUInt32BE(dataEnd) !== crc32(bytes.subarray(offset + 4, dataEnd)))
      return { status: 'unsupported' }
    const data = bytes.subarray(dataStart, dataEnd)
    if (type === 'IHDR') {
      const pixels = data.readUInt32BE(0) * data.readUInt32BE(4)
      if (!pixels || data.length !== 13)
        return { status: 'unsupported' }
      if (pixels > MAX_IMAGE_PIXELS)
        return { status: 'too-large' }
    }
    hasPixels ||= type === 'IDAT'
    if (!PICTURE_CHUNKS.has(type)) {
      const content = unpackChunk(type, data, MAX_FILE_BYTES - hiddenBytes)
      hiddenBytes += content.length
      hidden.push({ type, text: content.toString(type === 'iTXt' ? 'utf8' : 'latin1') })
    }
    offset = dataEnd + 4
  }
  return hasPixels && offset === bytes.length ? { status: 'ok', kind: 'image', hidden } : { status: 'unsupported' }
}

/** The whole chunk with its compressed part unpacked. Throws when that is damaged or longer than `maxBytes`. */
function unpackChunk(type: string, data: Buffer, maxBytes: number): Buffer {
  const start = compressedStart(type, data)
  const content = start === null
    ? data
    // zlib refuses a limit below 1, so the check below counts that byte.
    : Buffer.concat([data.subarray(0, start), inflateSync(data.subarray(start), { maxOutputLength: Math.max(1, maxBytes - start) })])
  if (content.length > maxBytes)
    throw new RangeError('The hidden data of the image is too long.')
  return content
}

/** Where the compressed part of a chunk starts, or `null` when it has none. */
function compressedStart(type: string, data: Buffer): number | null {
  const keywordEnd = data.indexOf(0)
  // Both start with a name, its NUL, and the compression method.
  if (type === 'zTXt' || type === 'iCCP')
    return keywordEnd + 2
  if (type !== 'iTXt' || data[keywordEnd + 1] !== 1)
    return null
  // After the flag and the method come a language and a translated name, each with its NUL.
  const languageEnd = data.indexOf(0, keywordEnd + 3)
  return data.indexOf(0, languageEnd + 1) + 1
}
