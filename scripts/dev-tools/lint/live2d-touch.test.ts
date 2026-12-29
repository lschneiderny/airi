import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { ESLint } from 'eslint'
import { describe, expect, it } from 'vitest'

// The repository's own config on the two components that own a touch, so a renamed file or a lost config block fails here.
const root = fileURLToPath(new URL('../../..', import.meta.url))
const eslint = new ESLint({ cwd: root })
const scenes = 'packages/stage-ui-live2d/src/components/scenes'
const files = { scene: `${scenes}/Live2D.vue`, model: `${scenes}/live2d/Model.vue` }

type Owner = keyof typeof files
type Edit = [find: string, replace: string]

/** The rule's message ids for the real component, with these edits made in memory. */
async function reported(owner: Owner, edits: Edit[] = []) {
  let code = readFileSync(join(root, files[owner]), 'utf8')
  for (const [find, replace] of edits) {
    expect(code.split(find), find).toHaveLength(2)
    code = code.replace(find, () => replace)
  }
  const [result] = await eslint.lintText(code, { filePath: files[owner], warnIgnored: true })
  // A parse error and an ignored file both come without a rule id.
  expect(result.messages.filter(message => message.fatal || !message.ruleId)).toEqual([])
  return result.messages.flatMap(({ ruleId, messageId }) => ruleId === 'airi/live2d-touch' ? [messageId] : [])
}

const selection = 'const capabilities = computed(() => live2dMotionDriver.value === \'natural\' ? LIVE2D_NATURAL_CAPABILITIES : NO_CAPABILITIES)'
const inverseGuard = 'const touchGesturesActive = computed(() => !capabilities.value.posture)'
const pressGuard = `  if (!touchGesturesActive.value || props.paused || gesturePointerId !== undefined || !event.isPrimary || event.button !== 0)
    return
`
const pokeReport = '      emits(\'touch\', { gesture: \'poke\','
const petReport = '      emits(\'touch\', { gesture: \'pet-start\','
const admittedPoke = 'naturalMotion?.poke(intent.region, intent.point, intent.surprise)'
const grant = 'naturalPetGranted = intent.phase === \'start\''
const petInput = 'pet: naturalPetGranted ? naturalPetHand : null'

describe('the owner of a Live2D touch', () => {
  it.each(['scene', 'model'] as const)('is right in the %s', async (owner) => {
    expect(await reported(owner)).toEqual([])
  }, 60_000)

  it.each<[string, Owner, string, Edit[]]>([
    ['the upstream tracker runs under every driver', 'scene', 'upstream', [[inverseGuard, 'const touchGesturesActive = computed(() => true)']]],
    ['the upstream tracker runs only under Natural', 'scene', 'upstream', [[inverseGuard, 'const touchGesturesActive = computed(() => capabilities.value.posture)']]],
    ['the press does not check the posture', 'scene', 'upstream', [['if (!touchGesturesActive.value || props.paused', 'if (props.paused']]],
    ['the press checks the posture and something else', 'scene', 'upstream', [['if (!touchGesturesActive.value || props.paused', 'if ((!touchGesturesActive.value && props.paused)']]],
    ['the press checks the posture after the capture', 'scene', 'upstream', [[pressGuard, ''], ['  const sample = touchSampleOf(event)\n', `${pressGuard}  const sample = touchSampleOf(event)\n`]]],
    ['the press checks a posture that setup read once', 'scene', 'upstream', [[inverseGuard, `${inverseGuard}\nconst active = touchGesturesActive.value`], ['if (!touchGesturesActive.value || props.paused', 'if (!active || props.paused']]],
    ['Natural declares no posture while reactions are off', 'scene', 'upstream', [[selection, selection.replace(' ?', ' && props.touchReactions ?')]]],
    ['the scene answers its own report', 'scene', 'admission', [['@touch="emit(\'naturalTouch\', $event)"', '@touch="live2dModelRef?.reactToTouch($event)"']]],
    ['the classifier pokes before it reports', 'model', 'poke', [[pokeReport, `      naturalMotion?.poke(event.region, { x: 0, y: 0 }, 1)\n${pokeReport}`]]],
    ['an admitted pet pokes as well', 'model', 'poke', [[grant, `{\n    naturalMotion?.poke('head', { x: 0, y: 0 }, 1)\n    ${grant}\n  }`]]],
    ['the classifier admits its own report', 'model', 'admission', [[petReport, `      reactToTouch({ kind: 'touch-reaction', gesture: 'pet', phase: 'start' })\n${petReport}`]]],
    ['the classifier grants a pet as it starts', 'model', 'grant', [[petReport, `      naturalPetGranted = true\n${petReport}`]]],
    ['the mind grants a pet as it ends', 'model', 'grant', [[grant, 'naturalPetGranted = true']]],
    ['the hand arrives without a grant', 'model', 'pet', [[petInput, 'pet: naturalPetHand']]],
    ['the hand arrives while the grant is missing', 'model', 'pet', [[petInput, 'pet: naturalPetGranted ? null : naturalPetHand']]],
  ])('is wrong when %s', async (_, owner, message, edits) => {
    expect(await reported(owner, edits)).toEqual([message])
  }, 60_000)

  it.each<[string, Owner, Edit[]]>([
    ['the press handler reads the posture itself', 'scene', [['if (!touchGesturesActive.value || props.paused', 'if (capabilities.value.posture || props.paused']]],
    ['the posture check surrounds the capture', 'scene', [[pressGuard, ''], ['    (event.currentTarget as HTMLCanvasElement).setPointerCapture(event.pointerId)', '    if (touchGesturesActive.value && !props.paused)\n      (event.currentTarget as HTMLCanvasElement).setPointerCapture(event.pointerId)'], ['  touchGestures.down(sample)', '  const active = touchGesturesActive.value\n  if (active)\n    touchGestures.down(sample)']]],
    ['the capability selection has another form', 'scene', [[selection, `const upstreamDriver = computed(() => 'magic' === live2dMotionDriver.value || live2dMotionDriver.value === 'universal')\n${selection.replace(/\(\) => .*\)$/, '() => upstreamDriver.value ? NO_CAPABILITIES : LIVE2D_NATURAL_CAPABILITIES)')}`]]],
    ['the grant has another name and form', 'model', [
      ['let naturalPetGranted = false', 'let petRuns = false'],
      [petInput, 'pet: !petRuns ? null : naturalPetHand'],
      ['  naturalPetGranted = false\n', '  petRuns = false\n'],
      [grant, '{\n    petRuns = false\n    if (intent.phase !== \'start\')\n      return\n    petRuns = true\n  }'],
    ]],
    ['a cancelled pet withdraws its grant in the classifier', 'model', [['      emits(\'touch\', { gesture: \'pet-cancel\',', '      naturalPetGranted = false\n      emits(\'touch\', { gesture: \'pet-cancel\',']]],
    ['the admitted poke needs a loaded adapter', 'model', [[admittedPoke, 'naturalMotion!.poke(intent.region, intent.point, intent.surprise)']]],
    ['the reaction to a pet returns before the poke', 'model', [[`  if (intent.gesture === 'poke')\n    ${admittedPoke}\n  else\n    ${grant}\n`, `  if (intent.gesture !== 'poke') {\n    ${grant}\n    return\n  }\n  ${admittedPoke}\n`]]],
  ])('is right when %s', async (_, owner, edits) => {
    expect(await reported(owner, edits)).toEqual([])
  }, 60_000)
})
