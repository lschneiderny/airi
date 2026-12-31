import type { DbusTransport } from '../dbus/transport'

import { pid } from 'node:process'

const login = 'org.freedesktop.login1'
const loginSession = `${login}.Session`
const screenSaver = 'org.freedesktop.ScreenSaver'
const screenSaverPath = '/org/freedesktop/ScreenSaver'
const properties = 'org.freedesktop.DBus.Properties'
type Source = 'logind' | 'screensaver' | null

export function lockState(value: unknown): boolean | null {
  return typeof value === 'boolean' ? value : null
}

/** Buses belong to the bridge; this source owns only its subscriptions. */
export class LockSource {
  private state: boolean | null = null
  private source: Source = null
  private generation = 0
  private revision = 0
  private unsubscribe: (() => void) | undefined
  private readonly watchers: (() => void)[] = []
  private starting: Promise<Source> | undefined

  constructor(private readonly options: {
    readonly systemBus: DbusTransport | null
    readonly sessionBus: DbusTransport
    /** A change from one verified state to the other. The first sample of a source is no change. */
    readonly onLock: (locked: boolean) => void
    /** Every change of what is known, with the first sample. `null` when no source tells the state any longer. */
    readonly onState?: (locked: boolean | null) => void
    readonly onSource?: (source: Source) => void
  }) {}

  start(): Promise<Source> {
    if (this.starting)
      return this.starting
    const { systemBus, sessionBus } = this.options
    this.watchers.push(sessionBus.onNameOwnerChanged(screenSaver, () => this.reconnect('screensaver')))
    if (systemBus)
      this.watchers.push(systemBus.onNameOwnerChanged(login, () => this.reconnect('logind')))
    this.starting = this.connect(this.generation)
    // One bus can carry both services, and its end is then the end of both.
    this.watchers.push(sessionBus.onFailure(() => this.reconnect('screensaver')))
    if (systemBus)
      this.watchers.push(systemBus.onFailure(() => this.reconnect('logind')))
    return this.starting
  }

  stop(): void {
    this.generation++
    this.unsubscribe?.()
    this.unsubscribe = undefined
    for (const unsubscribe of this.watchers)
      unsubscribe()
    this.watchers.length = 0
    this.starting = undefined
    this.verify(null)
  }

  /** Looks for a source again after a change of `changed`. A verified reading of the other source stays as it is. */
  private reconnect(changed: Exclude<Source, null>): void {
    if (!this.starting || (this.source !== null && this.source !== changed))
      return
    ++this.generation
    this.unsubscribe?.()
    this.unsubscribe = undefined
    this.verify(null)
    this.starting = this.connect(this.generation)
  }

  private async connect(generation: number): Promise<Source> {
    const { systemBus, sessionBus } = this.options
    const path = await this.read(async () => {
      if (!systemBus || await systemBus.getNameOwner(login) === null)
        return null
      return systemBus.call<unknown>({
        destination: login,
        path: '/org/freedesktop/login1',
        interface: `${login}.Manager`,
        member: 'GetSessionByPID',
        signature: 'u',
        body: [pid],
      })
    })
    if (generation !== this.generation)
      return null
    if (systemBus && typeof path === 'string' && /^\/(?:\w+\/)*\w+$/.test(path)) {
      const read = () => systemBus.getProperty<unknown>(login, path, loginSession, 'LockedHint')
      this.unsubscribe = systemBus.onSignal({ sender: login, path, interface: properties, member: 'PropertiesChanged' }, ([iface, changed, invalidated]) => {
        if (iface !== loginSession || generation !== this.generation)
          return
        if (typeof changed === 'object' && changed !== null && 'LockedHint' in changed) {
          const state = lockState(changed.LockedHint)
          if (state !== null) {
            // Preserve each push; a later read may already see the final state.
            this.revision++
            if (this.source === 'logind')
              this.update(state)
            else
              void this.refresh(read, generation, 'logind')
          }
        }
        else if (Array.isArray(invalidated) && invalidated.includes('LockedHint')) {
          void this.refresh(read, generation, 'logind')
        }
      })
      const state = await this.refresh(read, generation, 'logind')
      if (generation !== this.generation)
        return null
      if (state !== null)
        return 'logind'
      this.unsubscribe()
      this.unsubscribe = undefined
    }

    if (await this.read(() => sessionBus.getNameOwner(screenSaver)) === null || generation !== this.generation)
      return null
    const read = () => sessionBus.call<unknown>({
      destination: screenSaver,
      path: screenSaverPath,
      interface: screenSaver,
      member: 'GetActive',
    })
    this.unsubscribe = sessionBus.onSignal({ sender: screenSaver, path: screenSaverPath, interface: screenSaver, member: 'ActiveChanged' }, ([value]) => {
      // An in-flight initial snapshot must not overwrite a newer push.
      this.revision++
      const state = lockState(value)
      if (generation !== this.generation || state === null)
        return
      if (this.source === 'screensaver')
        this.update(state)
      else
        void this.refresh(read, generation, 'screensaver')
    })
    const state = await this.refresh(read, generation, 'screensaver')
    if (generation !== this.generation)
      return null
    if (state !== null)
      return 'screensaver'
    this.unsubscribe?.()
    this.unsubscribe = undefined
    return null
  }

  private async refresh(read: () => Promise<unknown>, generation: number, source: Exclude<Source, null>): Promise<boolean | null> {
    const revision = ++this.revision
    const state = lockState(await this.read(read))
    if (generation === this.generation && revision === this.revision) {
      this.verify(state === null ? null : source)
      this.update(state)
    }
    return state
  }

  private verify(source: Source): void {
    if (source === null)
      this.change(null)
    if (source === this.source)
      return
    this.source = source
    this.options.onSource?.(source)
  }

  private update(state: boolean | null): void {
    if (state !== null)
      this.change(state)
  }

  private change(state: boolean | null): void {
    const previous = this.state
    if (state === previous)
      return
    this.state = state
    this.options.onState?.(state)
    // The first sample establishes a baseline; only changes are events.
    if (previous !== null && state !== null)
      this.options.onLock(state)
  }

  private async read(read: () => Promise<unknown>): Promise<unknown> {
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      // A service can own its name without ever answering. Bound every probe.
      return await Promise.race([
        read().catch((error: unknown) => {
          if (error instanceof Error)
            return null
          throw error
        }),
        new Promise<null>((resolve) => { timer = setTimeout(resolve, 1000, null) }),
      ])
    }
    finally {
      clearTimeout(timer)
    }
  }
}
