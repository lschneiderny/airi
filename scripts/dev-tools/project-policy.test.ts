import { describe, expect, it } from 'vitest'

import { addedSourceProblems, historyProblems, inFork, projectProblems, upstreamPaths } from './project-policy'

const settings = 'packages/stage-pages/src/pages/settings/account.vue'
const route = '<route lang="yaml">\nmeta:\n  layout: settings\n</route>'
const template = '<template><div /></template>'

function check(path: string, text: string | undefined, previous?: string, siblings: Record<string, string> = {}) {
  const read = (name: string) => name === path ? text : siblings[name]
  return projectProblems([{ path, status: text === undefined ? 'deleted' : previous === undefined ? 'added' : 'modified' }], name => read(name) !== undefined, read, () => previous ?? '')
}

describe('branch policy', () => {
  it('checks either half of a nested instruction pair, including deletions', () => {
    const agents = 'packages/ui/AGENTS.md'
    const claude = 'packages/ui/CLAUDE.md'
    expect(check(agents, 'rules')).toHaveLength(1)
    expect(check(claude, undefined, '@AGENTS.md', { [agents]: 'rules' })).toHaveLength(1)
    expect(check(agents, undefined, 'rules')).toEqual([])
    expect(check(claude, '@AGENTS.md\nmore', undefined, { [agents]: 'rules' })).toHaveLength(1)
    expect(check(agents, 'rules', undefined, { [claude]: '@AGENTS.md\r\n' })).toEqual([])
    expect(check('AGENTS.md', 'root')).toEqual([])
  })

  it('checks the parsed route metadata, excluding shared components and existing alternate layouts', () => {
    const plain = route.replace('layout: settings', 'layout: plain')
    expect(check(settings, template + route)).toEqual([])
    expect(check(settings, template + plain)).toHaveLength(1)
    expect(check(settings, template + plain, template + plain)).toEqual([])
    expect(check(settings, template, template + route)).toHaveLength(1)
    expect(check(settings, template + route.replace('meta:', 'other:'))).toHaveLength(1)
    expect(check(settings.replace('settings', 'devtools/components'), template)).toEqual([])
    expect(check('apps/stage-tamagotchi/src/renderer/pages/devtools/index.vue', template)).toHaveLength(1)
  })

  it('rejects a page that leaves its alternate layout for anything but settings', () => {
    const plain = route.replace('layout: settings', 'layout: plain')
    expect(check(settings, template + plain.replace('plain', 'stage'), template + plain)).toHaveLength(1)
    expect(check(settings, template, template + plain)).toHaveLength(1)
    expect(check(settings, template + route, template + plain)).toEqual([])
  })

  it('reads the layout that a definePage macro puts over the route block', () => {
    const page = (code: string, block = route) => `<script setup lang="ts">\n${code}\n</script>${template}${block}`
    const plain = 'definePage({ meta: { layout: \'plain\' } })'
    expect(check(settings, page(plain))).toEqual([expect.stringContaining('found: plain')])
    for (const conflict of [
      'definePage({ \'meta\': { layout: \'plain\' }, props: true })',
      'definePage({ meta: { layout: \'settings\', [\'layout\']: \'plain\' } })',
      'definePage({ meta: { layout: \'settings\', ...{ layout: \'plain\' } } })',
      'definePage({ meta: { layout: settings } })',
    ])
      expect(check(settings, page(conflict)), conflict).toHaveLength(1)
    expect(check(settings, page(plain), page(plain))).toEqual([])
    const plainRoute = route.replace('settings', 'plain')
    expect(check(settings, page(plain.replace('plain', 'settings'), plainRoute))).toHaveLength(1)
    // An existing conflict in one source excuses only that source.
    expect(check(settings, page(plain, plainRoute), page(plain))).toEqual([expect.stringContaining('<route lang="yaml">')])
    expect(check(settings, page(plain, plainRoute), page('', plainRoute))).toEqual([expect.stringContaining('definePage')])
    expect(check(settings, page('', plainRoute), page(plain, plainRoute))).toEqual([])
    for (const valid of [
      'definePage({ \'meta\': { layout: \'plain\' } })',
      'definePage({ meta: { layout: `settings` } })',
      'definePage({ meta: { layout: \'settings\' as const } })',
      'definePage({ meta: { layout: \'plain\', ...{ layout: \'settings\' } } })',
      plain.replace('plain', 'settings'),
      'definePage({ name: \'plain\', meta: { title: \'plain\' } })',
      `// ${plain}`,
      `const example = "${plain}"`,
      `router.${plain}`,
      `function later() {\n  ${plain}\n}`,
    ])
      expect(check(settings, page(valid)), valid).toEqual([])
  })

  it('counts a component beside a page as a route, as the router does, and names the folder that the router skips', () => {
    const pages = 'apps/stage-tamagotchi/src/renderer/pages/settings/connection'
    const card = `${pages}/server-channel-qr-card.vue`
    const typed = `<script setup lang="ts">const size = 1</script>${template}`
    expect(check(card, typed, template)).toEqual([])
    expect(check(card, typed)).toEqual([expect.stringContaining('components/')])
    expect(check(`${pages}/components/server-channel-qr-card.vue`, typed)).toEqual([])
    expect(check(`${pages}/components/tabs/address.vue`, template)).toEqual([])
  })

  it('accepts scriptless templates and typed setup scripts', () => {
    const path = 'packages/ui/src/sheet.vue'
    expect(check(path, template)).toEqual([])
    expect(check(path, '<script setup lang="ts">const size = 1</script>')).toEqual([])
    expect(check(path, '<script>export default {}</script>')).toHaveLength(1)
  })

  it('covers new workspace packages, root launchers and generated paths', () => {
    expect(check('apps/demo/package.json', '{}')).toHaveLength(1)
    expect(check('apps/demo/README.md', undefined, 'docs', { 'apps/demo/package.json': '{}' })).toHaveLength(1)
    expect(check('scripts/package.json', '{}')).toHaveLength(1)
    expect(check('plugins/airi-plugin-web-extension/.wxt/entry.ts', '')).toHaveLength(1)
    expect(check('packages/ui/src/sampleCard.ts', '')).toHaveLength(1)
    expect(check('packages/ui/src/sample-card.test.ts', '')).toEqual([])
  })

  it.each([
    'pnpm --filter demo dev',
    'pnpm --silent --filter demo dev',
    'pnpm --dir apps/demo --filter=demo dev',
    'pnpm run -F demo dev',
    'pnpm build && pnpm -r -F demo dev',
    'node_modules/.bin/vite.cmd --host',
    '"node_modules/.bin/vite.cmd" --host',
    'pnpm exec vite.cmd --host',
    'cross-env MODE="a b" pnpm --filter "demo" dev',
    'node scripts/prepare.mjs & pnpm --filter demo dev',
    'if test -d apps/demo; then pnpm --filter demo dev; fi',
    'if test -d apps/demo; then node cli; else pnpm --filter demo dev; fi',
    'for demo in x; do pnpm -F demo dev; done',
    'if ! pnpm --filter demo build; then exit 1; fi',
    'until pnpm -F demo dev; do sleep 1; done',
  ])('rejects a root dev script that goes through a shim: %s', (script) => {
    expect(check('package.json', JSON.stringify({ scripts: { 'dev:demo': script } }))).toEqual([expect.stringContaining('dev:demo')])
  })

  it.each([
    ['dev:demo', 'node scripts/dev.mjs apps/demo dev'],
    ['dev:demo', 'docker compose -f compose.yaml up'],
    ['dev:demo', 'pnpm run codegen --filter fixtures'],
    ['dev:demo', 'pnpm exec turbo run dev --filter=demo'],
    ['dev:demo', 'node scripts/dev.mjs apps/demo dev --fixture windows.cmd.json'],
    ['dev:demo', 'node scripts/check.mjs --fixture vite.cmd'],
    ['dev:demo', 'node scripts/check.mjs "Do not run; pnpm --filter demo dev"'],
    ['dev:demo', 'node scripts/check.mjs \'Do not run && vite.cmd\''],
    ['dev:demo', 'node scripts/check.mjs "if x; then pnpm -F demo dev; fi"'],
    ['dev:demo', 'if test -d apps/demo; then node scripts/dev.mjs apps/demo dev; fi'],
    ['dev:demo', 'node scripts/check.mjs then pnpm -F demo dev'],
    ['dev:demo', '"then" pnpm -F demo dev'],
    ['build:demo', 'pnpm --silent --filter demo build'],
  ])('accepts %s as %s', (name, script) => {
    expect(check('package.json', JSON.stringify({ scripts: { [name]: script } }))).toEqual([])
  })

  it.each(['| Kept |', '|  Kept  |', '|Kept|'])('excludes upstream paths marked %s on directory boundaries, but never instruction files, which the fork owns', (status) => {
    const kept = upstreamPaths(`| \`packages/a\`, \`packages/b\` ${status} example |\n| \`evals/*\` ${status} suites |\n| \`packages/c\` | Supported | Kept |`)
    expect(inFork('evals/demo/package.json', kept)).toBe(false)
    expect(inFork('packages/c/src/new.ts', kept)).toBe(true)
    expect(inFork('packages/b/CLAUDE.md', kept)).toBe(true)
    expect(inFork('packages/b/src/new.ts', kept)).toBe(false)
    expect(inFork('packages/b-other/src/new.ts', kept)).toBe(true)
  })

  it('distinguishes examples and special flags from new violations', () => {
    const path = 'packages/ui/src/example.vue'
    const checkLine = (text: string, file = path) => addedSourceProblems([{ path: file, text, line: 2 }], () => undefined)
    expect(checkLine('// ===== section')).toHaveLength(1)
    expect(checkLine('  <!-- ===== body ===== -->')).toHaveLength(1)
    expect(checkLine('const marker = "// ====="')).toEqual([])
    expect(checkLine('<!-- body -->')).toEqual([])
    expect(checkLine('  <p>a ===== b</p>')).toEqual([])
    expect(checkLine('const analyser = audio.createAnalyser()')).toHaveLength(1)
    expect(checkLine('const analyser = audio.createAnalyser()', 'packages/audio/src/spectrum.ts')).toEqual([])
    expect(checkLine('const analyser = startAnalyzer(audio)')).toEqual([])
    expect(checkLine('@font-face {')).toHaveLength(1)
    expect(checkLine('font-family: system-ui')).toHaveLength(1)
    expect(checkLine('font-family: var(--font)')).toEqual([])
    for (const reproduction of ['packages/ui/src/window.story.vue', 'packages/scenarios-demo/src/window.vue']) {
      expect(checkLine('@font-face {', reproduction)).toEqual([])
      expect(checkLine('font-family: "Example OS"', reproduction)).toEqual([])
    }
    expect(checkLine('"@fontsource/example": "catalog:"', 'packages/ui/package.json')).toHaveLength(1)
    expect(checkLine('const day = 24 * 60 * 60 * 1_000')).toHaveLength(1)
    expect(checkLine('const label = "24 * 60 * 60 * 1000"')).toEqual([])
    expect(checkLine('const hour = 60 * 60 * 1000')).toEqual([])
    expect(checkLine('// NOTICE:')).toHaveLength(1)
    expect(addedSourceProblems([{ path, text: '// NOTICE:', line: 1 }], () => '// NOTICE:\n// why\n// cause\n// source\n// removal')).toEqual([])
  })

  it.each([
    'Run `pnpm -F @proj-airi/ui build` first.',
    '`pnpm --filter=@proj-airi/ui run test:run`',
    'pnpm -F @proj-airi/ui typecheck',
    '  $ pnpm run --filter ./packages/ui test # all tests',
  ])('rejects a standard package command in guidance, inline or on a line of a fence: %s', (text) => {
    expect(addedSourceProblems([{ path: 'packages/ui/AGENTS.md', text, line: 2 }], () => undefined)).toHaveLength(1)
  })

  it.each([
    ['AGENTS.md', '`pnpm -F @proj-airi/ui build --watch`'],
    ['AGENTS.md', 'pnpm -F @proj-airi/ui test:run --project node'],
    ['AGENTS.md', 'pnpm -F @proj-airi/ui exec vitest run src/a.test.ts'],
    ['AGENTS.md', 'Do not list the standard `pnpm -F <package> build` shape.'],
    ['packages/ui/README.md', 'pnpm -F @proj-airi/ui build'],
  ])('accepts in %s: %s', (path, text) => {
    expect(addedSourceProblems([{ path, text, line: 2 }], () => undefined)).toEqual([])
  })

  it('checks local subjects and branch types, including breaking changes and detached heads', () => {
    expect(historyProblems('user/fix/cleanup', ['fix(ui)!: drop stale state'])).toEqual([])
    expect(historyProblems(null, ['docs: document setup'])).toEqual([])
    expect(historyProblems('main', [])).toEqual([])
    expect(historyProblems('feature', ['wip', 'feat: :sparkles: add gesture'])).toEqual([expect.stringContaining('feature'), expect.stringContaining('wip'), expect.stringContaining('add gesture')])
  })
})
