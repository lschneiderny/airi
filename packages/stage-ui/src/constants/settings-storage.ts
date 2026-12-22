/** Profile settings owned by their stores. Profile seeders must write these before reloading the renderer. */
export const providerStorageKeys = {
  configured: 'providers.configured',
  added: 'providers.added',
} as const

export const consciousnessStorageKeys = {
  provider: 'consciousness.active-provider',
  model: 'consciousness.active-model',
  customModel: 'consciousness.active-custom-model',
} as const

export const speechStorageKeys = {
  provider: 'speech.active-provider',
  model: 'speech.active-model',
  voice: 'speech.voice',
  enabled: 'speech.enabled',
  ssml: 'speech.ssml-enabled',
} as const
