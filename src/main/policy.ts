/** Protocols handed to the system to open without asking. */
const EXTERNAL_PROTOCOLS = new Set(['http:', 'https:', 'mailto:'])

/** Schemes never handed to the system: files, scripts, the browser itself, and handlers known to run code. */
const REFUSED_SCHEMES = new Set([
  'file',
  'javascript',
  'vbscript',
  'data',
  'blob',
  'filesystem',
  'about',
  'view-source',
  'chrome',
  'chrome-extension',
  'devtools',
  'ms-msdt',
  'search-ms',
  'search',
  'ms-officecmd',
  'ms-excel',
  'ms-word',
  'ms-powerpoint',
  'ms-access',
  'ms-visio',
  'ms-project',
  'ms-publisher',
  'ms-spd',
  'ms-infopath',
  'ms-appinstaller',
  'microsoft-edge',
  'hcp',
  'its',
  'ms-its',
  'mk',
  'ms-help',
  'shell',
  'jar',
  'mhtml'
])

/** A protocol of an application, of two characters at least so that a drive letter (`C:\`) never passes for one. */
const APPLICATION_PROTOCOL = /^[a-z][a-z0-9+.-]+:$/

/** How a link a page opens leaves the application. */
export type ExternalHandling = 'open' | 'ask' | 'refuse'

/** Permissions granted to the pages of known devtools, every other permission being refused. */
const DEVTOOL_PERMISSIONS = new Set(['notifications', 'clipboard-read', 'clipboard-sanitized-write'])

/**
 * Gives the origin of a URL.
 * @param url The URL.
 * @returns The origin, null when the URL does not parse or has none.
 */
export function originOf (url: string): string | null {
  try {
    const origin = new URL(url).origin
    return origin === 'null' ? null : origin
  } catch {
    return null
  }
}

/**
 * Tells where a page stands in an interface opened from an address, so that the same page can be opened from another
 * address of the interface.
 * @param url The address of the page.
 * @param address The address the interface was opened from.
 * @returns The path and query of the page, without its fragment so that opening it always loads a new document; an
 * empty string when the page is the address itself, null when the page is not a web page on the origin of the address.
 */
export function pageOf (url: string, address: string): string | null {
  const origin = originOf(url)
  if (origin === null || origin !== originOf(address)) {
    return null
  }
  const page = new URL(url)
  if (page.protocol !== 'http:' && page.protocol !== 'https:') {
    return null
  }
  page.hash = ''
  return page.href === new URL(address).href ? '' : `${page.pathname}${page.search}`
}

/**
 * Gives the address of a page on an address of the interface.
 * @param address The address of the interface.
 * @param page Where the page stands, as `pageOf` gives it: an empty string for the address itself.
 * @returns The address of the page on the origin of the address, the address itself when the page would leave that
 * origin.
 */
export function pageAddress (address: string, page: string): string {
  const origin = originOf(address)
  if (page === '' || origin === null) {
    return address
  }
  const url = `${origin}${page}`
  return originOf(url) === origin ? url : address
}

/**
 * Tells how a link leaves the application: web and mail links open, links of other applications open once the person
 * agrees, links to files, scripts, the browser itself or handlers known to run code never.
 * @param url The link.
 * @returns How the link is handled.
 */
export function externalHandling (url: string): ExternalHandling {
  let protocol: string
  try {
    protocol = new URL(url).protocol.toLowerCase()
  } catch {
    return 'refuse'
  }
  if (EXTERNAL_PROTOCOLS.has(protocol)) {
    return 'open'
  }
  return REFUSED_SCHEMES.has(protocol.slice(0, -1)) || !APPLICATION_PROTOCOL.test(protocol) ? 'refuse' : 'ask'
}

/**
 * Tells whether a link may be handed to the system without asking.
 * @param url The link.
 * @returns True for http, https and mailto links.
 */
export function isExternalAllowed (url: string): boolean {
  return externalHandling(url) === 'open'
}

/**
 * Creates a limit of how often something happens.
 * @param max Most times in a window of time.
 * @param windowMs The window of time.
 * @param now Gives the time, epoch milliseconds.
 * @returns Tells whether one more time is allowed now, counting it when it is.
 */
export function rateLimit (max: number, windowMs: number, now: () => number = Date.now): () => boolean {
  const times: number[] = []
  /**
   * Counts one more time when the limit allows it.
   * @returns True when allowed.
   */
  return () => {
    const time = now()
    while (times.length && times[0]! <= time - windowMs) {
      times.shift()
    }
    if (times.length >= max) {
      return false
    }
    times.push(time)
    return true
  }
}

/** Largest number of waiting actions a devtool page may publish. */
export const MAX_WAITING = 999_999

/**
 * Reads the number of waiting actions a devtool page publishes as its application badge.
 * @param value The value the page sent.
 * @returns The number, null for anything but a whole number from 0 to `MAX_WAITING`.
 */
export function waitingCountOf (value: unknown): number | null {
  return Number.isSafeInteger(value) && (value as number) >= 0 && (value as number) <= MAX_WAITING ? value as number : null
}

/**
 * Tells whether a tab waits for more actions than before.
 * @param before The number of waiting actions of each tab before, by tab key.
 * @param tabs The tabs now, with their number of waiting actions.
 * @returns True when one of them waits for more than before, a tab not there before counting from 0.
 */
export function waitingGrew (before: ReadonlyMap<string, number>, tabs: readonly { key: string, waiting: number }[]): boolean {
  return tabs.some(tab => tab.waiting > (before.get(tab.key) ?? 0))
}

/**
 * Tells whether the application badge must be set to the total of the waiting actions: always for a total of 0, as a
 * badge showing a mark without a number reads as 0, else when it shows another number.
 * @param total The total of the waiting actions.
 * @param shown The number the application badge shows.
 * @returns True when the badge must be set.
 */
export function badgeNeedsSetting (total: number, shown: number): boolean {
  return total === 0 || shown !== total
}

/**
 * Tells whether a devtool page gets a permission.
 * @param permission The permission.
 * @param origin The origin of the frame asking.
 * @param embeddingOrigin The origin of the page embedding that frame, when it is a cross-origin frame.
 * @param devtoolOrigins The origins of the known devtools.
 * @returns True for notifications and clipboard asked by a known devtool from its own page.
 */
export function isPermissionGranted (permission: string, origin: string | null, embeddingOrigin: string | null, devtoolOrigins: ReadonlySet<string>): boolean {
  return DEVTOOL_PERMISSIONS.has(permission) && origin !== null && devtoolOrigins.has(origin) && (embeddingOrigin === null || devtoolOrigins.has(embeddingOrigin))
}
