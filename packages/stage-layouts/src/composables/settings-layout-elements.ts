import type { InjectionKey } from 'vue'

/** The fixed parts of the shared settings layout that an app can look at. The page inside is not among them. */
export interface SettingsLayoutElements {
  /** The box that scrolls the settings page. */
  scrollArea: HTMLElement | null
  header: HTMLElement | null
}

/**
 * Hands the elements of the settings layout to the app that renders it, for example to measure them.
 *
 * The app provides a function, and the layout calls it once in its own setup. The function can therefore use lifecycle
 * hooks and `useRoute()` of the layout. `elements` reads the elements of now. Without a provider, nothing happens.
 */
export const settingsLayoutElementsKey: InjectionKey<(elements: () => SettingsLayoutElements) => void> = Symbol('@proj-airi/stage-layouts/settings-layout-elements')
