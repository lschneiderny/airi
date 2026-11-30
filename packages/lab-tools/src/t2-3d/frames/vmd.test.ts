import type { Quat } from '../metrics'
import type { FrameRig, FrameRigBone } from './pose'

import { analyticTrace } from '@proj-airi/qa-tools/t2-3d/metrics/test-trace'
import { describe, expect, it } from 'vitest'

import { encodeVmd, shiftJisField, vmdBoneKeys, VmdRefusal } from './vmd'

const turn = (axis: [number, number, number], angle: number): Quat => [axis[0] * Math.sin(angle / 2), axis[1] * Math.sin(angle / 2), axis[2] * Math.sin(angle / 2), Math.cos(angle / 2)]
/** Six decimals, with -0 read as 0. */
const round = (v: readonly number[]) => v.map(x => Number(x.toFixed(6)) + 0)
const hex = (bytes: Uint8Array) => [...bytes].map(byte => byte.toString(16).padStart(2, '0')).join(' ')

/**
 * Synthetic MMD-shaped rig, no asset: an untraced 全ての親 and センター above 下半身 and 上半身, and 左腕 under 上半身. Bind
 * rotations are identity and the trace basis is identity, as on a PMX whose head faces mesh +z.
 */
function rig(): FrameRig {
  const bone = (name: string, parent: number, slot: FrameRigBone['slot'], y: number, x = 0): FrameRigBone => ({ name, parent, slot, bindRotation: [0, 0, 0, 1], bindPosition: [x, y, 0], physics: false })
  return {
    bones: [bone('全ての親', -1, null, 0), bone('センター', 0, null, 8), bone('下半身', 1, 'hips', 10), bone('上半身', 1, 'spine', 10), bone('左腕', 3, 'leftUpperArm', 14, 1)],
    basis: [0, 0, 0, 1],
    positions: [],
    skinIndices: [],
    skinWeights: [],
    triangles: [],
  }
}

const keyOf = (keys: ReturnType<typeof vmdBoneKeys>, bone: string, frame = 0) => keys.find(key => key.bone === bone && key.frame === frame)

describe('vmd', () => {
  it('encodes bone names in Shift-JIS, and refuses a name MMD could not match', () => {
    expect(hex(shiftJisField('センター', 15)!.subarray(0, 8))).toBe('83 5a 83 93 83 5e 81 5b')
    expect(hex(shiftJisField('全ての親', 15)!.subarray(0, 8))).toBe('91 53 82 c4 82 cc 90 65')
    expect(hex(shiftJisField('右つま先ＩＫ', 20)!)).toBe('89 45 82 c2 82 dc 90 e6 82 68 82 6a 00 00 00 00 00 00 00 00')
    // A simplified Chinese character has no Shift-JIS form; eight full-width characters take 16 bytes.
    expect(shiftJisField('诺', 15)).toBeNull()
    expect(shiftJisField('ＡＢＣＤＥＦＧＨ', 15)).toBeNull()
    expect(() => encodeVmd({ modelName: '', keys: [{ bone: '诺', frame: 0, position: [0, 0, 0], rotation: [0, 0, 0, 1] }], ikOff: [] })).toThrow(VmdRefusal)
  })

  it('writes the header, 111-byte bone records with linear interpolation, empty sections and one IK-off property key', () => {
    const file = encodeVmd({
      modelName: 'model',
      keys: [{ bone: '左腕', frame: 7, position: [1, 2, 3], rotation: [0.5, -0.5, 0.5, 0.5] }],
      ikOff: ['左足ＩＫ'],
    })
    const view = new DataView(file.buffer)
    expect(new TextDecoder().decode(file.subarray(0, 25))).toBe('Vocaloid Motion Data 0002')
    expect([...file.subarray(25, 30)]).toEqual([0, 0, 0, 0, 0])
    expect(new TextDecoder().decode(file.subarray(30, 35))).toBe('model')
    expect(view.getUint32(50, true)).toBe(1)
    expect(hex(file.subarray(54, 69))).toBe('8d b6 98 72 00 00 00 00 00 00 00 00 00 00 00')
    expect(view.getUint32(69, true)).toBe(7)
    expect([0, 1, 2].map(i => view.getFloat32(73 + i * 4, true))).toEqual([1, 2, 3])
    expect([0, 1, 2, 3].map(i => view.getFloat32(85 + i * 4, true))).toEqual([0.5, -0.5, 0.5, 0.5])
    const interpolation = file.subarray(101, 165)
    // mmd_tools reads curve c (x, y, z, rotation) at bytes 16c, +4, +8, +12: x1 y1 x2 y2 of a straight line.
    for (const c of [0, 1, 2, 3])
      expect([0, 4, 8, 12].map(i => interpolation[16 * c + i])).toEqual([20, 20, 107, 107])
    // Morph, camera, light and self-shadow counts, then one property key: frame 0, shown, one IK, off.
    expect([0, 1, 2, 3].map(i => view.getUint32(165 + i * 4, true))).toEqual([0, 0, 0, 0])
    expect(view.getUint32(181, true)).toBe(1)
    expect(view.getUint32(185, true)).toBe(0)
    expect(file[189]).toBe(1)
    expect(view.getUint32(190, true)).toBe(1)
    expect(hex(file.subarray(194, 202))).toBe('8d b6 91 ab 82 68 82 6a')
    expect(file[214]).toBe(0)
    expect(file.length).toBe(215)
  })

  it('keys every second frame of the 60 Hz trace as one 30 fps frame', () => {
    const input = analyticTrace({ seconds: 1, bones: ['hips', 'spine', 'leftUpperArm'], world: (bone, t): Quat => bone === 'spine' ? turn([0, 0, 1], t) : [0, 0, 0, 1] })
    const keys = vmdBoneKeys(rig(), input)
    expect(keys.filter(key => key.bone === '上半身').map(key => key.frame)).toEqual(Array.from({ length: 31 }, (_, i) => i))
    // VMD frame 10 is trace frame 20, 1/3 s in: the spine has turned 1/3 rad about forward.
    const spine = keyOf(keys, '上半身', 10)!.rotation
    expect(2 * Math.atan2(Math.hypot(spine[0], spine[1], spine[2]), spine[3])).toBeCloseTo(1 / 3, 6)
    expect(() => vmdBoneKeys(rig(), analyticTrace({ seconds: 1, hz: 30, bones: ['hips'] }))).toThrow(VmdRefusal)
  })

  it('mirrors a trace rotation and the root translation into MMD\'s left-handed axes', () => {
    const input = analyticTrace({
      seconds: 0.1,
      bones: ['hips', 'spine', 'leftUpperArm'],
      // Her spine turns 90 deg toward her left about up; her left arm's world rotation is the spine's turn followed by
      // 90 deg about forward, so its rotation under the spine is that forward turn alone.
      world: (bone): Quat => bone === 'spine' ? turn([0, 1, 0], Math.PI / 2) : bone === 'leftUpperArm' ? [0.5, 0.5, 0.5, 0.5] : [0, 0, 0, 1],
      position: () => [2, 10.5, 3],
    })
    const keys = vmdBoneKeys(rig(), input)
    const s = Math.SQRT1_2
    // MMD's forward is -z: a turn from forward toward her left (+x) is a negative turn about +y there.
    expect(round(keyOf(keys, '上半身')!.rotation)).toEqual(round([0, -s, 0, s]))
    // The arm's local rotation is conj(spine) * arm = turn about forward (+z in three, -z in MMD), whose z flip keeps
    // (0, 0, s, s): a turn about +z by +90 deg in three is one about +z by +90 deg in MMD too.
    expect(round(keyOf(keys, '左腕')!.rotation)).toEqual(round([0, 0, s, s]))
    // The hips moved from bind (0, 10, 0) to (2, 10.5, 3); 全ての親 carries it, with z mirrored.
    expect(round(keyOf(keys, '全ての親')!.position)).toEqual([2, 0.5, -3])
    expect(keyOf(keys, 'センター')).toBeUndefined()
    expect(round(keyOf(keys, '下半身')!.position)).toEqual([0, 0, 0])
  })
})
