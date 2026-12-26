import { bootstrapClientStorage } from '@proj-airi/stage-shared/storage'
import { createPinia } from 'pinia'
import { createApp } from 'vue'

import PhoneTest from './phone-test.vue'

import '@unocss/reset/tailwind.css'
import 'uno.css'

/** The Live2D settings stores read the client databases synchronously at setup, so the databases open first. */
async function mount() {
  await bootstrapClientStorage()
  createApp(PhoneTest).use(createPinia()).mount('#app')
}

void mount()
