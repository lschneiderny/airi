import { Buffer } from 'node:buffer'

const SAMPLE_RATE = 24000
const SECONDS_PER_CODE_POINT = 0.05
const PITCH_HZ = 180
/** Peak amplitude of a stressed and an unstressed syllable, of full scale. */
const STRESSED = 0.5
const UNSTRESSED = 0.18

/**
 * 24 kHz mono signed 16-bit PCM, 50 ms per code point, bounded to 0.25-30 s: a hum with one syllable per word. Each
 * word takes its own code points' share of the time and voices 80% of it with a rise and fall; the rest, and
 * whitespace, stay silent. A word of six or more letters, or one ending in `!`, is stressed (louder), so the audio has
 * stresses a listener on the playback can find, at times that follow from the text alone.
 */
export function encodeSpeech(input: string): Buffer {
  const samples = Math.round(Math.min(30, Math.max(0.25, Array.from(input).length * SECONDS_PER_CODE_POINT)) * SAMPLE_RATE)
  const wav = Buffer.alloc(44 + samples * 2)
  wav.write('RIFF', 0)
  wav.writeUInt32LE(wav.length - 8, 4)
  wav.write('WAVEfmt ', 8)
  wav.writeUInt32LE(16, 16)
  wav.writeUInt16LE(1, 20)
  wav.writeUInt16LE(1, 22)
  wav.writeUInt32LE(SAMPLE_RATE, 24)
  wav.writeUInt32LE(SAMPLE_RATE * 2, 28)
  wav.writeUInt16LE(2, 32)
  wav.writeUInt16LE(16, 34)
  wav.write('data', 36)
  wav.writeUInt32LE(samples * 2, 40)
  let offset = 0
  for (const match of input.matchAll(/\S+|\s+/gu)) {
    const token = match[0]
    const length = Math.round(Array.from(token).length * SECONDS_PER_CODE_POINT * SAMPLE_RATE)
    if (token.trim()) {
      const peak = Array.from(token.replace(/\P{L}/gu, '')).length >= 6 || token.endsWith('!') ? STRESSED : UNSTRESSED
      const voiced = Math.round(length * 0.8)
      for (let i = 0; i < voiced && offset + i < samples; i++) {
        const envelope = Math.sin(Math.PI * i / voiced) ** 2
        const time = (offset + i) / SAMPLE_RATE
        const hum = 0.7 * Math.sin(2 * Math.PI * PITCH_HZ * time) + 0.3 * Math.sin(4 * Math.PI * PITCH_HZ * time)
        wav.writeInt16LE(Math.round(peak * envelope * hum * 32767), 44 + (offset + i) * 2)
      }
    }
    offset += length
  }
  return wav
}
