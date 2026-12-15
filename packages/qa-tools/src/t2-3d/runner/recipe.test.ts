import type { MotionTraceSource } from '@proj-airi/motion-driver-humanoid/motion-trace'

import type { Motion3dRunRecipe, RunRecipeValues } from './recipe'

import { parseArgs } from 'node:util'

import { NEUTRAL_GAIT_STYLE } from '@proj-airi/motion-driver-humanoid/locomotion'
import { describe, expect, it } from 'vitest'

import { Motion3dUsageError, readRunRecipe, recordedKnobs, RUN_RECIPE_OPTIONS, runRecipeArguments, runRecipeDetail, runRecipeFrom } from './recipe'

function source(detail: MotionTraceSource['detail']): MotionTraceSource {
  return { level: 't2-3d', scenario: { id: 'walk', class: 'walk', seed: 1 }, gitSha: null, dirty: null, stages: { pose: [], surface: [] }, omitted: [], detail }
}

/** The detail as a stored trace gives it back: through its JSON. */
const stored = (detail: MotionTraceSource['detail']): MotionTraceSource['detail'] => JSON.parse(JSON.stringify(detail))

describe('runRecipeFrom', () => {
  it('applies the scenario\'s length and warm-up, seed 1 and every knob at its default', () => {
    expect(runRecipeFrom({ scenario: 'idle' })).toMatchObject({ seed: 1, seconds: 60, warmupSeconds: 10, acts: 'on', walkStyle: null, mood: null, energy: null, pep: 0 })
  })

  it('takes the acts switch for the idle-acts pair', () => {
    expect([runRecipeFrom({ scenario: 'idle', acts: 'on' }).acts, runRecipeFrom({ scenario: 'idle', acts: 'off' }).acts]).toEqual(['on', 'off'])
  })

  it('takes a walk style in degrees for its angles, a held mood and a starting energy', () => {
    const recipe = runRecipeFrom({ 'scenario': 'walk', 'walk-style': 'armSwing=0.5,head=10,wristCarry=10,handCurl=2', 'mood': '-0.5,0.25,0.75', 'energy': '0.2' })
    expect(recipe.walkStyle).toMatchObject({ armSwing: 0.5, speed: 1, handCurl: 2 })
    expect(recipe.walkStyle?.head).toBeCloseTo(10 * Math.PI / 180, 12)
    expect(recipe.walkStyle?.wristCarry).toBeCloseTo(10 * Math.PI / 180, 12)
    expect(recipe.mood).toEqual({ valence: -0.5, arousal: 0.25, tension: 0.75 })
    expect(recipe.energy).toBe(0.2)
  })

  it('takes a pep for the whole run', () => {
    expect([runRecipeFrom({ scenario: 'speak', pep: '0.5' }).pep, runRecipeFrom({ scenario: 'speak', pep: '1' }).pep]).toEqual([0.5, 1])
  })

  it.each(['idle', 'sleepy-no-clip'])('accepts up to 600 s for the idle-class scenario %s (owner decision O1)', (scenario) => {
    expect(runRecipeFrom({ scenario, seconds: '600' }).seconds).toBe(600)
  })

  it.each<[string, RunRecipeValues]>([
    ['unknown scenario', { scenario: 'missing' }],
    ['idle duration over its cap', { scenario: 'idle', seconds: '601' }],
    ['duration over the cap of a scenario that is not idle-class', { scenario: 'gaze-shift', seconds: '121' }],
    ['invalid seed', { scenario: 'idle', seed: 'NaN' }],
    ['invalid acts switch', { scenario: 'idle', acts: 'maybe' }],
    ['unknown walk style key', { 'scenario': 'walk', 'walk-style': 'swagger=2' }],
    ['walk style value out of bounds', { 'scenario': 'walk', 'walk-style': 'armSwing=5' }],
    ['walk style key without a value', { 'scenario': 'walk', 'walk-style': 'head' }],
    ['walk style assignment with two values', { 'scenario': 'walk', 'walk-style': 'head=10=2' }],
    ['empty walk style', { 'scenario': 'walk', 'walk-style': '' }],
    ['mood out of range', { scenario: 'walk', mood: '0,0,2' }],
    ['mood with an empty value', { scenario: 'walk', mood: '0,,0' }],
    ['energy out of range', { scenario: 'walk', energy: '1.5' }],
    ['empty energy', { scenario: 'walk', energy: '' }],
    ['pep out of range', { scenario: 'speak', pep: '1.5' }],
    ['empty pep', { scenario: 'speak', pep: '' }],
    ['unknown fault', { scenario: 'walk', fault: 'arms-everywhere' }],
    ['jump too short for both turns', { scenario: 'jump', seconds: '10' }],
  ])('refuses %s', (_, values) => {
    expect(() => runRecipeFrom(values)).toThrow(Motion3dUsageError)
  })
})

describe('recorded knobs', () => {
  it('records nothing for every knob at its default, so a run without the flags keeps its trace bytes', () => {
    expect(runRecipeDetail(runRecipeFrom({ scenario: 'walk' }))).toEqual({})
    expect(runRecipeDetail(runRecipeFrom({ scenario: 'walk', acts: 'on', pep: '0' }))).toEqual({})
  })

  it('records a fault by its name alone', () => {
    expect(runRecipeDetail(runRecipeFrom({ scenario: 'walk', fault: 'arms-swing-x3' }))).toEqual({ fault: 'arms-swing-x3' })
  })

  it('refuses a recorded fault the runner does not know', () => {
    expect(() => recordedKnobs({ fault: 'arms-everywhere' })).toThrow(Motion3dUsageError)
  })

  it('reads back every knob a run recorded', () => {
    const recipe = runRecipeFrom({ 'scenario': 'walk', 'acts': 'off', 'walk-style': 'armSwing=0.5,head=10', 'mood': '-0.5,0.25,0.75', 'energy': '0', 'pep': '0.5', 'fault': 'feet-travel-x0.5', 'secondary-fault': 'flip:hair_1@5' })
    const knobs = { acts: recipe.acts, walkStyle: recipe.walkStyle, mood: recipe.mood, energy: recipe.energy, pep: recipe.pep, fault: recipe.fault, secondaryFault: recipe.secondaryFault }
    expect(recordedKnobs(stored(runRecipeDetail(recipe)))).toEqual(knobs)
    expect(readRunRecipe(source(stored(runRecipeDetail(recipe))), { id: 'walk', seed: 3, seconds: 20, warmupSeconds: 2 })).toEqual({ ...knobs, scenario: recipe.scenario, seed: 3, seconds: 20, warmupSeconds: 2 })
  })

  it('refuses an unknown scenario id', () => {
    expect(() => readRunRecipe(source({}), { id: 'missing', seed: 1, seconds: 20, warmupSeconds: 2 })).toThrow(Motion3dUsageError)
  })

  it('records secondary faults joined without spaces, and refuses a malformed one', () => {
    expect(runRecipeDetail(runRecipeFrom({ 'scenario': 'walk', 'secondary-fault': 'flip:hair_1@5 ; freeze:skirt_0@10-15' }))).toEqual({ secondaryFault: 'flip:hair_1@5;freeze:skirt_0@10-15' })
    expect(() => runRecipeFrom({ 'scenario': 'walk', 'secondary-fault': 'freeze:skirt_0@15-10' })).toThrow(Motion3dUsageError)
    expect(() => recordedKnobs({ secondaryFault: 'spin:hair_1@5' })).toThrow(Motion3dUsageError)
  })

  it('refuses a malformed recorded mood', () => {
    expect(() => recordedKnobs({ mood: '{"valence":1}' })).toThrow(Motion3dUsageError)
    expect(() => recordedKnobs({ mood: 'not json' })).toThrow(Motion3dUsageError)
  })
})

describe('runRecipeArguments', () => {
  const parse = (argv: string[]) => runRecipeFrom(parseArgs({ args: argv, options: RUN_RECIPE_OPTIONS, strict: true, allowPositionals: false }).values)
  const degrees = (value: number) => value * Math.PI / 180

  it.each<[string, Motion3dRunRecipe]>([
    ['every knob at its default', runRecipeFrom({ scenario: 'idle' })],
    ['every knob set, with a negative seed and mood', runRecipeFrom({ 'scenario': 'walk', 'seed': '-3', 'seconds': '7.5', 'warmup': '0', 'acts': 'off', 'walk-style': 'armSwing=0.5,head=10,lean=-3.7,wristCarry=0.1,handCurl=2', 'mood': '-0.5,-0.25,0.75', 'energy': '0', 'pep': '0.5' })],
    ['an all-neutral walk style, which still records itself', runRecipeFrom({ 'scenario': 'walk', 'walk-style': 'speed=1' })],
    ['an angle whose degrees `* 180 / Math.PI` would miss by one ulp', runRecipeFrom({ 'scenario': 'walk', 'walk-style': 'head=0.2522507407407249' })],
    ['angles built from degrees', { ...runRecipeFrom({ scenario: 'walk' }), walkStyle: { ...NEUTRAL_GAIT_STYLE, elbowCarry: degrees(33.3), armOut: degrees(-4), fold: degrees(11.25) } }],
    ['pep 0 and energy 0', runRecipeFrom({ scenario: 'speak', pep: '0', energy: '0' })],
    ['a fault', runRecipeFrom({ scenario: 'talk', fault: 'arms-lag' })],
    ['secondary faults, two of them', runRecipeFrom({ 'scenario': 'walk', 'secondary-fault': 'flip:hair_1@5; freeze:skirt_0@10-15' })],
  ])('parses back to the recipe it came from: %s', (_, recipe) => {
    const argv = runRecipeArguments(recipe)
    expect(parse(argv)).toEqual(recipe)
    expect(argv.every(argument => argument.startsWith('--') && argument.includes('='))).toBe(true)
  })

  it('writes the flags in a fixed order, the knobs in recorded order and the angles in degrees', () => {
    expect(runRecipeArguments(runRecipeFrom({ 'scenario': 'walk', 'seed': '-3', 'pep': '0.5', 'mood': '-0.5,0.25,0.75', 'walk-style': 'head=10', 'acts': 'off' }))).toEqual([
      '--scenario=walk',
      '--seed=-3',
      '--seconds=60',
      '--warmup=10',
      '--acts=off',
      '--walk-style=speed=1,stride=1,bounce=1,lift=1,roll=1,pelvisTwist=1,pelvisList=1,width=1,torsoTwist=1,armSwing=1,elbowCarry=0,armOut=0,lean=0,head=10,wristCarry=0,handCurl=1,push=1,load=0,fold=0',
      '--mood=-0.5,0.25,0.75',
      '--pep=0.5',
    ])
  })
})
