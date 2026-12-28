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

/** Whether the types of the tag do not say which component or element takes its undeclared attributes. */
export function rendersUnknownTarget({ tag, props }: ElementNode): boolean {
  return tag === 'component' || tag.includes('.') || slotRenderers.has(capitalize(camelize(tag)))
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
  const takesAttributes = (node: ElementNode, root: boolean): boolean => {
    if (root || node.props.some(prop => prop.type === 7 && prop.name === 'bind' && !prop.arg && prop.exp?.loc.source === '$attrs')) {
      // The slot content of a root <Transition> or <template> is the actual root.
      if (node.tag === 'template' || (root && slotRenderers.has(capitalize(camelize(node.tag)))))
        return node.children.some(child => 'tag' in child && takesAttributes(child, true))
      const typed = typedGlobals.test(capitalize(camelize(node.tag))) || tagNames(node.tag).some(name => code.includes(name))
      if (node.tagType === 1 && (rendersUnknownTarget(node) || !typed))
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
 * script, then through the global components that Vue, Vue Router and Vue I18n declare. A component's props include
 * those of the component it passes undeclared attributes to.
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
    const code = [
      script?.content ?? '',
      scriptSetup?.content ?? '',
      `import type {} from 'vue-router'`,
      `import type {} from 'vue-i18n'`,
      `import type { GlobalComponents as ProbeGlobals } from 'vue'`,
      `type ProbeProps<T> = T extends new (...args: never[]) => { $props: infer P } ? P : T extends (props: infer P, ...args: never[]) => unknown ? P : unknown`,
      ...tags.flatMap((tag, index) => [
        ...tagNames(tag).map((name, form) => /^[A-Z_$][\w$]*$/i.test(name) ? `type ProbeLocal${index}_${form} = ProbeProps<typeof ${name}>` : ''),
        `type ProbeGlobal${index} = ProbeProps<ProbeGlobals[${JSON.stringify(capitalize(camelize(tag)))}]>`,
      ]),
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
      const source = program.getSourceFile(path)
      if (!source)
        continue
      // An import that TypeScript cannot resolve still hides a global component of the same name.
      const scope = program.getTypeChecker().getSymbolsInScope(source, ts.SymbolFlags.Value | ts.SymbolFlags.Alias)
      const locals = new Set(scope.filter(symbol => symbol.declarations?.some(declaration => declaration.getSourceFile() === source)).map(symbol => symbol.name))
      for (const [index, tag] of tags.entries()) {
        const form = tagNames(tag).findIndex(name => locals.has(name))
        props.set(`${id}\0${tag}`, aliasNames(program, path, form === -1 ? `ProbeGlobal${index}` : `ProbeLocal${index}_${form}`))
      }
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

/**
 * What the scripts bind a tag to: the imported name with its module, or the text of the declaration. `undefined` when
 * they bind nothing. Two equal results need not name the same component, because the binding itself is not resolved.
 */
export function tagBindings(path: string, text: string): (tag: string) => string | undefined {
  const { script, scriptSetup } = parse(text, { filename: path }).descriptor
  const source = ts.createSourceFile(`${path}.ts`, `${script?.content ?? ''}\n${scriptSetup?.content ?? ''}`, ts.ScriptTarget.ESNext)
  const bindings = new Map<string, string>()
  for (const statement of source.statements) {
    if (ts.isImportDeclaration(statement)) {
      const { importClause, moduleSpecifier } = statement
      const from = moduleSpecifier.getText(source).slice(1, -1)
      if (importClause?.name)
        bindings.set(importClause.name.text, `default from ${from}`)
      if (importClause?.namedBindings && ts.isNamedImports(importClause.namedBindings)) {
        for (const { name, propertyName } of importClause.namedBindings.elements)
          bindings.set(name.text, `${(propertyName ?? name).text} from ${from}`)
      }
    }
    else if (ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        if (ts.isIdentifier(declaration.name))
          bindings.set(declaration.name.text, declaration.getText(source))
      }
    }
  }
  return tag => tagNames(tag).map(name => bindings.get(name)).find(binding => binding !== undefined)
}
