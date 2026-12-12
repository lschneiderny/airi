/**
 * The check that the shipped app holds no recorded 3D take: the character's body motion is generated, and capture only
 * fits its constants (docs/ai/adr/2026-12-05-generated-motion.md). `scripts/dev-tools/recorded-motion.test.ts` runs it
 * on the repository.
 *
 * It looks for three signs of a take:
 * - the lab's packages, which hold the captured library and its readers, in the shipped app's workspace dependencies,
 *   or a source of a shipped package importing them by path;
 * - an MMD or BVH motion file (`.vmd`, `.vpd`, `.bvh`) in a shipped package;
 * - a long numeric table, or a file thick with numbers, in the packages that move the 3D body.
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
export const bodyMotionPackage = /^packages\/(?:motion-driver-[^/]+|stage-ui-mmd)$/

const motionFile = /\.(?:vmd|vpd|bvh)$/i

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
 * package, any package source, which may import the lab by path, any manifest, and any motion file.
 */
export const recordedMotionGuarded = /^(?:packages\/(?:motion-driver-[^/]+|stage-ui-mmd)\/.+|(?:packages|apps)\/.+\.(?:[cm]?[jt]sx?|vue|vmd|vpd|bvh)|(?:packages|apps)\/[^/]+\/package\.json)$/i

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
 * Every sign of a recorded take in what ships. `files` are the repository's files, tracked or not, relative to the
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
  const shippedDirs = [...shipped.keys()].filter(dir => !packages.some(entry => entry.dir === dir && (labPackages as readonly string[]).includes(entry.name)))
  for (const path of files) {
    const dir = shippedDirs.find(candidate => path.startsWith(`${candidate}/`))
    if (!dir || testOnly.test(path.slice(dir.length + 1)))
      continue
    if (motionFile.test(path)) {
      findings.push({ path, reason: 'is a motion data file in a shipped package' })
      continue
    }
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
