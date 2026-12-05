/** How a tab's devtool is doing. */
export type TabStatus = 'live' | 'starting' | 'unreachable'

/** A devtool shown in a tab. */
export interface TabState {
  /** The identity of the tab: `<host>|<name>|<serverPort>`. */
  key: string
  /** The machine running the devtool: `local` or `wsl:<distro>`. */
  host: string
  hostLabel: string
  name: string
  displayName: string
  version: string
  /** The icon of the devtool as a data URL, null until fetched. */
  icon: string | null
  status: TabStatus
  /** The address of the devtool's interface: a server of this machine, or the public address of its host. */
  uiUrl: string
  /** Why the page of the devtool could not be loaded while its server answers, null otherwise. */
  pageError: string | null
  /** Why the public address failed while the page shows the devtool's address on this machine, null otherwise. */
  fallback: string | null
  /** The launcher that started the devtool, null when started elsewhere. */
  launcher: string | null
  /** Whether the page of the devtool is shown over the content area. */
  pageShown: boolean
  /** How many actions of the devtool wait for the person, as its page last published them. */
  waiting: number
}

/** What a launcher is doing. */
export type LauncherStatus = 'stopped' | 'running' | 'starting' | 'stopping' | 'unavailable'

/** A launcher of the configuration and its state. */
export interface LauncherState {
  slug: string
  label: string
  host: string
  hostLabel: string
  status: LauncherStatus
  /** Why the launcher cannot run on this machine, or the last failure of an action. */
  message: string | null
}

/** A panel drawn over the content area. */
export type Panel = { kind: 'settings' } | { kind: 'logs', slug: string }

/** Room left to the window controls around the tab strip. */
export interface TitleBarLayout {
  /** The platform, as `process.platform` names it. */
  platform: string
  /** Height of the tab strip, in pixels. */
  height: number
  /** Room kept on the left, for the macOS window buttons. */
  insetLeft: number
  /** Room kept on the right, for the Windows and Linux window buttons. */
  insetRight: number
}

/** Colors of the tab strip derived from the theme color of a devtool page, each in the `#rrggbb` form. */
export interface ChromeColors {
  /** Background of the strip: the theme color itself. */
  background: string
  /** Text and icons. */
  foreground: string
  /** Secondary text and icons. */
  mutedForeground: string
  /** Surface of a hovered tab or button. */
  hover: string
  /** Surface of the selected tab. */
  selected: string
  /** Borders, and the surface of badges. */
  border: string
  /** Focus outlines. */
  ring: string
}

/** Where the page of a tab can go in its history. */
export interface TabNavigation {
  back: boolean
  forward: boolean
}

/**
 * Where an update of the application stands: none found, one being downloaded, one ready to install on a restart, or one
 * that cannot be installed here and is to be downloaded by hand.
 */
export type UpdateState =
  | { kind: 'none' }
  | { kind: 'downloading', version: string }
  | { kind: 'ready', version: string }
  | { kind: 'manual', version: string }

/** Everything the window shows. */
export interface UiState {
  tabs: TabState[]
  selected: string | null
  panel: Panel | null
  launchers: LauncherState[]
  /** Number of errors of the configuration file. */
  configErrors: number
  titleBar: TitleBarLayout
  /** Colors of the tab strip following the devtool page shown, null for the colors of the application. */
  chrome: ChromeColors | null
  /** Where the devtool page shown can go in its history, nowhere when the window shows its own interface. */
  navigation: TabNavigation
  /** Where the update of the application stands. */
  update: UpdateState
}

/** Ports of a devtool, appended to its command. */
export interface LauncherPorts {
  server?: number
  loadBalancer?: number
  dns?: number
}

/** A launcher as edited in the settings. */
export interface LauncherDraft {
  slug: string
  name: string
  folder: string
  command: string[]
  ports: LauncherPorts
  env: { key: string, value: string }[]
  wsl: string
}

/** A problem of the configuration file, at a path of its keys. */
export interface ConfigProblem {
  /** Dotted path of the key, empty for the whole file. */
  path: string
  message: string
}

/** The configuration file as shown in the settings. */
export interface ConfigView {
  file: string
  /** Whether the file can be edited by the form: false when its YAML does not parse. */
  editable: boolean
  launchers: LauncherDraft[]
  problems: ConfigProblem[]
  /** Identifies the content read, so that a save from this read is refused once the file changed. */
  stamp: string
  /** The platform, as `process.platform` names it. */
  platform: string
}

/** Outcome of saving the settings. */
export interface SaveResult {
  saved: boolean
  problems: ConfigProblem[]
}

/** Output of the logs of a launcher. */
export interface LogChunk {
  slug: string
  /** Text to append; `reset` clears what was shown first. */
  text: string
  reset: boolean
}

/** API given to the window's own interface. */
export interface DesktopApi {
  /** Gives what the window shows. */
  getState: () => Promise<UiState>
  /** Calls the listener with each new state; returns the function stopping it. */
  onState: (listener: (state: UiState) => void) => () => void
  /** Selects the tab of a devtool key. */
  selectTab: (key: string) => Promise<void>
  /** Shows the context menu of a tab at a point of the window. */
  showTabMenu: (key: string, x: number, y: number) => Promise<void>
  /** Reloads the page of a tab. */
  reloadTab: (key: string) => Promise<void>
  /** Goes back (-1) or forward (1) in the history of the devtool page shown. */
  navigate: (step: -1 | 1) => Promise<void>
  /** Opens a panel over the content area. */
  openPanel: (panel: Panel) => Promise<void>
  /** Closes the panel open. */
  closePanel: () => Promise<void>
  /** Starts a launcher by key. */
  startLauncher: (slug: string) => Promise<void>
  /** Stops a launcher by key. */
  stopLauncher: (slug: string) => Promise<void>
  /** Stops then starts a launcher by key. */
  restartLauncher: (slug: string) => Promise<void>
  /** Reads the configuration file for the settings. */
  readConfig: () => Promise<ConfigView>
  /** Saves the launchers of the form, refused when the file changed since the read that gave `stamp`. */
  saveConfig: (launchers: LauncherDraft[], stamp: string) => Promise<SaveResult>
  /** Opens the configuration file in the editor of the system, creating it when missing. */
  openConfigFile: () => Promise<void>
  /** Follows the log of a launcher, its chunks coming through `onLogs`, instead of the log followed before. */
  followLogs: (slug: string) => Promise<void>
  /** Stops following the log followed. */
  stopLogs: () => Promise<void>
  /** Calls the listener with each chunk of the log followed; returns the function stopping it. */
  onLogs: (listener: (chunk: LogChunk) => void) => () => void
  /** Does what was offered while the update still stands there: restarts on a version ready, or opens the page of a version to download. */
  applyUpdate: (offered: 'ready' | 'manual') => Promise<void>
}

/** Names of the IPC channels between the preload and the main process. */
export const CHANNELS = {
  getState: 'state:get',
  state: 'state:changed',
  selectTab: 'tab:select',
  showTabMenu: 'tab:menu',
  reloadTab: 'tab:reload',
  navigate: 'tab:navigate',
  openPanel: 'panel:open',
  closePanel: 'panel:close',
  startLauncher: 'launcher:start',
  stopLauncher: 'launcher:stop',
  restartLauncher: 'launcher:restart',
  readConfig: 'config:read',
  saveConfig: 'config:save',
  openConfigFile: 'config:open-file',
  followLogs: 'logs:follow',
  stopLogs: 'logs:stop',
  logs: 'logs:chunk',
  applyUpdate: 'update:apply'
} as const
