import type { WindowReportFileKind, WindowReportFileReview } from '../../../../shared/eventa'

import { Buffer, isUtf8 } from 'node:buffer'
import { extname } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { crc32, createInflate, inflateSync } from 'node:zlib'

/** The largest private file, and the most bytes that all the hidden data of one image can have, unpacked. */
export const MAX_FILE_BYTES = 16 * 1024 * 1024

/**
 * A picture of 8192 × 8192 takes 256 MiB to draw. A small file can claim a much larger one. No picture of this size unpacks
 * to more than 576 MiB: a pixel has at most four channels of 16 bits, and the filter byte of its row when it is alone there.
 */
const MAX_IMAGE_PIXELS = 8192 * 8192

/**
 * The most parts of one PNG. Encoders write parts of a few KiB, so an image of 16 MiB has some thousands. Without a limit,
 * a file of empty parts turns into more than a million objects.
 */
const MAX_CHUNKS = 16 * 1024

const KINDS: Record<string, WindowReportFileKind> = { '.png': 'image', '.log': 'log', '.txt': 'log', '.jsonl': 'trace' }

type HiddenData = Extract<WindowReportFileReview, { status: 'review' }>['hidden']
type Content = { status: 'ok', kind: WindowReportFileKind, hidden: HiddenData } | { status: 'too-large' | 'unsupported' }

/**
 * Checks that `bytes` are what the extension of `path` says, and collects what a review of an image has to show beside the
 * picture. It unpacks the pixels only to count their bytes, and does not decode them, so it does not notice what is wrong
 * or hidden in them. An abort of `signal` ends the check early, and its result then means nothing.
 */
export async function inspectReportFile(path: string, bytes: Buffer, signal: AbortSignal): Promise<Content> {
  const kind = KINDS[extname(path).toLowerCase()]
  try {
    if (kind === 'image')
      return await inspectPng(bytes, signal)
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
/**
 * The chunks that say only how to draw the picture, with the fewest and the most bytes that the PNG format gives them. The
 * review does not show them, and a viewer can ignore a repeated one or the end of a longer one, so those could hide text.
 */
const PICTURE_CHUNKS = new Map<string, [min: number, max: number]>([
  ['IHDR', [13, 13]],
  ['PLTE', [3, 3 * 256]],
  ['IDAT', [0, Infinity]],
  ['IEND', [0, 0]],
  ['tRNS', [0, 256]],
  ['gAMA', [4, 4]],
  ['cHRM', [32, 32]],
  ['sRGB', [1, 1]],
  ['sBIT', [1, 4]],
  ['bKGD', [1, 6]],
  ['pHYs', [9, 9]],
  ['hIST', [2, 2 * 256]],
  ['cICP', [4, 4]],
  ['mDCV', [24, 24]],
  ['cLLI', [8, 8]],
])
/** The frames of an animation. A review could miss one of them. */
const ANIMATION_CHUNKS = new Set(['acTL', 'fcTL', 'fdAT'])

/** The channels of a pixel for each color type of the PNG format, and the bits that a channel can have there. */
const COLOR_TYPES = new Map<number, { channels: number, depths: number[] }>([
  [0, { channels: 1, depths: [1, 2, 4, 8, 16] }],
  [2, { channels: 3, depths: [8, 16] }],
  [3, { channels: 1, depths: [1, 2, 4, 8] }],
  [4, { channels: 2, depths: [8, 16] }],
  [6, { channels: 4, depths: [8, 16] }],
])
/** The passes of a picture, each with its first column and row and the steps to the next ones. */
const ONE_PASS = [[0, 0, 1, 1]] as const
const ADAM7_PASSES = [[0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4], [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2]] as const

/** How many bytes the rows of a picture with this IHDR have unpacked, or `null` when the PNG format has no such picture. */
function pictureBytesOf(header: Buffer): number | null {
  const width = header.readUInt32BE(0)
  const height = header.readUInt32BE(4)
  const [depth, color, compression, filter, interlaced] = header.subarray(8)
  const { channels, depths } = COLOR_TYPES.get(color!) ?? { channels: 0, depths: [] }
  if (!width || !height || !depths.includes(depth!) || compression !== 0 || filter !== 0 || interlaced! > 1)
    return null
  let bytes = 0
  for (const [left, top, stepX, stepY] of interlaced ? ADAM7_PASSES : ONE_PASS) {
    const columns = Math.ceil((width - left) / stepX)
    const rows = Math.ceil((height - top) / stepY)
    // A pass without columns has no rows either, so it has no filter bytes.
    if (columns > 0 && rows > 0)
      bytes += rows * (1 + Math.ceil(columns * channels * depth! / 8))
  }
  return bytes
}

/** Accepts one still PNG with nothing before or after it, and collects what the picture does not show. */
async function inspectPng(bytes: Buffer, signal: AbortSignal): Promise<Content> {
  if (!bytes.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE))
    return { status: 'unsupported' }

  const hidden: HiddenData = []
  let hiddenBytes = 0
  let chunks = 0
  const pictureTypes = new Set<string>()
  const packedPixels: Buffer[] = []
  let unpackedBytes = 0
  let type = ''
  let offset = PNG_SIGNATURE.length
  while (type !== 'IEND') {
    const previous = type
    chunks += 1
    if (chunks > MAX_CHUNKS)
      return { status: 'unsupported' }
    const dataStart = offset + 8
    const dataEnd = dataStart + bytes.readUInt32BE(offset)
    type = bytes.toString('latin1', offset + 4, dataStart)
    if (!/^[a-z]{4}$/i.test(type) || (type === 'IHDR') !== !previous || ANIMATION_CHUNKS.has(type))
      return { status: 'unsupported' }
    if (bytes.readUInt32BE(dataEnd) !== crc32(bytes.subarray(offset + 4, dataEnd)))
      return { status: 'unsupported' }
    const data = bytes.subarray(dataStart, dataEnd)
    const pictureBytes = PICTURE_CHUNKS.get(type)
    if (pictureBytes && (data.length < pictureBytes[0] || data.length > pictureBytes[1]))
      return { status: 'unsupported' }
    // A picture has each of them once. Only the pixels can have several parts, one right after the other.
    if (pictureTypes.has(type) && (type !== 'IDAT' || previous !== 'IDAT'))
      return { status: 'unsupported' }
    if (type === 'IHDR') {
      const expectedBytes = pictureBytesOf(data)
      if (expectedBytes === null)
        return { status: 'unsupported' }
      if (data.readUInt32BE(0) * data.readUInt32BE(4) > MAX_IMAGE_PIXELS)
        return { status: 'too-large' }
      unpackedBytes = expectedBytes
    }
    if (type === 'IDAT')
      packedPixels.push(data)
    if (pictureBytes) {
      pictureTypes.add(type)
    }
    else {
      const content = unpackChunk(type, data, MAX_FILE_BYTES - hiddenBytes)
      hiddenBytes += content.length
      hidden.push({ type, text: decodeChunk(type, content) })
    }
    offset = dataEnd + 4
  }
  if (offset !== bytes.length)
    return { status: 'unsupported' }
  await checkPixels(packedPixels, unpackedBytes, signal)
  return { status: 'ok', kind: 'image', hidden }
}

/**
 * Throws unless `parts` together are exactly one zlib stream of `expectedBytes` unpacked. A viewer can ignore more bytes
 * than its picture has, so those could hide text. It drops what it unpacks, so it needs little memory, and zlib works
 * outside the main thread.
 */
async function checkPixels(parts: Buffer[], expectedBytes: number, signal: AbortSignal): Promise<void> {
  const inflate = createInflate()
  let unpackedBytes = 0
  await pipeline(parts, inflate, async (unpacked) => {
    for await (const { length } of unpacked) {
      unpackedBytes += length
      if (unpackedBytes > expectedBytes)
        throw new RangeError('The image has more data than its picture.')
    }
  }, { signal })
  if (unpackedBytes !== expectedBytes)
    throw new RangeError('The image has less data than its picture.')
  // zlib stops at the end of the stream. When more follows, the pipeline throws or this count is short.
  if (inflate.bytesWritten !== parts.reduce((sum, { length }) => sum + length, 0))
    throw new Error('The image has data after its pixels.')
}

/** The whole chunk with its compressed part unpacked. Throws when that is damaged or longer than `maxBytes`. */
function unpackChunk(type: string, data: Buffer, maxBytes: number): Buffer {
  const start = compressedStart(type, data)
  const content = start === null
    ? data
    // zlib refuses a limit below 1, so the check below counts that byte.
    : Buffer.concat([data.subarray(0, start), inflateWhole(data.subarray(start), Math.max(1, maxBytes - start))])
  if (content.length > maxBytes)
    throw new RangeError('The hidden data of the image is too long.')
  return content
}

/** Unpacks one zlib stream. zlib ignores what follows the end of the stream, so this throws when anything does. */
function inflateWhole(packed: Buffer, maxOutputLength: number): Buffer {
  // With `info`, Node returns this object, but its types always say `Buffer`.
  const { buffer, engine } = inflateSync(packed, { maxOutputLength, info: true }) as unknown as { buffer: Buffer, engine: { bytesWritten: number } }
  if (engine.bytesWritten !== packed.length)
    throw new Error('The image has data after a compressed part.')
  return buffer
}

/** Where the compressed part of a chunk starts, or `null` when it has none. Throws when the fields before it are damaged. */
function compressedStart(type: string, data: Buffer): number | null {
  if (type !== 'zTXt' && type !== 'iCCP' && type !== 'iTXt')
    return null
  // All three start with a name and its NUL. Only iTXt then has a flag that says whether its text is compressed.
  const nameEnd = fieldEnd(data, 0)
  const flag = type === 'iTXt' ? data[nameEnd + 1] : 1
  const methodAt = nameEnd + (type === 'iTXt' ? 2 : 1)
  if (!nameEnd || (flag !== 0 && flag !== 1) || data[methodAt] !== 0)
    throw new Error('The image has a damaged text chunk.')
  if (type !== 'iTXt')
    return methodAt + 1
  // After the method come a language and a translated name, each with its NUL.
  const languageEnd = fieldEnd(data, methodAt + 1)
  const start = fieldEnd(data, languageEnd + 1) + 1
  return flag === 1 ? start : null
}

/** Where the NUL of the field at `start` is. Throws when there is none. */
function fieldEnd(data: Buffer, start: number): number {
  const end = data.indexOf(0, start)
  if (end === -1)
    throw new Error('The image has a text chunk that ends early.')
  return end
}

/** Keeps every byte visible: Latin-1 has a character for each one, and UTF-8 that would lose some throws. */
function decodeChunk(type: string, content: Buffer): string {
  if (type !== 'iTXt')
    return content.toString('latin1')
  // The name is always Latin-1, and everything after it is UTF-8.
  const nameEnd = fieldEnd(content, 0)
  const rest = content.subarray(nameEnd)
  if (!isUtf8(rest))
    throw new Error('The image has text that is not UTF-8.')
  return content.toString('latin1', 0, nameEnd) + rest.toString('utf8')
}
