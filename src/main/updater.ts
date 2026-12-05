import type { MenuItemConstructorOptions } from 'electron'
import type { UpdateCheckResult, UpdateInfo } from 'electron-updater'
import type { UpdateState } from '../shared/api'
import { runProcess } from './process'

/** Interval between two checks for a new version. */
export const UPDATE_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000

/** Longest wait for the answer of a check asked by the person. */
export const MANUAL_CHECK_TIMEOUT_MS = 60_000

/** The page of the latest release of the application. */
export const LATEST_RELEASE_URL = 'https://github.com/AppSys-SAS/devtool-desktop/releases/latest'

/** Longest wait for the signature of the application. */
const CODESIGN_TIMEOUT_MS = 5000

/** What a check asked by the person found: where the update stands, `none` when up to date, or why it failed. */
export type CheckOutcome = UpdateState | { kind: 'failed', reason: string }

/** The message telling the person what a check found. */
export interface UpdateReport {
  type: 'info' | 'error'
  message: string
  detail: string
  /** The buttons, the last one closing the message, the first one doing what a version ready or to download offers. */
  buttons: string[]
}

/** What the updater of electron-updater offers that the application uses. */
export interface UpdateSource {
  /** Whether a version found is downloaded right away. */
  autoDownload: boolean
  on: ((event: 'update-available' | 'update-downloaded', listener: (info: UpdateInfo) => void) => unknown)
    & ((event: 'update-not-available', listener: () => void) => unknown)
    & ((event: 'error', listener: (error: Error) => void) => unknown)
  checkForUpdates: () => Promise<UpdateCheckResult | null>
  quitAndInstall: () => void
}

/** What the menu items of an update do. */
export interface UpdateActions {
  /** Restarts the application on the new version. */
  install: () => void
  /** Opens the page where the new version can be downloaded. */
  download: () => void
}

/**
 * Tells whether the running application can install its updates. macOS installs an update only when it satisfies the
 * designated requirement of the application, which a new version can do only when that requirement names an identity,
 * such as a certificate, rather than the hash of this very build, as an ad hoc signature does; the other systems
 * install any.
 * @param platform The system.
 * @param executable The executable of the application.
 * @param codesign The program reading the signature on macOS.
 * @returns Whether updates can be installed, false when the signature cannot be read.
 */
export async function installsUpdates (platform: NodeJS.Platform, executable: string, codesign = '/usr/bin/codesign'): Promise<boolean> {
  if (platform !== 'darwin') {
    return true
  }
  const result = await runProcess(codesign, ['--display', '--requirements', '-', executable], { timeoutMs: CODESIGN_TIMEOUT_MS })
  return result.code === 0 && /^designated => (?!cdhash )\S/m.test(result.stdout.toString())
}

/**
 * Lists the menu items telling where an update stands.
 * @param state Where the update stands.
 * @param actions What the items do.
 * @returns The items, none without an update.
 */
export function updateMenuItems (state: UpdateState, actions: UpdateActions): MenuItemConstructorOptions[] {
  switch (state.kind) {
    case 'downloading':
      return [{ label: `Downloading ${state.version}…`, enabled: false }]
    case 'ready':
      return [{ label: `Restart to Update (${state.version})`, click: () => actions.install() }]
    case 'manual':
      return [{ label: `Download ${state.version}`, click: () => actions.download() }]
    case 'none':
      return []
  }
}

/**
 * Words the message telling the person what a check found.
 * @param outcome What the check found.
 * @param name The name of the application.
 * @param version The version running.
 * @returns The message.
 */
export function updateReport (outcome: CheckOutcome, name: string, version: string): UpdateReport {
  switch (outcome.kind) {
    case 'none':
      return { type: 'info', message: `${name} is up to date`, detail: `Version ${version} is the latest version.`, buttons: ['OK'] }
    case 'downloading':
      return { type: 'info', message: `Version ${outcome.version} is being downloaded`, detail: 'The download button of the tab strip turns green once it can be installed.', buttons: ['OK'] }
    case 'ready':
      return { type: 'info', message: `Version ${outcome.version} is ready to install`, detail: `Restart ${name} to update.`, buttons: ['Restart', 'Later'] }
    case 'manual':
      return { type: 'info', message: `Version ${outcome.version} is available`, detail: 'Download it from its release page.', buttons: ['Download', 'Later'] }
    case 'failed':
      return { type: 'error', message: `${name} could not check for updates`, detail: outcome.reason, buttons: ['OK'] }
  }
}

/**
 * Gives the first line of the message of an error, the rest of which may hold technical details such as headers.
 * @param error The error.
 * @returns The line.
 */
function firstLine (error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).split('\n', 1)[0]!
}

/**
 * Keeps the application up to date from its releases: checks at start and then at an interval, lets the source download
 * a new version in the background, and tells where the update stands. A version the application cannot install, or
 * fails to install before quitting, is offered for download instead; a failed check or download is tried again at the
 * next interval. The person may also check at any time.
 * The source logs its own errors.
 */
export class AppUpdater {
  private readonly _source: UpdateSource

  private readonly _onChange: (updater: AppUpdater) => void

  private _state: UpdateState = { kind: 'none' }

  /** Whether the install of the version ready was asked of the source already. */
  private _installAsked = false

  /** The first line of the last error of the source, null before any. */
  private _lastError: string | null = null

  /** The check running, kept until the download of the version it found ends. */
  private _request: Promise<UpdateCheckResult | null> | null = null

  private _timer: NodeJS.Timeout | null = null

  private _disposed = false

  /**
   * Follows the events of an update source.
   * @param source The updater of electron-updater.
   * @param installs Whether the application can install its updates, else they are offered for download.
   * @param onChange Called with this updater when where the update stands changes.
   */
  constructor (source: UpdateSource, installs: boolean, onChange: (updater: AppUpdater) => void) {
    this._source = source
    this._onChange = onChange
    source.autoDownload = installs
    source.on('update-available', info => this.setState({ kind: installs ? 'downloading' : 'manual', version: info.version }))
    source.on('update-downloaded', info => this.setState({ kind: 'ready', version: info.version }))
    source.on('update-not-available', () => this.setState({ kind: 'none' }))
    source.on('error', error => {
      this._lastError = firstLine(error)
      if (this._state.kind === 'downloading') {
        this.setState({ kind: 'none' })
      } else if (this._state.kind === 'ready') {
        this.setState({ kind: 'manual', version: this._state.version })
      }
    })
  }

  /**
   * Tells where the update stands.
   * @returns The state of the update.
   */
  get state (): UpdateState {
    return this._state
  }

  /**
   * Lists the menu items telling where the update stands.
   * @param download Opens the page where the new version can be downloaded.
   * @returns The items, none without an update.
   */
  menuItems (download: () => void): MenuItemConstructorOptions[] {
    return updateMenuItems(this._state, { install: () => this.install(), download })
  }

  /**
   * Checks for a new version now and then at an interval.
   */
  start (): void {
    if (this._disposed || this._timer) {
      return
    }
    this.check()
    this._timer = setInterval(() => this.check(), UPDATE_CHECK_INTERVAL_MS)
  }

  /**
   * Restarts the application on the downloaded version, asking the source once per version ready; a failure to install
   * it is reported by the source as an error.
   */
  install (): void {
    if (this._state.kind === 'ready' && !this._installAsked) {
      this._installAsked = true
      this._source.quitAndInstall()
    }
  }

  /**
   * Does what was offered to the person, while the update still stands there: restarts on a version ready, or opens the
   * page of a version to download.
   * @param download Opens the page where the new version can be downloaded.
   * @param offered What was offered: `ready` to restart, `manual` to download.
   */
  apply (download: () => void, offered: 'ready' | 'manual'): void {
    if (this._state.kind !== offered) {
      return
    }
    if (offered === 'ready') {
      this.install()
    } else {
      download()
    }
  }

  /**
   * Checks for a new version at once, joining the check running if any, and tells what it found. A version found already
   * is told as it stands without asking the source again, which would download it anew; a check the source did not run,
   * or whose version failed to download before the check ended, is told as failed.
   * @returns What the check found, never rejecting.
   */
  async checkNow (): Promise<CheckOutcome> {
    if (this._disposed || this._state.kind !== 'none') {
      return this._state
    }
    let timer: NodeJS.Timeout | undefined
    let result: UpdateCheckResult | null
    try {
      result = await Promise.race([
        this.request(),
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => reject(new Error('The update server did not answer.')), MANUAL_CHECK_TIMEOUT_MS)
        })
      ])
    } catch (error) {
      return { kind: 'failed', reason: firstLine(error) }
    } finally {
      clearTimeout(timer)
    }
    if (!result) {
      return { kind: 'failed', reason: 'Updates are not checked in this build.' }
    }
    if (result.isUpdateAvailable && this._state.kind === 'none') {
      return { kind: 'failed', reason: this._lastError ?? `Version ${result.updateInfo.version} could not be downloaded.` }
    }
    return this._state
  }

  /**
   * Stops checking for new versions, for good.
   */
  dispose (): void {
    this._disposed = true
    if (this._timer) {
      clearInterval(this._timer)
      this._timer = null
    }
  }

  /**
   * Asks the source for a new version, unless a check is running or a version was found already: one being downloaded,
   * ready, or offered for download, whose page always shows the latest release.
   */
  private check (): void {
    if (this._disposed || this._request || this._state.kind !== 'none') {
      return
    }
    this.request().catch(() => undefined)
  }

  /**
   * Gives the check running, else asks the source for a new version, the check being held until the download of the
   * version found ends.
   * @returns The check, rejecting when it fails.
   */
  private request (): Promise<UpdateCheckResult | null> {
    if (this._request) {
      return this._request
    }
    const request = this._source.checkForUpdates()
    this._request = request
    request
      .then(async result => result?.downloadPromise)
      .catch(() => undefined)
      .finally(() => {
        this._request = null
      })
    return request
  }

  /**
   * Changes where the update stands, its install being asked anew from then on, telling the owner.
   * @param state The new state.
   */
  private setState (state: UpdateState): void {
    if (this._disposed) {
      return
    }
    this._state = state
    this._installAsked = false
    this._onChange(this)
  }
}
