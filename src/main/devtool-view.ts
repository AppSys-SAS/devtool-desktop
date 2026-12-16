import path from 'node:path'
import { type Session, type WebFrameMain, WebContentsView } from 'electron'
import type { TabNavigation } from '../shared/api'
import { BADGE_CHANNEL } from '../shared/devtool-page'
import { parseThemeColor } from './chrome-colors'
import { type AddressCheck, checkAddress, confirmAddress, IDENTITY_PATH, type IdentityAnswer, MAX_IDENTITY_BYTES, PROBE_TIMEOUT_MS, readLimitedText } from './identity'
import { originOf, pageAddress, pageOf, waitingCountOf } from './policy'
import { guardDevtoolContents } from './security'

/** Whether the page of a devtool view is shown. */
export type PageState = 'loading' | 'loaded' | 'failed'

/** Error code of a load replaced by another one, which is not a failure. */
const ABORTED = -3

/** Error code of a host name that does not resolve. */
const NAME_NOT_RESOLVED = -105

/**
 * Explains why the page of a devtool could not be loaded.
 * @param url The address loaded.
 * @param code The network error code, as Chromium numbers it.
 * @param description The name of the error, such as `ERR_CERT_AUTHORITY_INVALID`.
 * @returns The explanation.
 */
export function loadErrorMessage (url: string, code: number, description: string): string {
  const host = URL.canParse(url) ? new URL(url).host : url
  if (code <= -200 && code > -300) {
    return `The certificate of ${host} is not valid for this computer (${description}).`
  }
  if (code === NAME_NOT_RESOLVED) {
    return `${host} does not resolve to an address on this computer (${description}).`
  }
  return `${url} could not be loaded (${description}).`
}

/**
 * Gives the preload script of the devtool pages.
 * @param mainFolder The folder of the built main process.
 * @returns The path of the script.
 */
export function devtoolPreloadPath (mainFolder: string): string {
  return path.join(mainFolder, '..', 'preload', 'devtool-page.cjs')
}

/** First wait before a failed page is opened again, doubled at each failure in a row. */
const RETRY_FIRST_MS = 5000

/** Longest wait before a failed page is opened again. */
const RETRY_MAX_MS = 60_000

/** First wait before a page shown from the address on this machine checks the public address again. */
const RECHECK_FIRST_MS = 5000

/** Longest wait between two checks of the public address of a page shown from the address on this machine. */
const RECHECK_MAX_MS = 30 * 60_000

/** Longest load of a public address opened again by a check, after which the page goes back to this machine. */
const RECOVERY_TIMEOUT_MS = 30_000

/** The addresses of a devtool. */
export interface InterfaceAddresses {
  /** The address opened first: the public address of the devtool's host, or the same as `local`. */
  ui: string
  /** The address on this machine, opened when the first one fails. */
  local: string
  /** The address of its server, whose origin is a devtool origin as well. */
  server: string
}

/**
 * The page of one devtool, kept alive while its tab exists. It opens the public address of the interface first, and
 * its address on this machine when the main frame fails to load the public one before showing a page; it then checks
 * the public address from time to time, and opens it again once it answers the identity of the devtool. An address
 * that answers another identity than the server of the devtool counts as failed before it is loaded. Every address is
 * opened at the page the main frame last showed, so that the page stays where it was across reloads.
 */
export class DevtoolView {
  readonly view: WebContentsView

  private readonly _session: Session

  private _addresses: InterfaceAddresses = { ui: '', local: '', server: '' }

  private _target: 'ui' | 'local' = 'ui'

  /**
   * Where the page last shown in the main frame stands in the interface, an empty string for its address itself; a page
   * answering an HTTP error is not kept.
   */
  private _page = ''

  /** Whether the document shown in the main frame answered without an HTTP error, so that its pages may be kept. */
  private _documentKept = false

  private _attempt = 0

  /** The attempt whose main frame last committed a page that is not an error page. */
  private _committed = 0

  /** The attempt whose main frame last failed. */
  private _failed = 0

  /** Where the main frame was redirected outside the devtool during the current attempt, before showing a page. */
  private _leaving: string | null = null

  private _state: PageState = 'loading'

  private _error: string | null = null

  private _fallback: string | null = null

  private _themeColor: string | null = null

  private _waiting = 0

  /** Failures in a row since the page last loaded or was opened on purpose. */
  private _retries = 0

  /** When the failed page may be opened again, epoch milliseconds. */
  private _retryAt = 0

  /** The attempt whose address is being loaded, whose history starts over once its page has loaded. */
  private _historyReset = 0

  /** When the public address of a page shown from the address on this machine is checked again, epoch milliseconds. */
  private _recheckAt = 0

  /** Wait between two checks of the public address, doubled after each one that does not bring it back. */
  private _recheckDelay = RECHECK_FIRST_MS

  /** Whether a check of the public address is in progress. */
  private _rechecking = false

  /** Counts the resets of the checks of the public address, so that a check begun before one does not reschedule them. */
  private _recheckSchedule = 0

  /** Whether the current load of the public address was started by a check of it, not on purpose. */
  private _fromRecheck = false

  private readonly _onState: () => void

  private readonly _onHistory: () => void

  private readonly _onWaiting: () => void

  /**
   * Creates the view of a devtool, with no Node.js, in the session of the devtool pages. Its preload runs in every
   * frame and only reports the application badge each frame sets.
   * @param session The session of the devtool pages.
   * @param background The color shown before the page paints.
   * @param preload The preload script of the devtool pages.
   * @param onState Called when the page state or its theme color changes.
   * @param onHistory Called when a frame of the page navigates, which may change where its history can go.
   * @param onWaiting Called when the number of waiting actions of the page changes.
   * @param openApplicationLink Opens a link of another application the page opens once the person agrees, told whether
   * the main frame of the page opened it itself.
   */
  constructor (session: Session, background: string, preload: string, onState: () => void, onHistory: () => void, onWaiting: () => void, openApplicationLink: (url: string, fromPage: boolean) => void) {
    this._onState = onState
    this._onHistory = onHistory
    this._onWaiting = onWaiting
    this._session = session
    this.view = new WebContentsView({
      webPreferences: {
        session,
        preload,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        nodeIntegrationInSubFrames: true,
        webSecurity: true,
        spellcheck: false
      }
    })
    this.view.setBackgroundColor(background)
    this.view.setVisible(false)
    const contents = this.view.webContents
    guardDevtoolContents(contents, () => this.origins(), openApplicationLink, () => this._committed === this._attempt)
    contents.on('will-redirect', event => {
      const origin = originOf(event.url)
      if (event.isMainFrame && this._committed !== this._attempt && (origin === null || !this.origins().has(origin))) {
        this._leaving = event.url
      }
    })
    contents.on('did-navigate', (_event, url, httpResponseCode) => {
      this._committed = this._attempt
      this._documentKept = httpResponseCode < 400
      if (this._documentKept) {
        this.remember(url)
      }
      this.setWaiting(0)
      if (this._fromRecheck && this._target === 'ui' && httpResponseCode >= 400) {
        this.fail(this._attempt, url, 0, `HTTP_${httpResponseCode}`, `${url} answered HTTP ${httpResponseCode}.`)
      }
    })
    contents.on('ipc-message', (event, channel, value) => {
      if (channel === BADGE_CHANNEL) {
        this.receiveWaiting(event.senderFrame, value)
      }
    })
    contents.on('did-frame-navigate', () => this._onHistory())
    contents.on('did-navigate-in-page', (_event, url, isMainFrame) => {
      if (isMainFrame && this._documentKept) {
        this.remember(url)
      }
      this._onHistory()
    })
    contents.on('did-finish-load', () => {
      if (this._committed === this._attempt) {
        this.setState('loaded')
      }
    })
    contents.on('did-stop-loading', () => {
      if (this._state === 'loading' && this._committed === this._attempt && !contents.isLoadingMainFrame()) {
        this.setState('loaded')
      }
    })
    contents.on('did-fail-load', (_event, errorCode, description, url, isMainFrame) => {
      if (isMainFrame && errorCode !== ABORTED) {
        this.fail(this._attempt, url || this._addresses[this._target], errorCode, description)
      }
    })
    contents.on('did-change-theme-color', (_event, color) => {
      const themeColor = parseThemeColor(color)
      if (themeColor !== this._themeColor) {
        this._themeColor = themeColor
        this._onState()
      }
    })
    contents.on('render-process-gone', (_event, details) => {
      this.setWaiting(0)
      const url = this._addresses[this._target]
      this.fail(this._attempt, url, 0, details.reason, `The page of ${url} stopped (${details.reason}).`)
    })
  }

  /**
   * Gives the addresses the view opens.
   * @returns The addresses last loaded.
   */
  get addresses (): InterfaceAddresses {
    return this._addresses
  }

  /**
   * Tells why the public address failed while the view shows the address on this machine instead.
   * @returns The explanation, null when the view shows the public address.
   */
  get fallback (): string | null {
    return this._fallback
  }

  /**
   * Gives the theme color of the page, as Chromium last reported it: a new document keeps the color of the previous
   * one until it reports its own.
   * @returns The `#rrggbb` color, null when the page declares none or a color in another form was reported.
   */
  get themeColor (): string | null {
    return this._themeColor
  }

  /**
   * Gives how many actions of the devtool wait for the person, as the main frame of its current page last published
   * them through the application badge.
   * @returns The number, 0 until the page publishes one and while no devtool page is shown.
   */
  get waiting (): number {
    return this._waiting
  }

  /**
   * Tells whether the page is loading, loaded or failed.
   * @returns The page state.
   */
  get state (): PageState {
    return this._state
  }

  /**
   * Tells why the page last failed to load, until it loads.
   * @returns The explanation, null when the last load did not fail.
   */
  get error (): string | null {
    return this._error
  }

  /**
   * Tells whether the page can go back or forward in the history of its current load.
   * @returns Where it can go, nowhere while it is not loaded.
   */
  get navigation (): TabNavigation {
    const history = this.view.webContents.navigationHistory
    const loaded = this._state === 'loaded'
    return { back: loaded && history.canGoBack(), forward: loaded && history.canGoForward() }
  }

  /**
   * Goes back or forward in the history of the page, when it is loaded and can.
   * @param step -1 to go back, 1 to go forward.
   */
  navigate (step: -1 | 1): void {
    const { back, forward } = this.navigation
    const history = this.view.webContents.navigationHistory
    if (step === -1 && back) {
      history.goBack()
    } else if (step === 1 && forward) {
      history.goForward()
    }
  }

  /**
   * Opens the interface of a devtool at the page last shown: its public address, then its address on this machine if
   * that one fails.
   * @param addresses The addresses of the devtool.
   */
  load (addresses: InterfaceAddresses): void {
    if (addresses.ui !== this._addresses.ui || addresses.local !== this._addresses.local) {
      this._error = null
    }
    this._addresses = { ...addresses }
    this._retries = 0
    this._retryAt = 0
    this._recheckDelay = RECHECK_FIRST_MS
    this._fromRecheck = false
    this.start()
  }

  /**
   * Opens the interface again, from its public address, at the page last shown.
   */
  reload (): void {
    this.load(this._addresses)
  }

  /**
   * Opens a failed page again once its wait is over, the wait doubling at each failure in a row up to a minute.
   * @param now The time, epoch milliseconds.
   */
  retry (now: number = Date.now()): void {
    if (this._state === 'failed' && now >= this._retryAt) {
      this.start()
    }
  }

  /**
   * Checks the public address of a page shown from the address on this machine once its wait is over, and opens the
   * public address again when it answers the identity of the devtool; otherwise the next check waits twice as long, up
   * to half an hour, the page staying as it is.
   * @param now The time, epoch milliseconds.
   */
  recheckPublic (now: number = Date.now()): void {
    if (this._state !== 'loaded' || this._target !== 'local' || this._fallback === null || this._rechecking || now < this._recheckAt) {
      return
    }
    this._rechecking = true
    const attempt = this._attempt
    const schedule = this._recheckSchedule
    void confirmAddress(async origin => this.requestIdentity(origin), this._addresses.server, this._addresses.ui).then(confirmed => {
      this._rechecking = false
      if (attempt !== this._attempt || this.view.webContents.isDestroyed()) {
        return
      }
      if (confirmed) {
        this._fromRecheck = true
        this.start(true)
        return
      }
      if (schedule === this._recheckSchedule) {
        this._recheckDelay = Math.min(RECHECK_MAX_MS, this._recheckDelay * 2)
        this._recheckAt = Date.now() + this._recheckDelay
      }
    })
  }

  /**
   * Lets the next round check the public address of a page shown from the address on this machine at once, the checks
   * after it waiting again from their first wait, as after the system wakes up, when the network that failed it comes
   * back within seconds; a check already running when it is asked no longer changes that schedule.
   */
  recheckPublicSoon (): void {
    this._recheckSchedule++
    this._recheckAt = 0
    this._recheckDelay = RECHECK_FIRST_MS
  }

  /**
   * Gives the origins of the devtool, where its page may navigate.
   * @returns The origins of its addresses.
   */
  private origins (): Set<string> {
    const { ui, local, server } = this._addresses
    return new Set([originOf(ui), originOf(local), originOf(server)].filter(origin => origin !== null))
  }

  /**
   * Opens the public address of the interface; one opened on a check that just ran counts as failed when it has not
   * loaded in time.
   * @param confirmed Whether a check that just ran found it serving the devtool, so that it is opened without another.
   */
  private start (confirmed = false): void {
    this._fallback = null
    const attempt = this.open('ui', confirmed)
    if (confirmed) {
      const url = this._addresses.ui
      setTimeout(() => {
        if (attempt === this._attempt && this._state === 'loading' && !this.view.webContents.isDestroyed()) {
          this.fail(attempt, url, 0, 'ERR_TIMED_OUT', `${url} did not load within ${RECOVERY_TIMEOUT_MS / 1000} seconds.`)
        }
      }, RECOVERY_TIMEOUT_MS)
    }
  }

  /**
   * Keeps where a page shown in the main frame stands in the interface, a page on another origin than the address shown
   * being left out.
   * @param url The address of the page.
   */
  private remember (url: string): void {
    const page = pageOf(url, this._addresses[this._target])
    if (page !== null) {
      this._page = page
    }
  }

  /**
   * Opens one of the addresses of the interface at the page last shown once it is checked to serve the devtool, an
   * address serving another one failing at once; the page loading meanwhile is stopped, so that none of its events
   * count for this attempt. Once the page has loaded, its history starts over from it.
   * @param target Which address.
   * @param confirmed Whether a check that just ran found the address serving the devtool, so that it is not checked again.
   * @returns The attempt opening it.
   */
  private open (target: 'ui' | 'local', confirmed = false): number {
    const attempt = ++this._attempt
    const url = pageAddress(this._addresses[target], this._page)
    this._target = target
    this._leaving = null
    this.setWaiting(0)
    this.setState('loading')
    this.view.webContents.stop()
    const checked: Promise<AddressCheck> = confirmed ? Promise.resolve('same') : checkAddress(async origin => this.requestIdentity(origin), this._addresses.server, url)
    void checked.then(check => {
      if (attempt !== this._attempt || this.view.webContents.isDestroyed()) {
        return
      }
      if (check === 'other') {
        this.fail(attempt, url, 0, 'ERR_OTHER_DEVTOOL', `${url} does not serve this devtool.`)
        return
      }
      this._historyReset = attempt
      this.view.webContents.loadURL(url).catch((error: { errno?: number, code?: string }) => {
        if (error.errno !== ABORTED) {
          this.fail(attempt, url, error.errno ?? 0, error.code ?? 'ERR_FAILED')
        }
      })
    })
    return attempt
  }

  /**
   * Requests the identity path of an origin through the session of the devtool pages, so that it trusts the
   * certificates its pages trust, following no redirect.
   * @param origin The origin.
   * @returns Its answer, null when none came in time or the identity it answered is larger than an identity can be.
   */
  private async requestIdentity (origin: string): Promise<IdentityAnswer | null> {
    try {
      const response = await this._session.fetch(new URL(IDENTITY_PATH, origin).href, { redirect: 'manual', signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) })
      const body = response.status === 200 ? await readLimitedText(response, MAX_IDENTITY_BYTES) : ''
      return body === null ? null : { status: response.status, body }
    } catch {
      return null
    }
  }

  /**
   * Handles a main frame that failed to load: the address on this machine is opened when the public address failed
   * before showing a page, or at any time when it was opened again by a check while the page was shown from this
   * machine; else the page is failed, the error page it shows never counting as loaded, and opened again later. A
   * failure of an earlier attempt, or reported twice, is ignored.
   * @param attempt The attempt that failed.
   * @param url The address that failed.
   * @param code The network error code.
   * @param description The name of the error.
   * @param explanation Why it failed, when the error code does not tell.
   */
  private fail (attempt: number, url: string, code: number, description: string, explanation?: string): void {
    if (attempt !== this._attempt || this._failed === attempt) {
      return
    }
    const shown = this._committed === attempt
    this._failed = attempt
    this._committed = 0
    this.setWaiting(0)
    const message = explanation ?? (this._leaving ? `${url} redirects to ${originOf(this._leaving) ?? this._leaving}, outside the devtool.` : loadErrorMessage(url, code, description))
    if (this._target === 'ui' && (!shown || this._fromRecheck) && this._addresses.local !== this._addresses.ui) {
      this._fallback = message
      if (this._fromRecheck) {
        this._recheckDelay = Math.min(RECHECK_MAX_MS, this._recheckDelay * 2)
        this._fromRecheck = false
      }
      this._recheckAt = Date.now() + this._recheckDelay
      this.open('local')
      return
    }
    this._error = this._fallback ? `${this._fallback} ${message}` : message
    this._retries++
    this._retryAt = Date.now() + Math.min(RETRY_MAX_MS, RETRY_FIRST_MS * 2 ** (this._retries - 1))
    this.setState('failed')
  }

  /**
   * Closes the page for good, the address it was checking never opened.
   */
  destroy (): void {
    this._attempt++
    if (!this.view.webContents.isDestroyed()) {
      this.view.webContents.close()
    }
  }

  /**
   * Takes the application badge a frame of the page set, kept only from the main frame of a devtool page shown by the
   * current attempt.
   * @param frame The frame that set it, null once gone.
   * @param value The value it set.
   */
  private receiveWaiting (frame: WebFrameMain | null, value: unknown): void {
    const count = waitingCountOf(value)
    if (count === null || !frame || frame !== this.view.webContents.mainFrame || this._committed !== this._attempt || !this.origins().has(frame.origin)) {
      return
    }
    this.setWaiting(count)
  }

  /**
   * Changes the number of waiting actions, telling the owner.
   * @param waiting The new number.
   */
  private setWaiting (waiting: number): void {
    if (this._waiting !== waiting) {
      this._waiting = waiting
      this._onWaiting()
    }
  }

  /**
   * Changes the page state, telling the owner; the first page loaded for the address being loaded starts its history
   * over, and a public address loaded brings the wait between checks of it back to its first value.
   * @param state The new state.
   */
  private setState (state: PageState): void {
    if (state === 'loaded') {
      this._error = null
      this._retries = 0
      if (this._target === 'ui') {
        this._recheckDelay = RECHECK_FIRST_MS
        this._fromRecheck = false
      }
      if (this._historyReset === this._attempt) {
        this._historyReset = 0
        this.view.webContents.navigationHistory.clear()
      }
    }
    if (this._state !== state) {
      this._state = state
      this._onState()
    }
  }
}
