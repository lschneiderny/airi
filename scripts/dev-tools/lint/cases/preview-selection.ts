const imports = `import { useHearingStore } from '@proj-airi/stage-ui/stores/modules/hearing'
import { useSpeechStore } from '@proj-airi/stage-ui/stores/modules/speech'
import { storeToRefs } from 'pinia'
import { computed, ref, toRef, toRefs } from 'vue'
`

/** A page with both stores. Its imports come last, so a failed test name starts with the code. */
function page(script: string, template = '<div />') {
  return `<script setup lang="ts">\n${script}\nconst speechStore = useSpeechStore()\nconst hearingStore = useHearingStore()\n${imports}</script>\n\n<template>\n  ${template}\n</template>\n`
}

const speechPage = 'packages/stage-pages/src/pages/settings/providers/speech/probe.vue'

/** Cases of `airi/preview-selection` for `project-boundaries.test.ts`. */
export const previewSelection = {
  'a provider preview keeps the selection in its script': {
    path: speechPage,
    rule: 'airi/preview-selection',
    rejected: [
      // Each selected value.
      page('speechStore.activeSpeechProvider = providerId'),
      page('speechStore.activeSpeechModel = model.value'),
      page('speechStore.activeSpeechVoiceId = \'alloy\''),
      page('speechStore.activeSpeechVoice = undefined'),
      page('hearingStore.activeTranscriptionProvider = providerId'),
      page('hearingStore.activeTranscriptionModel = model.value'),
      page('hearingStore.activeCustomModelName = \'whisper\''),
      // The commands that commit a speech selection.
      page('async function preview() {\n  await speechStore.selectSource(providerId)\n}'),
      page('speechStore.selectProviderModel(providerId, \'tts-1\', \'alloy\')'),
      page('const { selectSource: choose } = speechStore\nchoose(providerId)'),
      page('const choose = speechStore.selectProviderModel\nchoose?.(providerId, \'\')'),
      // Refs.
      page('const { activeSpeechProvider } = storeToRefs(speechStore)\nactiveSpeechProvider.value = providerId'),
      page('const { activeTranscriptionModel: model } = storeToRefs(hearingStore)\nmodel.value = \'whisper\''),
      page('const refs = storeToRefs(speechStore)\nconst { activeSpeechVoiceId } = refs\nconst voice = activeSpeechVoiceId\nvoice.value = \'alloy\''),
      page('const { configured, ...rest } = storeToRefs(speechStore)\nrest.activeSpeechModel.value = \'\''),
      page('const provider = toRef(speechStore, \'activeSpeechProvider\')\nprovider.value = providerId'),
      page('toRefs(speechStore).activeSpeechModel.value = \'\''),
      page('const { activeSpeechProvider } = storeToRefs(speechStore)\nconst provider = computed({ get: () => activeSpeechProvider.value, set: value => activeSpeechProvider.value = value })'),
      // Aliases of the store.
      page('const store = speechStore\nstore[\'activeSpeechModel\'] = \'\''),
      page('let store\nfunction open() {\n  store = useSpeechStore()\n}\nstore!.activeSpeechModel = \'\''),
      page('useHearingStore().activeTranscriptionProvider = providerId'),
      page('import { useSpeechStore as useVoice } from \'@proj-airi/stage-ui/stores\'\nuseVoice().activeSpeechProvider = providerId'),
      page('import * as speech from \'../../../stores/modules/speech\'\nconst useStore = speech.useSpeechStore\nuseStore().activeSpeechProvider = providerId'),
      // Other forms of a write.
      page('speechStore.activeSpeechModel ||= \'tts-1\''),
      page('speechStore.activeSpeechVoice!.name = \'Alloy\''),
      page('const voice = speechStore.activeSpeechVoice!\nvoice.id = \'alloy\''),
      page('let voice = speechStore.activeSpeechVoice\nif (voice)\n  voice.name = \'Alloy\''),
      page('let voice\nvoice = speechStore.activeSpeechVoice!\nvoice.name = \'Alloy\''),
      page('({ model: speechStore.activeSpeechModel } = config)'),
      page('[speechStore.activeSpeechModel = \'tts-1\'] = models'),
      page('for (speechStore.activeSpeechVoiceId of voices)\n  await play()'),
      page('speechStore.$patch({ activeSpeechProvider: providerId })'),
      page('speechStore.$patch((state) => {\n  state.activeSpeechProvider = providerId\n})'),
      page('hearingStore.$state.activeTranscriptionProvider = providerId'),
      page('Object.assign(speechStore, { activeSpeechModel: \'\' })'),
      page('if (speechStore.activeSpeechVoice)\n  Object.assign(speechStore.activeSpeechVoice, { name: \'Alloy\' })'),
      page('const { activeSpeechVoice } = storeToRefs(speechStore)\nObject.assign(activeSpeechVoice.value!, draft)'),
      page('speechStore.$state = { ...speechStore.$state, activeSpeechModel: \'tts-1\' }'),
      page('hearingStore.$state = { activeTranscriptionProvider: providerId } as typeof hearingStore.$state'),
      page('if (speechStore.activeSpeechVoice)\n  delete speechStore.activeSpeechVoice.description'),
      page('delete speechStore.activeSpeechVoice?.languages[0]'),
      // Object rest copies the store. The selected voice object and the actions stay the store's own.
      page('const { activeSpeechProvider, ...rest } = speechStore\nrest.activeSpeechVoice!.name = \'Alloy\''),
      page('const { activeSpeechProvider, ...rest } = speechStore\nrest.selectSource(providerId)'),
      page('const { activeSpeechProvider, ...rest } = speechStore\nrest.$patch({ activeSpeechModel: \'tts-1\' })'),
      page('const { id, ...voice } = speechStore.activeSpeechVoice!\nvoice.languages[0].title = \'English\''),
    ],
    accepted: [
      // Preview inputs and results of the page.
      page('const selectedVoice = ref(\'\')\nselectedVoice.value = \'alloy\'\nconst audio = await speechStore.speech(provider, \'tts-1\', \'Hello\', selectedVoice.value)'),
      page('const activeSpeechProvider = ref(\'\')\nactiveSpeechProvider.value = providerId'),
      page('const activeTranscription = ref()\nactiveTranscription.value = await hearingStore.transcription(provider, \'whisper\', file)'),
      page('let model = speechStore.activeSpeechModel\nmodel = \'tts-1\''),
      page('const voice = { ...speechStore.activeSpeechVoice }\nvoice.name = \'Alloy\''),
      page('const voice = Object.assign({}, speechStore.activeSpeechVoice, { name: \'Alloy\' })\nObject.assign(voice, { id: \'alloy\' })'),
      page('let voice = speechStore.activeSpeechVoice\nvoice = { id: \'alloy\' }\nvoice.name = \'Alloy\''),
      page('let voice\nvoice = speechStore.activeSpeechVoice\nvoice = { ...voice }\nvoice.name = \'Alloy\''),
      page('let { activeSpeechVoice: voice } = speechStore\nvoice = { ...voice }\nvoice.name = \'Alloy\''),
      page('const voice = { ...speechStore.activeSpeechVoice }\ndelete voice.description'),
      page('const { activeSpeechProvider, ...rest } = speechStore\nrest.activeSpeechModel = \'tts-1\'\nrest.activeSpeechVoice = undefined\nObject.assign(rest, { activeSpeechVoiceId: \'alloy\' })'),
      page('const { id, ...voice } = speechStore.activeSpeechVoice!\nvoice.name = \'Alloy\''),
      page('function selectSource(id: string) {\n  source.value = id\n}\nselectSource(providerId)'),
      page('function preview(speechStore: { activeSpeechProvider: string }) {\n  speechStore.activeSpeechProvider = providerId\n}'),
      page('const preview = { activeSpeechModel: \'\' }\npreview.activeSpeechModel = speechStore.activeSpeechModel'),
      // Reads, and the catalog of the page's provider.
      page('const { activeSpeechProvider } = storeToRefs(speechStore)\nconst isActive = computed(() => activeSpeechProvider.value === providerId)\nawait speechStore.loadVoicesForProvider(providerId)'),
      // Provider configuration, and settings that select nothing.
      page('const { configs } = storeToRefs(useProviderConfigStore())\nconfigs.value[providerId] = { ...configs.value[providerId], model: \'tts-1\', voice: \'alloy\' }'),
      page('speechStore.$state = { ...speechStore.$state, pitch: 1 }'),
      page('speechStore.ssmlEnabled = true\nspeechStore.$patch({ pitch: 1 })\nconst { rate } = storeToRefs(speechStore)\nrate.value = 1.5'),
      // Another module's selection, which an explicit command on a provider page can make.
      page('const { activeProvider } = storeToRefs(useConsciousnessStore())\nactiveProvider.value = providerId'),
    ],
  },
  'a provider preview keeps the selection in its template': {
    path: speechPage,
    rule: 'airi/preview-selection',
    rejected: [
      // Writable bindings.
      page('', '<FieldCombobox v-model="speechStore.activeSpeechVoiceId" />'),
      page('', '<Playground v-model:voice="(speechStore.activeSpeechVoiceId as string)" />'),
      page('const { activeSpeechModel } = storeToRefs(speechStore)', '<FieldInput v-model.trim="activeSpeechModel" />'),
      page('const { activeCustomModelName: model } = storeToRefs(hearingStore)', '<input v-model="model">'),
      page('const refs = storeToRefs(speechStore)', '<FieldInput v-model="refs.activeSpeechModel.value" />'),
      page('const { activeSpeechVoice } = storeToRefs(speechStore)', '<FieldInput v-model="activeSpeechVoice.name" />'),
      // Assignments in a handler. A template unwraps a ref, so its name alone is a write.
      page('', '<Playground @update:voice="voice => speechStore.activeSpeechVoiceId = voice" />'),
      page('const { activeSpeechProvider } = storeToRefs(speechStore)', '<button @click="activeSpeechProvider = providerId" />'),
      page('const { activeTranscriptionProvider } = storeToRefs(hearingStore)', '<Playground @update:provider="provider => { activeTranscriptionProvider = provider }" />'),
      // Commands, called or given as the handler.
      page('', '<button @click="speechStore.selectSource(providerId)" />'),
      page('', '<Playground @select="speechStore.selectSource" />'),
      page('const { selectProviderModel } = speechStore', '<Playground @select="selectProviderModel" />'),
      page('', '<button @click="delete speechStore.activeSpeechVoice.description" />'),
    ],
    accepted: [
      page('const model = ref(\'\')\nconst voice = ref(\'\')', '<Playground v-model="model" v-model:voice="voice" @update:model-value="value => model = value" />'),
      page('const provider = computed({ get: () => configs.value[providerId], set: value => configs.value[providerId] = value })', '<FieldInput v-model="provider.model" />'),
      page('', '<Playground :voice="speechStore.activeSpeechVoiceId" :models="speechStore.providerModels" />'),
      page('const { activeSpeechVoiceId } = storeToRefs(speechStore)', '<Playground :voice="activeSpeechVoiceId" />'),
      // A variable that holds a value, not a ref.
      page('let model = speechStore.activeSpeechModel', '<FieldInput v-model="model" />'),
      page('', '<FieldCheckbox v-model="speechStore.ssmlEnabled" />'),
      page('', '<button @click="speechStore.loadVoicesForProvider(providerId)" />'),
      // Names of the template that hide the ones of the script.
      page('const { activeSpeechModel } = storeToRefs(speechStore)', '<Playground v-slot="{ activeSpeechModel }"><FieldInput v-model="activeSpeechModel.value" /></Playground>'),
      page('', '<Playground v-for="speechStore in previews" v-model="speechStore.activeSpeechModel" />'),
      page('', '<Playground @update="speechStore => speechStore.activeSpeechModel = model" />'),
      page('function selectSource(id: string) {\n  source.value = id\n}', '<Playground @select="selectSource" />'),
    ],
  },
}
