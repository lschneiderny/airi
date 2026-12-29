import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { ESLint } from 'eslint'
import { describe, expect, it } from 'vitest'

// The repository's own config under the names of the two components that own a touch, so a renamed file or a lost config
// block fails here.
const root = fileURLToPath(new URL('../../..', import.meta.url))
const eslint = new ESLint({ cwd: root })
const scenes = 'packages/stage-ui-live2d/src/components/scenes'
const files = { scene: `${scenes}/Live2D.vue`, model: `${scenes}/live2d/Model.vue` }

type Owner = keyof typeof files

/** The rule's message ids for this code in place of the component. */
async function reported(owner: Owner, code: string) {
  const [result] = await eslint.lintText(code, { filePath: files[owner], warnIgnored: true })
  // A parse error and an ignored file both come without a rule id.
  expect(result.messages.filter(message => message.fatal || !message.ruleId)).toEqual([])
  return result.messages.flatMap(({ ruleId, messageId }) => ruleId === 'airi/live2d-touch' ? [messageId] : [])
}

const readComponent = (owner: Owner) => readFileSync(join(root, files[owner]), 'utf8')

const pokeReport = 'emits(\'touch\', { gesture: \'poke\','
const petReport = 'emits(\'touch\', { gesture: \'pet-start\','

describe('the components that own a Live2D touch', () => {
  it.each(['scene', 'model'] as const)('are right in the %s', async (owner) => {
    expect(await reported(owner, readComponent(owner))).toEqual([])
  }, 60_000)

  // Each edit needs its text in the component, so only these few expressions are tied to it. Other forms are below.
  it.each<[string, Owner, string, find: string, replace: string]>([
    ['the upstream tracker runs under every driver', 'scene', 'upstream', '!capabilities.value.posture', 'true'],
    ['the classifier pokes before it reports', 'model', 'poke', pokeReport, `naturalMotion?.poke(event.region, { x: 0, y: 0 }, 1)\n${pokeReport}`],
    ['the classifier grants a pet as it starts', 'model', 'grant', petReport, `naturalPetGranted = true\n${petReport}`],
    ['the hand arrives without a grant', 'model', 'pet', 'naturalPetGranted ? naturalPetHand : null', 'naturalPetHand'],
  ])('are wrong when %s', async (_, owner, message, find, replace) => {
    const code = readComponent(owner)
    expect(code.split(find), find).toHaveLength(2)
    expect(await reported(owner, code.replace(find, () => replace))).toEqual([message])
  }, 60_000)
})

const capture = '(event.currentTarget as HTMLCanvasElement).setPointerCapture(event.pointerId)'
const track = 'touchGestures.down(event)'

/** The parts of the scene that the rule reads. */
function scene({
  selection = 'live2dMotionDriver.value === \'natural\' ? LIVE2D_NATURAL_CAPABILITIES : NO_CAPABILITIES',
  active = '!capabilities.value.posture',
  setup = '',
  press = `if (!touchGesturesActive.value || props.paused) return\n${capture}\n${track}`,
  onTouch = 'emit(\'naturalTouch\', $event)',
} = {}) {
  return `<script setup lang="ts">
import { LIVE2D_NATURAL_CAPABILITIES } from '../../composables/live2d/natural-motion-adapter'

const { live2dMotionDriver } = storeToRefs(useSettingsLive2d())
const capabilities = computed(() => ${selection})
const touchGestures = createLive2DTouchGestureTracker()
const touchGesturesActive = computed(() => ${active})
${setup}
useEventListener(canvas, 'pointerdown', (event: PointerEvent) => {
${press}
})
defineExpose({ reactToTouch: (intent: TouchReactionIntent) => live2dModelRef.value?.reactToTouch(intent) })
</script>

<template>
  <Live2DModel ref="live2dModelRef" @touch="${onTouch}" />
</template>
`
}

const poke = 'naturalMotion?.poke(intent.region, intent.point, intent.surprise)'
const grant = 'granted = intent.phase === \'start\''

/** The parts of the model that the rule reads. */
function model({
  petStart = '',
  petCancel = '',
  react = `if (intent.gesture === 'poke') ${poke}\nelse ${grant}`,
  pet = 'granted ? hand : null',
} = {}) {
  return `<script setup lang="ts">
let hand: { x: number, y: number } | null = null
let granted = false

function onTouchEvent(event: NaturalTouchEvent) {
  if (event.kind === 'pet-start') {
    ${petStart}
    emits('touch', { gesture: 'pet-start', region: 'head' })
  }
  if (event.kind === 'pet-cancel') {
    ${petCancel}
    emits('touch', { gesture: 'pet-cancel', region: 'head' })
  }
}
function reactToTouch(intent: TouchReactionIntent) {
${react}
}
function advance() {
  naturalMotion?.advance({ pet: ${pet} })
}
defineExpose({ reactToTouch })
</script>
`
}

describe('the owner of a Live2D touch', () => {
  it.each<[string, Owner, string, string]>([
    ['the upstream tracker runs only under Natural', 'scene', 'upstream', scene({ active: 'capabilities.value.posture' })],
    ['the press does not check the posture', 'scene', 'upstream', scene({ press: `if (props.paused) return\n${capture}\n${track}` })],
    ['the press checks the posture and something else', 'scene', 'upstream', scene({ press: `if (!touchGesturesActive.value && props.paused) return\n${capture}\n${track}` })],
    ['the press checks the posture after the capture', 'scene', 'upstream', scene({ press: `${capture}\nif (!touchGesturesActive.value) return\n${track}` })],
    ['the press checks a posture that setup read once', 'scene', 'upstream', scene({ setup: 'const active = touchGesturesActive.value', press: `if (!active) return\n${capture}\n${track}` })],
    ['Natural declares no posture while reactions are off', 'scene', 'upstream', scene({ selection: 'live2dMotionDriver.value === \'natural\' && props.touchReactions ? LIVE2D_NATURAL_CAPABILITIES : NO_CAPABILITIES' })],
    ['the scene answers its own report', 'scene', 'admission', scene({ onTouch: 'live2dModelRef?.reactToTouch($event)' })],
    ['an admitted pet pokes as well', 'model', 'poke', model({ react: `if (intent.gesture === 'poke') ${poke}\nelse {\nnaturalMotion?.poke('head', { x: 0, y: 0 }, 1)\n${grant}\n}` })],
    ['the classifier admits its own report', 'model', 'admission', model({ petStart: 'reactToTouch({ kind: \'touch-reaction\', gesture: \'pet\', phase: \'start\' })' })],
    ['the mind grants a pet as it ends', 'model', 'grant', model({ react: `if (intent.gesture === 'poke') ${poke}\nelse granted = true` })],
    ['the hand arrives while the grant is missing', 'model', 'pet', model({ pet: 'granted ? null : hand' })],
  ])('is wrong when %s', async (_, owner, message, code) => {
    expect(await reported(owner, code)).toEqual([message])
  }, 60_000)

  it.each<[string, Owner, string]>([
    ['one early return checks the posture and the pause', 'scene', scene()],
    ['the posture has an early return of its own', 'scene', scene({ press: `if (!touchGesturesActive.value) return\nif (props.paused) return\n${capture}\n${track}` })],
    ['the press handler reads the posture itself', 'scene', scene({ press: `if (capabilities.value.posture || props.paused) return\n${capture}\n${track}` })],
    ['the posture check surrounds the capture', 'scene', scene({ press: `if (touchGesturesActive.value && !props.paused) ${capture}\nconst active = touchGesturesActive.value\nif (active) ${track}` })],
    ['the capability selection has another form', 'scene', scene({
      selection: 'upstreamDriver.value ? NO_CAPABILITIES : LIVE2D_NATURAL_CAPABILITIES',
      setup: 'const upstreamDriver = computed(() => \'magic\' === live2dMotionDriver.value || live2dMotionDriver.value === \'universal\')',
    })],
    ['the mind answers a poke and a pet', 'model', model()],
    ['the grant has another form', 'model', model({
      react: `if (intent.gesture === 'poke') ${poke}\nelse {\ngranted = false\nif (intent.phase !== 'start') return\ngranted = true\n}`,
      pet: '!granted ? null : hand',
    })],
    ['a cancelled pet withdraws its grant in the classifier', 'model', model({ petCancel: 'granted = false' })],
    ['the admitted poke needs a loaded adapter', 'model', model({ react: `if (intent.gesture === 'poke') ${poke.replace('?.', '!.')}\nelse ${grant}` })],
    ['the reaction to a pet returns before the poke', 'model', model({ react: `if (intent.gesture !== 'poke') {\n${grant}\nreturn\n}\n${poke}` })],
  ])('is right when %s', async (_, owner, code) => {
    expect(await reported(owner, code)).toEqual([])
  }, 60_000)
})
