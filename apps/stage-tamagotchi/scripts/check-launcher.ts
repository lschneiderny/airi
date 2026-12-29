import type { InferOutput } from 'valibot'

import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { join } from 'node:path'

import { array, boolean, integer, literal, minLength, minValue, number, object, pipe, safeParse, string, union } from 'valibot'
import { parseAst } from 'vite'

/** Update identities that a fork build must never carry. */
export interface DeniedIdentities {
  feedHosts: readonly string[]
  /** Key IDs of the updater: the start of the SHA-256 of a public key. */
  keyIds: readonly string[]
}

/**
 * Upstream's identities in the Git history of `ergo.config.ts`: its feed host, its first key (from 22da37b348), and the
 * key that replaced it (from 03a5ec718d). A later upstream key or a mirror of its feed is not in this list.
 */
export const upstreamIdentities: DeniedIdentities = {
  feedHosts: ['release-updates.airi.build'],
  keyIds: ['10441c43d435c5d5', '6094dad31d7b69ca'],
}

const launcherConfigSchema = object({
  disabled: boolean(),
  feedUrl: string(),
  /** `false` when Linux installs never look for a newer installer. The updater is off on macOS. */
  installers: object({ linux: union([string(), literal(false)]) }),
  maxLaunchAttempts: pipe(number(), integer(), minValue(1)),
  nativeVersion: pipe(number(), integer(), minValue(1)),
  product: pipe(string(), minLength(1)),
  trustedKeys: pipe(array(object({ keyId: string(), publicKey: string() })), minLength(1)),
})

/** The settings of a launcher that may ship. */
export type CheckedLauncherConfig = InferOutput<typeof launcherConfigSchema>

// NOTICE:
// This resolves the `@ergosphere-it/protocol` that the updater uses, because the app does not depend on it.
// `@ergosphere-it/electron` 0.0.17 does not export its key ID function.
// Source: `loadLauncherConfig` in node_modules/@ergosphere-it/electron/dist/config-*.mjs.
// Remove when `@ergosphere-it/electron` exports it, or when the app depends on the protocol package.
const requireFromUpdater = createRequire(createRequire(import.meta.url).resolve('@ergosphere-it/electron/config'))
const { trustedKeyFromPublicKey } = requireFromUpdater('@ergosphere-it/protocol') as {
  trustedKeyFromPublicKey: (text: string) => Promise<{ keyId: string, publicKey: string }>
}

interface SyntaxNode {
  type: string
  start: number
  end: number
  [field: string]: unknown
}

function isNode(value: unknown): value is SyntaxNode {
  return typeof value === 'object' && value !== null && typeof (value as SyntaxNode).type === 'string'
}

/** The node and everything in it. */
function descendants(node: SyntaxNode): SyntaxNode[] {
  return [node, ...Object.values(node).flat().filter(isNode).flatMap(descendants)]
}

/**
 * Reads the update config of a generated launcher, or returns nothing when the config is not certain. The launcher must
 * have the shape that `src/launcher/index.ts` builds to:
 *
 *   import { startLauncher } from "@ergosphere-it/electron/launcher"
 *   var config = { ...JSON... }
 *   startLauncher({ ...config, disabled: <expression>, launcherUrl: <expression> })
 *
 * A `startLauncher` from another module, any other option of the call, an accessor or a method as an option, and any other
 * use of `config` could replace the feed or the keys at run time.
 */
function readLauncherConfig(code: string) {
  const program: unknown = parseAst(code)
  const nodes = isNode(program) ? descendants(program) : []
  const uses = (name: unknown) => nodes.filter(node => node.type === 'Identifier' && node.name === name)

  const imports = nodes
    .filter(node => node.type === 'ImportDeclaration' && (node.source as SyntaxNode).value === '@ergosphere-it/electron/launcher')
    .flatMap(node => node.specifiers as SyntaxNode[])
    .filter(specifier => specifier.type === 'ImportSpecifier' && (specifier.imported as SyntaxNode).name === 'startLauncher' && (specifier.local as SyntaxNode).name === 'startLauncher')
  const calls = nodes.filter(node => node.type === 'CallExpression' && (node.callee as SyntaxNode).name === 'startLauncher')
  const [options, ...otherArguments] = calls.flatMap(call => call.arguments as SyntaxNode[])
  // The import specifier has two identifiers, its imported and its local name. The call is the only other use.
  if (imports.length !== 1 || calls.length !== 1 || uses('startLauncher').length !== 3 || otherArguments.length > 0 || options?.type !== 'ObjectExpression')
    return

  const [spread, ...overrides] = options.properties as SyntaxNode[]
  const overridden = overrides.map(property => property.type === 'Property' && property.kind === 'init' && !property.method && !property.computed && (property.key as SyntaxNode).name)
  if (spread?.type !== 'SpreadElement' || new Set(overridden).size !== overridden.length || overridden.some(name => name !== 'disabled' && name !== 'launcherUrl'))
    return

  const config = spread.argument as SyntaxNode
  const declarations = nodes.filter(node => node.type === 'VariableDeclarator' && (node.id as SyntaxNode).name === config.name)
  const reads = nodes.filter(node => node.type === 'MemberExpression' && !node.computed && (node.object as SyntaxNode).name === config.name && (node.property as SyntaxNode).name === 'disabled')
  // The declaration, the spread, and reads of `config.disabled`.
  if (config.type !== 'Identifier' || declarations.length !== 1 || uses(config.name).length !== 2 + reads.length)
    return

  const value = declarations[0].init as SyntaxNode | null
  const parsed = safeParse(launcherConfigSchema, value && JSON.parse(code.slice(value.start, value.end)))
  return parsed.success ? parsed.output : undefined
}

/**
 * Returns why a generated launcher must not ship. The update switch does not matter: a disabled launcher must not carry
 * a denied identity either. Messages hold no key, because the code or a key could otherwise reach a build log.
 */
export async function launcherProblems(code: string, denied: DeniedIdentities = upstreamIdentities): Promise<string[]> {
  try {
    const config = readLauncherConfig(code)
    if (!config)
      return ['the update config is not certain']

    const problems: string[] = []
    // A trailing dot names the same host.
    if (denied.feedHosts.includes(new URL(config.feedUrl).hostname.replace(/\.$/, '')))
      problems.push('the feed host is upstream\'s')

    for (const { keyId, publicKey } of config.trustedKeys) {
      const actual = await trustedKeyFromPublicKey(`-----BEGIN PUBLIC KEY-----\n${publicKey}\n-----END PUBLIC KEY-----`)
      if (denied.keyIds.includes(keyId))
        problems.push('a trusted key declares the ID of an upstream key')
      if (denied.keyIds.includes(actual.keyId))
        problems.push('a trusted key is an upstream key')
      if (actual.keyId !== keyId || actual.publicKey !== publicKey)
        problems.push('a trusted key does not match its ID')
    }
    return problems
  }
  catch {
    // The errors of the parsers quote the code, so they are dropped.
    return ['the update config is not readable']
  }
}

/** Returns the settings of the launcher that `electron-vite build` wrote to `out/`. Throws unless it may ship. */
export async function checkLauncher(projectDir: string): Promise<CheckedLauncherConfig> {
  const path = join(projectDir, 'out/launcher/index.mjs')
  const code = await readFile(path, 'utf8').catch(() => {
    throw new Error(`[check-launcher] cannot read ${path}. Build the app first.`)
  })
  const problems = await launcherProblems(code)
  const config = problems.length > 0 ? undefined : readLauncherConfig(code)
  if (!config)
    throw new Error(`[check-launcher] ${path} must not ship: ${problems.join('; ')}.`)
  return config
}
