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

/** A panel drawn over the content area: the settings, the logs of a launcher, or the form starting a new devtool. */
export type Panel = { kind: 'settings' } | { kind: 'logs', slug: string } | { kind: 'launch' }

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

/** What a launcher runs: a command of its own, or a version of the devtool installed by the application. */
export type LauncherType = 'command' | 'devtool'

/** A launcher as edited in the settings, keeping the fields of both types so that switching type loses nothing. */
export interface LauncherDraft {
  slug: string
  type: LauncherType
  name: string
  /** Folder of a command launcher. */
  folder: string
  /** Program and arguments of a command launcher. */
  command: string[]
  /** Version of the devtool a devtool launcher runs. */
  version: string
  /** Configuration folder of a devtool launcher. */
  configFolder: string
  /**
   * Node.js of a devtool launcher: a major version managed by the application, such as `24`, the path of a node
   * program, or empty for the one of the login shell.
   */
  node: string
  ports: LauncherPorts
  env: { key: string, value: string }[]
  wsl: string
}

/** The versions of the devtool a launcher can run on a machine. */
export interface DevtoolVersions {
  /** Versions published, newest first, without previews and deprecated ones; empty when they could not be read. */
  available: string[]
  /** Versions installed on the machine, newest first; empty when they could not be read. */
  installed: string[]
  /** Why the published or installed versions could not be read, null when both were. */
  error: string | null
}

/** What the application installs on a machine for devtool launchers: versions of the devtool, or of Node.js. */
export type InstallKind = 'devtool' | 'node'

/** A version installed by the application on a machine. */
export interface Install {
  kind: InstallKind
  /** The version, such as `1.3.1` for the devtool or `v24.23.0` for Node.js. */
  version: string
  /** The launchers of the configuration that run it. */
  usedBy: string[]
}

/** The versions installed by the application on one machine. */
export interface HostInstalls {
  /** The machine: `local` or `wsl:<distro>`. */
  host: string
  hostLabel: string
  /** The versions of the devtool then of Node.js, newest first. */
  installs: Install[]
  /** Why they could not be read, null when they were. */
  error: string | null
}

/** A node program found on a machine. */
export interface NodeProgram {
  path: string
  /** Its version, such as `v24.19.0`, null when it gave none. */
  version: string | null
}

/** The Node.js a devtool launcher can run with on a machine. */
export interface NodeChoices {
  /** The node program of the login shell, null when it has none. */
  login: NodeProgram | null
  /** The lines of Node.js the application can install, newest first; empty when they could not be read. */
  managed: { major: number, latest: string }[]
  /** The releases of Node.js installed by the application, newest first. */
  installed: string[]
  /** The node programs found in the usual places. */
  system: NodeProgram[]
  /** Why some choices could not be read, null when all were. */
  error: string | null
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
  /** Lists the versions of the devtool a launcher can run, on this machine or in a WSL distribution. */
  devtoolVersions: (wsl: string) => Promise<DevtoolVersions>
  /** Lists the Node.js a devtool launcher can run with, on this machine or in a WSL distribution. */
  nodeChoices: (wsl: string) => Promise<NodeChoices>
  /** Lists the versions installed by the application on each machine running launchers. */
  installs: () => Promise<HostInstalls[]>
  /** Removes a version installed by the application from a machine, refused while a launcher uses it. */
  removeInstall: (host: string, kind: InstallKind, version: string) => Promise<void>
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
  applyUpdate: 'update:apply',
  devtoolVersions: 'devtool:versions',
  nodeChoices: 'devtool:node-choices',
  installs: 'devtool:installs',
  removeInstall: 'devtool:remove-install'
} as const
