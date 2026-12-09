import path from 'node:path'
import { app, autoUpdater as nativeUpdater, dialog, nativeTheme, net, session } from 'electron'
import electronUpdater from 'electron-updater'
import { AppWindow, preloadPath } from './app-window'
import { Controller } from './controller'
import { devtoolPreloadPath } from './devtool-view'
import { Discovery } from './discovery'
import { type HostSource, LocalHostSource, WslHostSource } from './hosts'
import { Releases } from './launchers/releases'
import { LauncherService } from './launchers/service'
import { configFile, instancesFolder, stateFolder } from './paths'
import { denyPermissions, grantDevtoolPermissions } from './security'
import { AppTray, addDockItem, trayIconsFolder } from './tray'
import { AppUpdater, installsUpdates } from './updater'
import { WindowState } from './window-state'
import { WslClient } from './wsl'

/** Partition of the devtool pages, kept apart from the window's own interface. */
const DEVTOOL_PARTITION = 'persist:devtools'

/** Whether the application is quitting, when closing the window closes it instead of hiding it. */
let quitting = false

/**
 * Starts discovery, the launchers, the window and its tray icon; ends the application instead when it started quitting
 * meanwhile.
 * @returns Resolves once the window is opening.
 */
async function main (): Promise<void> {
  const windowState = new WindowState(stateFolder())
  const [, installs] = await Promise.all([
    windowState.load(),
    app.isPackaged ? installsUpdates(process.platform, app.getPath('exe')) : false
  ])
  if (quitting) {
    app.exit(0)
    return
  }

  const devtoolSession = session.fromPartition(DEVTOOL_PARTITION)
  denyPermissions(session.defaultSession)

  const wsl = process.platform === 'win32' ? new WslClient() : null
  const wslSource = wsl ? new WslHostSource(wsl) : null
  let controller: Controller | null = null
  const sources: HostSource[] = [new LocalHostSource(instancesFolder(), () => discovery.trigger())]
  if (wslSource) {
    sources.push(wslSource)
  }
  const discovery = new Discovery({ sources, keep: devtool => controller?.keeps(devtool) ?? false })
  const releases = new Releases((url, init) => net.fetch(url, init))
  const launchers = new LauncherService({
    configFile: configFile(),
    stateFolder: stateFolder(),
    platform: process.platform,
    wsl,
    nodeRelease: major => releases.nodeRelease(major)
  })

  const mainFolder = import.meta.dirname
  const window = new AppWindow(windowState.data.bounds, windowState.data.maximized, preloadPath(mainFolder), {
    url: !app.isPackaged ? process.env.ELECTRON_RENDERER_URL ?? null : null,
    file: path.join(mainFolder, '..', 'renderer', 'index.html')
  })
  window.hideOnClose(() => quitting)
  window.window.on('session-end', () => {
    quitting = true
  })
  const tray = new AppTray(trayIconsFolder(mainFolder), () => window.reveal())
  const updater = app.isPackaged ? new AppUpdater(electronUpdater.autoUpdater, installs, () => controller?.showUpdate()) : null
  controller = new Controller({ window, discovery, launchers, releases, windowState, session: devtoolSession, devtoolPreload: devtoolPreloadPath(mainFolder), tray, updater })
  const attached = controller
  grantDevtoolPermissions(devtoolSession, () => attached.devtoolOrigins())
  attached.attach()
  nativeTheme.on('updated', () => {
    attached.applyTheme()
    tray.applyTheme()
  })
  if (process.platform === 'darwin') {
    addDockItem(window.window, () => window.reveal())
  }

  app.on('second-instance', () => window.reveal())
  app.on('activate', () => window.reveal())
  window.window.on('closed', () => {
    discovery.dispose()
    launchers.dispose()
    updater?.dispose()
    app.quit()
  })
  updater?.start()
  discovery.start()
  launchers.start()
}

if (app.requestSingleInstanceLock()) {
  app.on('before-quit', () => {
    quitting = true
  })
  nativeUpdater.on('before-quit-for-update', () => {
    quitting = true
  })
  app.on('window-all-closed', () => app.quit())
  app.whenReady().then(main).catch((error: unknown) => {
    if (quitting) {
      app.exit(0)
      return
    }
    dialog.showErrorBox('Devtool Desktop could not start', error instanceof Error ? error.stack ?? error.message : String(error))
    app.exit(1)
  })
} else {
  app.quit()
}
