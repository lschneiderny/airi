import type { InspectedSurface, LayoutRegion } from '../../shared/window-inspection/page-layout'

import { createContext, defineInvoke } from '@moeru/eventa'
import { expect, it, onTestFinished } from 'vitest'
import { render } from 'vitest-browser-vue'
import { page } from 'vitest/browser'
import { defineComponent, h, ref } from 'vue'

import { windowLayoutPull } from '../../shared/eventa/window-layout'
import { parsePageLayout } from '../../shared/window-inspection/page-layout'
import { measureRegion } from '../utils/region-layout'
import { installLayoutPulls, useInspectedSurface } from './window-layout'

/** Lays out `html` in a viewport of 400 × 300 and measures the element with the ID `target`. */
async function measure(html: string, region: LayoutRegion['region'] = 'send') {
  await page.viewport(400, 300)
  const root = document.createElement('div')
  root.innerHTML = html
  root.style.cssText = 'position: fixed; inset: 0'
  document.body.append(root)
  onTestFinished(() => root.remove())
  const measured = measureRegion(region, root.querySelector('#target'))
  if (measured.state !== 'measured')
    throw new Error(`The region is ${measured.state}`)
  return measured
}

const box = 'position: absolute; left: 50px; top: 40px; width: 100px; height: 60px; padding: 0; border: 0;'

it('gives the numbers and codes of a plain button, and nothing that it says', async () => {
  const measured = await measure(`<button id="target" title="canary" data-canary="canary" style="${box}">canary</button>`)
  expect(measured).toEqual({
    region: 'send',
    state: 'measured',
    bounds: { x: 50, y: 40, width: 100, height: 60 },
    visibility: 'visible',
    overflow: { x: false, y: false },
    scrollable: { x: false, y: false },
    stacking: 'on-top',
    interaction: 'available',
  })
})

it('measures the size that the user sees under a transform', async () => {
  const { bounds } = await measure(`<div style="position: absolute; transform-origin: 0 0; transform: scale(0.5)"><button id="target" style="${box}"></button></div>`)
  expect(bounds).toEqual({ x: 25, y: 20, width: 50, height: 30 })
})

const button = (style = '', attributes = '') => `<button id="target" ${attributes} style="${box}${style}"></button>`
const clip = (style: string, content: string) => `<div style="width: 100px; height: 80px; overflow: hidden; ${style}">${content}</div>`

it.each<[name: string, html: string, visibility: string]>([
  ['behind the edge of the window', button('left: 350px'), 'clipped'],
  ['beyond the window', button('left: 400px'), 'outside'],
  ['cut by a scroll container', clip('position: relative', button()), 'clipped'],
  ['scrolled out of its container', clip('position: relative', button('top: 90px')), 'outside'],
  // An absolute box is not clipped by a container that does not position it.
  ['that escapes a static container', clip('', button('left: 150px')), 'visible'],
  ['that a positioned box keeps in a static container', clip('', `<div style="position: relative">${button('left: 150px')}</div>`), 'outside'],
  ['that is fixed over a positioned container', clip('position: relative', button('position: fixed; left: 150px')), 'visible'],
  ['that is fixed in a transformed container', clip('transform: translateX(0)', button('position: fixed; left: 150px')), 'outside'],
  ['cut on the other axis only', `<div style="position: relative; width: 60px; height: 200px; overflow-x: visible; overflow-y: clip">${button()}</div>`, 'visible'],
  ['cut by a clip path', `<div style="position: absolute; width: 200px; height: 200px; clip-path: inset(0 100px 0 0)">${button()}</div>`, 'clipped'],
  ['cut away by its own clip path', button('clip-path: inset(100% 0 0 0)'), 'outside'],
  ['with display none', button('display: none'), 'hidden'],
  ['with visibility hidden', `<div style="visibility: hidden">${button()}</div>`, 'hidden'],
  ['under a transparent parent', `<div style="opacity: 0">${button()}</div>`, 'hidden'],
  ['without a height', button('height: 0; overflow: hidden'), 'hidden'],
])('tells how much of a control is seen: %s', async (_name, html, visibility) => {
  await expect(measure(html)).resolves.toMatchObject({ visibility })
})

it.each<[name: string, style: string, expected: Pick<Extract<LayoutRegion, { state: 'measured' }>, 'overflow' | 'scrollable'>]>([
  ['fits', '', { overflow: { x: false, y: false }, scrollable: { x: false, y: false } }],
  ['scrolls down', 'overflow: auto; --h: 200px', { overflow: { x: false, y: true }, scrollable: { x: false, y: true } }],
  ['scrolls sideways', 'overflow: hidden scroll; overflow-x: auto; --w: 200px; scrollbar-width: none', { overflow: { x: true, y: false }, scrollable: { x: true, y: false } }],
  ['is cut without a way to scroll', 'overflow: hidden; --w: 200px; --h: 200px', { overflow: { x: true, y: true }, scrollable: { x: false, y: false } }],
])('tells a box that %s', async (_name, style, expected) => {
  const html = `<div id="target" style="${box}${style}"><div style="width: var(--w, 10px); height: var(--h, 10px)"></div></div>`
  await expect(measure(html, 'panel')).resolves.toMatchObject({ ...expected, interaction: 'not-interactive' })
})

const over = (style: string) => `<div style="position: absolute; left: 50px; top: 40px; width: 100px; height: 60px; ${style}"></div>`

it.each<[name: string, html: string, stacking: string, interaction: string]>([
  ['covered whole', button() + over(''), 'covered', 'blocked'],
  ['covered in part', button() + over('width: 50px'), 'partly-covered', 'available'],
  ['over something else', over('') + button(), 'on-top', 'available'],
  ['with an icon in it', `<button id="target" style="${box}"><span style="position: absolute; inset: 0"></span></button>`, 'on-top', 'available'],
  ['with round corners', button('border-radius: 30px'), 'on-top', 'available'],
  ['under a layer that lets the pointer through', button() + over('pointer-events: none'), 'on-top', 'available'],
  ['behind an open modal, which takes the pointer from the page', `<div style="pointer-events: none">${button()}</div>`, 'unmeasured', 'blocked'],
  ['in an inert part', `<div inert>${button()}</div>`, 'unmeasured', 'blocked'],
  ['disabled', button('', 'disabled'), 'on-top', 'disabled'],
  ['disabled and covered', button('', 'disabled') + over(''), 'covered', 'disabled'],
  ['out of view', button('left: 400px'), 'unmeasured', 'blocked'],
  ['hidden', button('visibility: hidden'), 'unmeasured', 'blocked'],
])('tells whether the user can reach a control: %s', async (_name, html, stacking, interaction) => {
  await expect(measure(html)).resolves.toMatchObject({ stacking, interaction })
})

it.each<[name: string, field: string, interaction: string]>([
  ['takes text', '<textarea></textarea>', 'available'],
  ['is read only', '<textarea readonly></textarea>', 'disabled'],
  ['is covered', '<textarea style="width: 100%"></textarea><div style="position: absolute; inset: 0"></div>', 'blocked'],
])('answers for the text field of a composer that %s', async (_name, field, interaction) => {
  await expect(measure(`<div id="target" style="${box}">${field}</div>`, 'composer')).resolves.toMatchObject({ interaction })
})

it('answers for the surface that is mounted, and says what it does not have or cannot measure', async () => {
  const context = createContext()
  installLayoutPulls(context)
  const pull = defineInvoke(context, windowLayoutPull)
  const surfaces: InspectedSurface[] = ['stage', 'floating-chat', 'developers']
  expect(await Promise.all(surfaces.map(surface => pull({ surface })))).toEqual([null, null, null])

  const shown = ref(true)
  const view = await render(defineComponent(() => {
    const panel = ref<HTMLElement>()
    const send = ref<HTMLElement>()
    const recording = ref<HTMLElement>()
    useInspectedSurface('floating-chat', () => shown.value ? { panel: panel.value, send: send.value, recording: recording.value } : null)
    return () => h('div', { ref: panel, style: 'width: 200px; height: 100px' }, [
      h('button', { ref: send, style: 'clip-path: circle(4px)' }, 'canary'),
    ])
  }))
  const answer = await pull({ surface: 'floating-chat' })
  expect(answer).toEqual({
    viewport: { width: window.innerWidth, height: window.innerHeight },
    regions: [
      expect.objectContaining({ region: 'panel', state: 'measured' }),
      { region: 'toolbar', state: 'absent' },
      { region: 'composer', state: 'absent' },
      { region: 'send', state: 'unmeasured' },
      { region: 'recording', state: 'absent' },
    ],
  })
  // What main checks again before it passes the answer on.
  expect(parsePageLayout(answer)).toEqual(answer)
  await expect(pull({ surface: 'stage' })).resolves.toBeNull()

  shown.value = false
  await expect(pull({ surface: 'floating-chat' })).resolves.toBeNull()
  shown.value = true
  await view.unmount()
  await expect(pull({ surface: 'floating-chat' })).resolves.toBeNull()
})
