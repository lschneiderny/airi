import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { utilityGroupProblems } from './utility-groups'

const script = `<script setup lang="ts">
import { defineAsyncComponent } from 'vue'
import { Label, Panel as Card } from './components'
import DynamicWrapper from './dynamic-wrapper.vue'
import LooseWrapper from './loose-wrapper.vue'
import Loose from './loose.vue'
import Missing from './missing.vue'
import Wrapper from './wrapper.vue'

const Lazy = defineAsyncComponent(() => import('./label.vue'))
</script>
`
const component = (template: string) => `${script}<template>\n${template}\n</template>\n`

describe('utilityGroupProblems', () => {
  let root: string

  beforeAll(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'utility-groups-')))
    mkdirSync(join(root, 'node_modules'))
    for (const name of ['vue', 'vue-i18n', 'vue-router'])
      symlinkSync(join(import.meta.dirname, '../../packages/stage-pages/node_modules', name), join(root, 'node_modules', name), 'junction')
    const files = {
      'components.ts': `export { default as Label } from './label.vue'\nexport { default as Panel } from './panel.vue'\n`,
      'label.vue': `<script setup lang="ts">\ndefineProps<{ text?: string }>()\n</script>\n<template><p>{{ text }}</p></template>\n`,
      'panel.vue': `<template><section><slot /></section></template>\n`,
      'wrapper.vue': `<script setup lang="ts">\nimport Label from './label.vue'\n</script>\n<template><Label /></template>\n`,
      'dynamic-wrapper.vue': `<script setup lang="ts">\ndefineProps<{ is: object }>()\n</script>\n<template><Transition><component :is="is" /></Transition></template>\n`,
      'loose-wrapper.vue': `<script setup lang="ts">\nimport Loose from './loose.vue'\n</script>\n<template><Loose /></template>\n`,
      'loose.vue': `<script setup lang="ts">\nimport { useAttrs } from 'vue'\nconst attrs = useAttrs()\n</script>\n<template><p>{{ attrs.text }}</p></template>\n`,
    }
    for (const [path, text] of Object.entries(files))
      writeFileSync(join(root, path), text)
  })

  afterAll(() => rmSync(root, { recursive: true, force: true }))

  /** The templates, each in a file of its own, that the check rejects. */
  async function rejected(templates: readonly string[]): Promise<string[]> {
    const problems = await utilityGroupProblems(root, templates.map((template, index) => ({ path: `case-${index}.vue`, after: component(template), inFork: true })))
    return templates.filter((_, index) => problems.some(problem => problem.startsWith(`case-${index}.vue:`)))
  }

  it('rejects groups on elements and on components that declare no such prop', async () => {
    const templates = [
      '<div px="2" />',
      '<p un-text="sm" />',
      '<p text="hover:(red-500 sm)" />',
      '<div v-if="true" title="note"><span bg="white/50 dark:black/50" /></div>',
      '<svg p="1"><path d="M0 0" /></svg>',
      '<Card text="sm" />',
      '<Label text="note" bg="red-500" />',
      '<Lazy bg="red-500" />',
      '<Wrapper bg="red-500" />',
      '<RouterLink to="/" text="sm" />',
      '<router-link to="/" text="sm" />',
      '<RouterLink to="/" :custom="false" text="sm" />',
      '<TransitionGroup tag="ul" flex="~ col" />',
      '<I18nT keypath="note" text="sm" />',
    ]
    expect(await rejected(templates)).toEqual(templates)
  }, 60_000)

  it('accepts real attributes, directives, props, and tags whose props it cannot tell', async () => {
    expect(await rejected([
      // UnoCSS turns most of these values into CSS.
      '<svg><path stroke="red-500" stroke-width="2" fill="none" /></svg>',
      '<input size="2">',
      '<p title="flex" data-text="sm" />',
      '<p :text="\'sm\'" />',
      '<p v-motion delay="200" duration="200" />',
      '<slot text="sm" />',
      '<Label text="sm" />',
      '<Lazy text="sm" />',
      '<Wrapper text="sm" />',
      '<Loose text="sm" />',
      '<LooseWrapper text="sm" />',
      '<DynamicWrapper :is="Card" text="sm" />',
      '<Card as-child text="sm" />',
      '<Transition text="sm"><Label /></Transition>',
      '<RouterView text="sm" />',
      '<RouterLink to="/" custom text="sm"><Label /></RouterLink>',
      '<RouterLink to="/" :custom="Boolean(Card)" text="sm"><Label /></RouterLink>',
      '<Missing text="sm" />',
      '<Unregistered text="sm" />',
      '<component :is="Card" text="sm" />',
      '<Card size="2" />',
    ])).toEqual([])
  }, 60_000)

  it('counts only groups as removed or kept', async () => {
    const other = `<script setup lang="ts">\nimport { Panel as Label } from './components'\n</script>\n<template><Label text="sm" /></template>\n`
    const lazy = `import { defineAsyncComponent } from 'vue'\n`
    const toGlobal = (path: string, code: string, size: string) => {
      const template = `<template><RouterLink text="${size}" /></template>\n`
      return { path, before: `<script setup lang="ts">\n${code}\n</script>\n${template}`, after: template, inFork: true }
    }
    const problems = await utilityGroupProblems(root, [
      { path: 'old-prop.vue', before: component('<Label text="sm" />'), inFork: true },
      { path: 'new-group.vue', after: other, inFork: true },
      // UnoCSS does not read an unquoted value.
      { path: 'old-unquoted.vue', before: component('<p m=1 ></p>'), inFork: true },
      { path: 'new-quoted.vue', after: component('<p m="1" />'), inFork: true },
      { path: 'quoted-in-place.vue', before: component('<p m=2 ></p>'), after: component('<p m="2" />'), inFork: true },
      { path: 'unquoted-copy-first.vue', before: component('<p m="3" />'), after: component('<p m=3 ></p><p m="3" />'), inFork: true },
      { path: 'own-element.vue', before: component('<Card as-child m="4" />'), after: component('<Card m="4" />'), inFork: true },
      { path: 'as-child-copy-first.vue', before: component('<Card m="5" />'), after: component('<Card as-child m="5" /><Card m="5" />'), inFork: true },
      { path: 'inline-registration.vue', before: `<script setup lang="ts">\ndefineOptions({ components: { RouterLink: { props: ['text'] } } })\n</script>\n<template><RouterLink text="lg" /></template>\n`, after: component('<RouterLink text="lg" />'), inFork: true },
      { path: 'deleted-target.vue', before: component('<Missing m="7" />'), after: component('<Missing m="7" />').replace('./missing.vue', './panel.vue'), inFork: true },
      toGlobal('lazy-target.vue', `${lazy}const RouterLink = defineAsyncComponent(() => import('./missing.vue'))`, '2xl'),
      toGlobal('inline-lazy-target.vue', `${lazy}defineOptions({ components: { RouterLink: defineAsyncComponent(() => import('./missing.vue')) } })`, '3xl'),
      toGlobal('inline-lazy-prop.vue', `${lazy}defineOptions({ components: { RouterLink: defineAsyncComponent(() => import('./label.vue')) } })`, '4xl'),
      toGlobal('method-import.vue', `const RouterLink = { props: ['text'], methods: { load: () => import('./missing.vue') } }`, '5xl'),
      toGlobal('nested-lazy.vue', `${lazy}const RouterLink = { props: ['text'], components: { Other: defineAsyncComponent(() => import('./missing.vue')) } }`, '6xl'),
      { path: 'known-target.vue', before: component('<Loose m="6" />'), after: component('<Loose m="6" />').replace('./loose.vue', './panel.vue'), inFork: true },
    ])
    expect(problems.map(problem => problem.split(':')[0]).sort()).toEqual(['inline-lazy-prop.vue', 'inline-registration.vue', 'known-target.vue', 'method-import.vue', 'nested-lazy.vue', 'new-group.vue', 'new-quoted.vue', 'own-element.vue', 'quoted-in-place.vue'])
  }, 60_000)

  it('resolves a tag through the components option before the global components', async () => {
    const view = (options: string, tag: string) => `<script setup lang="ts">\nimport { Label, Panel } from './components'\ndefineOptions(${options})\n</script>\n<template><${tag} text="sm" /></template>\n`
    const problems = await utilityGroupProblems(root, [
      { path: 'prop.vue', after: view('{ components: { RouterLink: Label } }', 'RouterLink'), inFork: true },
      { path: 'inline.vue', after: view(`{ components: { RouterLink: { props: ['text'] } } }`, 'RouterLink'), inFork: true },
      { path: 'spread.vue', after: view('{ components: { ...registry } }', 'RouterLink'), inFork: true },
      { path: 'group.vue', after: view('{ components: { Badge: Panel } }', 'Badge'), inFork: true },
      { path: 'other-option.vue', after: view('{ inheritAttrs: false }', 'RouterLink'), inFork: true },
      { path: 'spread-last.vue', after: view('{ components: { Badge: Panel, ...registry } }', 'Badge'), inFork: true },
      { path: 'spread-first.vue', after: view('{ components: { ...registry, Badge: Panel } }', 'Badge'), inFork: true },
      { path: 'options-last.vue', after: view('{ components: { Badge: Panel }, ...options }', 'Badge'), inFork: true },
      { path: 'options-first.vue', after: view('{ ...options, components: { Badge: Panel } }', 'Badge'), inFork: true },
      // Without `<script setup>`, an import reaches the template only through the option.
      { path: 'plain-import.vue', after: `<script lang="ts">\nimport { Label as RouterLink } from './components'\nexport default {}\n</script>\n<template><RouterLink text="sm" /></template>\n`, inFork: true },
    ])
    expect(problems.map(problem => problem.split(':')[0]).sort()).toEqual(['group.vue', 'options-first.vue', 'other-option.vue', 'plain-import.vue', 'spread-first.vue'])
  }, 60_000)

  it('checks unchanged markup again only when its script binds the tag to another component', async () => {
    const view = (imports: string, template: string) => `<script setup lang="ts">\n${imports}\n</script>\n<template>${template}</template>\n`
    const label = `import { Label as Badge } from './components'`
    const panel = `import { Panel as Badge } from './components'`
    const takes = (prop: string) => `(props: { ${prop}: string }) => props.${prop}`
    const registered = (name: string) => `import { Label, Panel } from './components'\ndefineOptions({ components: { Badge: ${name} } })`
    const badge = (text: string) => `<Badge text="${text}" />`
    const problems = await utilityGroupProblems(root, [
      { path: 'prop-to-group.vue', before: view(label, badge('sm')), after: view(panel, badge('sm')), inFork: true },
      { path: 'function.vue', before: view('function Badge(props: { text: string }) { return props.text }', badge('2xl')), after: view('function Badge(props: { label: string }) { return props.label }', badge('2xl')), inFork: true },
      { path: 'destructured.vue', before: view(`const { Badge } = { Badge: ${takes('text')} }`, badge('3xl')), after: view(`const { Badge } = { Badge: ${takes('label')} }`, badge('3xl')), inFork: true },
      { path: 'registered.vue', before: view(registered('Label'), badge('4xl')), after: view(registered('Panel'), badge('4xl')), inFork: true },
      { path: 'group-to-group.vue', before: view(panel, badge('xl')), after: view(`import Badge from './panel.vue'`, badge('xl')), inFork: true },
      { path: 'group-to-prop.vue', before: view(panel, badge('xs')), after: view(label, badge('xs')), inFork: true },
      { path: 'group-to-unknown.vue', before: view(panel, badge('lg')), after: view(`import Badge from './missing.vue'`, badge('lg')), inFork: true },
      { path: 'same-binding.vue', before: view(panel, badge('base')), after: view(`import { Label, Panel as Badge } from './components'`, `${badge('base')}<Label />`), inFork: true },
    ])
    expect(problems).toEqual([
      expect.stringContaining('prop-to-group.vue:4 <Badge text="sm">'),
      expect.stringContaining('function.vue:4 <Badge text="2xl">'),
      expect.stringContaining('destructured.vue:4 <Badge text="3xl">'),
      expect.stringContaining('registered.vue:5 <Badge text="4xl">'),
    ])
  }, 60_000)
})
