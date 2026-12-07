import type { SettingsSearchRouteNode } from './settings-search'

import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createSettingsSearch } from './settings-search'

describe('createSettingsSearch', () => {
  let dir = ''

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'settings-search-'))
    vi.useFakeTimers()
  })

  afterEach(async () => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    await rm(dir, { recursive: true, force: true })
  })

  /** Scans one settings page, and returns its search keys and the report of names that the scan cannot read. */
  async function scanPage(source: string) {
    const component = join(dir, 'page.vue')
    await writeFile(component, source)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const meta: Record<string, unknown> = {}
    const route: SettingsSearchRouteNode = { fullPath: '/settings/page', component, meta, addToMeta: added => Object.assign(meta, added) }

    await createSettingsSearch().extendRoute(route)
    // Development reports unreadable names once the routes settle.
    vi.advanceTimersByTime(1000)
    return { keys: meta.searchKeys, report: warn.mock.calls.map(call => String(call[0])).join('\n') }
  }

  it('lists every key of a v-for over a constant list', async () => {
    const { keys, report } = await scanPage(`
<script setup lang="ts">
const SLOTS: readonly string[] = ['idle', 'sit']
const fields = [
  { key: 'stride', label: 'stride', min: -1 },
  { key: 'armSwing', label: 'arm_swing', min: -1 },
] as const satisfies ReadonlyArray<{ key: string, label: string, min: number }>
</script>

<template>
  <FieldCombobox v-for="slot in SLOTS" :key="slot" :label="t(\`stance.\${slot}\`)" />
  <FieldRange v-for="field in fields" :key="field.key" :label="t(\`gait.\${field.label}\`)" />
</template>
`)

    expect(report).toBe('')
    expect(keys).toEqual(['stance.idle', 'stance.sit', 'gait.stride', 'gait.arm_swing'])
  })

  it('reports a v-for key over runtime data', async () => {
    const { keys, report } = await scanPage(`
<script setup lang="ts">
import { ref } from 'vue'

const slots = ref(['idle'])
</script>

<template>
  <FieldCombobox v-for="slot in slots" :key="slot" :label="t(\`stance.\${slot}\`)" />
</template>
`)

    expect(keys).toBeUndefined()
    expect(report).toContain(`t(\`stance.\${slot}\`)`)
  })
})
