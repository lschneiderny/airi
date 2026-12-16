import type { VRMCore } from '@pixiv/three-vrm-core'
import type { Track } from '@proj-airi/motion-library'
import type { Ref } from 'vue'

import { loadMotionTrack, REST_HIPS_HEIGHT, trackDuration } from '@proj-airi/motion-library'
import { AnimationClip, Object3D, QuaternionKeyframeTrack, Vector3, VectorKeyframeTrack } from 'three'
import { randFloat } from 'three/src/math/MathUtils.js'
import { ref } from 'vue'

import { randomSaccadeInterval } from './utils/eye-motions'

/** The motion library track every VRM idles on. */
export const VRM_IDLE_TRACK = 'idle-breathe'

/**
 * Turns a motion library track into a clip on the VRM's normalized humanoid, whose rest pose is the T-pose the
 * library is authored against. Root travel is in leg lengths of the reference body; it is scaled by the ratio of the
 * rig's hips height to the reference's, as three-vrm scales a VRMA. A VRM 0.x rig faces -Z, so X and Z are mirrored
 * the way `createVRMAnimationClip` mirrors them. A looping track repeats its first frame at the end so the clip wraps.
 */
export function clipFromLibraryTrack(track: Track, vrm: VRMCore): AnimationClip {
  const flip = vrm.meta?.metaVersion === '0' ? -1 : 1
  const frames = track.loop ? track.frameCount + 1 : track.frameCount
  const times = Array.from({ length: frames }, (_, index) => index / track.fps)
  const frameOf = (index: number) => index % track.frameCount
  const tracks: (QuaternionKeyframeTrack | VectorKeyframeTrack)[] = []
  track.bones.forEach((bone, slot) => {
    const node = vrm.humanoid.getNormalizedBoneNode(bone)
    if (!node)
      return
    const source = track.rotations[slot]!
    const values = times.flatMap((_, index) => {
      const at = frameOf(index) * 4
      return [source[at]! * flip, source[at + 1]!, source[at + 2]! * flip, source[at + 3]!]
    })
    tracks.push(new QuaternionKeyframeTrack(`${node.name}.quaternion`, times, values))
  })
  const hips = vrm.humanoid.getNormalizedBoneNode('hips')
  if (hips && track.root.length > 0) {
    const scale = (vrm.humanoid.normalizedRestPose.hips?.position?.[1] ?? REST_HIPS_HEIGHT) / REST_HIPS_HEIGHT
    const values = times.flatMap((_, index) => {
      const at = frameOf(index) * 3
      return [track.root[at]! * scale * flip, track.root[at + 1]! * scale, track.root[at + 2]! * scale * flip]
    })
    tracks.push(new VectorKeyframeTrack(`${hips.name}.position`, times, values))
  }
  return new AnimationClip(track.id, trackDuration(track), tracks)
}

/** Loads the library idle as a clip for `vrm`. The library is a lazy chunk, fetched with the first VRM. */
export async function loadIdleClip(vrm: VRMCore): Promise<AnimationClip> {
  return clipFromLibraryTrack(await loadMotionTrack(VRM_IDLE_TRACK), vrm)
}

/**
 * Shifts a clip's position tracks to start at the current normalized hips position.
 * Call before playback, with the rig in its rest pose. This mutates the clip and preserves relative motion between frames.
 */
export function reAnchorRootPositionTrack(clip: AnimationClip, _vrm: VRMCore) {
  const hipNode = _vrm.humanoid?.getNormalizedBoneNode('hips')
  if (!hipNode) {
    console.warn('No hips node found in VRM model.')
    return
  }
  // Tracks animate local positions. A world-space anchor bakes parent transforms into the clip,
  // and the animation mixer applies those transforms again during playback.
  const defaultHipPos = hipNode.position.clone()

  // Calculate the offset from the hips node to the hips's first frame position
  const hipsTrack = clip.tracks.find(track =>
    track instanceof VectorKeyframeTrack
    && track.name === `${hipNode.name}.position`,
  )
  if (!(hipsTrack instanceof VectorKeyframeTrack)) {
    console.warn('No Hips.position track of type VectorKeyframeTrack found in animation.')
    return
  }

  const animeHipPos = new Vector3(
    hipsTrack.values[0],
    hipsTrack.values[1],
    hipsTrack.values[2],
  )
  const animeDelta = new Vector3().subVectors(animeHipPos, defaultHipPos)

  clip.tracks.forEach((track) => {
    if (track.name.endsWith('.position') && track instanceof VectorKeyframeTrack) {
      for (let i = 0; i < track.values.length; i += 3) {
        track.values[i] -= animeDelta.x
        track.values[i + 1] -= animeDelta.y
        track.values[i + 2] -= animeDelta.z
      }
    }
  })
}

export function useBlink() {
  /**
   * Eye blinking animation
   */
  const isBlinking = ref(false)
  const blinkProgress = ref(0)
  const isCycleSuppressed = ref(false)
  const timeSinceLastBlink = ref(0)
  const BLINK_DURATION = 0.2 // Duration of a single blink in seconds
  const MIN_BLINK_INTERVAL = 1 // Minimum time between blinks
  const MAX_BLINK_INTERVAL = 6 // Maximum time between blinks
  const nextBlinkTime = ref(Math.random() * (MAX_BLINK_INTERVAL - MIN_BLINK_INTERVAL) + MIN_BLINK_INTERVAL)

  // Function to handle blinking animation
  function update(vrm: VRMCore | undefined, delta: number, options?: { suppress?: boolean }) {
    if (!vrm?.expressionManager)
      return

    timeSinceLastBlink.value += delta

    // Check if it's time for next blink
    if (!isBlinking.value && timeSinceLastBlink.value >= nextBlinkTime.value) {
      isBlinking.value = true
      blinkProgress.value = 0
      isCycleSuppressed.value = Boolean(options?.suppress)
    }

    // Handle blinking animation
    if (isBlinking.value) {
      blinkProgress.value += delta / BLINK_DURATION
      if (options?.suppress)
        isCycleSuppressed.value = true

      // Calculate blink value using sine curve for smooth animation.
      // While an emote owns the eye area, the controller keeps advancing so a
      // blink interrupted mid-cycle cannot leave the lid stuck closed.
      // If the cycle started under suppression or was suppressed mid-blink,
      // hold the morph at 0 until the cycle completes so releasing suppression
      // cannot pop the eyelid into a partially closed pose.
      const blinkValue = isCycleSuppressed.value ? 0 : Math.sin(Math.PI * blinkProgress.value)

      // Apply blink expression
      vrm.expressionManager.setValue('blink', blinkValue)

      // Reset blink when animation is complete
      if (blinkProgress.value >= 1) {
        isBlinking.value = false
        isCycleSuppressed.value = false
        timeSinceLastBlink.value = 0
        vrm.expressionManager.setValue('blink', 0) // Reset blink value to 0
        nextBlinkTime.value = Math.random() * (MAX_BLINK_INTERVAL - MIN_BLINK_INTERVAL) + MIN_BLINK_INTERVAL
      }
    }
    else if (options?.suppress) {
      // Release the lid when an emote begins between blinks.
      vrm.expressionManager.setValue('blink', 0)
    }
  }

  return { update }
}

/**
 * This is to simulate idle eye saccades in a *pretty* naive way.
 * Not using any reactivity here as it's not yet needed.
 * Keeping it here as a composable for future extension.
 */
export function useIdleEyeSaccades() {
  let nextSaccadeAfter = -1
  const fixationTarget = new Vector3()
  let timeSinceLastSaccade = 0

  // Just a naive vector generator - Simulating random content on a 27in monitor at 65cm distance
  function updateFixationTarget(lookAtTarget: Ref<{ x: number, y: number, z: number }>) {
    fixationTarget.set(
      lookAtTarget.value.x + randFloat(-0.25, 0.25),
      lookAtTarget.value.y + randFloat(-0.25, 0.25),
      lookAtTarget.value.z,
    )
  }

  // Function to handle idle eye saccades
  function update(vrm: VRMCore | undefined, lookAtTarget: Ref<{ x: number, y: number, z: number }>, delta: number) {
    if (!vrm?.expressionManager || !vrm.lookAt)
      return

    if (timeSinceLastSaccade >= nextSaccadeAfter) {
      updateFixationTarget(lookAtTarget)
      timeSinceLastSaccade = 0
      nextSaccadeAfter = randomSaccadeInterval() / 1000
    }
    else if (!fixationTarget) {
      updateFixationTarget(lookAtTarget)
    }

    if (!vrm.lookAt.target) {
      // TODO: after bumping up to three 0.180.0 with @types/three 0.180.0,
      //   Argument of type 'Object3D<Object3DEventMap>' is not assignable to parameter of type 'Object3D<Object3DEventMap>'.
      //     Type 'Object3D<Object3DEventMap>' is missing the following properties from type 'Object3D<Object3DEventMap>': setPointerCapture, releasePointerCapture, hasPointerCapture
      //
      // Currently, AFAIK, https://github.com/pmndrs/xr/blob/456aa380206e93888cd3a5741a1534e672ae3106/packages/pointer-events/src/pointer.ts#L69-L100 declares
      // declare module 'three' {
      //   interface Object3D {
      //     setPointerCapture(pointerId: number): void
      //     releasePointerCapture(pointerId: number): void
      //     hasPointerCapture(pointerId: number): boolean

      //     intersectChildren?: boolean
      //     interactableDescendants?: Array<Object3D>
      //     /**
      //      * @deprecated
      //      */
      //     ancestorsHaveListeners?: boolean
      //     ancestorsHavePointerListeners?: boolean
      //     ancestorsHaveWheelListeners?: boolean
      //   }
      // }
      //
      // And in @tresjs/core v5, it uses the @pmndrs/pointer-events internally.
      // Somehow the Object3D from @types/three and the one augmented by @pmndrs/pointer-events are not compatible.
      // This needs to be fixed later.
      vrm.lookAt.target = new Object3D() as unknown as Object3D
    }

    vrm.lookAt.target?.position.lerp(fixationTarget!, 1)
    vrm.lookAt?.update(delta)

    timeSinceLastSaccade += delta
  }

  function instantUpdate(vrm: VRMCore | undefined, lookAtTarget: { x: number, y: number, z: number }) {
    fixationTarget.set(
      lookAtTarget.x,
      lookAtTarget.y,
      lookAtTarget.z,
    )
    if (!vrm?.expressionManager || !vrm.lookAt)
      return
    if (!vrm.lookAt.target) {
      // TODO: after bumping up to three 0.180.0 with @types/three 0.180.0,
      //   Argument of type 'Object3D<Object3DEventMap>' is not assignable to parameter of type 'Object3D<Object3DEventMap>'.
      //     Type 'Object3D<Object3DEventMap>' is missing the following properties from type 'Object3D<Object3DEventMap>': setPointerCapture, releasePointerCapture, hasPointerCapture
      //
      // Currently, AFAIK, https://github.com/pmndrs/xr/blob/456aa380206e93888cd3a5741a1534e672ae3106/packages/pointer-events/src/pointer.ts#L69-L100 declares
      // declare module 'three' {
      //   interface Object3D {
      //     setPointerCapture(pointerId: number): void
      //     releasePointerCapture(pointerId: number): void
      //     hasPointerCapture(pointerId: number): boolean

      //     intersectChildren?: boolean
      //     interactableDescendants?: Array<Object3D>
      //     /**
      //      * @deprecated
      //      */
      //     ancestorsHaveListeners?: boolean
      //     ancestorsHavePointerListeners?: boolean
      //     ancestorsHaveWheelListeners?: boolean
      //   }
      // }
      //
      // And in @tresjs/core v5, it uses the @pmndrs/pointer-events internally.
      // Somehow the Object3D from @types/three and the one augmented by @pmndrs/pointer-events are not compatible.
      // This needs to be fixed later.
      vrm.lookAt.target = new Object3D() as unknown as Object3D
    }

    vrm.lookAt.target?.position.lerp(fixationTarget!, 1)
    vrm.lookAt?.update(0.016)
  }

  return { update, instantUpdate }
}
