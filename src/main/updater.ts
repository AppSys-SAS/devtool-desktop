import type { MenuItemConstructorOptions } from 'electron'
import type { UpdateCheckResult, UpdateInfo } from 'electron-updater'
import { runProcess } from './process'

/** Interval between two checks for a new version. */
export const UPDATE_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000

/** The page of the latest release of the application. */
export const LATEST_RELEASE_URL = 'https://github.com/AppSys-SAS/devtool-desktop/releases/latest'

/** Longest wait for the signature of the application. */
const CODESIGN_TIMEOUT_MS = 5000

/**
 * Where an update of the application stands: none found, one being downloaded, one ready to install on a restart, or one
 * that cannot be installed here and is to be downloaded by hand.
 */
export type UpdateState =
  | { kind: 'none' }
  | { kind: 'downloading', version: string }
  | { kind: 'ready', version: string }
  | { kind: 'manual', version: string }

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
 * Keeps the application up to date from its releases: checks at start and then at an interval, lets the source download
 * a new version in the background, and tells where the update stands. A version the application cannot install, or
 * fails to install before quitting, is offered for download instead; a failed check or download is tried again at the
 * next interval.
 * The source logs its own errors.
 */
export class AppUpdater {
  private readonly _source: UpdateSource

  private readonly _onChange: (updater: AppUpdater) => void

  private _state: UpdateState = { kind: 'none' }

  private _checking = false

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
    source.on('error', () => {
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
   * Restarts the application on the downloaded version; a failure to install it is reported by the source as an error.
   */
  install (): void {
    if (this._state.kind === 'ready') {
      this._source.quitAndInstall()
    }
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
   * Asks the source for a new version and waits for its download, unless a check is running or a version was found
   * already: one being downloaded, ready, or offered for download, whose page always shows the latest release.
   */
  private check (): void {
    if (this._disposed || this._checking || this._state.kind !== 'none') {
      return
    }
    this._checking = true
    this._source.checkForUpdates()
      .then(async result => result?.downloadPromise)
      .catch(() => undefined)
      .finally(() => {
        this._checking = false
      })
  }

  /**
   * Changes where the update stands, telling the owner.
   * @param state The new state.
   */
  private setState (state: UpdateState): void {
    if (this._disposed) {
      return
    }
    this._state = state
    this._onChange(this)
  }
}
