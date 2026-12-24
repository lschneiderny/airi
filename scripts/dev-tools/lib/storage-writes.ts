import { readFileSync } from 'node:fs'
import { join, posix } from 'node:path'

import ts from 'typescript'

/** `client` is a row of the client databases, which `StorageLocation` of the state registry describes. */
export type StorageArea = 'localStorage' | 'sessionStorage' | 'indexedDB' | 'client' | 'opfs' | 'cacheStorage'

/** One store of a client database; `profile` is the database of any local profile. */
export interface ClientStore {
  database: 'profile' | 'device' | 'blobs'
  store: string
}

export type StorageWriteKey
  = | { exact: string }
    | { prefix: string, suffix?: string }
    | { perModel: string }
  /** An IndexedDB driver: its database, its object store when the scan resolves it, and its `base` as a key prefix. */
    | { database: string, store?: string, prefix?: string }
    /** A key the scan cannot resolve; `unresolved` is the key expression. */
    | { unresolved: string }

export interface StorageWriteSite {
  /** Repository path with `/` separators. */
  file: string
  line: number
  area: StorageArea
  /**
   * `write` stores a key, which may not be a `legacy` location. `remove` deletes one, and `open` creates an IndexedDB
   * driver, as a migration from an older database does; both may reach a `legacy` location. `declare` declares a client
   * setting, which a file also does to read it or to delete an old one, so it needs a registration but no writer.
   */
  operation: 'write' | 'remove' | 'open' | 'declare'
  /** The store that a `client` site reaches. */
  client?: ClientStore
  key: StorageWriteKey
}

/** Reads a repository file by its repository path, or returns `undefined` when it does not exist. */
export type ReadRepositoryFile = (path: string) => string | undefined

/**
 * The renderer sources the storage write scan reads. `pnpm verify` runs the scan when one of them changes
 * (`fileGuards` in `verify-plan.ts`), also for the files the scan then leaves out, such as tests and stories.
 */
export const storageWritesScanned = /^(?:packages\/[^/]+\/src|apps\/stage-tamagotchi\/src\/renderer)\/.+\.(?:ts|vue)$/

/** Composables that store under their first argument, with the area they store in. */
const keyedHooks = new Map<string, StorageArea>([
  ['useLocalStorage', 'localStorage'],
  ['useSessionStorage', 'sessionStorage'],
  ['useStorage', 'localStorage'],
  ['useLocalStorageManualReset', 'localStorage'],
  ['useVersionedLocalStorage', 'localStorage'],
  ['useVersionedLocalStorageManualReset', 'localStorage'],
  ['useSettingsDocument', 'localStorage'],
])
/** Composables that store under their second argument, an unscoped key, once per display model. */
const perModelHooks = new Set(['useModelScopedLocalStorage', 'useModelScopedLocalStorageManualReset'])
const profileSettings: ClientStore = { database: 'profile', store: 'settings' }
const deviceSettings: ClientStore = { database: 'device', store: 'device_settings' }
/** Functions of the client storage that take a stored key first, and the store they reach. */
const clientKeyFunctions = new Map<string, { client: ClientStore, operation: 'write' | 'remove' }>([
  ['useProfileSetting', { client: profileSettings, operation: 'write' }],
  ['useVersionedProfileSetting', { client: profileSettings, operation: 'write' }],
  ['setProfileSettingValue', { client: profileSettings, operation: 'write' }],
  ['softDeleteProfileSetting', { client: profileSettings, operation: 'remove' }],
  ['removeProfileSettingPrefix', { client: profileSettings, operation: 'remove' }],
  ['useDeviceSetting', { client: deviceSettings, operation: 'write' }],
  ['useVersionedDeviceSetting', { client: deviceSettings, operation: 'write' }],
  ['setDeviceSettingValue', { client: deviceSettings, operation: 'write' }],
  ['deleteDeviceSetting', { client: deviceSettings, operation: 'remove' }],
])
/** Declarations of a client setting, `<feature>.<name>`, or of a family of settings, `<feature>.`. */
const settingDeclarations = new Map([['defineProfileSetting', profileSettings], ['defineDeviceSetting', deviceSettings]])
const settingFamilies = new Map([['defineProfileSettingFamily', profileSettings], ['defineDeviceSettingFamily', deviceSettings]])
/** Functions that write rows of a cached table under keys that they take from the records. */
const clientTableFunctions = new Map<string, ClientStore>([
  ['useProfileCharactersRef', { database: 'profile', store: 'characters' }],
  ['writeCachedCharactersMap', { database: 'profile', store: 'characters' }],
  ['writeCachedToolCards', { database: 'profile', store: 'tool_cards' }],
  ['putCachedToolCard', { database: 'profile', store: 'tool_cards' }],
])
/** The functions that open a client database, and the write methods of its tables. */
const clientDatabaseFunctions = new Map<string, ClientStore['database']>([['profileDatabase', 'profile'], ['deviceDatabase', 'device'], ['blobsDatabase', 'blobs']])
const tableMethods = new Map<string, 'write' | 'remove'>([
  ['put', 'write'],
  ['add', 'write'],
  ['bulkPut', 'write'],
  ['bulkAdd', 'write'],
  ['update', 'write'],
  ['delete', 'remove'],
  ['bulkDelete', 'remove'],
  ['clear', 'remove'],
])
/** VueUse color mode composables: their `storageKey` option, else VueUse's default key. */
const colorModeHooks = new Set(['useDark', 'useColorMode'])
const defaultColorModeKey = 'vueuse-color-scheme'
/** The client storage entry, whose constants, such as the key prefixes of `blobs`, other packages build keys from. */
const clientStorageModule = '@proj-airi/stage-shared/storage'
const clientStorageDirectory = 'packages/stage-shared/src/storage'
/** The defaults of unstorage's IndexedDB driver. */
const defaultDatabase = 'keyval-store'
const defaultStore = 'keyval'

function unwrap(node: ts.Expression): ts.Expression {
  while (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isSatisfiesExpression(node) || ts.isNonNullExpression(node) || ts.isTypeAssertionExpression(node))
    node = node.expression
  return node
}

interface FileContext {
  path: string
  /** Module-level `const` initializers by name; a name declared more than once maps to `undefined`. */
  constants: Map<string, ts.Expression | undefined>
  /** Module-level names that a `const` object pattern binds, with the element that binds each. */
  destructured: Map<string, ts.BindingElement>
  /** Imported bindings by local name. */
  imports: Map<string, { specifier: string, name: string }>
  /** Names declared with the DOM `Storage` type, such as a `storage: Storage` parameter. */
  webStorageNames: Set<string>
}

function contextOf(path: string, file: ts.SourceFile): FileContext {
  const context: FileContext = { path, constants: new Map(), destructured: new Map(), imports: new Map(), webStorageNames: new Set() }
  let importsStorageType = false
  const typed: string[] = []
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier) && node.importClause) {
      const bindings = node.importClause.namedBindings
      if (bindings && ts.isNamedImports(bindings)) {
        for (const element of bindings.elements) {
          context.imports.set(element.name.text, { specifier: node.moduleSpecifier.text, name: (element.propertyName ?? element.name).text })
          if (element.name.text === 'Storage')
            importsStorageType = true
        }
      }
    }
    // A re-export forwards a name just as an import does.
    if (ts.isExportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier) && node.exportClause && ts.isNamedExports(node.exportClause)) {
      for (const element of node.exportClause.elements)
        context.imports.set(element.name.text, { specifier: node.moduleSpecifier.text, name: (element.propertyName ?? element.name).text })
    }
    if (ts.isVariableDeclaration(node) && node.initializer && ts.getCombinedNodeFlags(node) & ts.NodeFlags.Const
      && ts.isVariableStatement(node.parent.parent) && ts.isSourceFile(node.parent.parent.parent)) {
      if (ts.isIdentifier(node.name)) {
        const name = node.name.text
        context.constants.set(name, context.constants.has(name) ? undefined : node.initializer)
      }
      else if (ts.isObjectBindingPattern(node.name)) {
        for (const element of node.name.elements) {
          if (ts.isIdentifier(element.name))
            context.destructured.set(element.name.text, element)
        }
      }
    }
    if ((ts.isParameter(node) || ts.isVariableDeclaration(node)) && ts.isIdentifier(node.name) && node.type && ts.isTypeReferenceNode(node.type)
      && ts.isIdentifier(node.type.typeName) && node.type.typeName.text === 'Storage') {
      typed.push(node.name.text)
    }
    ts.forEachChild(node, visit)
  }
  visit(file)
  // unstorage exports a `Storage` type too; only the DOM type has `setItem` with a string key.
  if (!importsStorageType)
    typed.forEach(name => context.webStorageNames.add(name))
  return context
}

type Resolved = { exact: string } | { prefix: string, suffix?: string } | undefined

/** Whether a declared name or binding pattern binds `name`. */
function binds(node: ts.BindingName, name: string): boolean {
  if (ts.isIdentifier(node))
    return node.text === name
  return node.elements.some(element => !ts.isOmittedExpression(element) && binds(element.name, name))
}

/**
 * The nearest declaration of `name` in a scope that encloses `node`, below the module scope: the initializer of a
 * `const`, the element of a `const` object pattern, or `shadowed` for a parameter, a loop or catch variable, a `let` or
 * `var`, or a local function or class.
 * Returns `undefined` when no such scope declares it, so only the module scope or an import can.
 */
function localBinding(node: ts.Node, name: string): ts.Expression | ts.BindingElement | 'shadowed' | undefined {
  for (let scope = node.parent; scope && !ts.isSourceFile(scope); scope = scope.parent) {
    if (ts.isFunctionLike(scope) && scope.parameters.some(parameter => binds(parameter.name, name)))
      return 'shadowed'
    if ((ts.isForOfStatement(scope) || ts.isForInStatement(scope) || ts.isForStatement(scope)) && scope.initializer
      && ts.isVariableDeclarationList(scope.initializer) && scope.initializer.declarations.some(declaration => binds(declaration.name, name))) {
      return 'shadowed'
    }
    if (ts.isCatchClause(scope) && scope.variableDeclaration && binds(scope.variableDeclaration.name, name))
      return 'shadowed'
    if (!ts.isBlock(scope) && !ts.isCaseClause(scope) && !ts.isDefaultClause(scope))
      continue
    for (const statement of scope.statements) {
      if ((ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement)) && statement.name?.text === name)
        return 'shadowed'
      if (!ts.isVariableStatement(statement))
        continue
      const declaration = statement.declarationList.declarations.find(candidate => binds(candidate.name, name))
      if (!declaration)
        continue
      if (!(statement.declarationList.flags & ts.NodeFlags.Const) || !declaration.initializer)
        return 'shadowed'
      if (ts.isIdentifier(declaration.name))
        return declaration.initializer
      const element = ts.isObjectBindingPattern(declaration.name) && declaration.name.elements.find(candidate => ts.isIdentifier(candidate.name) && candidate.name.text === name)
      return element || 'shadowed'
    }
  }
  return undefined
}

class KeyResolver {
  private readonly contexts = new Map<string, FileContext | undefined>()

  constructor(private readonly read: ReadRepositoryFile) {}

  add(path: string, file: ts.SourceFile): FileContext {
    const context = contextOf(path, file)
    this.contexts.set(path, context)
    return context
  }

  private load(path: string): FileContext | undefined {
    if (!this.contexts.has(path)) {
      const source = this.read(path)
      this.contexts.set(path, source === undefined ? undefined : contextOf(path, ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true)))
    }
    return this.contexts.get(path)
  }

  /** The module that a relative import or the client storage entry names, as `.ts` or `/index.ts`. */
  private imported(context: FileContext, name: string): { context: FileContext, name: string } | undefined {
    const binding = context.imports.get(name)
    if (!binding || (!binding.specifier.startsWith('.') && binding.specifier !== clientStorageModule))
      return undefined
    const base = binding.specifier === clientStorageModule ? clientStorageDirectory : posix.join(posix.dirname(context.path), binding.specifier)
    for (const candidate of [`${base}.ts`, `${base}/index.ts`, base]) {
      const target = this.load(candidate)
      if (target)
        return { context: target, name: binding.name }
    }
    return undefined
  }

  /** The constant expression that `node` names, found through its enclosing scopes first. */
  private named(context: FileContext, node: ts.Identifier, seen: Set<string>): { context: FileContext, value: ts.Expression } | undefined {
    const local = localBinding(node, node.text)
    if (local === 'shadowed' || (local && ts.isBindingElement(local)))
      return undefined
    if (!local)
      return this.constant(context, node.text, seen)
    const id = `${context.path}@${local.pos}`
    if (seen.has(id))
      return undefined
    seen.add(id)
    return { context, value: local }
  }

  private constant(context: FileContext, name: string, seen: Set<string>): { context: FileContext, value: ts.Expression } | undefined {
    const id = `${context.path}#${name}`
    if (seen.has(id))
      return undefined
    seen.add(id)
    const value = context.constants.get(name)
    if (value)
      return { context, value }
    const target = this.imported(context, name)
    return target ? this.constant(target.context, target.name, seen) : undefined
  }

  /** The object literal a constant expression stands for, such as an `as const` table of keys. */
  private object(context: FileContext, node: ts.Expression, seen: Set<string>): { context: FileContext, value: ts.ObjectLiteralExpression } | undefined {
    node = unwrap(node)
    if (ts.isObjectLiteralExpression(node))
      return { context, value: node }
    if (ts.isIdentifier(node)) {
      const found = this.named(context, node, seen)
      return found ? this.object(found.context, found.value, seen) : undefined
    }
    return undefined
  }

  resolve(context: FileContext, node: ts.Expression, seen = new Set<string>()): Resolved {
    node = unwrap(node)
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node))
      return { exact: node.text }
    if (ts.isTemplateExpression(node)) {
      let text = node.head.text
      for (const span of node.templateSpans) {
        const part = this.resolve(context, span.expression, seen)
        if (!part || !('exact' in part)) {
          const suffix = node.templateSpans.at(-1)?.literal.text
          return text ? { prefix: part && 'prefix' in part ? text + part.prefix : text, ...(suffix ? { suffix } : {}) } : undefined
        }
        text += part.exact + span.literal.text
      }
      return { exact: text }
    }
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
      const left = this.resolve(context, node.left, seen)
      if (!left || !('exact' in left))
        return left
      const right = this.resolve(context, node.right, seen)
      if (!right)
        return left.exact ? { prefix: left.exact } : undefined
      return 'exact' in right ? { exact: left.exact + right.exact } : { prefix: left.exact + right.prefix }
    }
    if (ts.isIdentifier(node)) {
      const found = this.named(context, node, seen)
      return found ? this.resolve(found.context, found.value, seen) : undefined
    }
    if (ts.isCallExpression(node))
      return this.settingKey(context, node, seen)
    if (ts.isPropertyAccessExpression(node)) {
      const owner = this.object(context, node.expression, seen)
      const property = owner?.value.properties.find((candidate): candidate is ts.PropertyAssignment =>
        ts.isPropertyAssignment(candidate) && (ts.isIdentifier(candidate.name) || ts.isStringLiteral(candidate.name)) && candidate.name.text === node.name.text)
      return owner && property ? this.resolve(owner.context, property.initializer, seen) : undefined
    }
    return undefined
  }

  /** The key that a call to a setting declaration, or to the function that a family declaration returns, gives. */
  private settingKey(context: FileContext, call: ts.CallExpression, seen: Set<string>): Resolved {
    const callee = unwrap(call.expression)
    if (!ts.isIdentifier(callee))
      return undefined
    if (settingDeclarations.has(callee.text) && call.arguments.length >= 2)
      return this.settingName(context, call.arguments[0], context, call.arguments[1], seen)
    const found = this.named(context, callee, new Set(seen))
    const family = found && unwrap(found.value)
    if (!family || !ts.isCallExpression(family) || !settingFamilies.has(calleeName(family) ?? '') || !family.arguments[0] || !call.arguments[0])
      return undefined
    return this.settingName(found.context, family.arguments[0], context, call.arguments[0], seen)
  }

  private settingName(featureContext: FileContext, feature: ts.Expression, nameContext: FileContext, name: ts.Expression, seen: Set<string>): Resolved {
    const head = this.resolve(featureContext, feature, new Set(seen))
    const tail = this.resolve(nameContext, name, new Set(seen))
    if (head && 'exact' in head)
      return tail && 'exact' in tail ? { exact: `${head.exact}.${tail.exact}` } : { prefix: `${head.exact}.${tail?.prefix ?? ''}` }
    // The feature is known only at run time, as in a factory. The name still narrows the key.
    return tail && 'exact' in tail ? { prefix: '', suffix: `.${tail.exact}` } : undefined
  }

  /**
   * The client database store that a table expression reaches: `blobsDatabase().files`, a constant or an arrow function
   * that gives such a table, a table that a `const` takes out of its database by name, or a call of a function that
   * takes the store name, as the unstorage mounts do.
   */
  clientStore(context: FileContext, node: ts.Expression, storeArguments = new Map<string, string>(), seen = new Set<string>()): ClientStore | undefined {
    node = unwrap(node)
    if (ts.isArrowFunction(node))
      return ts.isBlock(node.body) ? undefined : this.clientStore(context, node.body, storeArguments, seen)
    if (ts.isIdentifier(node)) {
      const element = localBinding(node, node.text) ?? context.destructured.get(node.text)
      if (typeof element === 'object' && ts.isBindingElement(element)) {
        const property = element.propertyName ?? element.name
        const declaration = element.parent.parent
        const database = ts.isVariableDeclaration(declaration) && declaration.initializer && this.clientDatabase(context, declaration.initializer, seen)
        return database && ts.isIdentifier(property) ? { database, store: property.text } : undefined
      }
      const found = this.named(context, node, seen)
      return found && this.clientStore(found.context, found.value, storeArguments, seen)
    }
    if (ts.isCallExpression(node) && ts.isIdentifier(unwrap(node.expression))) {
      const found = this.named(context, unwrap(node.expression) as ts.Identifier, seen)
      const target = found && unwrap(found.value)
      if (!target || !ts.isArrowFunction(target))
        return undefined
      const passed = new Map<string, string>()
      target.parameters.forEach((parameter, index) => {
        const argument = (node as ts.CallExpression).arguments[index]
        const value = argument && this.resolve(context, argument)
        if (ts.isIdentifier(parameter.name) && value && 'exact' in value)
          passed.set(parameter.name.text, value.exact)
      })
      return this.clientStore(found.context, target, passed, seen)
    }
    if (!ts.isPropertyAccessExpression(node) && !ts.isElementAccessExpression(node))
      return undefined
    const database = this.clientDatabase(context, node.expression, seen)
    if (!database)
      return undefined
    if (ts.isPropertyAccessExpression(node))
      return { database, store: node.name.text }
    const name = unwrap(node.argumentExpression)
    const resolved = this.resolve(context, name)
    const store = ts.isIdentifier(name) && storeArguments.has(name.text)
      ? storeArguments.get(name.text)
      : resolved && 'exact' in resolved ? resolved.exact : undefined
    return store === undefined ? undefined : { database, store }
  }

  private clientDatabase(context: FileContext, node: ts.Expression, seen: Set<string>): ClientStore['database'] | undefined {
    node = unwrap(node)
    if (ts.isCallExpression(node))
      return clientDatabaseFunctions.get(calleeName(node) ?? '')
    const found = ts.isIdentifier(node) ? this.named(context, node, seen) : undefined
    return found && this.clientDatabase(found.context, found.value, seen)
  }

  /**
   * Every key that `node` can be. Besides {@link resolve}, a name bound by a `for...of` loop over a key list or key
   * table is each of its keys, and a parameter of a function in the file is each argument that the file passes it.
   * Returns an empty list when any of them does not resolve.
   */
  resolveAll(context: FileContext, node: ts.Expression, depth = 0): Exclude<Resolved, undefined>[] {
    node = unwrap(node)
    if (ts.isTemplateExpression(node) && depth <= 3) {
      let values = [node.head.text]
      for (const span of node.templateSpans) {
        const parts = this.resolveAll(context, span.expression, depth + 1)
        if (!parts.length || parts.some(part => !('exact' in part))) {
          values = []
          break
        }
        values = values.flatMap(value => parts.flatMap(part => 'exact' in part ? [value + part.exact + span.literal.text] : []))
      }
      if (values.length)
        return values.map(exact => ({ exact }))
    }
    const single = this.resolve(context, node)
    if (single)
      return [single]
    if (!ts.isIdentifier(node) || depth > 3)
      return []
    const name = node.text
    for (let scope: ts.Node | undefined = node.parent; scope; scope = scope.parent) {
      if (ts.isForOfStatement(scope)) {
        const loop = loopValues(scope, name)
        if (!loop)
          continue
        const { iterated } = loop
        let items: readonly (ts.Expression | undefined)[] | undefined
        if (!loop.entries && ts.isArrayLiteralExpression(iterated))
          items = iterated.elements
        if (ts.isCallExpression(iterated) && ts.isPropertyAccessExpression(iterated.expression) && ts.isIdentifier(iterated.expression.expression)
          && iterated.expression.expression.text === 'Object' && iterated.expression.name.text === (loop.entries ? 'entries' : 'values') && iterated.arguments[0]) {
          const table = this.object(context, iterated.arguments[0], new Set())
          items = table?.value.properties.map(property => ts.isPropertyAssignment(property) ? property.initializer : undefined)
        }
        return items ? this.allOrNothing(items.map(item => item ? this.resolveAll(context, item, depth + 1) : [])) : []
      }
      if (ts.isFunctionLike(scope)) {
        const index = scope.parameters.findIndex(parameter => ts.isIdentifier(parameter.name) && parameter.name.text === name)
        if (index < 0)
          continue
        const callee = functionName(scope)
        const root = scope.getSourceFile()
        const calls: ts.CallExpression[] = []
        const collect = (child: ts.Node): void => {
          if (ts.isCallExpression(child) && callee && calleeName(child) === callee)
            calls.push(child)
          ts.forEachChild(child, collect)
        }
        collect(root)
        if (!calls.length || calls.some(call => !call.arguments[index]))
          return []
        return this.allOrNothing(calls.map(call => this.resolveAll(context, call.arguments[index], depth + 1)))
      }
    }
    return []
  }

  private allOrNothing(lists: Exclude<Resolved, undefined>[][]): Exclude<Resolved, undefined>[] {
    return lists.some(list => !list.length) ? [] : lists.flat()
  }
}

/** The values a `for...of` loop binds to `name`: an array of keys, or `Object.values` or `Object.entries` of a key table. */
function loopValues(loop: ts.ForOfStatement, name: string): { entries: boolean, iterated: ts.Expression } | undefined {
  const list = loop.initializer
  if (!ts.isVariableDeclarationList(list) || list.declarations.length !== 1)
    return undefined
  const binding = list.declarations[0].name
  const iterated = unwrap(loop.expression)
  if (ts.isIdentifier(binding) && binding.text === name)
    return { entries: false, iterated }
  // `for (const [field, key] of Object.entries(table))` binds the values to the second element.
  if (ts.isArrayBindingPattern(binding)) {
    const second = binding.elements[1]
    if (second && ts.isBindingElement(second) && ts.isIdentifier(second.name) && second.name.text === name)
      return { entries: true, iterated }
  }
  return undefined
}

function functionName(node: ts.SignatureDeclaration): string | undefined {
  if (ts.isFunctionDeclaration(node))
    return node.name?.text
  if ((ts.isArrowFunction(node) || ts.isFunctionExpression(node)) && ts.isVariableDeclaration(node.parent) && ts.isIdentifier(node.parent.name))
    return node.parent.name.text
  return undefined
}

function calleeName(call: ts.CallExpression): string | undefined {
  const callee = unwrap(call.expression)
  return ts.isIdentifier(callee) ? callee.text : undefined
}

/** `localStorage`, `window.sessionStorage`, `globalThis.localStorage`, or a name typed as the DOM `Storage`. */
function webStorageArea(node: ts.Expression, context: FileContext): 'localStorage' | 'sessionStorage' | undefined {
  node = unwrap(node)
  let name: string | undefined
  if (ts.isIdentifier(node))
    name = node.text
  else if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression) && ['window', 'globalThis', 'self'].includes(node.expression.text))
    name = node.name.text
  if (name === 'localStorage' || name === 'sessionStorage')
    return name
  // A `Storage` parameter is localStorage in every caller of the renderer.
  if (ts.isIdentifier(node) && context.webStorageNames.has(node.text))
    return 'localStorage'
  return undefined
}

function optionProperty(options: ts.Expression | undefined, name: string): ts.Expression | undefined {
  if (!options)
    return undefined
  options = unwrap(options)
  if (!ts.isObjectLiteralExpression(options))
    return undefined
  const property = options.properties.find(candidate => candidate.name && ts.isIdentifier(candidate.name) && candidate.name.text === name)
  if (property && ts.isPropertyAssignment(property))
    return property.initializer
  if (property && ts.isShorthandPropertyAssignment(property))
    return property.name
  return undefined
}

/** The `<script>` blocks of a `.vue` file, padded with blank lines so positions keep their line numbers. */
function vueScript(source: string): string {
  const lines = source.split('\n').map(() => '')
  const blocks = /<script\b[^>]*>([\s\S]*?)<\/script>/g
  for (const match of source.matchAll(blocks)) {
    const start = source.slice(0, match.index + match[0].indexOf('>') + 1).split('\n').length - 1
    match[1].split('\n').forEach((line, offset) => {
      lines[start + offset] = line
    })
  }
  return lines.join('\n')
}

/**
 * The storage write sites of one source file. A `.vue` file is scanned through its script blocks. Keys resolve through
 * string literals, template literals (a prefix up to the first part that does not resolve), `const` declarations that
 * the name's scope reaches, and constants or `as const` object members that a relative import names.
 */
export function findStorageWrites(path: string, source: string, read: ReadRepositoryFile = () => undefined): StorageWriteSite[] {
  const script = path.endsWith('.vue') ? vueScript(source) : source
  const file = ts.createSourceFile(path, script, ts.ScriptTarget.Latest, true, path.endsWith('.vue') ? ts.ScriptKind.TS : undefined)
  const resolver = new KeyResolver(read)
  const context = resolver.add(path, file)
  const sites: StorageWriteSite[] = []
  const add = (node: ts.Node, area: StorageArea, operation: StorageWriteSite['operation'], keys: StorageWriteKey | StorageWriteKey[], client?: ClientStore): void => {
    const line = file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1
    for (const key of Array.isArray(keys) ? keys : [keys])
      sites.push({ file: path, line, area, operation, ...(client ? { client } : {}), key })
  }
  const keysOf = (node: ts.Expression | undefined): StorageWriteKey[] => {
    if (!node)
      return [{ unresolved: '' }]
    const expression = unwrap(node)
    if (ts.isCallExpression(expression) && calleeName(expression) === 'modelScopedStorageKey') {
      return keysOf(expression.arguments[1]).map(key => 'exact' in key ? { perModel: key.exact } : key)
    }
    const keys = resolver.resolveAll(context, node)
    return keys.length ? keys : [{ unresolved: node.getText(file) }]
  }
  /** The keys of the rows that a table write passes: its key argument, or the `key` or `id` of each record literal. */
  const rowKeysOf = (method: string, argument: ts.Expression | undefined): StorageWriteKey[] => {
    if (!argument)
      return [{ unresolved: `${method}()` }]
    if (method === 'update' || method === 'delete')
      return keysOf(argument)
    const value = unwrap(argument)
    const rows = method.startsWith('bulk') && ts.isArrayLiteralExpression(value) ? [...value.elements] : [argument]
    return rows.flatMap((row) => {
      if (method === 'bulkDelete')
        return keysOf(row)
      const key = optionProperty(row, 'key') ?? optionProperty(row, 'id')
      return key ? keysOf(key) : [{ unresolved: row.getText(file) }]
    })
  }
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const name = calleeName(node)
      const clientKey = name ? clientKeyFunctions.get(name) : undefined
      const declaration = name ? settingDeclarations.get(name) : undefined
      const family = name ? settingFamilies.get(name) : undefined
      const clientTable = name ? clientTableFunctions.get(name) : undefined
      if (clientKey) {
        const keys = keysOf(node.arguments[0])
        const covered = name === 'removeProfileSettingPrefix' ? keys.map(key => 'exact' in key ? { prefix: key.exact } : key) : keys
        add(node, 'client', clientKey.operation, covered, clientKey.client)
      }
      else if (declaration) {
        add(node, 'client', 'declare', keysOf(node), declaration)
      }
      else if (family) {
        add(node, 'client', 'declare', keysOf(node.arguments[0]).map(key => 'exact' in key ? { prefix: `${key.exact}.` } : key), family)
      }
      else if (clientTable) {
        add(node, 'client', 'write', { unresolved: node.getText(file) }, clientTable)
      }
      else if (name === 'useModelScopedSetting') {
        add(node, 'client', 'write', keysOf(node.arguments[1]).map(key => 'exact' in key ? { perModel: key.exact } : key), profileSettings)
      }
      else if (name === 'createClientDbDriver') {
        const table = optionProperty(node.arguments[0], 'table')
        const prefix = optionProperty(node.arguments[0], 'keyPrefix')
        const client = table && resolver.clientStore(context, table)
        const base = prefix ? resolver.resolve(context, prefix) : { exact: '' }
        if (client && base && 'exact' in base)
          add(node, 'client', 'open', { prefix: base.exact }, client)
        else
          add(node, 'client', 'open', { unresolved: node.arguments[0]?.getText(file) ?? '' })
      }
      else if (name && keyedHooks.has(name)) {
        const storage = name === 'useStorage' ? node.arguments[2] && webStorageArea(node.arguments[2], context) : undefined
        add(node, storage ?? keyedHooks.get(name)!, 'write', keysOf(node.arguments[0]))
      }
      else if (name && perModelHooks.has(name)) {
        add(node, 'localStorage', 'write', keysOf(node.arguments[1]).map(key => 'exact' in key ? { perModel: key.exact } : key))
      }
      else if (name && colorModeHooks.has(name)) {
        const storageKey = optionProperty(node.arguments[0], 'storageKey')
        if (!storageKey || unwrap(storageKey).kind !== ts.SyntaxKind.NullKeyword)
          add(node, 'localStorage', 'write', storageKey ? keysOf(storageKey) : { exact: defaultColorModeKey })
      }
      else if (name === 'indexedDbDriver') {
        const options = node.arguments[0]
        const database = optionProperty(options, 'dbName')
        const store = optionProperty(options, 'storeName')
        const base = optionProperty(options, 'base')
        const resolvedDatabase = database ? resolver.resolve(context, database) : { exact: defaultDatabase }
        const resolvedStore = store ? resolver.resolve(context, store) : { exact: defaultStore }
        const resolvedBase = base ? resolver.resolve(context, base) : undefined
        if (!resolvedDatabase || !('exact' in resolvedDatabase) || (base && !resolvedBase)) {
          add(node, 'indexedDB', 'open', { unresolved: options?.getText(file) ?? '' })
        }
        else {
          add(node, 'indexedDB', 'open', {
            database: resolvedDatabase.exact,
            ...(resolvedStore && 'exact' in resolvedStore ? { store: resolvedStore.exact } : {}),
            ...(resolvedBase ? { prefix: `${'exact' in resolvedBase ? resolvedBase.exact : resolvedBase.prefix}:` } : {}),
          })
        }
      }
      else if (ts.isPropertyAccessExpression(node.expression)) {
        const method = node.expression.name.text
        const receiver = node.expression.expression
        const area = webStorageArea(receiver, context)
        const tableOperation = tableMethods.get(method)
        const client = tableOperation && resolver.clientStore(context, receiver)
        if (tableOperation && client)
          add(node, 'client', tableOperation, rowKeysOf(method, node.arguments[0]), client)
        if (area && (method === 'setItem' || method === 'removeItem'))
          add(node, area, method === 'setItem' ? 'write' : 'remove', keysOf(node.arguments[0]))
        if (method === 'getDirectory' && ts.isPropertyAccessExpression(receiver) && receiver.name.text === 'storage')
          add(node, 'opfs', 'write', { unresolved: 'navigator.storage.getDirectory()' })
        if (method === 'open' && ts.isIdentifier(receiver) && receiver.text === 'caches')
          add(node, 'cacheStorage', 'write', keysOf(node.arguments[0]))
      }
    }
    // `localStorage[key] = value`, `localStorage.key = value`, and `delete localStorage[key]`.
    const target = ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken
      ? node.left
      : ts.isDeleteExpression(node) ? node.expression : undefined
    if (target && (ts.isElementAccessExpression(target) || ts.isPropertyAccessExpression(target))) {
      const area = webStorageArea(target.expression, context)
      if (area) {
        const key = ts.isElementAccessExpression(target) ? keysOf(target.argumentExpression) : { exact: target.name.text }
        add(node, area, ts.isDeleteExpression(node) ? 'remove' : 'write', key)
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(file)
  return sites
}

export type RegistryLocation = Record<string, string | boolean>

export interface RegistrySource {
  id: string
  tier: string | number
  upstream?: string
  exception?: string
  writers: string[]
  locations: RegistryLocation[]
}

function literal(node: ts.Expression, what: string): string | boolean {
  node = unwrap(node)
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node))
    return node.text
  if (node.kind === ts.SyntaxKind.TrueKeyword)
    return true
  if (node.kind === ts.SyntaxKind.FalseKeyword)
    return false
  throw new Error(`${what} is not a literal: ${node.getText()}`)
}

function propertyOf(object: ts.ObjectLiteralExpression, name: string): ts.Expression | undefined {
  const property = object.properties.find(candidate => ts.isPropertyAssignment(candidate) && ts.isIdentifier(candidate.name) && candidate.name.text === name)
  return property && ts.isPropertyAssignment(property) ? property.initializer : undefined
}

/** Reads the registrations from the registry source; fails when an id, a location, or a writer is not a literal. */
export function readStateRegistry(source: string): RegistrySource[] {
  const file = ts.createSourceFile('state-registry.ts', source, ts.ScriptTarget.Latest, true)
  let registry: ts.ArrayLiteralExpression | undefined
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && calleeName(node) === 'defineStateRegistry' && node.arguments[0] && ts.isArrayLiteralExpression(unwrap(node.arguments[0])))
      registry = unwrap(node.arguments[0]) as ts.ArrayLiteralExpression
    ts.forEachChild(node, visit)
  }
  visit(file)
  if (!registry)
    throw new Error('The registry source has no `defineStateRegistry([...])` call')
  return registry.elements.map((element) => {
    if (!ts.isObjectLiteralExpression(element))
      throw new Error(`A registration is not an object literal: ${element.getText()}`)
    const id = propertyOf(element, 'id')
    const writers = propertyOf(element, 'writers')
    const locations = propertyOf(element, 'locations')
    const tier = propertyOf(element, 'tier')
    const upstream = propertyOf(element, 'upstream')
    const exception = propertyOf(element, 'exception')
    if (!id || !tier || !writers || !locations || !ts.isArrayLiteralExpression(writers) || !ts.isArrayLiteralExpression(locations))
      throw new Error(`A registration lacks a literal id, writers, or locations: ${element.getText().slice(0, 200)}`)
    const name = String(literal(id, 'A registration id'))
    return {
      id: name,
      tier: ts.isNumericLiteral(tier) ? Number(tier.text) : String(literal(tier, `The tier of ${name}`)),
      ...(upstream ? { upstream: String(literal(upstream, `The upstream revision of ${name}`)) } : {}),
      ...(exception ? { exception: String(literal(exception, `The exception of ${name}`)) } : {}),
      writers: writers.elements.map(writer => String(literal(writer, `A writer of ${name}`))),
      locations: locations.elements.map((location) => {
        if (!ts.isObjectLiteralExpression(location))
          throw new Error(`A location of ${name} is not an object literal: ${location.getText()}`)
        return Object.fromEntries(location.properties.map((property) => {
          if (!ts.isPropertyAssignment(property) || !ts.isIdentifier(property.name))
            throw new Error(`A location of ${name} has a computed property: ${property.getText()}`)
          return [property.name.text, literal(property.initializer, `A location of ${name}`)]
        }))
      }),
    }
  })
}

/** A site whose key the scan cannot resolve, or whose prefix no single location covers, with the registration that owns it. */
export interface DynamicSite {
  file: string
  registration: string
  /** Why the key cannot be a constant. */
  reason: string
}

interface Match {
  registration: RegistrySource
  location: RegistryLocation
}

function matchesPerModel(key: string, unscoped: string): boolean {
  const prefix = 'settings/models/'
  const suffix = `/${unscoped.replace(/^settings\//, '')}`
  if (!key.startsWith(prefix) || !key.endsWith(suffix))
    return false
  const modelId = key.slice(prefix.length, -suffix.length)
  return modelId.length > 0 && !modelId.includes('/')
}

/** Whether `key` is the stored key of the display-model setting `name`: its default, or its value for some model. */
function matchesModelSetting(key: string, name: string): boolean {
  if (key === `avatar-default.${name}`)
    return true
  const prefix = 'avatar-model.'
  const suffix = `.${name}`
  const modelId = key.startsWith(prefix) && key.endsWith(suffix) ? key.slice(prefix.length, -suffix.length) : ''
  return modelId.length > 0 && !modelId.includes('.')
}

/** Whether a `client` location covers its whole store. It then also owns a row whose key the scan cannot resolve. */
function coversStore(location: RegistryLocation): boolean {
  return !('key' in location) && !('prefix' in location) && !('perModel' in location)
}

function clientSiteMatches(site: StorageWriteSite, location: RegistryLocation): boolean {
  const { key } = site
  if (location.database !== site.client?.database || location.store !== site.client?.store)
    return false
  if (coversStore(location))
    return true
  if ('exact' in key) {
    return location.key === key.exact
      || (typeof location.prefix === 'string' && key.exact.startsWith(location.prefix))
      || (typeof location.perModel === 'string' && matchesModelSetting(key.exact, location.perModel))
  }
  if ('perModel' in key)
    return location.perModel === key.perModel
  if (!('prefix' in key) || 'database' in key || key.prefix === undefined)
    return false
  if (typeof location.prefix === 'string' && key.prefix.startsWith(location.prefix))
    return true
  // A mount or a family declaration spans the narrower locations under it. A write must name its row.
  const start = location.key ?? location.prefix
  return (site.operation === 'open' || (site.operation === 'declare' && !('suffix' in key))) && typeof start === 'string' && start.startsWith(key.prefix)
}

function siteMatches(site: StorageWriteSite, location: RegistryLocation): boolean {
  const { key } = site
  if (location.area !== site.area)
    return false
  if (site.area === 'client')
    return clientSiteMatches(site, location)
  if (site.area === 'indexedDB') {
    if (!('database' in key) || location.database !== key.database)
      return false
    if (!('store' in location))
      return key.store === undefined || location.legacy === true
    if (key.store === undefined || location.store !== key.store)
      return false
    // A driver with a `base` reaches only the locations under it; one without reaches the whole store.
    const prefix = typeof location.prefix === 'string' ? location.prefix : ''
    return !key.prefix || prefix.startsWith(key.prefix) || key.prefix.startsWith(prefix)
  }
  if (site.area === 'cacheStorage')
    return 'exact' in key && location.cache === key.exact
  if ('exact' in key) {
    return location.key === key.exact || location.perModel === key.exact
      || (typeof location.perModel === 'string' && matchesPerModel(key.exact, location.perModel))
      || (typeof location.prefix === 'string' && key.exact.startsWith(location.prefix))
  }
  if ('prefix' in key && !('database' in key))
    return typeof location.prefix === 'string' && key.prefix.startsWith(location.prefix)
  if ('perModel' in key)
    return location.perModel === key.perModel
  return false
}

function locationsOverlap(left: RegistryLocation, right: RegistryLocation): boolean {
  if (left.area !== right.area)
    return false
  if (left.area === 'indexedDB') {
    if (left.database !== right.database)
      return false
    if (!('store' in left) || !('store' in right))
      return true
    if (left.store !== right.store)
      return false
    const a = String(left.prefix ?? '')
    const b = String(right.prefix ?? '')
    return a.startsWith(b) || b.startsWith(a)
  }
  if (left.area === 'cacheStorage')
    return left.cache === right.cache
  if (left.area === 'opfs')
    return left.directory === right.directory && left.displayModelCaches === right.displayModelCaches

  const client = left.area === 'client'
  if (client) {
    if (left.database !== right.database || left.store !== right.store)
      return false
    if (coversStore(left) || coversStore(right))
      return true
  }
  const samples = (location: RegistryLocation): string[] => {
    if (typeof location.key === 'string')
      return [location.key]
    if (typeof location.prefix === 'string')
      return [location.prefix]
    if (typeof location.perModel === 'string')
      return client ? [`avatar-default.${location.perModel}`, `avatar-model.model-a.${location.perModel}`] : [location.perModel, `settings/models/model-a/${location.perModel.replace(/^settings\//, '')}`]
    return []
  }
  const matches = (key: string, location: RegistryLocation) => siteMatches({
    file: '',
    line: 0,
    area: left.area as 'localStorage' | 'sessionStorage' | 'client',
    operation: 'write',
    ...(client ? { client: { database: left.database, store: left.store } as ClientStore } : {}),
    key: { exact: key },
  }, location)
  return samples(left).some(key => matches(key, right)) || samples(right).some(key => matches(key, left))
}

function checkRegistryOwnership(registry: readonly RegistrySource[]): string[] {
  const problems: string[] = []
  for (const [index, registration] of registry.entries()) {
    if (registration.tier === 'plain') {
      const active = registration.locations.filter(location => !location.legacy && (location.area === 'localStorage' || location.area === 'client'))
      if (active.length && !registration.upstream)
        problems.push(`${registration.id}: new fork state cannot use the plain persistence tier.`)
      if (registration.upstream && !/^[a-f\d]{9,40}$/.test(registration.upstream))
        problems.push(`${registration.id}: upstream plain state needs a pinned source revision.`)
      const isOpen = (location: RegistryLocation) => 'prefix' in location
        || ((location.store === 'settings' || location.store === 'device_settings') && coversStore(location))
      if (registration.upstream && active.some(isOpen))
        problems.push(`${registration.id}: upstream plain state must declare exact keys or per-model keys, not an open prefix.`)
      if (!active.length && !registration.upstream) {
        const legacyOnly = registration.exception === 'Legacy sweep only' && registration.locations.every(location => location.legacy)
        const sessionOnly = registration.exception === 'Session diagnostics' && registration.locations.every(location => location.area === 'sessionStorage')
        if (!legacyOnly && !sessionOnly)
          problems.push(`${registration.id}: plain state needs an explicit legacy or session exception.`)
      }
    }
    for (const other of registry.slice(index + 1)) {
      if (other.id === registration.id)
        problems.push(`${registration.id}: duplicate registration id.`)
      if (registration.locations.some(left => other.locations.some(right => locationsOverlap(left, right))))
        problems.push(`${registration.id} and ${other.id}: overlapping storage owners.`)
    }
  }
  return problems
}

function describeKey(key: StorageWriteKey): string {
  if ('database' in key)
    return `database '${key.database}' store '${key.store ?? '?'}'${key.prefix ? ` prefix '${key.prefix}'` : ''}`
  if ('exact' in key)
    return `'${key.exact}'`
  if ('prefix' in key)
    return `prefix '${key.prefix}'`
  if ('perModel' in key)
    return `per-model key '${key.perModel}'`
  return `unresolved key \`${key.unresolved}\``
}

/**
 * The problems of each write site, one message each. A site fails when its key matches no location, when a write
 * matches a `legacy` location, or when its file is not a writer of the registration that owns the key (rule 6).
 * Unresolved keys and prefixes that no location covers are owned through `dynamicSites`, and OPFS sites through the
 * writers of an OPFS location, by file. IndexedDB drivers are mounts that several repositories share, and a
 * setting is also declared to read it, so both skip rule 6.
 */
export function checkStorageWrites(sites: readonly StorageWriteSite[], registry: readonly RegistrySource[], dynamicSites: readonly DynamicSite[]): string[] {
  const problems = checkRegistryOwnership(registry)
  for (const site of sites) {
    const where = `${site.file}:${site.line}`
    // OPFS directory names are built at run time, so an OPFS site is owned by file: its file writes an OPFS location.
    if (site.area === 'opfs') {
      if (!registry.some(registration => registration.writers.includes(site.file) && registration.locations.some(location => location.area === 'opfs')))
        problems.push(`${where}: ${site.file} opens OPFS but is not a writer of a registration with an OPFS location.`)
      continue
    }
    const matches: Match[] = registry.flatMap(registration => registration.locations.filter(location => siteMatches(site, location)).map(location => ({ registration, location })))
    if (!matches.length) {
      // A dynamic declaration never authorizes an undeclared literal added to the same writer.
      const dynamic = ('unresolved' in site.key || ('prefix' in site.key && !('database' in site.key)))
        ? dynamicSites.find(entry => entry.file === site.file)
        : undefined
      const canReach = (location: RegistryLocation) => location.area === site.area && (site.operation !== 'write' || !location.legacy)
        && (!site.client || (location.database === site.client.database && location.store === site.client.store))
      const owner = dynamic && registry.find(registration => registration.id === dynamic.registration)
      if (!dynamic) {
        problems.push(`${where}: ${site.area} ${site.operation} of ${describeKey(site.key)}${site.client ? ` in store '${site.client.store}' of the ${site.client.database} database` : ''} matches no registration in the state registry. Register the key in packages/stage-ui/src/persistence/state-registry.ts, or, when the key cannot be a constant, add the site to the dynamic sites of scripts/dev-tools/storage-writes.test.ts.`)
      }
      else if (!owner?.locations.some(canReach)) {
        problems.push(`${where}: the dynamic site entry names ${dynamic.registration}, which has no ${site.area} location${site.client ? ` in store '${site.client.store}' of the ${site.client.database} database` : ''} that this ${site.operation} may reach.`)
      }
      else if (!owner.writers.includes(site.file)) {
        problems.push(`${where}: ${site.file} is not a writer of ${owner.id}, which the dynamic sites name for it.`)
      }
      else if ('prefix' in site.key && !('database' in site.key)) {
        const { prefix, suffix } = site.key
        const isMember = (location: RegistryLocation) => (typeof location.key === 'string' && location.key.startsWith(prefix) && (!suffix || location.key.endsWith(suffix)))
          || (!suffix && typeof location.prefix === 'string' && location.prefix.startsWith(prefix))
        if (!owner.locations.some(location => canReach(location) && isMember(location)))
          problems.push(`${where}: the dynamic key has no declared member in ${owner.id}.`)
      }
      continue
    }
    if (site.operation === 'write' && matches.some(match => match.location.legacy === true))
      problems.push(`${where}: ${site.area} write of ${describeKey(site.key)} matches a legacy location of ${matches[0].registration.id}. Only an older release may write it.`)
    // An IndexedDB driver can reach several registrations of one store; it is a writer when it writes for any of them.
    const owners = [...new Set(matches.map(match => match.registration))]
    if (!owners.some(owner => owner.writers.includes(site.file)) && site.operation !== 'open' && site.operation !== 'declare')
      problems.push(`${where}: ${site.file} writes ${describeKey(site.key)}, which ${owners.map(owner => owner.id).join(', ')} owns, but is not one of its writers (rule 6: one owner per key).`)
  }
  return problems
}

/** Reads a repository file under `root`, or `undefined` when it does not exist. */
export function repositoryReader(root: string): ReadRepositoryFile {
  return (path) => {
    try {
      return readFileSync(join(root, path), 'utf8')
    }
    catch {
      return undefined
    }
  }
}
