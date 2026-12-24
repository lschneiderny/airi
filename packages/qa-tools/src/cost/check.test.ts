import { describe, expect, it } from 'vitest'

import { CostUsageError, parseCostCommand } from './check'

describe('parseCostCommand', () => {
  it.each([
    { argv: ['--help'], command: { kind: 'help' } },
    { argv: [], command: { kind: 'usage' } },
    { argv: ['profile'], command: { kind: 'profile' } },
    { argv: ['check'], command: { kind: 'check', base: 'origin/main' } },
    { argv: ['check', '--base', 'x'], command: { kind: 'check', base: 'x' } },
  ])('reads $argv', ({ argv, command }) => {
    expect(parseCostCommand(argv)).toEqual(command)
  })

  it.each([
    { argv: ['profile', '--base', 'x'], message: 'unexpected arguments: --base x' },
    { argv: ['bogus'], message: 'unknown command bogus' },
    { argv: ['check', '--frob'], message: /^Unknown option '--frob'/ },
  ])('refuses $argv', ({ argv, message }) => {
    expect(() => parseCostCommand(argv)).toThrow(CostUsageError)
    expect(() => parseCostCommand(argv)).toThrow(message)
  })
})
