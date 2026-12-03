import { EventEmitter } from 'node:events'
import type { Host, HostSource, ListedInstance } from './hosts'
import { fetchIcon, probeIdentity } from './identity'
import { type DevtoolAnswer, type DevtoolInstance, isSameDevtool } from './instances'

/** Interval between full rounds of discovery. */
export const DISCOVERY_INTERVAL_MS = 5000

/** Consecutive failed full rounds after which a devtool is dropped. */
export const FAILURES_BEFORE_REMOVAL = 2

/** Wait after a change of an instances folder before reading it. */
const WATCH_DEBOUNCE_MS = 150

/** A devtool found by discovery. */
export interface TrackedDevtool {
  /** `<host>|<name>|<serverPort>`: the same across restarts of the devtool. */
  key: string
  host: Host
  instance: DevtoolInstance
  /** The process group of its process, null when unknown. */
  group: number | null
  /** Whether the last round validated it. */
  reachable: boolean
  /** Consecutive full rounds that did not validate it. */
  failures: number
  /** Its icon as a data URL, null until fetched or when it has none. */
  icon: string | null
  /** The generation whose icon was asked for, so that it is asked for once per process. */
  iconAsked: number | null
  /** Changes each time its process changes, or its process starts again under the same pid. */
  generation: number
}

/** What discovery uses to validate devtools, replaced in tests. */
export interface DiscoveryOptions {
  sources: HostSource[]
  intervalMs?: number
  probe?: (port: number) => Promise<DevtoolAnswer | null>
  icon?: (port: number) => Promise<string | null>
  /** Tells whether a devtool that failed its validations is kept, such as one whose launcher is restarting it. */
  keep?: (devtool: TrackedDevtool) => boolean
}

/**
 * Gives the key of a devtool.
 * @param hostId The host.
 * @param instance The devtool.
 * @returns `<host>|<name>|<serverPort>`.
 */
export function devtoolKey (hostId: string, instance: DevtoolInstance): string {
  return `${hostId}|${instance.name}|${instance.serverPort}`
}

/**
 * Finds the running devtools of every host: a devtool listed in an instance file counts once its server answers
 * its identity with the same pid and start time, and is dropped after failing that many full rounds in a row.
 */
export class Discovery extends EventEmitter<{ change: [], round: [] }> {
  private readonly _options: Required<Omit<DiscoveryOptions, 'keep'>> & Pick<DiscoveryOptions, 'keep'>

  private readonly _devtools = new Map<string, TrackedDevtool>()

  private _timer: NodeJS.Timeout | null = null

  private _debounce: NodeJS.Timeout | null = null

  private _running: Promise<void> | null = null

  private _pending: { full: boolean } | null = null

  private _disposed = false

  /**
   * Prepares discovery.
   * @param options The hosts and how to validate devtools.
   */
  constructor (options: DiscoveryOptions) {
    super()
    this._options = {
      intervalMs: DISCOVERY_INTERVAL_MS,
      probe: port => probeIdentity(port),
      icon: port => fetchIcon(port),
      ...options
    }
  }

  /**
   * Runs a full round now, then every interval.
   */
  start (): void {
    void this.run(true)
    this._timer = setInterval(() => void this.run(true), this._options.intervalMs)
  }

  /**
   * Runs a quick round soon, as when an instances folder changes: it adds and updates devtools but counts no failure.
   */
  trigger (): void {
    if (this._debounce) {
      clearTimeout(this._debounce)
    }
    this._debounce = setTimeout(() => {
      this._debounce = null
      void this.run(false)
    }, WATCH_DEBOUNCE_MS)
  }

  /**
   * Stops discovery.
   */
  dispose (): void {
    this._disposed = true
    if (this._timer) {
      clearInterval(this._timer)
    }
    if (this._debounce) {
      clearTimeout(this._debounce)
    }
    for (const source of this._options.sources) {
      source.dispose()
    }
  }

  /**
   * Lists the devtools found.
   * @returns The devtools, in the order they were found.
   */
  list (): TrackedDevtool[] {
    return [...this._devtools.values()]
  }

  /**
   * Gives a devtool found.
   * @param key Its key.
   * @returns The devtool, undefined when unknown.
   */
  get (key: string): TrackedDevtool | undefined {
    return this._devtools.get(key)
  }

  /**
   * Runs a round after the one running, if any; rounds asked meanwhile are folded into one, full if any was.
   * @param full Whether the round counts failures.
   * @returns Resolves once the round is done, never rejecting.
   */
  run (full: boolean): Promise<void> {
    if (this._running) {
      this._pending = { full: full || (this._pending?.full ?? false) }
      return this._running
    }
    this._running = (async () => {
      let next: { full: boolean } | null = { full }
      while (next && !this._disposed) {
        this._pending = null
        await this.round(next.full).catch(() => {})
        next = this._pending
      }
    })().finally(() => {
      this._running = null
    })
    return this._running
  }

  /**
   * Lists the hosts and their devtools, validates each one, and updates the devtools found.
   * @param full Whether failures count toward dropping a devtool.
   */
  private async round (full: boolean): Promise<void> {
    const validated = new Map<string, { host: Host, instance: DevtoolInstance, group: number | null }>()
    const unread = new Set<string>()
    const failedSources = new Set<HostSource>()
    await Promise.all(this._options.sources.map(async source => {
      const hosts = await source.hosts().catch(() => null)
      if (!hosts) {
        failedSources.add(source)
        return
      }
      await Promise.all(hosts.map(async host => {
        let listed: ListedInstance[]
        try {
          listed = await host.list()
        } catch {
          unread.add(host.id)
          return
        }
        await Promise.all(listed.map(async ({ instance: listedInstance, group }) => {
          const answer = await this._options.probe(listedInstance.serverPort).catch(() => null)
          if (!answer || !isSameDevtool(answer, listedInstance)) {
            return
          }
          const instance: DevtoolInstance = { ...listedInstance, uiUrl: answer.uiUrl, localUrl: answer.localUrl }
          const key = devtoolKey(host.id, instance)
          const other = validated.get(key)
          if (!other || Date.parse(instance.startedAt) > Date.parse(other.instance.startedAt)) {
            validated.set(key, { host, instance, group })
          }
        }))
      }))
    }))
    if (this._disposed) {
      return
    }

    let changed = false
    const byStart = [...validated].sort(([, left], [, right]) => (Date.parse(left.instance.startedAt) || 0) - (Date.parse(right.instance.startedAt) || 0))
    for (const [key, { host, instance, group: read }] of byStart) {
      const known = this._devtools.get(key)
      if (!known) {
        this._devtools.set(key, { key, host, instance, group: read, reachable: true, failures: 0, icon: null, iconAsked: null, generation: 0 })
        changed = true
        continue
      }
      const sameProcess = known.instance.pid === instance.pid && known.instance.startedAt === instance.startedAt
      const group = read ?? (sameProcess ? known.group : null)
      if (!sameProcess) {
        known.generation++
        known.icon = null
        changed = true
      }
      if (!known.reachable || known.group !== group || JSON.stringify(known.instance) !== JSON.stringify(instance)) {
        changed = true
      }
      known.host = host
      known.instance = instance
      known.group = group
      known.reachable = true
      known.failures = 0
    }

    for (const [key, devtool] of this._devtools) {
      if (validated.has(key) || unread.has(devtool.host.id) || [...failedSources].some(source => source.owns(devtool.host.id))) {
        continue
      }
      if (devtool.reachable) {
        devtool.reachable = false
        changed = true
      }
      if (full) {
        devtool.failures++
      }
      if (devtool.failures >= FAILURES_BEFORE_REMOVAL && !(this._options.keep?.(devtool) ?? false)) {
        this._devtools.delete(key)
        changed = true
      }
    }

    changed = (await this.fetchIcons()) || changed
    if (changed) {
      this.emit('change')
    }
    this.emit('round')
  }

  /**
   * Fetches the icons of the reachable devtools not asked yet for their current process.
   * @returns True when an icon was fetched.
   */
  private async fetchIcons (): Promise<boolean> {
    const missing = this.list().filter(devtool => devtool.reachable && devtool.iconAsked !== devtool.generation)
    const icons = await Promise.all(missing.map(async devtool => {
      const generation = devtool.generation
      devtool.iconAsked = generation
      const icon = await this._options.icon(devtool.instance.serverPort).catch(() => null)
      if (icon && devtool.generation === generation && this._devtools.get(devtool.key) === devtool) {
        devtool.icon = icon
        return true
      }
      return false
    }))
    return icons.some(Boolean)
  }
}
