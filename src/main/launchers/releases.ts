import { MIN_NODE_MAJOR, majorOf, newestFirst } from '../../shared/devtool'
import { DEVTOOL_PACKAGE, NODE_RELEASE, VERSION } from './config'

/** Address of the metadata of the package of the devtool on the npm registry. */
export const REGISTRY_URL = `https://registry.npmjs.org/${DEVTOOL_PACKAGE.replace('/', '%2F')}`

/** Address of the list of the releases of Node.js. */
export const NODE_INDEX_URL = 'https://nodejs.org/dist/index.json'

/** Longest wait for a list of releases. */
const READ_TIMEOUT_MS = 10_000

/** How long a list of releases read is kept. */
const CACHE_MS = 5 * 60_000

/** How long a failure to read a list of releases is given again instead of reading it. */
const FAILURE_CACHE_MS = 30_000

/** Reads an address, as `fetch` does. */
export type Fetcher = (url: string, init: RequestInit) => Promise<Response>

/** A line of Node.js releases that a launcher can run on. */
export interface NodeLine {
  major: number
  /** Its newest release, such as `v24.23.0`. */
  latest: string
}

/**
 * Lists the versions of the package of the devtool that a launcher offers, from its metadata on the npm registry.
 * @param document The metadata, as the registry gives it.
 * @returns The releases that are not deprecated, newest first.
 * @throws When the metadata has no versions.
 */
export function publishedVersions (document: unknown): string[] {
  const versions = typeof document === 'object' && document !== null ? (document as { versions?: unknown }).versions : null
  if (typeof versions !== 'object' || versions === null || Array.isArray(versions)) {
    throw new Error('the npm registry gave no versions')
  }
  return Object.entries(versions as Record<string, unknown>)
    .filter(([version, metadata]) => VERSION.test(version) && !version.includes('-') && !(typeof metadata === 'object' && metadata !== null && 'deprecated' in metadata))
    .map(([version]) => version)
    .sort(newestFirst)
}

/**
 * Lists the long-term support lines of Node.js that the devtool runs on, from the list of releases of Node.js.
 * @param document The list, as nodejs.org gives it.
 * @returns Each line from the oldest major supported with its newest release, newest line first.
 * @throws When the document is not a list of releases.
 */
export function nodeLines (document: unknown): NodeLine[] {
  if (!Array.isArray(document)) {
    throw new Error('nodejs.org gave no releases')
  }
  const lines = new Map<number, string>()
  for (const release of document as unknown[]) {
    const { version, lts } = typeof release === 'object' && release !== null ? release as { version?: unknown, lts?: unknown } : {}
    if (typeof version !== 'string' || !NODE_RELEASE.test(version) || !lts) {
      continue
    }
    const major = majorOf(version)
    const latest = lines.get(major)
    if (major >= MIN_NODE_MAJOR && (latest === undefined || newestFirst(version, latest) < 0)) {
      lines.set(major, version)
    }
  }
  return [...lines].map(([major, latest]) => ({ major, latest })).sort((a, b) => b.major - a.major)
}

/**
 * A list read from an address, read again once kept for a while; a read in progress is shared, and a failure is given
 * again for a short while, so that a machine offline does not wait for each read.
 */
export class RemoteList<T> {
  private readonly _fetch: Fetcher

  private readonly _url: string

  private readonly _accept: string

  private readonly _parse: (document: unknown) => T[]

  private readonly _now: () => number

  private _cached: { items: T[], at: number } | null = null

  private _failure: { error: Error, at: number } | null = null

  private _reading: Promise<T[]> | null = null

  /**
   * Prepares the reads of a list.
   * @param fetcher Reads an address.
   * @param url The address of the JSON document holding the list.
   * @param accept The media type asked for.
   * @param parse Reads the list from the document, throwing when it holds none.
   * @param now Gives the time, epoch milliseconds.
   */
  constructor (fetcher: Fetcher, url: string, accept: string, parse: (document: unknown) => T[], now: () => number = Date.now) {
    this._fetch = fetcher
    this._url = url
    this._accept = accept
    this._parse = parse
    this._now = now
  }

  /**
   * Gives the list, read at most once per period, or the failure of a read that failed a moment ago.
   * @returns The items.
   * @throws When the address cannot be read or holds no list.
   */
  items (): Promise<T[]> {
    if (this._cached && this._now() - this._cached.at < CACHE_MS) {
      return Promise.resolve(this._cached.items)
    }
    if (this._failure && this._now() - this._failure.at < FAILURE_CACHE_MS) {
      return Promise.reject(this._failure.error)
    }
    this._reading ??= this.read().then(items => {
      this._cached = { items, at: this._now() }
      this._failure = null
      return items
    }, (error: unknown) => {
      const failure = error instanceof Error ? error : new Error(String(error))
      this._failure = { error: failure, at: this._now() }
      throw failure
    }).finally(() => {
      this._reading = null
    })
    return this._reading
  }

  /**
   * Reads the list from its address.
   * @returns The items.
   * @throws When the address cannot be read or answers something else.
   */
  private async read (): Promise<T[]> {
    const host = new URL(this._url).host
    let response: Response
    try {
      response = await this._fetch(this._url, { headers: { accept: this._accept }, signal: AbortSignal.timeout(READ_TIMEOUT_MS) })
    } catch (error) {
      throw new Error(`${host} could not be reached: ${error instanceof Error ? error.message : String(error)}`, { cause: error })
    }
    if (!response.ok) {
      throw new Error(`${host} answered ${response.status}`)
    }
    return this._parse(await response.json().catch(() => null))
  }
}

/** The releases a devtool launcher can run: the versions of the devtool and the lines of Node.js. */
export class Releases {
  readonly devtool: RemoteList<string>

  readonly node: RemoteList<NodeLine>

  /**
   * Reads the releases with a fetch function.
   * @param fetcher Reads an address.
   * @param now Gives the time, epoch milliseconds.
   */
  constructor (fetcher: Fetcher, now: () => number = Date.now) {
    this.devtool = new RemoteList(fetcher, REGISTRY_URL, 'application/vnd.npm.install-v1+json', publishedVersions, now)
    this.node = new RemoteList(fetcher, NODE_INDEX_URL, 'application/json', nodeLines, now)
  }

  /**
   * Gives the newest release of a line of Node.js, for an install.
   * @param major The line.
   * @returns The release, null when the releases cannot be read or the line has none.
   */
  async nodeRelease (major: number): Promise<string | null> {
    try {
      return (await this.node.items()).find(line => line.major === major)?.latest ?? null
    } catch {
      return null
    }
  }
}
