import { defineConfig } from 'tsdown'

export default defineConfig({
  entry: {
    'index': 'src/index.ts',
    'browser/index': 'src/browser/index.ts',
    'browser/capture.worklet': 'src/browser/capture.worklet.ts',
    'browser/speech-gate.worklet': 'src/browser/speech-gate.worklet.ts',
    'encoding/index': 'src/encoding/index.ts',
  },
  unbundle: true,
  external: [
    './capture.worklet?worker&url',
    './speech-gate.worklet?worker&url',
  ],
})
