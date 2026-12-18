import { describe, expect, it } from 'vitest'

import { loadMotionLibrary, loadMotionTrack, MotionLibraryError } from './load'
import { sampleTrack, trackDuration, trackFrame } from './sample'

describe('the bundled library', () => {
  it('loads every entry offline and rejects none', async () => {
    const library = await loadMotionLibrary()
    expect(library.rejected).toEqual([])
    expect([...library.tracks.keys()].sort()).toEqual([
      'beat-left',
      'beat-offer',
      'beat-right',
      'beat-small-left',
      'beat-small-right',
      'bow',
      'idle-breathe',
      'nod',
      'react-head-pat',
      'react-touch-left',
      'react-touch-right',
      'rest-weight-left',
      'rest-weight-right',
      'step-left',
      'step-right',
      'turn-step-left',
      'turn-step-right',
      'walk-start-left',
      'walk-start-right',
      'walk-stop-left',
      'walk-stop-right',
      'walk-stop-short-left',
      'walk-stop-short-right',
      'walk-stride-left',
      'walk-stride-lengthen-left',
      'walk-stride-lengthen-right',
      'walk-stride-lively-left',
      'walk-stride-lively-right',
      'walk-stride-right',
      'walk-stride-short-left',
      'walk-stride-short-right',
      'walk-stride-shorten-left',
      'walk-stride-shorten-right',
      'walk-turn-left',
      'walk-turn-right',
      'wave-left',
      'wave-right',
      'wave-small-left',
      'wave-small-right',
    ])
    expect(library.travel.entries.map(entry => entry.id)).toHaveLength(22)
  })

  it('samples a track between its frames', async () => {
    const wave = await loadMotionTrack('wave-right')
    const a = trackFrame(wave, 10).rotations.rightLowerArm!
    const b = trackFrame(wave, 11).rotations.rightLowerArm!
    const half = sampleTrack(wave, 10.5 / wave.fps).rotations.rightLowerArm!
    for (let axis = 0; axis < 4; axis++)
      expect(half[axis]).toBeCloseTo((a[axis]! + b[axis]!) / 2, 2)
    expect(sampleTrack(wave, 99).rotations).toEqual(trackFrame(wave, wave.frameCount - 1).rotations)
  })

  it('wraps a looping track', async () => {
    const idle = await loadMotionTrack('idle-breathe')
    expect(sampleTrack(idle, trackDuration(idle) + 1)).toEqual(sampleTrack(idle, 1))
  })

  it('refuses a track the manifest does not list', async () => {
    await expect(loadMotionTrack('moonwalk')).rejects.toBeInstanceOf(MotionLibraryError)
  })
})
