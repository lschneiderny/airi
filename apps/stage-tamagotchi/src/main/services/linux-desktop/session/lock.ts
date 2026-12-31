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

/** One search for a source, with the subscription that it made. After its end, nothing that it still hears counts. */
class Search {
  ended = false
  /** Counts pushes and reads: a read counts only when nothing newer came since it began. */
  revision = 0
  /** The read that began last. It resolves once its answer counted, or came too late to count. */
  newest: Promise<void> | undefined
  unsubscribe: (() => void) | undefined

  end(): void {
    this.ended = true
    this.unsubscribe?.()
    this.unsubscribe = undefined
  }
}

/** Buses belong to the bridge; this source owns only its subscriptions. */
export class LockSource {
  private state: boolean | null = null
  private source: Source = null
  private current = new Search()
  /** Reads a returning logind while ScreenSaver, the current source, goes on telling the state. */
  private probe: Search | undefined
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
    this.current = new Search()
    this.starting = this.connect(this.current)
    // One bus can carry both services, and its end is then the end of both.
    this.watchers.push(sessionBus.onFailure(() => this.reconnect('screensaver')))
    if (systemBus)
      this.watchers.push(systemBus.onFailure(() => this.reconnect('logind')))
    return this.starting
  }

  stop(): void {
    this.probe?.end()
    this.current.end()
    for (const unsubscribe of this.watchers)
      unsubscribe()
    this.watchers.length = 0
    this.starting = undefined
    this.verify(null)
  }

  /**
   * Looks for a source again after a change of `changed`. A verified logind reading outlives a change of ScreenSaver. A
   * verified ScreenSaver reading outlives a change of logind too, until logind is verified in its place.
   */
  private reconnect(changed: Exclude<Source, null>): void {
    if (!this.starting || (this.source === 'logind' && changed === 'screensaver'))
      return
    this.probe?.end()
    this.probe = undefined
    if (this.source === 'screensaver' && changed === 'logind') {
      this.probe = new Search()
      this.starting = this.connect(this.probe).then(() => this.source)
      return
    }
    this.current.end()
    this.verify(null)
    this.current = new Search()
    this.starting = this.connect(this.current)
  }

  private async connect(search: Search): Promise<Source> {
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
    if (search.ended)
      return null
    if (systemBus && typeof path === 'string' && /^\/(?:\w+\/)*\w+$/.test(path)) {
      const read = () => systemBus.getProperty<unknown>(login, path, loginSession, 'LockedHint')
      search.unsubscribe = systemBus.onSignal({ sender: login, path, interface: properties, member: 'PropertiesChanged' }, ([iface, changed, invalidated]) => {
        if (iface !== loginSession || search.ended)
          return
        if (typeof changed === 'object' && changed !== null && 'LockedHint' in changed) {
          const state = lockState(changed.LockedHint)
          if (state !== null) {
            // Preserve each push; a later read may already see the final state.
            search.revision++
            if (this.source === 'logind')
              this.update(state)
            else
              void this.refresh(read, search, 'logind')
          }
        }
        else if (Array.isArray(invalidated) && invalidated.includes('LockedHint')) {
          void this.refresh(read, search, 'logind')
        }
      })
      await this.firstRead(read, search, 'logind')
      if (search.ended)
        return null
      if (this.source === 'logind')
        return 'logind'
    }
    // A logind read still on its way must not verify logind any longer.
    search.end()
    // A probe is only for logind.
    if (search !== this.current)
      return null

    const fallback = this.current = new Search()
    if (await this.read(() => sessionBus.getNameOwner(screenSaver)) === null || fallback.ended)
      return null
    const read = () => sessionBus.call<unknown>({
      destination: screenSaver,
      path: screenSaverPath,
      interface: screenSaver,
      member: 'GetActive',
    })
    fallback.unsubscribe = sessionBus.onSignal({ sender: screenSaver, path: screenSaverPath, interface: screenSaver, member: 'ActiveChanged' }, ([value]) => {
      if (fallback.ended)
        return
      // An in-flight initial snapshot must not overwrite a newer push.
      fallback.revision++
      const state = lockState(value)
      if (this.source !== 'screensaver')
        void this.refresh(read, fallback, 'screensaver')
      else if (state !== null)
        this.update(state)
    })
    await this.firstRead(read, fallback, 'screensaver')
    if (fallback.ended)
      return null
    if (this.source === 'screensaver')
      return 'screensaver'
    fallback.end()
    return null
  }

  /** Only the newest read decides. All reads that begin after the first one share one more bounded wait. */
  private async firstRead(read: () => Promise<unknown>, search: Search, source: Exclude<Source, null>): Promise<void> {
    await this.refresh(read, search, source)
    await this.read(async () => {
      let awaited: Promise<void> | undefined
      while (awaited !== search.newest) {
        awaited = search.newest
        await awaited
      }
    })
  }

  private refresh(read: () => Promise<unknown>, search: Search, source: Exclude<Source, null>): Promise<void> {
    search.newest = this.readState(read, search, source)
    return search.newest
  }

  private async readState(read: () => Promise<unknown>, search: Search, source: Exclude<Source, null>): Promise<void> {
    const revision = ++search.revision
    const known = this.current.revision
    const state = lockState(await this.read(read))
    if (search.ended || revision !== search.revision)
      return
    if (search !== this.current) {
      if (state === null)
        return
      // ScreenSaver told something newer than this answer. The retry is not awaited here, so that `firstRead` bounds it.
      if (known !== this.current.revision) {
        void this.refresh(read, search, source)
        return
      }
      this.current.end()
      this.current = search
      this.probe = undefined
    }
    const isBaseline = source !== this.source
    this.verify(state === null ? null : source)
    this.update(state, isBaseline)
  }

  private verify(source: Source): void {
    if (source === null)
      this.change(null)
    if (source === this.source)
      return
    this.source = source
    this.options.onSource?.(source)
  }

  private update(state: boolean | null, isBaseline = false): void {
    if (state !== null)
      this.change(state, isBaseline)
  }

  private change(state: boolean | null, isBaseline = false): void {
    const previous = this.state
    if (state === previous)
      return
    this.state = state
    this.options.onState?.(state)
    // The first sample of a source establishes a baseline; only its changes are events.
    if (!isBaseline && previous !== null && state !== null)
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
