import { createHash } from 'node:crypto'

/**
 * The check that the shipped app holds no motion it may not ship. Her body motion is generated, or played from the
 * curated motion library, whose every entry is original or verified redistributable and approved by content identity
 * (docs/ai/adr/2026-12-16-curated-motion-library.md). `scripts/dev-tools/recorded-motion.test.ts` runs it on the
 * repository.
 *
 * It looks for these signs of unapproved motion:
 * - the lab's packages, which hold the captured library and its readers, in the shipped app's workspace dependencies,
 *   or a source of a shipped package importing them by path;
 * - a motion file (`.vmd`, `.vpd`, `.bvh`, `.vrma`) in a shipped package;
 * - a file in the library directory that its manifest does not list, or whose content identity differs from the
 *   listed one, and a listed entry whose provenance is not original or verified redistributable, lacks a permitted
 *   use, or names a research dataset;
 * - a long numeric table, or a file thick with numbers, in the packages that move the 3D body, outside the approved
 *   library files.
 *
 * It cannot see a take fetched at run time, one encoded so that it reads as neither numbers nor a motion file, or one
 * hidden in a file named as a test or fixture. Clips a user imports are stored at run time and are not in the
 * repository, so they stay allowed.
 */

/** The app that ships. Its workspace dependencies, development ones included because the Electron build bundles them, are what ships. */
export const shippedApp = 'apps/stage-tamagotchi'

/** The lab's packages: the captured library, its solvers, and the readers of capture. None of them ships. */
export const labPackages = ['@proj-airi/lab-tools', '@proj-airi/qa-tools'] as const

/** The packages that move the 3D body. Their sources must hold no long numeric table. */
export const bodyMotionPackage = /^packages\/(?:motion-driver-[^/]+|motion-library|stage-ui-mmd|stage-ui-three)$/

const motionFile = /\.(?:vmd|vpd|bvh|vrma)$/i

/** The curated library: its manifest approves every other file in the directory. */
export const libraryDir = 'packages/motion-library/library'
export const libraryManifest = `${libraryDir}/manifest.json`

/** Every use a library entry must permit: the bake transforms it, the repository holds it, and builds ship it. */
const requiredUses = ['transform', 'repository', 'package', 'redistribute'] as const

/** Capture and research datasets the lab reads. None of them may be the source of a library entry. */
export const researchSources = /\b(?:100STYLE|ZeroEGGS|LaFAN1?|AMASS|BEAT2?|Bandai|CMU|Mixamo|HumanML3D|Motorica)\b/i

/**
 * Files that a build does not ship. A take in one of them would not play, and the lab's fixtures and the runtime's
 * test data hold long numeric tables on purpose.
 */
const testOnly = /\.(?:test|browser\.test|stories)\.[cm]?[jt]sx?$|[.-]fixtures?\.[cm]?[jt]s$|(?:^|\/)fixtures?\.[cm]?[jt]s$|(?:^|\/)(?:__fixtures__|fixtures|test)\//

const scannedText = /\.(?:[cm]?[jt]sx?|vue|json5?|jsonc)$/

/**
 * The longest run of comma-separated numbers a body-motion source may hold. Fitted constants and their tables, such as
 * percentiles, per-bone weights or a small matrix, stay under 40; one second of one bone's rotation at 30 frames is 120.
 */
export const longestNumericRun = 64

/**
 * The most numeric literals a body-motion source may hold. The largest generator holds about 1100; ten seconds of
 * twenty bones at 30 frames is 24000.
 */
export const mostNumbers = 4000

/**
 * The paths whose change makes `pnpm verify` run this check (`fileGuards` in `verify-plan.ts`): any file of a body-motion
 * package or the library, any package source, which may import the lab by path, any manifest, and any motion file.
 */
export const recordedMotionGuarded = /^(?:packages\/(?:motion-driver-[^/]+|motion-library|stage-ui-mmd|stage-ui-three)\/.+|(?:packages|apps)\/.+\.(?:[cm]?[jt]sx?|vue|vmd|vpd|bvh|vrma)|(?:packages|apps)\/[^/]+\/package\.json)$/i

export interface WorkspacePackage {
  /** Directory relative to the repository root, such as `packages/stage-ui-mmd`. */
  dir: string
  name: string
  /** Every dependency name in `dependencies`, `devDependencies`, `optionalDependencies`, and `peerDependencies`. */
  dependencies: string[]
}

export interface RecordedMotionFinding {
  path: string
  reason: string
}

/** The shipped app and every workspace package it reaches, each with the chain of package names that reaches it. */
export function shippedPackages(packages: readonly WorkspacePackage[], app: string = shippedApp): Map<string, string[]> {
  const byName = new Map(packages.map(entry => [entry.name, entry]))
  const start = packages.find(entry => entry.dir === app)
  if (!start)
    throw new Error(`${app} is not a workspace package`)
  const reached = new Map<string, string[]>([[start.dir, [start.name]]])
  const queue = [start]
  for (let current = queue.shift(); current; current = queue.shift()) {
    for (const name of current.dependencies) {
      const next = byName.get(name)
      if (!next || reached.has(next.dir))
        continue
      reached.set(next.dir, [...reached.get(current.dir)!, next.name])
      queue.push(next)
    }
  }
  return reached
}

/** The import specifiers of a source file: `from '...'`, `import '...'`, `import('...')`, `require('...')`. */
function importSpecifiers(text: string): string[] {
  return [...text.matchAll(/(?:\bfrom\s*|\bimport\s*(?:\(\s*)?|\brequire\s*\(\s*)['"]([^'"\n]+)['"]/g)].map(match => match[1])
}

const labSpecifier = /(?:^|\/)(?:@proj-airi\/)?(?:lab|qa)-tools(?:\/|$)/

const number = /-?(?:\d+(?:\.\d*)?|\.\d+)(?:e[-+]?\d+)?/i
/** Numbers joined by commas, across the brackets of nested arrays, so `[[0.1, 0.2], [0.3, 0.4]]` is one run of four. */
const numericRun = new RegExp(`${number.source}(?:[\\s[\\]]*,[\\s[\\]]*${number.source})*`, 'gi')
const numericLiteral = new RegExp(`(?<![\\w.])${number.source}(?![\\w.])`, 'gi')

/** Why a body-motion source reads as a recorded take, or `undefined` when it does not. */
export function numericTableIn(text: string): string | undefined {
  let longest = 0
  for (const match of text.matchAll(numericRun))
    longest = Math.max(longest, match[0].split(',').length)
  if (longest > longestNumericRun)
    return `holds a run of ${longest} numbers (more than ${longestNumericRun}), which reads as a recorded take`
  const count = text.match(numericLiteral)?.length ?? 0
  if (count > mostNumbers)
    return `holds ${count} numbers (more than ${mostNumbers}), which reads as a recorded take`
  return undefined
}

/**
 * A library file's content identity, as the manifest lists it: SHA-256 of its JSON as `JSON.stringify` writes it after
 * parsing, so formatting does not count. It matches `contentId` in `packages/motion-library/authoring/library.ts`.
 */
export function contentIdOf(text: string): string {
  return `sha256:${createHash('sha256').update(JSON.stringify(JSON.parse(text))).digest('hex')}`
}

interface ListedEntry {
  id?: unknown
  file?: unknown
  contentId?: unknown
  provenance?: Record<string, unknown>
}

/** Why a manifest entry's provenance does not clear it for shipping, or `undefined` when it does. */
export function provenanceProblem(provenance: Record<string, unknown> | undefined): string | undefined {
  if (!provenance)
    return 'has no provenance'
  const { source, license, sourceUrl, verified, permittedUses } = provenance
  if (source !== 'original' && source !== 'redistributable')
    return `comes from a ${String(source)} source; only original or verified redistributable motion ships`
  if (source === 'redistributable' && (!license || !sourceUrl || !verified))
    return 'is redistributable but names no licence, source address, or verification'
  const uses = Array.isArray(permittedUses) ? permittedUses : []
  const missing = requiredUses.filter(use => !uses.includes(use))
  if (missing.length > 0)
    return `does not permit ${missing.join(', ')}`
  const research = JSON.stringify(provenance).match(researchSources)
  if (research)
    return `names the research dataset ${research[0]}`
  return undefined
}

/** The library files the manifest approves, and every reason a library file or entry is not approved. */
function checkLibrary(files: readonly string[], read: (path: string) => string): { approved: Set<string>, findings: RecordedMotionFinding[] } {
  const approved = new Set<string>()
  const findings: RecordedMotionFinding[] = []
  const inLibrary = files.filter(path => path.startsWith(`${libraryDir}/`))
  if (inLibrary.length === 0)
    return { approved, findings }
  if (!inLibrary.includes(libraryManifest)) {
    findings.push(...inLibrary.map(path => ({ path, reason: 'is in the motion library, which has no manifest' })))
    return { approved, findings }
  }
  let entries: ListedEntry[]
  try {
    entries = (JSON.parse(read(libraryManifest)) as { entries?: ListedEntry[] }).entries ?? []
  }
  catch {
    return { approved, findings: [{ path: libraryManifest, reason: 'is not valid JSON' }] }
  }
  approved.add(libraryManifest)
  const listed = new Map<string, ListedEntry>()
  for (const entry of entries) {
    const path = `${libraryDir}/${String(entry.file)}`
    listed.set(path, entry)
    const problem = provenanceProblem(entry.provenance)
    if (problem)
      findings.push({ path, reason: `${String(entry.id)} ${problem}` })
    if (!inLibrary.includes(path))
      findings.push({ path, reason: `is listed in the library manifest as ${String(entry.id)} but missing` })
  }
  for (const path of inLibrary) {
    if (path === libraryManifest)
      continue
    const entry = listed.get(path)
    if (!entry) {
      findings.push({ path, reason: 'is in the motion library but not listed in its manifest' })
      continue
    }
    let identity: string
    try {
      identity = contentIdOf(read(path))
    }
    catch {
      findings.push({ path, reason: 'is not valid JSON' })
      continue
    }
    if (identity !== entry.contentId) {
      findings.push({ path, reason: `has changed since it was approved: it is ${identity}, the manifest lists ${String(entry.contentId)}` })
      continue
    }
    if (!provenanceProblem(entry.provenance))
      approved.add(path)
  }
  return { approved, findings }
}

/**
 * Every sign of unapproved motion in what ships. `files` are the repository's files, tracked or not, relative to the
 * root; `read` returns a file's text.
 */
export function findRecordedMotion(packages: readonly WorkspacePackage[], files: readonly string[], read: (path: string) => string): RecordedMotionFinding[] {
  const shipped = shippedPackages(packages)
  const findings: RecordedMotionFinding[] = []
  for (const entry of packages) {
    const chain = shipped.get(entry.dir)
    if (chain && (labPackages as readonly string[]).includes(entry.name))
      findings.push({ path: `${entry.dir}/package.json`, reason: `ships through ${chain.join(' -> ')}; the lab's packages hold the captured library and must not ship` })
  }
  const library = checkLibrary(files, read)
  findings.push(...library.findings)
  const shippedDirs = [...shipped.keys()].filter(dir => !packages.some(entry => entry.dir === dir && (labPackages as readonly string[]).includes(entry.name)))
  for (const path of files) {
    const dir = shippedDirs.find(candidate => path.startsWith(`${candidate}/`))
    if (!dir || testOnly.test(path.slice(dir.length + 1)))
      continue
    if (motionFile.test(path)) {
      findings.push({ path, reason: 'is a motion data file in a shipped package; ship motion through the curated library' })
      continue
    }
    if (path.startsWith(`${libraryDir}/`))
      continue
    if (!scannedText.test(path))
      continue
    const text = read(path)
    for (const specifier of importSpecifiers(text)) {
      if (labSpecifier.test(specifier))
        findings.push({ path, reason: `imports ${specifier}; the lab's packages must not ship` })
    }
    if (bodyMotionPackage.test(dir)) {
      const reason = numericTableIn(text)
      if (reason)
        findings.push({ path, reason })
    }
  }
  return findings
}
