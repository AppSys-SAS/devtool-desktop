import { type IpcRendererEvent, contextBridge, ipcRenderer } from 'electron'
import { CHANNELS, type DesktopApi, type LogChunk, type UiState } from '../shared/api'

/**
 * Subscribes to messages of the main process on a channel.
 * @param channel The channel.
 * @param listener Receives each message.
 * @returns Stops the subscription.
 */
function subscribe<T> (channel: string, listener: (value: T) => void): () => void {
  /**
   * Hands a message to the listener without its event, which holds the IPC objects.
   * @param _event The IPC event.
   * @param value The message.
   */
  const wrapped = (_event: IpcRendererEvent, value: T): void => listener(value)
  ipcRenderer.on(channel, wrapped)
  /**
   * Stops the subscription.
   */
  return () => {
    ipcRenderer.removeListener(channel, wrapped)
  }
}

/**
 * Calls the main process on a channel.
 * @param channel The channel.
 * @param args The arguments.
 * @returns Its answer.
 */
function call<T> (channel: string, ...args: unknown[]): Promise<T> {
  return ipcRenderer.invoke(channel, ...args) as Promise<T>
}

/** The API of the window's interface, each method documented by `DesktopApi`. */
const api: DesktopApi = {
  getState: () => call(CHANNELS.getState),
  onState: listener => subscribe<UiState>(CHANNELS.state, listener),
  selectTab: key => call(CHANNELS.selectTab, key),
  showTabMenu: (key, x, y) => call(CHANNELS.showTabMenu, key, x, y),
  reloadTab: key => call(CHANNELS.reloadTab, key),
  navigate: step => call(CHANNELS.navigate, step),
  openPanel: panel => call(CHANNELS.openPanel, panel),
  closePanel: () => call(CHANNELS.closePanel),
  startLauncher: slug => call(CHANNELS.startLauncher, slug),
  stopLauncher: slug => call(CHANNELS.stopLauncher, slug),
  restartLauncher: slug => call(CHANNELS.restartLauncher, slug),
  readConfig: () => call(CHANNELS.readConfig),
  saveConfig: (launchers, stamp) => call(CHANNELS.saveConfig, launchers, stamp),
  openConfigFile: () => call(CHANNELS.openConfigFile),
  followLogs: slug => call(CHANNELS.followLogs, slug),
  stopLogs: () => call(CHANNELS.stopLogs),
  onLogs: listener => subscribe<LogChunk>(CHANNELS.logs, listener),
  applyUpdate: offered => call(CHANNELS.applyUpdate, offered),
  devtoolVersions: wsl => call(CHANNELS.devtoolVersions, wsl),
  nodeChoices: wsl => call(CHANNELS.nodeChoices, wsl),
  installs: () => call(CHANNELS.installs),
  removeInstall: (host, kind, version) => call(CHANNELS.removeInstall, host, kind, version)
}

contextBridge.exposeInMainWorld('desktop', api)
