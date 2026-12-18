import type { Track, TravelIndex } from './format'

import { beforeAll, describe, expect, it } from 'vitest'

import { loadMotionLibrary } from './load'
import { trackDuration } from './sample'
import { validateTrack, validateTravelIndex } from './validate'

let tracks: ReadonlyMap<string, Track>
let travel: TravelIndex

beforeAll(async () => {
  ({ tracks, travel } = await loadMotionLibrary())
})

function copyOf(id: string): Track {
  return structuredClone(tracks.get(id)!)
}

describe('validateTrack', () => {
  it('rejects root travel that drags a planted foot', () => {
    const stride = copyOf('walk-stride-left')
    for (let index = 8; index < stride.frameCount; index++)
      stride.root[index * 3 + 2]! += 0.05
    expect(validateTrack(stride).join('\n')).toMatch(/slides/)
  })

  it('rejects a foot that lifts between frames while its contact still holds it', () => {
    const stride = copyOf('walk-stride-left')
    const trailing = stride.contacts.find(contact => contact.pivots.length === 1 && contact.pivots[0]!.kind === 'ball')!
    trailing.end += 0.5 / stride.fps
    trailing.pivots[0]!.end = trailing.end
    expect(validateTrack(stride).join('\n')).toMatch(/ball slides/)
  })

  it('checks a planted pivot at its end, between samples', () => {
    const start = copyOf('walk-start-left')
    const lifting = start.contacts.find(contact => contact.pivots.at(-1)!.kind === 'ball' && contact.end < trackDuration(start) - 0.1)!
    lifting.end += 0.008
    lifting.pivots.at(-1)!.end = lifting.end
    expect(validateTrack(start).join('\n')).toMatch(/ball slides/)
  })

  it('checks every stored frame inside a planted pivot', () => {
    const stride = copyOf('walk-stride-left')
    const pivots = stride.contacts.find(contact => contact.pivots.length === 3)!.pivots
    const pivot = pivots[1]!
    // A flat pivot that starts off the frame grid, so an evenly spaced grid over it misses the stored frame at 5,
    // which is nudged just past the slip limit.
    pivot.start += 0.004
    pivots[0]!.end = pivot.start
    stride.root[5 * 3 + 2]! += 0.0125
    expect(validateTrack(stride).join('\n')).toMatch(/slides/)
  })

  it('rejects a pivot outside the track without sampling it', () => {
    const stride = copyOf('walk-stride-left')
    stride.contacts[0]!.pivots[0]!.start = -1e20
    expect(validateTrack(stride).join('\n')).toMatch(/gap or overlap/)
  })

  it('rejects a travel track that does not move the hips and legs', () => {
    const wave = copyOf('wave-right')
    wave.kind = 'travel'
    expect(validateTrack(wave)).toContain('travels without writing the hips and legs')
  })

  it('rejects a pose that pops between frames', () => {
    const stride = copyOf('walk-stride-left')
    const knee = stride.bones.indexOf('leftLowerLeg')
    stride.rotations[knee]!.splice(8 * 4, 4, 0.7071, 0, 0, 0.7071)
    expect(validateTrack(stride).join('\n')).toMatch(/leftLowerLeg turns/)
  })

  it('rejects a broken joint mapping', () => {
    const stride = copyOf('walk-stride-left')
    stride.bones[1] = 'hips'
    expect(validateTrack(stride)).toContain('maps a bone twice')
  })

  it('rejects a gesture that writes outside its groups', () => {
    const wave = copyOf('wave-right')
    wave.groups = wave.groups.filter(group => group !== 'head')
    expect(validateTrack(wave)).toEqual(['writes neck outside its declared groups', 'writes head outside its declared groups'])
  })

  it('rejects a gesture whose phases and accents disagree', () => {
    const wave = copyOf('wave-right')
    wave.phases!.hold = [wave.phases!.hold[0] + 0.1, wave.phases!.hold[1]]
    wave.accents = [0.01]
    expect(validateTrack(wave)).toEqual(['phases are not back to back', 'accent 0.01 s is outside the stroke'])
  })

  it('rejects a travel track that ends without a planted foot or exit', () => {
    const stop = copyOf('walk-stop-left')
    stop.exits = [0.2]
    expect(validateTrack(stop)).toContain('does not list its end as an exit')
  })
})

describe('validateTravelIndex', () => {
  it('rejects features that disagree with the track and exits that lead nowhere', () => {
    const index = structuredClone(travel)
    index.entries.find(entry => entry.id === 'walk-stride-short-left')!.distance = 0.9
    const withoutShortRight = { ...index, entries: index.entries.filter(entry => entry.id !== 'walk-stride-short-right') }
    const problems = validateTravelIndex(withoutShortRight, tracks)
    expect(problems.get('walk-stride-short-left')).toEqual(['index features disagree with the track'])
    expect(problems.get('walk-stride-short-right')).toEqual(['is a travel track missing from the travel index'])
  })

  it('rejects an entry whose successors were all rejected', () => {
    // The shortening stride leads only into a short stride, the lengthening one or the short stop on the other foot.
    const index = structuredClone(travel)
    for (const id of ['walk-stride-short-right', 'walk-stride-lengthen-right', 'walk-stop-short-right'])
      index.entries.find(entry => entry.id === id)!.distance = 0.9
    const problems = validateTravelIndex(index, tracks)
    expect(problems.get('walk-stride-short-right')).toEqual(['index features disagree with the track'])
    expect(problems.get('walk-stride-shorten-left')).toEqual(['ends in a pose no accepted entry starts from'])
  })

  it('rejects a wide turn that does not pivot on the ball', () => {
    const index = structuredClone(travel)
    const step = index.entries.find(entry => entry.id === 'turn-step-left')!
    step.turn = { ...step.turn, start: 0, end: step.turn.end }
    expect(validateTravelIndex(index, tracks).get('turn-step-left')!.join('\n')).toMatch(/ball|planted/)
  })
})
