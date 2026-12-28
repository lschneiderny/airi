import type { UnoGenerator } from 'unocss'

import type { ComponentUse, ElementNode, TemplateNode } from './lib/vue-attributes'

import { join } from 'node:path'

import { createGenerator, expandVariantGroup } from 'unocss'
import { parse } from 'vue/compiler-sfc'

import unoConfig from '../../uno.config'

import { componentProps, nativeAttributes, rendersUnknownTarget, tagBindings } from './lib/vue-attributes'

/** A changed `.vue` file. `before` is missing for an added file, and `after` for a deleted one. */
export interface ChangedComponent {
  readonly path: string
  readonly before?: string
  readonly after?: string
  /** Whether the fork's rules cover the file. Others still count as the source or the target of a move. */
  readonly inFork: boolean
}

interface Attribute {
  readonly file: ChangedComponent
  /** The text of the file that holds the attribute, before or after the change. */
  readonly text: string
  readonly line: number
  readonly tag: string
  /** `unknown` is a component whose undeclared attributes can reach any other component. */
  readonly kind: 'element' | 'component' | 'unknown'
  /** What the file's script binds or registers a component tag to. `undefined` for an element or a global component. */
  readonly binding: string | undefined
  /** Whether the component comes from an import, which the change can leave without its file. */
  readonly imported: boolean
  readonly name: string
  readonly value: string
  /** The attribute as written, which is what UnoCSS scans. */
  readonly source: string
}

/** Plain attributes that the `v-motion` directive reads. */
const motionAttributes = new Set(['delay', 'duration'])

/** The static attributes with a value, of every element and component in the template. */
function staticAttributes(file: ChangedComponent, text: string): Attribute[] {
  const found: Attribute[] = []
  const bindingOf = tagBindings(file.path, text)
  function visit(node: TemplateNode | ElementNode) {
    if (!('tag' in node))
      return
    const { tag, tagType } = node
    const motion = node.props.some(prop => prop.type === 7 && prop.name.startsWith('motion'))
    const binding = tagType === 0 ? undefined : bindingOf(tag)
    const kind = tagType === 0 ? 'element' : rendersUnknownTarget(node, binding) ? 'unknown' : 'component'
    // A <slot> passes its attributes to the slot content, and a <template> renders none.
    for (const prop of tagType === 0 || tagType === 1 ? node.props : []) {
      if (prop.type !== 6 || !prop.value?.content.trim() || prop.name.startsWith('data-') || (motion && motionAttributes.has(prop.name)))
        continue
      const value = prop.value.content.trim().split(/\s+/).join(' ')
      found.push({ file, text, line: prop.loc.start.line, tag, kind, binding: binding?.source, imported: binding?.imported ?? false, name: prop.name, value, source: prop.loc.source })
    }
    for (const child of node.children)
      visit(child)
  }
  for (const node of parse(text, { filename: file.path }).descriptor.template?.ast?.children ?? [])
    visit(node)
  return found
}

function groupKey({ tag, name, value }: Attribute): string {
  return JSON.stringify([tag, name, value])
}

/**
 * Tells apart equal attributes of one file that can differ in whether they are groups: another component can take over
 * the tag, UnoCSS reads only quoted values, and `as-child` changes where the attribute ends up.
 */
function boundKey(item: Attribute): string {
  return JSON.stringify([groupKey(item), item.binding, item.kind, item.source])
}

/** The items left after each item of `others` takes away one with the same key. */
function without(items: readonly Attribute[], others: readonly Attribute[], key = groupKey): Attribute[] {
  const counts = new Map<string, number>()
  for (const item of others)
    counts.set(key(item), (counts.get(key(item)) ?? 0) + 1)
  return items.filter((item) => {
    const left = counts.get(key(item)) ?? 0
    counts.set(key(item), left - 1)
    return left <= 0
  })
}

/** Whether UnoCSS turns the attribute itself into CSS, and not a word in its value. */
async function expands(uno: UnoGenerator, { tag, name, source }: Attribute): Promise<boolean> {
  const { matched } = await uno.generate(expandVariantGroup(`<${tag} ${source}>`), { preflights: false, safelist: false })
  return [...matched].some(token => token.startsWith(`[${name}~=`))
}

/**
 * UnoCSS attribute groups, such as `px="2"`, that the change adds. Each group in a changed file is matched with an equal
 * one that the change removes from any file, so moved or split markup passes and an extra copy does not.
 */
export async function utilityGroupProblems(root: string, files: readonly ChangedComponent[]): Promise<string[]> {
  const added: Attribute[] = []
  const removed: Attribute[] = []
  for (const file of files) {
    const before = file.before === undefined ? [] : staticAttributes(file, file.before)
    const after = file.after === undefined ? [] : staticAttributes(file, file.after)
    added.push(...without(after, before, boundKey))
    removed.push(...without(before, after, boundKey))
  }
  if (!added.some(item => item.file.inFork))
    return []

  const uno = await createGenerator(unoConfig)
  async function expanding(items: readonly Attribute[]): Promise<Attribute[]> {
    const found: Attribute[] = []
    for (const item of items) {
      if (await expands(uno, item))
        found.push(item)
    }
    return found
  }
  const fresh = await expanding(added)
  if (!fresh.length)
    return []
  const keys = new Set(fresh.map(groupKey))
  const old = await expanding(removed.filter(item => keys.has(groupKey(item))))
  const candidates = [...fresh, ...old]

  const native = nativeAttributes(candidates.filter(item => item.kind === 'element').map(item => item.tag))
  const use = ({ file, text, tag }: Attribute): ComponentUse => ({ owner: join(root, file.path), text, tag })
  // A component can pass a real attribute on to its element, so only a name that no element has needs the props.
  const props = componentProps(candidates.filter(item => item.kind === 'component' && !native.hasAnywhere(item.name)).map(use))
  /** `undefined` when the tag does not resolve. An attribute that can reach another component is no group. */
  function isGroup(item: Attribute): boolean | undefined {
    if (item.kind === 'unknown')
      return false
    if (item.kind === 'element') {
      const attribute = native.has(item.tag, item.name)
      return attribute === undefined ? undefined : !attribute
    }
    if (native.hasAnywhere(item.name))
      return false
    const accepted = props(use(item), item.name)
    return accepted === undefined ? undefined : !accepted
  }

  const groups = fresh.filter(item => isGroup(item) === true)
  // An old import that no longer resolves, for example of a component that the change deletes, counts as a group. Any
  // other component that the types cannot read, such as an inline registration, could have taken the attribute as a prop.
  const moved = old.filter(item => isGroup(item) ?? item.imported)
  // Files outside the fork's rules take their copies first, so the rest are the fork's own.
  const ordered = [...groups.filter(item => !item.file.inFork), ...groups.filter(item => item.file.inFork)]
  return without(ordered, moved).filter(item => item.file.inFork).map(({ file, line, tag, name, value }) => `${file.path}:${line} <${tag} ${name}="${value}"> adds a UnoCSS attribute group. Bind the classes as a grouped :class array.`)
}
