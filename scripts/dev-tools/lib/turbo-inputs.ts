import { posix } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import ts from 'typescript'

import { testFile } from '../../../packages/qa-tools/src/track/paths'

/** A task of `turbo run --dry=json`. Turbo resolves `inputs` to the files it hashes, relative to `directory`. */
export interface TurboTask {
  taskId: string
  task: string
  directory: string
  dependencies: readonly string[]
  inputs: Readonly<Record<string, string>>
}

export interface UncoveredRead {
  test: string
  line: number
  /** The file that Turbo does not hash for the test, as a repository path. */
  path: string
}

/**
 * The files `pnpm verify` runs the check for (`fileGuards` in `verify-plan.ts`): the tests it reads, the task and
 * workspace definitions that decide what Turbo hashes for them, the root README's support table, which decides which
 * tests the fork owns, and the code of qa-tools and of the root developer tools, whose imports decide which root tools
 * the qa-tools tests load. That code includes the support table's parser. The test of a root tool is left out, because
 * no other module loads it.
 */
export const turboInputsGuarded = /^README\.md$|^(?:packages\/qa-tools|scripts\/dev-tools)\/(?!.*\.test\.[cm]?[jt]sx?$).+\.(?:[cm]?[jt]sx?|vue)$|^(?!scripts\/).*\.test\.[cm]?[jt]sx?$|(?:^|\/)(?:turbo|package)\.json$|^pnpm-workspace\.yaml$/

/** `fs` functions that read their first argument, without the `Sync` suffix. */
const readers = new Set(['access', 'copyFile', 'cp', 'createReadStream', 'exists', 'lstat', 'open', 'opendir', 'readFile', 'readdir', 'stat'])
const directoryReaders = new Set(['opendir', 'readdir'])

/** What a relative import may leave out of a file name, in the order that Vite tries it (`resolve.extensions`). */
const moduleExtensions = ['.mjs', '.js', '.mts', '.ts', '.jsx', '.tsx', '.json']

/** The TypeScript files that Vite tries for a specifier with a JavaScript extension when that file does not exist. */
const typescriptSources: Readonly<Record<string, readonly string[]>> = { '.js': ['.ts', '.tsx'], '.jsx': ['.tsx'], '.mjs': ['.mts'], '.cjs': ['.cts'] }

/** The files that a relative import can mean, the first match first. */
function moduleCandidates(path: string): string[] {
  const extension = posix.extname(path)
  const sources = (typescriptSources[extension] ?? []).map(source => path.slice(0, -extension.length) + source)
  return [path, ...sources, ...[path, `${path}/index`].flatMap(stem => moduleExtensions.map(suffix => stem + suffix))]
}

/** A stand-in for the checkout, so that `..` can leave the repository instead of stopping at the file system root. */
const root = '/checkout/repository'

/** Whether a test can hold a read that the scan sees, so that TypeScript parses only those. */
function mayReadOutside(test: string, directory: string, text: string): boolean {
  return /['"](?:node:)?fs(?:\/promises)?['"]|\bimport\s*\(/.test(text)
    || [...text.matchAll(/['"`](\.{1,2}\/[^'"`]*)/g)].some(([, path]) => !posix.join(posix.dirname(test), path).startsWith(`${directory}/`))
}

interface ExternalRead {
  test: string
  line: number
  /** An absolute path below `root` when it is in the repository. */
  target: string
  kind: 'file' | 'directory' | 'tree' | 'module'
}

/** The Node module and export that an expression names, such as `node:fs` and `readFileSync` for `fs.readFileSync`. */
function nodeExport(node: ts.Expression, checker: ts.TypeChecker): { module: string, name: string } | undefined {
  if (ts.isPropertyAccessExpression(node)) {
    const owner = nodeExport(node.expression, checker)
    return owner && { module: owner.module, name: node.name.text }
  }
  if (!ts.isIdentifier(node))
    return undefined
  const declaration = checker.getSymbolAtLocation(node)?.declarations?.[0]
  const imported = declaration && (ts.isImportSpecifier(declaration) || ts.isImportClause(declaration) || ts.isNamespaceImport(declaration))
  if (!imported)
    return undefined
  const source = ts.findAncestor(declaration, ts.isImportDeclaration)?.moduleSpecifier
  if (!source || !ts.isStringLiteral(source))
    return undefined
  return { module: source.text.replace(/^node:/, ''), name: ts.isImportSpecifier(declaration) ? (declaration.propertyName ?? declaration.name).text : 'default' }
}

/** The expression behind type assertions and `const` names. Undefined when the names lead back to themselves. */
function definiteExpression(node: ts.Expression, checker: ts.TypeChecker): ts.Expression | undefined {
  const seen = new Set<ts.Expression>()
  let current = node
  while (!seen.has(current)) {
    seen.add(current)
    if (ts.isParenthesizedExpression(current) || ts.isAsExpression(current) || ts.isSatisfiesExpression(current) || ts.isNonNullExpression(current)) {
      current = current.expression
    }
    else if (ts.isIdentifier(current)) {
      const shorthand = ts.isShorthandPropertyAssignment(current.parent)
      const declaration = (shorthand ? checker.getShorthandAssignmentValueSymbol(current.parent) : checker.getSymbolAtLocation(current))?.valueDeclaration
      const constant = declaration && ts.isVariableDeclaration(declaration) && ts.isIdentifier(declaration.name) && (ts.getCombinedNodeFlags(declaration) & ts.NodeFlags.Const)
      if (!constant || !declaration.initializer)
        return current
      current = declaration.initializer
    }
    else {
      return current
    }
  }
  return undefined
}

/** Whether the options of a directory listing certainly descend. Unknown options do not: a flat listing reads no file that a deep one leaves out. */
function isRecursive(options: ts.Expression | undefined, checker: ts.TypeChecker): boolean {
  const literal = options && definiteExpression(options, checker)
  if (!literal || !ts.isObjectLiteralExpression(literal))
    return false
  let recursive = false
  for (const property of literal.properties) {
    const { name } = property
    // The last value wins, and a spread or a computed name can replace the value before it.
    if (!name || ts.isComputedPropertyName(name)) {
      recursive = false
    }
    else if (name.text === 'recursive') {
      const value = ts.isPropertyAssignment(property) ? property.initializer : name
      recursive = ts.isExpression(value) && definiteExpression(value, checker)?.kind === ts.SyntaxKind.TrueKeyword
    }
  }
  return recursive
}

/** The file that a URL names. Undefined where Node throws, for example for an encoded slash. */
function urlPath(url: string | URL): string | undefined {
  try {
    return fileURLToPath(url)
  }
  catch {
    return undefined
  }
}

/** The value of a path or URL expression that the file alone decides. `open` holds the expressions being resolved. */
function pathValue(expression: ts.Expression, test: string, directory: string, checker: ts.TypeChecker, open: readonly ts.Expression[] = []): string | URL | undefined {
  const node = definiteExpression(expression, checker)
  if (!node || open.includes(node))
    return undefined
  const value = (child: ts.Expression) => pathValue(child, test, directory, checker, [...open, node])
  const file = `${root}/${test}`

  if (ts.isStringLiteralLike(node))
    return node.text
  if (ts.isTemplateExpression(node)) {
    const parts = node.templateSpans.map(span => [value(span.expression), span.literal.text])
    return parts.some(([part]) => part === undefined) ? undefined : node.head.text + parts.flat().join('')
  }
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    const [left, right] = [value(node.left), value(node.right)]
    return left === undefined || right === undefined ? undefined : `${left}${right}`
  }
  if (ts.isIdentifier(node))
    return checker.getSymbolAtLocation(node)?.valueDeclaration ? undefined : { __dirname: posix.dirname(file), __filename: file }[node.text]
  if (ts.isPropertyAccessExpression(node)) {
    if (ts.isMetaProperty(node.expression))
      return { dirname: posix.dirname(file), filename: file, url: pathToFileURL(file).href }[node.name.text]
    const url = value(node.expression)
    return url instanceof URL ? { href: url.href, pathname: url.pathname }[node.name.text] : undefined
  }
  if (ts.isNewExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'URL') {
    const [input, base] = (node.arguments ?? []).map(value)
    return input !== undefined && URL.canParse(input, base) ? new URL(input, base) : undefined
  }
  if (ts.isCallExpression(node)) {
    if (node.expression.getText() === 'process.cwd')
      return `${root}/${directory}`
    const called = nodeExport(node.expression, checker)
    const args = node.arguments.map(value)
    if (!called || !args.every(arg => arg !== undefined))
      return undefined
    if (called.module === 'url' && called.name === 'fileURLToPath')
      return urlPath(args[0])
    // `path` throws for a URL object.
    if (!args.every(arg => typeof arg === 'string'))
      return undefined
    if (called.module === 'path' && called.name === 'join')
      return posix.join(...args)
    // Vitest starts in the package, so a relative path begins there.
    if (called.module === 'path' && called.name === 'resolve')
      return posix.resolve(root, directory, ...args)
    if (called.module === 'path' && called.name === 'dirname' && args.length === 1)
      return posix.dirname(args[0])
  }
  return undefined
}

/**
 * Whether Vitest drops the statement. An import that names only inline types is dropped unless `verbatimModuleSyntax`
 * keeps it as a side effect, and ESLint rejects that form (`ts/no-import-type-side-effects`). `import {}` always runs the module.
 */
function isTypeOnly(node: ts.ImportDeclaration | ts.ExportDeclaration): boolean {
  const clause = ts.isImportDeclaration(node) ? node.importClause : undefined
  if (ts.isExportDeclaration(node) ? node.isTypeOnly : clause?.phaseModifier === ts.SyntaxKind.TypeKeyword)
    return true
  const names = ts.isExportDeclaration(node) ? node.exportClause : clause?.namedBindings
  return !clause?.name && !!names && (ts.isNamedImports(names) || ts.isNamedExports(names)) && names.elements.length > 0 && names.elements.every(element => element.isTypeOnly)
}

/** The relative imports and `fs` reads whose path the test file alone decides. `packages` holds the package directory of each test. */
function externalReads(packages: ReadonlyMap<string, string>, read: (path: string) => string): ExternalRead[] {
  const tests = new Map([...packages].flatMap(([test, directory]) => {
    const text = read(test)
    return mayReadOutside(test, directory, text) ? [[test, { directory, text }] as const] : []
  }))
  const options: ts.CompilerOptions = { allowJs: true, noLib: true, noResolve: true, types: [], target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext, moduleDetection: ts.ModuleDetectionKind.Force }
  const program = ts.createProgram({
    rootNames: [...tests.keys()].map(test => `${root}/${test}`),
    options,
    host: {
      ...ts.createCompilerHost(options),
      getCurrentDirectory: () => root,
      fileExists: path => tests.has(path.slice(root.length + 1)),
      getSourceFile: (path, target) => ts.createSourceFile(path, tests.get(path.slice(root.length + 1))!.text, target, true),
    },
  })
  const checker = program.getTypeChecker()
  const reads: ExternalRead[] = []

  for (const [test, { directory }] of tests) {
    const source = program.getSourceFile(`${root}/${test}`)!
    const add = (node: ts.Node, kind: ExternalRead['kind'], path: string | undefined, from: string) => {
      if (path === undefined)
        return
      const target = posix.resolve(from, path)
      if (!target.startsWith(`${root}/${directory}/`))
        reads.push({ test, line: source.getLineAndCharacterOfPosition(node.getStart()).line + 1, target, kind })
    }
    const visit = (node: ts.Node) => {
      let specifier: ts.Expression | undefined
      if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && !isTypeOnly(node))
        specifier = node.moduleSpecifier
      else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword)
        specifier = node.arguments[0]

      if (specifier) {
        // Vitest also loads an absolute path and a file URL, as an object or a string. Any other specifier names a package.
        const value = String(pathValue(specifier, test, directory, checker) ?? '')
        const path = value.startsWith('file:') ? urlPath(value) : value.replace(/\?.*$/, '')
        if (path && /^[./]/.test(path))
          add(node, 'module', path, posix.dirname(source.fileName))
      }
      else if (ts.isCallExpression(node) && node.arguments.length > 0) {
        const called = nodeExport(node.expression, checker)
        const name = called?.name.replace(/Sync$/, '')
        if (called && name && /^fs(?:\/promises)?$/.test(called.module) && readers.has(name)) {
          const listing = isRecursive(node.arguments[1], checker) ? 'tree' : 'directory'
          const kind = directoryReaders.has(name) ? listing : 'file'
          const value = pathValue(node.arguments[0], test, directory, checker)
          // `fs` reads a string that holds a file URL as a relative path.
          add(node, kind, value instanceof URL ? urlPath(value) : value, `${root}/${directory}`)
        }
      }
      ts.forEachChild(node, visit)
    }
    visit(source)
  }
  return reads
}

/**
 * Finds the repository files outside its package that a package test reads and Turbo does not hash for its `test:run`,
 * so that a change to one of them replays the cached result. A file counts as hashed when it is an input of the task
 * itself or of a task it depends on, directly or not: a changed dependency hash changes the task's hash. A declared
 * dependency whose task does not hash the file is not enough.
 *
 * `files` are the repository paths that Git does not ignore, and `read` returns the text of one. Only the tests that
 * `checked` accepts can report a read. `tasks` and `files` stay complete, because such a test may depend on any package.
 *
 * It sees relative imports and `fs` calls in the test file whose path that file alone decides. It does not see a read
 * inside a helper or another module, a path from a loop, parameter, or imported constant, `import.meta.glob`, a URL
 * that a browser test fetches, or an ignored file, which Turbo does not hash unless `turbo.json` names it.
 */
export function uncoveredTestReads(tasks: readonly TurboTask[], files: readonly string[], read: (path: string) => string, checked: (test: string) => boolean): UncoveredRead[] {
  const byId = new Map(tasks.map(task => [task.taskId, task]))
  const testTasks = tasks.filter(task => task.task === 'test:run')
  const owners = new Map<string, TurboTask>()
  for (const file of files.filter(path => testFile.test(path) && checked(path))) {
    // Packages nest, so the deepest directory owns the file. A test outside every package has no cached result.
    const owner = testTasks.filter(task => file.startsWith(`${task.directory}/`)).sort((a, b) => b.directory.length - a.directory.length)[0]
    if (owner)
      owners.set(file, owner)
  }

  const hashedFiles = new Map<string, ReadonlySet<string>>()
  function hashedFor(task: TurboTask): ReadonlySet<string> {
    const known = hashedFiles.get(task.taskId)
    if (known)
      return known
    const closure = new Set([task])
    for (const { dependencies } of closure)
      dependencies.forEach(id => byId.has(id) && closure.add(byId.get(id)!))
    const hashed = new Set([...closure].flatMap(({ directory, inputs }) => Object.keys(inputs).map(path => posix.join(directory, path))))
    hashedFiles.set(task.taskId, hashed)
    return hashed
  }

  const present = new Set(files)
  const reads = externalReads(new Map([...owners].map(([file, task]) => [file, task.directory])), read)
  return reads.flatMap(({ test, line, target, kind }) => {
    if (!`${target}/`.startsWith(`${root}/`))
      return []
    const path = target.slice(root.length + 1)
    let needed: string[]
    if (kind === 'module')
      needed = moduleCandidates(path).filter(candidate => present.has(candidate)).slice(0, 1)
    else if (kind === 'file')
      needed = present.has(path) ? [path] : []
    else
      needed = files.filter(file => kind === 'tree' ? path === '' || file.startsWith(`${path}/`) : posix.dirname(file) === (path || '.'))
    const hashed = hashedFor(owners.get(test)!)
    return needed.filter(file => !hashed.has(file)).map(file => ({ test, line, path: file }))
  })
}
