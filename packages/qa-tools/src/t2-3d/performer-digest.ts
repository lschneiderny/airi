import type { PoseRecording } from './pose-recording'

import { createHash } from 'node:crypto'

import { BONE_WIDTH, layout } from './pose-recording'

/**
 * The SHA-256 of everything a recording holds that is read before physics: the mesh's own pose, every bone physics does
 * not own on frame 0, the morph weights on frame 0, and the rotation, translation and morph tracks with the names they
 * belong to. The `afterPhysics` tracks are left out, because they follow the run's own physics. Two runs of one recipe
 * with the same performer give the same digest whichever backend simulated hair and cloth.
 */
export function performerSha256(recording: PoseRecording): string {
  const { header, values } = recording
  const { rig, tracks } = header
  const hash = createHash('sha256')
  hash.update(JSON.stringify({
    posed: recording.posed.map(index => rig.bones[index]),
    morphs: rig.morphs,
    rotation: tracks.rotation.map(index => rig.bones[index]),
    translation: tracks.translation.map(index => rig.bones[index]),
    morph: tracks.morph.map(index => rig.morphs[index]),
    frames: header.frames,
  }))
  const bytes = (from: number, to: number) => new Uint8Array(values.buffer, values.byteOffset + from * 4, (to - from) * 4)
  for (const index of recording.posed)
    hash.update(bytes(index * BONE_WIDTH, (index + 1) * BONE_WIDTH))
  const parts = layout(header)
  hash.update(bytes(rig.bones.length * BONE_WIDTH, parts.start))
  for (let frame = 0; frame < header.frames; frame++) {
    const at = parts.start + frame * parts.stride
    hash.update(bytes(at, at + parts.afterPhysics))
    hash.update(bytes(at + parts.morph, at + parts.stride))
  }
  return hash.digest('hex')
}
