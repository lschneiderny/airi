import { describe, expect, it } from 'vitest'

import { policyDocsGuarded } from './policy-docs'

describe('policyDocsGuarded', () => {
  it.each([
    'docs/ai/context/a.md',
    'docs/ai/context/3d-character-roadmap.md',
    'packages/lab-tools/README.md',
  ])('runs the policy docs test for %s', (path) => {
    expect(policyDocsGuarded.test(path)).toBe(true)
  })

  it.each([
    'docs/ai/context/sub/a.md',
    'docs/ai/context/a.MD',
    'docs/ai/context/.md',
    'packages/lab-tools/README.mdx',
  ])('leaves %s out', (path) => {
    expect(policyDocsGuarded.test(path)).toBe(false)
  })
})
