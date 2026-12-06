import type { PoseRecordingV1 } from '@proj-airi/qa-tools/t2-3d/pose-recording'

/** The model hash of the test recordings, unless a test names another. */
export const TEST_RIG = 'a'.repeat(64)

/**
 * The header of a one-frame recording of a rig without bones, for tests of the review store: a scene reads only the
 * header's run, scenario and rig. Its float block is `TEST_POSE_DATA`.
 */
export function poseHeader(over: { scenario?: string, seed?: number, assetSha256?: string | null, gitSha?: string } = {}): PoseRecordingV1 {
  return {
    kind: 'motion3d-pose-recording',
    version: 1,
    source: { scenario: { id: over.scenario ?? 'walk', class: 'walk', seed: over.seed ?? 1 }, gitSha: over.gitSha ?? 'c0ffee00aa', dirty: false },
    rig: { assetSha256: over.assetSha256 === undefined ? TEST_RIG : over.assetSha256, bones: [], morphs: [], physicsOwned: [] },
    hz: 60,
    frames: 1,
    scoredFrom: 0,
    tracks: { rotation: [], translation: [], afterPhysics: [], morph: [] },
  }
}

/** The float block of `poseHeader`'s recording: the mesh's own rotation and position on its one frame. */
export const TEST_POSE_DATA = new Uint8Array(new Float32Array([0, 0, 0, 1, 0, 0, 0]).buffer)
