# @proj-airi/electron-eventa

Shared Eventa contract definitions for Electron IPC across AIRI apps.

## Exports

- `@proj-airi/electron-eventa`: core Electron contracts (`electron`, `electronEvents`, `bounds`, `cursorScreenPoint`, `getHostCapabilities`, `hostCapabilitiesChanged`, etc.)
- `@proj-airi/electron-eventa/electron-updater`: auto-updater contracts and state types

## Host capabilities

`electron.hostCapabilities.get` is an invoke that returns the window's `HostCapabilities` snapshot (type from `@proj-airi/stage-shared/host-capabilities`).
`electronEvents.hostCapabilities.changed` is an event that carries the new snapshot when a runtime failure or verification changes it.

Use them to learn which signals the host supplies. Do not derive host guarantees from `process.platform` in a renderer.

## Cursor readings

`cursorScreenPoint` carries `CursorSample | null`: a point with `sampledAt`, the
`Date.now()` epoch milliseconds when its source read the position. A Linux bridge
reading keeps the compositor's stamp however late its message arrived; a live Electron
reading carries when main first read that position. Compare it with `Date.now()` taken
in a renderer event handler. Null means the host withholds an untrusted reading. An
unchanged reading produces no event; a later bridge reading at the same position does. `electron.screen.getCursorScreenPoint`
returns the same nullable result. Calling `dipToScreenPoint` or `screenToDipPoint` without
a point reads that trusted cursor; supplying a point keeps the native conversion behavior.

Calling `dipToScreenRect` or `screenToDipRect` without a rectangle returns the
window bounds only while the host reports a live window origin, otherwise `null`.
Supplying a rectangle keeps the native conversion behavior.
