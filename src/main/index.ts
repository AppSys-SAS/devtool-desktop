import path from 'node:path'
import { app, dialog, nativeTheme, session } from 'electron'
import { AppWindow, preloadPath } from './app-window'
import { Controller } from './controller'
import { Discovery } from './discovery'
import { type HostSource, LocalHostSource, WslHostSource } from './hosts'
import { LauncherService } from './launchers/service'
import { configFile, instancesFolder, stateFolder } from './paths'
import { denyPermissions, grantDevtoolPermissions } from './security'
import { WindowState } from './window-state'
import { WslClient } from './wsl'

/** Partition of the devtool pages, kept apart from the window's own interface. */
const DEVTOOL_PARTITION = 'persist:devtools'

/**
 * Starts discovery, the launchers and the window.
 * @returns Resolves once the window is opening.
 */
async function main (): Promise<void> {
  const windowState = new WindowState(stateFolder())
  await windowState.load()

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
  const launchers = new LauncherService({
    configFile: configFile(),
    stateFolder: stateFolder(),
    platform: process.platform,
    wsl
  })

  const mainFolder = import.meta.dirname
  const window = new AppWindow(windowState.data.bounds, windowState.data.maximized, preloadPath(mainFolder), {
    url: !app.isPackaged ? process.env.ELECTRON_RENDERER_URL ?? null : null,
    file: path.join(mainFolder, '..', 'renderer', 'index.html')
  })
  controller = new Controller({ window, discovery, launchers, windowState, session: devtoolSession })
  const attached = controller
  grantDevtoolPermissions(devtoolSession, () => attached.devtoolOrigins())
  attached.attach()
  nativeTheme.on('updated', () => attached.applyTheme())

  app.on('second-instance', () => {
    if (window.window.isMinimized()) {
      window.window.restore()
    }
    window.window.focus()
  })
  window.window.on('closed', () => {
    discovery.dispose()
    launchers.dispose()
    app.quit()
  })
  discovery.start()
  launchers.start()
}

if (app.requestSingleInstanceLock()) {
  app.on('window-all-closed', () => app.quit())
  app.whenReady().then(main).catch((error: unknown) => {
    dialog.showErrorBox('Devtool Desktop could not start', error instanceof Error ? error.stack ?? error.message : String(error))
    app.exit(1)
  })
} else {
  app.quit()
}
