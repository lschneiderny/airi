import { existsSync, readdirSync } from 'node:fs'
import { resolve } from 'node:path'

import { describe, expect, it } from 'vitest'

import * as v from 'valibot'

import { labelsFileSchema } from '../inject/labels'
import { matrixFileSchema } from '../matrix/plan'
import { commandList, commands, helpFor, injectCommands, matrixCommands, reportTopics, topicList } from './commands'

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

describe('the tools that take a command by name', () => {
  it('lets a matrix file name gate and the matrix reports, in table order', () => {
    expect(matrixCommands).toEqual(['gate', 'gaze-order', 'gesture-timing', 'emotion-table', 'cue-body', 'ownership', 'turn', 'pops', 'idle-acts', 'walk-form', 'rest'])
  })

  it('lets an inject case score gate and the single-run reports, in table order', () => {
    expect(injectCommands).toEqual(['gate', 'gaze-order', 'pops', 'walk-form', 'rest', 'talk-form'])
  })

  it('flags no command but gate, and gives no topic that records no verdict to the matrix or inject', () => {
    const flagged = Object.entries(commands).filter(([, row]) => row.matrix || row.inject || row.noVerdict).map(([name]) => name)
    expect(flagged).toEqual(['gate'])
    const noVerdict = Object.values(reportTopics).filter(row => row.noVerdict)
    expect(noVerdict.length).toBeGreaterThan(0)
    expect(noVerdict.filter(row => row.matrix || row.inject)).toEqual([])
  })

  it('refuses a talk-form matrix report and a turn inject case at the schema', () => {
    const matrix = { kind: 'motion3d-matrix', version: 1, rigs: {}, runs: [], reports: [{ id: 'r', command: 'talk-form', runs: ['a'] }] }
    const labels = { kind: 'motion3d-inject-labels', version: 1, cases: [{ id: 'c', source: 'run', operations: [], report: { command: 'turn' }, expect: { lines: {} } }] }
    expect(v.safeParse(matrixFileSchema, matrix).success).toBe(false)
    expect(v.safeParse(matrixFileSchema, { ...matrix, reports: [{ ...matrix.reports[0], command: 'turn' }] }).success).toBe(true)
    expect(v.safeParse(labelsFileSchema, labels).success).toBe(false)
    expect(v.safeParse(labelsFileSchema, { ...labels, cases: [{ ...labels.cases[0], report: { command: 'talk-form' } }] }).success).toBe(true)
  })
})
