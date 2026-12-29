import type {} from '@vitest/browser-playwright'

import { Dialog } from '@proj-airi/ui'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render } from 'vitest-browser-vue'
import { cdp, page, userEvent } from 'vitest/browser'
import { defineComponent, nextTick, ref } from 'vue'

import 'virtual:uno.css'

type Step = 'mounted' | 'opened' | 'closing' | 'exited' | 'removed'

interface Recorded {
  readonly step: Step
  readonly node: Node
}

const contentNodes = () => [...document.querySelectorAll<HTMLElement>('.animated-content')]
const isContent = (node: EventTarget | null): node is HTMLElement => node instanceof HTMLElement && node.matches('.animated-content')

/** Records the life of every animated content element in the order in which it happens. */
function recordContent() {
  const recorded: Recorded[] = []
  const waiting = new Set<() => void>()

  function record(step: Step, node: Node) {
    recorded.push({ step, node })
    waiting.forEach(check => check())
  }

  const observer = new MutationObserver((mutations) => {
    for (const { type, target, addedNodes, removedNodes } of mutations) {
      if (type === 'attributes') {
        if (isContent(target) && target.isConnected && target.dataset.state === 'closed')
          record('closing', target)
        continue
      }
      [...addedNodes].filter(isContent).forEach(node => record('mounted', node))
      ;[...removedNodes].filter(isContent).forEach(node => record('removed', node))
    }
  })
  observer.observe(document.body, { childList: true, subtree: true, attributeFilter: ['data-state'] })

  function onAnimationEnd({ animationName, target }: AnimationEvent) {
    if (isContent(target))
      record(animationName.endsWith('-collapse') ? 'exited' : 'opened', target)
  }
  document.addEventListener('animationend', onAnimationEnd, true)

  return {
    steps: () => recorded.map(({ step }) => step),
    nodes: () => new Set(recorded.map(({ node }) => node)),
    /** Resolves in the turn that records the `count`th `step`. */
    reached: (step: Step, count = 1) => new Promise<void>((resolve, reject) => {
      const limit = setTimeout(() => reject(new Error(`The content never reached ${step} ${count}: ${recorded.map(entry => entry.step).join(', ')}`)), 3000)
      function check() {
        if (recorded.filter(entry => entry.step === step).length < count)
          return
        clearTimeout(limit)
        waiting.delete(check)
        resolve()
      }
      waiting.add(check)
      check()
    }),
    stop() {
      observer.disconnect()
      document.removeEventListener('animationend', onAnimationEnd, true)
    },
  }
}

function setReducedMotion(reduced: boolean) {
  return cdp().send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: reduced ? 'reduce' : '' }] })
}

async function renderDialog(props: { lazyPortal: boolean, instantOpen?: boolean }, onPick = () => {}, pickable = ref(true)) {
  const open = ref(false)
  await render(defineComponent({
    components: { Dialog },
    setup: () => ({ open, props, onPick, pickable }),
    template: `
      <Dialog v-model="open" v-bind="props" title="Models">
        <template #trigger><button>Choose</button></template>
        <button v-if="pickable" @click="onPick(); open = false">Pick</button>
      </Dialog>
    `,
  }))
  return open
}

describe.each([false, true])('dialog content with lazyPortal %s', (lazyPortal) => {
  let content: ReturnType<typeof recordContent>
  let warnings: string[]

  beforeEach(() => {
    warnings = []
    vi.spyOn(console, 'warn').mockImplementation(message => warnings.push(String(message)))
    content = recordContent()
  })

  afterEach(async () => {
    content.stop()
    vi.restoreAllMocks()
    await setReducedMotion(false)
  })

  it('stays the same element through its exit and is mounted only while shown', async () => {
    const open = await renderDialog({ lazyPortal })
    expect(contentNodes()).toHaveLength(0)

    open.value = true
    await content.reached('opened')
    expect(contentNodes()).toHaveLength(1)
    expect(contentNodes()[0]).toHaveAttribute('role', 'dialog')

    await userEvent.keyboard('{Escape}')
    await content.reached('removed')
    // Vue warns when Reka gets a comment beside the content element. Reka then finds no animation to wait for.
    expect.soft(warnings.filter(message => message.includes('non-element root node'))).toEqual([])
    expect(content.steps()).toEqual(['mounted', 'opened', 'closing', 'exited', 'removed'])
    expect(content.nodes().size).toBe(1)
    expect(contentNodes()).toHaveLength(0)
    expect(open.value).toBe(false)
  })

  it('keeps the element when it reopens during the exit', async () => {
    const pickable = ref(true)
    const open = await renderDialog({ lazyPortal }, undefined, pickable)
    open.value = true
    await content.reached('opened')

    open.value = false
    await content.reached('closing')
    // The control that had focus goes in an update of its own. Reka moves focus only if it goes while the dialog is open.
    pickable.value = false
    await nextTick()
    open.value = true
    await content.reached('opened', 2)
    expect(content.steps()).toEqual(['mounted', 'opened', 'closing', 'opened'])
    const focused = document.activeElement

    open.value = false
    await content.reached('removed')
    expect(content.steps().slice(4)).toEqual(['closing', 'exited', 'removed'])
    expect(content.nodes().size).toBe(1)
    expect(focused).toBe([...content.nodes()][0])
  })

  it('ignores input during the exit and takes it again after it reopens', async () => {
    const onPick = vi.fn()
    const open = await renderDialog({ lazyPortal }, onPick)
    open.value = true
    await content.reached('opened')
    const pick = page.getByRole('button', { name: 'Pick' }).element()

    // The exit pauses in the turn that starts it, so the input below reaches the page while the content is still there.
    const focusedAtExit = content.reached('closing').then(() => {
      document.getAnimations().forEach(animation => animation.pause())
      return document.activeElement
    })
    await userEvent.click(pick)
    // A key that already waits in this turn goes to the focused element, inert or not.
    expect.soft(await focusedAtExit).toBe(document.body)
    expect(content.steps()).toEqual(['mounted', 'opened', 'closing'])
    expect(onPick).toHaveBeenCalledTimes(1)
    onPick.mockClear()

    await userEvent.keyboard('{Enter}')
    expect.soft(onPick, 'picks by Enter during the exit').toHaveBeenCalledTimes(0)
    onPick.mockClear()
    // `force` clicks the place of the button without asking whether the button would get the click.
    await userEvent.click(pick, { force: true })
    expect.soft(onPick, 'picks by click during the exit').toHaveBeenCalledTimes(0)
    onPick.mockClear()
    expect(content.steps()).toEqual(['mounted', 'opened', 'closing'])
    expect(contentNodes()[0]).toContainElement(pick)

    open.value = true
    await content.reached('opened', 2)
    expect(pick).toHaveFocus()
    await userEvent.keyboard('{Enter}')
    expect(onPick).toHaveBeenCalledTimes(1)
    await content.reached('removed')
    expect(content.nodes().size).toBe(1)
  })

  it.each([
    { name: 'instantOpen', instantOpen: true, reducedMotion: false },
    { name: 'reduced motion', instantOpen: false, reducedMotion: true },
  ])('opens and closes without an animation for $name', async ({ instantOpen, reducedMotion }) => {
    await setReducedMotion(reducedMotion)
    const open = await renderDialog({ lazyPortal, instantOpen })

    open.value = true
    await content.reached('mounted')
    expect(contentNodes()[0].getAnimations({ subtree: true })).toHaveLength(0)

    await userEvent.keyboard('{Escape}')
    await content.reached('removed')
    expect(content.steps()).not.toContain('opened')
    expect(content.steps()).not.toContain('exited')
    expect(contentNodes()).toHaveLength(0)
  })
})
