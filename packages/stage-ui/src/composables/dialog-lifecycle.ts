import type { InjectionKey, MaybeRefOrGetter } from 'vue'

import { inject, toValue, watch } from 'vue'

/** The dialogs that report when they open and close. The desktop app has a fixed list of them for its window history. */
export type ReportedDialog = 'bug-report' | 'unsaved-changes' | 'delete-confirmation'

/** Hears which kind of dialog is open, and nothing of what it holds. */
export interface DialogLifecycleHost {
  /** Reports that a dialog opened, and returns the function that reports its end. */
  opened: (dialog: ReportedDialog) => () => void
}

/** The desktop app provides it once at the app level. Without a provider, nothing is reported. */
export const dialogLifecycleKey: InjectionKey<DialogLifecycleHost> = Symbol('@proj-airi/stage-ui/dialog-lifecycle')

/** Reads the host, for a dialog that no component draws, such as `confirm`. Call it in a component setup. */
export function useDialogLifecycleHost(): DialogLifecycleHost | undefined {
  return inject(dialogLifecycleKey, undefined)
}

/** Reports the dialog of this component while `open` holds. A component that unmounts closes its dialog. */
export function useDialogLifecycle(dialog: ReportedDialog, open: MaybeRefOrGetter<boolean>): void {
  const host = useDialogLifecycleHost()
  if (!host)
    return

  watch(() => toValue(open), (isOpen, _, onCleanup) => {
    if (isOpen)
      onCleanup(host.opened(dialog))
  }, { immediate: true })
}
