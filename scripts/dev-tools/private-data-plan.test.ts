import { describe, expect, it } from 'vitest'

import { addedLines, findPrivateData, messageLines } from './private-data-plan'

// Built from parts so this file never adds a line the check would flag.
const home = (name: string) => ['', 'home', name, ''].join('/')
const mount = (name: string) => ['', 'mnt', name].join('/')

const identity = { username: 'alex', hostname: 'alex-desk', email: 'alex@mail.test' }
const now = new Date(2026, 10, 30, 15)

function scan(text: string, options: { identityOnly?: boolean } = {}) {
  return findPrivateData([{ path: 'a.md', line: 1, text }], identity, { now, ...options }).map(({ rule, match }) => ({ rule, match }))
}

describe('findPrivateData', () => {
  it.each([
    ['a branch', 'pnpm wt new x --branch alex/feat/x', 'alex'],
    ['a machine label', '--machine-label ALEX-linux-4060ti', 'ALEX'],
    ['a host name', 'ssh alex-desk', 'alex-desk'],
    ['an email', 'author: alex@mail.test', 'alex@mail.test'],
  ])('flags the local identity in %s', (_, text, match) => {
    expect(scan(text)).toContainEqual({ rule: 'local-identity', match })
  })

  it('leaves words that only contain the user name alone', () => {
    expect(scan('alexandria and realex')).toEqual([])
  })

  it('flags home folders and mounted volumes but not the reserved home or placeholders', () => {
    expect(scan(`cd ${home('sam')}src`)).toEqual([{ rule: 'home-path', match: home('sam') }])
    expect(scan(`workspace_root: ${mount('dev')}/projects`)).toEqual([{ rule: 'mount-path', match: mount('dev') }])
    expect(scan(`${home('user')}x, ${home('<user>')}x, ${home('$USER')}x`)).toEqual([])
  })

  it.each(['sample', '.sample', '-sample', '.sample two', 'user..name', 'user-', 'user two', 'user  two', 'useré'])('checks the complete Windows home name %s', (name) => {
    for (const separator of ['\\', '/', '\\\\']) {
      const path = ['z:', 'uSeRs', name, 'src'].join(separator)
      expect(scan(path)).toEqual([{ rule: 'home-path', match: path.slice(0, -3) }])
      expect(scan(path, { identityOnly: true })).toEqual([])
    }
  })

  it('distinguishes Windows user folders from placeholders and reports each path once', () => {
    const path = (name: string) => ['C:', 'Users', name].join('/')
    for (const name of ['user', '<user>', '$USER', '{user}'])
      expect(scan(`${path(name)}/src`)).toEqual([])
    expect(scan(path('sample'))).toEqual([{ rule: 'home-path', match: path('sample') }])
    expect(scan(`${path('sample')}/src`)).toHaveLength(1)
  })

  it('finds a Windows home folder in prose and quotes, and leaves the reserved account alone', () => {
    const path = (name: string) => ['C:', 'Users', name].join('\\')
    const flagged: [string, string][] = [
      [`Open ${path('sample')}, then restart.`, path('sample')],
      [`Open ${path('sample')}.`, path('sample')],
      [`(${path('user.name')})`, path('user.name')],
      [`"${path('user two')}"`, path('user two')],
      [`"${path('user  two')}"`, path('user  two')],
      [`"${path('user-')}"`, path('user-')],
      [`Open ${path('user-')}, then restart.`, path('user-')],
      [`${path('sample-')}  left`, path('sample-')],
      [`Open ${path('.sample')}, then restart.`, path('.sample')],
      [`"${path('-sample two')}"`, path('-sample two')],
      [`cp ${path('SAMPLE~1')}\\a b`, path('SAMPLE')],
      [`${path('e\u0301lan')} left`, path('e\u0301lan')],
    ]
    for (const [text, match] of flagged)
      expect(scan(text)).toEqual([{ rule: 'home-path', match }])
    for (const text of [`Use ${path('user')}.`, `Open ${path('...')}`, `${path('user')} is reserved`, `${path('user')}  is reserved`, `${path('user')} - reserved`, `(${path('User')}), "${path('user')}"`, `'${path('user')}' or '${path('%USERNAME%')}'`])
      expect(scan(text)).toEqual([])
  })

  it('checks only the identity in content merged from upstream', () => {
    expect(scan(`${home('sam')} ${mount('dev')}`, { identityOnly: true })).toEqual([])
    expect(scan(`${home('alex')}`, { identityOnly: true })).toEqual([{ rule: 'local-identity', match: 'alex' }])
  })

  it('accepts an exception until its expiry day', () => {
    const line = (expiry: string) => `${home('sam')} // private-data-ok(${expiry}, Sam Reviewer): fixture of an upstream path`
    expect(scan(line('2026-12-01'))).toEqual([])
    expect(scan(line('2026-11-30'))).toContainEqual({ rule: 'exception', match: 'private-data-ok expired on 2026-11-30' })
  })

  it.each([
    ['no approver', 'private-data-ok(2027-01-01, ): reason'],
    ['no reason', 'private-data-ok(2027-01-01, Sam):'],
    ['no date', 'private-data-ok(soon, Sam): reason'],
  ])('rejects an exception with %s', (_, marker) => {
    expect(scan(`${home('sam')} ${marker}`).map(({ rule }) => rule)).toEqual(['home-path', 'exception'])
  })
})

describe('addedLines', () => {
  it('scans header-shaped additions and counts context but skips newline markers', () => {
    const diff = [
      '+++ b/a file.md\t',
      '@@ -5,2 +5,3 @@',
      ' context',
      '-old',
      '\\ No newline at end of file',
      '+++ /dev/null',
      `+${mount('sample')}`,
      '\\ No newline at end of file',
      '+++ b/next.md',
      '@@ -0,0 +1 @@',
      '+++ b/other',
    ].join('\n')
    const lines = addedLines(diff)
    expect(lines).toEqual([
      { path: 'a file.md', line: 6, text: '++ /dev/null' },
      { path: 'a file.md', line: 7, text: mount('sample') },
      { path: 'next.md', line: 1, text: '++ b/other' },
    ])
    expect(findPrivateData(lines, {}, { now })).toMatchObject([{ rule: 'mount-path', line: 7 }])
  })

  it('numbers added lines in the new file and skips deleted files', () => {
    const diff = [
      'diff --git a/x.md b/x.md',
      '--- a/x.md',
      '+++ b/x.md',
      '@@ -3,0 +4,2 @@ heading',
      '+one',
      '+two',
      '@@ -9 +11 @@',
      '-old',
      '+new',
      'diff --git a/gone.md b/gone.md',
      '--- a/gone.md',
      '+++ /dev/null',
      '@@ -1 +0,0 @@',
      '-gone',
    ].join('\n')
    expect(addedLines(diff)).toEqual([
      { path: 'x.md', line: 4, text: 'one' },
      { path: 'x.md', line: 5, text: 'two' },
      { path: 'x.md', line: 11, text: 'new' },
    ])
  })
})

describe('messageLines', () => {
  it('skips the comment lines Git strips', () => {
    expect(messageLines('fix: x\n# Please enter\nbody').map(line => line.text)).toEqual(['fix: x', 'body'])
  })
})
