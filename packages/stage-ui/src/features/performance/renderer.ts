import type { PerformerCapabilities } from '@proj-airi/character-mind'

import type { StagePerformanceScene } from '../../composables/performance/use-stage-performance-conductor'
import type { StageExpressionBackend } from './expression-backend'

import { NO_CAPABILITIES } from '@proj-airi/character-mind'

export interface StagePerformanceRenderer {
  scene: StagePerformanceScene | undefined
  capabilities: PerformerCapabilities
  expressionBackend: StageExpressionBackend | undefined
}

/**
 * What a VRM on the desktop stage performs: posture, for the idle schedule's wanders and settling, the body director's
 * travel, and gaze, for the cursor notices Natural plays while her tracking mode is off. Face and gestures stay with the
 * VRM model's own expressions and acting.
 */
export const VRM_STAGE_CAPABILITIES: PerformerCapabilities = { ...NO_CAPABILITIES, posture: true, body: true, gaze: true }

/**
 * Selects the renderer that owns performance dispatch and expression feedback. VRM performs only on the desktop stage;
 * without `vrm` it performs nothing, as in the classic window.
 */
export function selectStagePerformanceRenderer(renderer: string | undefined, live2d: StagePerformanceRenderer, mmd: StagePerformanceRenderer, vrm?: StagePerformanceRenderer): StagePerformanceRenderer {
  switch (renderer) {
    case 'live2d':
      return live2d
    case 'mmd':
      return mmd
    case 'vrm':
      if (vrm)
        return vrm
      return { scene: undefined, capabilities: NO_CAPABILITIES, expressionBackend: undefined }
    default:
      return { scene: undefined, capabilities: NO_CAPABILITIES, expressionBackend: undefined }
  }
}
