import { escapeRegExp } from './regexp'

/** The policy docs. `policy-docs.test.ts` checks each `.md` file directly inside it that states it describes the code. */
export const policyDocsDir = 'docs/ai/context'

/**
 * The most bytes each file may hold, which `policy-docs.test.ts` checks. Both grew past 280 KB when each change added
 * its results. The roadmap is retired and stays a pointer.
 */
export const policyDocSizeLimits: Readonly<Record<string, number>> = {
  'docs/ai/context/3d-character-roadmap.md': 2_000,
  'packages/lab-tools/README.md': 8_000,
}

/**
 * The paths whose change makes `pnpm verify` run `policy-docs.test.ts` (`fileGuards` in `verify-plan.ts`): a `.md`
 * file directly inside {@link policyDocsDir}, and each file with a size limit.
 */
export const policyDocsGuarded = new RegExp(`^(?:${escapeRegExp(policyDocsDir)}/[^/]+\\.md|${Object.keys(policyDocSizeLimits).map(escapeRegExp).join('|')})$`)
