import { existsSync, readdirSync } from 'node:fs'
import { resolve } from 'node:path'

import { describe, expect, it } from 'vitest'

import { commandList, commands, helpFor, reportTopics, topicList } from './commands'

const docs = resolve(import.meta.dirname, '../../../docs/motion3d')
const all = [
  ...Object.entries(commands).map(([name, command]) => ({ argv: [name], command })),
  ...Object.entries(reportTopics).map(([name, command]) => ({ argv: ['report', name], command })),
]

describe('lab:motion3d --help', () => {
  it.each(all)('$argv prints its own usage and a doc that exists', async ({ argv, command }) => {
    const help = await helpFor([...argv, '--help'])
    expect(help).toContain(`lab:motion3d ${argv.join(' ')}`)
    expect(help).toContain(command.doc)
    expect(existsSync(resolve(docs, command.doc))).toBe(true)
  })

  it('leads to every topic doc', () => {
    expect(readdirSync(docs).sort()).toEqual([...new Set(all.map(({ command }) => command.doc))].sort())
  })

  it('lists the commands, or the topics after report', async () => {
    expect(await helpFor(['--help'])).toBe(commandList)
    expect(await helpFor(['report', '--help'])).toBe(topicList)
    expect(await helpFor(['gate', 'run-folder'])).toBeUndefined()
  })
})
