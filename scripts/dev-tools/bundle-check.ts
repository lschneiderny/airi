import process from 'node:process'

import { Buffer } from 'node:buffer'
import { existsSync } from 'node:fs'
import { readdir, readFile } from 'node:fs/promises'
import { join, relative, resolve, sep } from 'node:path'

import { checkEagerChunks, findMotionFiles, findMotionQaMarkers } from './bundle-check-plan'

const rendererOut = resolve(import.meta.dirname, '../../apps/stage-tamagotchi/out/bundle/renderer')
const indexHtml = join(rendererOut, 'index.html')

/** Every file of the renderer build, as POSIX paths relative to the output directory. */
async function readFiles(): Promise<string[]> {
  const entries = await readdir(rendererOut, { recursive: true, withFileTypes: true })
  return entries.filter(entry => entry.isFile()).map(entry => relative(rendererOut, join(entry.parentPath, entry.name)).split(sep).join('/'))
}

/** Every `.js` file of the renderer build, keyed by its POSIX path relative to the output directory. */
async function readChunks(): Promise<Map<string, string>> {
  const chunks = new Map<string, string>()
  const entries = await readdir(rendererOut, { recursive: true, withFileTypes: true })
  await Promise.all(entries.filter(entry => entry.isFile() && entry.name.endsWith('.js')).map(async (entry) => {
    const path = join(entry.parentPath, entry.name)
    chunks.set(relative(rendererOut, path).split(sep).join('/'), await readFile(path, 'utf8'))
  }))
  return chunks
}

async function main() {
  if (!existsSync(indexHtml)) {
    console.error(`bundle-check: ${indexHtml} is missing. Run \`pnpm build:tamagotchi\` first.`)
    process.exit(1)
  }
  const chunks = await readChunks()
  const result = checkEagerChunks(await readFile(indexHtml, 'utf8'), chunks)
  const eagerBytes = result.eager.reduce((total, file) => total + Buffer.byteLength(chunks.get(file) ?? ''), 0)
  console.info(`bundle-check: the main window loads ${result.eager.length} chunks (${(eagerBytes / 1024 / 1024).toFixed(2)} MB) at startup.`)
  for (const file of result.heavy)
    console.error(`bundle-check: ${file} loads three or the motion library at startup. Load the 3D code that needs it with a dynamic import().`)
  for (const file of result.missing)
    console.error(`bundle-check: ${file} is imported at startup but missing from the build output.`)

  const leaks = [...chunks].flatMap(([file, code]) => findMotionQaMarkers(file, code))
  for (const leak of leaks)
    console.error(`bundle-check: ${leak.file} contains the dev-only motion QA marker ${leak.marker} at offset ${leak.offset}: ${JSON.stringify(leak.excerpt)}`)

  const motionFiles = findMotionFiles(await readFiles())
  for (const file of motionFiles)
    console.error(`bundle-check: ${file} is a motion data file. The app ships motion only as approved tracks of the curated motion library.`)

  if (result.heavy.length > 0 || result.missing.length > 0 || leaks.length > 0 || motionFiles.length > 0)
    process.exit(1)
  console.info('bundle-check: three, three-mmd, three-vrm, Tres, and the motion library load only on demand.')
  console.info('bundle-check: the build holds no motion data file.')
  console.info(`bundle-check: none of the ${chunks.size} renderer chunks contains the motion QA bridge.`)
}

await main()
