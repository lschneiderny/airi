import { ESLint } from 'eslint'
import { describe, expect, it } from 'vitest'

// The repository's own config, so the test also proves the rule is registered for Vue and TypeScript sources.
const eslint = new ESLint({ cwd: new URL('../../..', import.meta.url).pathname })

async function ruleHits(code: string, filePath: string): Promise<number> {
  const [result] = await eslint.lintText(code, { filePath })
  return result.messages.filter(message => message.ruleId === 'airi/no-dynamic-i18n-key').length
}

describe('airi/no-dynamic-i18n-key', () => {
  it('flags the wrapper that hid the MCP page\'s missing tool strings', async () => {
    // From apps/stage-tamagotchi/src/renderer/pages/settings/modules/mcp.vue; see fix(i18n): add the MCP page tool strings.
    const code = `declare const t: (key: string) => string\nexport const tn = (key: string) => t(\`settings.pages.modules.mcp-server.\${key}\`)\n`
    expect(await ruleHits(code, 'apps/stage-tamagotchi/src/renderer/probe.ts')).toBe(1)
  }, 60_000)

  it('flags keys built in a Vue template and by concatenation', async () => {
    const code = `<script setup lang="ts">\ndeclare const key: string\n</script>\n\n<template>\n  <p>{{ $t(\`settings.\${key}\`) }}</p>\n  <p>{{ $t('settings.' + key) }}</p>\n</template>\n`
    expect(await ruleHits(code, 'packages/stage-ui/src/components/probe.vue')).toBe(2)
  }, 60_000)

  it('accepts full literal keys and other template strings', async () => {
    const code = `declare const t: (key: string) => string\ndeclare const a: string\nexport const title = t('settings.title')\nexport const path = String(\`\${a}.json\`)\n`
    expect(await ruleHits(code, 'packages/stage-ui/src/probe.ts')).toBe(0)
  }, 60_000)

  it('accepts a key that constants of the file complete, which x18n checks', async () => {
    const code = `<script setup lang="ts">\nconst KEY = 'settings.pages.data'\ndeclare const t: (key: string) => string\nconst title = t(\`\${KEY}.title\`)\n</script>\n\n<template>\n  <p :title="title">{{ t(\`\${KEY}.description\`) }}</p>\n</template>\n`
    expect(await ruleHits(code, 'packages/stage-ui/src/components/probe.vue')).toBe(0)
  }, 60_000)

  it('flags a key whose name is a constant elsewhere in the file and a parameter here', async () => {
    const code = `const KEY = 'settings.pages.data'\ndeclare const t: (key: string) => string\nexport const own = t(\`\${KEY}.title\`)\nexport const title = (KEY: string) => t(\`\${KEY}.title\`)\n`
    // The scan does not follow scopes, so it refuses the clear use of the name too.
    expect(await ruleHits(code, 'packages/stage-ui/src/probe.ts')).toBe(2)
  }, 60_000)

  it('flags a key that adds a runtime value to a constant', async () => {
    const code = `const KEY = 'settings.pages.data'\ndeclare const t: (key: string) => string\ndeclare const state: string\nexport const title = t(\`\${KEY}.\${state}\`)\n`
    expect(await ruleHits(code, 'packages/stage-ui/src/probe.ts')).toBe(1)
  }, 60_000)
})
