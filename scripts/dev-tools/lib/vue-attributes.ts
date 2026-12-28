import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'

import ts from 'typescript'

import { camelize, capitalize } from 'vue'
import { parse } from 'vue/compiler-sfc'

/** The parts of vue-tsc's own libraries that this file calls. */
interface VueLanguageCore {
  createParsedCommandLineByJson: (typescript: typeof ts, host: typeof ts.sys, rootDir: string, json: object) => { vueOptions: object }
  createVueLanguagePlugin: (typescript: typeof ts, options: ts.CompilerOptions, vueOptions: object, scriptId: (id: string) => string) => unknown
}
interface VolarTypescript {
  proxyCreateProgram: (typescript: typeof ts, original: typeof ts.createProgram, plugins: (typescript: typeof ts, options: ts.CreateProgramOptions) => unknown[]) => typeof ts.createProgram
}

const repoRoot = join(import.meta.dirname, '../../..')

/** The libraries that the packages' own typecheck reads Vue components with, at the version it uses. */
function vueTypescript(): VueLanguageCore & VolarTypescript {
  const vueTsc = createRequire(join(repoRoot, 'packages/ui/package.json')).resolve('vue-tsc')
  const require = createRequire(vueTsc)
  return { ...require('@vue/language-core') as VueLanguageCore, ...require('@volar/typescript') as VolarTypescript }
}

export type TemplateNode = NonNullable<NonNullable<ReturnType<typeof parse>['descriptor']['template']>['ast']>['children'][number]
export type ElementNode = Extract<TemplateNode, { tag: string }>

/** Global components that render their slot or a routed page, which then takes their undeclared attributes. */
const slotRenderers = new Set(['BaseTransition', 'KeepAlive', 'RouterView', 'Suspense', 'Teleport', 'Transition'])

/** Whether a `<RouterLink>` can have its `custom` prop on, with which it renders its slot. The last binding decides. */
function mayBeCustom(props: ElementNode['props']): boolean {
  const last = props.findLast(prop => prop.type === 6
    ? prop.name === 'custom'
    // `v-bind="object"` and a dynamic argument can set any prop.
    : prop.name === 'bind' && (prop.arg?.type !== 4 || !prop.arg.isStatic || prop.arg.content === 'custom'))
  if (!last)
    return false
  return last.type !== 7 || last.arg?.loc.source !== 'custom' || last.exp?.loc.source.trim() !== 'false'
}

/** Whether the types of the tag do not say which component or element takes its undeclared attributes. */
export function rendersUnknownTarget({ tag, props }: ElementNode, binding: TagBinding | undefined): boolean {
  const isRouterLink = binding ? binding.source === 'RouterLink from vue-router' : capitalize(camelize(tag)) === 'RouterLink'
  return (isRouterLink && mayBeCustom(props))
    || tag === 'component' || tag.includes('.') || slotRenderers.has(capitalize(camelize(tag)))
    // Headless components render their slot content, or another component, in place of their own element.
    || props.some(prop => /^(?:as|as-child|asChild)$/.test(prop.type === 6 ? prop.name : prop.arg?.loc.source ?? ''))
}

/** Global components whose types the libraries declare. */
const typedGlobals = /^(?:RouterLink|I18n[DNT]|TransitionGroup)$/

/** Whether the component's types cannot say where its undeclared attributes end up. */
function hidesAttributes(path: string, text: string): boolean {
  if (/\buseAttrs\b|\$attrs\b/.test(text.replace(/\bv-bind="\$attrs"|\$attrs\.(?:class|style)\b/g, '')))
    return true
  const { script, scriptSetup, template } = parse(text, { filename: path }).descriptor
  const code = `${script?.content ?? ''}\n${scriptSetup?.content ?? ''}`
  const bindingOf = tagBindings(path, text)
  const takesAttributes = (node: ElementNode, root: boolean): boolean => {
    if (root || node.props.some(prop => prop.type === 7 && prop.name === 'bind' && !prop.arg && prop.exp?.loc.source === '$attrs')) {
      // The slot content of a root <Transition> or <template> is the actual root.
      if (node.tag === 'template' || (root && slotRenderers.has(capitalize(camelize(node.tag)))))
        return node.children.some(child => 'tag' in child && takesAttributes(child, true))
      const typed = typedGlobals.test(capitalize(camelize(node.tag))) || tagNames(node.tag).some(name => code.includes(name))
      const binding = bindingOf(node.tag)
      // vue-tsc does not pass attributes on to a component from the `components` option.
      if (node.tagType === 1 && (rendersUnknownTarget(node, binding) || !typed || binding?.registered))
        return true
    }
    return node.children.some(child => 'tag' in child && takesAttributes(child, false))
  }
  return template?.ast?.children.some(child => 'tag' in child && takesAttributes(child, true)) ?? false
}

/** Stands in for a component that `hidesAttributes`. Its prop marks the components that forward attributes to it, too. */
const hiddenProp = 'hiddenAttributesProbe'
const hiddenComponent = `<script setup lang="ts">defineProps<{ ${hiddenProp}?: true }>()</script>`

/** Type checks in-memory modules beside the real files. With `vueOptions`, they can import `.vue` files. */
function checkModules(modules: ReadonlyMap<string, string>, options: ts.CompilerOptions, vueOptions?: object): ts.Program {
  const host = ts.createCompilerHost(options)
  const { fileExists, getSourceFile, readFile } = host
  host.fileExists = path => modules.has(path) || fileExists(path)
  host.readFile = path => modules.get(path) ?? readFile(path)
  host.getSourceFile = (path, version, ...rest) => {
    const text = modules.get(path) ?? (path.endsWith('.vue') && hidesAttributes(path, readFile(path) ?? '') ? hiddenComponent : undefined)
    return text === undefined ? getSourceFile(path, version, ...rest) : ts.createSourceFile(path, text, version)
  }
  let createProgram = ts.createProgram
  if (vueOptions) {
    const vue = vueTypescript()
    createProgram = vue.proxyCreateProgram(ts, ts.createProgram, (_, created) => [vue.createVueLanguagePlugin(ts, created.options, vueOptions, id => id)])
  }
  return createProgram({ rootNames: [...modules.keys()], options, host })
}

/** The property names of a type alias, or `undefined` when the type does not say which names it takes. */
function aliasNames(program: ts.Program, path: string, alias: string): ReadonlySet<string> | undefined {
  const declaration = program.getSourceFile(path)?.statements.find(statement => ts.isTypeAliasDeclaration(statement) && statement.name.text === alias)
  if (!declaration)
    return undefined
  const checker = program.getTypeChecker()
  const type = checker.getTypeAtLocation(declaration)
  const parts = type.isUnion() ? type.types : [type]
  if (parts.some(part => part.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown | ts.TypeFlags.Never) || checker.getIndexInfosOfType(part).length))
    return undefined
  const names = parts.flatMap(part => checker.getPropertiesOfType(part).map(property => camelize(property.name)))
  return names.length ? new Set(names) : undefined
}

export interface NativeAttributes {
  /** Whether HTML or SVG defines the attribute on the tag. `undefined` when Vue does not know the tag. */
  has: (tag: string, name: string) => boolean | undefined
  /** Whether HTML or SVG defines the attribute on any element. */
  hasAnywhere: (name: string) => boolean
}

/** The attributes that Vue's element types declare. */
export function nativeAttributes(tags: Iterable<string>): NativeAttributes {
  const path = join(repoRoot, 'native-attributes.probe.ts')
  const known = [...new Set(tags)]
  const code = [
    `import type { NativeElements } from 'vue'`,
    `type Every<T> = T extends unknown ? T : never`,
    `type Anywhere = Every<NativeElements[keyof NativeElements]>`,
    ...known.map((tag, index) => `type Tag${index} = NativeElements[${JSON.stringify(tag)}]`),
  ].join('\n')
  const program = checkModules(new Map([[path, code]]), { module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler, target: ts.ScriptTarget.ESNext, strict: true, noEmit: true, skipLibCheck: true, types: [] })
  const anywhere = aliasNames(program, path, 'Anywhere')
  if (!anywhere)
    throw new Error('Vue\'s element types name no attribute.')
  const byTag = new Map(known.map((tag, index) => [tag, aliasNames(program, path, `Tag${index}`)]))
  return {
    has: (tag, name) => byTag.get(tag)?.has(camelize(name)),
    hasAnywhere: name => anywhere.has(camelize(name)),
  }
}

export interface ComponentUse {
  /** The absolute path of the component that holds the tag. It need not exist, for example in an older revision. */
  owner: string
  /** The text of the owner. */
  text: string
  tag: string
}

/**
 * Whether the component declares the prop, or can pass it on where the types do not say. `undefined` when the tag has
 * no component that TypeScript can read.
 */
export type ComponentProps = (use: ComponentUse, name: string) => boolean | undefined

/**
 * Finds the props of component tags with the types that `vue-tsc` checks them with. A tag resolves through the owner's
 * script and its `components` option, then through the global components that Vue, Vue Router and Vue I18n declare. A
 * component's props include those of the component it passes undeclared attributes to.
 */
export function componentProps(uses: readonly ComponentUse[]): ComponentProps {
  const key = ({ owner, text }: ComponentUse) => `${owner}\0${text}`
  const owners = new Map(uses.map(use => [key(use), { owner: use.owner, text: use.text, tags: new Set<string>() }]))
  for (const use of uses)
    owners.get(key(use))?.tags.add(use.tag)

  const configs = new Map<string, { id: string, path: string, code: string, tags: string[] }[]>()
  for (const [id, { owner, text, tags: used }] of owners) {
    const tags = [...used]
    const config = ts.findConfigFile(dirname(owner), path => ts.sys.fileExists(path)) ?? join(repoRoot, 'tsconfig.json')
    const probes = configs.get(config) ?? []
    configs.set(config, probes)
    const { script, scriptSetup } = parse(text, { filename: owner }).descriptor
    const bindingOf = tagBindings(owner, text)
    const probe = (tag: string, index: number) => {
      const binding = bindingOf(tag)
      if (!binding)
        return `type Probe${index} = ProbeProps<ProbeGlobals[${JSON.stringify(capitalize(camelize(tag)))}]>`
      if (binding.name !== undefined)
        return `type Probe${index} = ProbeProps<typeof ${binding.name}>`
      // An async component that is written in the option needs a name before its type can be read.
      return binding.imported ? `const probe${index} = ${binding.source}\ntype Probe${index} = ProbeProps<typeof probe${index}>` : `type Probe${index} = unknown`
    }
    const code = [
      script?.content ?? '',
      scriptSetup?.content ?? '',
      `import type {} from 'vue-router'`,
      `import type {} from 'vue-i18n'`,
      `import type { GlobalComponents as ProbeGlobals } from 'vue'`,
      `type ProbeProps<T> = T extends new (...args: never[]) => { $props: infer P } ? P : T extends (props: infer P, ...args: never[]) => unknown ? P : unknown`,
      ...tags.map(probe),
    ].join('\n')
    // The number keeps the old and the new text of one owner apart.
    probes.push({ id, path: `${owner}.${probes.length}.probe.ts`, code, tags })
  }

  const props = new Map<string, ReadonlySet<string> | undefined>()
  // One program at a time, because each can hold a whole app's modules in memory.
  for (const [config, probes] of configs) {
    // The probes are the program's files, so the config's `include` is not searched.
    const { options } = ts.parseJsonConfigFileContent(ts.readConfigFile(config, path => ts.sys.readFile(path)).config, { ...ts.sys, readDirectory: () => [] }, dirname(config))
    const { vueOptions } = vueTypescript().createParsedCommandLineByJson(ts, ts.sys, dirname(config), {})
    // Without `checkUnknownProps`, a component that forwards its attributes would take any name.
    const program = checkModules(new Map(probes.map(({ path, code }) => [path, code])), { ...options, noEmit: true, skipLibCheck: true }, { ...vueOptions, fallthroughAttributes: true, checkUnknownProps: true })
    for (const { id, path, tags } of probes) {
      for (const [index, tag] of tags.entries())
        props.set(`${id}\0${tag}`, aliasNames(program, path, `Probe${index}`))
    }
  }
  return (use, name) => {
    const names = props.get(`${key(use)}\0${use.tag}`)
    return names && (names.has(hiddenProp) || names.has(camelize(name)))
  }
}

/** The script names that Vue tries for a tag, in its order. */
function tagNames(tag: string): string[] {
  return [tag, camelize(tag), capitalize(camelize(tag))]
}

/** The names that a declaration binds, also through destructuring. */
function boundNames(name: ts.BindingName): string[] {
  if (ts.isIdentifier(name))
    return [name.text]
  return name.elements.flatMap(element => ts.isOmittedExpression(element) ? [] : boundNames(element.name))
}

interface LiteralMembers {
  /**
   * The value of each member that no later spread or computed key can replace, or the whole member when it has no
   * separate value, such as a method.
   */
  members: ReadonlyMap<string, ts.Node>
  /** Whether the object can have members that its code does not name. */
  open: boolean
}

function literalMembers(node: ts.Node | undefined): LiteralMembers {
  const members = new Map<string, ts.Node>()
  if (!node || !ts.isObjectLiteralExpression(node))
    return { members, open: node !== undefined }
  let open = false
  for (const property of node.properties) {
    if (ts.isShorthandPropertyAssignment(property)) {
      members.set(property.name.text, property.name)
    }
    else if (property.name && !ts.isComputedPropertyName(property.name)) {
      members.set(property.name.text, ts.isPropertyAssignment(property) ? property.initializer : property)
    }
    else {
      open = true
      members.clear()
    }
  }
  return { members, open }
}

/** Whether an argument of `defineAsyncComponent` loads the module that it imports, or a member of that module. */
function loadsImport(argument: ts.Expression | undefined): boolean {
  const loader = literalMembers(argument).members.get('loader') ?? argument
  if (!loader || !ts.isArrowFunction(loader))
    return false
  let result: ts.Node = loader.body
  while (ts.isParenthesizedExpression(result) || ts.isAwaitExpression(result) || ts.isPropertyAccessExpression(result))
    result = result.expression
  return ts.isCallExpression(result) && result.expression.kind === ts.SyntaxKind.ImportKeyword
}

export interface TagBinding {
  /**
   * The imported name with its module, or the text of the declaration or registration. Two equal sources need not name
   * the same component, because the binding itself is not resolved.
   */
  source: string
  /** The component's name in the script. `undefined` when the `components` option holds or can hold something else. */
  name: string | undefined
  /** Whether the tag gets its component from the `components` option. */
  registered: boolean
  /** Whether the component is an import or loads one, which stops resolving when a change deletes its file. */
  imported: boolean
}

/** What the scripts bind or register a tag to. `undefined` when they do neither, so the tag can be a global component. */
export function tagBindings(path: string, text: string): (tag: string) => TagBinding | undefined {
  const { script, scriptSetup } = parse(text, { filename: path }).descriptor
  const source = ts.createSourceFile(`${path}.ts`, `${script?.content ?? ''}\n${scriptSetup?.content ?? ''}`, ts.ScriptTarget.ESNext)
  const bindings = new Map<string, string>()
  const imports = new Set<string>()
  const initializers = new Map<string, ts.Expression>()
  let registered = literalMembers(undefined)
  function readOptions(expression: ts.Expression | undefined) {
    // `defineComponent` takes the options as its argument.
    const options = literalMembers(expression && ts.isCallExpression(expression) ? expression.arguments[0] : expression)
    if (options.open || options.members.has('components'))
      registered = options.members.has('components') ? literalMembers(options.members.get('components')) : { members: new Map(), open: true }
  }
  for (const statement of source.statements) {
    if (ts.isImportDeclaration(statement)) {
      const { importClause, moduleSpecifier } = statement
      const from = moduleSpecifier.getText(source).slice(1, -1)
      if (importClause?.name) {
        bindings.set(importClause.name.text, `default from ${from}`)
        imports.add(importClause.name.text)
      }
      if (importClause?.namedBindings && ts.isNamedImports(importClause.namedBindings)) {
        for (const { name, propertyName } of importClause.namedBindings.elements) {
          bindings.set(name.text, `${(propertyName ?? name).text} from ${from}`)
          imports.add(name.text)
        }
      }
    }
    else if (ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        for (const name of boundNames(declaration.name))
          bindings.set(name, declaration.getText(source))
        if (ts.isIdentifier(declaration.name) && declaration.initializer)
          initializers.set(declaration.name.text, declaration.initializer)
      }
    }
    else if ((ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement)) && statement.name) {
      // Each overload of a function is a declaration of its own.
      const { text: name } = statement.name
      bindings.set(name, `${bindings.get(name) ?? ''}${statement.getText(source)}`)
    }
    else if (ts.isExportAssignment(statement)) {
      readOptions(statement.expression)
    }
    else if (ts.isExpressionStatement(statement) && ts.isCallExpression(statement.expression) && statement.expression.expression.getText(source) === 'defineOptions') {
      readOptions(statement.expression)
    }
  }
  const isAsyncImport = (value: ts.Node | undefined) => value !== undefined && ts.isCallExpression(value)
    && bindings.get(value.expression.getText(source)) === 'defineAsyncComponent from vue' && loadsImport(value.arguments[0])
  const isImported = (name: string) => imports.has(name) || isAsyncImport(initializers.get(name))
  return (tag) => {
    const names = tagNames(tag)
    const local = names.find(name => bindings.has(name))
    const key = names.find(name => registered.members.has(name))
    // Vue looks at the names in `<script setup>` before the option. Without it, a template sees only the option.
    if (scriptSetup && local !== undefined)
      return { source: bindings.get(local) ?? '', name: local, registered: false, imported: isImported(local) }
    if (key === undefined)
      return registered.open ? { source: 'unknown registration', name: undefined, registered: true, imported: false } : undefined
    const value = registered.members.get(key)
    const name = value && ts.isIdentifier(value) ? value.text : undefined
    return { source: (name && bindings.get(name)) ?? value?.getText(source) ?? '', name, registered: true, imported: name === undefined ? isAsyncImport(value) : isImported(name) }
  }
}
