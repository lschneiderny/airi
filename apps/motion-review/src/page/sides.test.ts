import { describe, expect, it } from 'vitest'

import { replayOmissions, replaySides, secondaryFromAddress } from './sides'

describe('secondaryFromAddress', () => {
  it('asks for nothing without the option', () => {
    expect(secondaryFromAddress('')).toBeUndefined()
    expect(secondaryFromAddress('?hang=12')).toBeUndefined()
  })

  it('takes the default hang, or the one the address gives', () => {
    expect(secondaryFromAddress('?secondary')).toEqual({ solver: 'secondary', hangDegrees: 8 })
    expect(secondaryFromAddress('?secondary&hang=0')).toEqual({ solver: 'secondary', hangDegrees: 0 })
    expect(secondaryFromAddress('?secondary&hang=17')).toEqual({ solver: 'secondary', hangDegrees: 17 })
  })

  it('holds the hang to whole degrees from 0 to 30', () => {
    expect(secondaryFromAddress('?secondary&hang=45')?.hangDegrees).toBe(30)
    expect(secondaryFromAddress('?secondary&hang=-3')?.hangDegrees).toBe(0)
    expect(secondaryFromAddress('?secondary&hang=12.6')?.hangDegrees).toBe(13)
    expect(secondaryFromAddress('?secondary&hang=soft')?.hangDegrees).toBe(8)
  })
})

describe('replay sides', () => {
  const side = (key: 'a' | 'b', hangDegrees: number, omitted: string[]) => ({ key, gitSha: 'c0ffee00aabb', dirty: false, solver: 'secondary' as const, hangDegrees, capturedAt: '2026-12-13T10:00:00.000Z', omitted, secondaryFault: null, measured: null })

  it('names each side\'s physics, hang and commit', () => {
    expect(replaySides([side('a', 0, []), side('b', 30, [])]).map(heading => [heading.title, heading.detail])).toEqual([
      ['A · Secondary solver, hang 0°', 'c0ffee00a · recorded'],
      ['B · Secondary solver, hang 30°', 'c0ffee00a · recorded'],
    ])
  })

  it('names the faults injected into a side\'s skeleton', () => {
    expect(replaySides([{ ...side('a', 8, []), secondaryFault: 'flip:hair_1@5' }, side('b', 8, [])]).map(heading => [heading.title, heading.detail])).toEqual([
      ['A · Injected fault · Secondary solver, hang 8°', 'c0ffee00a · recorded · flip:hair_1@5'],
      ['B · Secondary solver, hang 8°', 'c0ffee00a · recorded'],
    ])
  })

  it('names what the runs left out once when they agree, and per side when they do not', () => {
    expect(replayOmissions([side('a', 0, ['morphs']), side('b', 30, ['morphs'])])).toBe('Not in these runs, so on neither side: morphs.')
    expect(replayOmissions([side('a', 0, ['morphs']), side('b', 30, ['morphs', 'lip-sync'])])).toBe('Not in run A: morphs. Not in run B: morphs, lip-sync.')
  })
})
