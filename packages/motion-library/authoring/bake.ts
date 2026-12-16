import process from 'node:process'

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { bakeLibrary } from './library'

const libraryDir = join(dirname(fileURLToPath(import.meta.url)), '../library')

/** The manifest stays readable; tracks are one line each, since a diff of thousands of numbers reads no better. */
function serialize(file: string, value: unknown): string {
  return `${file === 'manifest.json' ? JSON.stringify(value, null, 2) : JSON.stringify(value)}\n`
}

const check = process.argv.includes('--check')
const { files, problems } = bakeLibrary()
if (problems.size > 0) {
  for (const [id, found] of problems)
    console.error(`${id}:\n  ${found.join('\n  ')}`)
  console.error(`\n${problems.size} entries failed validation; nothing was written.`)
  process.exit(1)
}
const stale: string[] = []
for (const [file, value] of files) {
  const path = join(libraryDir, file)
  const text = serialize(file, value)
  if (check) {
    if (!existsSync(path) || readFileSync(path, 'utf8') !== text)
      stale.push(file)
    continue
  }
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text)
}
if (stale.length > 0) {
  console.error(`The committed library differs from the authored keys: ${stale.join(', ')}. Run \`pnpm -F @proj-airi/motion-library bake\`.`)
  process.exit(1)
}
console.info(check ? `The library matches its authored keys (${files.size} files).` : `Wrote ${files.size} files to ${libraryDir}.`)
