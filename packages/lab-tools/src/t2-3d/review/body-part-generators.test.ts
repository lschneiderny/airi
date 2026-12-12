import { readdirSync, readFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { BODY_CHANNELS } from '@proj-airi/motion-driver-humanoid/performance'
import { describe, expect, it } from 'vitest'

import { candidateGenerators, channelsOfPart, GENERATORS, partsOfChannel, partsOfGenerator, SUPPORT_MODULES } from './body-part-generators'
import { BODY_PARTS } from './store'

const repoRoot = fileURLToPath(new URL('../../../../../', import.meta.url))
const PERFORMANCE = 'packages/motion-driver-humanoid/src/performance'

describe('the performer\'s channels', () => {
  it('each pose a body part', () => {
    expect(BODY_CHANNELS.filter(channel => partsOfChannel(channel).length === 0)).toEqual([])
  })

  it('stay on their own side', () => {
    expect(partsOfChannel('leftElbow')).toEqual(['left-arm'])
    expect(partsOfChannel('rightIndex1')).toEqual(['right-hand'])
    expect(partsOfChannel('neckYaw')).toEqual(['head', 'neck-shoulders'])
    expect(channelsOfPart('left-leg')).toEqual([])
    expect(channelsOfPart('hips')).toEqual(['pelvisX', 'pelvisY', 'pelvisZ', 'hipsYaw', 'hipsPitch', 'hipsRoll'])
  })
})

describe('the generators', () => {
  it('account for every module of the performer', () => {
    const modules = readdirSync(join(repoRoot, PERFORMANCE)).filter(name => name.endsWith('.ts') && !name.includes('.test'))
    const listed = new Set([...SUPPORT_MODULES, ...GENERATORS.map(({ code }) => code[0]).filter(path => dirname(path) === PERFORMANCE).map(path => basename(path))])

    // A module that fails here is a new generator, which needs a row with the blocks it writes, or new support code.
    expect(modules.filter(name => !listed.has(name))).toEqual([])
    expect([...listed].filter(name => !modules.includes(name))).toEqual([])
  })

  it('are where the list says', () => {
    const lost = GENERATORS.filter(({ code: [path, symbol] }) => !readFileSync(join(repoRoot, path), 'utf8').includes(symbol))

    expect(lost.map(({ id }) => id)).toEqual([])
  })

  it('each move a body part, and every body part has one', () => {
    expect(GENERATORS.filter(generator => partsOfGenerator(generator).length === 0)).toEqual([])
    expect(BODY_PARTS.filter(part => candidateGenerators(part).length === 0)).toEqual([])
  })

  it('cite every layer the performer registers', () => {
    const layers = readFileSync(join(repoRoot, PERFORMANCE, 'layers.ts'), 'utf8')
    const registered = [...layers.slice(layers.indexOf('export function createPerformanceLayers')).matchAll(/\b(create\w+)\(/g)].map(match => match[1]).filter(name => name !== 'createPerformanceLayers')
    const cited = new Set(GENERATORS.map(({ code }) => code[1]))

    expect(registered.length).toBeGreaterThan(0)
    // A layer that fails here needs a row with the blocks it writes.
    expect(registered.filter(name => !cited.has(name))).toEqual([])
  })

  it('cite every class of a generator module that the performer builds', () => {
    const performer = readFileSync(join(repoRoot, PERFORMANCE, 'index.ts'), 'utf8')
    const built = [...performer.matchAll(/^import \{([^}]+)\} from '\.\/([\w-]+)'$/gm)]
      .filter(([, , module]) => !SUPPORT_MODULES.includes(`${module}.ts`))
      .flatMap(([, names]) => names.split(',').map(name => name.trim()))
      .filter(name => performer.includes(`new ${name}(`))
    const cited = new Set(GENERATORS.map(({ code }) => code[1]))

    expect(built.length).toBeGreaterThan(0)
    // A class that fails here is a generator the performer runs, which needs a row with the blocks it writes.
    expect(built.filter(name => !cited.has(name))).toEqual([])
  })

  it('reach a part by posing it or by moving what it hangs from', () => {
    const ids = (part: typeof BODY_PARTS[number], direct: boolean) => candidateGenerators(part).filter(candidate => candidate.direct === direct).map(({ generator }) => generator.id)

    expect(ids('left-leg', true)).toEqual(['gait', 'turn-planner', 'foot-contact'])
    expect(ids('left-leg', false)).toEqual(['posture', 'emotion', 'rest', 'act', 'talk-trunk', 'reaction'])
    expect(ids('feet', true)).toEqual(['posture', 'gait', 'turn-planner', 'foot-contact', 'act'])
    // The breath writes the trunk and no head channel, and the head rides on the trunk.
    expect(ids('head', true)).not.toContain('breath')
    // A turn on the spot changes the way she faces, and the head follows. So it does the talking trunk.
    expect(ids('head', false)).toEqual(['breath', 'turn-planner', 'talk-trunk'])
    expect(candidateGenerators('feet').map(({ generator }) => generator.id)).not.toContain('breath')
  })
})
