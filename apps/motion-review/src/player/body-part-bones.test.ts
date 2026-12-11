import type { RigBone } from './body-part-bones'

import { describe, expect, it } from 'vitest'

import { bodyPartBones } from './body-part-bones'

/** A skeleton from `[name, parent name, options]` rows. */
function skeleton(rows: readonly (readonly [name: string, parent: string | null, options?: { follows?: string, physics?: boolean }])[]): RigBone[] {
  const indexOf = (name: string | null | undefined) => rows.findIndex(row => row[0] === name)
  return rows.map(([name, parent, options]) => ({
    name,
    parent: indexOf(parent),
    follows: options?.follows === undefined ? undefined : indexOf(options.follows),
    physics: options?.physics,
  }))
}

/** A cut of the standard MMD skeleton, with the helpers real models add. */
const rows = [
  ['全ての親', null],
  ['センター', '全ての親'],
  ['グルーブ', 'センター'],
  ['腰', 'グルーブ'],
  ['下半身', '腰'],
  ['スカート', '下半身', { physics: true }],
  ['左足', '下半身'],
  ['左ひざ', '左足'],
  ['左足首', '左ひざ'],
  ['左つま先', '左足首'],
  ['左足D', '下半身', { follows: '左足' }],
  ['左ひざD', '左足D', { follows: '左ひざ' }],
  ['左足首D', '左ひざD', { follows: '左足首' }],
  ['左足先EX', '左足首D'],
  ['左足ＩＫ', '全ての親'],
  ['上半身', '腰'],
  ['上半身2', '上半身'],
  ['首', '上半身2'],
  ['頭', '首'],
  ['両目', '全ての親'],
  ['左目', '頭', { follows: '両目' }],
  ['髪', '頭', { physics: true }],
  ['髪先', '髪'],
  ['左肩P', '上半身2'],
  ['左肩', '左肩P'],
  ['左肩C', '左肩', { follows: '左肩P' }],
  ['左肩調整', '左肩', { follows: '左腕' }],
  ['左腕', '左肩C'],
  ['左腕捩', '左腕'],
  ['左腕捩1', '左腕', { follows: '左腕捩' }],
  ['左ひじ', '左腕捩'],
  ['左手捩', '左ひじ'],
  ['左手首', '左手捩'],
  ['左手首補助', '左ひじ', { follows: '左手首' }],
  ['左人指１', '左手首'],
  ['袖', '左ひじ', { physics: true }],
  ['袖補助', '左ひじ', { follows: '袖' }],
] as const
const bones = skeleton(rows)
const parts = bodyPartBones(bones)
const names = (indices: readonly number[]) => indices.map(index => bones[index].name)

describe('body part bones', () => {
  it('gives the head the neck, the head and what hangs from the head', () => {
    expect(names(parts.head.rotations)).toEqual(['首', '頭', '左目'])
  })

  it('gives the neck to the shoulders too, with a shoulder\'s parent and its helper', () => {
    expect(names(parts['neck-shoulders'].rotations)).toEqual(['首', '左肩P', '左肩', '左肩C'])
  })

  it('keeps the twist bones with the arm and the fingers with the hand', () => {
    expect(names(parts['left-arm'].rotations)).toEqual(['左肩調整', '左腕', '左腕捩', '左腕捩1', '左ひじ', '左手捩'])
    expect(names(parts['left-hand'].rotations)).toEqual(['左手首', '左手首補助', '左人指１'])
  })

  it('puts a bone that follows another with the bone it follows, wherever it hangs', () => {
    // The D copies hang from 下半身 beside the leg, and the foot's copy hangs from the leg's.
    expect(names(parts['left-leg'].rotations)).toEqual(['左足', '左ひざ', '左足D', '左ひざD'])
    expect(names(parts.feet.rotations)).toEqual(['左足首', '左つま先', '左足首D', '左足先EX'])
  })

  it('leaves physics bones, and the bones that follow or hang from them, to no part', () => {
    const held = new Set(Object.values(parts).flatMap(part => [...part.rotations, ...part.positions]).map(index => bones[index].name))

    expect([...held].filter(name => ['スカート', '髪', '髪先', '袖', '袖補助'].includes(name))).toEqual([])
  })

  it('gives the hips the pelvis bone, and only the position of the bones that carry the body', () => {
    expect(names(parts.hips.rotations)).toEqual(['下半身'])
    expect(names(parts.hips.positions)).toEqual(['センター', 'グルーブ', '下半身'])
  })

  it('gives the trunk the spine up to the neck and the shoulders', () => {
    expect(names(parts.trunk.rotations)).toEqual(['上半身', '上半身2'])
  })

  it('reads a full-width name as its plain form', () => {
    const wide = bodyPartBones(skeleton([['左足', null], ['左足Ｄ', null, { follows: '左足' }], ['左足首', '左足']]))

    expect(wide['left-leg'].rotations).toEqual([0, 1])
  })

  it('ends at a ring of grants', () => {
    const ring = bodyPartBones(skeleton([['a', null, { follows: 'b' }], ['b', null, { follows: 'a' }], ['頭', null]]))

    expect(ring.head.rotations).toEqual([2])
  })
})
