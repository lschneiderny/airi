import { posix } from 'node:path'

/**
 * three.js sets `window.__THREE__` when it loads, and the property name survives minification.
 * three-mmd, three-vrm, and Tres all import three, so a chunk that brings any of them in at
 * startup also brings this marker into the startup chunks.
 */
const threeMarker = '__THREE__'

/**
 * The format ids of the curated motion library (`packages/motion-library/src/format.ts`). Its loader and every track
 * chunk hold one, so a chunk with it at startup brings the 3D payload into the Live2D startup.
 */
const libraryMarker = 'airi-motion-library/'

/** Motion data files. The app ships motion only as curated library tracks, so a build output holds none. */
const motionFile = /\.(?:vmd|vpd|bvh|vrma)$/i

/** Strings that exist only in the dev-only motion QA bridge: its globals, its Eventa contract ids, and its installer. */
export const motionQaMarkers = ['__airiMotionQa', 'motion-qa:', 'installMotionQaDispatcher'] as const

export interface MarkerLeak {
  file: string
  marker: string
  /** Character offset of the match; production bundles are minified, so line numbers say little. */
  offset: number
  excerpt: string
}

export interface BundleCheckResult {
  /** Chunks the window loads before any dynamic import, relative to the output directory. */
  eager: string[]
  /** Eager chunks that contain three or the motion library. */
  heavy: string[]
  /** Statically imported chunks that are missing from the output. */
  missing: string[]
}

/** The module scripts an HTML entry loads, relative to the HTML file. */
export function entryScripts(html: string): string[] {
  const scripts: string[] = []
  for (const [tag] of html.matchAll(/<script\s[^>]*>/g)) {
    const src = /\ssrc=["']([^"']+)["']/.exec(tag)?.[1]
    if (src && /\stype=["']module["']/.test(tag))
      scripts.push(src)
  }
  return scripts
}

/**
 * The relative specifiers a chunk imports statically. Rollup emits a chunk's static imports and
 * re-exports as a header of `import` and `export ... from` statements before any other code, so
 * only that header is read: library code later in the chunk can contain the same text in strings.
 * Vite's one-line `__vite__mapDeps` helper, which precedes the header in chunks with dynamic
 * imports, is skipped.
 * Dynamic `import()` is excluded, because it loads only when the code runs.
 */
export function staticImports(code: string): string[] {
  const specifiers: string[] = []
  let index = 0
  while (index < code.length) {
    const rest = code.slice(index)
    const skipped = /^(?:\s+|\/\*[\s\S]*?\*\/|\/\/[^\n]*|const __vite__mapDeps\s*=[^\n]*)/.exec(rest)
    if (skipped) {
      index += skipped[0].length
      continue
    }
    const statement = /^(?:import(?![\w$.(])|export(?=\s*[{*]))[^;\n]*/.exec(rest)
    if (!statement)
      break
    const specifier = /["'](\.{1,2}\/[^"']+)["']\s*$/.exec(statement[0])?.[1]
    if (statement[0].startsWith('export') && !/from\s*["']/.test(statement[0]))
      break
    if (specifier)
      specifiers.push(specifier)
    index += statement[0].length + 1
  }
  return specifiers
}

/** Follows static imports from the HTML entry and reports eager chunks that contain three or the motion library. */
export function checkEagerChunks(html: string, chunks: ReadonlyMap<string, string>): BundleCheckResult {
  const eager: string[] = []
  const heavy: string[] = []
  const missing: string[] = []
  const queue = entryScripts(html).map(src => posix.normalize(src))
  const seen = new Set<string>()
  while (queue.length > 0) {
    const file = queue.shift()!
    if (seen.has(file))
      continue
    seen.add(file)
    const code = chunks.get(file)
    if (code === undefined) {
      missing.push(file)
      continue
    }
    eager.push(file)
    if (code.includes(threeMarker) || code.includes(libraryMarker))
      heavy.push(file)
    for (const specifier of staticImports(code))
      queue.push(posix.join(posix.dirname(file), specifier))
  }
  return { eager, heavy, missing }
}

/** Every motion QA bridge marker in one file's text. A production build must contain none. */
export function findMotionQaMarkers(file: string, text: string): MarkerLeak[] {
  const leaks: MarkerLeak[] = []
  for (const marker of motionQaMarkers) {
    for (let offset = text.indexOf(marker); offset !== -1; offset = text.indexOf(marker, offset + marker.length))
      leaks.push({ file, marker, offset, excerpt: text.slice(Math.max(0, offset - 40), offset + marker.length + 40) })
  }
  return leaks
}

/** The motion data files in a build output, by path. A production build must contain none. */
export function findMotionFiles(paths: readonly string[]): string[] {
  return paths.filter(path => motionFile.test(path))
}
