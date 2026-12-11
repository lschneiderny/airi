import { describe, expect, it } from 'vitest'

import { parseClipArguments, sideLabels } from './clip'

describe('lab:motion3d clip arguments', () => {
  it('opens a window around an event with default lead-in and follow-through', () => {
    expect(parseClipArguments(['run', '--model', 'm.pmx', '--around', 'gesture-stroke', '--out', 'c.mp4'], '/w').selection).toEqual({ kind: 'around', marker: 'gesture-stroke', before: 2, after: 4, match: 1 })
  })

  it('refuses an output it cannot encode and lead-in options without --around', () => {
    expect(() => parseClipArguments(['run', '--model', 'm.pmx', '--out', 'c.avi'], '/w')).toThrow(/\.mp4/)
    expect(() => parseClipArguments(['run', '--model', 'm.pmx', '--before', '1', '--out', 'c.mp4'], '/w')).toThrow(/--around/)
  })

  it('takes a close-up on a traced bone, and refuses a span without one', () => {
    expect(parseClipArguments(['run', '--model', 'm.pmx', '--focus', 'rightHand', '--span', '2.5', '--out', 'c.webm'], '/w').closeUp).toEqual({ bone: 'rightHand', span: 2.5 })
    expect(parseClipArguments(['run', '--model', 'm.pmx', '--out', 'c.webm'], '/w').closeUp).toBeNull()
    expect(() => parseClipArguments(['run', '--model', 'm.pmx', '--span', '2', '--out', 'c.webm'], '/w')).toThrow(/--focus/)
  })

  it('centres each panel on the hips, or on the body\'s average progress or a still place when asked', () => {
    expect(parseClipArguments(['run', '--model', 'm.pmx', '--out', 'c.mp4'], '/w').camera).toBe('hips')
    expect(parseClipArguments(['run', '--model', 'm.pmx', '--camera', 'progress', '--out', 'c.mp4'], '/w').camera).toBe('progress')
    expect(parseClipArguments(['run', '--model', 'm.pmx', '--camera', 'still', '--out', 'c.mp4'], '/w').camera).toBe('still')
    expect(() => parseClipArguments(['run', '--model', 'm.pmx', '--camera', 'orbit', '--out', 'c.mp4'], '/w')).toThrow(/hips, progress or still/)
    expect(() => parseClipArguments(['run', '--model', 'm.pmx', '--camera', 'still', '--focus', 'rightHand', '--out', 'c.mp4'], '/w')).toThrow(/whole-body/)
    expect(() => parseClipArguments(['run', '--model', 'm.pmx', '--camera', 'progress', '--focus', 'rightHand', '--out', 'c.mp4'], '/w')).toThrow(/whole-body/)
  })

  it('names the two sides as --labels says, and by nothing that orders them without it', () => {
    const compare = ['run', '--model', 'm.pmx', '--compare', 'other', '--out', 'c.mp4']
    expect(sideLabels(2, parseClipArguments([...compare, '--labels', 'generated, reference'], '/w').labels)).toEqual(['generated', 'reference'])
    expect(sideLabels(2, parseClipArguments(compare, '/w').labels)).toEqual(['RUN A', 'RUN B'])
    expect(sideLabels(1, null)).toEqual(['RUN'])
    expect(() => parseClipArguments([...compare, '--labels', 'generated'], '/w')).toThrow(/one name for each side/)
    expect(() => parseClipArguments(['run', '--model', 'm.pmx', '--labels', 'a,b', '--out', 'c.mp4'], '/w')).toThrow(/--compare/)
  })
})
