# `@proj-airi/stage-layouts`

The route layouts of the desktop app, and the chrome around its pages: the chat interaction area, the adaptive input, the backgrounds, the chat widgets, and the composables and stores behind them.

## Usage

`src/layouts` holds five layouts: `default`, `home`, `plain`, `settings`, and `stage`. The desktop app's renderer build passes two layout directories to `vite-plugin-vue-layouts` in `apps/stage-tamagotchi/layouts.config.ts`: the app's `src/renderer/layouts` first and this package's `src/layouts` second. The plugin keeps the last file of each name, so each of the five names resolves to this package's file, and the app's own `default.vue`, `settings.vue`, and `stage.vue` never render. No page selects `home` today.

A page selects its layout in its route block. A top-level page without `meta.layout` gets `default`. A page in a folder is a nested route, and it gets a layout of its own only when it names one.

```vue
<route lang="yaml">
meta:
  layout: settings
</route>
```

Every new settings or devtools page needs this block with `layout: settings`, which gives it the settings header and scroll area. A few existing pages keep `plain`, such as the card editor. The router makes a page of every `.vue` file in the pages folders except those in a `components/` folder, so put a component that only one page uses in a `components/` folder beside that page.

An app that needs the elements of the settings layout, for example to measure them, provides `settingsLayoutElementsKey` from `composables/settings-layout-elements`.

Import other code through a subpath in the `exports` of `package.json`. The root entry exports nothing and logs a warning.

```ts
import { useChatInterruption } from '@proj-airi/stage-layouts/composables/use-chat-interruption'
```

## When to use

Use this package for a route layout, or for chrome that wraps pages: the chat input and its actions, the view controls, the backgrounds, and the widgets.

## When not to use

- Put a route page in `@proj-airi/stage-pages`, or in `apps/stage-tamagotchi/src/renderer/pages` when only the desktop app has it.
- Put a reusable feature component, store, or composable in `@proj-airi/stage-ui`, and a primitive control in `@proj-airi/ui`.
- Do not add a layout to `apps/stage-tamagotchi/src/renderer/layouts` under a name that this package uses. This package's file replaces it.
