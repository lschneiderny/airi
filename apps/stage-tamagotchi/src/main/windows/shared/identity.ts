import type { WindowRole } from '../../../shared/window-history/recording'

export interface WindowIdentity {
  /** Counts from 1 in each app session. It is not Electron's window id, and a window that opens again gets a new one. */
  readonly id: number
  readonly role: WindowRole
}

const identities = new WeakMap<object, WindowIdentity>()
const registrationListeners = new Set<(window: object) => void>()
let nextId = 1

/**
 * Names what `window` is for, as one of the fixed roles of window history.
 *
 * Call it in the statement after the constructor, also while nothing records: a recording that starts later, or a
 * marker, can describe only the windows that have a role. It keeps no reference that would hold a closed window.
 * Never derive the role from a URL, a title, or an id, because those can hold private content.
 */
export function registerWindowRole(window: object, role: Exclude<WindowRole, 'unknown'>): void {
  identities.set(window, { id: identities.get(window)?.id ?? nextId++, role })
  for (const listener of registrationListeners)
    listener(window)
}

/** The identity of `window`. A window that no constructor registered is `unknown`, and keeps its number if a role follows. */
export function windowIdentityOf(window: object): WindowIdentity {
  let identity = identities.get(window)
  if (!identity) {
    identity = { id: nextId++, role: 'unknown' }
    identities.set(window, identity)
  }
  return identity
}

/** Whether a window of this app session has or had the number `id`. */
export function isKnownWindowId(id: number): boolean {
  return id < nextId
}

/** Runs `listener` after each registration, and returns the function that stops it. */
export function onWindowRoleRegistered(listener: (window: object) => void): () => void {
  registrationListeners.add(listener)
  return () => {
    registrationListeners.delete(listener)
  }
}
