<script setup lang="ts">
import {
  DialogContent,
  DialogDescription,
  DialogOverlay,
  DialogPortal,
  DialogRoot,
  DialogTitle,
  DialogTrigger,
  VisuallyHidden,
} from 'reka-ui'
import { nextTick, watch } from 'vue'

import { AnimatedContent } from '../animations'

export type DialogSize = 'sm' | 'md' | 'lg' | 'xl' | '2xl' | '5xl' | 'unset'
export type DialogSurface = 'default' | 'airy'

export interface DialogProps {
  /** Accessible dialog title. Shown visually when `hideTitle` is false. */
  title: string
  /** Describes the dialog for assistive technology. Never shown visually. */
  description?: string
  /** Hides the title visually while keeping the accessible dialog name. @default true */
  hideTitle?: boolean
  /** Width preset for the centered dialog surface. @default '2xl' */
  size?: DialogSize
  /** Surface translucency preset. `airy` keeps a lighter frosted-glass feel over the stage. @default 'default' */
  surface?: DialogSurface
  /** Applies the standard dialog content padding (`p-6`). Turn off for full-bleed boards. @default true */
  padding?: boolean
  /** Dims the backdrop behind the dialog. @default true */
  overlayDim?: boolean
  /** Blurs the backdrop behind the dialog. @default true */
  overlayBlur?: boolean
  /** Skips open and close animations when true. @default false */
  instantOpen?: boolean
  /** Mounts content on open and unmounts it after its exit animation. Every dialog does this, also without the option. @default false */
  lazyPortal?: boolean
  /** Extra classes merged onto the dialog content surface. */
  contentClass?: string | string[]
  /** Optional `data-testid` applied to the dialog content surface. */
  contentTestId?: string
}

const props = withDefaults(defineProps<DialogProps>(), {
  description: undefined,
  hideTitle: true,
  size: '2xl',
  surface: 'default',
  padding: true,
  overlayDim: true,
  overlayBlur: true,
  instantOpen: false,
  lazyPortal: false,
  contentClass: undefined,
  contentTestId: undefined,
})

const emit = defineEmits<{
  /** Cancel when focus will move directly into another modal. */
  closeAutoFocus: [event: Event]
  /** Lets the consumer choose the initial focus target. */
  openAutoFocus: [event: Event]
}>()

const open = defineModel<boolean>({ default: false })

/** The last element in the content that had focus, and the content. Kept through the exit and cleared at unmount, so removed content can be freed. */
let lastFocused: HTMLElement | undefined
let content: HTMLElement | undefined

function rememberFocus({ target, currentTarget }: FocusEvent) {
  if (target instanceof HTMLElement && currentTarget instanceof HTMLElement) {
    lastFocused = target
    content = currentTarget
  }
}

function forgetFocus() {
  lastFocused = undefined
  content = undefined
}

// Closing content is inert, but it keeps focus until the next frame, and a key before that frame would still activate
// the focused control. Reka moves focus only into content that it mounts, not into content that reopens during its exit.
watch(open, async (isOpen) => {
  if (!isOpen) {
    lastFocused?.blur()
    return
  }
  // Only content that stayed through its exit still remembers its focus.
  if (!lastFocused)
    return
  await nextTick()
  if (!content || content.contains(document.activeElement))
    return
  if (content.contains(lastFocused))
    lastFocused.focus({ preventScroll: true })
  // A control that was removed or disabled during the exit does not take focus.
  if (!content.contains(document.activeElement))
    content.focus({ preventScroll: true })
})

const sizeClasses: Record<DialogSize, string> = {
  'sm': 'max-w-sm w-[calc(100dvw-2rem)]',
  'md': 'max-w-md w-[calc(100dvw-2rem)]',
  'lg': 'max-w-lg w-[calc(100dvw-2rem)]',
  'xl': 'max-w-xl w-[calc(100dvw-2rem)]',
  '2xl': 'max-w-2xl w-[92dvw]',
  '5xl': 'max-w-5xl w-[92dvw]',
  'unset': '',
}

const surfaceClasses: Record<DialogSurface, string[]> = {
  default: [
    'border shadow-xl backdrop-blur-md',
    'border-neutral-100/80 bg-white/95 text-neutral-900',
    'dark:border-neutral-800/60 dark:bg-neutral-900/95 dark:text-neutral-100',
  ],
  airy: [
    'border backdrop-blur-2xl',
    'border-white/70 bg-white/92 text-neutral-900 shadow-[0_24px_64px_rgba(15,23,42,0.14)]',
    'dark:border-white/[0.08] dark:bg-neutral-900/84 dark:text-neutral-100 dark:shadow-[0_24px_64px_rgba(0,0,0,0.48)]',
  ],
}
</script>

<template>
  <DialogRoot v-model:open="open">
    <DialogTrigger v-if="$slots.trigger" as-child>
      <slot name="trigger" />
    </DialogTrigger>
    <DialogPortal>
      <DialogOverlay
        :style="props.instantOpen ? { animation: 'none' } : undefined"
        :class="[
          'fixed inset-0 z-[9999]',
          'data-[state=closed]:pointer-events-none data-[state=closed]:animate-fadeOut data-[state=open]:animate-fadeIn motion-reduce:animate-none',
          props.overlayDim ? 'bg-black/45' : '',
          props.overlayBlur ? 'backdrop-blur-sm' : '',
        ]"
      />
      <!--
        Keep comments out of `DialogContent`. Its presence needs `AnimatedContent` as the only child to see the exit
        animation, and it mounts the content on open and unmounts it after that animation.
        The inner wrapper of `AnimatedContent` carries the column, so the content can fill the dialog and scroll inside it.
        UnoCSS reads `_` in an arbitrary variant as a space, and `\_` keeps the underscore. A JavaScript string drops that
        backslash, so these selectors stay in the static `class`.
      -->
      <DialogContent
        as-child
        v-bind="props.description ? {} : { 'aria-describedby': undefined }"
        @close-auto-focus="emit('closeAutoFocus', $event)"
        @open-auto-focus="emit('openAutoFocus', $event)"
      >
        <AnimatedContent
          data-side="bottom"
          :inert="!open"
          :data-testid="props.contentTestId"
          :data-instant="props.instantOpen ? '' : undefined"
          :style="props.instantOpen ? { animation: 'none' } : undefined"
          class="[&>.animated-content\_\_inner]:min-h-0 [&>.animated-content\_\_inner]:flex [&>.animated-content\_\_inner]:flex-1 [&>.animated-content\_\_inner]:flex-col [&[data-instant]>.animated-content\_\_inner]:animate-none!"
          :class="[
            'fixed left-1/2 top-1/2 z-[9999] [translate:-50%_-50%]',
            'max-h-[calc(100dvh-2rem)] flex flex-col overflow-hidden rounded-2xl outline-none',
            props.instantOpen ? 'animate-none!' : undefined,
            surfaceClasses[props.surface],
            sizeClasses[props.size],
            props.padding ? 'p-6' : 'p-0',
            props.contentClass,
          ]"
          @focusin="rememberFocus"
          @vue:unmounted="forgetFocus"
        >
          <VisuallyHidden v-if="props.hideTitle">
            <DialogTitle>{{ props.title }}</DialogTitle>
          </VisuallyHidden>
          <DialogTitle v-else :class="['mb-4 text-lg font-semibold tracking-tight text-neutral-900 dark:text-neutral-50']">
            {{ props.title }}
          </DialogTitle>
          <VisuallyHidden v-if="props.description">
            <DialogDescription>{{ props.description }}</DialogDescription>
          </VisuallyHidden>
          <slot />
        </AnimatedContent>
      </DialogContent>
    </DialogPortal>
  </DialogRoot>
</template>
