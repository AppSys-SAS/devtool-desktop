import { type BrowserWindow, type Session, type WebContents, shell } from 'electron'
import { externalHandling, isExternalAllowed, isPermissionGranted, originOf, rateLimit } from './policy'

/** Longest life of a blank window opened by a devtool before it is sent somewhere. */
const BLANK_WINDOW_MS = 60_000

/** Most links a devtool page hands to the system in a window of time. */
const EXTERNAL_LINKS_MAX = 5

/** The window of time of `EXTERNAL_LINKS_MAX`. */
const EXTERNAL_LINKS_WINDOW_MS = 10_000

/**
 * Opens a link with the application the system registered for it, when its protocol is allowed.
 * @param url The link.
 */
export function openExternal (url: string): void {
  if (isExternalAllowed(url)) {
    shell.openExternal(url).catch(() => {})
  }
}

/**
 * Refuses every permission to the pages of a session.
 * @param session The session.
 */
export function denyPermissions (session: Session): void {
  session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
  session.setPermissionCheckHandler(() => false)
}

/**
 * Grants notifications and the clipboard to the pages of known devtools, and refuses every other permission.
 * @param session The session of the devtool pages.
 * @param devtoolOrigins Gives the origins of the known devtools.
 */
export function grantDevtoolPermissions (session: Session, devtoolOrigins: () => ReadonlySet<string>): void {
  session.setPermissionRequestHandler((contents, permission, callback, details) => {
    const origin = originOf(details.requestingUrl || contents.getURL())
    const embedding = details.isMainFrame ? null : originOf(contents.getURL())
    callback(isPermissionGranted(permission, origin, embedding, devtoolOrigins()))
  })
  session.setPermissionCheckHandler((_contents, permission, requestingOrigin, details) => {
    const embedding = details.embeddingOrigin ? originOf(details.embeddingOrigin) : null
    return isPermissionGranted(permission, originOf(requestingOrigin), embedding, devtoolOrigins())
  })
}

/**
 * Keeps the window's own interface on its page: navigations are refused and links open in the system.
 * @param contents The interface.
 */
export function guardAppContents (contents: WebContents): void {
  contents.setWindowOpenHandler(({ url }) => {
    openExternal(url)
    return { action: 'deny' }
  })
  contents.on('will-navigate', event => {
    event.preventDefault()
    openExternal(event.url)
  })
  contents.on('will-attach-webview', event => event.preventDefault())
}

/**
 * Closes a window unless already closed.
 * @param window The window.
 */
function closeWindow (window: BrowserWindow): void {
  if (!window.isDestroyed()) {
    window.close()
  }
}

/**
 * Sends a blank window opened by a devtool to the system once the devtool gives it an address, then closes it. The
 * window navigates nowhere itself: neither to its address, nor in frames.
 * @param window The hidden window.
 * @param open Hands a link to the system.
 */
function forwardBlankWindow (window: BrowserWindow, open: (url: string) => void): void {
  const contents = window.webContents
  const timer = setTimeout(() => closeWindow(window), BLANK_WINDOW_MS)
  window.once('closed', () => clearTimeout(timer))
  contents.setWindowOpenHandler(() => ({ action: 'deny' }))
  contents.on('will-attach-webview', event => event.preventDefault())
  contents.on('will-frame-navigate', event => {
    if (!event.isMainFrame) {
      event.preventDefault()
    }
  })
  /**
   * Hands the address given to the window to the system instead of loading it.
   * @param event The navigation.
   */
  const forward = (event: Electron.Event<{ url: string, isMainFrame: boolean }>): void => {
    if (!event.isMainFrame) {
      return
    }
    event.preventDefault()
    open(event.url)
    closeWindow(window)
  }
  contents.on('will-navigate', forward)
  contents.on('will-redirect', forward)
}

/**
 * Keeps a devtool page on its devtool: links and navigations of the page to another origin open in the system, at
 * most a few in a row, links of other applications, from the page, its frames or its popups, through
 * `openApplicationLink`, a blank window the devtool fills later is forwarded the same way, one at a time, and webviews
 * are refused. Frames of the page may show other sites, as the integrations of a devtool do.
 * @param contents The devtool page.
 * @param devtoolOrigins Gives the origins of the devtool: those of its interface addresses and of its server.
 * @param openApplicationLink Opens a link of another application once the person agrees, told whether the main frame
 * of the page opened it itself.
 * @param pageShown Tells whether the page shows a devtool page; until then, a navigation to another origin, such as a
 * redirect of the interface address, is refused without being handed to the system.
 */
export function guardDevtoolContents (contents: WebContents, devtoolOrigins: () => ReadonlySet<string>, openApplicationLink: (url: string, fromPage: boolean) => void, pageShown: () => boolean = () => true): void {
  let blank: BrowserWindow | null = null
  const allowed = rateLimit(EXTERNAL_LINKS_MAX, EXTERNAL_LINKS_WINDOW_MS)
  /**
   * Hands a link to the system, or to the person for the link of another application, unless the page already handed
   * too many.
   * @param url The link.
   * @param fromPage Whether the main frame of the page opened it itself, rather than a frame or a popup.
   */
  const open = (url: string, fromPage = false): void => {
    const handling = externalHandling(url)
    if (handling === 'refuse' || !allowed()) {
      return
    }
    if (handling === 'open') {
      openExternal(url)
    } else {
      openApplicationLink(url, fromPage)
    }
  }
  contents.setWindowOpenHandler(({ url }) => {
    if (url === 'about:blank' || url === '') {
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          show: false,
          webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false }
        }
      }
    }
    open(url)
    return { action: 'deny' }
  })
  contents.on('did-create-window', window => {
    if (blank) {
      closeWindow(blank)
    }
    blank = window
    window.once('closed', () => {
      if (blank === window) {
        blank = null
      }
    })
    forwardBlankWindow(window, open)
  })
  /**
   * Hands a navigation of the page to another origin to the system instead of loading it.
   * @param event The navigation.
   */
  const keepOnDevtool = (event: Electron.Event<{ url: string, isMainFrame: boolean, initiator?: Electron.WebFrameMain | null }>): void => {
    const origin = originOf(event.url)
    if (event.isMainFrame && (origin === null || !devtoolOrigins().has(origin))) {
      event.preventDefault()
      if (pageShown()) {
        open(event.url, event.initiator === contents.mainFrame)
      }
    }
  }
  contents.on('will-navigate', keepOnDevtool)
  contents.on('will-redirect', keepOnDevtool)
  contents.on('will-frame-navigate', event => {
    if (!event.isMainFrame && externalHandling(event.url) === 'ask') {
      event.preventDefault()
      open(event.url)
    }
  })
  contents.on('will-attach-webview', event => event.preventDefault())
}
