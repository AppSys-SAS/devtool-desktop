/** Protocols handed to the system to open, any other link being refused. */
const EXTERNAL_PROTOCOLS = new Set(['http:', 'https:', 'mailto:'])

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
 * Tells whether a link may be handed to the system.
 * @param url The link.
 * @returns True for http, https and mailto links.
 */
export function isExternalAllowed (url: string): boolean {
  try {
    return EXTERNAL_PROTOCOLS.has(new URL(url).protocol)
  } catch {
    return false
  }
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
