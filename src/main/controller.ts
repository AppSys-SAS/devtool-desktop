import { type IpcMainInvokeEvent, Menu, app, clipboard, dialog, ipcMain, powerMonitor, shell } from 'electron'
import { CHANNELS, type ChromeColors, type DevtoolVersions, type LauncherDraft, type NodeChoices, type Panel, type SaveResult, type TabNavigation, type TabState, type UiState } from '../shared/api'
import type { AppWindow } from './app-window'
import { themeColors } from './app-window'
import { deriveChromeColors } from './chrome-colors'
import { asDrafts, contentStamp, draftsOf, ensureConfigFile } from './launchers/config-file'
import { DevtoolView, type InterfaceAddresses } from './devtool-view'
import type { Discovery, TrackedDevtool } from './discovery'
import { hostLabel } from './hosts'
import { probeIdentity } from './identity'
import { isSameDevtool } from './instances'
import type { LogFollower } from './launchers/logs'
import type { Releases } from './launchers/releases'
import { type LauncherService, carryMatches } from './launchers/service'
import { CHECK_FOR_UPDATES_LABEL, type MenuActions, type TabAction, applicationMenu, tabMenu } from './menu'
import { badgeNeedsSetting, externalHandling, originOf, rateLimit, waitingGrew } from './policy'
import { openExternal } from './security'
import type { AppTray } from './tray'
import { type AppUpdater, LATEST_RELEASE_URL, updateReport } from './updater'
import type { WindowState } from './window-state'

/** Longest link of another application shown to the person, a longer one being dropped. */
const MAX_APPLICATION_LINK = 2000

/** How long the links of other applications of a devtool are dropped without asking, once the person refused one. */
const REFUSED_LINK_QUIET_MS = 60_000

/** Shortest time between two requests for the attention of the person about waiting actions. */
const ATTENTION_INTERVAL_MS = 30_000

/** Everything the controller drives. */
export interface ControllerParts {
  window: AppWindow
  discovery: Discovery
  launchers: LauncherService
  /** The versions of the devtool and the lines of Node.js published. */
  releases: Releases
  windowState: WindowState
  /** Session of the devtool pages. */
  session: Electron.Session
  /** Preload script of the devtool pages. */
  devtoolPreload: string
  tray: AppTray
  /** Keeps the application up to date, null where updates are not checked. */
  updater: AppUpdater | null
}

/**
 * Opens the page where the new version of the application can be downloaded.
 */
function openLatestRelease (): void {
  openExternal(LATEST_RELEASE_URL)
}

/**
 * Tells whether a value is a panel the window can open.
 * @param value The value received from the window.
 * @returns True for the settings, the logs of a launcher or the form starting a new devtool.
 */
function isPanel (value: unknown): value is Panel {
  if (typeof value !== 'object' || value === null) {
    return false
  }
  const panel = value as Record<string, unknown>
  return panel.kind === 'settings' || panel.kind === 'launch' || (panel.kind === 'logs' && typeof panel.slug === 'string')
}

/**
 * Gives the value of a settled promise.
 * @param result The outcome of the promise.
 * @param fallback The value when it was rejected.
 * @returns Its value, the fallback when rejected.
 */
function settledValue<T> (result: PromiseSettledResult<T>, fallback: T): T {
  return result.status === 'fulfilled' ? result.value : fallback
}

/**
 * Tells why settled promises were rejected.
 * @param results The outcomes of the promises.
 * @returns Their reasons as one sentence, null when none was rejected.
 */
function settledErrors (results: readonly PromiseSettledResult<unknown>[]): string | null {
  const reasons = results.flatMap(result => result.status === 'rejected' ? [result.reason instanceof Error ? result.reason.message : String(result.reason)] : [])
  return reasons.length ? `${reasons.join('; ')}.` : null
}

/**
 * Gives the addresses of a devtool.
 * @param devtool The devtool.
 * @returns Its public interface address, its interface address on this machine and its server.
 */
function addressesOf (devtool: TrackedDevtool): InterfaceAddresses {
  return { ui: devtool.instance.uiUrl, local: devtool.instance.localUrl, server: `http://127.0.0.1:${devtool.instance.serverPort}` }
}

/**
 * Turns the failure of a launcher action into an error.
 * @param failure The failure, null when the action succeeded.
 * @throws The failure, when there is one.
 */
function throwFailure (failure: string | null): void {
  if (failure !== null) {
    throw new Error(failure)
  }
}

/** Connects discovery, launchers and the window: tabs, their views, panels, menus and the API of the interface. */
export class Controller {
  private readonly _parts: ControllerParts

  private readonly _views = new Map<string, { view: DevtoolView, generation: number }>()

  private _selected: string | null

  private _panel: Panel | null = null

  private _logs: LogFollower | null = null

  private _logsSlug: string | null = null

  private _matches = new Map<string, string>()

  private _matchedProcesses = new Map<string, string>()

  private _broadcastQueued = false

  /** Where the page shown could go in its history in the state last sent to the interface. */
  private _sentNavigation: TabNavigation = { back: false, forward: false }

  /** The number of waiting actions of each tab as last shown, by tab key. */
  private _waitingByTab: ReadonlyMap<string, number> = new Map()

  /** Tells whether the attention of the person may be requested again, counting the request when it may. */
  private readonly _attentionAllowed = rateLimit(1, ATTENTION_INTERVAL_MS)

  /** Whether a link of another application waits for the answer of the person. */
  private _askingLink = false

  /** Whether a check for updates asked by the person runs or shows what it found. */
  private _checkingUpdates = false

  /** Until when the links of other applications of a devtool the person refused one of are dropped, by devtool key. */
  private readonly _mutedDevtools = new Map<string, number>()

  /**
   * Prepares the controller.
   * @param parts What it drives.
   */
  constructor (parts: ControllerParts) {
    this._parts = parts
    this._selected = parts.windowState.data.selected
  }

  /**
   * Opens a link of another application a devtool page opens: at once for a scheme the person chose to always open
   * from the page of that devtool, else once they agree, the question naming the devtool, telling a link of a frame
   * or a popup apart, and showing the whole link over the window, shown in front first. Only a link the main frame of
   * the page opened itself may be remembered. One question at a time, a link arriving meanwhile being dropped, as are
   * links too long to show and, for a while after the person refused one, every link of other applications of the same
   * devtool.
   * @param url The link.
   * @param key The key of the devtool whose page opens the link.
   * @param fromPage Whether the main frame of the page opened the link itself.
   * @returns Resolves once the link is opened or dropped, never rejecting.
   */
  async openApplicationLink (url: string, key: string, fromPage: boolean): Promise<void> {
    if (externalHandling(url) !== 'ask' || url.length > MAX_APPLICATION_LINK) {
      return
    }
    const scheme = new URL(url).protocol.slice(0, -1).toLowerCase()
    const { window, windowState, discovery } = this._parts
    const remembered = fromPage && windowState.data.allowedLinks.some(link => link.devtool === key && link.scheme === scheme)
    if (!remembered) {
      const now = Date.now()
      for (const [muted, until] of this._mutedDevtools) {
        if (until <= now) {
          this._mutedDevtools.delete(muted)
        }
      }
      if (this._askingLink || this._mutedDevtools.has(key)) {
        return
      }
      this._askingLink = true
      try {
        const name = discovery.get(key)?.instance.displayName ?? 'A devtool'
        window.reveal()
        const answer = await dialog.showMessageBox(window.window, {
          type: 'question',
          message: `${fromPage ? name : `A site shown in ${name}`} wants to open a ${scheme}: link with another application. Open it?`,
          detail: url,
          buttons: ['Open', 'Cancel'],
          defaultId: 1,
          cancelId: 1,
          ...(fromPage ? { checkboxLabel: `Always open ${scheme}: links of ${name}` } : {})
        })
        if (answer.response !== 0) {
          this._mutedDevtools.set(key, Date.now() + REFUSED_LINK_QUIET_MS)
          return
        }
        if (fromPage && answer.checkboxChecked) {
          windowState.update({ allowedLinks: [...windowState.data.allowedLinks, { devtool: key, scheme }] })
        }
      } catch {
        return
      } finally {
        this._askingLink = false
      }
    }
    await shell.openExternal(url).catch(() => {})
  }

  /**
   * Listens to discovery, launchers and the window, and answers the interface.
   */
  attach (): void {
    const { window, discovery, launchers, windowState } = this._parts
    discovery.on('change', () => this.sync())
    discovery.on('round', () => {
      this.retryViews()
      this.applyBadge()
    })
    powerMonitor.on('resume', () => {
      for (const { view } of this._views.values()) {
        view.recheckPublicSoon()
      }
    })
    launchers.on('change', () => this.sync())
    launchers.on('started', slug => {
      if (this._logsSlug === slug) {
        this.followLogs(slug)
      }
    })
    window.on('titleBar', () => this.broadcast())
    window.appView.webContents.on('did-start-loading', () => this.followLogs(null))
    window.appView.webContents.on('render-process-gone', () => this.followLogs(null))
    /**
     * Keeps the bounds of the window for its next opening.
     */
    const remember = (): void => windowState.update(window.bounds())
    window.window.on('resize', remember)
    window.window.on('move', remember)
    window.window.on('close', () => {
      remember()
      windowState.flush()
    })
    window.window.on('closed', () => this.followLogs(null))
    window.window.on('app-command', (_event, command) => {
      if (command === 'browser-backward') {
        this.navigate(-1)
      } else if (command === 'browser-forward') {
        this.navigate(1)
      }
    })
    if (process.platform !== 'darwin') {
      window.window.on('focus', () => window.window.flashFrame(false))
    }
    this.handleIpc()
    Menu.setApplicationMenu(applicationMenu(this.menuActions()))
    this.showUpdate()
  }

  /**
   * Shows where the update of the application stands: in the tray menu, with the item checking for updates, and in the
   * window.
   */
  showUpdate (): void {
    const { updater, tray } = this._parts
    if (!updater) {
      return
    }
    tray.setUpdateItems([
      ...updater.menuItems(openLatestRelease),
      { label: CHECK_FOR_UPDATES_LABEL, click: () => void this.checkForUpdates() }
    ])
    this.broadcast()
  }

  /**
   * Checks for updates at once and tells the person what was found, in a message over the window, shown in front first,
   * whose first button does what the update offers, while it still stands there. One check at a time, a check asked
   * meanwhile being dropped.
   * @returns Resolves once the message is closed, never rejecting.
   */
  private async checkForUpdates (): Promise<void> {
    const { updater } = this._parts
    if (!updater || this._checkingUpdates) {
      return
    }
    this._checkingUpdates = true
    try {
      const outcome = await updater.checkNow()
      const report = updateReport(outcome, app.name, app.getVersion())
      const { window } = this._parts.window
      if (window.isDestroyed()) {
        return
      }
      this._parts.window.reveal()
      const answer = await dialog.showMessageBox(window, {
        type: report.type,
        message: report.message,
        detail: report.detail,
        buttons: report.buttons,
        defaultId: 0,
        cancelId: report.buttons.length - 1
      })
      if ((outcome.kind === 'ready' || outcome.kind === 'manual') && answer.response === 0) {
        updater.apply(openLatestRelease, outcome.kind)
      }
    } catch {
      return
    } finally {
      this._checkingUpdates = false
    }
  }

  /**
   * Tells whether a devtool that failed its validations stays, as one whose launcher runs or is restarting it.
   * @param devtool The devtool.
   * @returns True while its launcher holds it.
   */
  keeps (devtool: TrackedDevtool): boolean {
    const slug = this._matches.get(devtool.key)
    return slug !== undefined && this._parts.launchers.isHeld(slug)
  }

  /**
   * Lists the origins of the known devtools: those of their public interface address, which may be a domain served
   * over https, of their interface address on this machine, and of their server.
   * @returns The origins.
   */
  devtoolOrigins (): Set<string> {
    const origins = new Set<string>()
    for (const { instance } of this._parts.discovery.list()) {
      for (const origin of [originOf(instance.uiUrl), originOf(instance.localUrl), `http://127.0.0.1:${instance.serverPort}`]) {
        if (origin) {
          origins.add(origin)
        }
      }
    }
    return origins
  }

  /**
   * Applies the system appearance to the window, unless it is closed.
   */
  applyTheme (): void {
    if (this._parts.window.window.isDestroyed()) {
      return
    }
    this._parts.window.applyTheme()
    for (const { view } of this._views.values()) {
      view.view.setBackgroundColor(themeColors().background)
    }
  }

  /**
   * Gives what the window shows.
   * @returns The state of the interface.
   */
  state (): UiState {
    const tabs = this.orderedDevtools().map(devtool => this.tabOf(devtool))
    return {
      tabs,
      selected: this._selected,
      panel: this._panel,
      launchers: this._parts.launchers.list(),
      configErrors: this._parts.launchers.config.problems.length,
      titleBar: this._parts.window.titleBar(),
      chrome: this.chrome(),
      navigation: this.shownView()?.navigation ?? { back: false, forward: false },
      update: this._parts.updater?.state ?? { kind: 'none' }
    }
  }

  /**
   * Gives the colors of the tab strip, derived from the theme color of the devtool page shown.
   * @returns The colors, null when no devtool page is shown or its page has no theme color.
   */
  private chrome (): ChromeColors | null {
    const themeColor = this.shownView()?.themeColor
    return themeColor ? deriveChromeColors(themeColor) : null
  }

  /**
   * Brings views, tab order, selection and launcher matches in line with discovery, then tells the interface; nothing
   * once the window is closed.
   */
  private sync (): void {
    const { discovery, launchers, windowState, window } = this._parts
    if (window.window.isDestroyed()) {
      return
    }
    const devtools = discovery.list()
    /**
     * Identifies the process of a devtool.
     * @param devtool The devtool.
     * @returns Its pid and start time.
     */
    const processOf = (devtool: TrackedDevtool): string => `${devtool.instance.pid}@${devtool.instance.startedAt}`
    this._matches = carryMatches(
      this._matches,
      launchers.match(devtools.map(devtool => ({ key: devtool.key, host: devtool.host.id, group: devtool.group }))),
      slug => launchers.isHeld(slug),
      key => {
        const devtool = discovery.get(key)
        return !!devtool && (!devtool.reachable || this._matchedProcesses.get(key) === processOf(devtool))
      }
    )
    this._matchedProcesses = new Map(devtools.flatMap(devtool => {
      if (!this._matches.has(devtool.key)) {
        return []
      }
      const before = this._matchedProcesses.get(devtool.key)
      return [[devtool.key, before && !devtool.reachable ? before : processOf(devtool)] as const]
    }))

    const order = [...windowState.data.order]
    for (const devtool of devtools) {
      if (!order.includes(devtool.key)) {
        order.push(devtool.key)
      }
    }
    if (order.length !== windowState.data.order.length) {
      windowState.update({ order })
    }

    for (const devtool of devtools) {
      const known = this._views.get(devtool.key)
      if (!known) {
        const view = new DevtoolView(this._parts.session, themeColors().background, this._parts.devtoolPreload, () => this.sync(), () => {
          const { back, forward } = view.navigation
          if (this.shownView() === view && (back !== this._sentNavigation.back || forward !== this._sentNavigation.forward)) {
            this.broadcast()
          }
        }, () => this.broadcast(), (url, fromPage) => {
          void this.openApplicationLink(url, devtool.key, fromPage)
        })
        window.addDevtoolView(view.view)
        view.load(addressesOf(devtool))
        this._views.set(devtool.key, { view, generation: devtool.generation })
      } else if (known.generation !== devtool.generation || known.view.addresses.ui !== devtool.instance.uiUrl || known.view.addresses.local !== devtool.instance.localUrl) {
        known.generation = devtool.generation
        known.view.load(addressesOf(devtool))
      }
    }
    const ordered = this.orderedDevtools()
    for (const [key, { view }] of this._views) {
      if (!discovery.get(key)) {
        this._views.delete(key)
        window.removeDevtoolView(view.view)
        view.destroy()
      }
    }

    if (!this._selected || !discovery.get(this._selected)) {
      const remembered = windowState.data.selected
      const fallback = remembered && discovery.get(remembered) ? remembered : this.neighbourOf(this._selected, ordered)
      this._selected = fallback
    }
    const panel = this._panel
    if (panel?.kind === 'logs' && !launchers.config.launchers.some(launcher => launcher.slug === panel.slug)) {
      this.setPanel(null)
    }
    this.updateShownView()
    this.broadcast()
  }

  /**
   * Gives the tab to select when the selected one is gone: the one now at its place, else the last one.
   * @param gone The key of the tab gone.
   * @param ordered The devtools left, in tab order.
   * @returns The key to select, null when no tab is left.
   */
  private neighbourOf (gone: string | null, ordered: TrackedDevtool[]): string | null {
    if (!ordered.length) {
      return null
    }
    const order = this._parts.windowState.data.order
    const index = gone ? order.indexOf(gone) : -1
    const next = ordered.find(devtool => order.indexOf(devtool.key) > index)
    return (index >= 0 && next ? next : ordered[index >= 0 ? ordered.length - 1 : 0])?.key ?? null
  }

  /**
   * Lists the devtools in tab order: the order they were first seen.
   * @returns The devtools.
   */
  private orderedDevtools (): TrackedDevtool[] {
    const order = this._parts.windowState.data.order
    return this._parts.discovery.list().sort((left, right) => order.indexOf(left.key) - order.indexOf(right.key))
  }

  /**
   * Describes the tab of a devtool.
   * @param devtool The devtool.
   * @returns The tab.
   */
  private tabOf (devtool: TrackedDevtool): TabState {
    const view = this._views.get(devtool.key)?.view
    const loaded = view?.state === 'loaded'
    return {
      key: devtool.key,
      host: devtool.host.id,
      hostLabel: hostLabel(devtool.host.id),
      name: devtool.instance.name,
      displayName: devtool.instance.displayName,
      version: devtool.instance.version,
      icon: devtool.icon,
      status: !devtool.reachable ? 'unreachable' : loaded ? 'live' : 'starting',
      uiUrl: devtool.instance.uiUrl,
      pageError: devtool.reachable && !loaded ? view?.error ?? null : null,
      fallback: loaded ? view?.fallback ?? null : null,
      launcher: this._matches.get(devtool.key) ?? null,
      pageShown: loaded && devtool.key === this._selected && !this._panel,
      waiting: view?.waiting ?? 0
    }
  }

  /**
   * Gives the view to show: that of the selected devtool when its page is loaded and no panel is open.
   * @returns The view, null when the window shows its own interface.
   */
  private shownView (): DevtoolView | null {
    const view = this._selected && !this._panel ? this._views.get(this._selected)?.view : null
    return view?.state === 'loaded' ? view : null
  }

  /**
   * Goes back or forward in the history of the devtool page shown, if any.
   * @param step -1 to go back, 1 to go forward.
   */
  private navigate (step: -1 | 1): void {
    this.shownView()?.navigate(step)
  }

  /**
   * Shows the view of the selected devtool when its page is loaded and no panel is open, while the window is open.
   */
  private updateShownView (): void {
    if (this._parts.window.window.isDestroyed()) {
      return
    }
    this._parts.window.show(this.shownView()?.view ?? null)
  }

  /**
   * Loads again the pages that failed of the devtools that answer, and checks the public address of those shown from
   * the address on this machine, each once its wait is over, while the window is open.
   */
  private retryViews (): void {
    if (this._parts.window.window.isDestroyed()) {
      return
    }
    for (const [key, { view }] of this._views) {
      if (this._parts.discovery.get(key)?.reachable) {
        view.retry()
        view.recheckPublic()
      }
    }
  }

  /**
   * Sends the state to the interface, gives its strip colors to the window buttons and shows the waiting actions of the
   * tabs, once the current changes are done, unless the window was closed meanwhile.
   */
  private broadcast (): void {
    if (this._broadcastQueued) {
      return
    }
    this._broadcastQueued = true
    setImmediate(() => {
      this._broadcastQueued = false
      const { window } = this._parts
      const contents = window.appView.webContents
      if (!window.window.isDestroyed() && !contents.isDestroyed()) {
        const state = this.state()
        this._sentNavigation = state.navigation
        window.setChrome(state.chrome)
        contents.send(CHANNELS.state, state)
        this.showWaiting(state.tabs)
      }
    })
  }

  /**
   * Shows the waiting actions of the tabs: their total on the application badge, each tab in the tray menu, and, once
   * a tab waits for more while the window is not focused, a single bounce of the dock icon on macOS or a flash of the
   * window elsewhere, at most once in `ATTENTION_INTERVAL_MS` and stopped there when nothing waits any more.
   * @param tabs The tabs.
   */
  private showWaiting (tabs: TabState[]): void {
    const { window, tray } = this._parts
    const total = tabs.reduce((sum, tab) => sum + tab.waiting, 0)
    const hosts = new Set(tabs.map(tab => tab.host)).size > 1
    tray.setTabs(tabs.map(tab => ({
      key: tab.key,
      label: hosts ? `${tab.displayName} (${tab.hostLabel})` : tab.displayName,
      waiting: tab.waiting,
      open: () => this.openTab(tab.key)
    })))
    const grew = waitingGrew(this._waitingByTab, tabs)
    const cleared = total === 0 && [...this._waitingByTab.values()].some(waiting => waiting > 0)
    this._waitingByTab = new Map(tabs.map(tab => [tab.key, tab.waiting]))
    this.applyBadge()
    if (cleared && process.platform !== 'darwin') {
      window.window.flashFrame(false)
    }
    if (grew && !window.window.isFocused() && this._attentionAllowed()) {
      if (process.platform === 'darwin') {
        app.dock?.bounce('informational')
      } else {
        window.window.flashFrame(true)
      }
    }
  }

  /**
   * Sets the application badge to the total of the waiting actions of the views of the tabs, unless it shows it
   * already; run at each state sent and each discovery round, so that a badge set by other means is put back within a
   * round.
   */
  private applyBadge (): void {
    const total = [...this._views.values()].reduce((sum, { view }) => sum + view.waiting, 0)
    if (badgeNeedsSetting(total, app.getBadgeCount())) {
      app.setBadgeCount(total)
    }
  }

  /**
   * Shows the window, on the tab of a devtool while it is still there.
   * @param key The tab.
   */
  private openTab (key: string): void {
    this._parts.window.reveal()
    this.select(key)
  }

  /**
   * Selects a tab.
   * @param key The tab.
   */
  private select (key: string): void {
    if (!this._parts.discovery.get(key)) {
      return
    }
    this._selected = key
    this._parts.windowState.update({ selected: key })
    if (this._panel) {
      this.setPanel(null)
    }
    this.updateShownView()
    const view = this._views.get(key)?.view
    if (view?.state === 'loaded') {
      view.view.webContents.focus()
    }
    this.broadcast()
  }

  /**
   * Opens or closes a panel.
   * @param panel The panel, null to close it.
   */
  private setPanel (panel: Panel | null): void {
    this._panel = panel
    this.updateShownView()
    this.broadcast()
  }

  /**
   * Follows the log of a launcher for the interface, instead of the log followed before.
   * @param slug The launcher, null to stop following.
   */
  private followLogs (slug: string | null): void {
    this._logs?.close()
    this._logs = null
    this._logsSlug = slug
    if (slug === null) {
      return
    }
    const contents = this._parts.window.appView.webContents
    this._logs = this._parts.launchers.followLogs(slug, (text, reset) => {
      if (!contents.isDestroyed()) {
        contents.send(CHANNELS.logs, { slug, text, reset })
      }
    })
  }

  /**
   * Runs an action of the context menu of a tab.
   * @param key The tab.
   * @param action The action.
   * @returns Resolves once done.
   */
  private async runTabAction (key: string, action: TabAction): Promise<void> {
    const devtool = this._parts.discovery.get(key)
    if (!devtool) {
      return
    }
    const slug = this._matches.get(key) ?? null
    switch (action) {
      case 'reload':
        this._views.get(key)?.view.reload()
        return
      case 'open':
        openExternal(devtool.instance.uiUrl)
        return
      case 'copy':
        await clipboard.writeText(devtool.instance.uiUrl)
        return
      case 'logs':
        if (slug) {
          this.setPanel({ kind: 'logs', slug })
        }
        return
      case 'restart':
        if (slug) {
          throwFailure(await this._parts.launchers.restartLauncher(slug))
        }
        return
      case 'stop':
        await this.stopDevtool(devtool, slug)
    }
  }

  /**
   * Stops a devtool: its launcher's process group when a launcher started it, else SIGINT to its process once its
   * server confirms it is still that process.
   * @param devtool The devtool.
   * @param slug Its launcher, null when started elsewhere.
   * @returns Resolves once stopped or signalled.
   * @throws When the launcher failed to stop, the server no longer confirms the process, or the signal failed.
   */
  private async stopDevtool (devtool: TrackedDevtool, slug: string | null): Promise<void> {
    try {
      if (slug) {
        throwFailure(await this._parts.launchers.stopLauncher(slug))
      } else {
        const identity = await probeIdentity(devtool.instance.serverPort)
        if (!isSameDevtool(identity, devtool.instance)) {
          throw new Error('The devtool no longer answers as the process shown, which was therefore not signalled.')
        }
        await devtool.host.interrupt(devtool.instance.pid)
      }
    } finally {
      void this._parts.discovery.run(false)
    }
  }

  /**
   * Tells the user that something failed, in a message box over the window, shown in front first.
   * @param message What failed.
   * @param error Why.
   */
  private showError (message: string, error: unknown): void {
    const { window } = this._parts.window
    if (!window.isDestroyed()) {
      this._parts.window.reveal()
      dialog.showMessageBox(window, { type: 'error', message, detail: error instanceof Error ? error.message : String(error) }).catch(() => {})
    }
  }

  /**
   * Gives the actions of the application menu.
   * @returns The actions.
   */
  private menuActions (): MenuActions {
    return {
      ...(this._parts.updater
        ? {
            /**
             * Checks for updates at once and tells what was found.
             */
            checkForUpdates: () => void this.checkForUpdates()
          }
        : {}),
      /**
       * Reloads the page of the selected tab.
       */
      reloadTab: () => {
        if (this._selected) {
          this._views.get(this._selected)?.view.reload()
        }
      },
      /**
       * Goes back or forward in the history of the devtool page shown.
       * @param step -1 to go back, 1 to go forward.
       */
      navigate: step => this.navigate(step),
      /**
       * Opens or closes the developer tools of the page shown.
       */
      toggleDevTools: () => {
        const view = this._selected && !this._panel ? this._views.get(this._selected)?.view.view : null
        const target = view ?? this._parts.window.appView
        target.webContents.toggleDevTools()
      },
      /**
       * Opens the settings.
       */
      openSettings: () => this.setPanel({ kind: 'settings' }),
      /**
       * Selects the next or previous tab, cycling.
       * @param step 1 for the next tab, -1 for the previous one.
       */
      nextTab: step => {
        const ordered = this.orderedDevtools()
        const index = ordered.findIndex(devtool => devtool.key === this._selected)
        const next = ordered[(index + step + ordered.length) % ordered.length]
        if (next) {
          this.select(next.key)
        }
      },
      /**
       * Selects a tab by its position.
       * @param index The position, from 0.
       */
      selectTab: index => {
        const devtool = this.orderedDevtools()[index]
        if (devtool) {
          this.select(devtool.key)
        }
      }
    }
  }

  /**
   * Answers the interface of the window, and only it.
   */
  private handleIpc (): void {
    const { window, launchers } = this._parts
    /**
     * Answers a channel for the main frame of the window interface only.
     * @param channel The channel.
     * @param listener Answers the call.
     */
    const handle = (channel: string, listener: (...args: unknown[]) => unknown): void => {
      ipcMain.handle(channel, (event: IpcMainInvokeEvent, ...args: unknown[]) => {
        if (event.sender !== window.appView.webContents || event.senderFrame !== event.sender.mainFrame) {
          throw new Error('Refused: not the window interface')
        }
        return listener(...args)
      })
    }
    /**
     * Reads a text argument.
     * @param value The argument.
     * @returns The text, empty when the argument is not a text.
     */
    const text = (value: unknown): string => typeof value === 'string' ? value : ''
    handle(CHANNELS.getState, () => this.state())
    handle(CHANNELS.selectTab, key => this.select(text(key)))
    handle(CHANNELS.reloadTab, key => this._views.get(text(key))?.view.reload())
    handle(CHANNELS.navigate, step => {
      if (step === -1 || step === 1) {
        this.navigate(step)
      }
    })
    handle(CHANNELS.showTabMenu, (key, x, y) => {
      const devtool = this._parts.discovery.get(text(key))
      if (!devtool) {
        return
      }
      const menu = tabMenu(this._matches.has(devtool.key), action => {
        this.runTabAction(devtool.key, action).catch((error: unknown) => this.showError('The action on the devtool failed.', error))
      })
      menu.popup({ window: window.window, x: Math.round(Number(x) || 0), y: Math.round(Number(y) || 0) })
    })
    handle(CHANNELS.openPanel, panel => {
      if (isPanel(panel)) {
        this.setPanel(panel)
      }
    })
    handle(CHANNELS.closePanel, () => this.setPanel(null))
    handle(CHANNELS.followLogs, slug => this.followLogs(text(slug)))
    handle(CHANNELS.stopLogs, () => this.followLogs(null))
    handle(CHANNELS.startLauncher, slug => launchers.startLauncher(text(slug)))
    handle(CHANNELS.stopLauncher, slug => launchers.stopLauncher(text(slug)))
    handle(CHANNELS.restartLauncher, slug => launchers.restartLauncher(text(slug)))
    handle(CHANNELS.readConfig, async () => {
      await launchers.refresh()
      const config = launchers.config
      return {
        file: config.file,
        editable: config.editable,
        launchers: draftsOf(config),
        problems: config.problems,
        stamp: contentStamp(config.text),
        platform: process.platform
      }
    })
    handle(CHANNELS.saveConfig, async (value, stamp): Promise<SaveResult> => {
      const drafts: LauncherDraft[] | null = asDrafts(value)
      if (!drafts || typeof stamp !== 'string') {
        return { saved: false, problems: [{ path: '', message: 'The settings sent are malformed.' }] }
      }
      return launchers.save(drafts, stamp)
    })
    handle(CHANNELS.applyUpdate, offered => {
      if (offered === 'ready' || offered === 'manual') {
        this._parts.updater?.apply(openLatestRelease, offered)
      }
    })
    handle(CHANNELS.devtoolVersions, async (wsl): Promise<DevtoolVersions> => {
      const [available, installed] = await Promise.allSettled([this._parts.releases.devtool.items(), launchers.installedVersions(text(wsl), 'devtool')])
      return { available: settledValue(available, []), installed: settledValue(installed, []), error: settledErrors([available, installed]) }
    })
    handle(CHANNELS.nodeChoices, async (wsl): Promise<NodeChoices> => {
      const [managed, installed, programs] = await Promise.allSettled([this._parts.releases.node.items(), launchers.installedVersions(text(wsl), 'node'), launchers.nodePrograms(text(wsl))])
      const { login, system } = settledValue(programs, { login: null, system: [] })
      return { login, managed: settledValue(managed, []), installed: settledValue(installed, []), system, error: settledErrors([managed, installed, programs]) }
    })
    handle(CHANNELS.installs, () => launchers.installs())
    handle(CHANNELS.removeInstall, (host, kind, version) => launchers.removeInstall(text(host), kind === 'node' ? 'node' : 'devtool', text(version)))
    handle(CHANNELS.openConfigFile, async () => {
      const file = launchers.config.file
      await ensureConfigFile(file)
      const failure = await shell.openPath(file)
      if (failure) {
        throw new Error(failure)
      }
    })
  }
}
