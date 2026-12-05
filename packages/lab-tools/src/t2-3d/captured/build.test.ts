import { CAPTURED_CHANNELS } from '@proj-airi/motion-driver-humanoid/captured'
import { Euler, Quaternion, Vector3 } from 'three'
import { describe, expect, it } from 'vitest'

import { carryQuietly, plantedRuns } from './build'

const COUNT = CAPTURED_CHANNELS.length
const DEG = Math.PI / 180

describe('plantedRuns', () => {
  it('keeps the runs that are long enough and reads through a short lapse', () => {
    const planted = [...'0111101111000110111111'].map(flag => flag === '1')
    // The lapses at 5 and 15 are one entry long; without them the run at 13 is too short.
    expect(plantedRuns(planted, 4, 1)).toEqual([[1, 10], [13, 22]])
    expect(plantedRuns(planted, 4, 0)).toEqual([[1, 5], [6, 10], [16, 22]])
  })
})

describe('carryQuietly', () => {
  const frame = (values: Float32Array, channels: Partial<Record<typeof CAPTURED_CHANNELS[number], number>>) => {
    for (const [name, value] of Object.entries(channels))
      values[CAPTURED_CHANNELS.indexOf(name as typeof CAPTURED_CHANNELS[number])] = value * DEG
    return values
  }
  const turn = (values: Float32Array, part: string) => {
    const at = (axis: string) => values[CAPTURED_CHANNELS.indexOf(`${part}${axis}` as typeof CAPTURED_CHANNELS[number])]
    return new Quaternion().setFromEuler(new Euler(at('Pitch'), at('Yaw'), at('Roll'), 'YXZ'))
  }
  const chain = (values: Float32Array, parts: readonly string[]) => parts.reduce((q, part) => q.multiply(turn(values, part)), new Quaternion())
  const TRUNK = ['hips', 'lowerHips', 'mid', 'upper']

  const quiet = { frames: 1, values: frame(new Float32Array(COUNT), { headYaw: 6, leftAbduct: 4, rightAbduct: 4, leftFlex: 2, rightFlex: 2, leftElbow: 5 }) }

  it('keeps the quiet stand\'s head facing ahead while the chest leans and turns under it', () => {
    const stand = { frames: 1, values: frame(new Float32Array(COUNT), { hipsRoll: -8, lowerHipsRoll: 3, hipsYaw: 9, upperPitch: 6, neckRoll: 20 }) }
    carryQuietly(stand, quiet)
    expect(chain(stand.values, [...TRUNK, 'neck', 'head']).angleTo(turn(quiet.values, 'head'))).toBeLessThan(1e-4)
  })

  it('keeps the quiet stand\'s arms hanging while the chest leans', () => {
    const stand = { frames: 1, values: frame(new Float32Array(COUNT), { hipsRoll: -8, lowerHipsRoll: 3, upperPitch: 6, leftFlex: 70 }) }
    carryQuietly(stand, quiet)
    const chest = chain(stand.values, TRUNK)
    for (const [side, sigma] of [['left', 1], ['right', -1]] as const) {
      const arm = (values: Float32Array, base: Quaternion) => {
        const at = (joint: string) => values[CAPTURED_CHANNELS.indexOf(`${side}${joint}` as typeof CAPTURED_CHANNELS[number])]
        // The performer's upper arm: Rx(-flex) Rz(side abduct) from straight down, in the chest's frame.
        return new Vector3(0, -1, 0).applyEuler(new Euler(0, 0, sigma * at('Abduct'))).applyEuler(new Euler(-at('Flex'), 0, 0)).applyQuaternion(base)
      }
      // Each upper arm points where it does in the quiet stand, whose chest is upright.
      expect(arm(stand.values, chest).angleTo(arm(quiet.values, new Quaternion())) / DEG).toBeLessThan(0.1)
    }
    expect(stand.values[CAPTURED_CHANNELS.indexOf('leftElbow')]).toBeCloseTo(5 * DEG)
  })
})
