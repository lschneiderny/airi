import type { Example, Mark } from '@proj-airi/lab-tools/t2-3d/review/store'

import type { SideHeading } from './sides'

import { compareDesc } from 'date-fns'

type Word = NonNullable<Mark['word']>

/** What each mark word means, in one plain sentence. */
export const WORD_SENTENCES = {
  'stiff': 'A part is locked in place like a robot\'s while the rest of her moves.',
  'floaty': 'Moves drift and ease in as if she were underwater, with no snap and no weight.',
  'jerky': 'Motion stutters or snaps from pose to pose instead of flowing.',
  'sliding': 'Her feet slip along the floor as if it were ice, when they should stay put.',
  'too-much': 'A part moves far more than a person would, as if she were flailing.',
  'too-little': 'A part barely moves where a person clearly would.',
  'off-balance': 'She looks as if she would tip over: her weight is not over her feet.',
  'clipping': 'A part passes through her body or her clothes like a ghost.',
} as const satisfies Record<Word, string>

/** The scenario an example plays, by the name the page shows. */
export const SCENARIO_NAMES: Readonly<Record<string, string>> = { idle: 'standing', walk: 'walking', talk: 'talking' }

/** The command that builds the examples into the store the site reads, as the panel shows it. */
export const BUILD_COMMAND = 'pnpm lab:motion3d review examples --model <pmx> --store <motion-review directory>'

/**
 * The example each word shows: the one made last, since a later build is made on a later commit. A word the store holds
 * no example of is missing.
 */
export function examplesByWord(examples: readonly Example[]): Partial<Record<Word, Example>> {
  const latest: Partial<Record<Word, Example>> = {}
  for (const example of examples.toSorted((a, b) => compareDesc(a.createdAt, b.createdAt)))
    latest[example.word] ??= example
  return latest
}

const shortCommit = (commit: string | null) => commit?.slice(0, 9) ?? 'no commit'

/** The two sides of an example: the broken run first, then the unbroken run, each named as such. */
export function exampleSides(example: Example): (SideHeading & { key: 'broken' | 'unbroken' })[] {
  return [
    { key: 'broken', title: 'Broken on purpose', detail: `${example.recipe.fault} · ${shortCommit(example.broken.commit)}` },
    { key: 'unbroken', title: 'Unbroken', detail: `the same run without it · ${shortCommit(example.unbroken.commit)}` },
  ]
}
