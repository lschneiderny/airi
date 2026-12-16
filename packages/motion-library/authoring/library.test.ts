import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

import { bakeLibrary, contentId } from './library'

const libraryDir = join(dirname(fileURLToPath(import.meta.url)), '../library')

describe('the committed library', () => {
  it('is what the authored keys bake to, with the content identities its manifest lists', () => {
    const { files, problems } = bakeLibrary()
    expect([...problems]).toEqual([])
    for (const [file, value] of files)
      expect(contentId(JSON.parse(readFileSync(join(libraryDir, file), 'utf8'))), file).toBe(contentId(value))
    const manifest = JSON.parse(readFileSync(join(libraryDir, 'manifest.json'), 'utf8')) as { entries: { file: string, contentId: string }[] }
    for (const entry of manifest.entries)
      expect(contentId(JSON.parse(readFileSync(join(libraryDir, entry.file), 'utf8'))), entry.file).toBe(entry.contentId)
  })
})
